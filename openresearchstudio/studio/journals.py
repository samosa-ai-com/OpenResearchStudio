"""Journal starter pack loader, template request queue, checklists & submission bundler."""

from __future__ import annotations

import json
import uuid
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite
import yaml

from openresearchstudio.studio.path_security import atomic_write_bytes


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def list_domain_packs(
    domain_packs_dir: Path,
    *,
    enabled_packs: set[str] | list[str] | None = None,
) -> list[dict[str, Any]]:
    """Discover installed domain packs from `domain_packs/*/pack.yaml`."""
    enabled_set = set(enabled_packs) if enabled_packs is not None else None
    packs: list[dict[str, Any]] = []
    if not domain_packs_dir.exists():
        return packs
    for pack_dir in sorted(p for p in domain_packs_dir.iterdir() if p.is_dir()):
        manifest_path = pack_dir / "pack.yaml"
        meta: dict[str, Any] = {}
        if manifest_path.exists():
            loaded = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                meta = loaded
        pack_id = str(meta.get("id") or pack_dir.name).strip()
        label = str(meta.get("label") or pack_id.replace("-", " ").title()).strip()
        short_label = str(meta.get("short_label") or label).strip()
        skills_count = sum(1 for _ in (pack_dir / "skills").rglob("SKILL.md")) if (pack_dir / "skills").exists() else 0
        journals_count = sum(1 for _ in (pack_dir / "journals").glob("*.yaml")) if (pack_dir / "journals").exists() else 0
        checklists_count = sum(1 for _ in (pack_dir / "checklists").glob("*.yaml")) if (pack_dir / "checklists").exists() else 0
        packs.append(
            {
                "id": pack_id,
                "group": str(meta.get("group") or "other").strip(),
                "label": label,
                "short_label": short_label,
                "description": str(meta.get("description") or "").strip(),
                "skill_preset": meta.get("skill_preset"),
                "order": int(meta.get("order", 100)),
                "enabled": True if enabled_set is None else (pack_id in enabled_set),
                "skills_count": skills_count,
                "journals_count": journals_count,
                "checklists_count": checklists_count,
            }
        )
    packs.sort(key=lambda x: (x["order"], x["id"]))
    return packs


def _resolve_pack_dirs(
    domain_packs_dir: Path,
    domain_pack: str | None,
    secondary_domain_packs: list[str] | None = None,
) -> list[Path]:
    raw_dp = (domain_pack or "").strip()
    dp_low = raw_dp.lower()
    if dp_low in ("", "all", "*", "general") and not secondary_domain_packs:
        packs = list_domain_packs(domain_packs_dir)
        return [domain_packs_dir / p["id"] for p in packs]
    ordered_ids: list[str] = []
    seen: set[str] = set()
    for token in [*raw_dp.split(","), *(secondary_domain_packs or [])]:
        tid = token.strip()
        if not tid or tid.lower() in ("all", "*", "general", "auto") or tid in seen:
            continue
        seen.add(tid)
        ordered_ids.append(tid)
    if not ordered_ids:
        packs = list_domain_packs(domain_packs_dir)
        return [domain_packs_dir / p["id"] for p in packs]
    return [domain_packs_dir / pid for pid in ordered_ids if (domain_packs_dir / pid).is_dir()]


def load_journals(
    domain_packs_dir: Path,
    domain_pack: str = "all",
    *,
    secondary_domain_packs: list[str] | None = None,
    custom_journals_dir: Path | None = None,
) -> list[dict[str, Any]]:
    journals: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for pack_dir in _resolve_pack_dirs(domain_packs_dir, domain_pack, secondary_domain_packs=secondary_domain_packs):
        jdir = pack_dir / "journals"
        if not jdir.exists():
            continue
        for yf in sorted(jdir.glob("*.yaml")):
            data = yaml.safe_load(yf.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                jid = str(data.setdefault("id", yf.stem))
                if jid in seen_ids:
                    continue
                data.setdefault("domain_pack", pack_dir.name)
                data["is_custom"] = False
                seen_ids.add(jid)
                journals.append(data)
    if custom_journals_dir and custom_journals_dir.exists():
        for yf in sorted(custom_journals_dir.glob("*.yaml")):
            data = yaml.safe_load(yf.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                jid = str(data.setdefault("id", yf.stem))
                data.setdefault("domain_pack", "custom")
                data["is_custom"] = True
                if jid in seen_ids:
                    journals = [j for j in journals if j.get("id") != jid]
                journals.append(data)
                seen_ids.add(jid)
    return journals


def save_custom_journal(custom_journals_dir: Path, payload: dict[str, Any]) -> dict[str, Any]:
    import re

    custom_journals_dir.mkdir(parents=True, exist_ok=True)
    raw_id = str(payload.get("id") or payload.get("name") or "").strip().lower()
    jid = re.sub(r"[^a-z0-9]+", "_", raw_id).strip("_")[:48]
    if not jid:
        raise ValueError("Custom journal id or name is required.")
    entry = {
        **payload,
        "id": jid,
        "short_name": str(payload.get("short_name") or payload.get("name") or jid).strip(),
        "checklists": list(payload.get("checklists") or []),
        "is_custom": True,
    }
    out = custom_journals_dir / f"{jid}.yaml"
    out.write_text(yaml.safe_dump(entry, sort_keys=False), encoding="utf-8")
    return entry


def delete_custom_journal(custom_journals_dir: Path, journal_id: str) -> bool:
    import re

    jid = re.sub(r"[^a-z0-9_]+", "", journal_id.lower())
    target = custom_journals_dir / f"{jid}.yaml"
    if not target.is_file():
        return False
    target.unlink()
    return True


def load_checklist(domain_packs_dir: Path, standard: str, domain_pack: str = "all") -> dict[str, Any] | None:
    slug = standard.lower().replace("+", "_plus_").replace("-", "_").replace(" ", "_")
    search_dirs = _resolve_pack_dirs(domain_packs_dir, domain_pack)
    if domain_pack not in ("", "all", "*", "general"):
        search_dirs.extend(d for d in _resolve_pack_dirs(domain_packs_dir, "all") if d not in search_dirs)
    for pack_dir in search_dirs:
        cdir = pack_dir / "checklists"
        for candidate in (cdir / f"{slug}.yaml", cdir / f"{standard.lower()}.yaml"):
            if candidate.exists():
                data = yaml.safe_load(candidate.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    data.setdefault("domain_pack", pack_dir.name)
                    return data
    return None


def list_checklists(
    domain_packs_dir: Path,
    domain_pack: str = "all",
    *,
    secondary_domain_packs: list[str] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for pack_dir in _resolve_pack_dirs(domain_packs_dir, domain_pack, secondary_domain_packs=secondary_domain_packs):
        cdir = pack_dir / "checklists"
        if not cdir.exists():
            continue
        for yf in sorted(cdir.glob("*.yaml")):
            data = yaml.safe_load(yf.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                cid = str(data.setdefault("id", yf.stem))
                if cid in seen_ids:
                    continue
                data.setdefault("domain_pack", pack_dir.name)
                seen_ids.add(cid)
                out.append(data)
    return out


async def get_project_checklists(
    conn: aiosqlite.Connection,
    *,
    project: dict[str, Any],
    domain_packs_dir: Path,
    standard: str | None = None,
) -> dict[str, Any]:
    """Hydrate reporting checklists with saved per-project checked states and notes."""
    from openresearchstudio.studio.domain_inference import parse_secondary_domain_packs

    proj_pack = str(project.get("domain_pack") or "biomedical-engineering")
    sec_packs = parse_secondary_domain_packs(
        project.get("secondary_domain_packs")
        if project.get("secondary_domain_packs") is not None
        else project.get("secondary_domain_packs_json"),
        primary=proj_pack,
    )
    raw_lists = list_checklists(domain_packs_dir, proj_pack, secondary_domain_packs=sec_packs)
    if not raw_lists:
        raw_lists = list_checklists(domain_packs_dir, "all")
    if standard:
        norm_std = standard.strip().lower().replace("+", "_plus_").replace("-", "_").replace(" ", "_")
        raw_lists = [
            cl
            for cl in raw_lists
            if str(cl.get("id") or "").lower() == norm_std
            or str(cl.get("name") or "").lower() == standard.strip().lower()
            or standard.strip().lower() in str(cl.get("id") or "").lower()
            or standard.strip().lower() in str(cl.get("name") or "").lower()
        ]
    cur = await conn.execute(
        "SELECT checklist_id, item_id, checked, note FROM project_checklist_items WHERE project_id = ?",
        (project["id"],),
    )
    saved_map: dict[tuple[str, str], tuple[bool, str]] = {
        (str(r["checklist_id"]), str(r["item_id"])): (bool(r["checked"]), str(r["note"] or ""))
        for r in await cur.fetchall()
    }
    await cur.close()

    total_all = 0
    done_all = 0
    hydrated: list[dict[str, Any]] = []
    for cl in raw_lists:
        cid = str(cl.get("id", ""))
        items_out: list[dict[str, Any]] = []
        done_c = 0
        for it in cl.get("items", []):
            iid = str(it.get("id", ""))
            checked, note = saved_map.get((cid, iid), (bool(it.get("checked", False)), ""))
            if checked:
                done_c += 1
            items_out.append({**it, "checked": checked, "note": note})
        total_c = len(items_out)
        total_all += total_c
        done_all += done_c
        hydrated.append(
            {
                **cl,
                "items": items_out,
                "completed_count": done_c,
                "total_count": total_c,
            }
        )
    return {
        "checklists": hydrated,
        "completed_count": done_all,
        "total_count": total_all,
        "target_journal_id": project.get("target_journal_id"),
        "reporting_standard": project.get("reporting_standard"),
    }


async def update_project_checklist_items(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    updates: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Batch-upsert checklist item states and optional notes for a project."""
    now = _utc_now_iso()
    applied: list[dict[str, Any]] = []
    for upd in updates:
        checklist_id = str(upd.get("checklist_id") or "").strip()
        item_id = str(upd.get("item_id") or "").strip()
        if not checklist_id or not item_id:
            raise ValueError("Each checklist update requires non-empty checklist_id and item_id.")
        has_checked = "checked" in upd and upd.get("checked") is not None
        checked = bool(upd.get("checked", False)) if has_checked else False
        has_note = "note" in upd and upd.get("note") is not None
        note_val = str(upd.get("note") or "") if has_note else ""
        await conn.execute(
            """
            INSERT INTO project_checklist_items (project_id, checklist_id, item_id, checked, note, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(project_id, checklist_id, item_id) DO UPDATE SET
                checked = CASE WHEN ? THEN excluded.checked ELSE project_checklist_items.checked END,
                note = CASE WHEN ? THEN excluded.note ELSE project_checklist_items.note END,
                updated_at = excluded.updated_at
            """,
            (
                project_id,
                checklist_id,
                item_id,
                1 if checked else 0,
                note_val,
                now,
                1 if has_checked else 0,
                1 if has_note else 0,
            ),
        )
        applied.append(
            {
                "checklist_id": checklist_id,
                "item_id": item_id,
                "checked": checked,
                "updated_at": now,
            }
        )
    await conn.commit()
    return applied


def match_journals(
    journals: list[dict[str, Any]],
    *,
    keywords: list[str],
    preferred_format: str | None = None,
) -> list[dict[str, Any]]:
    kw_set = {k.strip().lower() for k in keywords if k.strip()}
    scored: list[dict[str, Any]] = []
    for j in journals:
        scope_tokens = {t.lower() for t in j.get("keywords", [])}
        text_blob = f"{j.get('name', '')} {j.get('scope', '')}".lower()
        hits = sum(1 for kw in kw_set if kw in scope_tokens or kw in text_blob)
        fmt_bonus = 1 if preferred_format and preferred_format.lower() in str(j.get("formats", [])).lower() else 0
        scored.append({**j, "match_score": hits * 10 + fmt_bonus})
    scored.sort(key=lambda x: (-x["match_score"], x.get("name", "")))
    return scored


async def queue_journal_template(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    journal_id: str,
    journal_name: str,
    official_url: str,
    expected_ext: str = ".zip/.cls/.docx",
    notes: str = "",
) -> dict[str, Any]:
    cur_ex = await conn.execute(
        """
        SELECT id, project_id, journal_id, journal_name, official_url, expected_ext, status
        FROM template_queue
        WHERE project_id = ? AND status = 'queued' AND (journal_id = ? OR LOWER(official_url) = LOWER(?))
        LIMIT 1
        """,
        (project_id, journal_id, official_url),
    )
    existing = await cur_ex.fetchone()
    await cur_ex.close()
    if existing is not None:
        return dict(existing)

    tid = str(uuid.uuid4())
    now = _utc_now_iso()
    await conn.execute(
        """
        INSERT INTO template_queue (
            id, project_id, journal_id, journal_name, official_url,
            expected_ext, status, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)
        """,
        (tid, project_id, journal_id, journal_name, official_url, expected_ext, notes, now, now),
    )
    await conn.commit()
    return {
        "id": tid,
        "project_id": project_id,
        "journal_id": journal_id,
        "journal_name": journal_name,
        "official_url": official_url,
        "expected_ext": expected_ext,
        "status": "queued",
    }


async def upload_journal_template(
    conn: aiosqlite.Connection,
    *,
    project_root: Path,
    template_id: str,
    filename: str,
    data: bytes,
    project_id: str | None = None,
) -> dict[str, Any]:
    if project_id:
        cur = await conn.execute(
            "SELECT id FROM template_queue WHERE id = ? AND project_id = ?",
            (template_id, project_id),
        )
    else:
        cur = await conn.execute("SELECT id FROM template_queue WHERE id = ?", (template_id,))
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise KeyError(f"Template queue entry not found: {template_id!r}")

    tpl_dir = project_root / "manuscript" / "template"
    tpl_dir.mkdir(parents=True, exist_ok=True)
    safe_name = Path(filename).name
    out_path = tpl_dir / safe_name
    atomic_write_bytes(out_path, data)
    now = _utc_now_iso()
    if project_id:
        cur_u = await conn.execute(
            "UPDATE template_queue SET status = 'uploaded', uploaded_path = ?, updated_at = ? WHERE id = ? AND project_id = ?",
            (f"manuscript/template/{safe_name}", now, template_id, project_id),
        )
    else:
        cur_u = await conn.execute(
            "UPDATE template_queue SET status = 'uploaded', uploaded_path = ?, updated_at = ? WHERE id = ?",
            (f"manuscript/template/{safe_name}", now, template_id),
        )
    rc = cur_u.rowcount
    await cur_u.close()
    await conn.commit()
    if rc == 0:
        raise KeyError(f"Template queue entry not found: {template_id!r}")
    return {"id": template_id, "status": "uploaded", "uploaded_path": f"manuscript/template/{safe_name}"}


_SKIP_LATEX_SUFFIXES = frozenset(
    {
        ".aux",
        ".log",
        ".out",
        ".blg",
        ".bbl",
        ".fls",
        ".fdb_latexmk",
        ".toc",
        ".lof",
        ".lot",
        ".nav",
        ".snm",
    }
)
_SUBMISSION_DOC_SUFFIXES = frozenset({".md", ".txt", ".pdf", ".docx"})


def _is_latex_scratch(path: Path) -> bool:
    name_l = path.name.lower()
    return name_l.endswith(".synctex.gz") or path.suffix.lower() in _SKIP_LATEX_SUFFIXES


def export_submission_bundle(
    *,
    project: dict[str, Any],
    auditor_results: dict[str, Any],
    db_snapshot: dict[str, Any] | None = None,
    data_dir: Path | None = None,
    include_ai_publication: bool = False,
    include_reproducibility_code: bool = False,
    draft_unapproved: bool = False,
) -> dict[str, Any]:
    """Package manuscript, checklists, reviews, optional AI-readable twin, and verifiable SHA-256 manifest into a zip."""
    import hashlib

    from openresearchstudio.studio.dual_pub import (
        ReleaseSigningService,
        build_release_ai_publication,
    )
    from openresearchstudio.studio.provenance import sha256_bytes

    root = Path(project["root_path"])
    sub_dir = root / "submission"
    sub_dir.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    bundle_name = f"{project['slug']}_submission_{ts}.zip"
    bundle_path = sub_dir / bundle_name

    # Collect human submission entries
    human_files: list[tuple[Path, str]] = []
    for folder in ("manuscript", "figures", "reviews"):
        fdir = root / folder
        if not fdir.exists():
            continue
        for p in sorted(fdir.rglob("*")):
            if p.is_file() and not _is_latex_scratch(p):
                human_files.append((p, p.relative_to(root).as_posix()))
    for p in sorted(sub_dir.iterdir()):
        if (
            p.is_file()
            and p.name != "provenance_bundle.json"
            and not p.name.lower().endswith(".zip")
            and p.suffix.lower() in _SUBMISSION_DOC_SUFFIXES
        ):
            human_files.append((p, p.relative_to(root).as_posix()))

    # Optional bounded non-PHI reproducibility code & results
    code_files: list[tuple[Path, str]] = []
    if include_reproducibility_code:
        for folder in ("src", "protocol", "results"):
            fdir = root / folder
            if not fdir.exists():
                continue
            for p in sorted(fdir.rglob("*")):
                if not p.is_file() or p.is_symlink():
                    continue
                if any(part in {"__pycache__", ".venv", "venv", "node_modules"} for part in p.parts):
                    continue
                try:
                    if p.stat().st_size > 10 * 1024 * 1024:
                        continue
                except OSError:
                    continue
                code_files.append((p, p.relative_to(root).as_posix()))

    # Build entry bytes map so root_hash & SHA256SUMS.txt are 100% verifiable from the ZIP alone (no host symlink leaks)
    entry_hashes: dict[str, str] = {}
    included: list[str] = []
    ai_files: dict[str, bytes] = {}
    if include_ai_publication:
        ai_files = build_release_ai_publication(
            project,
            auditor_results=auditor_results,
            db_snapshot=db_snapshot,
            included_human_paths=[arc for _, arc in human_files],
            extra_code_paths=[arc for _, arc in code_files],
        )

    with zipfile.ZipFile(bundle_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for fp, arc in human_files + code_files:
            raw = fp.read_bytes()
            zf.writestr(arc, raw)
            entry_hashes[arc] = sha256_bytes(raw)
            included.append(arc)
        for arc, raw in sorted(ai_files.items()):
            zf.writestr(arc, raw)
            entry_hashes[arc] = sha256_bytes(raw)
            included.append(arc)

        # Compute deterministic root_hash strictly over sorted ZIP entries
        rh = hashlib.sha256()
        rh.update(b"ORS-BUNDLE-v1\0")
        for arc in sorted(entry_hashes):
            rh.update(f"{arc}\0{entry_hashes[arc]}\n".encode())
        bundle_root_hash = rh.hexdigest()

        provenance_doc: dict[str, Any] = {
            "project": project["slug"],
            "exported_at": ts,
            "root_hash": bundle_root_hash,
            "bundle_hash_scope": "zip_entries_only",
            "file_count": len(entry_hashes),
            "files": [{"path": arc, "sha256": entry_hashes[arc]} for arc in sorted(entry_hashes)],
            "include_ai_publication": include_ai_publication,
            "include_reproducibility_code": include_reproducibility_code,
            "draft_unapproved": draft_unapproved,
            "auditors": auditor_results,
        }
        prov_bytes = json.dumps(provenance_doc, indent=2).encode("utf-8")
        prov_path = sub_dir / "provenance_bundle.json"
        prov_path.write_bytes(prov_bytes)
        zf.writestr("provenance_bundle.json", prov_bytes)
        entry_hashes["provenance_bundle.json"] = sha256_bytes(prov_bytes)
        included.append("provenance_bundle.json")

        signing_fp: str | None = None
        if include_ai_publication:
            sums_lines = [f"{entry_hashes[arc]}  {arc}" for arc in sorted(entry_hashes)]
            sums_bytes = ("\n".join(sums_lines) + "\n").encode("utf-8")
            zf.writestr("SHA256SUMS.txt", sums_bytes)
            included.append("SHA256SUMS.txt")
            if data_dir is not None:
                try:
                    signer = ReleaseSigningService.from_data_dir(data_dir)
                    sig_b64 = signer.sign_bytes(sums_bytes)
                    zf.writestr("SHA256SUMS.txt.sig", (sig_b64 + "\n").encode("ascii"))
                    zf.writestr("ORS_SIGNING_KEY.pub", signer.public_pem)
                    included.extend(["SHA256SUMS.txt.sig", "ORS_SIGNING_KEY.pub"])
                    signing_fp = signer.key_fingerprint
                except Exception:
                    pass

    return {
        "bundle_path": str(bundle_path),
        "rel_path": f"submission/{bundle_name}",
        "root_hash": bundle_root_hash,
        "included_files": len(included),
        "included_paths": included,
        "include_ai_publication": include_ai_publication,
        "include_reproducibility_code": include_reproducibility_code,
        "signing_key_fingerprint": signing_fp,
    }
