"""Primary CLI entrypoint for `openresearchstudio` and `ors` (`docs/SCHEMA.md` §5.3, ADR-014)."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sys
import threading
import time
import urllib.request
import webbrowser
from collections.abc import Sequence
from contextlib import suppress
from pathlib import Path
from typing import Any

import structlog
import uvicorn

from openresearchstudio import __version__
from openresearchstudio.app import DEFAULT_BIND_HOST, DEFAULT_BIND_PORT, create_gateway_app
from openresearchstudio.auth.policy import PolicyEngine
from openresearchstudio.cli.config_io import run_export, run_import
from openresearchstudio.cli.connect import (
    DEFAULT_CONNECT_TIMEOUT_S,
    DEFAULT_GATEWAY_URL,
    EXIT_CONFIG_ERROR,
    EXIT_ERROR,
    EXIT_OK,
    resolve_token,
    run_connect,
)
from openresearchstudio.cli.doctor import _default_port_probe, run_doctor
from openresearchstudio.cli.password import run_set_password
from openresearchstudio.cli.service import is_ors_running, run_service
from openresearchstudio.cli.setup_agent import (
    DEFAULT_MACHINE,
    DEFAULT_ROLE,
    DEFAULT_SERVER_NAME,
    ROLE_CHOICES,
    SUPPORTED_CLIENTS,
    run_setup_agent,
)
from openresearchstudio.cli.update_check import check_for_update
from openresearchstudio.cli.upgrade import run_rollback, run_upgrade
from openresearchstudio.config import EnvConfig, enforce_private_file_mode, ensure_data_dir
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.db.repositories import (
    AdminAuthRepository,
    AppSettingsRepository,
    CatalogRepository,
    StartupMode,
    ToolNameAliasRepository,
    UpstreamServerRepository,
)
from openresearchstudio.engine.registry import UpstreamRegistry
from openresearchstudio.engine.transports import UpstreamSpec
from openresearchstudio.http.security import is_loopback_host
from openresearchstudio.supervisor.health import PoolHealthAdapter
from openresearchstudio.supervisor.pool import StdioProcessPool
from openresearchstudio.supervisor.reconnector import UpstreamSupervisor

_MAX_LOG_BYTES = 10 * 1024 * 1024

_LOG_LEVEL_MAP: dict[str, int] = {
    "DEBUG": logging.DEBUG,
    "INFO": logging.INFO,
    "WARNING": logging.WARNING,
    "ERROR": logging.ERROR,
}


def _configure_logging(log_level: str) -> structlog.stdlib.BoundLogger:
    level = _LOG_LEVEL_MAP.get(log_level.upper(), logging.INFO)
    logging.basicConfig(
        format="%(message)s",
        stream=sys.stderr,
        level=level,
        force=True,
    )
    structlog.configure(
        processors=[
            structlog.processors.TimeStamper(fmt="iso", utc=True),
            structlog.processors.add_log_level,
            structlog.processors.JSONRenderer(),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(level),
        logger_factory=structlog.PrintLoggerFactory(file=sys.stderr),
        cache_logger_on_first_use=False,
    )
    return structlog.get_logger("openresearchstudio.cli")


def _valid_port(raw: str) -> int:
    try:
        value = int(raw)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"Invalid port: {raw!r}") from exc
    if not (1 <= value <= 65535):
        raise argparse.ArgumentTypeError(f"Port must be between 1 and 65535, got {value}")
    return value


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="openresearchstudio",
        description=(
            "OpenResearchStudio — local-first, harness-agnostic AI Research Studio "
            "and MCP control plane."
        ),
    )
    parser.add_argument(
        "--version",
        action="version",
        version=f"%(prog)s {__version__}",
    )

    subparsers = parser.add_subparsers(dest="command", required=True)

    serve_parser = subparsers.add_parser(
        "serve",
        help="Start the OpenResearchStudio HTTP/MCP server.",
        description=(
            "Start the unified FastAPI + FastMCP gateway server. "
            "Binds 127.0.0.1:8790 by default (or ORS_HOST / ORS_PORT)."
        ),
    )
    serve_parser.add_argument(
        "--host",
        default=None,
        help="Bind host override (default: ORS_HOST or 127.0.0.1).",
    )
    serve_parser.add_argument(
        "--port",
        type=_valid_port,
        default=None,
        help="Bind port override (default: ORS_PORT or 8790).",
    )
    serve_parser.add_argument(
        "--lan",
        action="store_true",
        help=(
            "Bind 0.0.0.0 for LAN access. Refuses to start if no admin password "
            "is configured in the gateway database."
        ),
    )
    serve_parser.add_argument(
        "--log-level",
        choices=("DEBUG", "INFO", "WARNING", "ERROR"),
        default=None,
        help="Structured log level override (default: ORS_LOG_LEVEL or INFO).",
    )
    serve_parser.add_argument(
        "--no-auth",
        action="store_true",
        help="Allow passwordless UI/API access when binding a non-loopback host (trusted LAN/Tailscale only).",
    )
    serve_parser.add_argument(
        "--data-dir",
        default=None,
        help="Data directory override (default: ORS_DATA_DIR or the OS-native location).",
    )
    serve_parser.add_argument(
        "--log-file",
        default=None,
        help="Write output to this file instead of the terminal (used by `ors service`).",
    )

    start_parser = subparsers.add_parser(
        "start",
        help="Start OpenResearchStudio and open the web UI in your browser.",
        description=(
            "Start the OpenResearchStudio server and open the web UI automatically "
            "once /healthz reports ready."
        ),
    )
    start_parser.add_argument(
        "--host",
        default=None,
        help="Bind host override (default: ORS_HOST or 127.0.0.1).",
    )
    start_parser.add_argument(
        "--port",
        type=_valid_port,
        default=None,
        help="Bind port override (default: ORS_PORT or 8790).",
    )
    start_parser.add_argument(
        "--lan",
        action="store_true",
        help=(
            "Bind 0.0.0.0 for LAN access. Refuses to start if no admin password "
            "is configured in the gateway database (unless --no-auth is set)."
        ),
    )
    start_parser.add_argument(
        "--log-level",
        choices=("DEBUG", "INFO", "WARNING", "ERROR"),
        default=None,
        help="Structured log level override (default: ORS_LOG_LEVEL or INFO).",
    )
    start_parser.add_argument(
        "--no-auth",
        action="store_true",
        help="Allow passwordless UI/API access when binding a non-loopback host (trusted LAN/Tailscale only).",
    )
    start_parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Start the server without opening a browser tab automatically.",
    )

    service_parser = subparsers.add_parser(
        "service",
        help="Start OpenResearchStudio automatically when you log in.",
        description="Turn starting on login on or off for your user account. No administrator rights needed.",
    )
    service_commands = service_parser.add_subparsers(dest="service_command", required=True)
    service_install = service_commands.add_parser("install", help="Start now, and at every login.")
    service_commands.add_parser("uninstall", help="Stop starting on login. Your data is kept.")
    service_status = service_commands.add_parser("status", help="Show whether it is installed and running.")
    service_install.add_argument(
        "--lan",
        action="store_true",
        help="Allow access from other devices. Requires an admin password.",
    )
    for sub in (service_install, service_status):
        sub.add_argument("--host", default=None, help="Bind host override (default: ORS_HOST or 127.0.0.1).")
        sub.add_argument(
            "--port", type=_valid_port, default=None, help="Bind port override (default: ORS_PORT or 8790)."
        )

    password_parser = subparsers.add_parser(
        "set-password",
        help="Set the admin password, which is required for access from other devices.",
        description="Prompts for the password, or reads it from standard input when piped.",
    )
    password_parser.add_argument(
        "--data-dir",
        default=None,
        help="Data directory override (default: ORS_DATA_DIR or the OS-native location).",
    )

    connect_parser = subparsers.add_parser(
        "connect",
        help="Bridge local stdio JSON-RPC to a gateway Streamable HTTP endpoint.",
        description=(
            "Read newline-delimited JSON-RPC 2.0 requests from stdin, forward them "
            "to the gateway Streamable HTTP endpoint with Bearer authentication, "
            "and write responses to stdout."
        ),
        epilog=(
            "Token resolution: --token flag, then ORS_TOKEN environment variable. "
            "Exit codes: 0 = clean EOF/shutdown, 1 = fatal transport/runtime error, "
            "2 = missing token or invalid arguments."
        ),
    )
    connect_parser.add_argument(
        "--url",
        default=DEFAULT_GATEWAY_URL,
        help=f"Gateway Streamable HTTP endpoint URL (default: {DEFAULT_GATEWAY_URL}).",
    )
    connect_parser.add_argument(
        "--token",
        default=None,
        help="Client bearer token (defaults to ORS_TOKEN environment variable).",
    )
    connect_parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_CONNECT_TIMEOUT_S,
        help=f"HTTP request timeout in seconds (default: {DEFAULT_CONNECT_TIMEOUT_S:.0f}).",
    )

    export_parser = subparsers.add_parser(
        "export",
        help="Export secret-free declarative configuration to YAML or JSON.",
        description=(
            "Export servers, machines, agents, rules, and non-secret settings "
            "using ${secret:NAME} references only (never exports secret values or hashes)."
        ),
    )
    export_parser.add_argument(
        "--out",
        required=True,
        help="Destination file path for the exported configuration.",
    )
    export_parser.add_argument(
        "--format",
        choices=("yaml", "json"),
        default=None,
        help="Output format (default: inferred from --out extension, or yaml).",
    )

    import_parser = subparsers.add_parser(
        "import",
        help="Validate and atomically import a declarative YAML or JSON configuration.",
        description=(
            "Validate a declarative YAML/JSON configuration and apply it atomically "
            "to the gateway SQLite database."
        ),
    )
    import_parser.add_argument(
        "--in",
        dest="in_path",
        required=True,
        help="Source YAML or JSON configuration file path.",
    )
    import_parser.add_argument(
        "--format",
        choices=("yaml", "json"),
        default=None,
        help="Input format (default: inferred from --in extension, or yaml).",
    )
    import_parser.add_argument(
        "--mode",
        choices=("merge", "replace"),
        default="merge",
        help="Import mode: merge into existing state or replace all config (default: merge).",
    )
    import_parser.add_argument(
        "--collision",
        choices=("replace", "skip", "rename"),
        default="replace",
        help="Collision policy for existing slugs in merge mode (default: replace).",
    )
    import_parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate and compute import summary without modifying the database.",
    )

    doctor_parser = subparsers.add_parser(
        "doctor",
        help="Run environment, vault, database, and port-bind diagnostics.",
        description=(
            "Check Python version (>=3.12), uv, optional node/npx, vault health, "
            "SQLite integrity and migration currency, and configured port availability."
        ),
        epilog="Exit codes: 0 = ok (warnings allowed), 1 = failed checks, 2 = config error.",
    )
    doctor_parser.add_argument(
        "--host",
        default=None,
        help="Host override for port bind probe (default: ORS_HOST or 127.0.0.1).",
    )
    doctor_parser.add_argument(
        "--port",
        type=_valid_port,
        default=None,
        help="Port override for port bind probe (default: ORS_PORT or 8790).",
    )
    doctor_parser.add_argument(
        "--json",
        dest="json_output",
        action="store_true",
        help="Emit machine-readable JSON diagnostics.",
    )

    setup_agent_parser = subparsers.add_parser(
        "setup-agent",
        help="Configure an AI coding harness to connect to OpenResearchStudio.",
        description=(
            "Create or reuse a scoped role token, safely merge OpenResearchStudio into "
            "the target harness config (preserving existing MCP servers and writing a backup), "
            "and optionally verify the live MCP handshake."
        ),
    )
    setup_agent_parser.add_argument(
        "client",
        nargs="?",
        choices=SUPPORTED_CLIENTS,
        help="Target harness to configure.",
    )
    setup_agent_parser.add_argument(
        "--list",
        dest="list_clients",
        action="store_true",
        help="List supported harnesses and their default config paths.",
    )
    setup_agent_parser.add_argument(
        "--url",
        default=None,
        help="OpenResearchStudio base or MCP URL (default: http://127.0.0.1:8790/mcp).",
    )
    setup_agent_parser.add_argument(
        "--role",
        choices=ROLE_CHOICES,
        default=DEFAULT_ROLE,
        help=f"Role slug to connect as (default: {DEFAULT_ROLE}).",
    )
    setup_agent_parser.add_argument(
        "--machine",
        default=DEFAULT_MACHINE,
        help=f"Machine slug (default: {DEFAULT_MACHINE}).",
    )
    setup_agent_parser.add_argument(
        "--server-name",
        default=DEFAULT_SERVER_NAME,
        help=f"MCP entry name inside harness config (default: {DEFAULT_SERVER_NAME}).",
    )
    setup_agent_parser.add_argument(
        "--token",
        default=None,
        help="Use an existing bearer token instead of minting one locally.",
    )
    setup_agent_parser.add_argument(
        "--use-env-token",
        action="store_true",
        help="Read bearer token from ORS_TOKEN environment variable.",
    )
    setup_agent_parser.add_argument(
        "--label",
        default=None,
        help="Custom label for newly minted client token.",
    )
    setup_agent_parser.add_argument(
        "--config-path",
        default=None,
        help="Override target harness config file path.",
    )
    setup_agent_parser.add_argument(
        "--data-dir",
        default=None,
        help="Data directory override (default: ORS_DATA_DIR or the OS-native location).",
    )
    setup_agent_parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview redacted config changes without minting a token or modifying files.",
    )
    setup_agent_parser.add_argument(
        "--print-only",
        action="store_true",
        help="Print a config snippet without minting a token or modifying files.",
    )
    setup_agent_parser.add_argument(
        "--no-backup",
        action="store_true",
        help="Do not create a .bak timestamped copy before updating an existing file.",
    )
    setup_agent_parser.add_argument(
        "--verify",
        action="store_true",
        help="Verify /healthz and MCP JSON-RPC initialize handshake after writing config.",
    )
    setup_agent_parser.add_argument(
        "--json",
        dest="json_output",
        action="store_true",
        help="Emit machine-readable JSON summary (never includes raw bearer tokens).",
    )

    upgrade_parser = subparsers.add_parser(
        "upgrade",
        help="Explicitly upgrade openresearchstudio with verified DB backup and migration check.",
        description=(
            "Back up state.db with SHA-256 checksum, test migrations on a backup copy, "
            "install the target version from its GitHub release after verifying its checksum, "
            "and migrate the live database."
        ),
        epilog="Exit codes: 0 = ok, 1 = upgrade/verification failure, 2 = config error.",
    )
    upgrade_parser.add_argument(
        "--version",
        default=None,
        help="Target version to install (default: latest GitHub release).",
    )
    upgrade_parser.add_argument(
        "--wheel",
        default=None,
        help="Local wheel path to install instead of downloading a GitHub release.",
    )
    upgrade_parser.add_argument(
        "--rollback",
        action="store_true",
        help="Restore the latest (or --backup) verified SQLite backup and previous package.",
    )
    upgrade_parser.add_argument(
        "--backup",
        default=None,
        help="Explicit .bak file path when using --rollback.",
    )
    upgrade_parser.add_argument(
        "--skip-reinstall",
        action="store_true",
        help="When rolling back, restore state.db only without reinstalling the package.",
    )
    upgrade_parser.add_argument(
        "--restart-service",
        action="store_true",
        help="Restart detected user service (systemd/launchd/schtasks) after upgrade/rollback.",
    )
    upgrade_parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print upgrade/rollback plan without modifying files or running uv.",
    )

    rollback_parser = subparsers.add_parser(
        "rollback",
        help="Restore a verified SQLite backup and reinstall the previous version.",
        description=(
            "Verify the companion .sha256 checksum, restore state.db from backup, "
            "and reinstall the previous openresearchstudio version via uv tool install."
        ),
        epilog="Exit codes: 0 = ok, 1 = checksum/restore failure, 2 = config error.",
    )
    rollback_parser.add_argument(
        "--backup",
        default=None,
        help="Explicit .bak file path (default: latest state.db.pre-*.bak in backups/).",
    )
    rollback_parser.add_argument(
        "--wheel",
        default=None,
        help="Local wheel path for the previous version to reinstall.",
    )
    rollback_parser.add_argument(
        "--skip-reinstall",
        action="store_true",
        help="Restore state.db only without running uv tool install.",
    )
    rollback_parser.add_argument(
        "--restart-service",
        action="store_true",
        help="Restart detected user service (systemd/launchd/schtasks) after rollback.",
    )
    rollback_parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Verify checksum and print rollback plan without modifying files.",
    )

    return parser


def _redirect_output(log_file: Path) -> None:
    """Send all output to ``log_file``, keeping one previous file once it grows large."""
    log_file.parent.mkdir(parents=True, exist_ok=True)
    if log_file.is_file() and log_file.stat().st_size > _MAX_LOG_BYTES:
        os.replace(log_file, log_file.with_name(f"{log_file.name}.1"))
    stream = log_file.open("a", encoding="utf-8", errors="replace", buffering=1)
    enforce_private_file_mode(log_file)
    sys.stdout = sys.stderr = stream


def _resolve_serve_bind_config(
    args: argparse.Namespace,
    env_cfg: EnvConfig,
    db_settings: Any | None,
) -> dict[str, Any]:
    """Resolve bind host, port, TLS, and config sources (`CLI -> env -> DB -> default`)."""
    if args.host is not None:
        stripped_host = str(args.host).strip()
        if not stripped_host:
            raise ValueError("--host must not be empty or whitespace")
        bind_host = stripped_host
        bind_host_source = "cli"
    elif args.lan:
        bind_host = "0.0.0.0"
        bind_host_source = "cli"
    elif env_cfg.host:
        bind_host = env_cfg.host
        bind_host_source = "env"
    elif db_settings is not None:
        db_host = str(db_settings.bind_host or "").strip() or DEFAULT_BIND_HOST
        db_lan = bool(db_settings.lan_mode_enabled)
        if db_lan and is_loopback_host(db_host):
            bind_host = "0.0.0.0"
        else:
            bind_host = db_host
        bind_host_source = (
            "saved_db"
            if (db_host != DEFAULT_BIND_HOST or db_lan)
            else "default"
        )
    else:
        bind_host = DEFAULT_BIND_HOST
        bind_host_source = "default"

    if args.port is not None:
        bind_port = int(args.port)
        bind_port_source = "cli"
    elif env_cfg.port is not None:
        bind_port = int(env_cfg.port)
        bind_port_source = "env"
    elif db_settings is not None and db_settings.bind_port:
        bind_port = int(db_settings.bind_port)
        bind_port_source = "saved_db" if bind_port != DEFAULT_BIND_PORT else "default"
    else:
        bind_port = DEFAULT_BIND_PORT
        bind_port_source = "default"

    effective_scheme = "http"
    ssl_certfile: str | None = None
    ssl_keyfile: str | None = None
    tls_warning: str | None = None
    if db_settings is not None and bool(getattr(db_settings, "tls_enabled", False)):
        cert_raw = getattr(db_settings, "tls_cert_path", None)
        key_raw = getattr(db_settings, "tls_key_path", None)
        cert_p = Path(str(cert_raw)) if cert_raw else None
        key_p = Path(str(key_raw)) if key_raw else None
        if (
            cert_p is not None
            and key_p is not None
            and cert_p.is_file()
            and os.access(cert_p, os.R_OK)
            and key_p.is_file()
            and os.access(key_p, os.R_OK)
        ):
            effective_scheme = "https"
            ssl_certfile = str(cert_p)
            ssl_keyfile = str(key_p)
        else:
            tls_warning = (
                "Saved TLS is enabled in settings, but certificate/key file is missing or unreadable; "
                "falling back to HTTP."
            )

    return {
        "bind_host": bind_host,
        "bind_host_source": bind_host_source,
        "bind_port": bind_port,
        "bind_port_source": bind_port_source,
        "effective_scheme": effective_scheme,
        "ssl_certfile": ssl_certfile,
        "ssl_keyfile": ssl_keyfile,
        "tls_warning": tls_warning,
    }


def _run_serve(args: argparse.Namespace) -> int:
    if getattr(args, "data_dir", None):
        os.environ["ORS_DATA_DIR"] = args.data_dir
    if getattr(args, "log_file", None):
        _redirect_output(Path(args.log_file))
    try:
        env_cfg = EnvConfig.from_env()
    except ValueError as exc:
        print(f"openresearchstudio serve: configuration error: {exc}", file=sys.stderr)
        return EXIT_CONFIG_ERROR

    log_level = args.log_level or env_cfg.log_level
    logger = _configure_logging(log_level)

    if args.lan and args.host is not None and is_loopback_host(args.host):
        print(
            "openresearchstudio serve: --lan cannot be combined with a loopback --host",
            file=sys.stderr,
        )
        return EXIT_CONFIG_ERROR

    try:
        pre_resolved = _resolve_serve_bind_config(args, env_cfg, None)
    except ValueError as exc:
        print(f"openresearchstudio serve: configuration error: {exc}", file=sys.stderr)
        return EXIT_CONFIG_ERROR
    bind_host = pre_resolved["bind_host"]
    bind_port = pre_resolved["bind_port"]

    if args.lan and is_loopback_host(bind_host):
        print(
            "openresearchstudio serve: --lan cannot be combined with a loopback --host",
            file=sys.stderr,
        )
        return EXIT_CONFIG_ERROR

    no_auth = bool(args.no_auth or env_cfg.no_auth)
    effective_cfg = env_cfg.model_copy(
        update={"host": bind_host, "port": bind_port, "no_auth": no_auth}
    )

    update_notice = check_for_update(config=effective_cfg)
    if update_notice is not None:
        logger.info(
            "gateway.update_available",
            current_version=update_notice.current_version,
            latest_version=update_notice.latest_version,
            release_url=update_notice.release_url,
            notice=update_notice.format_notice(),
        )

    pool = StdioProcessPool()
    health_adapter = PoolHealthAdapter(pool)
    registry: UpstreamRegistry | None = None
    policy_engine = PolicyEngine()
    supervisor = UpstreamSupervisor()
    ping_task: asyncio.Task[None] | None = None
    initial_sync_task: asyncio.Task[None] | None = None

    def _make_stdio_ping_fn(slug: str) -> Any:
        async def _ping() -> bool:
            async with health_adapter.acquire_shared(slug) as client, client:
                return bool(await client.ping())

        return _ping

    async def _on_startup(fastapi_app: Any) -> None:
        nonlocal ping_task, initial_sync_task
        assert registry is not None
        db_conn = fastapi_app.state.db_conn
        vault_resolver = getattr(fastapi_app.state, "vault_resolver", None)
        redactor = getattr(fastapi_app.state, "redactor", None)
        servers = await UpstreamServerRepository(db_conn).list_all(enabled_only=True)
        registered_count = 0
        for srv in servers:
            try:
                env_refs = json.loads(srv.env_refs_json or "{}")
                headers_refs = json.loads(srv.headers_refs_json or "{}")
                resolved_env = (
                    vault_resolver.resolve_mapping(env_refs)
                    if (vault_resolver is not None and env_refs)
                    else {}
                )
                resolved_headers = (
                    vault_resolver.resolve_mapping(headers_refs)
                    if (vault_resolver is not None and headers_refs)
                    else {}
                )
                spec = UpstreamSpec.from_server(
                    srv,
                    resolved_env=resolved_env,
                    resolved_headers=resolved_headers,
                )
                await registry.add_upstream(
                    spec,
                    server_id=srv.id,
                    sync_catalog=(srv.startup_mode == StartupMode.EAGER),
                    broadcast=False,
                    replace_if_exists=True,
                )
                registered_count += 1
                if spec.transport == "stdio":
                    tracker = health_adapter.get_tracker(spec.slug)
                    ping_fn = (
                        _make_stdio_ping_fn(spec.slug)
                        if spec.session_mode == "shared_pool"
                        else None
                    )
                    supervisor.register(tracker, ping_fn=ping_fn)
            except Exception as exc:
                err_msg = redactor.scrub_str(str(exc)) if redactor is not None else str(exc)
                logger.warning("gateway.upstream_boot_failed", slug=srv.slug, error=err_msg)
        ping_task = asyncio.create_task(
            supervisor.run_ping_loop(),
            name="ors-supervisor-ping",
        )
        unsynced_slugs: list[str] = []
        for srv in servers:
            with suppress(Exception):
                t_row = await (
                    await db_conn.execute(
                        "SELECT COUNT(*) AS cnt FROM discovered_tools WHERE server_id = ?",
                        (srv.id,),
                    )
                ).fetchone()
                r_row = await (
                    await db_conn.execute(
                        "SELECT COUNT(*) AS cnt FROM discovered_resources WHERE server_id = ?",
                        (srv.id,),
                    )
                ).fetchone()
                p_row = await (
                    await db_conn.execute(
                        "SELECT COUNT(*) AS cnt FROM discovered_prompts WHERE server_id = ?",
                        (srv.id,),
                    )
                ).fetchone()
                total_cat = (
                    (int(t_row["cnt"]) if t_row else 0)
                    + (int(r_row["cnt"]) if r_row else 0)
                    + (int(p_row["cnt"]) if p_row else 0)
                )
                if total_cat == 0 and registry.get_spec(srv.slug) is not None:
                    unsynced_slugs.append(srv.slug)

        if unsynced_slugs:
            async def _sync_unsynced() -> None:
                async def _sync_one(slug: str) -> None:
                    with suppress(Exception):
                        res = await asyncio.wait_for(
                            registry.sync_server_catalog(slug),
                            timeout=25.0,
                        )
                        if res.ok:
                            logger.info(
                                "gateway.initial_catalog_sync_ok",
                                slug=slug,
                                tools_count=res.tools_count,
                                resources_count=res.resources_count,
                                prompts_count=res.prompts_count,
                            )

                await asyncio.gather(*(_sync_one(slug) for slug in unsynced_slugs), return_exceptions=True)

            initial_sync_task = asyncio.create_task(
                _sync_unsynced(),
                name="ors-initial-catalog-sync",
            )
        logger.info(
            "gateway.started",
            host=bind_host,
            port=bind_port,
            upstreams_count=registered_count,
        )

    async def _on_shutdown(_fastapi_app: Any) -> None:
        logger.info("gateway.stopping", host=bind_host, port=bind_port)
        if initial_sync_task is not None and not initial_sync_task.done():
            initial_sync_task.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await initial_sync_task
        if ping_task is not None:
            ping_task.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await ping_task
        await health_adapter.close_all()

    async def _serve_async() -> int:
        nonlocal registry, bind_host, bind_port, effective_cfg
        ensure_data_dir(effective_cfg.data_dir)
        await run_migrations(effective_cfg.db_path)
        db_conn = await open_connection(effective_cfg.db_path)
        try:
            db_settings = await AppSettingsRepository(db_conn).get()
            resolved = _resolve_serve_bind_config(args, env_cfg, db_settings)
            bind_host = resolved["bind_host"]
            bind_port = resolved["bind_port"]
            if args.lan and is_loopback_host(bind_host):
                print(
                    "openresearchstudio serve: --lan cannot be combined with a loopback --host",
                    file=sys.stderr,
                )
                return EXIT_CONFIG_ERROR
            if resolved["tls_warning"]:
                logger.warning("gateway.tls_fallback", warning=resolved["tls_warning"])
            effective_cfg = env_cfg.model_copy(
                update={"host": bind_host, "port": bind_port, "no_auth": no_auth}
            )
            logger.info(
                "gateway.starting",
                version=__version__,
                host=bind_host,
                port=bind_port,
                bind_host_source=resolved["bind_host_source"],
                bind_port_source=resolved["bind_port_source"],
                scheme=resolved["effective_scheme"],
                lan_mode=not is_loopback_host(bind_host),
                data_dir=str(effective_cfg.data_dir),
                log_level=log_level,
            )
            if not is_loopback_host(bind_host) and not no_auth:
                admin_auth = await AdminAuthRepository(db_conn).get()
                if admin_auth.password_hash is None:
                    print(
                        f"openresearchstudio serve: {bind_host} can be reached from other devices, so an "
                        "admin password is required.\nSet one with: ors set-password",
                        file=sys.stderr,
                    )
                    return EXIT_CONFIG_ERROR
            registry = UpstreamRegistry(
                pool_health_adapter=health_adapter,
                catalog_repo=CatalogRepository(db_conn),
                alias_repo=ToolNameAliasRepository(db_conn),
            )
            gateway_app = create_gateway_app(
                config=effective_cfg,
                db_conn=db_conn,
                registry=registry,
                policy_engine=policy_engine,
                supervisor=supervisor,
                on_startup=_on_startup,
                on_shutdown=_on_shutdown,
                bind_host_source=resolved["bind_host_source"],
                bind_port_source=resolved["bind_port_source"],
                effective_scheme=resolved["effective_scheme"],
                effective_tls_cert_path=resolved["ssl_certfile"],
                effective_tls_key_path=resolved["ssl_keyfile"],
            )

            uvicorn_kwargs: dict[str, Any] = {
                "host": bind_host,
                "port": bind_port,
                "log_level": log_level.lower(),
                "access_log": False,
                "timeout_graceful_shutdown": 3,
            }
            if resolved["effective_scheme"] == "https":
                uvicorn_kwargs["ssl_certfile"] = resolved["ssl_certfile"]
                uvicorn_kwargs["ssl_keyfile"] = resolved["ssl_keyfile"]

            class _GracefulServer(uvicorn.Server):
                def handle_exit(self, sig: int, frame: Any) -> None:
                    hs = getattr(gateway_app.state, "health_state", None)
                    if hs is not None:
                        hs.shutting_down = True
                    eb = getattr(gateway_app.state, "event_bus", None)
                    if eb is not None and hasattr(eb, "close"):
                        try:
                            loop = asyncio.get_running_loop()
                            loop.call_soon_threadsafe(eb.close)
                        except RuntimeError:
                            pass
                    super().handle_exit(sig, frame)

            uvicorn_config = uvicorn.Config(gateway_app, **uvicorn_kwargs)
            server = _GracefulServer(uvicorn_config)
            await server.serve()

            if not server.started:
                print(
                    "openresearchstudio serve: gateway failed to start (see error details above)",
                    file=sys.stderr,
                )
                return EXIT_ERROR

            logger.info("gateway.stopped", host=bind_host, port=bind_port)
            return EXIT_OK
        finally:
            await db_conn.close()

    try:
        return asyncio.run(_serve_async())
    except KeyboardInterrupt:
        return EXIT_OK


def _open_browser_when_ready(url: str, health_url: str, *, timeout_s: float = 15.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(health_url, timeout=1.0) as resp:  # noqa: S310
                if getattr(resp, "status", 0) == 200:
                    webbrowser.open(url)
                    return
        except Exception:
            time.sleep(0.25)


def _read_saved_bind_settings(db_path: Path) -> Any | None:
    """Best-effort synchronous read of `app_settings` for `ors start` URL probing."""
    if not db_path.is_file():
        return None
    import sqlite3
    from types import SimpleNamespace

    try:
        conn = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True, timeout=2.0)
        try:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                "SELECT bind_host, bind_port, lan_mode_enabled, tls_enabled, tls_cert_path, tls_key_path "
                "FROM app_settings LIMIT 1"
            ).fetchone()
            if row is None:
                return None
            return SimpleNamespace(
                bind_host=row["bind_host"],
                bind_port=row["bind_port"],
                lan_mode_enabled=bool(row["lan_mode_enabled"]),
                tls_enabled=bool(row["tls_enabled"]),
                tls_cert_path=row["tls_cert_path"],
                tls_key_path=row["tls_key_path"],
            )
        finally:
            conn.close()
    except Exception:
        return None


def _run_start(args: argparse.Namespace) -> int:
    try:
        env_cfg = EnvConfig.from_env()
    except ValueError as exc:
        print(f"openresearchstudio start: configuration error: {exc}", file=sys.stderr)
        return EXIT_CONFIG_ERROR

    saved_db = _read_saved_bind_settings(env_cfg.db_path)
    try:
        resolved = _resolve_serve_bind_config(args, env_cfg, saved_db)
    except ValueError as exc:
        print(f"openresearchstudio start: configuration error: {exc}", file=sys.stderr)
        return EXIT_CONFIG_ERROR
    bind_host = resolved["bind_host"]
    bind_port = resolved["bind_port"]
    scheme = resolved["effective_scheme"]
    open_host = "127.0.0.1" if bind_host in {"0.0.0.0", "::"} else bind_host
    url = f"{scheme}://{open_host}:{bind_port}"
    if is_ors_running(url):
        print(f"OpenResearchStudio is already running at {url}")
        if not getattr(args, "no_browser", False):
            webbrowser.open(url)
        return EXIT_OK
    port_free, _ = _default_port_probe(bind_host, bind_port)
    if not port_free:
        print(
            f"openresearchstudio start: port {bind_port} is in use by another program. "
            f"Try: ors start --port {bind_port + 1 if bind_port < 65535 else 8790}",
            file=sys.stderr,
        )
        return EXIT_ERROR
    print(f"Starting OpenResearchStudio at {url} ...")
    if not getattr(args, "no_browser", False):
        thread = threading.Thread(
            target=_open_browser_when_ready,
            args=(url, f"{url}/healthz"),
            daemon=True,
            name="ors-open-browser",
        )
        thread.start()
    return _run_serve(args)


def _run_connect(args: argparse.Namespace) -> int:
    token = resolve_token(args.token)
    if not token:
        print(
            "openresearchstudio connect: missing bearer token; pass --token or set ORS_TOKEN",
            file=sys.stderr,
        )
        return EXIT_CONFIG_ERROR
    if args.timeout <= 0:
        print(
            "openresearchstudio connect: --timeout must be greater than 0",
            file=sys.stderr,
        )
        return EXIT_CONFIG_ERROR
    return run_connect(url=args.url, token=token, timeout_s=args.timeout)


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint for `openresearchstudio` and `ors`."""
    parser = _build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)

    if args.command == "serve":
        return _run_serve(args)
    if args.command == "start":
        return _run_start(args)
    if args.command == "service":
        return run_service(args)
    if args.command == "set-password":
        return run_set_password(args)
    if args.command == "connect":
        return _run_connect(args)
    if args.command == "export":
        return run_export(args)
    if args.command == "import":
        return run_import(args)
    if args.command == "doctor":
        return run_doctor(args)
    if args.command == "setup-agent":
        return run_setup_agent(args)
    if args.command == "upgrade":
        return run_upgrade(args)
    if args.command == "rollback":
        return run_rollback(args)

    parser.print_help(sys.stderr)
    return EXIT_CONFIG_ERROR


app = main

if __name__ == "__main__":
    raise SystemExit(main())

__all__ = ["app", "main"]
