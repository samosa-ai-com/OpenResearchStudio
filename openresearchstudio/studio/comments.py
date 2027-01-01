"""Universal SHA-256-anchored comments across text, PDF, image, table, and media artifacts."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite

from openresearchstudio.studio.path_security import resolve_within_root
from openresearchstudio.studio.provenance import sha256_file

VALID_ARTIFACT_KINDS = frozenset({"text", "pdf", "image", "table", "media", "metadata"})
VALID_COMMENT_SEVERITIES = frozenset({"note", "info", "suggestion", "minor", "major", "blocker"})

_ARTIFACT_KIND_ALIASES: dict[str, str] = {
    "tex": "text",
    "latex": "text",
    "md": "text",
    "markdown": "text",
    "code": "text",
    "py": "text",
    "json": "text",
    "yaml": "text",
    "yml": "text",
    "txt": "text",
    "bib": "text",
    "csv": "table",
    "tsv": "table",
    "xlsx": "table",
    "png": "image",
    "jpg": "image",
    "jpeg": "image",
    "svg": "image",
    "figure": "image",
}

_SEVERITY_ALIASES: dict[str, str] = {
    "critical": "blocker",
    "warning": "minor",
    "error": "major",
}


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _current_file_sha256(project_root: Path, artifact_path: str) -> str:
    try:
        target = resolve_within_root(project_root, artifact_path)
        if target.exists() and target.is_file():
            digest, _ = sha256_file(target)
            return digest
    except Exception:
        pass
    return ""


async def add_comment(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    project_root: Path,
    artifact_path: str,
    artifact_kind: str,
    anchor: dict[str, Any],
    body: str,
    author_role: str = "human",
    severity: str = "note",
) -> dict[str, Any]:
    raw_kind = (artifact_kind or "text").strip().lower()
    clean_kind = _ARTIFACT_KIND_ALIASES.get(raw_kind, raw_kind)
    if clean_kind not in VALID_ARTIFACT_KINDS:
        raise ValueError(
            f"Invalid artifact_kind {artifact_kind!r}; expected one of {sorted(VALID_ARTIFACT_KINDS)}."
        )
    raw_sev = (severity or "note").strip().lower()
    clean_sev = _SEVERITY_ALIASES.get(raw_sev, raw_sev)
    if clean_sev not in VALID_COMMENT_SEVERITIES:
        raise ValueError(
            f"Invalid severity {severity!r}; expected one of {sorted(VALID_COMMENT_SEVERITIES)}."
        )
    norm = artifact_path.replace("\\", "/").lstrip("/")
    sha = _current_file_sha256(project_root, norm)
    comment_id = str(uuid.uuid4())
    now = _utc_now_iso()
    await conn.execute(
        """
        INSERT INTO comments (
            id, project_id, artifact_path, artifact_kind, anchor_json,
            artifact_sha256, author_role, body, severity, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
        """,
        (
            comment_id,
            project_id,
            norm,
            clean_kind,
            json.dumps(anchor),
            sha,
            author_role,
            body,
            clean_sev,
            now,
            now,
        ),
    )
    await conn.execute(
        "UPDATE projects SET updated_at = ? WHERE id = ?",
        (now, project_id),
    )
    await conn.commit()
    return await get_comment_thread(conn, comment_id, project_root=project_root, project_id=project_id)


async def list_comments(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    project_root: Path,
    status: str | None = None,
    artifact_path: str | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> list[dict[str, Any]]:
    sql = "SELECT * FROM comments WHERE project_id = ?"
    params: list[Any] = [project_id]
    if status and status != "all":
        sql += " AND status = ?"
        params.append(status)
    if artifact_path:
        sql += " AND artifact_path = ?"
        params.append(artifact_path.replace("\\", "/").lstrip("/"))
    sql += " ORDER BY created_at DESC"
    if limit is not None:
        sql += " LIMIT ? OFFSET ?"
        params.extend([max(1, min(200, int(limit))), max(0, int(offset))])
    cur = await conn.execute(sql, params)
    rows = await cur.fetchall()
    await cur.close()
    sha_cache: dict[str, str] = {}
    items: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        raw_anchor = item.pop("anchor_json") or "{}"
        try:
            parsed_anchor = json.loads(raw_anchor)
            item["anchor"] = parsed_anchor if isinstance(parsed_anchor, dict) else {}
        except (ValueError, TypeError):
            item["anchor"] = {}
        ap = str(item["artifact_path"])
        if ap not in sha_cache:
            sha_cache[ap] = _current_file_sha256(project_root, ap)
        live_sha = sha_cache[ap]
        item["live_sha256"] = live_sha
        item["file_missing"] = bool(ap and not live_sha)
        item["stale_anchor"] = bool(
            (item["artifact_sha256"] and live_sha and item["artifact_sha256"] != live_sha)
            or (item["status"] == "open" and ap and not live_sha)
        )
        cur_r = await conn.execute(
            "SELECT * FROM comment_replies WHERE comment_id = ? ORDER BY created_at ASC",
            (item["id"],),
        )
        item["replies"] = [dict(r) for r in await cur_r.fetchall()]
        await cur_r.close()
        items.append(item)
    return items


async def get_comment_thread(
    conn: aiosqlite.Connection,
    comment_id: str,
    *,
    project_root: Path,
    project_id: str | None = None,
) -> dict[str, Any]:
    if project_id:
        cur = await conn.execute("SELECT * FROM comments WHERE id = ? AND project_id = ?", (comment_id, project_id))
    else:
        cur = await conn.execute("SELECT * FROM comments WHERE id = ?", (comment_id,))
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise KeyError(f"Comment not found: {comment_id!r}")
    item = dict(row)
    item["anchor"] = json.loads(item.pop("anchor_json") or "{}")
    live_sha = _current_file_sha256(project_root, item["artifact_path"])
    item["live_sha256"] = live_sha
    item["file_missing"] = bool(item["artifact_path"] and not live_sha)
    item["stale_anchor"] = bool(
        (item["artifact_sha256"] and live_sha and item["artifact_sha256"] != live_sha)
        or (item["status"] == "open" and item["artifact_path"] and not live_sha)
    )
    cur_r = await conn.execute(
        "SELECT * FROM comment_replies WHERE comment_id = ? ORDER BY created_at ASC",
        (comment_id,),
    )
    item["replies"] = [dict(r) for r in await cur_r.fetchall()]
    await cur_r.close()
    return item


async def reply_to_comment(
    conn: aiosqlite.Connection,
    *,
    comment_id: str,
    body: str,
    author_role: str = "lead-researcher",
    project_id: str | None = None,
) -> dict[str, Any]:
    if project_id:
        cur = await conn.execute(
            "SELECT id, project_id FROM comments WHERE id = ? AND project_id = ?",
            (comment_id, project_id),
        )
    else:
        cur = await conn.execute("SELECT id, project_id FROM comments WHERE id = ?", (comment_id,))
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise KeyError(f"Comment not found: {comment_id!r}")
    resolved_project_id = str(row["project_id"])
    reply_id = str(uuid.uuid4())
    now = _utc_now_iso()
    await conn.execute(
        "INSERT INTO comment_replies (id, comment_id, author_role, body, created_at) VALUES (?, ?, ?, ?, ?)",
        (reply_id, comment_id, author_role, body, now),
    )
    await conn.execute("UPDATE comments SET updated_at = ? WHERE id = ?", (now, comment_id))
    await conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now, resolved_project_id))
    await conn.commit()
    return {
        "id": reply_id,
        "comment_id": comment_id,
        "project_id": resolved_project_id,
        "author_role": author_role,
        "body": body,
        "created_at": now,
    }


async def mark_deleted_file_comments_stale(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    artifact_path: str,
) -> int:
    """Annotate open comments targeting a deleted file so they surface as stale anchors."""
    norm = artifact_path.replace("\\", "/").strip().strip("/")
    escaped_prefix = (
        norm.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "/%"
    )
    now = _utc_now_iso()
    cur = await conn.execute(
        "SELECT id, anchor_json FROM comments WHERE project_id = ? AND status = 'open' AND (artifact_path = ? OR artifact_path LIKE ? ESCAPE '\\')",
        (project_id, norm, escaped_prefix),
    )
    rows = await cur.fetchall()
    await cur.close()
    updated = 0
    for r in rows:
        try:
            anchor = json.loads(r["anchor_json"] or "{}")
            if not isinstance(anchor, dict):
                anchor = {}
        except Exception:
            anchor = {}
        anchor["stale_anchor"] = True
        anchor["deleted_file"] = norm
        await conn.execute(
            "UPDATE comments SET anchor_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(anchor), now, r["id"]),
        )
        updated += 1
    if updated:
        await conn.commit()
    return updated


async def update_comment_body(
    conn: aiosqlite.Connection,
    *,
    comment_id: str,
    body: str,
    severity: str | None = None,
) -> dict[str, Any]:
    clean_body = body.strip()
    if not clean_body:
        raise ValueError("Comment body cannot be empty.")
    cur_pid = await conn.execute("SELECT project_id FROM comments WHERE id = ?", (comment_id,))
    pid_row = await cur_pid.fetchone()
    await cur_pid.close()
    if pid_row is None:
        raise KeyError(f"Comment not found: {comment_id!r}")
    resolved_project_id = str(pid_row["project_id"])
    now = _utc_now_iso()
    out_severity: str | None = severity
    if severity is not None:
        clean_sev = severity.strip().lower()
        if clean_sev not in VALID_COMMENT_SEVERITIES:
            raise ValueError(
                f"Invalid severity {severity!r}; expected one of {sorted(VALID_COMMENT_SEVERITIES)}."
            )
        out_severity = clean_sev
        cur = await conn.execute(
            "UPDATE comments SET body = ?, severity = ?, updated_at = ? WHERE id = ?",
            (clean_body, clean_sev, now, comment_id),
        )
    else:
        cur = await conn.execute(
            "UPDATE comments SET body = ?, updated_at = ? WHERE id = ?",
            (clean_body, now, comment_id),
        )
    rc = cur.rowcount
    await cur.close()
    if rc > 0:
        await conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now, resolved_project_id))
    await conn.commit()
    if rc == 0:
        raise KeyError(f"Comment not found: {comment_id!r}")
    return {
        "id": comment_id,
        "project_id": resolved_project_id,
        "body": clean_body,
        "severity": out_severity,
        "updated_at": now,
    }


async def delete_comment(conn: aiosqlite.Connection, *, comment_id: str) -> dict[str, Any]:
    cur_pid = await conn.execute("SELECT project_id FROM comments WHERE id = ?", (comment_id,))
    pid_row = await cur_pid.fetchone()
    await cur_pid.close()
    if pid_row is None:
        raise KeyError(f"Comment not found: {comment_id!r}")
    resolved_project_id = str(pid_row["project_id"])
    cur = await conn.execute("DELETE FROM comments WHERE id = ?", (comment_id,))
    rc = cur.rowcount
    await cur.close()
    if rc > 0:
        await conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (_utc_now_iso(), resolved_project_id))
    await conn.commit()
    if rc == 0:
        raise KeyError(f"Comment not found: {comment_id!r}")
    return {"deleted": comment_id, "project_id": resolved_project_id}


async def set_comment_status(
    conn: aiosqlite.Connection,
    *,
    comment_id: str,
    status: str,
    project_id: str | None = None,
) -> dict[str, Any]:
    if status not in {"open", "resolved"}:
        raise ValueError("status must be 'open' or 'resolved'")
    if project_id:
        cur_pid = await conn.execute(
            "SELECT project_id FROM comments WHERE id = ? AND project_id = ?",
            (comment_id, project_id),
        )
    else:
        cur_pid = await conn.execute("SELECT project_id FROM comments WHERE id = ?", (comment_id,))
    pid_row = await cur_pid.fetchone()
    await cur_pid.close()
    if pid_row is None:
        raise KeyError(f"Comment not found: {comment_id!r}")
    resolved_project_id = str(pid_row["project_id"])
    now = _utc_now_iso()
    if project_id:
        cur = await conn.execute(
            "UPDATE comments SET status = ?, updated_at = ? WHERE id = ? AND project_id = ?",
            (status, now, comment_id, project_id),
        )
    else:
        cur = await conn.execute(
            "UPDATE comments SET status = ?, updated_at = ? WHERE id = ?",
            (status, now, comment_id),
        )
    rc = cur.rowcount
    await cur.close()
    if rc > 0:
        await conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now, resolved_project_id))
    await conn.commit()
    if rc == 0:
        raise KeyError(f"Comment not found: {comment_id!r}")
    return {
        "id": comment_id,
        "project_id": resolved_project_id,
        "status": status,
        "updated_at": now,
    }
