"""Per-project & general Research Second-Brain Memory (Markdown wiki + SQLite FTS5 + PHI firewall)."""

from __future__ import annotations

import json
import re
import uuid
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite

from openresearchstudio.studio.auditors.phi_scanner import scan_text
from openresearchstudio.studio.concurrency import get_db_write_lock
from openresearchstudio.studio.path_security import atomic_write_text, slugify

VALID_CATEGORIES = frozenset({"lab_context", "lessons_learned", "preferences", "study_summaries"})
_CATEGORY_ALIASES: dict[str, str] = {
    "decision": "lessons_learned",
    "decisions": "lessons_learned",
    "finding": "lessons_learned",
    "findings": "lessons_learned",
    "verification": "lessons_learned",
    "data_leakage": "lessons_learned",
    "data_hygiene": "lessons_learned",
    "data_quality": "lessons_learned",
    "lesson": "lessons_learned",
    "pitfall": "lessons_learned",
    "caveat": "lessons_learned",
    "methodology": "lessons_learned",
    "summary": "study_summaries",
    "study_summary": "study_summaries",
    "milestone": "study_summaries",
    "preference": "preferences",
    "style": "preferences",
    "writing_style": "preferences",
    "lab": "lab_context",
    "context": "lab_context",
    "domain": "lab_context",
}
VALID_SCOPES = frozenset({"project", "lab"})
VALID_STATUSES = frozenset({"active", "proposed", "archived"})
_UNSET: Any = object()


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _normalize_category(category: str) -> str:
    raw_cat = (category or "").strip().lower()
    norm = _CATEGORY_ALIASES.get(raw_cat, raw_cat)
    if norm not in VALID_CATEGORIES:
        valid_list = ", ".join(sorted(VALID_CATEGORIES))
        raise ValueError(f"Invalid memory category: {category!r}; expected one of: {valid_list}.")
    return norm


def _check_phi_for_lab(
    title: str,
    lesson: str,
    applies_when: str,
    tags: list[str] | None = None,
) -> None:
    tags_blob = " ".join(str(t) for t in (tags or []) if str(t).strip())
    phi_hits = scan_text(f"{title}\n{lesson}\n{applies_when}\n{tags_blob}")
    if any(h["severity"] == "high" for h in phi_hits):
        raise PermissionError(
            "PHI_FIREWALL_BLOCKED: Memory entry contains high-severity PHI/PII markers "
            "and cannot be promoted to global lab memory."
        )


async def _resolve_project_meta(
    conn: aiosqlite.Connection,
    project_id: str | None,
) -> tuple[str | None, str | None]:
    """Return `(slug, name)` for `project_id`, or `(None, None)` when unset."""
    if not project_id:
        return None, None
    cur = await conn.execute("SELECT slug, name FROM projects WHERE id = ?", (project_id,))
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise KeyError(f"Project not found: {project_id!r}")
    return str(row["slug"]), str(row["name"])


def _memory_markdown_path(
    data_dir: Path,
    *,
    scope: str,
    category: str,
    title: str,
    entry_id: str,
    project_slug: str | None = None,
) -> Path:
    """Compute canonical, traversal-safe markdown path under `<data_dir>/memory/`."""
    memory_root = (data_dir / "memory").resolve()
    safe_cat = slugify(category, fallback="lessons_learned", max_len=32).replace("-", "_")
    if category in VALID_CATEGORIES:
        safe_cat = category
    filename = f"{slugify(title, fallback='note')}-{slugify(entry_id[:8], fallback='entry', max_len=8)}.md"
    if scope == "project":
        safe_proj = slugify(project_slug, fallback="project", max_len=64) if project_slug else "_unassigned"
        candidate = (memory_root / "projects" / safe_proj / safe_cat / filename).resolve()
    else:
        candidate = (memory_root / "general" / safe_cat / filename).resolve()
    if not candidate.is_relative_to(memory_root):
        raise ValueError("Resolved memory path escapes memory root.")
    return candidate


def _yaml_scalar(value: str | None) -> str:
    if value is None:
        return "null"
    return json.dumps(str(value), ensure_ascii=False)


def _render_memory_markdown(
    *,
    entry_id: str,
    scope: str,
    project_id: str | None,
    project_slug: str | None,
    project_name: str | None,
    category: str,
    status: str,
    title: str,
    lesson: str,
    applies_when: str,
    tags: list[str],
    created_by: str,
    created_at: str,
    updated_at: str,
) -> str:
    return (
        f"---\n"
        f"id: {_yaml_scalar(entry_id)}\n"
        f"scope: {_yaml_scalar(scope)}\n"
        f"project_id: {_yaml_scalar(project_id)}\n"
        f"project_slug: {_yaml_scalar(project_slug)}\n"
        f"project_name: {_yaml_scalar(project_name)}\n"
        f"category: {_yaml_scalar(category)}\n"
        f"status: {_yaml_scalar(status)}\n"
        f"applies_when: {_yaml_scalar(applies_when)}\n"
        f"tags: {json.dumps(tags, ensure_ascii=False)}\n"
        f"created_by: {_yaml_scalar(created_by)}\n"
        f"created_at: {_yaml_scalar(created_at)}\n"
        f"updated_at: {_yaml_scalar(updated_at)}\n"
        f"---\n\n"
        f"# {title}\n\n{lesson}\n"
    )


def _row_to_entry(row: aiosqlite.Row | dict[str, Any]) -> dict[str, Any]:
    item = dict(row)
    raw_tags = item.pop("tags_json", "[]")
    try:
        parsed_tags = json.loads(raw_tags or "[]")
        item["tags"] = parsed_tags if isinstance(parsed_tags, list) else []
    except Exception:
        item["tags"] = []
    item.setdefault("project_slug", None)
    item.setdefault("project_name", None)
    return item


def _safe_unlink_md(data_dir: Path, path_str: str | None) -> bool:
    if not path_str:
        return False
    try:
        memory_root = (data_dir / "memory").resolve()
        raw_path = Path(path_str)
        if raw_path.is_symlink():
            if raw_path.parent.resolve().is_relative_to(memory_root):
                raw_path.unlink(missing_ok=True)
                return True
            return False
        candidate = raw_path.resolve()
        if candidate.is_relative_to(memory_root) and candidate.is_file():
            candidate.unlink(missing_ok=True)
            return True
    except OSError:
        return False
    return False


def _safe_unlink_legacy_md(data_dir: Path, old_path_str: str | None, new_path: Path) -> None:
    if not old_path_str:
        return
    try:
        memory_root = (data_dir / "memory").resolve()
        raw_old = Path(old_path_str)
        new_resolved = new_path.resolve()
        if raw_old.is_symlink():
            if raw_old.parent.resolve().is_relative_to(memory_root) and new_resolved.exists():
                raw_old.unlink(missing_ok=True)
            return
        old_path = raw_old.resolve()
        if old_path != new_resolved and old_path.is_relative_to(memory_root) and new_resolved.exists():
            old_path.unlink(missing_ok=True)
    except OSError:
        pass


async def memory_record(
    conn: aiosqlite.Connection,
    *,
    data_dir: Path,
    category: str,
    title: str,
    lesson: str,
    scope: str = "project",
    applies_when: str = "",
    tags: list[str] | None = None,
    project_id: str | None = None,
    created_by: str = "lead-researcher",
    auto_approve_lab: bool = False,
) -> dict[str, Any]:
    """Persist a memory entry (per-project or general Markdown + FTS5). Lab scope runs PHI firewall."""
    norm_category = _normalize_category(category)
    norm_scope = (scope or "").strip().lower()
    if norm_scope not in VALID_SCOPES:
        raise ValueError(f"Invalid memory scope: {scope!r}")

    clean_tags = [str(t).strip() for t in (tags or []) if str(t).strip()]
    if norm_scope == "lab":
        _check_phi_for_lab(title, lesson, applies_when, tags=clean_tags)
        eff_project_id: str | None = None
        proj_slug: str | None = None
        proj_name: str | None = None
    else:
        if not project_id:
            raise ValueError("Project-scoped memory entries require a project_id.")
        eff_project_id = project_id
        proj_slug, proj_name = await _resolve_project_meta(conn, eff_project_id)

    status = "active" if (norm_scope == "project" or auto_approve_lab or created_by == "human") else "proposed"
    entry_id = str(uuid.uuid4())
    now = _utc_now_iso()
    md_path = _memory_markdown_path(
        data_dir,
        scope=norm_scope,
        category=norm_category,
        title=title,
        entry_id=entry_id,
        project_slug=proj_slug,
    )
    md_body = _render_memory_markdown(
        entry_id=entry_id,
        scope=norm_scope,
        project_id=eff_project_id,
        project_slug=proj_slug,
        project_name=proj_name,
        category=norm_category,
        status=status,
        title=title,
        lesson=lesson,
        applies_when=applies_when,
        tags=clean_tags,
        created_by=created_by,
        created_at=now,
        updated_at=now,
    )
    atomic_write_text(md_path, md_body)

    async with get_db_write_lock(conn):
        try:
            await conn.execute(
                """
                INSERT INTO memory_entries (
                    id, scope, project_id, category, title, lesson, applies_when,
                    tags_json, status, markdown_path, created_by, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    entry_id,
                    norm_scope,
                    eff_project_id,
                    norm_category,
                    title,
                    lesson,
                    applies_when,
                    json.dumps(clean_tags),
                    status,
                    str(md_path),
                    created_by,
                    now,
                    now,
                ),
            )
            await conn.execute(
                "INSERT INTO memory_fts (id, title, lesson, applies_when, category, tags_text) VALUES (?, ?, ?, ?, ?, ?)",
                (entry_id, title, lesson, applies_when, norm_category, " ".join(clean_tags)),
            )
            await conn.commit()
        except Exception:
            with suppress(Exception):
                await conn.rollback()
            md_path.unlink(missing_ok=True)
            raise

    return {
        "id": entry_id,
        "scope": norm_scope,
        "project_id": eff_project_id,
        "project_slug": proj_slug,
        "project_name": proj_name,
        "category": norm_category,
        "title": title,
        "lesson": lesson,
        "applies_when": applies_when,
        "tags": clean_tags,
        "status": status,
        "markdown_path": str(md_path),
        "created_by": created_by,
        "created_at": now,
        "updated_at": now,
    }


async def memory_update(
    conn: aiosqlite.Connection,
    entry_id: str,
    *,
    data_dir: Path,
    status: str | None = None,
    scope: str | None = None,
    project_id: str | None = _UNSET,
    category: str | None = None,
    title: str | None = None,
    lesson: str | None = None,
    applies_when: str | None = None,
    tags: list[str] | None = None,
    actor: str = "human",
) -> dict[str, Any]:
    """Update a memory entry's fields, status, scope, or assigned project atomically."""
    async with get_db_write_lock(conn):
        cur = await conn.execute("SELECT * FROM memory_entries WHERE id = ?", (entry_id,))
        row = await cur.fetchone()
        await cur.close()
        if row is None:
            raise KeyError(f"Memory entry not found: {entry_id!r}")
        existing = dict(row)

        new_status = str(existing["status"]) if status is None else status.strip().lower()
        if new_status not in VALID_STATUSES:
            raise ValueError(f"Invalid status: {status!r}")

        new_scope = str(existing["scope"]) if scope is None else scope.strip().lower()
        if new_scope not in VALID_SCOPES:
            raise ValueError(f"Invalid memory scope: {scope!r}")

        if scope is None and project_id is not _UNSET and project_id is not None and new_scope == "lab":
            raise ValueError("Pass scope='project' to move a General/Lab-wide memory into a project.")

        new_category = str(existing["category"]) if category is None else _normalize_category(category)
        new_title = str(existing["title"]) if title is None else str(title).strip()
        new_lesson = str(existing["lesson"]) if lesson is None else str(lesson).strip()
        new_applies_when = str(existing["applies_when"] or "") if applies_when is None else str(applies_when).strip()
        if not new_title:
            raise ValueError("Memory title must not be empty.")
        if not new_lesson:
            raise ValueError("Memory lesson must not be empty.")

        if tags is None:
            try:
                new_tags = json.loads(existing.get("tags_json") or "[]")
                if not isinstance(new_tags, list):
                    new_tags = []
            except Exception:
                new_tags = []
        else:
            new_tags = [str(t).strip() for t in tags if str(t).strip()]

        if new_scope == "lab":
            _check_phi_for_lab(new_title, new_lesson, new_applies_when, tags=new_tags)
            new_project_id: str | None = None
            proj_slug: str | None = None
            proj_name: str | None = None
        else:
            if project_id is _UNSET:
                new_project_id = existing.get("project_id")
            else:
                new_project_id = project_id
            if not new_project_id:
                raise ValueError("Project-scoped memory entries require a project_id.")
            proj_slug, proj_name = await _resolve_project_meta(conn, str(new_project_id))

        now = _utc_now_iso()
        old_md_path = str(existing.get("markdown_path") or "")
        new_md_path = _memory_markdown_path(
            data_dir,
            scope=new_scope,
            category=new_category,
            title=new_title,
            entry_id=entry_id,
            project_slug=proj_slug,
        )
        created_by = str(existing.get("created_by") or actor)
        created_at = str(existing.get("created_at") or now)

        md_body = _render_memory_markdown(
            entry_id=entry_id,
            scope=new_scope,
            project_id=new_project_id,
            project_slug=proj_slug,
            project_name=proj_name,
            category=new_category,
            status=new_status,
            title=new_title,
            lesson=new_lesson,
            applies_when=new_applies_when,
            tags=new_tags,
            created_by=created_by,
            created_at=created_at,
            updated_at=now,
        )
        new_existed_before = new_md_path.exists()
        # Write new markdown atomically FIRST before touching SQLite or unlinking old file.
        atomic_write_text(new_md_path, md_body)

        try:
            u_cur = await conn.execute(
                """
                UPDATE memory_entries
                SET scope = ?, project_id = ?, category = ?, title = ?, lesson = ?,
                    applies_when = ?, tags_json = ?, status = ?, markdown_path = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    new_scope,
                    new_project_id,
                    new_category,
                    new_title,
                    new_lesson,
                    new_applies_when,
                    json.dumps(new_tags),
                    new_status,
                    str(new_md_path),
                    now,
                    entry_id,
                ),
            )
            updated_rows = u_cur.rowcount or 0
            await u_cur.close()
            if updated_rows == 0:
                await conn.rollback()
                if not new_existed_before:
                    new_md_path.unlink(missing_ok=True)
                raise KeyError(f"Memory entry not found: {entry_id!r}")
            await conn.execute("DELETE FROM memory_fts WHERE id = ?", (entry_id,))
            await conn.execute(
                "INSERT INTO memory_fts (id, title, lesson, applies_when, category, tags_text) VALUES (?, ?, ?, ?, ?, ?)",
                (entry_id, new_title, new_lesson, new_applies_when, new_category, " ".join(new_tags)),
            )
            await conn.commit()
        except Exception:
            with suppress(Exception):
                await conn.rollback()
            if not new_existed_before and (not old_md_path or Path(old_md_path).resolve() != new_md_path.resolve()):
                new_md_path.unlink(missing_ok=True)
            raise

        _safe_unlink_legacy_md(data_dir, old_md_path, new_md_path)
    return {
        "id": entry_id,
        "scope": new_scope,
        "project_id": new_project_id,
        "project_slug": proj_slug,
        "project_name": proj_name,
        "category": new_category,
        "title": new_title,
        "lesson": new_lesson,
        "applies_when": new_applies_when,
        "tags": new_tags,
        "status": new_status,
        "markdown_path": str(new_md_path),
        "created_by": created_by,
        "created_at": created_at,
        "updated_at": now,
    }


_MEMORY_SORT_SQL: dict[str, str] = {
    "newest": "m.updated_at DESC, m.created_at DESC",
    "oldest": "m.created_at ASC, m.updated_at ASC",
    "title_asc": "LOWER(m.title) ASC, m.updated_at DESC",
}


async def memory_counts(
    conn: aiosqlite.Connection,
    *,
    project_id: str | None = None,
) -> dict[str, Any]:
    cur = await conn.execute(
        """
        SELECT
            COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active,
            COALESCE(SUM(CASE WHEN status = 'proposed' THEN 1 ELSE 0 END), 0) AS proposed,
            COALESCE(SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END), 0) AS archived,
            COALESCE(SUM(CASE WHEN created_by != 'human' THEN 1 ELSE 0 END), 0) AS agent_authored,
            COALESCE(SUM(CASE WHEN created_by = 'human' THEN 1 ELSE 0 END), 0) AS human_authored,
            COALESCE(SUM(CASE WHEN scope = 'lab' THEN 1 ELSE 0 END), 0) AS lab_count,
            COALESCE(SUM(CASE WHEN scope = 'project' THEN 1 ELSE 0 END), 0) AS project_count
        FROM memory_entries
        """
    )
    row = await cur.fetchone()
    await cur.close()

    by_proj_cur = await conn.execute(
        """
        SELECT
            m.project_id AS project_id,
            p.slug AS project_slug,
            p.name AS project_name,
            COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN m.status = 'active' THEN 1 ELSE 0 END), 0) AS active,
            COALESCE(SUM(CASE WHEN m.status = 'proposed' THEN 1 ELSE 0 END), 0) AS proposed
        FROM memory_entries m
        JOIN projects p ON p.id = m.project_id
        WHERE m.scope = 'project' AND m.project_id IS NOT NULL
        GROUP BY m.project_id, p.slug, p.name
        ORDER BY total DESC, LOWER(p.name) ASC
        """
    )
    by_project = [
        {
            "project_id": str(r["project_id"]),
            "project_slug": str(r["project_slug"]),
            "project_name": str(r["project_name"]),
            "total": int(r["total"]),
            "active": int(r["active"]),
            "proposed": int(r["proposed"]),
        }
        for r in await by_proj_cur.fetchall()
    ]
    await by_proj_cur.close()

    out: dict[str, Any] = {
        "total": int(row["total"]) if row else 0,
        "active": int(row["active"]) if row else 0,
        "proposed": int(row["proposed"]) if row else 0,
        "archived": int(row["archived"]) if row else 0,
        "agent_authored": int(row["agent_authored"]) if row else 0,
        "human_authored": int(row["human_authored"]) if row else 0,
        "lab_count": int(row["lab_count"]) if row else 0,
        "project_count": int(row["project_count"]) if row else 0,
        "by_project": by_project,
    }

    if project_id:
        sc_cur = await conn.execute(
            """
            SELECT
                COALESCE(SUM(CASE WHEN scope = 'project' AND project_id = ? THEN 1 ELSE 0 END), 0) AS scoped_project_total,
                COALESCE(SUM(CASE WHEN scope = 'project' AND project_id = ? AND status = 'active' THEN 1 ELSE 0 END), 0) AS scoped_project_active,
                COALESCE(SUM(CASE WHEN scope = 'project' AND project_id = ? AND status = 'proposed' THEN 1 ELSE 0 END), 0) AS scoped_project_proposed,
                COALESCE(SUM(CASE WHEN scope = 'lab' AND status = 'active' THEN 1 ELSE 0 END), 0) AS scoped_lab_active
            FROM memory_entries
            """,
            (project_id, project_id, project_id),
        )
        sc = await sc_cur.fetchone()
        await sc_cur.close()
        scoped_project_total = int(sc["scoped_project_total"]) if sc else 0
        scoped_lab_active = int(sc["scoped_lab_active"]) if sc else 0
        out["scoped_project_total"] = scoped_project_total
        out["scoped_project_active"] = int(sc["scoped_project_active"]) if sc else 0
        out["scoped_project_proposed"] = int(sc["scoped_project_proposed"]) if sc else 0
        out["scoped_lab_active"] = scoped_lab_active
        out["scoped_total"] = scoped_project_total + scoped_lab_active

    return out


def _build_memory_where(
    *,
    scope: str = "all",
    project_id: str | None = None,
    category: str | None = None,
    status: str | None = None,
    author: str | None = None,
    include_proposed: bool = False,
) -> tuple[str, list[Any]]:
    clauses: list[str] = []
    params: list[Any] = []

    if status is not None and status != "":
        if status == "all":
            pass
        elif status in VALID_STATUSES:
            clauses.append("m.status = ?")
            params.append(status)
        else:
            raise ValueError(f"Invalid memory status filter: {status!r}")
    else:
        statuses = ("active", "proposed") if include_proposed else ("active",)
        status_placeholders = ",".join("?" for _ in statuses)
        clauses.append(f"m.status IN ({status_placeholders})")
        params.extend(statuses)

    if scope == "lab":
        clauses.append("m.scope = 'lab'")
    elif scope == "project" and project_id:
        clauses.append("m.scope = 'project' AND m.project_id = ?")
        params.append(project_id)
    elif scope == "project":
        clauses.append("m.scope = 'project'")
    elif project_id:
        clauses.append("(m.scope = 'lab' OR (m.scope = 'project' AND m.project_id = ?))")
        params.append(project_id)

    if category and category != "all":
        clauses.append("m.category = ?")
        params.append(category)

    if author and author != "all":
        if author == "human":
            clauses.append("m.created_by = 'human'")
        elif author == "agent":
            clauses.append("m.created_by != 'human'")
        else:
            raise ValueError(f"Invalid memory author filter: {author!r}")

    where_sql = " AND ".join(clauses) if clauses else "1=1"
    return where_sql, params


def _memory_query_clause(query: str) -> tuple[str, str, list[Any]] | None:
    """Return (mode, sql_fragment, params) for a memory search query, or None when blank."""
    raw = (query or "").strip()
    if not raw:
        return None
    q_tokens = re.findall(r"[A-Za-z0-9]+", raw)
    if q_tokens:
        # Double-quote tokens so FTS5 reserved keywords (AND/OR/NOT) never raise OperationalError.
        fts_query = " OR ".join(f'"{tok}"*' for tok in q_tokens[:12])
        return ("fts", "memory_fts MATCH ?", [fts_query])
    like_pat = f"%{raw}%"
    return (
        "like",
        "(m.title LIKE ? OR m.lesson LIKE ? OR m.applies_when LIKE ? OR m.tags_json LIKE ?)",
        [like_pat, like_pat, like_pat, like_pat],
    )


async def memory_search(
    conn: aiosqlite.Connection,
    *,
    query: str = "",
    scope: str = "all",
    project_id: str | None = None,
    category: str | None = None,
    status: str | None = None,
    author: str | None = None,
    sort: str = "newest",
    include_proposed: bool = False,
    limit: int = 15,
    offset: int = 0,
) -> list[dict[str, Any]]:
    where_sql, params = _build_memory_where(
        scope=scope,
        project_id=project_id,
        category=category,
        status=status,
        author=author,
        include_proposed=include_proposed,
    )
    order_sql = _MEMORY_SORT_SQL.get(sort, _MEMORY_SORT_SQL["newest"])
    bounded_limit = max(1, min(200, limit))
    bounded_offset = max(0, offset)

    q_clause = _memory_query_clause(query)
    if q_clause and q_clause[0] == "fts":
        _, q_sql, q_params = q_clause
        fts_order = "rank, m.updated_at DESC" if sort == "newest" else order_sql
        sql = f"""
            SELECT m.*, p.slug AS project_slug, p.name AS project_name
            FROM memory_fts f
            JOIN memory_entries m ON m.id = f.id
            LEFT JOIN projects p ON p.id = m.project_id
            WHERE {q_sql} AND {where_sql}
            ORDER BY {fts_order} LIMIT ? OFFSET ?
        """
        exec_params = [*q_params, *params, bounded_limit, bounded_offset]
    elif q_clause and q_clause[0] == "like":
        _, q_sql, q_params = q_clause
        sql = f"""
            SELECT m.*, p.slug AS project_slug, p.name AS project_name
            FROM memory_entries m
            LEFT JOIN projects p ON p.id = m.project_id
            WHERE {q_sql} AND {where_sql}
            ORDER BY {order_sql} LIMIT ? OFFSET ?
        """
        exec_params = [*q_params, *params, bounded_limit, bounded_offset]
    else:
        sql = f"""
            SELECT m.*, p.slug AS project_slug, p.name AS project_name
            FROM memory_entries m
            LEFT JOIN projects p ON p.id = m.project_id
            WHERE {where_sql}
            ORDER BY {order_sql} LIMIT ? OFFSET ?
        """
        exec_params = [*params, bounded_limit, bounded_offset]

    cur = await conn.execute(sql, exec_params)
    rows = await cur.fetchall()
    await cur.close()
    return [_row_to_entry(r) for r in rows]


async def memory_search_paginated(
    conn: aiosqlite.Connection,
    *,
    query: str = "",
    scope: str = "all",
    project_id: str | None = None,
    category: str | None = None,
    status: str | None = None,
    author: str | None = None,
    sort: str = "newest",
    include_proposed: bool = False,
    limit: int = 100,
    offset: int = 0,
) -> dict[str, Any]:
    """Paginated memory search returning matching entries, filtered total, and global/scoped counts."""
    where_sql, params = _build_memory_where(
        scope=scope,
        project_id=project_id,
        category=category,
        status=status,
        author=author,
        include_proposed=include_proposed,
    )
    bounded_limit = max(1, min(200, limit))
    bounded_offset = max(0, offset)

    q_clause = _memory_query_clause(query)
    if q_clause and q_clause[0] == "fts":
        _, q_sql, q_params = q_clause
        cnt_sql = f"""
            SELECT COUNT(*) AS cnt FROM memory_fts f
            JOIN memory_entries m ON m.id = f.id
            WHERE {q_sql} AND {where_sql}
        """
        cnt_params = [*q_params, *params]
    elif q_clause and q_clause[0] == "like":
        _, q_sql, q_params = q_clause
        cnt_sql = f"""
            SELECT COUNT(*) AS cnt FROM memory_entries m
            WHERE {q_sql} AND {where_sql}
        """
        cnt_params = [*q_params, *params]
    else:
        cnt_sql = f"SELECT COUNT(*) AS cnt FROM memory_entries m WHERE {where_sql}"
        cnt_params = list(params)

    cur = await conn.execute(cnt_sql, cnt_params)
    cnt_row = await cur.fetchone()
    await cur.close()
    total = int(cnt_row["cnt"]) if cnt_row else 0

    entries = await memory_search(
        conn,
        query=query,
        scope=scope,
        project_id=project_id,
        category=category,
        status=status,
        author=author,
        sort=sort,
        include_proposed=include_proposed,
        limit=bounded_limit,
        offset=bounded_offset,
    )
    return {
        "entries": entries,
        "total": total,
        "limit": bounded_limit,
        "offset": bounded_offset,
        "counts": await memory_counts(conn, project_id=project_id),
    }


async def memory_set_status(conn: aiosqlite.Connection, entry_id: str, status: str) -> dict[str, Any]:
    if status not in VALID_STATUSES:
        raise ValueError(f"Invalid status: {status!r}")
    now = _utc_now_iso()
    async with get_db_write_lock(conn):
        cur = await conn.execute(
            "UPDATE memory_entries SET status = ?, updated_at = ? WHERE id = ?",
            (status, now, entry_id),
        )
        updated = (cur.rowcount or 0) > 0
        await cur.close()
        if not updated:
            raise KeyError(f"Memory entry not found: {entry_id!r}")
        await conn.commit()
    return {"id": entry_id, "status": status, "updated_at": now}


async def memory_forget(
    conn: aiosqlite.Connection,
    entry_id: str,
    *,
    data_dir: Path | None = None,
) -> bool:
    async with get_db_write_lock(conn):
        cur = await conn.execute("SELECT markdown_path FROM memory_entries WHERE id = ?", (entry_id,))
        row = await cur.fetchone()
        await cur.close()
        if row is None:
            return False
        md_path = str(row["markdown_path"] or "")
        try:
            await conn.execute("DELETE FROM memory_fts WHERE id = ?", (entry_id,))
            await conn.execute("DELETE FROM memory_entries WHERE id = ?", (entry_id,))
            await conn.commit()
        except Exception:
            with suppress(Exception):
                await conn.rollback()
            raise
        if md_path and data_dir is not None:
            _safe_unlink_md(data_dir, md_path)
    return True


def _match_project_id_from_text(
    text: str,
    projects: list[dict[str, str]],
) -> str | None:
    low = text.lower()
    best_match: tuple[int, str] | None = None
    for p in projects:
        candidates: list[str] = []
        slug = p["slug"].lower().strip()
        name = p["name"].lower().strip()
        if slug and len(slug) >= 4:
            candidates.append(slug)
        if name and len(name) >= 6:
            candidates.append(name)
        # Match distinctive title prefix before ':' (e.g. "AlphaStudy")
        head = name.split(":", 1)[0].strip()
        if head and len(head) >= 6 and head != name:
            candidates.append(head)
        for token in candidates:
            pattern = r"(?<![a-z0-9])" + re.escape(token) + r"(?![a-z0-9])"
            if re.search(pattern, low):
                score = len(token)
                if best_match is None or score > best_match[0]:
                    best_match = (score, p["id"])
    return best_match[1] if best_match else None


async def migrate_memory_storage(
    conn: aiosqlite.Connection,
    *,
    data_dir: Path,
) -> dict[str, Any]:
    """Idempotently migrate flat legacy `memory/<cat>/*.md` entries into `projects/<slug>/<cat>/` or `general/<cat>/`."""
    p_cur = await conn.execute("SELECT id, slug, name FROM projects ORDER BY created_at ASC")
    projects = [
        {"id": str(r["id"]), "slug": str(r["slug"]), "name": str(r["name"])}
        for r in await p_cur.fetchall()
    ]
    await p_cur.close()
    proj_by_id = {p["id"]: p for p in projects}

    m_cur = await conn.execute("SELECT * FROM memory_entries ORDER BY created_at ASC")
    rows = [dict(r) for r in await m_cur.fetchall()]
    await m_cur.close()

    migrated_count = 0
    normalized_lab_count = 0
    inferred_project_count = 0
    unassigned_count = 0
    phi_flagged_count = 0
    skipped_count = 0
    details: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []

    for row in rows:
        entry_id = str(row["id"])
        try:
            orig_scope = str(row.get("scope") or "project")
            orig_pid = row.get("project_id")
            orig_md = str(row.get("markdown_path") or "")
            category = str(row.get("category") or "lessons_learned")
            title = str(row.get("title") or "Untitled")
            lesson = str(row.get("lesson") or "")
            applies_when = str(row.get("applies_when") or "")
            status = str(row.get("status") or "active")
            created_by = str(row.get("created_by") or "human")
            created_at = str(row.get("created_at") or _utc_now_iso())
            updated_at = str(row.get("updated_at") or created_at)
            try:
                tags = json.loads(row.get("tags_json") or "[]")
                if not isinstance(tags, list):
                    tags = []
            except Exception:
                tags = []

            new_scope = orig_scope
            new_pid: str | None = str(orig_pid) if orig_pid else None
            changed_meta = False

            tags_blob = " ".join(str(t) for t in tags if str(t).strip())
            has_high_phi = any(
                h["severity"] == "high"
                for h in scan_text(f"{title}\n{lesson}\n{applies_when}\n{tags_blob}")
            )

            if new_scope == "lab":
                if has_high_phi:
                    # Never write high-severity PHI into memory/general/.
                    phi_flagged_count += 1
                    new_scope = "project"
                    if new_pid not in proj_by_id:
                        new_pid = None
                    unassigned_count += 1 if new_pid is None else 0
                    changed_meta = True
                elif new_pid is not None:
                    new_pid = None
                    normalized_lab_count += 1
                    changed_meta = True
            elif new_scope == "project" and (not new_pid or new_pid not in proj_by_id):
                matched_pid = _match_project_id_from_text(
                    f"{title}\n{applies_when}\n{lesson}",
                    projects,
                )
                if matched_pid:
                    new_pid = matched_pid
                    inferred_project_count += 1
                    changed_meta = True
                else:
                    # Never silently promote orphaned project memories to active global lab scope.
                    if new_pid is not None:
                        changed_meta = True
                    new_pid = None
                    unassigned_count += 1
                    if has_high_phi:
                        phi_flagged_count += 1

            proj_meta = proj_by_id.get(new_pid) if new_pid else None
            proj_slug = proj_meta["slug"] if proj_meta else None
            proj_name = proj_meta["name"] if proj_meta else None

            target_path = _memory_markdown_path(
                data_dir,
                scope=new_scope,
                category=category,
                title=title,
                entry_id=entry_id,
                project_slug=proj_slug,
            )
            needs_write = changed_meta or orig_md != str(target_path) or not target_path.exists()
            if not needs_write:
                skipped_count += 1
                continue

            md_body = _render_memory_markdown(
                entry_id=entry_id,
                scope=new_scope,
                project_id=new_pid,
                project_slug=proj_slug,
                project_name=proj_name,
                category=category,
                status=status,
                title=title,
                lesson=lesson,
                applies_when=applies_when,
                tags=tags,
                created_by=created_by,
                created_at=created_at,
                updated_at=updated_at,
            )
            target_existed_before = target_path.exists()
            async with get_db_write_lock(conn):
                try:
                    u_cur = await conn.execute(
                        """
                        UPDATE memory_entries
                        SET scope = ?, project_id = ?, markdown_path = ?
                        WHERE id = ? AND COALESCE(markdown_path, '') = ?
                        """,
                        (new_scope, new_pid, str(target_path), entry_id, orig_md or ""),
                    )
                    updated_rows = u_cur.rowcount or 0
                    await u_cur.close()
                    if updated_rows == 0:
                        await conn.rollback()
                        skipped_count += 1
                        continue
                    atomic_write_text(target_path, md_body)
                    await conn.commit()
                except Exception:
                    with suppress(Exception):
                        await conn.rollback()
                    if not target_existed_before and (
                        not orig_md or Path(orig_md).resolve() != target_path.resolve()
                    ):
                        target_path.unlink(missing_ok=True)
                    raise

            _safe_unlink_legacy_md(data_dir, orig_md, target_path)
            migrated_count += 1
            details.append(
                {
                    "id": entry_id,
                    "scope": new_scope,
                    "project_slug": proj_slug,
                    "old_path": orig_md,
                    "new_path": str(target_path),
                }
            )
        except Exception as exc:
            errors.append({"id": entry_id, "error": str(exc)})

    # Clean up completely empty legacy `<data_dir>/memory/<category>` directories only.
    memory_root = data_dir / "memory"
    for cat in VALID_CATEGORIES:
        legacy_dir = memory_root / cat
        if legacy_dir.is_dir():
            with suppress(OSError):
                if not any(legacy_dir.iterdir()):
                    legacy_dir.rmdir()

    return {
        "total": len(rows),
        "migrated_count": migrated_count,
        "skipped_count": skipped_count,
        "normalized_lab_count": normalized_lab_count,
        "inferred_project_count": inferred_project_count,
        "unassigned_count": unassigned_count,
        "phi_flagged_count": phi_flagged_count,
        "errors": errors,
        "details": details,
    }
