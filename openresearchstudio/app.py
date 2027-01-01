"""Unified FastAPI + FastMCP ASGI gateway application (`docs/SCHEMA.md` §7.3, ADR-002)."""

from __future__ import annotations

import ipaddress
import json
import socket
from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextlib import AsyncExitStack, asynccontextmanager, suppress
from pathlib import Path
from typing import Any, Literal

import aiosqlite
import structlog
from fastapi import FastAPI
from fastmcp import FastMCP
from starlette.routing import Route

from openresearchstudio import __version__
from openresearchstudio.api import create_api_v1_router
from openresearchstudio.api.deps import SecurityPolicyRef
from openresearchstudio.api.errors import ApiError, register_api_exception_handlers
from openresearchstudio.auth.admin import AdminAuthService
from openresearchstudio.auth.policy import PolicyEngine
from openresearchstudio.config import EnvConfig, ensure_data_dir
from openresearchstudio.db.connection import check_db_health, open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.db.repositories import (
    AccessRuleRepository,
    AdminAuthRepository,
    AdminSessionRepository,
    AgentRepository,
    AppSettingsRepository,
    AuditLogRepository,
    CatalogRepository,
    ClientTokenRepository,
    MachineRepository,
    ToolNameAliasRepository,
    UpstreamServerRepository,
    backfill_last_seen_from_audit_logs,
)
from openresearchstudio.engine.activity_tracker import AgentActivityTracker
from openresearchstudio.engine.audit_middleware import AuditMiddleware
from openresearchstudio.engine.auth_middleware import (
    GatewayAuthMiddleware,
    PolicyTokenVerifier,
    UpstreamPhiGuardMiddleware,
    extract_client_token_from_headers,
)
from openresearchstudio.engine.discovery import DiscoveryMiddleware
from openresearchstudio.engine.error_guidance import ErrorGuidanceMiddleware
from openresearchstudio.engine.event_bus import EventBus
from openresearchstudio.engine.registry import UpstreamRegistry
from openresearchstudio.http.health import (
    GatewayHealthState,
    ReadyzResponse,
    create_health_router,
)
from openresearchstudio.http.security import (
    DEFAULT_ALLOWED_HOSTS,
    AuthRateLimiter,
    DnsRebindingGuard,
    DnsRebindingMiddleware,
    SecurityPolicy,
    build_allowed_hosts,
    is_loopback_host,
    rate_limited_error_payload,
    validate_bind_config,
)
from openresearchstudio.http.spa import create_spa_app
from openresearchstudio.mcp_server.studio_provider import (
    STUDIO_INSTRUCTIONS,
    StudioContext,
    build_studio_mcp_server,
)
from openresearchstudio.paths import resolve_domain_packs_dir, resolve_skill_catalog_path
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.collision_guard import CollisionGuard
from openresearchstudio.studio.diagnostics import DiagnosticsLogger
from openresearchstudio.studio.mcp_presets import (
    DEFAULT_STUDIO_ROLES,
    seed_default_research_mcps_if_needed,
)
from openresearchstudio.studio.projects import ensure_data_root_structure
from openresearchstudio.studio.skill_librarian import sync_skill_catalog
from openresearchstudio.supervisor.health import PoolHealthAdapter
from openresearchstudio.supervisor.pool import StdioProcessPool
from openresearchstudio.supervisor.reconnector import UpstreamSupervisor
from openresearchstudio.telemetry import TelemetryService
from openresearchstudio.vault.redactor import SecretRedactor, global_redactor
from openresearchstudio.vault.resolver import VaultResolver, create_vault

_logger = structlog.get_logger(__name__)

DEFAULT_BIND_HOST = "127.0.0.1"
DEFAULT_BIND_PORT = 8790

_FORBIDDEN_AUTH_REASONS = frozenset(
    {"machine_disabled", "agent_disabled", "cidr_not_allowed"}
)


async def _send_json_error(
    send: Callable[[Mapping[str, Any]], Awaitable[None]],
    *,
    status_code: int,
    code: str,
    message: str,
    extra_headers: Sequence[tuple[bytes, bytes]] = (),
    body_override: dict[str, Any] | None = None,
) -> None:
    payload_dict = body_override or {
        "error": {
            "code": code,
            "message": message,
            "details": {},
        }
    }
    body = json.dumps(payload_dict).encode("utf-8")
    headers: list[tuple[bytes, bytes]] = [
        (b"content-type", b"application/json"),
        (b"content-length", str(len(body)).encode("ascii")),
        *extra_headers,
    ]
    await send(
        {
            "type": "http.response.start",
            "status": status_code,
            "headers": headers,
        }
    )
    await send({"type": "http.response.body", "body": body})


class PrincipalMcpEndpoint:
    """ASGI endpoint for `/p/{machine_slug}/{agent_slug}/mcp` validating principal slugs."""

    def __init__(
        self,
        *,
        policy_engine: PolicyEngine,
        mcp_http_app: Any,
        rate_limiter: AuthRateLimiter | None = None,
    ) -> None:
        self._policy_engine = policy_engine
        self._mcp_http_app = mcp_http_app
        self._rate_limiter = rate_limiter

    async def __call__(
        self,
        scope: Mapping[str, Any],
        receive: Callable[[], Awaitable[Mapping[str, Any]]],
        send: Callable[[Mapping[str, Any]], Awaitable[None]],
    ) -> None:
        path_params = scope.get("path_params", {})
        machine_slug = str(path_params.get("machine_slug", ""))
        agent_slug = str(path_params.get("agent_slug", ""))

        client = scope.get("client")
        client_ip = str(client[0]) if client and len(client) >= 1 and client[0] else None

        if self._rate_limiter is not None and client_ip is not None:
            rl = self._rate_limiter.check(client_ip)
            if not rl.allowed:
                await _send_json_error(
                    send,
                    status_code=429,
                    code="RATE_LIMITED",
                    message="Too many authentication failures",
                    extra_headers=[
                        (b"retry-after", str(rl.retry_after_s).encode("ascii"))
                    ],
                    body_override=rate_limited_error_payload(rl.retry_after_s),
                )
                return

        headers_dict: dict[str, str] = {}
        for raw_key, raw_val in scope.get("headers", ()):
            headers_dict[raw_key.decode("latin-1")] = raw_val.decode("latin-1")

        raw_token = extract_client_token_from_headers(headers_dict)
        if not raw_token:
            if self._rate_limiter is not None and client_ip is not None:
                self._rate_limiter.record_failure(client_ip)
            await _send_json_error(
                send,
                status_code=401,
                code="UNAUTHENTICATED",
                message="Missing bearer token",
                extra_headers=[(b"www-authenticate", b"Bearer")],
            )
            return

        auth_result = self._policy_engine.authenticate_token(
            raw_token, client_ip=client_ip
        )
        principal = getattr(auth_result, "principal", None)
        if not getattr(auth_result, "authenticated", False) or principal is None:
            reason = str(getattr(auth_result, "reason", "invalid_token"))
            if reason in _FORBIDDEN_AUTH_REASONS:
                await _send_json_error(
                    send,
                    status_code=403,
                    code="FORBIDDEN",
                    message=f"Access forbidden ({reason})",
                )
                return
            if self._rate_limiter is not None and client_ip is not None:
                self._rate_limiter.record_failure(client_ip)
            await _send_json_error(
                send,
                status_code=401,
                code="UNAUTHENTICATED",
                message="Invalid or expired bearer token",
                extra_headers=[(b"www-authenticate", b"Bearer")],
            )
            return

        if (
            getattr(principal, "machine_slug", None) != machine_slug
            or getattr(principal, "agent_slug", None) != agent_slug
        ):
            await _send_json_error(
                send,
                status_code=403,
                code="FORBIDDEN",
                message="Token principal does not match route slugs",
            )
            return

        if self._rate_limiter is not None and client_ip is not None:
            self._rate_limiter.record_success(client_ip)

        forwarded_scope = dict(scope)
        forwarded_scope["path"] = "/mcp"
        forwarded_scope["raw_path"] = b"/mcp"
        await self._mcp_http_app(forwarded_scope, receive, send)


_TAILSCALE_IPV4_NET = ipaddress.ip_network("100.64.0.0/10")


def _display_base_url(bind_host: str, bind_port: int, scheme: str = "http") -> str:
    """Return a clickable display URL; never emit wildcard bind hosts like `0.0.0.0`."""
    host = bind_host.strip()
    if host in {"0.0.0.0", "::", "*", ""}:
        resolved_host = "127.0.0.1"
        with suppress(Exception):
            import psutil

            for addrs in psutil.net_if_addrs().values():
                for snic in addrs:
                    if snic.family == socket.AF_INET:
                        ip_str = snic.address.split("%", 1)[0].strip()
                        if ipaddress.ip_address(ip_str) in _TAILSCALE_IPV4_NET:
                            resolved_host = ip_str
                            break
                if resolved_host != "127.0.0.1":
                    break
        host = resolved_host
    host_fmt = f"[{host}]" if ":" in host and not host.startswith("[") else host
    return f"{scheme}://{host_fmt}:{bind_port}"


def _snapshot_provider_from_supervisor(
    supervisor: UpstreamSupervisor | None,
) -> Callable[[], list[Any]]:
    def _collect() -> list[Any]:
        if supervisor is None:
            return []
        entries = getattr(supervisor, "_upstreams", None) or getattr(supervisor, "_entries", None)
        if not isinstance(entries, Mapping):
            return []
        snapshots: list[Any] = []
        for entry in entries.values():
            tracker = getattr(entry, "tracker", None)
            if tracker is None:
                continue
            snapshots.append(
                {
                    "enabled": tracker.enabled,
                    "startup_mode": tracker.startup_mode,
                    "state": tracker.state,
                }
            )
        return snapshots

    return _collect


def create_gateway_app(
    *,
    config: EnvConfig | None = None,
    registry: UpstreamRegistry | None = None,
    policy_engine: PolicyEngine | None = None,
    db_conn: aiosqlite.Connection | None = None,
    audit_repo: AuditLogRepository | None = None,
    supervisor: UpstreamSupervisor | None = None,
    pool: StdioProcessPool | None = None,
    pool_health_adapter: PoolHealthAdapter | None = None,
    vault_resolver: VaultResolver | None = None,
    redactor: SecretRedactor | None = None,
    security_policy: SecurityPolicy | None = None,
    rate_limiter: AuthRateLimiter | None = None,
    health_state: GatewayHealthState | None = None,
    readiness_provider: (
        Callable[[], ReadyzResponse | Awaitable[ReadyzResponse]] | None
    ) = None,
    admin_password_set: bool | None = None,
    reload_policy_on_boot: bool = True,
    on_startup: Callable[[FastAPI], Awaitable[None]] | None = None,
    on_shutdown: Callable[[FastAPI], Awaitable[None]] | None = None,
    ui_dist_dir: Path | None = None,
    bind_host_source: str = "default",
    bind_port_source: str = "default",
    effective_scheme: Literal["http", "https"] = "http",
    effective_tls_cert_path: str | None = None,
    effective_tls_key_path: str | None = None,
) -> FastAPI:
    """Create the unified FastAPI + FastMCP ASGI gateway application.

    Middleware execution order (outermost -> innermost):
    1. ``DnsRebindingMiddleware`` (ASGI layer, exempts ``/healthz`` and ``/readyz``)
    2. ``AuditMiddleware`` (FastMCP outermost — captures both allowed calls and
       ``AuthorizationError`` denials raised by ``GatewayAuthMiddleware``)
    3. ``ErrorGuidanceMiddleware`` (enriches errors with RBAC- and PHI-safe ``Next step:`` hints)
    4. ``DiscoveryMiddleware`` (must precede ``GatewayAuthMiddleware`` per T-M2-04 so
       ``BM25SearchTransform`` only indexes policy-filtered tools)
    5. ``GatewayAuthMiddleware`` (enforces ``PolicyEngine.is_allowed``)
    6. ``RegistryLifecycleMiddleware`` (FastMCP innermost — tracks active sessions
       and in-flight drain only for authorized calls)
    """
    resolved_config = config or EnvConfig.from_env()
    bind_host = resolved_config.host or DEFAULT_BIND_HOST
    bind_port = resolved_config.port or DEFAULT_BIND_PORT

    if admin_password_set is not None and not resolved_config.no_auth:
        validate_bind_config(
            bind_host=bind_host,
            lan_mode_enabled=not is_loopback_host(bind_host),
            admin_password_set=admin_password_set,
        )

    active_redactor = redactor or global_redactor
    active_policy = policy_engine or PolicyEngine()
    active_rate_limiter = rate_limiter or AuthRateLimiter()
    active_vault = vault_resolver or create_vault(resolved_config, redactor=active_redactor)

    owns_registry = registry is None
    if registry is not None:
        active_registry = registry
        adapter_from_reg = getattr(registry, "_pool_health_adapter", None)
        pool_from_reg = getattr(registry, "_process_pool", None)
        active_pool_adapter: PoolHealthAdapter | None = (
            pool_health_adapter
            if pool_health_adapter is not None
            else (adapter_from_reg if isinstance(adapter_from_reg, PoolHealthAdapter) else None)
        )
        active_pool: StdioProcessPool | None = (
            pool
            if pool is not None
            else (
                active_pool_adapter.pool
                if active_pool_adapter is not None
                else (pool_from_reg if isinstance(pool_from_reg, StdioProcessPool) else None)
            )
        )
    else:
        active_pool = pool or StdioProcessPool()
        active_pool_adapter = pool_health_adapter or PoolHealthAdapter(active_pool)
        active_registry = UpstreamRegistry(pool_health_adapter=active_pool_adapter)

    active_supervisor = supervisor or UpstreamSupervisor()
    active_audit_repo = audit_repo or (
        AuditLogRepository(db_conn) if db_conn is not None else None
    )

    active_event_bus = EventBus(redactor=active_redactor)
    activity_tracker = AgentActivityTracker()
    diagnostics_logger = DiagnosticsLogger(
        data_dir=resolved_config.data_dir,
        redactor=active_redactor,
    )
    audit_mw = AuditMiddleware(
        active_audit_repo,
        policy_engine=active_policy,
        alias_table=active_registry.alias_table,
        redactor=active_redactor,
        event_bus=active_event_bus,
        activity_tracker=activity_tracker,
        diagnostics_logger=diagnostics_logger,
    )
    discovery_mw = DiscoveryMiddleware(active_policy)
    auth_mw = GatewayAuthMiddleware(
        active_policy, alias_table=active_registry.alias_table
    )
    phi_guard_mw = UpstreamPhiGuardMiddleware(alias_table=active_registry.alias_table)
    lifecycle_mw = active_registry.build_middleware()

    telemetry_service = TelemetryService(
        conn=db_conn,
        config=resolved_config,
        app_version=__version__,
        bind_scope="loopback" if is_loopback_host(bind_host) else "lan_tailnet",
    )
    studio_ctx = StudioContext(
        data_dir=resolved_config.data_dir,
        domain_packs_dir=resolve_domain_packs_dir(),
        collision_guard=CollisionGuard(),
        attestation=AttestationService.from_data_dir(resolved_config.data_dir),
        base_url=_display_base_url(bind_host, bind_port, effective_scheme),
        policy_engine=active_policy,
        registry=active_registry,
        vault_resolver=active_vault,
        pool_health_adapter=active_pool_adapter,
        supervisor=active_supervisor,
        redactor=active_redactor,
        diagnostics_logger=diagnostics_logger,
        activity_tracker=activity_tracker,
        event_bus=active_event_bus,
        telemetry=telemetry_service,
    )
    studio_mcp = build_studio_mcp_server(studio_ctx)
    active_registry.aggregate.add_provider(studio_mcp)

    token_verifier = PolicyTokenVerifier(active_policy)
    error_guidance_mw = ErrorGuidanceMiddleware(
        policy_engine=active_policy,
        alias_table=active_registry.alias_table,
        redactor=active_redactor,
        studio_ctx=studio_ctx,
    )
    mcp = FastMCP(
        name="openresearchstudio",
        instructions=STUDIO_INSTRUCTIONS,
        providers=[active_registry.aggregate],
        auth=token_verifier,
        middleware=[
            audit_mw,
            error_guidance_mw,
            discovery_mw,
            auth_mw,
            phi_guard_mw,
            lifecycle_mw,
        ],
    )
    active_registry.attach_mcp_server(mcp)

    mcp_http_app = mcp.http_app(transport="streamable-http", path="/mcp")
    mcp_sse_app = mcp.http_app(transport="sse", path="/sse")

    gw_health = health_state or GatewayHealthState(initializing=True)
    if gw_health.snapshots_provider is None:
        gw_health.snapshots_provider = _snapshot_provider_from_supervisor(active_supervisor)

    initial_sec_policy = security_policy or (
        SecurityPolicy(
            allowed_hosts=frozenset({"*"}),
            allowed_origins=(),
        )
        if resolved_config.no_auth
        else SecurityPolicy(
            allowed_hosts=build_allowed_hosts(
                DEFAULT_ALLOWED_HOSTS,
                lan_mode_enabled=not is_loopback_host(bind_host),
            ),
            allowed_origins=(),
        )
    )
    active_sec_policy_ref = SecurityPolicyRef(initial_sec_policy)

    @asynccontextmanager
    async def lifespan(fastapi_app: FastAPI):
        owns_db = False
        active_conn = db_conn
        gw_health.initializing = True
        gw_health.shutting_down = False

        async with AsyncExitStack() as stack:
            await stack.enter_async_context(mcp_http_app.lifespan(mcp_http_app))
            await stack.enter_async_context(mcp_sse_app.lifespan(mcp_sse_app))

            if active_conn is None:
                ensure_data_dir(resolved_config.data_dir)
                await run_migrations(resolved_config.db_path)
                active_conn = await open_connection(resolved_config.db_path)
                owns_db = True

            fastapi_app.state.db_conn = active_conn
            studio_ctx.db_conn = active_conn
            if owns_db:
                await telemetry_service.open_dedicated_connection(resolved_config.db_path)
            else:
                telemetry_service.set_connection(active_conn)
            phi_guard_mw.set_db_conn(active_conn)
            error_guidance_mw.set_db_conn(active_conn)
            token_verifier.set_db_conn(active_conn)
            token_verifier.set_event_bus(active_event_bus)
            ensure_data_root_structure(resolved_config.data_dir)
            diagnostics_logger.ensure_dirs()
            with suppress(Exception):
                cur_p = await active_conn.execute("SELECT id, slug, root_path FROM projects")
                for pr in await cur_p.fetchall():
                    diagnostics_logger.register_project(str(pr["id"]), str(pr["slug"]), str(pr["root_path"]))
                await cur_p.close()
            try:
                from openresearchstudio.studio.memory import migrate_memory_storage

                mem_mig = await migrate_memory_storage(active_conn, data_dir=resolved_config.data_dir)
                if mem_mig.get("migrated_count") or mem_mig.get("errors"):
                    _logger.info(
                        "memory_storage_migrated",
                        migrated=mem_mig["migrated_count"],
                        normalized_lab=mem_mig["normalized_lab_count"],
                        inferred_project=mem_mig["inferred_project_count"],
                        unassigned=mem_mig.get("unassigned_count", 0),
                        phi_flagged=mem_mig.get("phi_flagged_count", 0),
                        errors=len(mem_mig.get("errors") or []),
                    )
            except Exception as exc:
                _logger.warning("memory_storage_migration_failed", error=str(exc))
            with suppress(Exception):
                catalog_path = resolve_skill_catalog_path()
                await sync_skill_catalog(
                    active_conn,
                    catalog_path=catalog_path if catalog_path.exists() else None,
                    custom_skills_dir=resolved_config.data_dir / "custom_skills",
                )
            m_repo = MachineRepository(active_conn)
            a_repo = AgentRepository(active_conn)
            local_machine = await m_repo.get_by_slug("local")
            if local_machine is None:
                local_machine = await m_repo.create(
                    slug="local",
                    display_name="Local Workstation",
                )
            existing_agents = {a.slug for a in await a_repo.list_by_machine(local_machine.id)}
            for role_slug, role_name in DEFAULT_STUDIO_ROLES:
                if role_slug not in existing_agents:
                    await a_repo.create(
                        machine_id=local_machine.id,
                        slug=role_slug,
                        display_name=role_name,
                    )
            with suppress(Exception):
                await seed_default_research_mcps_if_needed(active_conn)
            fastapi_app.state.admin_auth_service = AdminAuthService(
                AdminAuthRepository(active_conn),
                AdminSessionRepository(active_conn),
            )
            if owns_registry:
                if active_registry._catalog_repo is None:
                    active_registry._catalog_repo = CatalogRepository(active_conn)
                if active_registry._alias_repo is None:
                    active_registry._alias_repo = ToolNameAliasRepository(active_conn)

            if audit_repo is None:
                resolved_audit_repo = AuditLogRepository(active_conn)
                audit_mw.set_audit_repo(resolved_audit_repo)
                fastapi_app.state.audit_repo = resolved_audit_repo

            with suppress(Exception):
                for secret_name in active_vault.store.list_names():
                    with suppress(Exception):
                        active_vault.resolve_secret(secret_name)

            if gw_health.db_check is None:
                conn_for_health = active_conn

                async def _check_db() -> bool:
                    return await check_db_health(conn_for_health)

                gw_health.db_check = _check_db

            settings = await AppSettingsRepository(active_conn).get()
            effective_lan = not is_loopback_host(bind_host)
            if security_policy is None:
                active_sec_policy_ref.policy = (
                    SecurityPolicy(
                        allowed_hosts=frozenset({"*"}),
                        allowed_origins=(),
                    )
                    if resolved_config.no_auth
                    else SecurityPolicy.from_settings(
                        settings, lan_mode_override=effective_lan
                    )
                )

            if admin_password_set is None and not resolved_config.no_auth:
                admin_auth = await AdminAuthRepository(active_conn).get()
                validate_bind_config(
                    bind_host=bind_host,
                    lan_mode_enabled=effective_lan,
                    admin_password_set=admin_auth.password_hash is not None,
                )

            with suppress(Exception):
                await backfill_last_seen_from_audit_logs(active_conn)

            if reload_policy_on_boot:
                await active_policy.reload(
                    server_repo=UpstreamServerRepository(active_conn),
                    machine_repo=MachineRepository(active_conn),
                    agent_repo=AgentRepository(active_conn),
                    token_repo=ClientTokenRepository(active_conn),
                    rule_repo=AccessRuleRepository(active_conn),
                )

            if on_startup is not None:
                await on_startup(fastapi_app)

            telemetry_service.start()
            with suppress(Exception):
                await telemetry_service.record_app_start()

            gw_health.initializing = False
            try:
                yield
            finally:
                gw_health.shutting_down = True
                error_guidance_mw.set_db_conn(None)
                if owns_db:
                    studio_ctx.db_conn = None
                active_event_bus.close()
                if on_shutdown is not None:
                    await on_shutdown(fastapi_app)
                await telemetry_service.close()
                await active_registry.close()
                if active_pool_adapter is not None:
                    with suppress(Exception):
                        await active_pool_adapter.close_all()
                close_fn = getattr(active_supervisor, "close", None) or getattr(
                    active_supervisor, "shutdown", None
                )
                if callable(close_fn):
                    res = close_fn()
                    if isinstance(res, Awaitable):
                        await res
                if owns_db and active_conn is not None:
                    await active_conn.close()

    app = FastAPI(
        title="OpenResearchStudio",
        version=__version__,
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    register_api_exception_handlers(app)

    app.add_middleware(
        DnsRebindingMiddleware,
        guard=DnsRebindingGuard(active_sec_policy_ref),
        exempt_paths=("/healthz", "/readyz"),
    )

    app.include_router(
        create_health_router(gw_health, readiness_provider=readiness_provider)
    )
    app.include_router(create_api_v1_router(), prefix="/api/v1")

    @app.api_route(
        "/api/v1/{rest:path}",
        methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
        include_in_schema=False,
        response_model=None,
    )
    async def _api_v1_not_found(rest: str) -> None:
        raise ApiError(404, "NOT_FOUND", f"Unknown API endpoint: /api/v1/{rest}")

    principal_endpoint = PrincipalMcpEndpoint(
        policy_engine=active_policy,
        mcp_http_app=mcp_http_app,
        rate_limiter=active_rate_limiter,
    )
    app.router.routes.append(
        Route(
            "/p/{machine_slug}/{agent_slug}/mcp",
            endpoint=principal_endpoint,
            methods=["GET", "POST", "DELETE"],
        )
    )
    app.router.routes.append(
        Route("/sse", endpoint=mcp_sse_app, methods=["GET", "HEAD"])
    )
    app.router.routes.append(
        Route("/messages", endpoint=mcp_sse_app, methods=["POST"])
    )
    app.router.routes.append(
        Route("/messages/{rest:path}", endpoint=mcp_sse_app, methods=["POST"])
    )
    app.router.routes.append(
        Route(
            "/mcp",
            endpoint=mcp_http_app,
            methods=["GET", "POST", "DELETE", "OPTIONS", "HEAD"],
        )
    )
    app.mount("/", create_spa_app(dist_dir=ui_dist_dir))

    app.state.config = resolved_config
    app.state.bind_host = bind_host
    app.state.bind_port = bind_port
    app.state.bind_host_source = bind_host_source
    app.state.bind_port_source = bind_port_source
    app.state.effective_scheme = effective_scheme
    app.state.effective_tls_cert_path = effective_tls_cert_path
    app.state.effective_tls_key_path = effective_tls_key_path
    app.state.registry = active_registry
    app.state.policy_engine = active_policy
    app.state.mcp = mcp
    app.state.studio_mcp = studio_mcp
    app.state.mcp_http_app = mcp_http_app
    app.state.mcp_sse_app = mcp_sse_app
    app.state.audit_middleware = audit_mw
    app.state.audit_repo = active_audit_repo
    app.state.discovery_middleware = discovery_mw
    app.state.health_state = gw_health
    app.state.supervisor = active_supervisor
    app.state.event_bus = active_event_bus
    app.state.activity_tracker = activity_tracker
    app.state.diagnostics_logger = diagnostics_logger
    app.state.pool = active_pool
    app.state.pool_health_adapter = active_pool_adapter
    app.state.vault_resolver = active_vault
    app.state.security_policy_ref = active_sec_policy_ref
    app.state.rate_limiter = active_rate_limiter
    app.state.admin_auth_service = (
        AdminAuthService(AdminAuthRepository(db_conn), AdminSessionRepository(db_conn))
        if db_conn is not None
        else None
    )
    app.state.db_conn = db_conn
    app.state.redactor = active_redactor
    app.state.studio_ctx = studio_ctx
    app.state.telemetry = telemetry_service

    return app


__all__ = [
    "DEFAULT_BIND_HOST",
    "DEFAULT_BIND_PORT",
    "PrincipalMcpEndpoint",
    "_display_base_url",
    "create_gateway_app",
]
