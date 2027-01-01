"""Global SHA-256 deduplicated PDF/XML library, BibTeX sync, OA-PDF fetch, FTS5 full-text & Paywall Queue."""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite

from openresearchstudio.studio.concurrency import get_db_write_lock
from openresearchstudio.studio.path_security import atomic_write_bytes, atomic_write_text, slugify
from openresearchstudio.studio.provenance import sha256_bytes

VALID_PURPOSES = frozenset({"core-cited", "protocol-advisory", "background", "excluded"})


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _store_blob(data_dir: Path, content: bytes, ext: str) -> tuple[str, Path]:
    digest = sha256_bytes(content)
    norm_ext = ext if ext.startswith(".") else f".{ext}"
    blob_path = (data_dir / "library" / "papers" / digest[:2] / f"{digest}{norm_ext}").resolve()
    if not blob_path.exists():
        atomic_write_bytes(blob_path, content)
    return digest, blob_path


def _ensure_project_symlink(project_root: Path, paper_title: str, paper_id: str, blob_path: Path) -> str:
    pdf_dir = project_root / "literature" / "pdfs"
    pdf_dir.mkdir(parents=True, exist_ok=True)
    link_name = f"{slugify(paper_title, fallback='paper', max_len=40)}-{paper_id[:6]}{blob_path.suffix}"
    link_path = pdf_dir / link_name
    if not link_path.exists() and not link_path.is_symlink():
        try:
            os.symlink(blob_path, link_path)
        except OSError:
            try:
                os.link(blob_path, link_path)
            except OSError:
                shutil.copy2(blob_path, link_path)
    return f"literature/pdfs/{link_name}"


def _extract_pdf_text_sync(pdf_path: Path, max_chars: int = 150_000) -> str:
    if not pdf_path.is_file() or pdf_path.suffix.lower() != ".pdf" or not shutil.which("pdftotext"):
        return ""
    try:
        proc = subprocess.run(
            ["pdftotext", str(pdf_path), "-"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=20,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout[:max_chars]
    except Exception:
        pass
    return ""


async def _index_paper_fts(
    conn: aiosqlite.Connection,
    paper_id: str,
    *,
    full_text: str | None = None,
) -> None:
    cur = await conn.execute(
        "SELECT id, title, abstract, authors_json, venue FROM papers WHERE id = ?",
        (paper_id,),
    )
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        return
    if full_text is not None:
        await conn.execute(
            """
            INSERT INTO paper_fulltext (paper_id, extracted_text, extracted_at)
            VALUES (?, ?, ?)
            ON CONFLICT(paper_id) DO UPDATE SET extracted_text = excluded.extracted_text, extracted_at = excluded.extracted_at
            """,
            (paper_id, full_text, _utc_now_iso()),
        )
        ft = full_text
    else:
        c2 = await conn.execute("SELECT extracted_text FROM paper_fulltext WHERE paper_id = ?", (paper_id,))
        r2 = await c2.fetchone()
        await c2.close()
        ft = str(r2["extracted_text"]) if r2 else ""

    try:
        authors = " ".join(str(a) for a in json.loads(row["authors_json"] or "[]"))
    except Exception:
        authors = ""
    await conn.execute("DELETE FROM papers_fts WHERE paper_id = ?", (paper_id,))
    await conn.execute(
        "INSERT INTO papers_fts (paper_id, title, abstract, full_text, authors, venue) VALUES (?, ?, ?, ?, ?, ?)",
        (paper_id, row["title"] or "", row["abstract"] or "", ft, authors, row["venue"] or ""),
    )


def _generate_base_citation_key(authors: list[str], year: int | None, title: str) -> str:
    surname = "ref"
    if authors:
        first = str(authors[0]).strip()
        if "," in first:
            cand = first.split(",", 1)[0]
        else:
            cand = first.split()[-1] if first.split() else "ref"
        cleaned = re.sub(r"[^a-z0-9]", "", cand.lower())
        if cleaned:
            surname = cleaned[:18]
    yr = str(year) if year else "nd"
    stop = {"a", "an", "the", "of", "in", "on", "for", "with", "and", "to", "using", "via"}
    words = [re.sub(r"[^a-z0-9]", "", w.lower()) for w in title.split()]
    topic = next((w for w in words if len(w) >= 3 and w not in stop), "paper")
    return f"{surname}{yr}{topic[:14]}"


_PLACEHOLDER_CKEY_RE = re.compile(r"^(?:unknown|ref(?:\d{4}|nd))")


async def _allocate_unique_citation_key(
    conn: aiosqlite.Connection,
    project_id: str,
    paper_id: str,
    authors: list[str],
    year: int | None,
    title: str,
    *,
    ignore_existing: bool = False,
) -> str:
    if not ignore_existing:
        cur = await conn.execute(
            "SELECT citation_key FROM project_papers WHERE project_id = ? AND paper_id = ?",
            (project_id, paper_id),
        )
        existing = await cur.fetchone()
        await cur.close()
        if existing and existing["citation_key"]:
            return str(existing["citation_key"])

    if ignore_existing:
        cur2 = await conn.execute(
            "SELECT citation_key FROM project_papers WHERE project_id = ? AND paper_id != ? AND citation_key IS NOT NULL",
            (project_id, paper_id),
        )
    else:
        cur2 = await conn.execute(
            "SELECT citation_key FROM project_papers WHERE project_id = ? AND citation_key IS NOT NULL",
            (project_id,),
        )
    taken = {str(r["citation_key"]) for r in await cur2.fetchall()}
    await cur2.close()

    base = _generate_base_citation_key(authors, year, title)
    if base not in taken:
        return base
    for suffix in "abcdefghijklmnopqrstuvwxyz":
        cand = f"{base}{suffix}"
        if cand not in taken:
            return cand
    return f"{base}{paper_id[:4]}"


async def upsert_paper_and_link(
    conn: aiosqlite.Connection,
    *,
    data_dir: Path,
    project_id: str,
    project_root: Path,
    title: str,
    authors: list[str] | None = None,
    year: int | None = None,
    venue: str = "",
    doi: str | None = None,
    pmid: str | None = None,
    arxiv_id: str | None = None,
    abstract: str = "",
    source_db: str = "openalex",
    verified_source: str | None = None,
    is_retracted: bool = False,
    is_oa: bool = False,
    oa_pdf_url: str | None = None,
    purpose: str = "background",
    citation_key: str | None = None,
    pdf_bytes: bytes | None = None,
    file_ext: str = ".pdf",
    sync_bib: bool = True,
) -> dict[str, Any]:
    """Deduplicate paper across all projects, auto-assign citation_key, index FTS5 & sync references.bib."""
    if purpose not in VALID_PURPOSES:
        raise ValueError(
            f"Invalid purpose {purpose!r}; expected one of {sorted(VALID_PURPOSES)}."
        )

    sha: str | None = None
    blob_path: Path | None = None
    size_bytes = 0
    extracted_ft: str | None = None
    if pdf_bytes is not None:
        sha, blob_path = _store_blob(data_dir, pdf_bytes, file_ext)
        size_bytes = len(pdf_bytes)
        if blob_path.suffix.lower() == ".pdf":
            extracted_ft = await asyncio.to_thread(_extract_pdf_text_sync, blob_path)

    norm_authors = [str(a).strip() for a in (authors or []) if str(a).strip()]
    norm_venue = (venue or "").strip()
    norm_abstract = (abstract or "").strip()
    norm_doi = doi.strip().lower() if doi and doi.strip() else None
    norm_pmid = pmid.strip() if pmid and pmid.strip() else None
    norm_arxiv = arxiv_id.strip() if arxiv_id and arxiv_id.strip() else None
    norm_verified = verified_source.strip() if verified_source and verified_source.strip() else None
    explicit_ckey = (citation_key or "").strip()
    now = _utc_now_iso()

    async with get_db_write_lock(conn):
        try:
            existing_id: str | None = None
            existing_meta: dict[str, Any] | None = None
            for col, val in (("sha256", sha), ("doi", norm_doi), ("pmid", norm_pmid), ("arxiv_id", norm_arxiv)):
                if not val:
                    continue
                cur = await conn.execute(
                    f"""
                    SELECT id, local_file_path, authors_json, year, venue, abstract,
                           doi, pmid, verified_source
                    FROM papers WHERE {col} = ?
                    """,
                    (val,),
                )
                row = await cur.fetchone()
                await cur.close()
                if row is not None:
                    existing_id = row["id"]
                    existing_meta = dict(row)
                    if blob_path is None and row["local_file_path"]:
                        blob_path = Path(row["local_file_path"])
                    break

            backfilled_authors = False
            if existing_id is None:
                paper_id = str(uuid.uuid4())
                await conn.execute(
                    """
                    INSERT INTO papers (
                        id, sha256, doi, pmid, arxiv_id, title, authors_json, year, venue,
                        abstract, source_db, verified_source, is_retracted, is_oa, oa_pdf_url,
                        local_file_path, file_ext, size_bytes, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        paper_id,
                        sha,
                        norm_doi,
                        norm_pmid,
                        norm_arxiv,
                        title,
                        json.dumps(norm_authors),
                        year,
                        norm_venue,
                        norm_abstract,
                        source_db,
                        norm_verified,
                        1 if is_retracted else 0,
                        1 if (is_oa or oa_pdf_url) else 0,
                        oa_pdf_url,
                        str(blob_path) if blob_path else None,
                        file_ext if blob_path else None,
                        size_bytes,
                        now,
                    ),
                )
            else:
                paper_id = existing_id
                try:
                    cur_authors = json.loads(str((existing_meta or {}).get("authors_json") or "[]"))
                except Exception:
                    cur_authors = []
                new_authors_json: str | None = None
                if norm_authors and not (isinstance(cur_authors, list) and any(str(a).strip() for a in cur_authors)):
                    new_authors_json = json.dumps(norm_authors)
                    backfilled_authors = True
                await conn.execute(
                    """
                    UPDATE papers SET
                        sha256 = COALESCE(sha256, ?),
                        local_file_path = COALESCE(local_file_path, ?),
                        file_ext = COALESCE(file_ext, ?),
                        size_bytes = CASE WHEN size_bytes = 0 THEN ? ELSE size_bytes END,
                        oa_pdf_url = COALESCE(oa_pdf_url, ?),
                        is_oa = MAX(is_oa, ?),
                        is_retracted = MAX(is_retracted, ?),
                        arxiv_id = COALESCE(arxiv_id, ?),
                        doi = COALESCE(doi, ?),
                        pmid = COALESCE(pmid, ?),
                        year = COALESCE(year, ?),
                        venue = CASE WHEN COALESCE(TRIM(venue), '') = '' THEN ? ELSE venue END,
                        abstract = CASE WHEN COALESCE(TRIM(abstract), '') = '' THEN ? ELSE abstract END,
                        verified_source = COALESCE(verified_source, ?),
                        authors_json = COALESCE(?, authors_json)
                    WHERE id = ?
                    """,
                    (
                        sha,
                        str(blob_path) if blob_path else None,
                        file_ext if blob_path else None,
                        size_bytes,
                        oa_pdf_url,
                        1 if (is_oa or oa_pdf_url) else 0,
                        1 if is_retracted else 0,
                        norm_arxiv,
                        norm_doi,
                        norm_pmid,
                        year,
                        norm_venue,
                        norm_abstract,
                        norm_verified,
                        new_authors_json,
                        paper_id,
                    ),
                )

            rel_symlink: str | None = None
            if blob_path and blob_path.exists():
                rel_symlink = _ensure_project_symlink(project_root, title, paper_id, blob_path)

            cur_pp = await conn.execute(
                "SELECT citation_key FROM project_papers WHERE project_id = ? AND paper_id = ?",
                (project_id, paper_id),
            )
            pp_row = await cur_pp.fetchone()
            await cur_pp.close()

            citation_key_conflict = False
            if pp_row is None:
                if explicit_ckey:
                    taken_cur = await conn.execute(
                        "SELECT 1 FROM project_papers WHERE project_id = ? AND citation_key = ?",
                        (project_id, explicit_ckey),
                    )
                    taken_row = await taken_cur.fetchone()
                    await taken_cur.close()
                    if taken_row is not None:
                        citation_key_conflict = True
                        resolved_ckey = await _allocate_unique_citation_key(
                            conn, project_id, paper_id, norm_authors, year, title
                        )
                    else:
                        resolved_ckey = explicit_ckey
                else:
                    resolved_ckey = await _allocate_unique_citation_key(
                        conn, project_id, paper_id, norm_authors, year, title
                    )
            else:
                cur_ckey = str(pp_row["citation_key"] or "").strip()
                is_placeholder = bool(_PLACEHOLDER_CKEY_RE.match(cur_ckey.lower()))
                if not cur_ckey or is_placeholder:
                    if explicit_ckey:
                        taken_cur = await conn.execute(
                            "SELECT 1 FROM project_papers WHERE project_id = ? AND citation_key = ? AND paper_id != ?",
                            (project_id, explicit_ckey, paper_id),
                        )
                        taken_row = await taken_cur.fetchone()
                        await taken_cur.close()
                        if taken_row is None:
                            resolved_ckey = explicit_ckey
                        else:
                            citation_key_conflict = True
                            if backfilled_authors or not cur_ckey:
                                resolved_ckey = await _allocate_unique_citation_key(
                                    conn,
                                    project_id,
                                    paper_id,
                                    norm_authors,
                                    year,
                                    title,
                                    ignore_existing=True,
                                )
                            else:
                                resolved_ckey = cur_ckey
                    elif not cur_ckey or backfilled_authors:
                        resolved_ckey = await _allocate_unique_citation_key(
                            conn,
                            project_id,
                            paper_id,
                            norm_authors,
                            year,
                            title,
                            ignore_existing=True,
                        )
                    else:
                        resolved_ckey = cur_ckey
                else:
                    resolved_ckey = cur_ckey
                    if explicit_ckey and explicit_ckey != cur_ckey:
                        citation_key_conflict = True

            await conn.execute(
                """
                INSERT INTO project_papers (
                    project_id, paper_id, purpose, reading_status, citation_key, symlink_path, notes, added_at
                ) VALUES (?, ?, ?, 'unread', ?, ?, '', ?)
                ON CONFLICT(project_id, paper_id) DO UPDATE SET
                    purpose = excluded.purpose,
                    citation_key = excluded.citation_key,
                    symlink_path = COALESCE(excluded.symlink_path, project_papers.symlink_path)
                """,
                (project_id, paper_id, purpose, resolved_ckey, rel_symlink, now),
            )
            await _index_paper_fts(conn, paper_id, full_text=extracted_ft)
            if pdf_bytes is not None:
                if norm_doi:
                    await conn.execute(
                        """
                        UPDATE paywall_queue
                        SET status = 'resolved', paper_id = ?, resolved_at = ?
                        WHERE project_id = ? AND status IN ('queued', 'opened')
                          AND (LOWER(COALESCE(doi, '')) = ? OR paper_id = ?)
                        """,
                        (paper_id, now, project_id, norm_doi, paper_id),
                    )
                else:
                    await conn.execute(
                        """
                        UPDATE paywall_queue
                        SET status = 'resolved', paper_id = ?, resolved_at = ?
                        WHERE project_id = ? AND status IN ('queued', 'opened')
                          AND paper_id = ?
                        """,
                        (paper_id, now, project_id, paper_id),
                    )
            await conn.commit()
        except Exception:
            try:
                await conn.rollback()
            except Exception:
                pass
            raise

    if sync_bib:
        await sync_project_bibtex(conn, project_id=project_id, project_root=project_root)

    out: dict[str, Any] = {
        "paper_id": paper_id,
        "deduplicated": existing_id is not None,
        "backfilled_authors": backfilled_authors,
        "sha256": sha,
        "citation_key": resolved_ckey,
        "symlink_path": rel_symlink,
        "purpose": purpose,
        "is_oa": bool(is_oa or oa_pdf_url),
        "is_retracted": bool(is_retracted),
    }
    if citation_key_conflict:
        out["citation_key_conflict"] = True
    return out


async def batch_upsert_papers(
    conn: aiosqlite.Connection,
    *,
    data_dir: Path,
    project_id: str,
    project_root: Path,
    papers: list[dict[str, Any]],
    default_purpose: str = "background",
    fetch_pdfs: bool = False,
    max_items: int = 100,
) -> dict[str, Any]:
    """Upsert up to `max_items` papers in one batch with a single `references.bib` sync."""
    if not papers:
        raise ValueError("Provide a non-empty `papers` list for batch_save.")
    if len(papers) > max_items:
        raise ValueError(f"batch_save accepts at most {max_items} papers per call (got {len(papers)}).")

    results: list[dict[str, Any]] = []
    saved_count = 0
    dedup_count = 0
    error_count = 0
    for idx, raw in enumerate(papers):
        item = dict(raw) if isinstance(raw, dict) else {}
        title = str(item.get("title") or "").strip()
        if not title:
            error_count += 1
            results.append({"index": idx, "title": "", "status": "error", "error": "Missing required 'title'."})
            continue
        try:
            res = await upsert_paper_and_link(
                conn,
                data_dir=data_dir,
                project_id=project_id,
                project_root=project_root,
                title=title,
                authors=item.get("authors") if isinstance(item.get("authors"), list) else None,
                year=int(item["year"]) if item.get("year") not in (None, "") else None,
                venue=str(item.get("venue") or ""),
                doi=str(item["doi"]) if item.get("doi") else None,
                pmid=str(item["pmid"]) if item.get("pmid") else None,
                arxiv_id=str(item["arxiv_id"]) if item.get("arxiv_id") else None,
                abstract=str(item.get("abstract") or ""),
                source_db=str(item.get("source_db") or "openalex"),
                is_oa=bool(item.get("is_oa", False)),
                oa_pdf_url=str(item["oa_pdf_url"]) if item.get("oa_pdf_url") else None,
                purpose=str(item.get("purpose") or default_purpose),
                citation_key=str(item["citation_key"]) if item.get("citation_key") else None,
                sync_bib=False,
            )
            r_status = item.get("reading_status")
            r_notes = item.get("notes")
            if r_status is not None or r_notes is not None:
                sets: list[str] = []
                params: list[Any] = []
                if r_status is not None:
                    sets.append("reading_status = ?")
                    params.append(str(r_status).strip())
                if r_notes is not None:
                    sets.append("notes = ?")
                    params.append(str(r_notes))
                params.extend([project_id, res["paper_id"]])
                async with get_db_write_lock(conn):
                    await conn.execute(
                        f"UPDATE project_papers SET {', '.join(sets)} WHERE project_id = ? AND paper_id = ?",
                        params,
                    )
                    await conn.commit()
            if fetch_pdfs and item.get("oa_pdf_url") and not res.get("symlink_path"):
                try:
                    pdf_info = await fetch_oa_pdf(
                        conn,
                        data_dir=data_dir,
                        project_id=project_id,
                        project_root=project_root,
                        paper_id=res["paper_id"],
                    )
                    res["pdf_fetch"] = {"ok": True, **pdf_info}
                except Exception as pdf_exc:
                    res["pdf_fetch"] = {"ok": False, "error": str(pdf_exc)[:240]}
            saved_count += 1
            if res.get("deduplicated"):
                dedup_count += 1
            results.append({"index": idx, "title": title, "status": "ok", **res})
        except Exception as exc:
            error_count += 1
            results.append({"index": idx, "title": title, "status": "error", "error": str(exc)[:300]})

    if saved_count > 0:
        bib = await sync_project_bibtex(conn, project_id=project_id, project_root=project_root)
    else:
        bib = {"bib_path": "manuscript/references.bib", "entry_count": 0, "skipped": True}
    return {
        "saved_count": saved_count,
        "deduplicated_count": dedup_count,
        "error_count": error_count,
        "results": results,
        "bibtex": bib,
    }


def _bib_escape(val: str) -> str:
    return val.replace("{", "(").replace("}", ")").replace("\n", " ").strip()


async def sync_project_bibtex(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    project_root: Path,
) -> dict[str, Any]:
    """Generate clean `manuscript/references.bib` from all non-excluded SQLite `project_papers`."""
    papers = await list_project_papers(conn, project_id=project_id, include_abstract=False, limit=2000)
    entries: list[str] = []
    for p in papers:
        if p.get("purpose") == "excluded":
            continue
        ckey = (p.get("citation_key") or "").strip()
        if not ckey:
            continue
        authors = p.get("authors") or []
        author_str = " and ".join(_bib_escape(str(a)) for a in authors) if authors else "Unknown"
        lines = [
            f"@article{{{ckey},",
            f"  title = {{{_bib_escape(str(p.get('title') or 'Untitled'))}}},",
            f"  author = {{{author_str}}},",
        ]
        if p.get("year"):
            lines.append(f"  year = {{{p['year']}}},")
        if p.get("venue"):
            lines.append(f"  journal = {{{_bib_escape(str(p['venue']))}}},")
        if p.get("doi"):
            lines.append(f"  doi = {{{str(p['doi']).strip()}}},")
        if p.get("pmid"):
            lines.append(f"  pmid = {{{str(p['pmid']).strip()}}},")
        if p.get("arxiv_id"):
            lines.append(f"  eprint = {{{str(p['arxiv_id']).strip()}}},")
        lines.append("}")
        entries.append("\n".join(lines))

    bib_path = project_root / "manuscript" / "references.bib"
    content = "% Auto-synced from OpenResearchStudio SQLite paper library\n\n" + "\n\n".join(entries) + ("\n" if entries else "")
    atomic_write_text(bib_path, content)
    return {"bib_path": "manuscript/references.bib", "entry_count": len(entries)}


async def fetch_oa_pdf(
    conn: aiosqlite.Connection,
    *,
    data_dir: Path,
    project_id: str,
    project_root: Path,
    paper_id: str,
    max_bytes: int = 50 * 1024 * 1024,
) -> dict[str, Any]:
    """Download an open-access PDF from `papers.oa_pdf_url`, deduplicate & index full text."""
    cur = await conn.execute(
        "SELECT id, title, oa_pdf_url FROM papers WHERE id = ?",
        (paper_id,),
    )
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise KeyError(f"Paper not found: {paper_id!r}")
    url = str(row["oa_pdf_url"] or "").strip()
    if not url or not url.startswith(("http://", "https://")):
        raise ValueError("Paper does not have a valid HTTP(S) oa_pdf_url.")

    from openresearchstudio.studio.network_security import safe_http_get_bytes

    content, _final_url, _ctype = await safe_http_get_bytes(
        url,
        max_bytes=max_bytes,
        timeout_s=30.0,
        headers={"User-Agent": "OpenResearchStudio/0.14"},
    )
    if not content.startswith(b"%PDF"):
        raise ValueError("URL did not return a valid PDF binary (may be paywalled HTML).")

    sha, blob_path = _store_blob(data_dir, content, ".pdf")
    rel_symlink = _ensure_project_symlink(project_root, str(row["title"]), paper_id, blob_path)
    extracted = await asyncio.to_thread(_extract_pdf_text_sync, blob_path)

    async with get_db_write_lock(conn):
        try:
            cur_dup = await conn.execute(
                "SELECT id FROM papers WHERE sha256 = ? AND id != ? LIMIT 1",
                (sha, paper_id),
            )
            dup_row = await cur_dup.fetchone()
            await cur_dup.close()
            if dup_row is not None:
                await conn.execute(
                    "UPDATE papers SET local_file_path = ?, file_ext = '.pdf', size_bytes = ?, is_oa = 1 WHERE id = ?",
                    (str(blob_path), len(content), paper_id),
                )
            else:
                await conn.execute(
                    "UPDATE papers SET sha256 = ?, local_file_path = ?, file_ext = '.pdf', size_bytes = ?, is_oa = 1 WHERE id = ?",
                    (sha, str(blob_path), len(content), paper_id),
                )
            await conn.execute(
                "UPDATE project_papers SET symlink_path = ? WHERE project_id = ? AND paper_id = ?",
                (rel_symlink, project_id, paper_id),
            )
            await _index_paper_fts(conn, paper_id, full_text=extracted)
            cur_d = await conn.execute("SELECT doi FROM papers WHERE id = ?", (paper_id,))
            d_row = await cur_d.fetchone()
            await cur_d.close()
            paper_doi = str(d_row["doi"]).strip().lower() if d_row and d_row["doi"] else ""
            now_iso = _utc_now_iso()
            if paper_doi:
                await conn.execute(
                    """
                    UPDATE paywall_queue
                    SET status = 'resolved', paper_id = ?, resolved_at = ?
                    WHERE project_id = ? AND status IN ('queued', 'opened')
                      AND (LOWER(COALESCE(doi, '')) = ? OR paper_id = ?)
                    """,
                    (paper_id, now_iso, project_id, paper_doi, paper_id),
                )
            else:
                await conn.execute(
                    """
                    UPDATE paywall_queue
                    SET status = 'resolved', paper_id = ?, resolved_at = ?
                    WHERE project_id = ? AND status IN ('queued', 'opened')
                      AND paper_id = ?
                    """,
                    (paper_id, now_iso, project_id, paper_id),
                )
            await conn.commit()
        except Exception:
            try:
                await conn.rollback()
            except Exception:
                pass
            raise
    return {
        "paper_id": paper_id,
        "sha256": sha,
        "size_bytes": len(content),
        "symlink_path": rel_symlink,
        "fulltext_chars": len(extracted),
    }


def _parse_bibtex_entries(raw: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    blocks = re.split(r"(?=@\w+\s*\{)", raw)
    for blk in blocks:
        m = re.match(r"@\w+\s*\{\s*([^,\s]+)\s*,(.*)", blk.strip(), re.S)
        if not m:
            continue
        ckey = m.group(1).strip()
        body = m.group(2)
        fields: dict[str, str] = {}
        for fm in re.finditer(r"(\w+)\s*=\s*(?:\{((?:[^{}]|\{[^{}]*\})*)\}|\"([^\"]*)\"|(\w+))", body):
            k = fm.group(1).lower()
            v = (fm.group(2) or fm.group(3) or fm.group(4) or "").strip()
            fields[k] = re.sub(r"\s+", " ", v)
        title = fields.get("title") or ckey
        authors = [a.strip() for a in re.split(r"\s+and\s+", fields.get("author", "")) if a.strip()]
        yr = int(fields["year"]) if fields.get("year", "").isdigit() else None
        out.append(
            {
                "citation_key": ckey,
                "title": title,
                "authors": authors,
                "year": yr,
                "venue": fields.get("journal") or fields.get("booktitle") or "",
                "doi": fields.get("doi") or None,
                "pmid": fields.get("pmid") or None,
                "arxiv_id": fields.get("eprint") or None,
                "abstract": fields.get("abstract") or "",
            }
        )
    return out


def _parse_ris_entries(raw: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    cur: dict[str, Any] = {"authors": []}
    for line in raw.splitlines():
        m = re.match(r"^([A-Z0-9]{2})\s*-\s*(.*)$", line)
        if not m:
            continue
        tag, val = m.group(1), m.group(2).strip()
        if tag == "TY":
            cur = {"authors": []}
        elif tag in {"TI", "T1"}:
            cur["title"] = val
        elif tag in {"AU", "A1"}:
            cur.setdefault("authors", []).append(val)
        elif tag in {"PY", "Y1"}:
            ym = re.search(r"(\d{4})", val)
            if ym:
                cur["year"] = int(ym.group(1))
        elif tag in {"JO", "T2", "JF"}:
            cur["venue"] = val
        elif tag == "DO":
            cur["doi"] = val
        elif tag == "AB":
            cur["abstract"] = val
        elif tag == "ER":
            if cur.get("title"):
                out.append(cur)
            cur = {"authors": []}
    if cur.get("title"):
        out.append(cur)
    return out


async def import_bibtex_or_ris(
    conn: aiosqlite.Connection,
    *,
    data_dir: Path,
    project_id: str,
    project_root: Path,
    raw_text: str,
    purpose: str = "background",
) -> dict[str, Any]:
    """Import BibTeX or RIS entries into SQLite `papers`/`project_papers` and sync `references.bib`."""
    entries = _parse_bibtex_entries(raw_text) if "@" in raw_text else _parse_ris_entries(raw_text)
    imported: list[dict[str, Any]] = []
    for e in entries:
        res = await upsert_paper_and_link(
            conn,
            data_dir=data_dir,
            project_id=project_id,
            project_root=project_root,
            title=str(e.get("title") or "Untitled"),
            authors=e.get("authors") or [],
            year=e.get("year"),
            venue=str(e.get("venue") or ""),
            doi=e.get("doi"),
            pmid=e.get("pmid"),
            arxiv_id=e.get("arxiv_id"),
            abstract=str(e.get("abstract") or ""),
            source_db="bibtex_import" if "@" in raw_text else "ris_import",
            purpose=purpose,
            citation_key=e.get("citation_key"),
            sync_bib=False,
        )
        imported.append(res)
    if imported:
        bib = await sync_project_bibtex(conn, project_id=project_id, project_root=project_root)
    else:
        bib = {"bib_path": "manuscript/references.bib", "entry_count": 0, "skipped": True}
    return {"imported_count": len(imported), "papers": imported, "bibtex": bib}


PAPER_SORT_SQL: dict[str, str] = {
    "recent": "pp.added_at DESC, p.id ASC",
    "year_desc": "(p.year IS NULL) ASC, p.year DESC, pp.added_at DESC, p.id ASC",
    "year_asc": "(p.year IS NULL) ASC, p.year ASC, pp.added_at DESC, p.id ASC",
    "title_asc": "LOWER(p.title) ASC, p.id ASC",
    "purpose_asc": "CASE pp.purpose WHEN 'core-cited' THEN 0 WHEN 'protocol-advisory' THEN 1 WHEN 'background' THEN 2 ELSE 3 END, pp.added_at DESC, p.id ASC",
}

VALID_PAPER_PDF_STATUSES: frozenset[str] = frozenset({"all", "has_pdf", "oa_available", "no_pdf"})

_PDF_STATUS_SQL: dict[str, str] = {
    "has_pdf": "(COALESCE(pp.symlink_path, '') != '' OR COALESCE(p.local_file_path, '') != '' OR LENGTH(COALESCE(pf.extracted_text, '')) > 0)",
    "oa_available": "(COALESCE(p.oa_pdf_url, '') != '' AND COALESCE(pp.symlink_path, '') = '' AND COALESCE(p.local_file_path, '') = '' AND LENGTH(COALESCE(pf.extracted_text, '')) = 0)",
    "no_pdf": "(COALESCE(pp.symlink_path, '') = '' AND COALESCE(p.local_file_path, '') = '' AND LENGTH(COALESCE(pf.extracted_text, '')) = 0)",
}

VALID_PAYWALL_STATUS_FILTERS: frozenset[str] = frozenset(
    {"all", "open", "closed", "queued", "opened", "resolved", "skipped"}
)

PAYWALL_SORT_SQL: dict[str, str] = {
    "priority_asc": "priority ASC, created_at ASC, id ASC",
    "recent": "created_at DESC, id ASC",
    "title_asc": "LOWER(title) ASC, id ASC",
}


def _norm_paper_key(doi: Any, title: Any) -> str:
    d = str(doi or "").strip().lower()
    if d:
        return f"doi:{d}"
    return f"title:{str(title or '').strip().lower()}"


async def _build_project_papers_where(
    conn: aiosqlite.Connection,
    project_id: str,
    *,
    purpose: str | None = None,
    query: str = "",
    paper_id: str | None = None,
    pdf_status: str = "all",
) -> tuple[str, list[Any]]:
    params: list[Any] = [project_id]
    clauses = ["pp.project_id = ?"]
    if paper_id:
        clauses.append("p.id = ?")
        params.append(paper_id)
    if purpose:
        clauses.append("pp.purpose = ?")
        params.append(purpose)
    pdf_key = (pdf_status or "all").strip().lower()
    if pdf_key not in VALID_PAPER_PDF_STATUSES:
        raise ValueError(
            f"Invalid pdf_status {pdf_status!r}; expected one of {sorted(VALID_PAPER_PDF_STATUSES)}."
        )
    if pdf_key != "all":
        clauses.append(_PDF_STATUS_SQL[pdf_key])

    q_clean = (query or "").strip()
    if q_clean:
        fts_tokens = " ".join(re.findall(r"[A-Za-z0-9]+", q_clean))
        fts_ok = False
        if fts_tokens:
            try:
                cur_fts = await conn.execute(
                    "SELECT 1 FROM papers_fts WHERE papers_fts MATCH ? LIMIT 1",
                    (fts_tokens,),
                )
                fts_ok = (await cur_fts.fetchone()) is not None
                await cur_fts.close()
            except Exception:
                fts_ok = False
        like = f"%{q_clean.lower()}%"
        if fts_ok:
            clauses.append(
                "(p.id IN (SELECT paper_id FROM papers_fts WHERE papers_fts MATCH ?) OR LOWER(p.title) LIKE ? OR LOWER(p.abstract) LIKE ? OR LOWER(COALESCE(p.doi, '')) LIKE ? OR LOWER(COALESCE(pp.citation_key, '')) LIKE ?)"
            )
            params.extend([fts_tokens, like, like, like, like])
        else:
            clauses.append(
                "(LOWER(p.title) LIKE ? OR LOWER(p.abstract) LIKE ? OR LOWER(COALESCE(p.doi, '')) LIKE ? OR LOWER(COALESCE(pp.citation_key, '')) LIKE ?)"
            )
            params.extend([like, like, like, like])

    return " AND ".join(clauses), params


async def count_project_papers(
    conn: aiosqlite.Connection,
    project_id: str,
    *,
    purpose: str | None = None,
    query: str = "",
    paper_id: str | None = None,
    pdf_status: str = "all",
) -> int:
    """Count papers linked to `project_id` matching the same filters as `list_project_papers`."""
    where_sql, params = await _build_project_papers_where(
        conn,
        project_id,
        purpose=purpose,
        query=query,
        paper_id=paper_id,
        pdf_status=pdf_status,
    )
    cur = await conn.execute(
        f"""
        SELECT COUNT(*) AS cnt
        FROM project_papers pp
        JOIN papers p ON p.id = pp.paper_id
        LEFT JOIN paper_fulltext pf ON pf.paper_id = p.id
        WHERE {where_sql}
        """,
        params,
    )
    row = await cur.fetchone()
    await cur.close()
    return int(row["cnt"]) if row else 0


async def summarize_project_papers(
    conn: aiosqlite.Connection,
    project_id: str,
) -> dict[str, Any]:
    """Return unfiltered project-wide SQL aggregates and lightweight saved keys."""
    purpose_counts: dict[str, int] = {
        "core-cited": 0,
        "protocol-advisory": 0,
        "background": 0,
        "excluded": 0,
        "other": 0,
    }
    cur_p = await conn.execute(
        "SELECT pp.purpose, COUNT(*) AS cnt FROM project_papers pp WHERE pp.project_id = ? GROUP BY pp.purpose",
        (project_id,),
    )
    total = 0
    for r in await cur_p.fetchall():
        cnt = int(r["cnt"])
        total += cnt
        key = str(r["purpose"] or "")
        if key in purpose_counts:
            purpose_counts[key] += cnt
        else:
            purpose_counts["other"] += cnt
    await cur_p.close()

    cur_pdf = await conn.execute(
        f"""
        SELECT
            COALESCE(SUM(CASE WHEN {_PDF_STATUS_SQL['has_pdf']} THEN 1 ELSE 0 END), 0) AS has_pdf,
            COALESCE(SUM(CASE WHEN {_PDF_STATUS_SQL['oa_available']} THEN 1 ELSE 0 END), 0) AS oa_available,
            COALESCE(SUM(CASE WHEN {_PDF_STATUS_SQL['no_pdf']} THEN 1 ELSE 0 END), 0) AS no_pdf
        FROM project_papers pp
        JOIN papers p ON p.id = pp.paper_id
        LEFT JOIN paper_fulltext pf ON pf.paper_id = p.id
        WHERE pp.project_id = ?
        """,
        (project_id,),
    )
    pdf_row = await cur_pdf.fetchone()
    await cur_pdf.close()
    pdf_counts = {
        "has_pdf": int(pdf_row["has_pdf"]) if pdf_row else 0,
        "oa_available": int(pdf_row["oa_available"]) if pdf_row else 0,
        "no_pdf": int(pdf_row["no_pdf"]) if pdf_row else 0,
    }

    cur_y = await conn.execute(
        """
        SELECT p.year, COUNT(*) AS cnt
        FROM project_papers pp
        JOIN papers p ON p.id = pp.paper_id
        WHERE pp.project_id = ? AND p.year IS NOT NULL AND p.year >= 1900 AND p.year <= 2100
        GROUP BY p.year
        ORDER BY p.year ASC
        """,
        (project_id,),
    )
    year_counts = [{"year": int(r["year"]), "count": int(r["cnt"])} for r in await cur_y.fetchall()]
    await cur_y.close()

    cur_k = await conn.execute(
        """
        SELECT p.doi, p.title
        FROM project_papers pp
        JOIN papers p ON p.id = pp.paper_id
        WHERE pp.project_id = ?
        """,
        (project_id,),
    )
    saved_key_set: set[str] = set()
    for r in await cur_k.fetchall():
        doi_clean = str(r["doi"] or "").strip().lower()
        title_clean = str(r["title"] or "").strip().lower()
        if doi_clean:
            saved_key_set.add(f"doi:{doi_clean}")
        if title_clean:
            saved_key_set.add(f"title:{title_clean}")
    await cur_k.close()

    return {
        "total": total,
        "purpose_counts": purpose_counts,
        "pdf_counts": pdf_counts,
        "year_counts": year_counts,
        "saved_keys": sorted(saved_key_set),
    }


async def list_project_papers(
    conn: aiosqlite.Connection,
    project_id: str,
    *,
    purpose: str | None = None,
    query: str = "",
    sort: str = "recent",
    pdf_status: str = "all",
    include_abstract: bool = True,
    paper_id: str | None = None,
    include_fulltext: bool = False,
    fulltext_offset: int = 0,
    fulltext_max_chars: int = 12000,
    limit: int | None = None,
    offset: int = 0,
) -> list[dict[str, Any]]:
    sort_key = (sort or "recent").strip().lower()
    if sort_key not in PAPER_SORT_SQL:
        raise ValueError(
            f"Invalid sort {sort!r}; expected one of {sorted(PAPER_SORT_SQL)}."
        )
    where_sql, params = await _build_project_papers_where(
        conn,
        project_id,
        purpose=purpose,
        query=query,
        paper_id=paper_id,
        pdf_status=pdf_status,
    )
    order_sql = PAPER_SORT_SQL[sort_key]
    ft_select = ", pf.extracted_text AS _extracted_text" if include_fulltext else ""
    sql = f"""
        SELECT p.*, pp.purpose, pp.reading_status, pp.citation_key, pp.symlink_path, pp.notes, pp.added_at,
               LENGTH(COALESCE(pf.extracted_text, '')) AS fulltext_chars{ft_select}
        FROM project_papers pp
        JOIN papers p ON p.id = pp.paper_id
        LEFT JOIN paper_fulltext pf ON pf.paper_id = p.id
        WHERE {where_sql}
        ORDER BY {order_sql}
    """
    if limit is not None:
        sql += " LIMIT ? OFFSET ?"
        params.extend([max(1, min(5000, int(limit))), max(0, int(offset))])

    cur = await conn.execute(sql, params)
    rows = await cur.fetchall()
    await cur.close()
    ft_off = max(0, int(fulltext_offset))
    ft_max = max(100, min(150_000, int(fulltext_max_chars)))
    out: list[dict[str, Any]] = []
    for r in rows:
        item = dict(r)
        raw_ft = item.pop("_extracted_text", None)
        ft_chars = int(item.get("fulltext_chars") or 0)
        item["fulltext_chars"] = ft_chars
        item["has_fulltext"] = ft_chars > 0
        if include_fulltext:
            full_str = str(raw_ft or "")
            item["fulltext"] = full_str[ft_off : ft_off + ft_max]
            item["fulltext_offset"] = ft_off
            item["fulltext_truncated"] = (ft_off + ft_max) < len(full_str)
        item["authors"] = json.loads(item.pop("authors_json") or "[]")
        item["is_retracted"] = bool(item["is_retracted"])
        item["is_oa"] = bool(item.get("is_oa"))
        if not include_abstract:
            item.pop("abstract", None)
        out.append(item)
    return out


_PRIORITY_LABEL_MAP: dict[str, int] = {
    "critical": 1,
    "urgent": 1,
    "high": 1,
    "medium": 2,
    "normal": 2,
    "low": 3,
}


def _parse_priority(val: Any) -> int:
    if val is None or val == "":
        return 2
    if isinstance(val, bool):
        return 2
    if isinstance(val, int):
        return max(1, min(3, val))
    if isinstance(val, float):
        return max(1, min(3, int(val)))
    s = str(val).strip().lower()
    if s in _PRIORITY_LABEL_MAP:
        return _PRIORITY_LABEL_MAP[s]
    try:
        return max(1, min(3, int(s)))
    except ValueError:
        return 2


async def queue_paywalled_papers(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    items: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Add gated papers needing manual institutional download to `paywall_queue` (deduplicated against open items)."""
    cur_ex = await conn.execute(
        "SELECT id, doi, publisher_url FROM paywall_queue WHERE project_id = ? AND status IN ('queued', 'opened')",
        (project_id,),
    )
    existing_dois: set[str] = set()
    existing_urls: set[str] = set()
    for r in await cur_ex.fetchall():
        if r["doi"]:
            existing_dois.add(str(r["doi"]).strip().lower())
        if r["publisher_url"]:
            existing_urls.add(str(r["publisher_url"]).strip().lower())
    await cur_ex.close()

    now = _utc_now_iso()
    created: list[dict[str, Any]] = []
    for raw in items:
        doi = (raw.get("doi") or "").strip().lower() or None
        url = str(raw.get("publisher_url") or (f"https://doi.org/{doi}" if doi else "")).strip()
        if not url:
            continue
        url_l = url.lower()
        if (doi and doi in existing_dois) or (url_l in existing_urls):
            continue
        qid = str(uuid.uuid4())
        await conn.execute(
            """
            INSERT INTO paywall_queue (
                id, project_id, paper_id, title, authors_json, doi, publisher_url,
                abstract, rationale, priority, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)
            """,
            (
                qid,
                project_id,
                raw.get("paper_id"),
                str(raw.get("title", "Untitled Paper")),
                json.dumps(raw.get("authors", [])),
                doi,
                url,
                str(raw.get("abstract", "")),
                str(raw.get("rationale", "")),
                _parse_priority(raw.get("priority", 2)),
                now,
            ),
        )
        if doi:
            existing_dois.add(doi)
        existing_urls.add(url_l)
        created.append({"id": qid, "title": raw.get("title"), "doi": doi, "publisher_url": url, "status": "queued"})
    await conn.commit()
    return created


async def list_paywall_queue(
    conn: aiosqlite.Connection,
    project_id: str,
    *,
    query: str = "",
    status: str = "all",
    sort: str = "priority_asc",
    limit: int | None = None,
    offset: int = 0,
) -> dict[str, Any]:
    """List paywall queue entries with optional filtering, sorting, pagination, counts, and open keys."""
    status_key = (status or "all").strip().lower()
    if status_key not in VALID_PAYWALL_STATUS_FILTERS:
        raise ValueError(
            f"Invalid paywall status filter {status!r}; expected one of {sorted(VALID_PAYWALL_STATUS_FILTERS)}."
        )
    sort_key = (sort or "priority_asc").strip().lower()
    if sort_key not in PAYWALL_SORT_SQL:
        raise ValueError(
            f"Invalid paywall sort {sort!r}; expected one of {sorted(PAYWALL_SORT_SQL)}."
        )

    clauses = ["project_id = ?"]
    params: list[Any] = [project_id]
    if status_key == "open":
        clauses.append("status IN ('queued', 'opened')")
    elif status_key == "closed":
        clauses.append("status IN ('resolved', 'skipped')")
    elif status_key != "all":
        clauses.append("status = ?")
        params.append(status_key)

    q_clean = (query or "").strip()
    if q_clean:
        like = f"%{q_clean.lower()}%"
        clauses.append(
            "(LOWER(title) LIKE ? OR LOWER(COALESCE(doi, '')) LIKE ? OR LOWER(COALESCE(rationale, '')) LIKE ?)"
        )
        params.extend([like, like, like])

    where_sql = " AND ".join(clauses)
    cur_t = await conn.execute(
        f"SELECT COUNT(*) AS cnt FROM paywall_queue WHERE {where_sql}",
        params,
    )
    t_row = await cur_t.fetchone()
    await cur_t.close()
    total = int(t_row["cnt"]) if t_row else 0

    sql = f"SELECT * FROM paywall_queue WHERE {where_sql} ORDER BY {PAYWALL_SORT_SQL[sort_key]}"
    row_params = list(params)
    if limit is not None:
        bounded = max(1, min(5000, int(limit)))
        off = max(0, int(offset))
        sql += " LIMIT ? OFFSET ?"
        row_params.extend([bounded, off])
    cur = await conn.execute(sql, row_params)
    rows = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    for r in rows:
        r["authors"] = json.loads(r.pop("authors_json") or "[]")

    cur_cnt = await conn.execute(
        """
        SELECT
            COALESCE(SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END), 0) AS queued,
            COALESCE(SUM(CASE WHEN status = 'opened' THEN 1 ELSE 0 END), 0) AS opened,
            COALESCE(SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END), 0) AS resolved,
            COALESCE(SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END), 0) AS skipped
        FROM paywall_queue
        WHERE project_id = ?
        """,
        (project_id,),
    )
    c_row = await cur_cnt.fetchone()
    await cur_cnt.close()
    queued_c = int(c_row["queued"]) if c_row else 0
    opened_c = int(c_row["opened"]) if c_row else 0
    resolved_c = int(c_row["resolved"]) if c_row else 0
    skipped_c = int(c_row["skipped"]) if c_row else 0
    counts = {
        "queued": queued_c,
        "opened": opened_c,
        "resolved": resolved_c,
        "skipped": skipped_c,
        "open": queued_c + opened_c,
        "closed": resolved_c + skipped_c,
        "all": queued_c + opened_c + resolved_c + skipped_c,
    }

    cur_ok = await conn.execute(
        "SELECT doi, title FROM paywall_queue WHERE project_id = ? AND status IN ('queued', 'opened')",
        (project_id,),
    )
    queued_key_set: set[str] = set()
    for r in await cur_ok.fetchall():
        doi_clean = str(r["doi"] or "").strip().lower()
        title_clean = str(r["title"] or "").strip().lower()
        if doi_clean:
            queued_key_set.add(f"doi:{doi_clean}")
        if title_clean:
            queued_key_set.add(f"title:{title_clean}")
    await cur_ok.close()

    return {
        "items": rows,
        "total": total,
        "counts": counts,
        "queued_keys": sorted(queued_key_set),
    }


async def get_next_paywall_batch(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    batch_size: int = 10,
    mark_opened: bool = False,
    include_opened: bool = True,
) -> list[dict[str, Any]]:
    """Return queued (or queued+opened when `not mark_opened and include_opened`) paywall items."""
    if mark_opened or not include_opened:
        bounded = max(1, min(10, int(batch_size)))
        status_clause = "status = 'queued'"
    else:
        bounded = max(1, min(50, int(batch_size)))
        status_clause = "status IN ('queued', 'opened')"
    cur = await conn.execute(
        f"""
        SELECT * FROM paywall_queue
        WHERE project_id = ? AND {status_clause}
        ORDER BY priority ASC, created_at ASC
        LIMIT ?
        """,
        (project_id, bounded),
    )
    rows = [dict(r) for r in await cur.fetchall()]
    await cur.close()
    if mark_opened and rows:
        ids = [r["id"] for r in rows]
        placeholders = ",".join("?" for _ in ids)
        await conn.execute(
            f"UPDATE paywall_queue SET status = 'opened' WHERE id IN ({placeholders})",
            ids,
        )
        await conn.commit()
        for r in rows:
            r["status"] = "opened"
    for r in rows:
        r["authors"] = json.loads(r.pop("authors_json") or "[]")
    return rows


async def resolve_paywalled_papers(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    queue_ids: list[str] | None = None,
    dois: list[str] | None = None,
    all_open: bool = False,
    status: str = "resolved",
    delete: bool = False,
    note: str = "",
) -> dict[str, Any]:
    """Resolve, skip, reopen, or delete paywall queue entries strictly scoped to `project_id`."""
    valid_statuses = {"resolved", "skipped", "queued", "opened"}
    clean_status = (status or "resolved").strip().lower()
    if not delete and clean_status not in valid_statuses:
        raise ValueError(f"Invalid paywall status {status!r}; expected one of {sorted(valid_statuses)}.")

    affected_ids: list[str] = []
    if all_open:
        cur = await conn.execute(
            "SELECT id FROM paywall_queue WHERE project_id = ? AND status IN ('queued', 'opened')",
            (project_id,),
        )
        affected_ids = [str(r["id"]) for r in await cur.fetchall()]
        await cur.close()
    else:
        seen: set[str] = set()
        if queue_ids:
            ph = ",".join("?" for _ in queue_ids)
            cur = await conn.execute(
                f"SELECT id FROM paywall_queue WHERE project_id = ? AND id IN ({ph})",
                [project_id, *queue_ids],
            )
            for r in await cur.fetchall():
                rid = str(r["id"])
                if rid not in seen:
                    seen.add(rid)
                    affected_ids.append(rid)
            await cur.close()
        if dois:
            norm_dois = [str(d).strip().lower() for d in dois if str(d).strip()]
            if norm_dois:
                ph = ",".join("?" for _ in norm_dois)
                cur = await conn.execute(
                    f"SELECT id FROM paywall_queue WHERE project_id = ? AND LOWER(COALESCE(doi, '')) IN ({ph})",
                    [project_id, *norm_dois],
                )
                for r in await cur.fetchall():
                    rid = str(r["id"])
                    if rid not in seen:
                        seen.add(rid)
                        affected_ids.append(rid)
                await cur.close()

    if affected_ids:
        ph = ",".join("?" for _ in affected_ids)
        if delete:
            await conn.execute(
                f"DELETE FROM paywall_queue WHERE project_id = ? AND id IN ({ph})",
                [project_id, *affected_ids],
            )
        else:
            now_iso = _utc_now_iso()
            resolved_at = now_iso if clean_status in {"resolved", "skipped"} else None
            clean_note = note.strip()
            if clean_note:
                await conn.execute(
                    f"""
                    UPDATE paywall_queue
                    SET status = ?,
                        resolved_at = ?,
                        rationale = CASE
                            WHEN COALESCE(rationale, '') = '' THEN ?
                            ELSE rationale || ' | ' || ?
                        END
                    WHERE project_id = ? AND id IN ({ph})
                    """,
                    [clean_status, resolved_at, clean_note, clean_note, project_id, *affected_ids],
                )
            else:
                await conn.execute(
                    f"""
                    UPDATE paywall_queue
                    SET status = ?, resolved_at = ?
                    WHERE project_id = ? AND id IN ({ph})
                    """,
                    [clean_status, resolved_at, project_id, *affected_ids],
                )
        await conn.commit()

    cur_rem = await conn.execute(
        "SELECT COUNT(*) AS cnt FROM paywall_queue WHERE project_id = ? AND status IN ('queued', 'opened')",
        (project_id,),
    )
    rem_row = await cur_rem.fetchone()
    await cur_rem.close()
    return {
        "updated_count": len(affected_ids),
        "remaining_open_count": int(rem_row["cnt"]) if rem_row else 0,
        "affected_ids": affected_ids,
    }


async def resolve_paywall_upload(
    conn: aiosqlite.Connection,
    *,
    data_dir: Path,
    project_id: str,
    project_root: Path,
    queue_id: str | None,
    filename: str,
    pdf_bytes: bytes,
) -> dict[str, Any]:
    """Match an uploaded institutional PDF to a paywall queue entry (filename or PDF text) and store deduplicated."""
    target_row: dict[str, Any] | None = None
    if queue_id:
        cur = await conn.execute(
            "SELECT * FROM paywall_queue WHERE id = ? AND project_id = ?",
            (queue_id, project_id),
        )
        r = await cur.fetchone()
        await cur.close()
        if r is not None:
            target_row = dict(r)
    else:
        stem = Path(filename).stem.lower()
        stem_tokens = {w for w in re.findall(r"[a-z0-9]+", stem) if len(w) > 3}
        cur = await conn.execute(
            "SELECT * FROM paywall_queue WHERE project_id = ? AND status IN ('queued','opened')",
            (project_id,),
        )
        open_rows = [dict(r) for r in await cur.fetchall()]
        await cur.close()
        best_score = 0.0
        for d in open_rows:
            doi = (d.get("doi") or "").lower().strip()
            doi_slug = doi.replace("/", "_")
            if doi and (doi in stem or doi_slug in stem):
                target_row = d
                break
            title_tokens = {w for w in re.findall(r"[a-z0-9]+", str(d.get("title") or "").lower()) if len(w) > 3}
            if len(title_tokens) >= 4 and stem_tokens:
                overlap = len(title_tokens & stem_tokens)
                jaccard = overlap / max(1, len(title_tokens | stem_tokens))
                if overlap >= 4 and jaccard >= 0.6 and jaccard > best_score:
                    best_score = jaccard
                    target_row = d
        if target_row is None and open_rows and Path(filename).suffix.lower() == ".pdf":
            import tempfile

            with tempfile.NamedTemporaryFile(suffix=".pdf", delete=True) as tmp:
                tmp.write(pdf_bytes)
                tmp.flush()
                head_text = (await asyncio.to_thread(_extract_pdf_text_sync, Path(tmp.name), 3000)).lower()
            if head_text:
                for d in open_rows:
                    doi_raw = (d.get("doi") or "").strip().lower()
                    if doi_raw and doi_raw in head_text:
                        target_row = d
                        break
                    title_words = [w for w in re.findall(r"[a-z0-9]+", str(d.get("title") or "").lower()) if len(w) > 3]
                    if len(title_words) >= 4:
                        head_hits = sum(1 for w in title_words[:8] if w in head_text)
                        if head_hits / min(8, len(title_words)) >= 0.7:
                            target_row = d
                            break

    title = target_row["title"] if target_row else Path(filename).stem
    doi = target_row["doi"] if target_row else None
    authors: list[Any] = []
    if target_row and target_row.get("authors_json"):
        try:
            parsed_authors = json.loads(target_row["authors_json"])
            if isinstance(parsed_authors, list):
                authors = parsed_authors
        except (ValueError, TypeError):
            authors = []
    linked = await upsert_paper_and_link(
        conn,
        data_dir=data_dir,
        project_id=project_id,
        project_root=project_root,
        title=title,
        authors=authors,
        doi=doi,
        source_db="institutional_upload",
        purpose="core-cited",
        pdf_bytes=pdf_bytes,
        file_ext=Path(filename).suffix.lower() or ".pdf",
    )
    if target_row:
        await conn.execute(
            "UPDATE paywall_queue SET status = 'resolved', paper_id = ?, resolved_at = ? WHERE id = ?",
            (linked["paper_id"], _utc_now_iso(), target_row["id"]),
        )
        await conn.commit()
    return {**linked, "resolved_queue_id": target_row["id"] if target_row else None}
