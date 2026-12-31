"""Persistent, fingerprint-aware human alert acknowledgements.

Acknowledged alerts stay quiet across restarts and refreshes until a genuinely
new condition appears (for example, a newer workspace stage or a newly bypassed
gate for ``phase_drift``, or modified anomalies / comment content). High-PHI
unreviewed dataset alerts are intentionally excluded so they can only be
cleared through explicit PHI review/attestation.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import UTC, datetime
from typing import Any

import aiosqlite

from openresearchstudio.studio.state_machine import STAGE_ORDER

VALID_ALERT_KINDS = frozenset({"phase_drift", "failed_batch", "comment_alert"})


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def compute_phase_drift_fingerprint(drift: dict[str, Any]) -> str:
    """Canonical fingerprint of a phase/gate drift state.

    Intentionally excludes ``recorded_phase`` so advancing the recorded phase
    forward without clearing the same bypassed gate does not re-trigger an
    already-acknowledged alert.
    """
    payload = {
        "detected_stage": str(drift.get("detected_stage") or ""),
        "bypassed_gates": sorted({str(g) for g in (drift.get("bypassed_gates") or []) if g}),
    }
    return json.dumps(payload, sort_keys=True, separators=(",", ":"))


def is_phase_drift_acknowledged(
    drift: dict[str, Any],
    ack_row: dict[str, Any] | None,
) -> bool:
    """Return True if ``ack_row`` covers the current drift stage and bypassed gates."""
    if not ack_row or not drift.get("out_of_sync"):
        return False
    raw_fp = str(ack_row.get("fingerprint") or "").strip()
    if not raw_fp:
        return False
    try:
        ack_data = json.loads(raw_fp)
    except Exception:
        return False
    if not isinstance(ack_data, dict):
        return False
    ack_stage = str(ack_data.get("detected_stage") or "")
    ack_gates = {str(g) for g in (ack_data.get("bypassed_gates") or []) if g}
    cur_stage = str(drift.get("detected_stage") or "")
    cur_gates = {str(g) for g in (drift.get("bypassed_gates") or []) if g}
    return STAGE_ORDER.get(cur_stage, 0) <= STAGE_ORDER.get(ack_stage, 0) and cur_gates.issubset(ack_gates)


def compute_failed_batch_fingerprint(anomalies: list[Any] | str) -> str:
    """Return a 16-char SHA-256 fingerprint for a collection batch's anomalies."""
    parsed: Any = anomalies
    if isinstance(anomalies, str):
        try:
            parsed = json.loads(anomalies or "[]")
        except Exception:
            parsed = [anomalies]
    normalized = json.dumps(parsed, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:16]


def compute_comment_alert_fingerprint(row: dict[str, Any]) -> str:
    """Return a 16-char SHA-256 fingerprint for a blocker / stale-anchor comment."""
    payload = {
        "severity": str(row.get("severity") or "").strip().lower(),
        "status": str(row.get("status") or "open").strip().lower(),
        "body": str(row.get("body") or ""),
        "anchor_json": str(row.get("anchor_json") or ""),
    }
    normalized = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:16]


def is_simple_alert_acknowledged(
    current_fp: str,
    ack_row: dict[str, Any] | None,
) -> bool:
    """Return True if ``ack_row`` matches the exact current fingerprint."""
    return bool(ack_row and str(ack_row.get("fingerprint") or "") == current_fp)


def attach_drift_ack_state(
    drift: dict[str, Any],
    ack_row: dict[str, Any] | None,
) -> dict[str, Any]:
    """Return a copy of ``drift`` enriched with acknowledgement state and fingerprint."""
    out = dict(drift)
    fp = compute_phase_drift_fingerprint(drift) if drift.get("out_of_sync") else ""
    acked = is_phase_drift_acknowledged(drift, ack_row)
    out["fingerprint"] = fp
    out["acknowledged"] = acked
    out["acknowledged_at"] = str(ack_row.get("acknowledged_at")) if acked and ack_row else None
    out["acknowledged_note"] = str(ack_row.get("note") or "") if acked and ack_row else ""
    return out


async def list_alert_acknowledgements(
    conn: aiosqlite.Connection,
    alert_kind: str | None = None,
) -> dict[tuple[str, str], dict[str, Any]]:
    """Fetch stored acknowledgements keyed by ``(alert_kind, entity_id)``."""
    try:
        if alert_kind is not None:
            cur = await conn.execute(
                """
                SELECT alert_kind, entity_id, fingerprint, note, acknowledged_by, acknowledged_at
                FROM alert_acknowledgements
                WHERE alert_kind = ?
                """,
                (alert_kind,),
            )
        else:
            cur = await conn.execute(
                """
                SELECT alert_kind, entity_id, fingerprint, note, acknowledged_by, acknowledged_at
                FROM alert_acknowledgements
                """
            )
        rows = await cur.fetchall()
        await cur.close()
    except (sqlite3.OperationalError, aiosqlite.OperationalError):
        return {}
    return {(str(r["alert_kind"]), str(r["entity_id"])): dict(r) for r in rows}


async def acknowledge_alert(
    conn: aiosqlite.Connection,
    *,
    alert_kind: str,
    entity_id: str,
    fingerprint: str = "",
    note: str = "",
    actor: str = "human",
) -> dict[str, Any]:
    """Upsert a persistent human acknowledgement for an alert."""
    kind = alert_kind.strip()
    eid = entity_id.strip()
    if kind not in VALID_ALERT_KINDS:
        raise ValueError(
            f"Invalid alert_kind '{alert_kind}'. Allowed: {', '.join(sorted(VALID_ALERT_KINDS))}."
        )
    if not eid:
        raise ValueError("entity_id must be non-empty.")
    now = _utc_now_iso()
    clean_note = note.strip()
    clean_actor = actor.strip() or "human"
    await conn.execute(
        """
        INSERT INTO alert_acknowledgements (
            alert_kind, entity_id, fingerprint, note, acknowledged_by, acknowledged_at
        )
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(alert_kind, entity_id) DO UPDATE SET
            fingerprint = excluded.fingerprint,
            note = excluded.note,
            acknowledged_by = excluded.acknowledged_by,
            acknowledged_at = excluded.acknowledged_at
        """,
        (kind, eid, fingerprint, clean_note, clean_actor, now),
    )
    await conn.commit()
    return {
        "alert_kind": kind,
        "entity_id": eid,
        "fingerprint": fingerprint,
        "note": clean_note,
        "acknowledged_by": clean_actor,
        "acknowledged_at": now,
    }


async def restore_alert(
    conn: aiosqlite.Connection,
    *,
    alert_kind: str,
    entity_id: str,
) -> bool:
    """Remove a stored acknowledgement so the alert re-surfaces immediately."""
    kind = alert_kind.strip()
    eid = entity_id.strip()
    if kind not in VALID_ALERT_KINDS:
        raise ValueError(
            f"Invalid alert_kind '{alert_kind}'. Allowed: {', '.join(sorted(VALID_ALERT_KINDS))}."
        )
    if not eid:
        raise ValueError("entity_id must be non-empty.")
    try:
        cur = await conn.execute(
            "DELETE FROM alert_acknowledgements WHERE alert_kind = ? AND entity_id = ?",
            (kind, eid),
        )
        await conn.commit()
        return cur.rowcount > 0
    except (sqlite3.OperationalError, aiosqlite.OperationalError):
        return False
