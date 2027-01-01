"""Fast, read-only global Studio search across workspace files and SQLite research records."""

from __future__ import annotations

from pathlib import Path
from typing import Any
from urllib.parse import quote

import aiosqlite

from openresearchstudio.studio.projects import list_project_files

_TEXT_CONTENT_EXTS = frozenset({".md", ".tex", ".txt", ".json", ".yaml", ".yml", ".py", ".r", ".csv", ".bib"})
_MAX_CONTENT_FILE_BYTES = 150 * 1024
_MAX_CONTENT_SCANS_PER_PROJECT = 80


def _like_pattern(q: str) -> str:
    escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _truncate_snippet(text: str, needle_lower: str, width: int = 120) -> str:
    clean = " ".join((text or "").split())
    if len(clean) <= width:
        return clean
    idx = clean.lower().find(needle_lower)
    if idx < 0:
        return clean[: width - 1].rstrip() + "…"
    start = max(0, idx - width // 3)
    end = min(len(clean), start + width)
    snippet = clean[start:end].strip()
    if start > 0:
        snippet = "…" + snippet
    if end < len(clean):
        snippet = snippet + "…"
    return snippet


def _scan_file_content(file_path: Path, needle_lower: str) -> tuple[int, str] | None:
    try:
        stat = file_path.stat()
        if stat.st_size == 0 or stat.st_size > _MAX_CONTENT_FILE_BYTES:
            return None
        raw = file_path.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return None
    for line_no, line in enumerate(raw.splitlines(), start=1):
        if needle_lower in line.lower():
            return line_no, _truncate_snippet(line, needle_lower, width=110)
    return None


async def _search_files(
    projects: list[dict[str, Any]],
    needle_lower: str,
    *,
    active_project_slug: str | None,
    limit: int,
) -> list[dict[str, Any]]:
    ordered = sorted(
        projects,
        key=lambda p: (0 if p["slug"] == active_project_slug else 1, -(len(p["slug"]) == 0)),
    )
    results: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    content_candidates: list[tuple[dict[str, Any], str, Path]] = []

    for proj in ordered:
        slug = str(proj["slug"])
        name = str(proj["name"])
        root = Path(str(proj["root_path"]))
        if not root.exists():
            continue
        entries = list_project_files(root, include_dirs=False, limit=400)
        scans_queued = 0
        for entry in entries:
            rel_path = str(entry.get("path") or "")
            if not rel_path:
                continue
            key = (slug, rel_path)
            if needle_lower in rel_path.lower():
                if key not in seen:
                    seen.add(key)
                    results.append(
                        {
                            "project_slug": slug,
                            "project_name": name,
                            "path": rel_path,
                            "href": f"/projects/{quote(slug, safe='')}/files?path={quote(rel_path, safe='')}",
                        }
                    )
                    if len(results) >= limit:
                        return results
            elif (
                slug == active_project_slug
                and scans_queued < _MAX_CONTENT_SCANS_PER_PROJECT
                and not entry.get("is_symlink")
                and not rel_path.startswith("data/")
                and Path(rel_path).suffix.lower() in _TEXT_CONTENT_EXTS
            ):
                try:
                    cand = (root / rel_path).resolve()
                    if cand.is_relative_to(root.resolve()) and not (root / rel_path).is_symlink():
                        scans_queued += 1
                        content_candidates.append((proj, rel_path, cand))
                except OSError:
                    continue

    # If active project had fewer than 5 filename matches, search small UTF-8 text files for snippets.
    if len(results) < 5 and content_candidates:
        for proj, rel_path, abs_path in content_candidates:
            hit = _scan_file_content(abs_path, needle_lower)
            if hit is None:
                continue
            line_no, snippet = hit
            slug = str(proj["slug"])
            key = (slug, rel_path)
            if key in seen:
                continue
            seen.add(key)
            results.append(
                {
                    "project_slug": slug,
                    "project_name": str(proj["name"]),
                    "path": rel_path,
                    "line": line_no,
                    "snippet": snippet,
                    "href": (
                        f"/projects/{quote(slug, safe='')}/files"
                        f"?path={quote(rel_path, safe='')}&line={line_no}"
                    ),
                }
            )
            if len(results) >= limit:
                break

    return results


async def global_studio_search(
    db: aiosqlite.Connection,
    query: str,
    *,
    active_project_slug: str | None = None,
    limit_per_group: int = 8,
) -> dict[str, Any]:
    """Search non-archived project files, papers, datasets, memories, comments, and tasks."""
    q = (query or "").strip()
    limit = max(1, min(20, int(limit_per_group)))
    if len(q) < 2:
        return {
            "query": q,
            "files": [],
            "papers": [],
            "datasets": [],
            "memories": [],
            "comments": [],
            "tasks": [],
        }

    needle_lower = q.lower()
    pat = _like_pattern(q)

    proj_cur = await db.execute(
        """
        SELECT id, slug, name, root_path
        FROM projects
        WHERE COALESCE(workflow_status, 'active') != 'archived'
        ORDER BY updated_at DESC
        """
    )
    projects = [dict(r) for r in await proj_cur.fetchall()]

    files = await _search_files(
        projects,
        needle_lower,
        active_project_slug=active_project_slug,
        limit=limit,
    )

    papers_cur = await db.execute(
        """
        SELECT
            p.id, p.title, p.year, p.venue, p.doi,
            pr.slug AS project_slug, pr.name AS project_name
        FROM papers p
        JOIN project_papers pp ON pp.paper_id = p.id
        JOIN projects pr ON pr.id = pp.project_id
        WHERE COALESCE(pr.workflow_status, 'active') != 'archived'
          AND (
              p.title LIKE ? ESCAPE '\\'
              OR COALESCE(p.venue, '') LIKE ? ESCAPE '\\'
              OR COALESCE(p.doi, '') LIKE ? ESCAPE '\\'
              OR CAST(COALESCE(p.year, '') AS TEXT) LIKE ? ESCAPE '\\'
          )
        ORDER BY CASE WHEN pr.slug = ? THEN 0 ELSE 1 END, pp.added_at DESC
        LIMIT ?
        """,
        (pat, pat, pat, pat, active_project_slug or "", limit),
    )
    papers = [
        {
            "id": str(r["id"]),
            "title": str(r["title"]),
            "year": r["year"],
            "venue": str(r["venue"] or ""),
            "doi": r["doi"],
            "project_slug": str(r["project_slug"]),
            "project_name": str(r["project_name"]),
            "href": f"/projects/{quote(str(r['project_slug']), safe='')}/literature",
        }
        for r in await papers_cur.fetchall()
    ]

    datasets_cur = await db.execute(
        """
        SELECT
            d.id, d.name, d.privacy_tier, d.source_ref,
            pr.slug AS project_slug, pr.name AS project_name
        FROM datasets d
        LEFT JOIN project_datasets pd ON pd.dataset_id = d.id
        LEFT JOIN projects pr ON pr.id = pd.project_id
        WHERE (pr.id IS NULL OR COALESCE(pr.workflow_status, 'active') != 'archived')
          AND (
              d.name LIKE ? ESCAPE '\\'
              OR COALESCE(d.source_ref, '') LIKE ? ESCAPE '\\'
              OR COALESCE(d.privacy_tier, '') LIKE ? ESCAPE '\\'
          )
        GROUP BY d.id
        ORDER BY CASE WHEN pr.slug = ? THEN 0 ELSE 1 END, d.updated_at DESC
        LIMIT ?
        """,
        (pat, pat, pat, active_project_slug or "", limit),
    )
    datasets = []
    for r in await datasets_cur.fetchall():
        pslug = str(r["project_slug"]) if r["project_slug"] else None
        datasets.append(
            {
                "id": str(r["id"]),
                "name": str(r["name"]),
                "privacy_tier": str(r["privacy_tier"] or "public"),
                "project_slug": pslug,
                "project_name": str(r["project_name"]) if r["project_name"] else None,
                "href": f"/projects/{quote(pslug, safe='')}/data" if pslug else "/data",
            }
        )

    memories_cur = await db.execute(
        """
        SELECT
            m.id, m.scope, m.category, m.title, m.lesson,
            pr.slug AS project_slug, pr.name AS project_name
        FROM memory_entries m
        LEFT JOIN projects pr ON pr.id = m.project_id
        WHERE m.status != 'archived'
          AND (m.project_id IS NULL OR COALESCE(pr.workflow_status, 'active') != 'archived')
          AND (
              m.title LIKE ? ESCAPE '\\'
              OR m.lesson LIKE ? ESCAPE '\\'
              OR COALESCE(m.tags_json, '') LIKE ? ESCAPE '\\'
          )
        ORDER BY CASE WHEN pr.slug = ? THEN 0 ELSE 1 END, m.updated_at DESC
        LIMIT ?
        """,
        (pat, pat, pat, active_project_slug or "", limit),
    )
    memories = []
    for r in await memories_cur.fetchall():
        pslug = str(r["project_slug"]) if r["project_slug"] else None
        memories.append(
            {
                "id": str(r["id"]),
                "scope": str(r["scope"]),
                "category": str(r["category"]),
                "title": str(r["title"]),
                "snippet": _truncate_snippet(str(r["lesson"] or ""), needle_lower, width=100),
                "project_slug": pslug,
                "project_name": str(r["project_name"]) if r["project_name"] else None,
                "href": f"/projects/{quote(pslug, safe='')}/memory" if pslug else "/hub?tab=memory",
            }
        )

    comments_cur = await db.execute(
        """
        SELECT
            c.id, c.artifact_path, c.body, c.severity, c.status,
            pr.slug AS project_slug, pr.name AS project_name
        FROM comments c
        JOIN projects pr ON pr.id = c.project_id
        WHERE COALESCE(pr.workflow_status, 'active') != 'archived'
          AND (
              c.body LIKE ? ESCAPE '\\'
              OR c.artifact_path LIKE ? ESCAPE '\\'
          )
        ORDER BY CASE WHEN pr.slug = ? THEN 0 ELSE 1 END, c.updated_at DESC
        LIMIT ?
        """,
        (pat, pat, active_project_slug or "", limit),
    )
    comments = [
        {
            "id": str(r["id"]),
            "artifact_path": str(r["artifact_path"]),
            "snippet": _truncate_snippet(str(r["body"] or ""), needle_lower, width=100),
            "severity": str(r["severity"] or "note"),
            "status": str(r["status"] or "open"),
            "project_slug": str(r["project_slug"]),
            "project_name": str(r["project_name"]),
            "href": (
                f"/projects/{quote(str(r['project_slug']), safe='')}/files"
                f"?path={quote(str(r['artifact_path']), safe='')}&comment={quote(str(r['id']), safe='')}"
            ),
        }
        for r in await comments_cur.fetchall()
    ]

    tasks_cur = await db.execute(
        """
        SELECT
            t.id, t.title, t.status, t.owner,
            pr.slug AS project_slug, pr.name AS project_name
        FROM human_ai_tasks t
        JOIN projects pr ON pr.id = t.project_id
        WHERE COALESCE(pr.workflow_status, 'active') != 'archived'
          AND (
              t.title LIKE ? ESCAPE '\\'
              OR COALESCE(t.description, '') LIKE ? ESCAPE '\\'
          )
        ORDER BY CASE WHEN pr.slug = ? THEN 0 ELSE 1 END, t.updated_at DESC
        LIMIT ?
        """,
        (pat, pat, active_project_slug or "", limit),
    )
    tasks: list[dict[str, Any]] = [
        {
            "id": str(r["id"]),
            "kind": "task",
            "title": str(r["title"]),
            "status": str(r["status"]),
            "owner": str(r["owner"]),
            "project_slug": str(r["project_slug"]),
            "project_name": str(r["project_name"]),
            "href": f"/projects/{quote(str(r['project_slug']), safe='')}/pipeline",
        }
        for r in await tasks_cur.fetchall()
    ]

    remaining_tasks = max(0, limit - len(tasks))
    if remaining_tasks > 0:
        req_cur = await db.execute(
            """
            SELECT
                hr.id, hr.title, hr.status, hr.kind,
                pr.slug AS project_slug, pr.name AS project_name
            FROM human_requests hr
            LEFT JOIN projects pr ON pr.id = hr.project_id
            WHERE hr.status = 'open'
              AND (hr.project_id IS NULL OR COALESCE(pr.workflow_status, 'active') != 'archived')
              AND (
                  hr.title LIKE ? ESCAPE '\\'
                  OR COALESCE(hr.reason, '') LIKE ? ESCAPE '\\'
                  OR COALESCE(hr.instructions, '') LIKE ? ESCAPE '\\'
              )
            ORDER BY hr.created_at DESC
            LIMIT ?
            """,
            (pat, pat, pat, remaining_tasks),
        )
        for r in await req_cur.fetchall():
            tasks.append(
                {
                    "id": str(r["id"]),
                    "kind": "request",
                    "title": str(r["title"]),
                    "status": str(r["status"]),
                    "owner": "human",
                    "project_slug": str(r["project_slug"]) if r["project_slug"] else None,
                    "project_name": str(r["project_name"]) if r["project_name"] else None,
                    "href": f"/inbox?id={quote(str(r['id']), safe='')}",
                }
            )

    return {
        "query": q,
        "files": files,
        "papers": papers,
        "datasets": datasets,
        "memories": memories,
        "comments": comments,
        "tasks": tasks,
    }
