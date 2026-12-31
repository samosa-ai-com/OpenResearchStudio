"""FastMCP token verifier and authorization middleware backed by `PolicyEngine`.

Implements `docs/SCHEMA.md` §7.2 and §8.2:
- `PolicyTokenVerifier(TokenVerifier)` authenticates bearer tokens via
  `PolicyEngine.authenticate_token` and attaches the resolved `Principal` to `AccessToken.claims`.
- `GatewayAuthMiddleware(AuthMiddleware)` double-enforces `PolicyEngine.is_allowed` across
  `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`,
  `prompts/list`, and `prompts/get` (never granting on its own).
- Provides caller credential-header stripping helpers (`Authorization`, `Proxy-Authorization`,
  `X-API-Key`, `API-Key`, `X-ORS-Token`, `Cookie`) so caller gateway tokens are never leaked
  to upstream servers.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable, Mapping
from typing import Any

import structlog
from fastmcp.exceptions import ToolError
from fastmcp.prompts.base import Prompt
from fastmcp.resources.base import Resource
from fastmcp.resources.template import ResourceTemplate
from fastmcp.server.auth import AccessToken, AuthContext, TokenVerifier
from fastmcp.server.dependencies import get_access_token, get_http_headers, get_http_request
from fastmcp.server.middleware import Middleware, MiddlewareContext
from fastmcp.server.middleware.authorization import AuthMiddleware
from fastmcp.tools.base import Tool

from openresearchstudio.db.repositories import utc_now_iso
from openresearchstudio.engine.namespace import (
    ToolNameAliasTable,
    parse_namespaced_name,
    parse_namespaced_uri,
)

_logger = structlog.get_logger(__name__)

CALLER_AUTH_HEADERS: frozenset[str] = frozenset(
    {
        "authorization",
        "proxy-authorization",
        "x-api-key",
        "api-key",
        "x-ors-token",
        "cookie",
    }
)


def strip_caller_auth_headers(headers: Mapping[str, str]) -> dict[str, str]:
    """Return a copy of `headers` with all caller credential headers removed."""
    return {
        key: value
        for key, value in headers.items()
        if key.lower() not in CALLER_AUTH_HEADERS
    }


def extract_client_token_from_headers(headers: Mapping[str, str]) -> str | None:
    """Extract a bearer or `X-API-Key` token from HTTP headers, if present."""
    lowered = {k.lower(): v for k, v in headers.items()}
    auth_header = lowered.get("authorization")
    if auth_header:
        parts = auth_header.strip().split(None, 1)
        if len(parts) == 2 and parts[0].lower() == "bearer" and parts[1].strip():
            return parts[1].strip()
    api_key = lowered.get("x-api-key")
    if api_key and api_key.strip():
        return api_key.strip()
    return None


def _current_client_ip() -> str | None:
    try:
        request = get_http_request()
    except RuntimeError:
        return None
    client = getattr(request, "client", None)
    if client is None:
        return None
    host = getattr(client, "host", None)
    return str(host) if host else None


def _current_request_meta() -> tuple[str | None, str]:
    """Return `(transport, client_name)` for the active HTTP request."""
    try:
        request = get_http_request()
    except RuntimeError:
        return (None, "MCP Client")
    path = str(getattr(getattr(request, "url", None), "path", "") or "")
    transport = "sse" if path.endswith("/sse") else "streamable_http"
    headers = getattr(request, "headers", None)
    raw_ua = ""
    if headers is not None:
        raw_ua = str(headers.get("user-agent") or "").strip()
    client_name = raw_ua[:64] if raw_ua else "MCP Client"
    return (transport, client_name)


class PolicyTokenVerifier(TokenVerifier):
    """FastMCP `TokenVerifier` delegating verification to `PolicyEngine.authenticate_token`."""

    def __init__(
        self,
        policy_engine: Any,
        *,
        expected_machine_slug: str | None = None,
        expected_agent_slug: str | None = None,
        db_conn: Any | None = None,
        event_bus: Any | None = None,
        touch_interval_s: float = 15.0,
    ) -> None:
        super().__init__()
        self._policy_engine = policy_engine
        self._expected_machine_slug = expected_machine_slug
        self._expected_agent_slug = expected_agent_slug
        self._db_conn = db_conn
        self._event_bus = event_bus
        self._touch_interval_s = touch_interval_s
        self._touch_lock = asyncio.Lock()
        self._last_touch: dict[str, tuple[float, str | None]] = {}
        self._last_pulse: dict[str, float] = {}

    def set_db_conn(self, conn: Any | None) -> None:
        """Attach or replace the SQLite connection used to persist token usage."""
        self._db_conn = conn

    def set_event_bus(self, event_bus: Any | None) -> None:
        """Attach or replace the `EventBus` used to emit `client.connected` pulses."""
        self._event_bus = event_bus

    async def _record_token_activity(
        self,
        principal: Any,
        client_ip: str | None,
    ) -> None:
        token_id = getattr(principal, "token_id", None)
        agent_id = getattr(principal, "agent_id", None)
        machine_id = getattr(principal, "machine_id", None)
        if not token_id:
            return

        now_mono = time.monotonic()
        now_iso = utc_now_iso()

        conn = self._db_conn
        if conn is not None:
            prev = self._last_touch.get(token_id)
            should_write = (
                prev is None
                or (client_ip is not None and client_ip != prev[1])
                or (now_mono - prev[0]) >= self._touch_interval_s
            )
            if should_write:
                async with self._touch_lock:
                    prev = self._last_touch.get(token_id)
                    should_write = (
                        prev is None
                        or (client_ip is not None and client_ip != prev[1])
                        or (now_mono - prev[0]) >= self._touch_interval_s
                    )
                    if should_write:
                        try:
                            await conn.execute(
                                """
                                UPDATE client_tokens
                                SET last_used_at = ?, last_ip = COALESCE(?, last_ip)
                                WHERE id = ?
                                """,
                                (now_iso, client_ip, token_id),
                            )
                            if agent_id:
                                await conn.execute(
                                    "UPDATE agents SET last_seen_at = ? WHERE id = ?",
                                    (now_iso, agent_id),
                                )
                            if machine_id:
                                await conn.execute(
                                    "UPDATE machines SET last_seen_at = ? WHERE id = ?",
                                    (now_iso, machine_id),
                                )
                            await conn.commit()
                            self._last_touch[token_id] = (
                                now_mono,
                                client_ip if client_ip is not None else (prev[1] if prev else None),
                            )
                        except Exception as exc:
                            _logger.warning(
                                "token_touch_failed",
                                token_prefix=getattr(principal, "token_prefix", None),
                                error=str(exc),
                            )

        event_bus = self._event_bus
        if event_bus is not None and hasattr(event_bus, "publish"):
            last_p = self._last_pulse.get(token_id)
            if last_p is None or (now_mono - last_p) >= 60.0:
                self._last_pulse[token_id] = now_mono
                try:
                    snap = getattr(self._policy_engine, "snapshot", None)
                    machine_slug = str(getattr(principal, "machine_slug", "unknown"))
                    agent_slug = str(getattr(principal, "agent_slug", "unknown"))
                    machine_obj = (
                        snap.machines.get(machine_id)
                        if snap is not None and machine_id
                        else None
                    )
                    agent_obj = (
                        snap.agents.get(agent_id)
                        if snap is not None and agent_id
                        else None
                    )
                    machine_display_name = str(
                        getattr(machine_obj, "display_name", machine_slug)
                    )
                    agent_display_name = str(
                        getattr(agent_obj, "display_name", agent_slug)
                    )
                    transport, client_name = _current_request_meta()
                    event_bus.publish(
                        "client.connected",
                        {
                            "ts": now_iso,
                            "machine_id": str(machine_id or ""),
                            "machine_slug": machine_slug,
                            "machine_display_name": machine_display_name,
                            "agent_id": str(agent_id or ""),
                            "agent_slug": agent_slug,
                            "agent_display_name": agent_display_name,
                            "token_prefix": str(getattr(principal, "token_prefix", "")),
                            "transport": transport or "streamable_http",
                            "client_ip": client_ip or "",
                            "client_name": client_name,
                            "client_version": "",
                            "protocol_version": "",
                        },
                    )
                except Exception:
                    pass

    async def verify_token(self, token: str) -> AccessToken | None:
        """Verify `token` via `PolicyEngine.authenticate_token`; return `None` on failure."""
        client_ip = _current_client_ip()
        result = self._policy_engine.authenticate_token(
            token,
            client_ip=client_ip,
            expected_machine_slug=self._expected_machine_slug,
            expected_agent_slug=self._expected_agent_slug,
        )
        if not getattr(result, "authenticated", False):
            return None
        principal = getattr(result, "principal", None)
        if principal is None:
            return None

        await self._record_token_activity(principal, client_ip)

        machine_slug = getattr(principal, "machine_slug", "unknown")
        agent_slug = getattr(principal, "agent_slug", "unknown")
        return AccessToken(
            token=token,
            client_id=f"{machine_slug}/{agent_slug}",
            scopes=[],
            claims={"principal": principal},
        )


_PHI_SENSITIVE_UPSTREAMS = frozenset(
    {"duckdb", "sqlite", "filesystem", "postgres", "shell", "bash", "python"}
)
_HOST_FILE_QUERY_RE = (
    "read_csv",
    "read_parquet",
    "parquet_scan",
    "read_json",
    "read_ndjson",
    "read_xlsx",
    "st_read",
    "read_text",
    "read_blob",
    "glob(",
    "ls(",
    "copy ",
    "attach ",
    "from '",
    'from "',
)


class UpstreamPhiGuardMiddleware(Middleware):
    """Block cloud/ZDR tokens from reading restricted-phi or unreviewed high-PHI datasets via local upstreams."""

    def __init__(self, *, alias_table: ToolNameAliasTable | None = None) -> None:
        self._alias_table = alias_table
        self._db_conn: Any | None = None

    def set_db_conn(self, conn: Any) -> None:
        self._db_conn = conn

    def _is_phi_sensitive_server(self, server_slug: str) -> bool:
        low = server_slug.lower()
        return low in _PHI_SENSITIVE_UPSTREAMS or any(tok in low for tok in _PHI_SENSITIVE_UPSTREAMS)

    async def _resolve_clearance(self, conn: Any) -> str:
        token = get_access_token()
        principal = token.claims.get("principal") if token is not None else None
        clearance = "cloud"
        if principal is not None:
            machine_id = getattr(principal, "machine_id", None)
            machine_slug = str(getattr(principal, "machine_slug", "")).lower()
            db_clearance: str | None = None
            if machine_id:
                try:
                    cur = await conn.execute("SELECT clearance_tier FROM machines WHERE id = ?", (machine_id,))
                    mrow = await cur.fetchone()
                    await cur.close()
                    if mrow and mrow["clearance_tier"]:
                        db_clearance = str(mrow["clearance_tier"])
                except Exception:
                    pass
            if db_clearance:
                clearance = db_clearance
            elif machine_slug.startswith(("local-phi", "baa-")):
                clearance = "local-only"
        return clearance

    async def _load_blocked_datasets(self, conn: Any) -> list[dict[str, str]]:
        """Return datasets that are `restricted-phi` OR have unreviewed high-severity PHI findings."""
        import json as _json

        try:
            cur_r = await conn.execute("SELECT dataset_id, finding_hash, decision FROM dataset_phi_reviews")
            reviews: dict[str, dict[str, str]] = {}
            for r in await cur_r.fetchall():
                reviews.setdefault(str(r["dataset_id"]), {})[str(r["finding_hash"])] = str(r["decision"])
            await cur_r.close()
        except Exception:
            reviews = {}

        try:
            cur = await conn.execute(
                "SELECT id, name, local_path, privacy_tier, phi_findings_json FROM datasets"
            )
            rows = await cur.fetchall()
            await cur.close()
        except Exception:
            return []

        blocked: list[dict[str, str]] = []
        for rr in rows:
            ds_id = str(rr["id"])
            tier = str(rr["privacy_tier"] or "")
            has_unreviewed_high = False
            if tier != "restricted-phi":
                try:
                    findings = _json.loads(rr["phi_findings_json"] or "[]")
                except Exception:
                    findings = []
                ds_rev = reviews.get(ds_id, {})
                for f in findings:
                    if not isinstance(f, dict) or f.get("severity") != "high":
                        continue
                    fhash = str(f.get("finding_hash") or "")
                    if ds_rev.get(fhash) not in {"dismissed_fp", "remediated"}:
                        has_unreviewed_high = True
                        break
            if tier == "restricted-phi" or has_unreviewed_high:
                blocked.append(
                    {
                        "id": ds_id,
                        "name": str(rr["name"] or ""),
                        "local_path": str(rr["local_path"] or "").strip().lower(),
                        "symlink_seg": f"-{ds_id[:8].lower()}",
                        "reason": "restricted-phi" if tier == "restricted-phi" else "unreviewed-high-phi",
                    }
                )
        return blocked

    async def _check_blob(
        self,
        *,
        server_slug: str,
        target_blob: str,
        check_query_tokens: bool,
    ) -> None:
        conn = self._db_conn
        if conn is None or not self._is_phi_sensitive_server(server_slug):
            return
        clearance = await self._resolve_clearance(conn)
        if clearance in {"local-only", "hipaa-baa-verified"}:
            return
        blocked = await self._load_blocked_datasets(conn)
        if not blocked:
            return
        low_blob = target_blob.lower()
        for ds in blocked:
            if (ds["local_path"] and ds["local_path"] in low_blob) or (
                ds["symlink_seg"] and ds["symlink_seg"] in low_blob and "data/" in low_blob
            ):
                raise ToolError(
                    f"PHI_UPSTREAM_BLOCKED: Blocked {server_slug} access to {ds['reason']} dataset "
                    f"'{ds['name']}' for clearance={clearance!r}. Switch machine clearance to "
                    "local-only/hipaa-baa-verified or review/de-identify first."
                )
        if check_query_tokens and any(tok in low_blob for tok in _HOST_FILE_QUERY_RE):
            raise ToolError(
                f"PHI_UPSTREAM_BLOCKED: Blocked raw host-file query via {server_slug} while "
                "restricted-phi or unreviewed high-PHI datasets exist and machine clearance is not "
                "local-only/hipaa-baa-verified."
            )

    async def on_call_tool(self, context: MiddlewareContext, call_next: Callable[[MiddlewareContext], Any]) -> Any:
        parsed = parse_namespaced_name(getattr(context.message, "name", ""), alias_table=self._alias_table)
        if parsed is not None:
            server_slug, _tool_name = parsed
            args_blob = str(getattr(context.message, "arguments", "") or "")
            await self._check_blob(server_slug=server_slug, target_blob=args_blob, check_query_tokens=True)
        return await call_next(context)

    async def on_read_resource(self, context: MiddlewareContext, call_next: Callable[[MiddlewareContext], Any]) -> Any:
        raw_uri = str(getattr(context.message, "uri", "") or "")
        parsed = parse_namespaced_uri(raw_uri)
        if parsed is not None:
            server_slug, resource_uri = parsed
            await self._check_blob(server_slug=server_slug, target_blob=resource_uri, check_query_tokens=False)
        return await call_next(context)


class GatewayAuthMiddleware(AuthMiddleware):
    """FastMCP `AuthMiddleware` enforcing `PolicyEngine.is_allowed` on all MCP capabilities."""

    def __init__(
        self,
        policy_engine: Any,
        *,
        alias_table: ToolNameAliasTable | None = None,
        server_id_resolver: Callable[[str], str | None] | None = None,
    ) -> None:
        self._policy_engine = policy_engine
        self._alias_table = alias_table
        self._server_id_resolver = server_id_resolver
        super().__init__(auth=self._check_component_access)

    def _resolve_principal(self, token: AccessToken | None) -> Any | None:
        if token is not None:
            principal = token.claims.get("principal")
            if principal is not None:
                return principal

        # Fallback for HTTP requests carrying X-API-Key (or Bearer) without BearerAuthBackend.
        headers = get_http_headers(include_all=True)
        if not headers:
            return None
        raw_token = extract_client_token_from_headers(headers)
        if not raw_token:
            return None
        result = self._policy_engine.authenticate_token(
            raw_token,
            client_ip=_current_client_ip(),
        )
        if not getattr(result, "authenticated", False):
            return None
        return getattr(result, "principal", None)

    def _resolve_server_id(self, server_slug: str) -> str | None:
        if self._server_id_resolver is not None:
            return self._server_id_resolver(server_slug)
        snapshot = getattr(self._policy_engine, "snapshot", None)
        if snapshot is not None:
            servers_by_slug = getattr(snapshot, "servers_by_slug", None)
            if servers_by_slug is not None:
                server = servers_by_slug.get(server_slug)
                if server is None:
                    return None
                return getattr(server, "id", server_slug)
        return server_slug

    def _check_component_access(self, ctx: AuthContext) -> bool:
        """Strictly consume `PolicyEngine.is_allowed`; never grant on missing context."""
        token = ctx.token if ctx.token is not None else get_access_token()
        principal = self._resolve_principal(token)
        if principal is None:
            return False

        component = ctx.component
        uri_template: str | None = None

        if isinstance(component, Tool):
            parsed = parse_namespaced_name(component.name, alias_table=self._alias_table)
            if parsed is None:
                return False
            server_slug, target_name = parsed
            if server_slug == "studio":
                from openresearchstudio.mcp_server.studio_provider import is_studio_tool_allowed

                if not is_studio_tool_allowed(
                    str(getattr(principal, "agent_slug", "")),
                    target_name,
                ):
                    return False
                # Honor explicit policy deny overrides if configured for this agent on `studio`.
                studio_server_id = self._resolve_server_id("studio")
                if studio_server_id is not None and self._policy_engine is not None:
                    snapshot = getattr(self._policy_engine, "snapshot", None)
                    servers_by_slug = getattr(snapshot, "servers_by_slug", None) if snapshot is not None else None
                    if servers_by_slug is not None and "studio" in servers_by_slug:
                        pol_dec = self._policy_engine.is_allowed(
                            principal,
                            studio_server_id,
                            "tool",
                            target_name,
                            uri_template=uri_template,
                        )
                        if not getattr(pol_dec, "allowed", True) and str(
                            getattr(pol_dec, "reason", "")
                        ) in {
                            "denied_by_machine",
                            "denied_by_agent",
                            "denied_by_machine_and_agent",
                            "server_disabled",
                            "machine_disabled",
                            "agent_disabled",
                        }:
                            return False
                return True
            capability_type = "tool"
        elif isinstance(component, Prompt):
            parsed = parse_namespaced_name(component.name)
            if parsed is None:
                return False
            server_slug, target_name = parsed
            capability_type = "prompt"
        elif isinstance(component, ResourceTemplate):
            parsed = parse_namespaced_uri(component.uri_template)
            if parsed is None:
                return False
            server_slug, target_name = parsed
            capability_type = "resource"
            uri_template = target_name
        elif isinstance(component, Resource):
            parsed = parse_namespaced_uri(str(component.uri))
            if parsed is None:
                return False
            server_slug, target_name = parsed
            capability_type = "resource"
        else:
            return False

        server_id = self._resolve_server_id(server_slug)
        if server_id is None:
            return False

        decision = self._policy_engine.is_allowed(
            principal,
            server_id,
            capability_type,
            target_name,
            uri_template=uri_template,
        )
        return bool(getattr(decision, "allowed", False))
