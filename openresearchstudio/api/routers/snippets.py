"""Client Config Snippets router (`docs/API_SPEC.md` §14)."""

from __future__ import annotations

import json
import re
import socket
from datetime import UTC, datetime
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Request
from pydantic import BaseModel

from openresearchstudio.api.deps import AdminAuthDep, get_db_conn
from openresearchstudio.api.errors import ApiError
from openresearchstudio.db.repositories import (
    AgentRepository,
    ClientTokenRepository,
    MachineRepository,
)
from openresearchstudio.http.security import (
    detect_interface_ips,
    detect_lan_hosts,
    extract_host_parts,
    is_loopback_host,
    is_tailscale_ip,
)

router = APIRouter(prefix="/agents", tags=["snippets"])

TOKEN_PLACEHOLDER = "<YOUR_ORS_TOKEN>"
_SERVER_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")


class CandidateBaseUrlDTO(BaseModel):
    label: str
    url: str
    kind: Literal["tailscale", "lan_ip", "mdns", "loopback", "https"]


class ClientSnippetDTO(BaseModel):
    id: str
    client: str
    variant: str
    title: str
    file_path_hint: str
    language: Literal["json", "bash", "toml"]
    content: str
    notes: str | None = None


class AgentSnippetsResponseDTO(BaseModel):
    agent_id: str
    agent_slug: str
    agent_display_name: str
    machine_id: str
    machine_slug: str
    machine_display_name: str
    client_type: str
    base_url: str
    endpoint_url: str
    explicit_endpoint_url: str
    sse_endpoint_url: str
    route_style: Literal["unified", "explicit"]
    token_placeholder: str
    active_token_prefix: str | None = None
    candidate_base_urls: list[CandidateBaseUrlDTO]
    snippets: list[ClientSnippetDTO]


def _validate_base_url(raw_url: str) -> str:
    cleaned = raw_url.strip()
    if not (cleaned.startswith("http://") or cleaned.startswith("https://")):
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            "base_url must start with http:// or https://",
            details={"field": "base_url"},
        )
    parts = urlsplit(cleaned)
    if not parts.netloc:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            "base_url must include a host",
            details={"field": "base_url"},
        )
    if parts.query or parts.fragment:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            "base_url must not contain query parameters or fragments",
            details={"field": "base_url"},
        )
    return cleaned.rstrip("/")


_is_tailscale_ip = is_tailscale_ip
_detect_interface_ips = detect_interface_ips


def _discover_candidate_base_urls(request: Request) -> list[CandidateBaseUrlDTO]:
    bind_port = int(getattr(request.app.state, "bind_port", 8790))
    raw_scheme = str(getattr(request.app.state, "effective_scheme", "http"))
    scheme = "https" if raw_scheme == "https" else "http"

    candidates: list[CandidateBaseUrlDTO] = []
    seen_urls: set[str] = set()

    def _append(label: str, url: str, kind: Literal["tailscale", "lan_ip", "mdns", "loopback", "https"]) -> None:
        norm = url.rstrip("/")
        if norm in seen_urls:
            return
        seen_urls.add(norm)
        candidates.append(CandidateBaseUrlDTO(label=label, url=norm, kind=kind))

    # 1. Incoming request Host header first (e.g. Tailscale URL when accessed remotely)
    host_parts = extract_host_parts(request.headers.get("host"))
    if host_parts is not None:
        req_hostname, req_full_host = host_parts
        if req_hostname not in {"0.0.0.0", "::", "*"}:
            url_host = req_full_host
            if ":" not in req_full_host.removeprefix("[").split("]")[-1] and (
                req_full_host.startswith("[") and req_full_host.endswith("]") or ":" not in req_full_host
            ):
                host_fmt = f"[{req_hostname}]" if ":" in req_hostname else req_hostname
                url_host = f"{host_fmt}:{bind_port}"
            req_url = f"{scheme}://{url_host}"
            if _is_tailscale_ip(req_hostname):
                _append("Tailscale IP", req_url, "tailscale")
            elif req_hostname in {"127.0.0.1", "localhost", "::1"}:
                _append("Localhost", req_url, "loopback")
            else:
                _append("Current Host", req_url, "lan_ip")

    # 2. Tailscale & LAN interface IPs
    tailscale_ips, lan_ips = _detect_interface_ips()
    for ip_str in tailscale_ips:
        host_fmt = f"[{ip_str}]" if ":" in ip_str else ip_str
        _append("Tailscale IP", f"{scheme}://{host_fmt}:{bind_port}", "tailscale")

    for ip_str in lan_ips:
        host_fmt = f"[{ip_str}]" if ":" in ip_str else ip_str
        _append("LAN IP", f"{scheme}://{host_fmt}:{bind_port}", "lan_ip")

    # 3. mDNS (.local)
    mdns_host: str | None = None
    for host in detect_lan_hosts():
        if host.endswith(".local"):
            mdns_host = host
            break
    if mdns_host is None:
        try:
            hostname = socket.gethostname().strip()
        except OSError:
            hostname = ""
        if hostname and "." not in hostname:
            mdns_host = f"{hostname.lower()}.local"
    if mdns_host is not None:
        _append("mDNS (.local)", f"{scheme}://{mdns_host}:{bind_port}", "mdns")

    # 4. Loopback fallback
    _append("Localhost", f"{scheme}://127.0.0.1:{bind_port}", "loopback")
    return candidates


def _is_token_active(revoked_at: str | None, expires_at: str | None) -> bool:
    if revoked_at is not None:
        return False
    if expires_at is None:
        return True
    try:
        exp_dt = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
        return exp_dt > datetime.now(UTC)
    except ValueError:
        return False


def _render_snippets(
    *,
    endpoint_url: str,
    server_name: str,
) -> list[ClientSnippetDTO]:
    toml_key = server_name.replace("-", "_")

    cursor_json = json.dumps(
        {
            "mcpServers": {
                server_name: {
                    "url": endpoint_url,
                    "headers": {
                        "Authorization": f"Bearer {TOKEN_PLACEHOLDER}",
                    },
                }
            }
        },
        indent=2,
    )

    claude_code_cmd = (
        f"claude mcp add --transport http {server_name} {endpoint_url} "
        f'--header "Authorization: Bearer {TOKEN_PLACEHOLDER}"'
    )

    claude_desktop_remote = json.dumps(
        {
            "mcpServers": {
                server_name: {
                    "url": endpoint_url,
                    "headers": {
                        "Authorization": f"Bearer {TOKEN_PLACEHOLDER}",
                    },
                }
            }
        },
        indent=2,
    )

    claude_desktop_stdio = json.dumps(
        {
            "mcpServers": {
                server_name: {
                    "command": "openresearchstudio",
                    "args": ["connect", "--url", endpoint_url],
                    "env": {"ORS_TOKEN": TOKEN_PLACEHOLDER},
                }
            }
        },
        indent=2,
    )

    claude_desktop_uvx = json.dumps(
        {
            "mcpServers": {
                server_name: {
                    "command": "uvx",
                    "args": ["mcp-proxy", "--transport", "streamablehttp", endpoint_url],
                    "env": {"API_ACCESS_TOKEN": TOKEN_PLACEHOLDER},
                }
            }
        },
        indent=2,
    )

    codex_toml = (
        f"[mcp_servers.{toml_key}]\n"
        f'url = "{endpoint_url}"\n'
        f'bearer_token_env_var = "ORS_TOKEN"\n\n'
        f'# Set ORS_TOKEN="{TOKEN_PLACEHOLDER}" in your shell profile,\n'
        f"# or use inline headers instead of bearer_token_env_var:\n"
        f"# [mcp_servers.{toml_key}.http_headers]\n"
        f'# Authorization = "Bearer {TOKEN_PLACEHOLDER}"\n'
    )

    opencode_json = json.dumps(
        {
            "$schema": "https://opencode.ai/config.json",
            "mcp": {
                server_name: {
                    "type": "remote",
                    "url": endpoint_url,
                    "headers": {
                        "Authorization": f"Bearer {TOKEN_PLACEHOLDER}",
                    },
                    "enabled": True,
                }
            },
        },
        indent=2,
    )

    curl_cmd = (
        f'curl -sS -X POST "{endpoint_url}" \\\n'
        f'  -H "Content-Type: application/json" \\\n'
        f'  -H "Accept: application/json, text/event-stream" \\\n'
        f'  -H "Authorization: Bearer {TOKEN_PLACEHOLDER}" \\\n'
        '  -d \'{"jsonrpc":"2.0","id":1,"method":"initialize",'
        '"params":{"protocolVersion":"2025-11-25","capabilities":{},'
        '"clientInfo":{"name":"curl-verify","version":"1.0.0"}}}\''
    )

    return [
        ClientSnippetDTO(
            id="cursor",
            client="cursor",
            variant="remote_http",
            title="Cursor",
            file_path_hint="~/.cursor/mcp.json or .cursor/mcp.json",
            language="json",
            content=cursor_json,
        ),
        ClientSnippetDTO(
            id="claude_code",
            client="claude_code",
            variant="cli",
            title="Claude Code CLI",
            file_path_hint="Run in terminal (stores in ~/.claude.json)",
            language="bash",
            content=claude_code_cmd,
        ),
        ClientSnippetDTO(
            id="claude_desktop_remote",
            client="claude_desktop",
            variant="remote_http",
            title="Claude Desktop (Remote HTTP)",
            file_path_hint=(
                "~/Library/Application Support/Claude/claude_desktop_config.json (macOS) · "
                "%APPDATA%\\Claude\\claude_desktop_config.json (Windows)"
            ),
            language="json",
            content=claude_desktop_remote,
        ),
        ClientSnippetDTO(
            id="claude_desktop_stdio",
            client="claude_desktop",
            variant="stdio_connect",
            title="Claude Desktop (Stdio via openresearchstudio connect)",
            file_path_hint="claude_desktop_config.json",
            language="json",
            content=claude_desktop_stdio,
            notes="Pass ORS_TOKEN via env rather than --token in args so it never appears in ps.",
        ),
        ClientSnippetDTO(
            id="claude_desktop_uvx_proxy",
            client="claude_desktop",
            variant="stdio_uvx_proxy",
            title="Claude Desktop (Stdio Fallback via uvx mcp-proxy)",
            file_path_hint="claude_desktop_config.json (zero-install client machine fallback)",
            language="json",
            content=claude_desktop_uvx,
        ),
        ClientSnippetDTO(
            id="codex",
            client="codex",
            variant="toml",
            title="Codex CLI",
            file_path_hint="~/.codex/config.toml",
            language="toml",
            content=codex_toml,
        ),
        ClientSnippetDTO(
            id="opencode",
            client="opencode",
            variant="json",
            title="OpenCode",
            file_path_hint="opencode.json or ~/.config/opencode/opencode.json",
            language="json",
            content=opencode_json,
        ),
        ClientSnippetDTO(
            id="curl",
            client="curl",
            variant="smoke_test",
            title="Verify Smoke Test (curl)",
            file_path_hint="Run in terminal to verify token & trigger live connection pulse",
            language="bash",
            content=curl_cmd,
        ),
    ]


@router.get("/{agent_id}/snippets", response_model=AgentSnippetsResponseDTO)
async def get_agent_snippets(
    request: Request,
    agent_id: str,
    _admin: AdminAuthDep,
    base_url: str | None = None,
    route_style: Literal["unified", "explicit"] = "unified",
    server_name: str = "openresearchstudio",
) -> AgentSnippetsResponseDTO:
    """Render client config templates with `<YOUR_ORS_TOKEN>` placeholder."""
    if not _SERVER_NAME_RE.match(server_name):
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"server_name must match ^[a-z0-9][a-z0-9_-]{{0,31}}$: {server_name!r}",
            details={"field": "server_name"},
        )

    conn = get_db_conn(request)
    agent = await AgentRepository(conn).get_by_id(agent_id)
    if agent is None:
        raise ApiError(404, "NOT_FOUND", f"Agent {agent_id!r} not found")
    machine = await MachineRepository(conn).get_by_id(agent.machine_id)
    if machine is None:
        raise ApiError(404, "NOT_FOUND", f"Machine {agent.machine_id!r} not found")

    candidates = _discover_candidate_base_urls(request)
    effective_bind_host = str(getattr(request.app.state, "bind_host", "127.0.0.1"))
    effective_lan = not is_loopback_host(effective_bind_host)

    if base_url is not None:
        resolved_base_url = _validate_base_url(base_url)
    elif effective_lan and candidates:
        lan_or_mdns = [c for c in candidates if c.kind in ("tailscale", "lan_ip", "mdns")]
        resolved_base_url = (lan_or_mdns[0] if lan_or_mdns else candidates[0]).url
    else:
        bind_port = int(getattr(request.app.state, "bind_port", 8790))
        raw_scheme = str(getattr(request.app.state, "effective_scheme", "http"))
        scheme = "https" if raw_scheme == "https" else "http"
        resolved_base_url = f"{scheme}://127.0.0.1:{bind_port}"

    explicit_endpoint_url = f"{resolved_base_url}/p/{machine.slug}/{agent.slug}/mcp"
    unified_endpoint_url = f"{resolved_base_url}/mcp"
    endpoint_url = explicit_endpoint_url if route_style == "explicit" else unified_endpoint_url
    sse_endpoint_url = f"{resolved_base_url}/sse"

    tokens = await ClientTokenRepository(conn).list_by_agent(agent.id)
    active_prefix: str | None = None
    for tok in tokens:
        if _is_token_active(tok.revoked_at, tok.expires_at):
            active_prefix = tok.token_prefix
            break

    snippets = _render_snippets(
        endpoint_url=endpoint_url,
        server_name=server_name,
    )

    return AgentSnippetsResponseDTO(
        agent_id=agent.id,
        agent_slug=agent.slug,
        agent_display_name=agent.display_name,
        machine_id=machine.id,
        machine_slug=machine.slug,
        machine_display_name=machine.display_name,
        client_type=agent.client_type.value,
        base_url=resolved_base_url,
        endpoint_url=endpoint_url,
        explicit_endpoint_url=explicit_endpoint_url,
        sse_endpoint_url=sse_endpoint_url,
        route_style=route_style,
        token_placeholder=TOKEN_PLACEHOLDER,
        active_token_prefix=active_prefix,
        candidate_base_urls=candidates,
        snippets=snippets,
    )
