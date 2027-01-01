"""Universal human-in-the-loop action requests & fulfillment state management."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from typing import Any

import aiosqlite

VALID_REQUEST_KINDS: frozenset[str] = frozenset(
    {
        "dataset_download",
        "paper_or_pdf",
        "file_upload",
        "decision_or_input",
        "credential_or_secret",
        "manual_action",
        "gate_autonomy_grant",
    }
)

VALID_REQUEST_PRIORITIES: frozenset[str] = frozenset({"blocking", "high", "normal", "low"})
VALID_REQUEST_STATUSES: frozenset[str] = frozenset({"open", "fulfilled", "dismissed"})
VALID_PRIVACY_TIERS: frozenset[str] = frozenset({"public", "deidentified", "restricted-phi"})

_KIND_ALIASES: dict[str, str] = {
    "dataset_access": "dataset_download",
    "paper_download": "paper_or_pdf",
    "secret": "credential_or_secret",
    "api_key": "credential_or_secret",
}


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _hydrate_row(row: aiosqlite.Row | dict[str, Any], *, base_url: str = "http://127.0.0.1:8790") -> dict[str, Any]:
    item = dict(row)
    raw_meta = item.pop("response_meta_json", "{}")
    try:
        item["response_meta"] = json.loads(raw_meta or "{}") if isinstance(raw_meta, str) else dict(raw_meta or {})
    except json.JSONDecodeError:
        item["response_meta"] = {}
    rid = str(item["id"])
    item["action_url"] = f"{base_url.rstrip('/')}/inbox?id={rid}"
    return item


async def create_human_request(
    conn: aiosqlite.Connection,
    *,
    project_id: str | None,
    kind: str,
    title: str,
    reason: str = "",
    instructions: str = "",
    target_url: str = "",
    expected_artifact: str = "",
    destination_hint: str = "",
    privacy_tier: str = "public",
    priority: str = "blocking",
    requested_by: str = "lead-researcher",
    base_url: str = "http://127.0.0.1:8790",
) -> dict[str, Any]:
    """Persist a new human action request and return hydrated details incl. `action_url`."""
    clean_title = title.strip()
    if not clean_title:
        raise ValueError("title must not be empty.")
    raw_kind = kind.strip().lower()
    clean_kind = _KIND_ALIASES.get(raw_kind, raw_kind)
    if clean_kind not in VALID_REQUEST_KINDS:
        raise ValueError(
            f"Invalid kind {kind!r}; expected one of {sorted(VALID_REQUEST_KINDS)}."
        )
    clean_priority = priority.strip().lower() or "blocking"
    if clean_priority not in VALID_REQUEST_PRIORITIES:
        raise ValueError(
            f"Invalid priority {clean_priority!r}; expected one of {sorted(VALID_REQUEST_PRIORITIES)}."
        )
    clean_tier = privacy_tier.strip() or "public"
    if clean_tier not in VALID_PRIVACY_TIERS:
        raise ValueError(
            f"Invalid privacy_tier {clean_tier!r}; expected one of {sorted(VALID_PRIVACY_TIERS)}."
        )

    rid = str(uuid.uuid4())
    now = _utc_now_iso()
    await conn.execute(
        """
        INSERT INTO human_requests (
            id, project_id, kind, title, reason, instructions, target_url,
            expected_artifact, destination_hint, privacy_tier, priority, status,
            requested_by, response_text, response_artifact, response_meta_json,
            created_at, updated_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, '', '', '{}', ?, ?, NULL)
        """,
        (
            rid,
            project_id,
            clean_kind,
            clean_title[:200],
            reason.strip(),
            instructions.strip(),
            target_url.strip(),
            expected_artifact.strip(),
            destination_hint.strip(),
            clean_tier,
            clean_priority,
            requested_by.strip() or "lead-researcher",
            now,
            now,
        ),
    )
    await conn.commit()
    rec = await get_human_request(conn, rid, base_url=base_url)
    if clean_kind == "gate_autonomy_grant":
        rec["chat_handoff_hint"] = (
            f"Share action_url ({rec['action_url']}) with the user so they can review and grant "
            "this autonomy policy with a 1-click HMAC-signed approval in Studio's Action Inbox. "
            "Autonomy grants cannot be fulfilled via studio__resolve_human_request from chat."
        )
    else:
        rec["chat_handoff_hint"] = (
            f"Share action_url ({rec['action_url']}) with the user so they can fulfill this in 1 click "
            "in Studio (upload, browse workstation files, or save a secret securely to the vault). "
            "Also let them know they can reply directly in chat if faster — and if they do, call "
            f"studio__resolve_human_request(request_id='{rid}', status='fulfilled', ...)."
        )
    return rec


async def get_human_request(
    conn: aiosqlite.Connection,
    request_id: str,
    *,
    base_url: str = "http://127.0.0.1:8790",
) -> dict[str, Any]:
    cur = await conn.execute(
        """
        SELECT hr.*, p.slug AS project_slug, p.name AS project_name
        FROM human_requests hr
        LEFT JOIN projects p ON p.id = hr.project_id
        WHERE hr.id = ?
        """,
        (request_id,),
    )
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise KeyError(f"Human request not found: {request_id!r}")
    return _hydrate_row(row, base_url=base_url)


async def list_human_requests(
    conn: aiosqlite.Connection,
    *,
    project_id: str | None = None,
    status: str | None = None,
    kind: str | None = None,
    limit: int = 100,
    exclude_archived: bool = True,
    include_global: bool | None = None,
    base_url: str = "http://127.0.0.1:8790",
) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    use_global = (project_id is None) if include_global is None else include_global
    if project_id:
        if use_global:
            clauses.append("(hr.project_id = ? OR hr.project_id IS NULL)")
        else:
            clauses.append("hr.project_id = ?")
        params.append(project_id)
    if exclude_archived:
        clauses.append("(p.id IS NULL OR p.workflow_status != 'archived')")
    if status and status != "all":
        clauses.append("hr.status = ?")
        params.append(status)
    if kind and kind != "all":
        clauses.append("hr.kind = ?")
        params.append(kind)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(max(1, min(limit, 500)))
    cur = await conn.execute(
        f"""
        SELECT hr.*, p.slug AS project_slug, p.name AS project_name
        FROM human_requests hr
        LEFT JOIN projects p ON p.id = hr.project_id
        {where}
        ORDER BY
            CASE hr.status WHEN 'open' THEN 0 WHEN 'fulfilled' THEN 1 ELSE 2 END,
            CASE hr.priority WHEN 'blocking' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
            hr.created_at DESC
        LIMIT ?
        """,
        params,
    )
    rows = await cur.fetchall()
    await cur.close()
    return [_hydrate_row(r, base_url=base_url) for r in rows]


async def resolve_human_request(
    conn: aiosqlite.Connection,
    *,
    request_id: str,
    status: str = "fulfilled",
    response_text: str = "",
    response_artifact: str = "",
    response_meta: dict[str, Any] | None = None,
    base_url: str = "http://127.0.0.1:8790",
) -> dict[str, Any]:
    clean_status = status.strip().lower()
    if clean_status not in VALID_REQUEST_STATUSES:
        raise ValueError(
            f"Invalid status {clean_status!r}; expected one of {sorted(VALID_REQUEST_STATUSES)}."
        )
    existing = await get_human_request(conn, request_id, base_url=base_url)
    now = _utc_now_iso()
    merged_meta = dict(existing.get("response_meta") or {})
    if response_meta:
        merged_meta.update(response_meta)
    resolved_at = None if clean_status == "open" else now
    final_text = response_text.strip() if response_text.strip() else str(existing.get("response_text") or "")
    final_artifact = (
        response_artifact.strip() if response_artifact.strip() else str(existing.get("response_artifact") or "")
    )
    await conn.execute(
        """
        UPDATE human_requests
        SET status = ?,
            response_text = ?,
            response_artifact = ?,
            response_meta_json = ?,
            updated_at = ?,
            resolved_at = ?
        WHERE id = ?
        """,
        (
            clean_status,
            final_text,
            final_artifact,
            json.dumps(merged_meta),
            now,
            resolved_at,
            request_id,
        ),
    )
    await conn.commit()
    return await get_human_request(conn, request_id, base_url=base_url)


async def delete_human_request(conn: aiosqlite.Connection, request_id: str) -> bool:
    cur = await conn.execute("DELETE FROM human_requests WHERE id = ?", (request_id,))
    await conn.commit()
    return cur.rowcount > 0
