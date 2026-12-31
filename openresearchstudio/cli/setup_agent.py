"""`ors setup-agent`: configure an AI coding harness to connect to OpenResearchStudio.

Safely merges an OpenResearchStudio MCP entry into the target harness config file
without overwriting unrelated servers, backs up the existing file first, sets private
permissions on POSIX, and optionally verifies the live HTTP + MCP handshake.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import shutil
import sys
import tempfile
import tomllib
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, TextIO
from urllib.parse import urlsplit, urlunsplit

from openresearchstudio.app import DEFAULT_BIND_HOST, DEFAULT_BIND_PORT
from openresearchstudio.auth.tokens import issue_client_token
from openresearchstudio.cli.connect import EXIT_CONFIG_ERROR, EXIT_ERROR, EXIT_OK
from openresearchstudio.config import EnvConfig, enforce_private_file_mode, ensure_data_dir
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.db.repositories import (
    AgentRepository,
    ClientTokenRepository,
    MachineRepository,
)
from openresearchstudio.http.security import is_loopback_host
from openresearchstudio.studio.mcp_presets import (
    DEFAULT_STUDIO_ROLES,
    scaffold_default_roles_for_machine,
)

DEFAULT_SERVER_NAME = "openresearchstudio"
DEFAULT_ROLE = "lead-researcher"
DEFAULT_MACHINE = "local"
TOKEN_PLACEHOLDER = "<YOUR_ORS_TOKEN>"
REDACTED_TOKEN = "<REDACTED_ORS_TOKEN>"

_SERVER_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
_TOML_HEADER_RE = re.compile(r"^\s*\[\[?\s*([^\[\]]+?)\s*\]\]?\s*(?:#.*)?$")

ROLE_CHOICES: tuple[str, ...] = tuple(slug for slug, _ in DEFAULT_STUDIO_ROLES)


@dataclass(frozen=True, slots=True)
class ClientSpec:
    id: str
    display_name: str
    fmt: str  # "json" | "toml"
    description: str


CLIENT_SPECS: dict[str, ClientSpec] = {
    "claude-code": ClientSpec(
        id="claude-code",
        display_name="Claude Code",
        fmt="json",
        description="~/.claude.json (mcpServers.<name>.url)",
    ),
    "codex": ClientSpec(
        id="codex",
        display_name="Codex CLI",
        fmt="toml",
        description="~/.codex/config.toml ([mcp_servers.<name>])",
    ),
    "antigravity": ClientSpec(
        id="antigravity",
        display_name="Antigravity (agy)",
        fmt="json",
        description="~/.gemini/antigravity/mcp_config.json (mcpServers.<name>.serverUrl)",
    ),
    "cursor": ClientSpec(
        id="cursor",
        display_name="Cursor",
        fmt="json",
        description="~/.cursor/mcp.json (mcpServers.<name>.url)",
    ),
    "opencode": ClientSpec(
        id="opencode",
        display_name="OpenCode",
        fmt="json",
        description="~/.config/opencode/opencode.json (mcp.<name>)",
    ),
    "gemini": ClientSpec(
        id="gemini",
        display_name="Gemini CLI",
        fmt="json",
        description="~/.gemini/settings.json (mcpServers.<name>.httpUrl)",
    ),
    "claude-desktop": ClientSpec(
        id="claude-desktop",
        display_name="Claude Desktop",
        fmt="json",
        description="OS-native claude_desktop_config.json (mcpServers.<name>.url)",
    ),
}

SUPPORTED_CLIENTS: tuple[str, ...] = tuple(CLIENT_SPECS.keys())


def resolve_default_config_path(
    client: str,
    *,
    home: Path | None = None,
    platform: str | None = None,
    env: dict[str, str] | None = None,
) -> Path:
    """Resolve the default MCP configuration file path for a supported harness."""
    base_home = Path.home() if home is None else home
    plat = sys.platform if platform is None else platform
    environ = os.environ if env is None else env

    if client == "claude-code":
        return base_home / ".claude.json"
    if client == "codex":
        return base_home / ".codex" / "config.toml"
    if client == "antigravity":
        return base_home / ".gemini" / "antigravity" / "mcp_config.json"
    if client == "cursor":
        return base_home / ".cursor" / "mcp.json"
    if client == "opencode":
        return base_home / ".config" / "opencode" / "opencode.json"
    if client == "gemini":
        return base_home / ".gemini" / "settings.json"
    if client == "claude-desktop":
        if plat == "darwin":
            return base_home / "Library" / "Application Support" / "Claude" / "claude_desktop_config.json"
        if plat == "win32":
            appdata = environ.get("APPDATA", "").strip()
            roaming = Path(appdata) if appdata else base_home / "AppData" / "Roaming"
            return roaming / "Claude" / "claude_desktop_config.json"
        return base_home / ".config" / "Claude" / "claude_desktop_config.json"
    raise ValueError(f"Unsupported client: {client!r}")


def normalize_urls(raw_url: str | None, env_cfg: EnvConfig) -> tuple[str, str]:
    """Return ``(base_url, mcp_url)`` with wildcard hosts mapped to ``127.0.0.1``."""
    if raw_url is None or not raw_url.strip():
        host = env_cfg.host or DEFAULT_BIND_HOST
        if host in {"0.0.0.0", "::", "*"}:
            host = "127.0.0.1"
        host_fmt = f"[{host}]" if ":" in host and not host.startswith("[") else host
        port = env_cfg.port or DEFAULT_BIND_PORT
        base_url = f"http://{host_fmt}:{port}"
        return base_url, f"{base_url}/mcp"

    cleaned = raw_url.strip()
    parts = urlsplit(cleaned)
    if parts.scheme not in {"http", "https"} or not parts.netloc:
        raise ValueError(f"Invalid --url (expected http:// or https:// URL): {raw_url!r}")
    hostname = parts.hostname or ""
    if hostname in {"0.0.0.0", "::", "*"}:
        port_part = f":{parts.port}" if parts.port is not None else ""
        netloc = f"127.0.0.1{port_part}"
    else:
        netloc = parts.netloc

    base_url = urlunsplit((parts.scheme, netloc, "", "", "")).rstrip("/")
    path = parts.path.rstrip("/")
    if not path:
        mcp_url = f"{base_url}/mcp"
    elif path.endswith("/mcp") or path.endswith("/sse"):
        mcp_url = f"{base_url}{path}"
    else:
        mcp_url = f"{base_url}{path}/mcp"
    return base_url, mcp_url


def _is_loopback_url(url: str) -> bool:
    host = urlsplit(url).hostname or ""
    return is_loopback_host(host)


def _json_entry_for_client(client: str, mcp_url: str, token: str) -> tuple[str, dict[str, Any]]:
    headers = {"Authorization": f"Bearer {token}"}
    if client == "claude-code":
        return "mcpServers", {"type": "http", "url": mcp_url, "headers": headers}
    if client == "cursor":
        return "mcpServers", {"url": mcp_url, "headers": headers}
    if client == "antigravity":
        return "mcpServers", {"serverUrl": mcp_url, "headers": headers}
    if client == "gemini":
        return "mcpServers", {"httpUrl": mcp_url, "headers": headers}
    if client == "claude-desktop":
        return "mcpServers", {"url": mcp_url, "headers": headers}
    if client == "opencode":
        return "mcp", {"type": "remote", "url": mcp_url, "headers": headers, "enabled": True}
    raise ValueError(f"Client {client!r} does not use JSON format")


def merge_json_config(
    existing_text: str | None,
    *,
    client: str,
    server_name: str,
    mcp_url: str,
    token: str,
) -> str:
    """Merge an OpenResearchStudio entry into JSON harness config without dropping other keys."""
    if existing_text is None or not existing_text.strip():
        data: dict[str, Any] = {}
        if client == "opencode":
            data["$schema"] = "https://opencode.ai/config.json"
    else:
        parsed = json.loads(existing_text)
        if not isinstance(parsed, dict):
            raise ValueError("Existing JSON config root must be an object")
        data = dict(parsed)
        if client == "opencode" and "$schema" not in data:
            data["$schema"] = "https://opencode.ai/config.json"

    section_key, entry = _json_entry_for_client(client, mcp_url, token)
    existing_section = data.get(section_key)
    if existing_section is None:
        section: dict[str, Any] = {}
    elif isinstance(existing_section, dict):
        section = dict(existing_section)
    else:
        raise ValueError(f"Existing config key {section_key!r} must be an object")

    section[server_name] = entry
    data[section_key] = section
    return json.dumps(data, indent=2) + "\n"


def _toml_key_for_server(server_name: str) -> str:
    return server_name.replace("-", "_")


def _toml_quote(value: str) -> str:
    return json.dumps(value)


def merge_codex_toml(
    existing_text: str | None,
    *,
    server_name: str,
    mcp_url: str,
    token: str,
) -> str:
    """Idempotently replace `[mcp_servers.<key>]` blocks in Codex TOML config and validate."""
    toml_key = _toml_key_for_server(server_name)
    target_prefix = f"mcp_servers.{toml_key}"

    kept_lines: list[str] = []
    if existing_text:
        skipping = False
        for line in existing_text.splitlines():
            match = _TOML_HEADER_RE.match(line)
            if match is not None:
                header = match.group(1).strip()
                norm_header = ".".join(part.strip().strip("\"'") for part in header.split("."))
                if norm_header == target_prefix or norm_header.startswith(f"{target_prefix}."):
                    skipping = True
                    continue
                skipping = False
            if not skipping:
                kept_lines.append(line)

    while kept_lines and not kept_lines[-1].strip():
        kept_lines.pop()

    block = [
        f"[mcp_servers.{toml_key}]",
        f"url = {_toml_quote(mcp_url)}",
        "",
        f"[mcp_servers.{toml_key}.http_headers]",
        f"Authorization = {_toml_quote(f'Bearer {token}')}",
    ]

    if kept_lines:
        result = "\n".join(kept_lines) + "\n\n" + "\n".join(block) + "\n"
    else:
        result = "\n".join(block) + "\n"

    # Fail closed before touching disk if the resulting TOML is invalid.
    tomllib.loads(result)
    return result


def render_config_text(
    existing_text: str | None,
    *,
    client: str,
    server_name: str,
    mcp_url: str,
    token: str,
) -> str:
    spec = CLIENT_SPECS[client]
    if spec.fmt == "toml":
        return merge_codex_toml(existing_text, server_name=server_name, mcp_url=mcp_url, token=token)
    return merge_json_config(
        existing_text,
        client=client,
        server_name=server_name,
        mcp_url=mcp_url,
        token=token,
    )


def _atomic_write_private(
    target: Path,
    content: str,
    *,
    backup: bool = True,
) -> Path | None:
    """Write ``content`` atomically with UTF-8 encoding and POSIX 0600 permissions."""
    target.parent.mkdir(parents=True, exist_ok=True)
    backup_path: Path | None = None
    if backup and target.exists():
        ts = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
        backup_path = target.with_name(f"{target.name}.bak.{ts}")
        counter = 1
        while backup_path.exists():
            backup_path = target.with_name(f"{target.name}.bak.{ts}.{counter}")
            counter += 1
        shutil.copy2(target, backup_path)
        enforce_private_file_mode(backup_path)

    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=target.parent,
            prefix=f".{target.name}.",
            suffix=".tmp",
            delete=False,
        ) as handle:
            tmp_path = Path(handle.name)
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, target)
        tmp_path = None
        enforce_private_file_mode(target)
    finally:
        if tmp_path is not None and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
    return backup_path


def _http_json(
    url: str,
    *,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    timeout_s: float = 5.0,
) -> tuple[int, str]:
    req_headers = dict(headers or {})
    data: bytes | None = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)  # noqa: S310
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:  # noqa: S310
            raw = resp.read().decode("utf-8", errors="replace")
            return int(getattr(resp, "status", 200)), raw
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        return int(exc.code), raw


def _try_mint_via_live_api(
    *,
    base_url: str,
    machine_slug: str,
    role_slug: str,
    label: str,
) -> tuple[str | None, str | None, str]:
    """Attempt minting a token via the running loopback Admin API so PolicyEngine reloads live.

    Returns ``(plaintext, prefix, status)`` where status is one of:
    ``"minted"``, ``"auth_required"``, ``"unreachable"``, ``"error:<msg>"``.
    """
    try:
        status, raw = _http_json(f"{base_url}/api/v1/agents")
    except (urllib.error.URLError, TimeoutError, OSError):
        return None, None, "unreachable"

    if status in {401, 403}:
        return None, None, "auth_required"
    if status != 200:
        return None, None, f"error:HTTP {status} from /api/v1/agents"

    try:
        payload = json.loads(raw)
        agents: list[dict[str, Any]] = list(payload.get("items") or [])
    except Exception:
        return None, None, "error:invalid JSON from /api/v1/agents"

    target_agent = next(
        (
            a
            for a in agents
            if a.get("machine_slug") == machine_slug and a.get("slug") == role_slug
        ),
        None,
    )

    if target_agent is None:
        m_status, m_raw = _http_json(
            f"{base_url}/api/v1/machines",
            method="POST",
            body={
                "slug": machine_slug,
                "display_name": "Local Workstation" if machine_slug == "local" else machine_slug,
                "enabled": True,
                "scaffold_default_roles": True,
            },
        )
        if m_status in {200, 201}:
            try:
                created_machine = json.loads(m_raw)
                for a in created_machine.get("agents") or []:
                    if a.get("slug") == role_slug:
                        target_agent = a
                        break
            except Exception:
                target_agent = None
        elif m_status == 409:
            # Machine exists without this role yet — look up machine and create role.
            lm_status, lm_raw = _http_json(f"{base_url}/api/v1/machines")
            if lm_status == 200:
                machines = (json.loads(lm_raw) or {}).get("items") or []
                match_m = next((m for m in machines if m.get("slug") == machine_slug), None)
                if match_m is not None:
                    role_name = dict(DEFAULT_STUDIO_ROLES).get(role_slug, role_slug)
                    ra_status, ra_raw = _http_json(
                        f"{base_url}/api/v1/machines/{match_m['id']}/agents",
                        method="POST",
                        body={"slug": role_slug, "display_name": role_name, "enabled": True},
                    )
                    if ra_status in {200, 201}:
                        target_agent = json.loads(ra_raw)
        elif m_status in {401, 403}:
            return None, None, "auth_required"
        else:
            return None, None, f"error:HTTP {m_status} creating machine {machine_slug!r}"

    if target_agent is None or not target_agent.get("id"):
        return None, None, f"error:Could not resolve agent {machine_slug}/{role_slug}"

    t_status, t_raw = _http_json(
        f"{base_url}/api/v1/agents/{target_agent['id']}/tokens",
        method="POST",
        body={"label": label},
    )
    if t_status in {401, 403}:
        return None, None, "auth_required"
    if t_status not in {200, 201}:
        return None, None, f"error:HTTP {t_status} minting token"

    try:
        tok_payload = json.loads(t_raw)
        plaintext = str(tok_payload["token"])
        prefix = str((tok_payload.get("token_record") or {}).get("token_prefix") or plaintext[:12])
        return plaintext, prefix, "minted"
    except Exception:
        return None, None, "error:invalid token response payload"


async def _mint_token_in_db(
    env_cfg: EnvConfig,
    *,
    machine_slug: str,
    role_slug: str,
    label: str,
) -> tuple[str, str]:
    ensure_data_dir(env_cfg.data_dir)
    await run_migrations(env_cfg.db_path)
    conn = await open_connection(env_cfg.db_path)
    try:
        m_repo = MachineRepository(conn)
        machine = await m_repo.get_by_slug(machine_slug)
        if machine is None:
            machine = await m_repo.create(
                slug=machine_slug,
                display_name="Local Workstation" if machine_slug == "local" else machine_slug,
                enabled=True,
            )
            await scaffold_default_roles_for_machine(conn, machine.id, machine.slug)

        a_repo = AgentRepository(conn)
        agent = await a_repo.get_by_machine_and_slug(machine.id, role_slug)
        if agent is None:
            role_name = dict(DEFAULT_STUDIO_ROLES).get(role_slug, role_slug)
            agent = await a_repo.create(
                machine_id=machine.id,
                slug=role_slug,
                display_name=role_name,
                enabled=True,
            )

        issued = await issue_client_token(
            ClientTokenRepository(conn),
            agent_id=agent.id,
            label=label,
            expires_at=None,
        )
        return issued.plaintext, issued.record.token_prefix
    finally:
        await conn.close()


def verify_mcp_connection(
    *,
    base_url: str,
    mcp_url: str,
    token: str,
    timeout_s: float = 5.0,
) -> tuple[bool, str]:
    """Verify ``/healthz`` and an authenticated MCP JSON-RPC ``initialize`` handshake."""
    try:
        h_status, _ = _http_json(f"{base_url}/healthz", timeout_s=timeout_s)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return False, f"Server unreachable at {base_url}/healthz: {exc}"
    if h_status != 200:
        return False, f"Unexpected HTTP {h_status} from {base_url}/healthz"

    init_body = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "ors-setup-agent", "version": "1.0.0"},
        },
    }
    try:
        m_status, m_raw = _http_json(
            mcp_url,
            method="POST",
            body=init_body,
            headers={
                "Accept": "application/json, text/event-stream",
                "Authorization": f"Bearer {token}",
            },
            timeout_s=timeout_s,
        )
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return False, f"MCP initialize failed at {mcp_url}: {exc}"

    if m_status != 200:
        return False, f"MCP initialize returned HTTP {m_status}"
    if '"error"' in m_raw and '"result"' not in m_raw:
        return False, f"MCP initialize returned an error payload from {mcp_url}"
    return True, "Verified /healthz and MCP initialize handshake"


def run_setup_agent(
    args: argparse.Namespace,
    *,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
) -> int:
    """CLI handler for ``ors setup-agent``."""
    out = sys.stdout if stdout is None else stdout
    err = sys.stderr if stderr is None else stderr

    if getattr(args, "list_clients", False):
        items = [
            {
                "client": spec.id,
                "display_name": spec.display_name,
                "format": spec.fmt,
                "default_config_path": str(resolve_default_config_path(spec.id)),
            }
            for spec in CLIENT_SPECS.values()
        ]
        if getattr(args, "json_output", False):
            out.write(json.dumps({"clients": items}, indent=2) + "\n")
        else:
            out.write("Supported AI coding harnesses:\n")
            for item in items:
                out.write(
                    f"  {item['client']:<16} {item['display_name']:<18} {item['default_config_path']}\n"
                )
        out.flush()
        return EXIT_OK

    client = getattr(args, "client", None)
    if not client or client not in CLIENT_SPECS:
        print(
            f"ors setup-agent: choose a client from: {', '.join(SUPPORTED_CLIENTS)} (or pass --list)",
            file=err,
        )
        return EXIT_CONFIG_ERROR

    server_name = str(getattr(args, "server_name", DEFAULT_SERVER_NAME)).strip()
    if not _SERVER_NAME_RE.match(server_name):
        print(
            f"ors setup-agent: invalid --server-name {server_name!r} "
            "(must match ^[a-z0-9][a-z0-9_-]{0,31}$)",
            file=err,
        )
        return EXIT_CONFIG_ERROR

    if getattr(args, "data_dir", None):
        os.environ["ORS_DATA_DIR"] = str(args.data_dir)

    try:
        env_cfg = EnvConfig.from_env()
    except ValueError as exc:
        print(f"ors setup-agent: configuration error: {exc}", file=err)
        return EXIT_CONFIG_ERROR

    try:
        base_url, mcp_url = normalize_urls(getattr(args, "url", None), env_cfg)
    except ValueError as exc:
        print(f"ors setup-agent: {exc}", file=err)
        return EXIT_CONFIG_ERROR

    role_slug = str(getattr(args, "role", DEFAULT_ROLE))
    machine_slug = str(getattr(args, "machine", DEFAULT_MACHINE))
    label = str(getattr(args, "label", None) or f"setup-agent:{client}")[:64]
    dry_run = bool(getattr(args, "dry_run", False))
    print_only = bool(getattr(args, "print_only", False))
    no_backup = bool(getattr(args, "no_backup", False))
    verify = bool(getattr(args, "verify", False))
    json_output = bool(getattr(args, "json_output", False))

    config_path = (
        Path(str(args.config_path)).expanduser()
        if getattr(args, "config_path", None)
        else resolve_default_config_path(client)
    )

    existing_text: str | None = None
    if config_path.is_file():
        try:
            existing_text = config_path.read_text(encoding="utf-8")
        except OSError as exc:
            print(f"ors setup-agent: could not read {config_path}: {exc}", file=err)
            return EXIT_ERROR

    # Print-only mode renders a snippet without minting or modifying files.
    if print_only:
        explicit_tok = getattr(args, "token", None) or (
            os.environ.get("ORS_TOKEN", "").strip() if getattr(args, "use_env_token", False) else ""
        )
        tok = explicit_tok or TOKEN_PLACEHOLDER
        try:
            rendered = render_config_text(
                None,
                client=client,
                server_name=server_name,
                mcp_url=mcp_url,
                token=tok,
            )
        except (ValueError, json.JSONDecodeError, tomllib.TOMLDecodeError) as exc:
            print(f"ors setup-agent: failed to render snippet: {exc}", file=err)
            return EXIT_ERROR
        out.write(rendered)
        out.flush()
        return EXIT_OK

    # Dry-run validates existing config and prints redacted preview without touching DB or disk.
    if dry_run:
        try:
            rendered = render_config_text(
                existing_text,
                client=client,
                server_name=server_name,
                mcp_url=mcp_url,
                token=REDACTED_TOKEN,
            )
        except (ValueError, json.JSONDecodeError, tomllib.TOMLDecodeError) as exc:
            print(f"ors setup-agent: existing config is invalid ({config_path}): {exc}", file=err)
            return EXIT_ERROR
        if json_output:
            out.write(
                json.dumps(
                    {
                        "client": client,
                        "config_path": str(config_path),
                        "backup_path": None,
                        "mcp_url": mcp_url,
                        "role": role_slug,
                        "machine": machine_slug,
                        "token_prefix": None,
                        "token_source": "redacted",
                        "dry_run": True,
                        "verified": None,
                        "needs_restart": False,
                    },
                    indent=2,
                )
                + "\n"
            )
        else:
            out.write(f"[dry-run] Would update {config_path} for {client} ({mcp_url}):\n")
            out.write(rendered)
        out.flush()
        return EXIT_OK

    # Validate existing config before minting any token so bad configs never leak orphaned tokens.
    try:
        render_config_text(
            existing_text,
            client=client,
            server_name=server_name,
            mcp_url=mcp_url,
            token=REDACTED_TOKEN,
        )
    except (ValueError, json.JSONDecodeError, tomllib.TOMLDecodeError) as exc:
        print(
            f"ors setup-agent: refusing to modify invalid config {config_path}: {exc}",
            file=err,
        )
        return EXIT_ERROR

    # Resolve or mint bearer token.
    raw_flag_token = (getattr(args, "token", None) or "").strip()
    use_env_token = bool(getattr(args, "use_env_token", False))
    token: str
    token_prefix: str
    token_source: str
    needs_restart = False

    if raw_flag_token:
        token = raw_flag_token
        token_prefix = token[:12]
        token_source = "flag"
    elif use_env_token:
        env_tok = os.environ.get("ORS_TOKEN", "").strip()
        if not env_tok:
            print(
                "ors setup-agent: --use-env-token was set, but ORS_TOKEN is empty or unset.",
                file=err,
            )
            return EXIT_CONFIG_ERROR
        token = env_tok
        token_prefix = token[:12]
        token_source = "env"
    elif _is_loopback_url(base_url):
        live_tok, live_prefix, live_status = _try_mint_via_live_api(
            base_url=base_url,
            machine_slug=machine_slug,
            role_slug=role_slug,
            label=label,
        )
        if live_tok is not None and live_prefix is not None:
            token = live_tok
            token_prefix = live_prefix
            token_source = "live_api"
        elif live_status in {"unreachable", "auth_required"}:
            token, token_prefix = asyncio.run(
                _mint_token_in_db(
                    env_cfg,
                    machine_slug=machine_slug,
                    role_slug=role_slug,
                    label=label,
                )
            )
            token_source = "local_db"
            needs_restart = live_status == "auth_required"
        else:
            print(f"ors setup-agent: {live_status}", file=err)
            return EXIT_ERROR
    else:
        print(
            f"ors setup-agent: {base_url} is not a local loopback URL, so a token is required.\n"
            f"Generate a role token at {base_url}/snippets and re-run with --token <TOKEN> "
            "or set ORS_TOKEN and pass --use-env-token.",
            file=err,
        )
        return EXIT_CONFIG_ERROR

    updated_text = render_config_text(
        existing_text,
        client=client,
        server_name=server_name,
        mcp_url=mcp_url,
        token=token,
    )
    backup_path = _atomic_write_private(config_path, updated_text, backup=not no_backup)

    verified: bool | None = None
    verify_message = ""
    if verify:
        verified, verify_message = verify_mcp_connection(
            base_url=base_url,
            mcp_url=mcp_url,
            token=token,
        )

    result_payload = {
        "client": client,
        "config_path": str(config_path),
        "backup_path": str(backup_path) if backup_path is not None else None,
        "mcp_url": mcp_url,
        "role": role_slug,
        "machine": machine_slug,
        "token_prefix": token_prefix,
        "token_source": token_source,
        "dry_run": False,
        "verified": verified,
        "needs_restart": needs_restart,
    }

    if json_output:
        out.write(json.dumps(result_payload, indent=2) + "\n")
    else:
        out.write(f"Configured {CLIENT_SPECS[client].display_name} ({client})\n")
        out.write(f"  Config file : {config_path}\n")
        if backup_path is not None:
            out.write(f"  Backup      : {backup_path}\n")
        out.write(f"  MCP URL     : {mcp_url}\n")
        out.write(f"  Role        : {machine_slug}/{role_slug}\n")
        out.write(f"  Token       : {token_prefix}... (source: {token_source})\n")
        if needs_restart:
            out.write(
                "  Note        : Restart OpenResearchStudio so the running server loads the new token.\n"
            )
        if verify:
            tag = "OK" if verified else "FAIL"
            out.write(f"  Verify      : [{tag}] {verify_message}\n")
        out.write("  Next step   : Reload MCP servers or restart your coding harness.\n")
    out.flush()

    if verify and not verified:
        return EXIT_ERROR
    return EXIT_OK


__all__ = [
    "CLIENT_SPECS",
    "ROLE_CHOICES",
    "SUPPORTED_CLIENTS",
    "merge_codex_toml",
    "merge_json_config",
    "normalize_urls",
    "render_config_text",
    "resolve_default_config_path",
    "run_setup_agent",
    "verify_mcp_connection",
]
