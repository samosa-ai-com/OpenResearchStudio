"""Asynchronous closed-vocabulary telemetry client and bounded SQLite queue.

Strict privacy and safety guarantees:
- Completely inert when `telemetry_url` or `telemetry_key` is blank (source builds,
  forks, and test suites) or when disabled via `DO_NOT_TRACK=1` / `ORS_TELEMETRY=0`.
- Zero outbound HTTP requests (not even registration) before the user accepts the
  first-run Terms & Privacy dialog with telemetry enabled.
- Dedicated `httpx.AsyncClient` with short timeouts and zero Studio cookies or auth headers.
- Every queued event passes strict schema-1 closed-vocabulary validation before touching SQLite.
- Uses an isolated WAL SQLite connection when `db_path` is provided so background flushes
  never interleave with active request transactions on the main application connection.
- All network and runtime errors are swallowed silently and logged at DEBUG so telemetry
  never slows down or breaks the application.
"""

from __future__ import annotations

import asyncio
import gzip
import json
import logging
import random
import re
import time
import uuid
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite
import httpx

from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.studio.preferences import (
    get_studio_preferences,
    update_studio_preferences,
)
from openresearchstudio.telemetry.vocab import (
    FEEDBACK_CATEGORIES,
    POLICY_VERSION,
    PRODUCT_SLUG,
    SCHEMA_VERSION,
    UI_FEEDBACK_REASONS,
    UI_FEEDBACK_SENTIMENTS,
    UI_FEEDBACK_SURFACES,
    detect_platform,
    normalize_domain_pack,
    schema_summary,
    validate_event,
)

log = logging.getLogger(__name__)

_FEEDBACK_SURFACE_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,63}$")
_VALID_FEEDBACK_SENTIMENTS = frozenset({"up", "down", "neutral"})

MAX_QUEUE_EVENTS = 1000
MAX_SENT_HISTORY = 20
MAX_BATCH_EVENTS = 50
MAX_BATCH_COMPRESSED_BYTES = 65536
MAX_REQUESTS_PER_FLUSH = 3
FLUSH_INTERVAL_S = 15 * 60
PAUSE_ON_DISABLE_MS = 24 * 60 * 60 * 1000
HTTP_TIMEOUT_S = 5.0


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _now_ms() -> int:
    return int(time.time() * 1000)


def _clamp_sample_rate(value: Any, *, default: float = 1.0) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    return max(0.0, min(1.0, float(value)))


def _is_server_paused(state: dict[str, Any], *, now_ms: int | None = None) -> bool:
    """Return True while the server kill-switch pause window is in effect."""
    current = _now_ms() if now_ms is None else now_ms
    paused_until = state.get("paused_until_ms")
    if paused_until is not None:
        return current < int(paused_until)
    return not bool(state.get("server_enabled", 1))


def app_version_code(version: str) -> int:
    """Convert a semantic version string (e.g. '0.23.0') to a monotonic integer."""
    match = re.match(r"^(\d+)(?:\.(\d+))?(?:\.(\d+))?", version.strip())
    if not match:
        return 1
    major = int(match.group(1))
    minor = int(match.group(2) or 0)
    patch = int(match.group(3) or 0)
    return max(1, min(100_000_000, major * 10_000 + minor * 100 + patch))


def detect_runtime(config: EnvConfig) -> str:
    if config.in_container:
        return "container"
    # Installed wheels live in site-packages / dist-packages rather than a git checkout.
    lower = str(__file__).lower()
    if "site-packages" in lower or "dist-packages" in lower:
        return "wheel"
    return "source"


class TelemetryService:
    """Manages closed-vocabulary event queuing, consent records, and background flushing."""

    def __init__(
        self,
        *,
        conn: aiosqlite.Connection | None,
        config: EnvConfig,
        app_version: str,
        db_path: Path | None = None,
        bind_scope: str = "loopback",
        transport: httpx.AsyncBaseTransport | None = None,
        flush_interval_s: float = FLUSH_INTERVAL_S,
        platform_name: str | None = None,
    ) -> None:
        self._conn = conn
        self._owns_conn = False
        self._db_path = db_path
        self._conn_lock = asyncio.Lock()
        self._config = config
        self._app_version = app_version
        self._app_code = app_version_code(app_version)
        self._platform = platform_name or detect_platform()
        self._device_class = "container" if config.in_container else "desktop"
        self._runtime = detect_runtime(config)
        self._bind_scope = "lan_tailnet" if bind_scope == "lan_tailnet" else "loopback"
        self._session_id = str(uuid.uuid4())
        self._transport = transport
        self._flush_interval_s = flush_interval_s
        self._client: httpx.AsyncClient | None = None
        self._task: asyncio.Task[None] | None = None
        self._flush_lock = asyncio.Lock()
        self._bg_tasks: set[asyncio.Task[None]] = set()
        self._seen_mcp_clients: set[tuple[str, str]] = set()
        self._retry_after_ms: int = 0
        self._reset_epoch: int = 0
        self._closed = False

    @property
    def configured_in_build(self) -> bool:
        return bool(self._config.telemetry_url and self._config.telemetry_key)

    @property
    def env_disabled(self) -> bool:
        return self._config.telemetry_env_override is False

    @property
    def platform(self) -> str:
        return self._platform

    def set_connection(self, conn: aiosqlite.Connection) -> None:
        self._conn = conn
        self._owns_conn = False

    async def open_dedicated_connection(self, db_path: Path) -> None:
        """Open an isolated WAL connection so telemetry never touches app request transactions."""
        async with self._conn_lock:
            self._db_path = db_path
            if self._owns_conn and self._conn is not None:
                with suppress(Exception):
                    await self._conn.close()
            self._conn = await open_connection(db_path)
            self._owns_conn = True

    async def _require_conn(self) -> aiosqlite.Connection | None:
        if self._conn is not None:
            return self._conn
        if self._db_path is None or self._closed:
            return None
        async with self._conn_lock:
            if self._conn is None and not self._closed:
                self._conn = await open_connection(self._db_path)
                self._owns_conn = True
            return self._conn

    def set_bind_scope(self, bind_scope: str) -> None:
        self._bind_scope = "lan_tailnet" if bind_scope == "lan_tailnet" else "loopback"

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(HTTP_TIMEOUT_S),
                follow_redirects=False,
                transport=self._transport,
            )
        return self._client

    def _spawn(self, coro: Any) -> None:
        if self._closed:
            coro.close()
            return
        try:
            task = asyncio.create_task(coro)
        except RuntimeError:
            coro.close()
            return
        self._bg_tasks.add(task)
        task.add_done_callback(self._bg_tasks.discard)

    def start(self) -> None:
        """Start the periodic background flush loop (non-blocking)."""
        if self._task is not None or self._closed:
            return
        if not self.configured_in_build or self.env_disabled:
            return
        self._task = asyncio.create_task(self._run_loop())

    async def close(self) -> None:
        """Cancel background tasks, close the HTTP client, and close owned DB connection."""
        self._closed = True
        if self._task is not None:
            self._task.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await self._task
            self._task = None
        for task in list(self._bg_tasks):
            task.cancel()
        if self._bg_tasks:
            with suppress(Exception):
                await asyncio.gather(*self._bg_tasks, return_exceptions=True)
            self._bg_tasks.clear()
        if self._client is not None:
            with suppress(Exception):
                await self._client.aclose()
            self._client = None
        if self._owns_conn and self._conn is not None:
            conn = self._conn
            self._conn = None
            self._owns_conn = False
            with suppress(Exception):
                await conn.close()

    async def _run_loop(self) -> None:
        try:
            while not self._closed:
                await asyncio.sleep(self._flush_interval_s)
                if self._closed:
                    break
                with suppress(Exception):
                    await self.flush_once()
        except asyncio.CancelledError:
            return

    async def _ensure_state_row(self, conn: aiosqlite.Connection) -> dict[str, Any]:
        """Read singleton row without opening an implicit write transaction when it already exists."""
        cur = await conn.execute("SELECT * FROM telemetry_state WHERE id = 1")
        try:
            row = await cur.fetchone()
        finally:
            await cur.close()
        if row is not None:
            return dict(row)

        now = _utc_now_iso()
        await conn.execute(
            """
            INSERT OR IGNORE INTO telemetry_state (id, server_enabled, sample_rate, updated_at)
            VALUES (1, 1, 1.0, ?)
            """,
            (now,),
        )
        await conn.commit()
        cur = await conn.execute("SELECT * FROM telemetry_state WHERE id = 1")
        try:
            row = await cur.fetchone()
        finally:
            await cur.close()
        return dict(row) if row else {}

    async def _purge_unsent_queue(
        self,
        conn: aiosqlite.Connection,
        *,
        keep_consent: bool = False,
    ) -> None:
        if keep_consent:
            await conn.execute(
                "DELETE FROM telemetry_queue WHERE status = 'queued' AND name != 'consent'"
            )
        else:
            await conn.execute("DELETE FROM telemetry_queue WHERE status = 'queued'")
        await conn.commit()

    async def _trim_queue(self, conn: aiosqlite.Connection) -> None:
        cur = await conn.execute(
            "SELECT COUNT(*) FROM telemetry_queue WHERE status = 'queued'"
        )
        try:
            row = await cur.fetchone()
            queued_count = int(row[0]) if row else 0
        finally:
            await cur.close()
        if queued_count > MAX_QUEUE_EVENTS:
            excess = queued_count - MAX_QUEUE_EVENTS
            await conn.execute(
                """
                DELETE FROM telemetry_queue
                WHERE event_id IN (
                    SELECT event_id FROM telemetry_queue
                    WHERE status = 'queued' AND name != 'consent'
                    ORDER BY ts_ms ASC
                    LIMIT ?
                )
                """,
                (excess,),
            )

        await conn.execute(
            """
            DELETE FROM telemetry_queue
            WHERE status = 'sent' AND event_id NOT IN (
                SELECT event_id FROM telemetry_queue
                WHERE status = 'sent'
                ORDER BY sent_at DESC, ts_ms DESC
                LIMIT ?
            )
            """,
            (MAX_SENT_HISTORY,),
        )

    async def _enqueue(
        self,
        conn: aiosqlite.Connection,
        name: str,
        props: dict[str, Any],
        *,
        event_id: str | None = None,
    ) -> bool:
        full_props = {"platform": self._platform, **props}
        ok, err = validate_event(name, full_props)
        if not ok:
            log.debug("telemetry drop invalid event=%s reason=%s", name, err)
            return False
        eid = event_id or str(uuid.uuid4())
        await conn.execute(
            """
            INSERT OR IGNORE INTO telemetry_queue
              (event_id, name, ts_ms, session_id, props_json, status, created_at)
            VALUES (?, ?, ?, ?, ?, 'queued', ?)
            """,
            (
                eid,
                name,
                _now_ms(),
                self._session_id,
                json.dumps(full_props, sort_keys=True),
                _utc_now_iso(),
            ),
        )
        await self._trim_queue(conn)
        await conn.commit()
        return True

    async def record_event(self, name: str, props: dict[str, Any] | None = None) -> bool:
        """Queue a closed-vocabulary usage event when collection is actively enabled."""
        conn = await self._require_conn()
        if conn is None or self.env_disabled or name == "consent":
            return False
        try:
            prefs = await get_studio_preferences(conn)
            if not prefs.get("telemetry_terms_accepted"):
                return False
            if not prefs.get("telemetry_enabled"):
                return False
            if not self.configured_in_build:
                return False
            state = await self._ensure_state_row(conn)
            if _is_server_paused(state):
                return False
            if state.get("token_dead_version") == self._app_version:
                return False
            sample = _clamp_sample_rate(state.get("sample_rate"), default=1.0)
            if sample <= 0.0:
                return False
            if sample < 1.0 and random.random() >= sample:
                return False
            return await self._enqueue(conn, name, dict(props or {}))
        except Exception as exc:
            log.debug("telemetry record_event failed: %s", exc)
            return False

    async def record_app_start(self) -> bool:
        conn = await self._require_conn()
        if conn is None:
            return False
        try:
            cur = await conn.execute("SELECT COUNT(*) FROM projects")
            try:
                row = await cur.fetchone()
                has_projects = bool(row and int(row[0]) > 0)
            finally:
                await cur.close()
        except Exception:
            has_projects = False
        return await self.record_event(
            "app_start",
            {
                "bind_scope": self._bind_scope,
                "has_projects": has_projects,
                "runtime": self._runtime,
            },
        )

    async def record_mcp_session_active(
        self,
        *,
        client_family: str,
        transport: str,
    ) -> bool:
        key = (client_family, transport)
        if key in self._seen_mcp_clients:
            return False
        recorded = await self.record_event(
            "mcp_session_active",
            {"client_family": client_family, "transport": transport},
        )
        if recorded:
            self._seen_mcp_clients.add(key)
        return recorded

    async def record_consent(
        self,
        *,
        terms_accepted: bool,
        telemetry_enabled: bool,
        surface: str,
        flush_now: bool = True,
    ) -> dict[str, Any]:
        """Persist user consent choice and enforce zero-network opt-out guarantees."""
        conn = await self._require_conn()
        if conn is None:
            raise RuntimeError("Telemetry database connection is not ready")
        if surface not in {"first_run", "settings"}:
            raise ValueError("surface must be 'first_run' or 'settings'")
        if not terms_accepted:
            raise ValueError("terms_accepted must be true to continue")

        effective_enabled = bool(telemetry_enabled) and not self.env_disabled
        await update_studio_preferences(
            conn,
            {
                "telemetry_terms_accepted": True,
                "telemetry_terms_version": POLICY_VERSION,
                "telemetry_terms_accepted_at": _utc_now_iso(),
                "telemetry_enabled": effective_enabled,
            },
        )
        state = await self._ensure_state_row(conn)
        has_registration = bool(state.get("install_id") and state.get("install_token"))

        if effective_enabled:
            if self.configured_in_build:
                await self._enqueue(
                    conn,
                    "consent",
                    {
                        "policy_version": POLICY_VERSION,
                        "surface": surface,
                        "terms": "accepted",
                        "usage_data": "accepted",
                    },
                )
                if surface == "first_run":
                    await self.record_event("setup_step", {"step": "terms", "action": "completed"})
                    await self.record_app_start()
                elif surface == "settings":
                    await self.record_event(
                        "setting_changed",
                        {"key": "telemetry", "value": "enabled"},
                    )
                if flush_now:
                    self._spawn(self.flush_once(allow_register=True))
        else:
            # Immediately purge all unsent usage events so nothing leaks after opt-out.
            await self._purge_unsent_queue(conn, keep_consent=False)
            # Only send a declined consent record if this install previously registered.
            # On first_run unchecked (or env-disabled), make ZERO outbound network requests.
            if self.configured_in_build and not self.env_disabled and has_registration:
                await self._enqueue(
                    conn,
                    "consent",
                    {
                        "policy_version": POLICY_VERSION,
                        "surface": surface,
                        "terms": "accepted",
                        "usage_data": "declined",
                    },
                )
                if flush_now:
                    self._spawn(self.flush_once(allow_register=False, consent_only=True))

        return await self.get_status()

    async def record_endpoint_interest(
        self,
        *,
        tier: str,
        flush_now: bool = True,
    ) -> dict[str, Any]:
        """Record local Coming Soon endpoint interest and optionally emit an anonymous vote."""
        conn = await self._require_conn()
        if conn is None:
            raise RuntimeError("Telemetry database connection is not ready")
        if tier not in {"zdr", "hipaa_baa", "standard"}:
            raise ValueError("tier must be one of 'zdr', 'hipaa_baa', or 'standard'")

        prefs = await get_studio_preferences(conn)
        state = await self._ensure_state_row(conn)
        requested = list(prefs.get("requested_air_tiers") or [])
        already_requested = tier in requested
        if not already_requested:
            requested.append(tier)
            prefs = await update_studio_preferences(
                conn,
                {"requested_air_tiers": requested},
            )

        effective_active = self._is_effectively_active(prefs, state)
        sent_telemetry = False
        if not already_requested and effective_active:
            primary_domain = normalize_domain_pack(
                str(prefs.get("default_domain_pack") or ""),
                allow_none=True,
            )
            sent_telemetry = await self.record_event(
                "endpoint_interest_requested",
                {"primary_domain": primary_domain, "tier": tier},
            )
            if sent_telemetry and flush_now:
                self._spawn(self.flush_once(allow_register=True))

        return {
            "tier": tier,
            "requested_air_tiers": list(prefs.get("requested_air_tiers") or []),
            "already_requested": already_requested,
            "telemetry_event_queued": sent_telemetry,
            "telemetry_active": effective_active,
        }

    async def record_ui_feedback(
        self,
        *,
        surface: str,
        sentiment: str,
        reason: str | None = None,
        flush_now: bool = True,
    ) -> dict[str, Any]:
        """Record a closed-vocabulary thumbs up/down UI feedback signal."""
        conn = await self._require_conn()
        if conn is None:
            raise RuntimeError("Telemetry database connection is not ready")
        if surface not in UI_FEEDBACK_SURFACES:
            raise ValueError(
                f"surface must be one of {', '.join(UI_FEEDBACK_SURFACES)}"
            )
        if sentiment not in UI_FEEDBACK_SENTIMENTS:
            raise ValueError("sentiment must be 'up' or 'down'")
        if reason is not None and reason not in UI_FEEDBACK_REASONS:
            raise ValueError(
                f"reason must be one of {', '.join(UI_FEEDBACK_REASONS)}"
            )

        prefs = await get_studio_preferences(conn)
        state = await self._ensure_state_row(conn)
        effective_active = self._is_effectively_active(prefs, state)
        props: dict[str, Any] = {"surface": surface, "sentiment": sentiment}
        if reason is not None:
            props["reason"] = reason

        sent = False
        if effective_active:
            sent = await self.record_event("ui_feedback", props)
            if sent and flush_now:
                self._spawn(self.flush_once(allow_register=True))

        return {
            "recorded": sent,
            "telemetry_active": effective_active,
            "configured_in_build": self.configured_in_build,
            "surface": surface,
            "sentiment": sentiment,
            "reason": reason,
        }

    async def submit_feedback(
        self,
        *,
        category: str,
        message: str,
        surface: str = "global_dialog",
        sentiment: str | None = None,
    ) -> dict[str, Any]:
        """Submit explicit user-initiated feedback to POST /v1/feedback.

        Never registers an install or enables background telemetry; when no active
        install token exists (e.g. telemetry opted out), submits once with the
        product enrollment key and install_id omitted.
        """
        if category not in FEEDBACK_CATEGORIES:
            raise ValueError(
                f"category must be one of {', '.join(FEEDBACK_CATEGORIES)}"
            )
        if sentiment is not None and sentiment not in _VALID_FEEDBACK_SENTIMENTS:
            raise ValueError("sentiment must be 'up', 'down', 'neutral', or null")
        norm_surface = (surface or "global_dialog").strip().lower()
        if not _FEEDBACK_SURFACE_RE.fullmatch(norm_surface):
            raise ValueError(
                "surface must match ^[a-z0-9][a-z0-9_.-]{0,63}$"
            )
        if not isinstance(message, str) or "\x00" in message:
            raise ValueError("message must be a valid text string")
        cleaned = message.strip()
        if len(cleaned) < 3 or len(cleaned) > 2000:
            raise ValueError("message must be between 3 and 2000 characters")

        if not self.configured_in_build:
            return {
                "sent": False,
                "reason": "unconfigured",
                "detail": (
                    "Feedback server is only configured in release builds "
                    "(set ORS_TELEMETRY_URL and ORS_TELEMETRY_KEY to test locally)."
                ),
            }

        url = self._config.telemetry_url.rstrip("/") + "/v1/feedback"
        base_payload: dict[str, Any] = {
            "product": PRODUCT_SLUG,
            "category": category,
            "sentiment": sentiment,
            "surface": norm_surface,
            "message": cleaned,
            "app_version": self._app_version,
            "platform": self._platform,
        }

        install_id: str | None = None
        install_token: str | None = None
        if not self.env_disabled:
            conn = await self._require_conn()
            if conn is not None:
                with suppress(Exception):
                    prefs = await get_studio_preferences(conn)
                    if bool(prefs.get("telemetry_enabled")):
                        cur = await conn.execute(
                            "SELECT install_id, install_token, token_dead_version FROM telemetry_state WHERE id = 1"
                        )
                        try:
                            row = await cur.fetchone()
                        finally:
                            await cur.close()
                        if (
                            row is not None
                            and row["install_id"]
                            and row["install_token"]
                            and row["token_dead_version"] != self._app_version
                        ):
                            install_id = str(row["install_id"])
                            install_token = str(row["install_token"])

        client = self._get_client()

        async def _post(bearer: str, include_install_id: bool) -> httpx.Response:
            payload = dict(base_payload)
            if include_install_id and install_id:
                payload["install_id"] = install_id
            return await client.post(
                url,
                json=payload,
                headers={"Authorization": f"Bearer {bearer}"},
            )

        try:
            if install_id and install_token:
                resp = await _post(install_token, include_install_id=True)
                if resp.status_code == 403:
                    resp = await _post(self._config.telemetry_key, include_install_id=False)
            else:
                resp = await _post(self._config.telemetry_key, include_install_id=False)
        except Exception as exc:
            log.debug("explicit feedback submission failed: %s", exc)
            return {
                "sent": False,
                "reason": "network_error",
                "detail": (
                    "Could not reach the feedback server. Check your internet "
                    "connection or report on GitHub."
                ),
            }

        if resp.status_code == 200:
            feedback_id: Any = None
            with suppress(Exception):
                parsed = resp.json()
                if isinstance(parsed, dict):
                    feedback_id = parsed.get("id")
            return {"sent": True, "feedback_id": feedback_id}

        if resp.status_code == 429:
            return {
                "sent": False,
                "reason": "rate_limited",
                "detail": "Too many feedback submissions recently. Please try again later.",
            }

        detail = f"Feedback server returned HTTP {resp.status_code}."
        with suppress(Exception):
            parsed = resp.json()
            if isinstance(parsed, dict) and isinstance(parsed.get("reason"), str):
                detail = f"Feedback rejected ({parsed['reason']})."
        return {
            "sent": False,
            "reason": "server_rejected",
            "detail": detail,
        }

    def _is_effectively_active(self, prefs: dict[str, Any], state: dict[str, Any]) -> bool:
        return bool(
            self.configured_in_build
            and not self.env_disabled
            and prefs.get("telemetry_terms_accepted")
            and prefs.get("telemetry_enabled")
            and not _is_server_paused(state)
            and state.get("token_dead_version") != self._app_version
        )

    async def reset_install(self) -> dict[str, Any]:
        """Clear local install ID, token, and event history without affecting research data."""
        conn = await self._require_conn()
        if conn is None:
            raise RuntimeError("Telemetry database connection is not ready")
        self._reset_epoch += 1
        now = _utc_now_iso()
        await conn.execute("DELETE FROM telemetry_queue")
        await conn.execute(
            """
            INSERT INTO telemetry_state
              (id, install_id, install_token, region, server_enabled, sample_rate,
               paused_until_ms, token_dead_version, registered_at, last_flush_at, updated_at)
            VALUES (1, NULL, NULL, NULL, 1, 1.0, NULL, NULL, NULL, NULL, ?)
            ON CONFLICT(id) DO UPDATE SET
              install_id = NULL,
              install_token = NULL,
              region = NULL,
              server_enabled = 1,
              sample_rate = 1.0,
              paused_until_ms = NULL,
              token_dead_version = NULL,
              registered_at = NULL,
              last_flush_at = NULL,
              updated_at = excluded.updated_at
            """,
            (now,),
        )
        await conn.commit()
        self._session_id = str(uuid.uuid4())
        self._seen_mcp_clients.clear()
        return await self.get_status()

    async def _register_install(
        self,
        conn: aiosqlite.Connection,
        *,
        expected_epoch: int,
    ) -> dict[str, Any] | None:
        url = self._config.telemetry_url.rstrip("/") + "/v1/install"
        payload = {
            "product": PRODUCT_SLUG,
            "schema": SCHEMA_VERSION,
            "installed_at": _now_ms(),
            "app": {
                "version": self._app_version,
                "code": self._app_code,
                "build": "release" if self._runtime != "source" else "debug",
            },
            "device": {
                "sdk": 0,
                "device_class": self._device_class,
                "platform": self._platform,
            },
            "locale": "en-US",
        }
        client = self._get_client()
        try:
            resp = await client.post(
                url,
                json=payload,
                headers={"Authorization": f"Bearer {self._config.telemetry_key}"},
            )
        except Exception as exc:
            log.debug("telemetry install registration failed: %s", exc)
            return None

        if self._reset_epoch != expected_epoch:
            return None
        if resp.status_code != 200:
            log.debug("telemetry install rejected status=%s", resp.status_code)
            return None
        try:
            body = resp.json()
        except Exception:
            return None
        install_id = body.get("install_id")
        install_token = body.get("token")
        if not isinstance(install_id, str) or not isinstance(install_token, str):
            return None

        cfg = body.get("config") or {}
        if not isinstance(cfg, dict):
            cfg = {}
        enabled_flag = cfg.get("enabled", True) is not False
        server_enabled = 1 if enabled_flag else 0
        paused_until = None if enabled_flag else (_now_ms() + PAUSE_ON_DISABLE_MS)
        sample_rate = _clamp_sample_rate(cfg.get("sample"), default=1.0)
        region = str(body.get("region") or "other")
        now = _utc_now_iso()
        await conn.execute(
            """
            UPDATE telemetry_state
            SET install_id = ?, install_token = ?, region = ?, server_enabled = ?,
                sample_rate = ?, paused_until_ms = ?, token_dead_version = NULL,
                registered_at = ?, updated_at = ?
            WHERE id = 1
            """,
            (
                install_id,
                install_token,
                region,
                server_enabled,
                sample_rate,
                paused_until,
                now,
                now,
            ),
        )
        if not enabled_flag:
            await self._purge_unsent_queue(conn, keep_consent=True)
        await conn.commit()
        return await self._ensure_state_row(conn)

    async def flush_once(
        self,
        *,
        allow_register: bool = True,
        consent_only: bool = False,
    ) -> dict[str, Any]:
        """Flush queued events in bounded gzip batches according to wire contract."""
        result: dict[str, Any] = {"sent": 0, "dropped": 0, "skipped_reason": None}
        try:
            conn = await self._require_conn()
            if conn is None:
                result["skipped_reason"] = "no_db"
                return result
            if not self.configured_in_build:
                result["skipped_reason"] = "unconfigured"
                return result
            if self.env_disabled:
                result["skipped_reason"] = "env_disabled"
                return result
            if self._retry_after_ms and _now_ms() < self._retry_after_ms:
                result["skipped_reason"] = "rate_limited"
                return result

            async with self._flush_lock:
                epoch = self._reset_epoch
                prefs = await get_studio_preferences(conn)
                if not prefs.get("telemetry_terms_accepted"):
                    result["skipped_reason"] = "terms_not_accepted"
                    return result
                if not consent_only and not prefs.get("telemetry_enabled"):
                    result["skipped_reason"] = "disabled"
                    return result

                state = await self._ensure_state_row(conn)
                dead_version = state.get("token_dead_version")
                if dead_version == self._app_version:
                    result["skipped_reason"] = "token_dead"
                    return result
                if _is_server_paused(state):
                    result["skipped_reason"] = "server_paused"
                    return result

                needs_register = (
                    not state.get("install_id")
                    or not state.get("install_token")
                    or (dead_version is not None and dead_version != self._app_version)
                )
                if needs_register:
                    if not allow_register:
                        result["skipped_reason"] = "not_registered"
                        return result
                    registered = await self._register_install(conn, expected_epoch=epoch)
                    if not registered:
                        result["skipped_reason"] = (
                            "reset_during_flush"
                            if self._reset_epoch != epoch
                            else "register_failed"
                        )
                        return result
                    state = registered
                    if _is_server_paused(state):
                        result["skipped_reason"] = "server_disabled"
                        return result

                install_id = str(state["install_id"])
                install_token = str(state["install_token"])
                events_url = self._config.telemetry_url.rstrip("/") + "/v1/events"
                client = self._get_client()

                for _ in range(MAX_REQUESTS_PER_FLUSH):
                    if self._reset_epoch != epoch:
                        result["skipped_reason"] = "reset_during_flush"
                        break
                    if not consent_only:
                        cur_prefs = await get_studio_preferences(conn)
                        if not cur_prefs.get("telemetry_enabled"):
                            result["skipped_reason"] = "disabled"
                            break

                    if consent_only:
                        cur = await conn.execute(
                            """
                            SELECT event_id, name, ts_ms, session_id, props_json
                            FROM telemetry_queue
                            WHERE status = 'queued' AND name = 'consent'
                            ORDER BY ts_ms ASC
                            LIMIT ?
                            """,
                            (MAX_BATCH_EVENTS,),
                        )
                    else:
                        cur = await conn.execute(
                            """
                            SELECT event_id, name, ts_ms, session_id, props_json
                            FROM telemetry_queue
                            WHERE status = 'queued'
                            ORDER BY CASE WHEN name = 'consent' THEN 0 ELSE 1 END, ts_ms ASC
                            LIMIT ?
                            """,
                            (MAX_BATCH_EVENTS,),
                        )
                    try:
                        rows = await cur.fetchall()
                    finally:
                        await cur.close()

                    if not rows:
                        break

                    batch_rows: list[Any] = []
                    batch_events: list[dict[str, Any]] = []
                    compressed = b""
                    for row in rows:
                        candidate_event = {
                            "id": str(row["event_id"]),
                            "name": str(row["name"]),
                            "ts": int(row["ts_ms"]),
                            "session_id": str(row["session_id"]),
                            "props": json.loads(str(row["props_json"])),
                        }
                        envelope = {
                            "schema": SCHEMA_VERSION,
                            "product": PRODUCT_SLUG,
                            "install_id": install_id,
                            "sent_at": _now_ms(),
                            "app": {
                                "version": self._app_version,
                                "code": self._app_code,
                                "build": "release" if self._runtime != "source" else "debug",
                                "sdk": 0,
                                "locale": "en-US",
                                "device_class": self._device_class,
                            },
                            "events": [*batch_events, candidate_event],
                        }
                        encoded = gzip.compress(json.dumps(envelope).encode("utf-8"))
                        if batch_events and len(encoded) > MAX_BATCH_COMPRESSED_BYTES:
                            break
                        batch_rows.append(row)
                        batch_events.append(candidate_event)
                        compressed = encoded

                    if not batch_events:
                        break

                    try:
                        resp = await client.post(
                            events_url,
                            content=compressed,
                            headers={
                                "Authorization": f"Bearer {install_token}",
                                "Content-Encoding": "gzip",
                                "Content-Type": "application/json",
                            },
                        )
                    except Exception as exc:
                        log.debug("telemetry flush network error: %s", exc)
                        result["skipped_reason"] = "network_error"
                        break

                    if self._reset_epoch != epoch:
                        result["skipped_reason"] = "reset_during_flush"
                        break

                    now_iso = _utc_now_iso()
                    if resp.status_code == 200:
                        body: dict[str, Any] = {}
                        with suppress(Exception):
                            parsed = resp.json()
                            if isinstance(parsed, dict):
                                body = parsed
                        ids = [str(r["event_id"]) for r in batch_rows]
                        ph = ",".join("?" for _ in ids)
                        await conn.execute(
                            f"UPDATE telemetry_queue SET status = 'sent', sent_at = ? WHERE event_id IN ({ph})",
                            [now_iso, *ids],
                        )
                        if body.get("enabled") is False:
                            pause_until = _now_ms() + PAUSE_ON_DISABLE_MS
                            await conn.execute(
                                """
                                UPDATE telemetry_state
                                SET server_enabled = 0, paused_until_ms = ?, last_flush_at = ?, updated_at = ?
                                WHERE id = 1
                                """,
                                (pause_until, now_iso, now_iso),
                            )
                            await self._purge_unsent_queue(conn, keep_consent=False)
                            result["sent"] += len(ids)
                            result["skipped_reason"] = "server_disabled"
                            break
                        new_sample = body.get("sample")
                        if not isinstance(new_sample, bool) and isinstance(new_sample, (int, float)):
                            await conn.execute(
                                """
                                UPDATE telemetry_state
                                SET server_enabled = 1, paused_until_ms = NULL, sample_rate = ?,
                                    last_flush_at = ?, updated_at = ?
                                WHERE id = 1
                                """,
                                (_clamp_sample_rate(new_sample), now_iso, now_iso),
                            )
                        else:
                            await conn.execute(
                                """
                                UPDATE telemetry_state
                                SET server_enabled = 1, paused_until_ms = NULL,
                                    last_flush_at = ?, updated_at = ?
                                WHERE id = 1
                                """,
                                (now_iso, now_iso),
                            )
                        await self._trim_queue(conn)
                        await conn.commit()
                        result["sent"] += len(ids)
                        continue

                    if resp.status_code in {401, 403}:
                        await conn.execute(
                            """
                            UPDATE telemetry_state
                            SET token_dead_version = ?, install_id = NULL, install_token = NULL, updated_at = ?
                            WHERE id = 1
                            """,
                            (self._app_version, now_iso),
                        )
                        await conn.commit()
                        result["skipped_reason"] = "token_dead"
                        break

                    if resp.status_code == 429:
                        retry_ms = 60_000
                        with suppress(Exception):
                            retry_ms = int(resp.json().get("retry_after_ms", retry_ms))
                        self._retry_after_ms = _now_ms() + max(1000, retry_ms)
                        result["skipped_reason"] = "rate_limited"
                        break

                    if resp.status_code in {400, 413}:
                        non_consent_ids = [
                            str(r["event_id"]) for r in batch_rows if str(r["name"]) != "consent"
                        ]
                        if non_consent_ids:
                            ph = ",".join("?" for _ in non_consent_ids)
                            await conn.execute(
                                f"DELETE FROM telemetry_queue WHERE event_id IN ({ph})",
                                non_consent_ids,
                            )
                            await conn.commit()
                            result["dropped"] += len(non_consent_ids)
                        result["skipped_reason"] = f"http_{resp.status_code}"
                        break

                    result["skipped_reason"] = f"http_{resp.status_code}"
                    break
        except Exception as exc:
            log.debug("telemetry flush failed: %s", exc)
            result["skipped_reason"] = "internal_error"

        return result

    async def get_status(self) -> dict[str, Any]:
        """Return privacy status, allowed schema, and literal recent payloads for the UI."""
        conn = await self._require_conn()
        if conn is None:
            return {
                "configured_in_build": self.configured_in_build,
                "env_disabled": self.env_disabled,
                "env_disabled_reason": self._config.telemetry_env_disabled_reason,
                "terms_accepted": False,
                "terms_accepted_version": 0,
                "terms_accepted_at": None,
                "telemetry_enabled": False,
                "effective_active": False,
                "server_paused": False,
                "policy_version": POLICY_VERSION,
                "schema_version": SCHEMA_VERSION,
                "platform": self._platform,
                "device_class": self._device_class,
                "registered": False,
                "queued_count": 0,
                "requested_air_tiers": [],
                "recent_payloads": [],
                "schema": schema_summary(),
            }
        prefs = await get_studio_preferences(conn)
        state = await self._ensure_state_row(conn)
        cur_cnt = await conn.execute(
            "SELECT COUNT(*) FROM telemetry_queue WHERE status = 'queued'"
        )
        try:
            row_cnt = await cur_cnt.fetchone()
            queued_count = int(row_cnt[0]) if row_cnt else 0
        finally:
            await cur_cnt.close()

        cur_recent = await conn.execute(
            """
            SELECT event_id, name, ts_ms, session_id, props_json, status, created_at, sent_at
            FROM telemetry_queue
            ORDER BY ts_ms DESC
            LIMIT ?
            """,
            (MAX_SENT_HISTORY,),
        )
        try:
            recent_rows = await cur_recent.fetchall()
        finally:
            await cur_recent.close()

        recent_payloads = [
            {
                "id": str(r["event_id"]),
                "name": str(r["name"]),
                "ts": int(r["ts_ms"]),
                "session_id": str(r["session_id"]),
                "props": json.loads(str(r["props_json"])),
                "status": str(r["status"]),
                "sent_at": r["sent_at"],
            }
            for r in recent_rows
        ]
        terms_accepted = bool(prefs.get("telemetry_terms_accepted", False))
        pref_enabled = bool(prefs.get("telemetry_enabled", True))
        server_paused = _is_server_paused(state)
        return {
            "configured_in_build": self.configured_in_build,
            "env_disabled": self.env_disabled,
            "env_disabled_reason": self._config.telemetry_env_disabled_reason,
            "terms_accepted": terms_accepted,
            "terms_accepted_version": int(prefs.get("telemetry_terms_version") or 0),
            "terms_accepted_at": prefs.get("telemetry_terms_accepted_at"),
            "telemetry_enabled": pref_enabled and not self.env_disabled,
            "effective_active": self._is_effectively_active(prefs, state),
            "server_paused": server_paused,
            "policy_version": POLICY_VERSION,
            "schema_version": SCHEMA_VERSION,
            "platform": self._platform,
            "device_class": self._device_class,
            "registered": bool(state.get("install_id")),
            "install_id_preview": (
                f"{str(state['install_id'])[:8]}..." if state.get("install_id") else None
            ),
            "region": state.get("region"),
            "last_flush_at": state.get("last_flush_at"),
            "queued_count": queued_count,
            "requested_air_tiers": list(prefs.get("requested_air_tiers") or []),
            "recent_payloads": recent_payloads,
            "schema": schema_summary(),
        }
