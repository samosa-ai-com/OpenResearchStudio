"""Context-aware, just-in-time error guidance middleware for OpenResearchStudio MCP tools.

Instead of bloating upfront tool descriptions or `InitializeResult.instructions` with
per-tool edge-case recipes, this middleware intercepts MCP tool failures (`AuthorizationError`,
`NotFoundError`, `DisabledError`, `ValidationError`, `ToolError`, and upstream `ToolResult`
with `is_error=True`), inspects the caller's role/machine/clearance/discovery mode/OS hints,
and appends concrete, RBAC- and PHI-safe recovery instructions (`Next step: ...`).
"""

from __future__ import annotations

import asyncio
import difflib
import os
import re
from collections.abc import Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import mcp.types as mt
from fastmcp.exceptions import (
    AuthorizationError,
    DisabledError,
    NotFoundError,
    ToolError,
    ValidationError,
)
from fastmcp.server.auth import AccessToken
from fastmcp.server.dependencies import get_access_token, get_http_headers, get_http_request
from fastmcp.server.middleware import CallNext, Middleware, MiddlewareContext
from fastmcp.tools.base import ToolResult
from pydantic import ValidationError as PydanticValidationError

from openresearchstudio.engine.auth_middleware import extract_client_token_from_headers
from openresearchstudio.engine.namespace import ToolNameAliasTable, parse_namespaced_name
from openresearchstudio.http.security import is_loopback_host
from openresearchstudio.studio.path_security import PathAccessError, resolve_within_root

_GUIDED_ATTR = "_ors_guided"
_NEXT_STEP_MARKER = "\nNext step:"

FIGURE_EXTENSIONS: frozenset[str] = frozenset(
    {".png", ".jpg", ".jpeg", ".svg", ".pdf", ".eps", ".tif", ".tiff", ".webp", ".gif", ".bmp"}
)

_WIN_ABS_RE = re.compile(r"^[A-Za-z]:[\\/]")
_MAC_PATH_RE = re.compile(r"(?:^|[\s'\"])(/Users/[^/\s'\"]+)")
_WIN_PATH_RE = re.compile(r"(?:^|[\s'\"])([A-Za-z]:[\\/])")
_FETCH_BLOCK_RE = re.compile(
    r"\b(?:http\s+)?(?:401|403|429)\b|captcha|cloudflare|verify you are human|paywall",
    re.IGNORECASE,
)
_FETCH_404_RE = re.compile(r"\b(?:http\s+)?404\b|not found", re.IGNORECASE)

_PROJECT_REL_PATH_ARGS: dict[str, tuple[str, ...]] = {
    "studio__read_artifact": ("rel_path", "path", "relative_path"),
    "studio__write_project_file": ("rel_path", "path"),
    "studio__register_figure": ("rel_path",),
    "studio__scan_phi": ("rel_path",),
    "studio__compile_manuscript": ("tex_rel_path", "source_rel_path", "bib_rel_path"),
    "studio__manage_papers": ("rel_path",),
    "studio__link_workspace_artifact": ("rel_path",),
    "studio__workspace_git_ops": ("rel_path", "from_path", "to_path"),
    "studio__commit_analysis_run": ("script_rel_path",),
}

_HOST_ABS_PATH_ARGS: dict[str, tuple[str, ...]] = {
    "studio__link_local_dataset": ("local_path",),
    "studio__link_workspace_artifact": ("external_path",),
}

_ENUM_TIPS: dict[tuple[str, str], str] = {
    ("purpose", "methods"): "Use 'protocol-advisory' for methods/protocol references or 'core-cited' for cited papers.",
    ("purpose", "method"): "Use 'protocol-advisory' for methods/protocol references or 'core-cited' for cited papers.",
    ("purpose", "baseline"): "Use 'core-cited' or 'protocol-advisory' for baseline papers.",
    ("purpose", "validation"): "Use 'core-cited' or 'protocol-advisory' for validation papers.",
    ("severity", "critical"): "Use 'blocker' instead of 'critical'.",
    ("artifact_kind", "tex"): "Use 'text' for Markdown/LaTeX/code files.",
    ("artifact_kind", "markdown"): "Use 'text' for Markdown/LaTeX/code files.",
    ("category", "finding"): "Use 'lessons_learned' for findings, pitfalls, or verification notes.",
    ("category", "verification"): "Use 'lessons_learned' for verification notes.",
    ("category", "data_hygiene"): "Use 'lessons_learned' for data hygiene caveats.",
    ("category", "decision"): "Use 'study_summaries' or 'lessons_learned'.",
    ("status", "completed"): "Use 'done' instead of 'completed'.",
}

_SKIP_SCAN_DIRS = frozenset({".git", "node_modules", "__pycache__", ".venv", "venv"})
_LOCAL_CLEARANCES = frozenset({"local-only", "hipaa-baa-verified"})
_DENY_REASONS = frozenset(
    {
        "denied_by_machine",
        "denied_by_agent",
        "denied_by_machine_and_agent",
        "server_disabled",
        "machine_disabled",
        "agent_disabled",
    }
)


def is_abs_like(raw: str) -> bool:
    """Return True if `raw` looks like a POSIX, tilde, UNC, or Windows drive-absolute path."""
    s = raw.strip()
    return (
        s.startswith("/")
        or s.startswith("~")
        or s.startswith("\\\\")
        or bool(_WIN_ABS_RE.match(s))
    )


def is_non_posix_abs_on_posix(raw: str) -> bool:
    """Return True when a Windows drive or UNC path is passed on a POSIX host."""
    if os.name == "nt":
        return False
    s = raw.strip()
    return s.startswith("\\\\") or bool(_WIN_ABS_RE.match(s))


def _is_data_rel(rel_posix: str) -> bool:
    low = rel_posix.replace("\\", "/").strip("/").lower()
    return low == "data" or low.startswith("data/")


@dataclass(frozen=True, slots=True)
class CallerProfile:
    """Resolved identity and environment context for the active MCP tool call."""

    authenticated: bool = False
    agent_slug: str = "unknown"
    machine_slug: str = "unknown"
    machine_id: str | None = None
    is_remote: bool = False
    clearance: str = "cloud"
    discovery_mode: str = "direct"
    client_os_hint: str | None = None
    principal: Any | None = field(default=None, repr=False)


def _has_active_http_request() -> bool:
    try:
        get_http_request()
        return True
    except RuntimeError:
        return False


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


def _current_user_agent() -> str:
    try:
        headers = get_http_headers(include_all=True)
    except Exception:
        return ""
    if not headers:
        return ""
    for k, v in headers.items():
        if str(k).lower() == "user-agent":
            return str(v or "")
    return ""


def _infer_os_hint(user_agent: str, arguments: Mapping[str, Any] | None) -> str | None:
    if arguments:
        for v in arguments.values():
            if not isinstance(v, str):
                continue
            if _WIN_PATH_RE.search(v):
                return "windows"
            if _MAC_PATH_RE.search(v):
                return "macos"
    ua = user_agent.lower()
    if "windows" in ua or "win32" in ua or "win64" in ua:
        return "windows"
    if "macintosh" in ua or "darwin" in ua or "mac os" in ua:
        return "macos"
    if "linux" in ua:
        return "linux"
    return None


def _mark_guided(exc: BaseException) -> None:
    with suppress(Exception):
        setattr(exc, _GUIDED_ATTR, True)


def _append_next_step(base_msg: str, tip: str) -> str:
    clean_base = base_msg.rstrip()
    clean_tip = tip.strip()
    if not clean_tip:
        return clean_base
    if _NEXT_STEP_MARKER in clean_base:
        return clean_base
    return f"{clean_base}{_NEXT_STEP_MARKER} {clean_tip}"


def _scrub(redactor: Any | None, text: str) -> str:
    if redactor is None or not text:
        return text
    with suppress(Exception):
        return str(redactor.scrub_str(text))
    return text


async def detect_caller_profile(
    *,
    policy_engine: Any = None,
    db_conn: Any = None,
    arguments: Mapping[str, Any] | None = None,
) -> CallerProfile:
    """Resolve caller authentication, role, remoteness, clearance, discovery mode, and OS hint."""
    principal: Any | None = None
    authenticated = False

    token: AccessToken | None = None
    with suppress(Exception):
        token = get_access_token()
    if token is not None:
        principal = token.claims.get("principal")
        if principal is not None:
            authenticated = True

    if principal is None and policy_engine is not None:
        headers: dict[str, str] = {}
        with suppress(Exception):
            headers = dict(get_http_headers(include_all=True) or {})
        raw_token = extract_client_token_from_headers(headers) if headers else None
        if raw_token:
            with suppress(Exception):
                res = policy_engine.authenticate_token(
                    raw_token,
                    client_ip=_current_client_ip(),
                )
                if getattr(res, "authenticated", False):
                    principal = getattr(res, "principal", None)
                    authenticated = principal is not None

    if principal is None:
        # Standalone `build_studio_mcp_server(ctx)` callers may set `_SIMULATED_PRINCIPAL`.
        with suppress(Exception):
            from openresearchstudio.mcp_server.studio_provider import _SIMULATED_PRINCIPAL

            sim = _SIMULATED_PRINCIPAL.get()
            if sim is not None:
                principal = sim
                authenticated = True

    ua = _current_user_agent()
    os_hint = _infer_os_hint(ua, arguments)

    if principal is None:
        # Only default to standalone local lead-researcher when NO HTTP request is active;
        # if an HTTP request IS active (even with request.client is None), fail closed!
        if not _has_active_http_request():
            return CallerProfile(
                authenticated=True,
                agent_slug="lead-researcher",
                machine_slug="local",
                machine_id=None,
                is_remote=False,
                clearance="local-only",
                discovery_mode="direct",
                client_os_hint=os_hint,
                principal=None,
            )
        return CallerProfile(
            authenticated=False,
            agent_slug="unknown",
            machine_slug="remote",
            machine_id=None,
            is_remote=True,
            clearance="cloud",
            discovery_mode="direct",
            client_os_hint=os_hint,
            principal=None,
        )

    agent_slug = str(getattr(principal, "agent_slug", "unknown") or "unknown")
    machine_slug = str(getattr(principal, "machine_slug", "unknown") or "unknown")
    machine_id_raw = getattr(principal, "machine_id", None)
    machine_id = str(machine_id_raw) if machine_id_raw else None
    client_ip = _current_client_ip()
    is_remote = machine_slug != "local" or (
        client_ip is not None and not is_loopback_host(client_ip)
    )
    raw_mode = getattr(principal, "discovery_mode", "direct")
    discovery_mode = str(getattr(raw_mode, "value", raw_mode) or "direct")

    clearance = "cloud"
    db_clearance: str | None = None
    if db_conn is not None and machine_id:
        with suppress(Exception):
            cur = await db_conn.execute(
                "SELECT clearance_tier FROM machines WHERE id = ?",
                (machine_id,),
            )
            mrow = await cur.fetchone()
            await cur.close()
            if mrow and mrow["clearance_tier"]:
                db_clearance = str(mrow["clearance_tier"])
    if db_clearance:
        clearance = db_clearance
    elif machine_slug.lower().startswith(("local-phi", "baa-")):
        clearance = "local-only"

    return CallerProfile(
        authenticated=authenticated,
        agent_slug=agent_slug,
        machine_slug=machine_slug,
        machine_id=machine_id,
        is_remote=is_remote,
        clearance=clearance,
        discovery_mode=discovery_mode,
        client_os_hint=os_hint,
        principal=principal,
    )


def _strip_host_prefix_if_inside_root(raw_path: str, project_root: Path) -> str | None:
    """Return a clean project-relative POSIX path if `raw_path` points inside `project_root`."""
    try:
        resolved_root = project_root.expanduser().resolve()
        candidate = Path(raw_path.strip()).expanduser().resolve()
        if candidate != resolved_root and candidate.is_relative_to(resolved_root):
            return candidate.relative_to(resolved_root).as_posix()
    except Exception:
        return None
    return None


def _suggest_similar_project_files(
    project_root: Path,
    raw_path: str,
    *,
    clearance: str,
    max_scan: int = 400,
    max_dirs: int = 200,
    limit: int = 5,
    extensions: frozenset[str] | None = None,
) -> list[str]:
    """Bounded, symlink-safe, PHI-safe search for close existing paths inside `project_root`."""
    root_resolved = project_root.resolve()
    if not root_resolved.is_dir():
        return []
    is_local = clearance in _LOCAL_CLEARANCES
    needle = raw_path.replace("\\", "/").strip().lstrip("./")
    needle_name = Path(needle).name.lower() if needle else ""

    exact_names: list[str] = []
    all_rels: list[str] = []
    files_scanned = 0
    dirs_scanned = 0
    for dirpath, dirnames, filenames in os.walk(root_resolved, followlinks=False):
        dirs_scanned += 1
        if dirs_scanned > max_dirs:
            break
        rel_dir = Path(dirpath).resolve().relative_to(root_resolved)
        parts = rel_dir.parts
        dirnames[:] = [
            d
            for d in sorted(dirnames)
            if d not in _SKIP_SCAN_DIRS
            and not (not is_local and len(parts) == 0 and d.lower() == "data")
            and not (Path(dirpath) / d).is_symlink()
        ]
        for fname in filenames:
            files_scanned += 1
            if files_scanned > max_scan:
                break
            fpath = Path(dirpath) / fname
            rel_posix = (rel_dir / fname).as_posix() if parts else fname
            if not is_local and _is_data_rel(rel_posix):
                continue
            if fpath.is_symlink():
                try:
                    resolved = fpath.resolve()
                    if not resolved.is_relative_to(root_resolved):
                        continue
                    resolved_rel = resolved.relative_to(root_resolved).as_posix()
                    if not is_local and _is_data_rel(resolved_rel):
                        continue
                except Exception:
                    continue
            if extensions is not None and fpath.suffix.lower() not in extensions:
                continue
            all_rels.append(rel_posix)
            if needle_name and fname.lower() == needle_name:
                exact_names.append(rel_posix)
        if files_scanned > max_scan:
            break

    suggestions: list[str] = []
    for item in exact_names:
        if item not in suggestions:
            suggestions.append(item)
            if len(suggestions) >= limit:
                return suggestions
    if needle and all_rels:
        for match in difflib.get_close_matches(needle, all_rels, n=limit, cutoff=0.45):
            if match not in suggestions:
                suggestions.append(match)
                if len(suggestions) >= limit:
                    return suggestions
    if needle_name and all_rels:
        by_base: dict[str, list[str]] = {}
        for rel in all_rels:
            by_base.setdefault(Path(rel).name.lower(), []).append(rel)
        for base_match in difflib.get_close_matches(needle_name, list(by_base.keys()), n=limit, cutoff=0.55):
            for rel in by_base[base_match]:
                if rel not in suggestions:
                    suggestions.append(rel)
                    if len(suggestions) >= limit:
                        return suggestions
    return suggestions


def _sample_directory_entries(
    target_dir: Path,
    project_root: Path,
    *,
    clearance: str,
    limit: int = 8,
) -> list[str]:
    """Return up to `limit` safe child entries inside `target_dir` (never leaking restricted `data/`)."""
    root_resolved = project_root.resolve()
    try:
        resolved_dir = target_dir.resolve()
        if not resolved_dir.is_relative_to(root_resolved):
            return []
        rel_dir = "" if resolved_dir == root_resolved else resolved_dir.relative_to(root_resolved).as_posix()
    except Exception:
        return []

    is_local = clearance in _LOCAL_CLEARANCES
    if not is_local and _is_data_rel(rel_dir):
        return []

    raw_children: list[Path] = []
    max_inspect = max(limit * 6, 24)
    with suppress(Exception):
        for child in target_dir.iterdir():
            if child.name == ".git":
                continue
            raw_children.append(child)
            if len(raw_children) >= max_inspect:
                break

    raw_children.sort(key=lambda p: (not p.is_dir(), p.name.lower()))
    entries: list[str] = []
    for child in raw_children:
        try:
            child_resolved = child.resolve()
            if not child_resolved.is_relative_to(root_resolved):
                continue
            rel = child_resolved.relative_to(root_resolved).as_posix()
        except Exception:
            continue
        if not is_local and _is_data_rel(rel):
            continue
        entries.append(f"{rel}/" if child_resolved.is_dir() else rel)
        if len(entries) >= limit:
            break
    return entries


def _first_present_arg(arguments: Mapping[str, Any] | None, names: tuple[str, ...]) -> tuple[str, str] | None:
    if not arguments:
        return None
    for name in names:
        val = arguments.get(name)
        if isinstance(val, str) and val.strip():
            return name, val.strip()
    return None


def _is_role_allowed_studio_tool(agent_slug: str, short_name: str) -> bool:
    try:
        from openresearchstudio.mcp_server.studio_provider import is_studio_tool_allowed

        return is_studio_tool_allowed(agent_slug, short_name)
    except Exception:
        return False


def _role_denial_guidance(caller: CallerProfile, tool_name: str) -> str:
    if not caller.authenticated:
        return "Authentication required. Provide a valid bearer token from Studio -> Clients & Access."
    short_name = tool_name.split("__", 1)[1] if tool_name.startswith("studio__") else tool_name
    if caller.agent_slug == "reviewer":
        return (
            "Your token is scoped to the read-only 'reviewer' role. Use studio__list_artifacts / "
            "studio__read_artifact to inspect files and studio__submit_review_report to record findings."
        )
    if caller.agent_slug == "advisory-qa":
        return (
            "Your token is scoped to the read-only 'advisory-qa' role. Answer with read-only tools, "
            "or ask the user to switch to a 'lead-researcher' token for mutations."
        )
    if caller.agent_slug == "data-curator":
        return (
            "Your token is scoped to the 'data-curator' role (studio__discover_datasets, "
            "studio__link_local_dataset, studio__download_open_dataset, studio__run_pilot_dry_run, "
            "studio__scan_phi, studio__list_datasets_metadata)."
        )
    if caller.agent_slug == "lead-researcher" and short_name == "submit_review_report":
        return (
            "Self-review is blocked for 'lead-researcher'. Call studio__prepare_review_packet and "
            "run a separate 'reviewer' agent to submit peer-review verdicts."
        )
    return (
        f"Tool {tool_name!r} is denied by gateway policy for agent '{caller.agent_slug}' on "
        f"machine '{caller.machine_slug}'. Ask the user to review Studio -> Clients & Access -> Role Rules."
    )


def _upstream_result_hint(tool_name: str, msg_text: str, caller: CallerProfile) -> str | None:
    low = msg_text.lower()
    if "phi_upstream_blocked" in low:
        alt = "studio__list_datasets_metadata or studio__run_pilot_dry_run" if _is_role_allowed_studio_tool(
            caller.agent_slug, "run_pilot_dry_run"
        ) else "studio__list_datasets_metadata"
        return (
            f"Use {alt} instead of raw file access on cloud clearance, "
            "or switch machine clearance to local-only/hipaa-baa-verified."
        )
    if "upstream_timeout" in low or "timed out" in low:
        return "Retry once with a smaller query/limit, or check server health via studio__list_upstream_servers."
    if "upstream_session_expired" in low:
        return "Retry the call once; the gateway refreshes expired upstream sessions automatically."
    if "upstream_unavailable" in low:
        return "Check upstream status via studio__list_upstream_servers or fall back to built-in Studio tools."
    if tool_name.startswith("fetch__"):
        if _FETCH_BLOCK_RE.search(msg_text):
            return (
                "Do NOT bypass anti-bot or paywall protections. Queue papers via studio__queue_paywalled_papers "
                "or create a blocker via studio__request_human_action(kind='paper_or_pdf' or 'dataset_download', target_url=...)."
            )
        if _FETCH_404_RE.search(msg_text):
            return "Verify the URL, or search via studio__search_literature / studio__manage_papers(action='fetch_oa_pdfs')."
    if tool_name.startswith("arxiv__") and any(
        tok in tool_name for tok in ("download", "get_abstract", "get_paper", "read_paper", "citation_graph")
    ):
        return "Verify the arXiv ID format (e.g., '2401.12345' without URL prefix), or try studio__search_literature."
    if tool_name.startswith("duckdb__"):
        if caller.is_remote:
            return (
                f"You are calling DuckDB from remote machine '{caller.machine_slug}'; DuckDB runs on the Studio host "
                "only. Inspect tables with duckdb__list_tables or metadata with studio__list_datasets_metadata."
            )
        return "Verify table/column names with duckdb__list_tables and duckdb__list_columns, or studio__list_datasets_metadata."
    return None


class ErrorGuidanceMiddleware(Middleware):
    """FastMCP middleware that attaches context-aware `Next step:` hints on tool failures."""

    def __init__(
        self,
        *,
        policy_engine: Any = None,
        alias_table: ToolNameAliasTable | None = None,
        redactor: Any = None,
        studio_ctx: Any = None,
        db_conn: Any = None,
    ) -> None:
        self._policy_engine = policy_engine
        self._alias_table = alias_table
        self._redactor = redactor
        self._studio_ctx = studio_ctx
        self._db_conn = db_conn

    def set_db_conn(self, conn: Any | None) -> None:
        """Attach or clear the SQLite connection used for clearance/project-slug lookups."""
        self._db_conn = conn

    def _active_conn(self) -> Any | None:
        if self._db_conn is not None:
            return self._db_conn
        if self._studio_ctx is not None:
            return getattr(self._studio_ctx, "db_conn", None)
        return None

    async def _allowed_tool_names(self, caller: CallerProfile, fastmcp_server: Any = None) -> list[str]:
        if not caller.authenticated:
            return []
        allowed: set[str] = set()
        principal = caller.principal
        studio_server_id: str | None = None
        snap = getattr(self._policy_engine, "snapshot", None) if self._policy_engine is not None else None
        if snap is not None:
            s_obj = getattr(snap, "servers_by_slug", {}).get("studio")
            if s_obj is not None:
                studio_server_id = getattr(s_obj, "id", "studio")

        with suppress(Exception):
            from openresearchstudio.mcp_server.studio_provider import TOOL_METADATA

            for short_name in TOOL_METADATA:
                if not _is_role_allowed_studio_tool(caller.agent_slug, short_name):
                    continue
                if studio_server_id is not None and principal is not None and self._policy_engine is not None:
                    dec = self._policy_engine.is_allowed(principal, studio_server_id, "tool", short_name)
                    if not getattr(dec, "allowed", True) and str(getattr(dec, "reason", "")) in _DENY_REASONS:
                        continue
                allowed.add(f"studio__{short_name}")

        # Bypass middleware so DiscoveryMiddleware (lazy_bm25) and AuditMiddleware are not re-entered.
        if fastmcp_server is not None and principal is not None and self._policy_engine is not None:
            with suppress(Exception):
                raw_tools = await fastmcp_server.list_tools(run_middleware=False)
                for tool in raw_tools:
                    tname = getattr(tool, "name", "")
                    if not tname or tname.startswith("studio__"):
                        continue
                    parsed = parse_namespaced_name(tname, alias_table=self._alias_table)
                    if parsed is None:
                        continue
                    slug, orig = parsed
                    s_obj = getattr(snap, "servers_by_slug", {}).get(slug) if snap is not None else None
                    sid = getattr(s_obj, "id", None) if s_obj is not None else None
                    if sid is None:
                        continue
                    dec = self._policy_engine.is_allowed(principal, sid, "tool", orig)
                    if getattr(dec, "allowed", False):
                        allowed.add(tname)
        return sorted(allowed)

    async def _resolve_project_row(self, conn: Any | None, arguments: Mapping[str, Any] | None) -> dict[str, Any] | None:
        if conn is None or not arguments:
            return None
        ref = arguments.get("project_id")
        if not isinstance(ref, str) or not ref.strip():
            return None
        with suppress(Exception):
            from openresearchstudio.studio.projects import get_project

            return await get_project(conn, ref.strip())
        return None

    async def _available_project_slugs(self, conn: Any | None, caller: CallerProfile, limit: int = 8) -> list[str]:
        if conn is None or not caller.authenticated:
            return []
        if not _is_role_allowed_studio_tool(caller.agent_slug, "list_projects"):
            return []
        with suppress(Exception):
            cur = await conn.execute(
                "SELECT slug FROM projects WHERE workflow_status != 'archived' ORDER BY updated_at DESC LIMIT ?",
                (limit,),
            )
            rows = await cur.fetchall()
            await cur.close()
            return [str(r["slug"]) for r in rows if r["slug"]]
        return []

    async def _guide_not_found(
        self,
        tool_name: str,
        orig_msg: str,
        caller: CallerProfile,
        fastmcp_server: Any,
        raw_args: Mapping[str, Any] | None = None,
    ) -> str:
        target_name = tool_name
        if (
            tool_name == "call_tool"
            and caller.discovery_mode == "lazy_bm25"
            and raw_args
            and isinstance(raw_args.get("name"), str)
            and raw_args["name"].strip()
        ):
            target_name = raw_args["name"].strip()

        if not caller.authenticated:
            return _append_next_step(
                orig_msg,
                "Authenticate with a valid bearer token from Studio -> Clients & Access.",
            )
        allowed = await self._allowed_tool_names(caller, fastmcp_server)
        tips: list[str] = []
        prefixed = f"studio__{target_name}"
        if prefixed in allowed:
            tips.append(f"Did you mean '{prefixed}'? Built-in Studio tools use the 'studio__' prefix.")
        else:
            close = difflib.get_close_matches(target_name, allowed, n=4, cutoff=0.45)
            if close:
                tips.append(f"Did you mean one of: {close}?")
        if caller.discovery_mode == "lazy_bm25":
            tips.append(
                "Your profile uses lazy_bm25 discovery: call search_tools(query=...) to find allowed tools "
                "and invoke them via call_tool(name=..., arguments={...})."
            )
        if "__" in target_name and not target_name.startswith("studio__") and not tips:
            if _is_role_allowed_studio_tool(caller.agent_slug, "list_upstream_servers"):
                tips.append(
                    "That upstream tool prefix is not currently exposed. Check studio__list_upstream_servers, "
                    "studio__list_recommended_mcps, or install a preset with studio__install_mcp_preset."
                )
            else:
                tips.append("Check the tools available to your role via tools/list.")
        if not tips:
            tips.append("Call tools/list to inspect the exact tool names allowed for your profile.")
        return _append_next_step(orig_msg, " ".join(tips))

    async def _guide_validation_error(
        self,
        tool_name: str,
        exc: ValidationError,
        caller: CallerProfile,
        fastmcp_server: Any,
    ) -> str:
        orig_msg = str(exc)
        cause = exc.__cause__
        if not isinstance(cause, PydanticValidationError):
            return _append_next_step(
                orig_msg,
                "Check the tool's inputSchema parameter names, types, and allowed enum values.",
            )

        schema_props: dict[str, Any] = {}
        if fastmcp_server is not None:
            with suppress(Exception):
                tool_obj = await fastmcp_server.get_tool(tool_name)
                params = getattr(tool_obj, "parameters", None)
                if isinstance(params, dict) and isinstance(params.get("properties"), dict):
                    schema_props = params["properties"]
        valid_params = sorted(schema_props.keys())

        tips: list[str] = []
        for err in cause.errors()[:5]:
            etype = str(err.get("type") or "")
            loc = tuple(str(x) for x in (err.get("loc") or ()))
            field_name = loc[-1] if loc else ""
            loc_path = ".".join(loc)
            bad_val = err.get("input")
            ctx_map = err.get("ctx") or {}

            if etype in {"unexpected_keyword_argument", "extra_forbidden"}:
                if len(loc) == 1:
                    close = difflib.get_close_matches(field_name, valid_params, n=3, cutoff=0.45) if valid_params else []
                    if close:
                        tips.append(f"Unknown parameter '{field_name}'; did you mean {close}?")
                    elif valid_params:
                        tips.append(f"Unknown parameter '{field_name}'. Valid parameters: {valid_params[:12]}.")
                    else:
                        tips.append(f"Remove unexpected parameter '{field_name}'.")
                else:
                    tips.append(f"Unexpected nested field '{loc_path}'. Remove it or match that item's inputSchema.")
            elif etype in {"missing", "missing_argument"}:
                if field_name == "project_id":
                    if _is_role_allowed_studio_tool(caller.agent_slug, "list_projects"):
                        tips.append("Missing required 'project_id' — call studio__list_projects() to look up a valid ID or slug.")
                    else:
                        tips.append("Missing required 'project_id' — use the exact project ID or slug from your review packet.")
                elif field_name == "papers":
                    tips.append("Missing required 'papers' list, e.g. [{'title': '...', 'authors': ['Last, First'], 'year': 2025, 'doi': '...'}].")
                elif field_name in {"rel_path", "path"}:
                    tips.append("Missing required 'rel_path' (project-relative path, e.g. 'notes/00_brief.md').")
                else:
                    tips.append(f"Missing required parameter '{loc_path or field_name}'.")
            elif etype in {"literal_error", "enum"}:
                expected = ctx_map.get("expected")
                tip = f"Invalid value {bad_val!r} for '{field_name}'."
                if expected:
                    tip += f" Allowed: {expected}."
                val_low = str(bad_val).strip().lower() if bad_val is not None else ""
                if (field_name, val_low) in _ENUM_TIPS:
                    tip += f" {_ENUM_TIPS[(field_name, val_low)]}"
                tips.append(tip)
            elif etype in {"string_type", "int_parsing", "int_type", "list_type", "dict_type", "bool_parsing", "none_required"}:
                if bad_val is None or str(bad_val).lower() == "null":
                    tips.append(f"Parameter '{loc_path or field_name}' cannot be null (omit optional fields instead of passing null).")
                else:
                    tips.append(f"Parameter '{loc_path or field_name}' has wrong type ({etype.replace('_', ' ')}).")
        if not tips:
            tips.append("Match the parameter names, types, and enum values declared in the tool's inputSchema.")
        return _append_next_step(orig_msg, " ".join(tips))

    async def _guide_tool_error(
        self,
        tool_name: str,
        exc: ToolError,
        arguments: Mapping[str, Any] | None,
        caller: CallerProfile,
    ) -> str:
        orig_msg = str(exc)
        low = orig_msg.lower()
        cause = exc.__cause__
        conn = self._active_conn()

        # 1. Upstream errors wrapped inside ToolError
        up_hint = _upstream_result_hint(tool_name, orig_msg, caller)
        if up_hint is not None and not tool_name.startswith("studio__"):
            return _append_next_step(orig_msg, up_hint)

        # 2. Absolute path or '..' traversal supplied where project-relative path is required
        rel_arg = _first_present_arg(arguments, _PROJECT_REL_PATH_ARGS.get(tool_name, ()))
        if rel_arg and (
            is_abs_like(rel_arg[1])
            or isinstance(cause, PathAccessError)
            or "absolute" in low
            or "escapes" in low
            or "path traversal" in low
        ):
            if is_abs_like(rel_arg[1]) or "absolute" in low:
                proj = await self._resolve_project_row(conn, arguments)
                if not caller.is_remote and proj is not None and proj.get("root_path"):
                    stripped = _strip_host_prefix_if_inside_root(rel_arg[1], Path(str(proj["root_path"])))
                    if stripped:
                        return _append_next_step(
                            orig_msg,
                            f"{tool_name} expects a project-relative path, not an absolute path. "
                            f"Use {rel_arg[0]}='{stripped}'.",
                        )
                if caller.is_remote:
                    safe_base = f"Path rejected for remote caller on {tool_name}."
                    return _append_next_step(
                        safe_base,
                        f"{tool_name} expects a project-relative path inside Studio (e.g. 'notes/00_brief.md', 'results/report.md'), "
                        "not an absolute filesystem path. Call studio__list_artifacts(project_id=...) to browse valid paths.",
                    )
                return _append_next_step(
                    orig_msg,
                    f"{tool_name} expects a project-relative path (e.g. 'notes/00_brief.md'), not an absolute path. "
                    "For files outside the project workspace, register datasets with studio__link_local_dataset or "
                    "link non-dataset artifacts read-only with studio__link_workspace_artifact.",
                )
            return _append_next_step(
                orig_msg if not caller.is_remote else f"Path rejected for remote caller on {tool_name}.",
                "Use a clean project-relative path without '..' segments (e.g. 'notes/00_brief.md').",
            )

        # 3. Relative path or remote/OS path supplied where absolute host path is required
        host_arg = _first_present_arg(arguments, _HOST_ABS_PATH_ARGS.get(tool_name, ()))
        if host_arg:
            arg_name, arg_val = host_arg
            if "got relative path" in low or not is_abs_like(arg_val):
                if caller.is_remote:
                    return _append_next_step(
                        f"Host path rejected for remote caller on {tool_name}.",
                        f"{arg_name} requires an absolute path on the Studio host inside admin-approved allowed_data_roots "
                        f"(you are connected remotely from '{caller.machine_slug}'). To bring files from your own machine "
                        "into Studio, use studio__write_project_file, studio__download_open_dataset, or "
                        "studio__request_human_action(kind='file_upload', ...).",
                    )
                return _append_next_step(
                    orig_msg,
                    f"Pass an absolute filesystem path for {arg_name} (e.g. '/path/to/data_or_file'), "
                    "not a relative path. If the file is already inside the project workspace, use "
                    "studio__read_artifact or studio__write_project_file instead.",
                )
            if caller.is_remote:
                # Replace orig_msg to prevent leaking resolved host paths (CWD, home dir, data_dir).
                os_note = ""
                if caller.client_os_hint in {"macos", "windows"} and (
                    _MAC_PATH_RE.search(arg_val) or _WIN_PATH_RE.search(arg_val)
                ):
                    os_note = (
                        f" It looks like a {caller.client_os_hint} path from your client machine, "
                        "which is not mounted on the Studio host."
                    )
                return _append_next_step(
                    f"Host path rejected for remote caller on {tool_name}.",
                    f"You are connected remotely from '{caller.machine_slug}'.{os_note} "
                    "Host links require an absolute path on the Studio host inside admin-approved allowed_data_roots "
                    "(Settings -> Studio Defaults); otherwise upload via studio__request_human_action(kind='file_upload'), "
                    "write text via studio__write_project_file, or download public data via studio__download_open_dataset.",
                )

        # 4. Read-only symlink / immutable data / binary edit / ZIP member errors
        if "workspace_link_read_only" in low or ("read-only" in low and "workspace" in low):
            return _append_next_step(
                orig_msg,
                "External workspace links are read-only inside Studio. Edit the source file directly in its "
                "external workspace, or write a new copy to a different path inside the project.",
            )
        if "data_write_lock" in low or "mutate raw data/" in low:
            return _append_next_step(
                orig_msg,
                "Raw data/ files are immutable. Write derived outputs under 'data/derived/' or 'results/' instead.",
            )
        if "cannot patch binary file" in low:
            return _append_next_step(
                orig_msg,
                "Binary files cannot be patched with 'edits'. Inspect with studio__read_artifact or regenerate via studio__run_project_job.",
            )
        if "zip_member is required" in low:
            return _append_next_step(
                orig_msg,
                "Call studio__read_artifact(..., mode='zip_list') first to discover archive entries, then pass zip_member='<entry>'.",
            )

        # 5. Directory passed where a file is expected (strictly resolved within project_root)
        if isinstance(cause, IsADirectoryError) or "is a directory" in low:
            proj = await self._resolve_project_row(conn, arguments)
            dir_val = rel_arg[1] if rel_arg else ""
            canon_prefix = ""
            sample_hint = ""
            if proj is not None and proj.get("root_path") and dir_val:
                root_path = Path(str(proj["root_path"]))
                resolved_root = root_path.resolve()
                with suppress(PathAccessError, OSError, ValueError):
                    target_dir = resolve_within_root(root_path, dir_val, allow_root=True)
                    canon_rel = (
                        "" if target_dir == resolved_root else target_dir.relative_to(resolved_root).as_posix()
                    )
                    canon_prefix = f"{canon_rel}/" if canon_rel else ""
                    if target_dir.is_dir():
                        samples = await asyncio.to_thread(
                            _sample_directory_entries,
                            target_dir,
                            root_path,
                            clearance=caller.clearance,
                        )
                        if samples:
                            sample_hint = f" Sample entries: {samples}."
            return _append_next_step(
                orig_msg,
                f"Call studio__list_artifacts(project_id=..., prefix='{canon_prefix}') to list files inside that directory.{sample_hint}",
            )

        # 6. Non-figure file passed to register_figure
        if tool_name == "studio__register_figure" and (
            "cannot register non-figure file" in low or "cannot register source/text file" in low
        ):
            return _append_next_step(
                orig_msg,
                "Generate the rendered plot (PNG, SVG, PDF, EPS, TIFF, WebP, GIF, or BMP) under 'figures/', then call "
                "studio__register_figure(rel_path='figures/<plot>.png', source_script='<your script>').",
            )

        # 7. Missing project file -> bounded close-match search (offloaded) + tool-specific tips
        if isinstance(cause, FileNotFoundError) or "file not found" in low or "figure file not found" in low:
            if tool_name == "studio__write_project_file" and arguments and arguments.get("edits"):
                return _append_next_step(
                    orig_msg,
                    "'edits' only patches existing files. To create a new file, pass content='...' and omit 'edits'.",
                )
            proj = await self._resolve_project_row(conn, arguments)
            tips: list[str] = []
            if proj is not None and proj.get("root_path") and rel_arg:
                exts: frozenset[str] | None = None
                if tool_name == "studio__compile_manuscript":
                    exts = frozenset({".tex", ".md"})
                elif tool_name == "studio__register_figure":
                    exts = FIGURE_EXTENSIONS
                matches = await asyncio.to_thread(
                    _suggest_similar_project_files,
                    Path(str(proj["root_path"])),
                    rel_arg[1],
                    clearance=caller.clearance,
                    extensions=exts,
                )
                if matches:
                    tips.append(f"Closest existing file(s): {matches}.")
            if tool_name == "studio__register_figure":
                tips.append("Render the plot into 'figures/' or link an external figure via studio__link_workspace_artifact first.")
            elif tool_name == "studio__compile_manuscript":
                tips.append("Pass the exact manuscript path via tex_rel_path='manuscript/<file>.tex' (or source_rel_path for DOCX).")
            else:
                tips.append("Call studio__list_artifacts(project_id=...) or studio__search_workspace(project_id=..., query=...) to locate files.")
            return _append_next_step(orig_msg, " ".join(tips))

        # 8. Entity-not-found (`KeyError` or "... not found:")
        if "project not found" in low:
            slugs = await self._available_project_slugs(conn, caller)
            if slugs:
                return _append_next_step(
                    orig_msg,
                    f"Active project slugs: {slugs}. Call studio__list_projects() to inspect IDs or studio__create_project(...) to start a new study.",
                )
            return _append_next_step(
                orig_msg,
                "Use the exact project_id or slug from your review packet.",
            )
        if "dataset not found" in low:
            return _append_next_step(
                orig_msg,
                "Pass the dataset UUID (not its display name or filename). Call studio__list_datasets_metadata(project_id=...) to look up IDs.",
            )
        if "comment not found" in low:
            return _append_next_step(
                orig_msg,
                "Call studio__list_comments(project_id=...) to look up valid comment UUIDs.",
            )
        if "task not found" in low:
            if _is_role_allowed_studio_tool(caller.agent_slug, "get_human_ai_plan"):
                return _append_next_step(
                    orig_msg,
                    "Call studio__get_human_ai_plan(project_id=...) to look up valid task IDs, or omit task_id to create a new task.",
                )
            return _append_next_step(orig_msg, "Verify the task_id with your project lead.")
        if "paper not found" in low:
            return _append_next_step(
                orig_msg,
                "Call studio__query_literature_cache(project_id=...) to look up saved paper IDs, or save it first with studio__save_paper / studio__manage_papers(action='batch_save').",
            )
        if "workspace link not found" in low:
            return _append_next_step(
                orig_msg,
                "Call studio__link_workspace_artifact(project_id=..., action='list') to see registered external link paths.",
            )
        if "commit not found" in low or "invalid commit sha" in low:
            return _append_next_step(
                orig_msg,
                "Call studio__workspace_git_ops(project_id=..., action='log') to list valid commit SHAs.",
            )
        if "request not found" in low or ("human request" in low and "not found" in low):
            return _append_next_step(
                orig_msg,
                "Call studio__list_human_requests(project_id=...) to inspect valid request IDs.",
            )
        if "paywall" in low and "not found" in low:
            return _append_next_step(
                orig_msg,
                "Call studio__get_paywall_batch(project_id=...) to inspect valid paywall queue item IDs.",
            )

        # 9. Studio memory / PHI / Permission fallbacks
        if "project-scoped memory entries require a project_id" in low:
            if _is_role_allowed_studio_tool(caller.agent_slug, "list_projects"):
                return _append_next_step(
                    orig_msg,
                    "Pass project_id='<project-slug>' for a project memory (call studio__list_projects() to look up IDs), "
                    "or set scope='lab' for a general lab-wide memory.",
                )
            return _append_next_step(
                orig_msg,
                "Pass a valid project_id, or set scope='lab' for a general lab-wide memory.",
            )
        if "phi_upstream_blocked" in low:
            alt = "studio__list_datasets_metadata or studio__run_pilot_dry_run" if _is_role_allowed_studio_tool(
                caller.agent_slug, "run_pilot_dry_run"
            ) else "studio__list_datasets_metadata"
            return _append_next_step(
                orig_msg,
                f"Use {alt}, or switch machine clearance to local-only/hipaa-baa-verified.",
            )
        if "allowed_data_roots" in low:
            return _append_next_step(
                orig_msg,
                "Remote callers can only reference host paths inside admin-approved allowed_data_roots (Settings -> Studio Defaults), or use studio__download_open_dataset / studio__request_human_action(kind='file_upload').",
            )
        return orig_msg

    def _should_defer_to_outer_gateway(self) -> bool:
        """Let the outer gateway middleware (holding policy_engine) handle header-fallback HTTP auth."""
        if self._policy_engine is not None:
            return False
        if not _has_active_http_request():
            return False
        tok: AccessToken | None = None
        with suppress(Exception):
            tok = get_access_token()
        return tok is None

    def _passthrough_or_scrub(self, exc: Exception, exc_cls: type[Exception]) -> Exception:
        """If already marked guided or containing Next step, preserve text but scrub secrets."""
        raw = str(exc)
        scrubbed = _scrub(self._redactor, raw)
        if scrubbed != raw:
            out = exc_cls(scrubbed)
            _mark_guided(out)
            return out
        return exc

    async def on_call_tool(
        self,
        context: MiddlewareContext[mt.CallToolRequestParams],
        call_next: CallNext[mt.CallToolRequestParams, ToolResult],
    ) -> ToolResult:
        tool_name = context.message.name
        raw_args = context.message.arguments if isinstance(context.message.arguments, Mapping) else {}
        fastmcp_ctx = getattr(context, "fastmcp_context", None)
        fastmcp_server = getattr(fastmcp_ctx, "fastmcp", None) if fastmcp_ctx is not None else None

        try:
            result = await call_next(context)
        except AuthorizationError as exc:
            if getattr(exc, _GUIDED_ATTR, False) or _NEXT_STEP_MARKER in str(exc):
                raise self._passthrough_or_scrub(exc, AuthorizationError) from exc.__cause__
            if self._should_defer_to_outer_gateway():
                raise
            caller = await detect_caller_profile(
                policy_engine=self._policy_engine,
                db_conn=self._active_conn(),
                arguments=raw_args,
            )
            base = str(exc)
            if "ACCESS_DENIED" not in base:
                base = f"ACCESS_DENIED: {base}"
            enriched_text: str | None = None
            if "not found or not authorized" in base.lower() and fastmcp_server is not None:
                tool_exists = False
                with suppress(Exception):
                    tool_exists = (await fastmcp_server.get_tool(tool_name)) is not None
                if not tool_exists:
                    enriched_text = await self._guide_not_found(
                        tool_name, base, caller, fastmcp_server, raw_args=raw_args
                    )
            if enriched_text is None:
                enriched_text = _append_next_step(base, _role_denial_guidance(caller, tool_name))
            enriched = _scrub(self._redactor, enriched_text)
            new_exc = AuthorizationError(enriched)
            _mark_guided(new_exc)
            raise new_exc from exc
        except (NotFoundError, DisabledError) as exc:
            if getattr(exc, _GUIDED_ATTR, False) or _NEXT_STEP_MARKER in str(exc):
                raise self._passthrough_or_scrub(exc, ToolError) from exc.__cause__
            if self._should_defer_to_outer_gateway():
                raise
            caller = await detect_caller_profile(
                policy_engine=self._policy_engine,
                db_conn=self._active_conn(),
                arguments=raw_args,
            )
            # Raise ToolError (NOT NotFoundError) because FastMCP._on_call_tool overwrites
            # NotFoundError/DisabledError messages with generic `f"Unknown tool: {key!r}"`.
            enriched = _scrub(
                self._redactor,
                await self._guide_not_found(
                    tool_name, str(exc), caller, fastmcp_server, raw_args=raw_args
                ),
            )
            new_exc = ToolError(enriched)
            _mark_guided(new_exc)
            raise new_exc from exc
        except ValidationError as exc:
            if getattr(exc, _GUIDED_ATTR, False) or _NEXT_STEP_MARKER in str(exc):
                raise self._passthrough_or_scrub(exc, ValidationError) from exc.__cause__
            if self._should_defer_to_outer_gateway():
                raise
            caller = await detect_caller_profile(
                policy_engine=self._policy_engine,
                db_conn=self._active_conn(),
                arguments=raw_args,
            )
            enriched = _scrub(
                self._redactor,
                await self._guide_validation_error(tool_name, exc, caller, fastmcp_server),
            )
            new_exc = ValidationError(enriched)
            _mark_guided(new_exc)
            raise new_exc from (exc.__cause__ or exc)
        except ToolError as exc:
            if getattr(exc, _GUIDED_ATTR, False) or _NEXT_STEP_MARKER in str(exc):
                scrubbed_exc = self._passthrough_or_scrub(exc, ToolError)
                if scrubbed_exc is exc:
                    raise
                raise scrubbed_exc from (exc.__cause__ or exc)
            if self._should_defer_to_outer_gateway():
                raise
            caller = await detect_caller_profile(
                policy_engine=self._policy_engine,
                db_conn=self._active_conn(),
                arguments=raw_args,
            )
            enriched = _scrub(
                self._redactor,
                await self._guide_tool_error(tool_name, exc, raw_args, caller),
            )
            if enriched == str(exc):
                raise
            new_exc = ToolError(enriched)
            _mark_guided(new_exc)
            raise new_exc from (exc.__cause__ or exc)

        # Upstream ToolResult returning is_error=True / isError=True without raising.
        if getattr(result, "is_error", False) or getattr(result, "isError", False):
            parts: list[str] = []
            for blk in getattr(result, "content", None) or []:
                txt = getattr(blk, "text", None)
                if isinstance(txt, str) and txt.strip():
                    parts.append(txt.strip())
            joined = " ".join(parts)
            if _NEXT_STEP_MARKER not in joined and "Next step:" not in joined:
                caller = await detect_caller_profile(
                    policy_engine=self._policy_engine,
                    db_conn=self._active_conn(),
                    arguments=raw_args,
                )
                hint = _upstream_result_hint(tool_name, joined, caller)
                if hint:
                    safe_hint = _scrub(self._redactor, hint)
                    new_content = [
                        *(getattr(result, "content", None) or []),
                        mt.TextContent(type="text", text=f"Next step: {safe_hint}"),
                    ]
                    return ToolResult(
                        content=new_content,
                        structured_content=getattr(result, "structured_content", None),
                        meta=getattr(result, "meta", None),
                        is_error=True,
                    )
        return result


__all__ = [
    "FIGURE_EXTENSIONS",
    "CallerProfile",
    "ErrorGuidanceMiddleware",
    "detect_caller_profile",
    "is_abs_like",
    "is_non_posix_abs_on_posix",
]
