"""Cross-project Research Second-Brain Memory (Markdown wiki + SQLite FTS5 + PHI firewall)."""

from __future__ import annotations

import json
import re
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite

from openresearchstudio.studio.auditors.phi_scanner import scan_text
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


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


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
    """Persist a memory entry (Markdown + FTS5). Lab-scope entries run PHI firewall and default to `proposed`."""
    raw_cat = (category or "").strip().lower()
    category = _CATEGORY_ALIASES.get(raw_cat, raw_cat)
    if category not in VALID_CATEGORIES:
        valid_list = ", ".join(sorted(VALID_CATEGORIES))
        raise ValueError(f"Invalid memory category: {category!r}; expected one of: {valid_list}.")
    if scope not in VALID_SCOPES:
        raise ValueError(f"Invalid memory scope: {scope!r}")
    if scope == "project" and not project_id:
        raise ValueError("Project-scoped memory entries require a project_id.")

    if scope == "lab":
        phi_hits = scan_text(f"{title}\n{lesson}\n{applies_when}")
        if any(h["severity"] == "high" for h in phi_hits):
            raise PermissionError(
                "PHI_FIREWALL_BLOCKED: Memory entry contains high-severity PHI/PII markers "
                "and cannot be promoted to global lab memory."
            )

    status = "active" if (scope == "project" or auto_approve_lab or created_by == "human") else "proposed"
    entry_id = str(uuid.uuid4())
    now = _utc_now_iso()
    md_dir = data_dir / "memory" / category
    md_dir.mkdir(parents=True, exist_ok=True)
    md_path = md_dir / f"{slugify(title, fallback='note')}-{entry_id[:8]}.md"
    md_body = (
        f"---\n"
        f"id: {entry_id}\n"
        f"scope: {scope}\n"
        f"category: {category}\n"
        f"status: {status}\n"
        f"applies_when: {applies_when}\n"
        f"tags: {json.dumps(tags or [])}\n"
        f"---\n\n"
        f"# {title}\n\n{lesson}\n"
    )
    atomic_write_text(md_path, md_body)

    await conn.execute(
        """
        INSERT INTO memory_entries (
            id, scope, project_id, category, title, lesson, applies_when,
            tags_json, status, markdown_path, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            entry_id,
            scope,
            project_id,
            category,
            title,
            lesson,
            applies_when,
            json.dumps(tags or []),
            status,
            str(md_path),
            created_by,
            now,
            now,
        ),
    )
    await conn.execute(
        "INSERT INTO memory_fts (id, title, lesson, applies_when, category, tags_text) VALUES (?, ?, ?, ?, ?, ?)",
        (entry_id, title, lesson, applies_when, category, " ".join(tags or [])),
    )
    await conn.commit()
    return {
        "id": entry_id,
        "scope": scope,
        "project_id": project_id,
        "category": category,
        "title": title,
        "lesson": lesson,
        "applies_when": applies_when,
        "tags": tags or [],
        "status": status,
        "markdown_path": str(md_path),
        "created_by": created_by,
        "created_at": now,
    }


_MEMORY_SORT_SQL: dict[str, str] = {
    "newest": "m.updated_at DESC, m.created_at DESC",
    "oldest": "m.created_at ASC, m.updated_at ASC",
    "title_asc": "LOWER(m.title) ASC, m.updated_at DESC",
}


async def memory_counts(conn: aiosqlite.Connection) -> dict[str, int]:
    cur = await conn.execute(
        """
        SELECT
            COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active,
            COALESCE(SUM(CASE WHEN status = 'proposed' THEN 1 ELSE 0 END), 0) AS proposed,
            COALESCE(SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END), 0) AS archived,
            COALESCE(SUM(CASE WHEN created_by != 'human' THEN 1 ELSE 0 END), 0) AS agent_authored,
            COALESCE(SUM(CASE WHEN created_by = 'human' THEN 1 ELSE 0 END), 0) AS human_authored
        FROM memory_entries
        """
    )
    row = await cur.fetchone()
    await cur.close()
    return {
        "total": int(row["total"]) if row else 0,
        "active": int(row["active"]) if row else 0,
        "proposed": int(row["proposed"]) if row else 0,
        "archived": int(row["archived"]) if row else 0,
        "agent_authored": int(row["agent_authored"]) if row else 0,
        "human_authored": int(row["human_authored"]) if row else 0,
    }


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
        elif status in {"active", "proposed", "archived"}:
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
        clauses.append("m.project_id = ?")
        params.append(project_id)
    elif scope == "project":
        clauses.append("m.scope = 'project'")
    elif project_id:
        clauses.append("(m.scope = 'lab' OR m.project_id = ?)")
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
            SELECT m.* FROM memory_fts f
            JOIN memory_entries m ON m.id = f.id
            WHERE {q_sql} AND {where_sql}
            ORDER BY {fts_order} LIMIT ? OFFSET ?
        """
        exec_params = [*q_params, *params, bounded_limit, bounded_offset]
    elif q_clause and q_clause[0] == "like":
        _, q_sql, q_params = q_clause
        sql = f"""
            SELECT m.* FROM memory_entries m
            WHERE {q_sql} AND {where_sql}
            ORDER BY {order_sql} LIMIT ? OFFSET ?
        """
        exec_params = [*q_params, *params, bounded_limit, bounded_offset]
    else:
        sql = f"""
            SELECT m.* FROM memory_entries m
            WHERE {where_sql}
            ORDER BY {order_sql} LIMIT ? OFFSET ?
        """
        exec_params = [*params, bounded_limit, bounded_offset]

    cur = await conn.execute(sql, exec_params)
    rows = await cur.fetchall()
    await cur.close()
    out: list[dict[str, Any]] = []
    for r in rows:
        item = dict(r)
        item["tags"] = json.loads(item.pop("tags_json") or "[]")
        out.append(item)
    return out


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
    """Paginated memory search returning matching entries, filtered total, and global counts."""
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
        "counts": await memory_counts(conn),
    }


async def memory_set_status(conn: aiosqlite.Connection, entry_id: str, status: str) -> dict[str, Any]:
    if status not in {"active", "proposed", "archived"}:
        raise ValueError(f"Invalid status: {status!r}")
    now = _utc_now_iso()
    await conn.execute("UPDATE memory_entries SET status = ?, updated_at = ? WHERE id = ?", (status, now, entry_id))
    await conn.commit()
    return {"id": entry_id, "status": status, "updated_at": now}


async def memory_forget(conn: aiosqlite.Connection, entry_id: str) -> bool:
    cur = await conn.execute("SELECT markdown_path FROM memory_entries WHERE id = ?", (entry_id,))
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        return False
    Path(row["markdown_path"]).unlink(missing_ok=True)
    await conn.execute("DELETE FROM memory_fts WHERE id = ?", (entry_id,))
    await conn.execute("DELETE FROM memory_entries WHERE id = ?", (entry_id,))
    await conn.commit()
    return True
