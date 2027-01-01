"""Curated essential research & data MCP server presets, runtime readiness & auto-RBAC."""

from __future__ import annotations

import json
import os
import shutil
import sys
from collections.abc import Sequence
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Any

import aiosqlite

from openresearchstudio.db.repositories import (
    AccessRuleRepository,
    AgentRepository,
    CapabilityType,
    ClientTokenRepository,
    MachineRepository,
    RuleEffect,
    RuleScopeType,
    StartupMode,
    UpstreamHealthState,
    UpstreamServer,
    UpstreamServerRepository,
    UpstreamTransport,
)
from openresearchstudio.engine.transports import UpstreamSpec
from openresearchstudio.studio.preferences import (
    get_studio_preferences,
    update_studio_preferences,
)

HOST_LOCALITY_NOTICE = (
    "Runs on the OpenResearchStudio host machine; local filesystem and DB paths refer to the host."
)

DEFAULT_RESEARCH_ROLES: tuple[str, ...] = ("lead-researcher", "data-curator")

DEFAULT_STUDIO_ROLES: tuple[tuple[str, str], ...] = (
    ("lead-researcher", "Lead Researcher"),
    ("reviewer", "Independent Reviewer"),
    ("advisory-qa", "Advisory Q&A"),
    ("data-curator", "Data Curator"),
)


@dataclass(frozen=True)
class PresetSecretSpec:
    name: str
    env_key: str
    description: str
    placeholder: str

    def to_dict(self) -> dict[str, str]:
        return {
            "name": self.name,
            "env_key": self.env_key,
            "description": self.description,
            "placeholder": self.placeholder,
        }


@dataclass(frozen=True)
class McpPresetSpec:
    id: str
    slug: str
    display_name: str
    description: str
    category: str  # "data" | "literature" | "biomedical" | "web_code"
    transport: UpstreamTransport
    command: str | None = None
    args: tuple[str, ...] = ()
    url: str | None = None
    env_refs: dict[str, str] = field(default_factory=dict)
    headers_refs: dict[str, str] = field(default_factory=dict)
    required_secrets: tuple[PresetSecretSpec, ...] = ()
    essential: bool = False
    requires_api_key: bool = False
    needs_path_config: bool = False
    startup_mode: StartupMode = StartupMode.ON_DEMAND
    recommended_roles: tuple[str, ...] = DEFAULT_RESEARCH_ROLES
    tags: tuple[str, ...] = ()
    supported_platforms: tuple[str, ...] = ()
    host_locality_notice: str | None = None
    docs_url: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "slug": self.slug,
            "display_name": self.display_name,
            "description": self.description,
            "category": self.category,
            "transport": self.transport.value,
            "command": self.command,
            "args": list(self.args),
            "url": self.url,
            "env_refs": dict(self.env_refs),
            "headers_refs": dict(self.headers_refs),
            "required_secrets": [s.to_dict() for s in self.required_secrets],
            "essential": self.essential,
            "requires_api_key": self.requires_api_key,
            "needs_path_config": self.needs_path_config,
            "startup_mode": self.startup_mode.value,
            "recommended_roles": list(self.recommended_roles),
            "tags": list(self.tags),
            "supported_platforms": list(self.supported_platforms),
            "host_locality_notice": self.host_locality_notice,
            "docs_url": self.docs_url,
        }


RECOMMENDED_MCP_PRESETS: tuple[McpPresetSpec, ...] = (
    # --- Essential zero-key research & data MCPs ---
    McpPresetSpec(
        id="fetch",
        slug="fetch",
        display_name="Fetch (Web & Papers)",
        description="Fetch web pages, documentation, and author guidelines converted cleanly to Markdown.",
        category="literature",
        transport=UpstreamTransport.STDIO,
        command="uvx",
        args=("mcp-server-fetch",),
        essential=True,
        tags=("research", "literature", "web", "zero-key"),
        docs_url="https://github.com/modelcontextprotocol/servers/tree/main/src/fetch",
    ),
    McpPresetSpec(
        id="duckdb",
        slug="duckdb",
        display_name="DuckDB Data SQL Engine",
        description="Fast in-memory SQL analytics over local CSV, Parquet, and JSON research tables.",
        category="data",
        transport=UpstreamTransport.STDIO,
        command="uvx",
        args=("mcp-server-motherduck", "--db-path", ":memory:", "--read-write"),
        essential=True,
        tags=("data", "sql", "parquet", "csv", "zero-key"),
        docs_url="https://github.com/motherduckdb/mcp-server-motherduck",
    ),
    McpPresetSpec(
        id="biomcp",
        slug="biomcp",
        display_name="BioMCP (Biomedical & Trials)",
        description="Query PubMed/Europe PMC, ClinicalTrials.gov, ClinVar, genes, drugs, and openFDA.",
        category="biomedical",
        transport=UpstreamTransport.STDIO,
        command="uvx",
        args=("--from", "biomcp-python", "biomcp", "serve"),
        essential=True,
        tags=("biomedical", "pubmed", "clinical-trials", "zero-key"),
        docs_url="https://biomcp.org/",
    ),
    McpPresetSpec(
        id="arxiv",
        slug="arxiv",
        display_name="arXiv Preprint Server",
        description="Search arXiv preprints, download papers locally, and inspect LaTeX/Markdown text.",
        category="literature",
        transport=UpstreamTransport.STDIO,
        command="uvx",
        args=("arxiv-mcp-server",),
        essential=True,
        tags=("literature", "preprints", "arxiv", "zero-key"),
        docs_url="https://pypi.org/project/arxiv-mcp-server/",
    ),
    McpPresetSpec(
        id="huggingface",
        slug="huggingface",
        display_name="Hugging Face Datasets & Models",
        description="Official Hugging Face Streamable HTTP MCP for discovering datasets, papers, and models.",
        category="data",
        transport=UpstreamTransport.STREAMABLE_HTTP,
        url="https://huggingface.co/mcp",
        essential=True,
        tags=("data", "datasets", "huggingface", "zero-key"),
        docs_url="https://huggingface.co/docs/hub/en/mcp",
    ),
    # --- Optional / configurable research & data MCPs ---
    McpPresetSpec(
        id="paper_search",
        slug="paper-search",
        display_name="Paper Search Multi-Source",
        description="Search and download academic papers across multiple open scholarly repositories.",
        category="literature",
        transport=UpstreamTransport.STDIO,
        command="uvx",
        args=("paper-search-mcp",),
        tags=("literature", "papers", "zero-key"),
        docs_url="https://pypi.org/project/paper-search-mcp/",
    ),
    McpPresetSpec(
        id="sqlite",
        slug="sqlite",
        display_name="SQLite Dataset Explorer",
        description="Inspect schemas and run analytical SQL queries against a local SQLite database file.",
        category="data",
        transport=UpstreamTransport.STDIO,
        command="uvx",
        args=("mcp-server-sqlite", "--db-path", "/path/to/database.db"),
        needs_path_config=True,
        tags=("data", "sql", "sqlite"),
        host_locality_notice=HOST_LOCALITY_NOTICE,
        docs_url="https://pypi.org/project/mcp-server-sqlite/",
    ),
    McpPresetSpec(
        id="kaggle",
        slug="kaggle",
        display_name="Kaggle Datasets & Benchmarks",
        description="Official Kaggle remote MCP endpoint for datasets, competitions, and benchmarks.",
        category="data",
        transport=UpstreamTransport.STREAMABLE_HTTP,
        url="https://www.kaggle.com/mcp",
        requires_api_key=True,
        headers_refs={"Authorization": "Bearer ${secret:kaggle_api_token}"},
        required_secrets=(
            PresetSecretSpec(
                name="kaggle_api_token",
                env_key="Authorization",
                description="Kaggle API Token stored securely in Studio Vault",
                placeholder="KGAT_... or token",
            ),
        ),
        tags=("data", "datasets", "kaggle", "benchmarks"),
        docs_url="https://www.kaggle.com/docs/mcp",
    ),
    McpPresetSpec(
        id="filesystem",
        slug="filesystem",
        display_name="Host Data Directory",
        description="Scoped read/write access inside explicitly allowed local data directories.",
        category="data",
        transport=UpstreamTransport.STDIO,
        command="npx",
        args=("-y", "@modelcontextprotocol/server-filesystem", "/path/to/data"),
        needs_path_config=True,
        tags=("data", "filesystem", "local"),
        host_locality_notice=HOST_LOCALITY_NOTICE,
        docs_url="https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
    ),
    McpPresetSpec(
        id="github",
        slug="github",
        display_name="GitHub (Repos & Baselines)",
        description="Inspect baseline code repositories, releases, issues, and reproduction instructions.",
        category="web_code",
        transport=UpstreamTransport.STDIO,
        command="npx",
        args=("-y", "@modelcontextprotocol/server-github"),
        requires_api_key=True,
        env_refs={"GITHUB_PERSONAL_ACCESS_TOKEN": "${secret:github_pat}"},
        required_secrets=(
            PresetSecretSpec(
                name="github_pat",
                env_key="GITHUB_PERSONAL_ACCESS_TOKEN",
                description="GitHub Personal Access Token",
                placeholder="ghp_...",
            ),
        ),
        tags=("code", "github", "replication"),
        docs_url="https://github.com/modelcontextprotocol/servers/tree/main/src/github",
    ),
    McpPresetSpec(
        id="playwright",
        slug="playwright",
        display_name="Playwright Browser",
        description="Inspect JS-rendered author guidelines, interactive portals, and visual UI state.",
        category="web_code",
        transport=UpstreamTransport.STDIO,
        command="npx",
        args=("-y", "@playwright/mcp@latest"),
        tags=("web", "browser", "automation", "zero-key"),
        docs_url="https://github.com/microsoft/playwright-mcp",
    ),
    McpPresetSpec(
        id="blood_browser",
        slug="blood-browser",
        display_name="Blood Browser (Lightweight JS)",
        description="Experimental 26 MB headless browser (no Chromium) for fast JS-rendered Markdown, JSON-LD structured_data, and schema extraction on public web pages. Pre-alpha / unaudited TLS — do not use for logins or secrets; Linux/macOS/WSL only.",
        category="web_code",
        transport=UpstreamTransport.STDIO,
        command="npx",
        args=("-y", "@context-dot-dev/blood-browser", "mcp"),
        env_refs={"BLOOD_BROWSER_NO_UPDATE_NOTIFIER": "1"},
        essential=False,
        requires_api_key=False,
        needs_path_config=False,
        startup_mode=StartupMode.ON_DEMAND,
        recommended_roles=DEFAULT_RESEARCH_ROLES,
        supported_platforms=("linux", "darwin"),
        tags=("web", "browser", "markdown", "json-ld", "experimental", "zero-key"),
        docs_url="https://github.com/context-dot-dev/blood-browser",
    ),
    McpPresetSpec(
        id="context7",
        slug="context7",
        display_name="Context7 Library Docs",
        description="Fetch up-to-date API documentation for Python/R/JS scientific and ML libraries.",
        category="web_code",
        transport=UpstreamTransport.STDIO,
        command="npx",
        args=("-y", "@upstash/context7-mcp"),
        tags=("docs", "code", "libraries", "zero-key"),
        docs_url="https://github.com/upstash/context7",
    ),
)

_PRESETS_BY_ID: dict[str, McpPresetSpec] = {p.id: p for p in RECOMMENDED_MCP_PRESETS}


def get_mcp_preset(preset_id: str) -> McpPresetSpec | None:
    norm = preset_id.strip().lower()
    if norm in _PRESETS_BY_ID:
        return _PRESETS_BY_ID[norm]
    for p in RECOMMENDED_MCP_PRESETS:
        if p.slug == norm:
            return p
    return None


def check_preset_runtime(preset: McpPresetSpec) -> tuple[bool, str]:
    """Check whether this host has the runtime executable required by `preset`."""
    if preset.transport != UpstreamTransport.STDIO:
        return (True, "Remote Streamable HTTP")
    if preset.supported_platforms and sys.platform not in preset.supported_platforms:
        return (False, "Linux/macOS/WSL only")
    cmd = preset.command or ""
    if not cmd:
        return (False, "Missing command")
    resolved = shutil.which(cmd)
    if resolved:
        return (True, f"{cmd} ready")
    return (False, f"{cmd} not found in PATH")


async def list_enriched_presets(
    conn: aiosqlite.Connection,
    *,
    category: str | None = None,
    vault_resolver: Any | None = None,
) -> list[dict[str, Any]]:
    servers = await UpstreamServerRepository(conn).list_all()
    by_slug = {s.slug: s for s in servers}
    known_secrets: set[str] = set()
    if vault_resolver is not None and getattr(vault_resolver, "store", None) is not None:
        with suppress(Exception):
            known_secrets = set(vault_resolver.store.list_names())
    items: list[dict[str, Any]] = []
    cat_filter = category.strip().lower() if category and category.strip() else None

    for preset in RECOMMENDED_MCP_PRESETS:
        if cat_filter == "essential" and not preset.essential:
            continue
        if cat_filter and cat_filter not in {"all", "essential"} and preset.category != cat_filter:
            continue
        srv = by_slug.get(preset.slug)
        ready, detail = check_preset_runtime(preset)
        preset_dict = preset.to_dict()
        enriched_secrets = [
            {**sec, "configured": sec["name"] in known_secrets}
            for sec in preset_dict["required_secrets"]
        ]
        missing_secrets = [
            sec["name"] for sec in enriched_secrets if not sec["configured"]
        ]
        preset_dict["required_secrets"] = enriched_secrets
        items.append(
            {
                **preset_dict,
                "missing_secrets": missing_secrets,
                "installed": srv is not None,
                "server_id": srv.id if srv is not None else None,
                "enabled": srv.enabled if srv is not None else False,
                "runtime_ready": ready,
                "runtime_detail": detail,
            }
        )
    return items


async def grant_upstream_access_rules(
    conn: aiosqlite.Connection,
    *,
    server_id: str,
    role_slugs: Sequence[str] = DEFAULT_RESEARCH_ROLES,
    machine_slug: str | Sequence[str] = "local",
) -> list[str]:
    """Idempotently grant least-privilege ALLOW rules on target `machine_slug`(s) + `role_slugs`.

    Pass `machine_slug="*"` to grant across all enabled machines, or a sequence of slugs.
    """
    clean_roles = [r.strip() for r in role_slugs if r and r.strip()]
    if not clean_roles:
        return []

    m_repo = MachineRepository(conn)
    a_repo = AgentRepository(conn)
    r_repo = AccessRuleRepository(conn)

    target_machines = []
    if isinstance(machine_slug, str):
        if machine_slug.strip() == "*":
            target_machines = [m for m in await m_repo.list_all() if m.enabled]
        else:
            m = await m_repo.get_by_slug(machine_slug.strip())
            if m is not None:
                target_machines = [m]
    else:
        seen_ids: set[str] = set()
        for ms in machine_slug:
            if not ms or not str(ms).strip():
                continue
            m = await m_repo.get_by_slug(str(ms).strip())
            if m is not None and m.id not in seen_ids:
                seen_ids.add(m.id)
                target_machines.append(m)

    if not target_machines:
        return []

    existing = await r_repo.list_all()
    existing_keys = {
        (r.scope_type.value, r.scope_id, r.server_id, r.capability_type.value, r.target_pattern, r.effect.value)
        for r in existing
    }

    async def _ensure_allow(scope_type: RuleScopeType, scope_id: str) -> None:
        key = (scope_type.value, scope_id, server_id, CapabilityType.ALL.value, "*", RuleEffect.ALLOW.value)
        if key not in existing_keys:
            await r_repo.create(
                scope_type=scope_type,
                scope_id=scope_id,
                server_id=server_id,
                capability_type=CapabilityType.ALL,
                target_pattern="*",
                effect=RuleEffect.ALLOW,
            )
            existing_keys.add(key)

    granted_set: set[str] = set()
    for machine in target_machines:
        await _ensure_allow(RuleScopeType.MACHINE, machine.id)
        agents = await a_repo.list_by_machine(machine.id)
        by_slug = {a.slug: a for a in agents}
        for role in clean_roles:
            agent = by_slug.get(role)
            if agent is None:
                continue
            await _ensure_allow(RuleScopeType.AGENT, agent.id)
            granted_set.add(role)
    return [r for r in clean_roles if r in granted_set]


async def _reload_policy_if_present(conn: aiosqlite.Connection, policy_engine: Any | None) -> None:
    if policy_engine is None:
        return
    await policy_engine.reload(
        server_repo=UpstreamServerRepository(conn),
        machine_repo=MachineRepository(conn),
        agent_repo=AgentRepository(conn),
        token_repo=ClientTokenRepository(conn),
        rule_repo=AccessRuleRepository(conn),
    )


async def install_mcp_preset(
    conn: aiosqlite.Connection,
    *,
    preset_id: str,
    enabled: bool = True,
    grant_roles: Sequence[str] | None = None,
    machine_slug: str | Sequence[str] = "local",
    args_override: Sequence[str] | None = None,
    env_refs_override: dict[str, str] | None = None,
    headers_refs_override: dict[str, str] | None = None,
    policy_engine: Any | None = None,
    registry: Any | None = None,
    vault_resolver: Any | None = None,
    pool_health_adapter: Any | None = None,
    supervisor: Any | None = None,
    redactor: Any | None = None,
) -> dict[str, Any]:
    """Install one curated MCP preset, auto-grant RBAC rules, reload policy & register lazy upstream."""
    preset = get_mcp_preset(preset_id)
    if preset is None:
        raise KeyError(f"Unknown MCP preset: {preset_id!r}")

    repo = UpstreamServerRepository(conn)
    existing = await repo.get_by_slug(preset.slug)
    roles_to_grant = list(grant_roles) if grant_roles is not None else list(preset.recommended_roles)
    already_installed = existing is not None
    runtime_warning: str | None = None

    if existing is not None:
        server = existing
        granted_roles = await grant_upstream_access_rules(
            conn,
            server_id=server.id,
            role_slugs=roles_to_grant,
            machine_slug=machine_slug,
        )
        await _reload_policy_if_present(conn, policy_engine)
        return {
            "server": server,
            "preset": preset.to_dict(),
            "granted_roles": granted_roles,
            "already_installed": True,
            "runtime_warning": None,
        }

    final_args = list(args_override) if args_override is not None else list(preset.args)
    final_env = dict(env_refs_override) if env_refs_override is not None else dict(preset.env_refs)
    final_headers = dict(headers_refs_override) if headers_refs_override is not None else dict(preset.headers_refs)

    server = await repo.create(
        slug=preset.slug,
        display_name=preset.display_name,
        transport=preset.transport,
        enabled=enabled,
        command=preset.command if preset.transport == UpstreamTransport.STDIO else None,
        args_json=json.dumps(final_args),
        env_refs_json=json.dumps(final_env),
        url=preset.url if preset.transport != UpstreamTransport.STDIO else None,
        headers_refs_json=json.dumps(final_headers),
        startup_mode=preset.startup_mode,
        tags_json=json.dumps(list(preset.tags)),
    )

    granted_roles = await grant_upstream_access_rules(
        conn,
        server_id=server.id,
        role_slugs=roles_to_grant,
        machine_slug=machine_slug,
    )
    await _reload_policy_if_present(conn, policy_engine)

    if server.enabled and registry is not None:
        runtime_warning = await _register_server_safe(
            server=server,
            registry=registry,
            vault_resolver=vault_resolver,
            pool_health_adapter=pool_health_adapter,
            supervisor=supervisor,
            redactor=redactor,
        )

    return {
        "server": server,
        "preset": preset.to_dict(),
        "granted_roles": granted_roles,
        "already_installed": already_installed,
        "runtime_warning": runtime_warning,
    }


async def _register_server_safe(
    *,
    server: UpstreamServer,
    registry: Any,
    vault_resolver: Any | None,
    pool_health_adapter: Any | None,
    supervisor: Any | None,
    redactor: Any | None,
) -> str | None:
    try:
        env_refs = json.loads(server.env_refs_json or "{}")
        headers_refs = json.loads(server.headers_refs_json or "{}")
        resolved_env = vault_resolver.resolve_mapping(env_refs) if (vault_resolver and env_refs) else {}
        resolved_headers = vault_resolver.resolve_mapping(headers_refs) if (vault_resolver and headers_refs) else {}
        spec = UpstreamSpec.from_server(
            server,
            resolved_env=resolved_env,
            resolved_headers=resolved_headers,
        )
        await registry.add_upstream(
            spec,
            server_id=server.id,
            sync_catalog=(server.startup_mode == StartupMode.EAGER),
            broadcast=True,
            replace_if_exists=True,
        )
        if supervisor is not None and pool_health_adapter is not None and spec.transport == "stdio":
            with suppress(Exception):
                tracker = pool_health_adapter.get_tracker(spec.slug)
                supervisor.register(tracker, ping_fn=None)
        return None
    except Exception as exc:
        msg = redactor.scrub_str(str(exc)) if redactor is not None else str(exc)
        if pool_health_adapter is not None:
            with suppress(Exception):
                pool_health_adapter.get_tracker(server.slug).transition_to(
                    UpstreamHealthState.FAILED,
                    reason=f"preset_register_failed:{msg}",
                    allow_same=True,
                )
        return msg


async def install_all_essential_presets(
    conn: aiosqlite.Connection,
    *,
    policy_engine: Any | None = None,
    registry: Any | None = None,
    vault_resolver: Any | None = None,
    pool_health_adapter: Any | None = None,
    supervisor: Any | None = None,
    redactor: Any | None = None,
) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    for preset in RECOMMENDED_MCP_PRESETS:
        if not preset.essential:
            continue
        ready, _ = check_preset_runtime(preset)
        if not ready:
            continue
        res = await install_mcp_preset(
            conn,
            preset_id=preset.id,
            enabled=True,
            policy_engine=policy_engine,
            registry=registry,
            vault_resolver=vault_resolver,
            pool_health_adapter=pool_health_adapter,
            supervisor=supervisor,
            redactor=redactor,
        )
        results.append(res)
    return results


async def seed_default_research_mcps_if_needed(
    conn: aiosqlite.Connection,
    *,
    policy_engine: Any | None = None,
) -> list[str]:
    """One-time safe auto-seeding of verified zero-key essential MCPs on an empty DB."""
    if os.getenv("PYTEST_CURRENT_TEST") or os.getenv("ORS_SKIP_DEFAULT_MCPS") == "1":
        return []
    prefs = await get_studio_preferences(conn)
    if prefs.get("default_mcps_seeded"):
        return []

    existing_servers = await UpstreamServerRepository(conn).list_all()
    if existing_servers:
        await update_studio_preferences(conn, {"default_mcps_seeded": True})
        return []

    seeded: list[str] = []
    for preset in RECOMMENDED_MCP_PRESETS:
        if not preset.essential or preset.requires_api_key or preset.needs_path_config:
            continue
        ready, _ = check_preset_runtime(preset)
        if not ready:
            continue
        await install_mcp_preset(
            conn,
            preset_id=preset.id,
            enabled=True,
            policy_engine=policy_engine,
        )
        seeded.append(preset.slug)

    await update_studio_preferences(conn, {"default_mcps_seeded": True})
    return seeded


async def scaffold_default_roles_for_machine(
    conn: aiosqlite.Connection,
    machine_id: str,
    machine_slug: str,
    *,
    grant_installed_presets: bool = True,
) -> list[Any]:
    """Create missing `DEFAULT_STUDIO_ROLES` on a machine and optionally grant installed presets."""
    a_repo = AgentRepository(conn)
    existing_slugs = {a.slug for a in await a_repo.list_by_machine(machine_id)}
    for role_slug, role_name in DEFAULT_STUDIO_ROLES:
        if role_slug not in existing_slugs:
            await a_repo.create(
                machine_id=machine_id,
                slug=role_slug,
                display_name=role_name,
            )

    if grant_installed_presets:
        presets_by_slug = {p.slug: p for p in RECOMMENDED_MCP_PRESETS}
        enabled_servers = await UpstreamServerRepository(conn).list_all(enabled_only=True)
        for srv in enabled_servers:
            preset = presets_by_slug.get(srv.slug)
            if preset is None:
                continue
            await grant_upstream_access_rules(
                conn,
                server_id=srv.id,
                role_slugs=preset.recommended_roles,
                machine_slug=machine_slug,
            )

    return await a_repo.list_by_machine(machine_id)
