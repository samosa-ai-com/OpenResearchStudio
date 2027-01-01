"""Clients API router: Machines, Agents & Client Tokens (`docs/API_SPEC.md` §7)."""

from __future__ import annotations

import ipaddress
import json
import sqlite3
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import aiosqlite
import structlog
from fastapi import APIRouter, Query, Request, status

from openresearchstudio.api.deps import (
    AdminAuthDep,
    get_db_conn,
    get_discovery_middleware,
    get_policy_engine,
    get_registry,
)
from openresearchstudio.api.errors import ApiError
from openresearchstudio.api.schemas import (
    AgentCreateRequest,
    AgentDeleteResponse,
    AgentDTO,
    AgentListResponse,
    AgentUpdateRequest,
    ClearanceTier,
    ClientTokenCreateRequest,
    ClientTokenCreateResponse,
    ClientTokenDeleteResponse,
    ClientTokenDTO,
    ClientTokenListResponse,
    ClientTokenRotateRequest,
    ClientTokenRotateResponse,
    GlobalClientTokenDTO,
    GlobalClientTokenListResponse,
    MachineCreateRequest,
    MachineDeleteResponse,
    MachineDTO,
    MachineListResponse,
    MachineUpdateRequest,
    TokenReassignMachineRequest,
    TokenReassignMachineResponse,
)
from openresearchstudio.auth.models import Principal
from openresearchstudio.auth.policy import PolicyEngine
from openresearchstudio.auth.tokens import (
    generate_client_token,
    issue_client_token,
    revoke_client_token,
)
from openresearchstudio.db.repositories import (
    AccessRuleRepository,
    Agent,
    AgentRepository,
    ClientToken,
    ClientTokenRepository,
    ClientType,
    DiscoveryMode,
    Machine,
    MachineRepository,
    UpstreamServerRepository,
    new_uuid7,
    utc_now_iso,
)
from openresearchstudio.studio.mcp_presets import (
    DEFAULT_STUDIO_ROLES,
    scaffold_default_roles_for_machine,
)

logger = structlog.get_logger("openresearchstudio.api.clients")

router = APIRouter(tags=["clients"])


def _safe_json_loads(raw: str | None, default: Any) -> Any:
    if raw is None:
        return default
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return default


def _format_utc_iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _parse_future_iso(raw: str) -> str:
    candidate = raw.strip()
    if candidate.endswith("Z"):
        candidate = candidate[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(candidate)
    except ValueError as exc:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            f"Invalid ISO-8601 timestamp: {raw!r}",
            details={"field": "expires_at"},
        ) from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    if dt <= datetime.now(UTC):
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            "expires_at must be in the future",
            details={"field": "expires_at"},
        )
    return _format_utc_iso(dt)


def _resolve_expiry(expires_at: str | None, ttl_days: int | None) -> str | None:
    if expires_at is not None and ttl_days is not None:
        raise ApiError(
            400,
            "VALIDATION_ERROR",
            "Provide either expires_at or ttl_days, not both",
        )
    if expires_at is not None:
        return _parse_future_iso(expires_at)
    if ttl_days is not None:
        return _format_utc_iso(datetime.now(UTC) + timedelta(days=ttl_days))
    return None


def _validate_cidrs(cidrs: list[str] | None) -> list[str] | None:
    if cidrs is None:
        return None
    cleaned: list[str] = []
    for entry in cidrs:
        stripped = entry.strip()
        if not stripped:
            raise ApiError(
                400,
                "VALIDATION_ERROR",
                "CIDR entry must not be empty",
                details={"field": "allowed_cidrs"},
            )
        try:
            ipaddress.ip_network(stripped, strict=False)
        except ValueError as exc:
            raise ApiError(
                400,
                "VALIDATION_ERROR",
                f"Invalid CIDR entry: {entry!r}",
                details={"field": "allowed_cidrs"},
            ) from exc
        cleaned.append(stripped)
    return cleaned


async def _reload_policy(conn: aiosqlite.Connection, policy_engine: PolicyEngine) -> None:
    await policy_engine.reload(
        server_repo=UpstreamServerRepository(conn),
        machine_repo=MachineRepository(conn),
        agent_repo=AgentRepository(conn),
        token_repo=ClientTokenRepository(conn),
        rule_repo=AccessRuleRepository(conn),
    )


def _token_status(token: ClientToken, now_iso: str) -> Literal["active", "expired", "revoked"]:
    if token.revoked_at is not None:
        return "revoked"
    if token.expires_at is not None and token.expires_at <= now_iso:
        return "expired"
    return "active"


def _to_token_dto(token: ClientToken, *, now_iso: str | None = None) -> ClientTokenDTO:
    now = now_iso or utc_now_iso()
    return ClientTokenDTO(
        id=token.id,
        agent_id=token.agent_id,
        label=token.label,
        token_prefix=token.token_prefix,
        expires_at=token.expires_at,
        revoked_at=token.revoked_at,
        last_used_at=token.last_used_at,
        last_ip=token.last_ip,
        created_at=token.created_at,
        status=_token_status(token, now),
    )


async def _to_agent_dto(
    conn: aiosqlite.Connection,
    agent: Agent,
    machine: Machine,
    policy_engine: PolicyEngine,
) -> AgentDTO:
    now = utc_now_iso()
    tokens = await ClientTokenRepository(conn).list_by_agent(agent.id)
    active_token_count = sum(1 for t in tokens if _token_status(t, now) == "active")

    servers = await UpstreamServerRepository(conn).list_all(enabled_only=True)
    tools_rows = await (
        await conn.execute(
            "SELECT server_id, original_name FROM discovered_tools"
        )
    ).fetchall()
    tools_by_server: dict[str, list[str]] = {}
    for row in tools_rows:
        tools_by_server.setdefault(str(row["server_id"]), []).append(str(row["original_name"]))

    principal = Principal(
        machine_id=machine.id,
        machine_slug=machine.slug,
        agent_id=agent.id,
        agent_slug=agent.slug,
        token_id="preview",
        token_prefix="ors_preview",
        discovery_mode=agent.discovery_mode,
        pinned_tools=tuple(_safe_json_loads(agent.pinned_tools_json, [])),
        allowed_cidrs=tuple(_safe_json_loads(machine.allowed_cidrs_json, []) or ()),
    )

    effective_server_count = 0
    effective_tool_count = 0
    for srv in servers:
        srv_tools = tools_by_server.get(srv.id, [])
        allowed_tools_for_srv = 0
        for tool_name in srv_tools:
            if policy_engine.is_allowed(
                principal,
                srv.id,
                "tool",
                tool_name,
            ).allowed:
                allowed_tools_for_srv += 1
        effective_tool_count += allowed_tools_for_srv
        if allowed_tools_for_srv > 0 or policy_engine.is_allowed(
            principal,
            srv.id,
            "tool",
            "*",
        ).allowed:
            effective_server_count += 1

    return AgentDTO(
        id=agent.id,
        machine_id=agent.machine_id,
        machine_slug=machine.slug,
        machine_display_name=machine.display_name,
        slug=agent.slug,
        display_name=agent.display_name,
        client_type=agent.client_type,
        discovery_mode=agent.discovery_mode,
        pinned_tools=_safe_json_loads(agent.pinned_tools_json, []),
        enabled=agent.enabled,
        last_seen_at=agent.last_seen_at,
        created_at=agent.created_at,
        updated_at=agent.updated_at,
        active_token_count=active_token_count,
        effective_server_count=effective_server_count,
        effective_tool_count=effective_tool_count,
    )


async def _to_machine_dto(
    conn: aiosqlite.Connection,
    machine: Machine,
    policy_engine: PolicyEngine,
    *,
    include_agents: bool = False,
) -> MachineDTO:
    agents = await AgentRepository(conn).list_by_machine(machine.id)
    rules = await AccessRuleRepository(conn).list_for_scope("machine", machine.id)
    servers = await UpstreamServerRepository(conn).list_all(enabled_only=True)
    enabled_ids = {s.id for s in servers}
    allowed_server_ids = {
        r.server_id
        for r in rules
        if r.server_id in enabled_ids and r.effect.value == "allow"
    }

    agent_dtos: list[AgentDTO] | None = None
    if include_agents:
        agent_dtos = [
            await _to_agent_dto(conn, ag, machine, policy_engine) for ag in agents
        ]

    raw_tier = machine.clearance_tier
    clearance_tier: ClearanceTier = (
        raw_tier
        if raw_tier in ("cloud", "zdr", "local-only", "hipaa-baa-verified")
        else "cloud"
    )
    return MachineDTO(
        id=machine.id,
        slug=machine.slug,
        display_name=machine.display_name,
        os_hint=machine.os_hint,
        allowed_cidrs=_safe_json_loads(machine.allowed_cidrs_json, None),
        clearance_tier=clearance_tier,
        enabled=machine.enabled,
        last_seen_at=machine.last_seen_at,
        created_at=machine.created_at,
        updated_at=machine.updated_at,
        agent_count=len(agents),
        allowed_server_count=len(allowed_server_ids),
        agents=agent_dtos,
    )


# ---------------------------------------------------------------------------
# Machines
# ---------------------------------------------------------------------------


@router.get("/machines", response_model=MachineListResponse)
async def list_machines(
    request: Request,
    _principal: AdminAuthDep,
    include_agents: bool = Query(default=False),
    enabled: bool | None = Query(default=None),
    q: str | None = Query(default=None),
) -> MachineListResponse:
    conn = get_db_conn(request)
    policy_engine = get_policy_engine(request)
    machines = await MachineRepository(conn).list_all()
    q_lower = q.strip().lower() if q else None

    items: list[MachineDTO] = []
    for m in machines:
        if enabled is not None and m.enabled != enabled:
            continue
        if q_lower and q_lower not in f"{m.slug} {m.display_name}".lower():
            continue
        items.append(
            await _to_machine_dto(conn, m, policy_engine, include_agents=include_agents)
        )
    return MachineListResponse(items=items, total=len(items))


@router.post("/machines", response_model=MachineDTO, status_code=status.HTTP_201_CREATED)
async def create_machine(
    request: Request,
    body: MachineCreateRequest,
    _principal: AdminAuthDep,
) -> MachineDTO:
    cleaned_cidrs = _validate_cidrs(body.allowed_cidrs)
    conn = get_db_conn(request)
    repo = MachineRepository(conn)
    if await repo.get_by_slug(body.slug) is not None:
        raise ApiError(
            409,
            "SLUG_ALREADY_EXISTS",
            f"Machine slug {body.slug!r} already exists",
            details={"field": "slug"},
        )

    created = await repo.create(
        slug=body.slug,
        display_name=body.display_name.strip(),
        os_hint=body.os_hint,
        allowed_cidrs_json=(
            json.dumps(cleaned_cidrs) if cleaned_cidrs is not None else None
        ),
        enabled=body.enabled,
    )
    if body.scaffold_default_roles:
        await scaffold_default_roles_for_machine(conn, created.id, created.slug)
    policy_engine = get_policy_engine(request)
    await _reload_policy(conn, policy_engine)
    return await _to_machine_dto(conn, created, policy_engine, include_agents=True)


@router.get("/machines/{machine_id}", response_model=MachineDTO)
async def get_machine(
    request: Request,
    machine_id: str,
    _principal: AdminAuthDep,
) -> MachineDTO:
    conn = get_db_conn(request)
    machine = await MachineRepository(conn).get_by_id(machine_id)
    if machine is None:
        raise ApiError(404, "NOT_FOUND", f"Machine {machine_id!r} not found")
    return await _to_machine_dto(
        conn, machine, get_policy_engine(request), include_agents=True
    )


@router.patch("/machines/{machine_id}", response_model=MachineDTO)
async def update_machine(
    request: Request,
    machine_id: str,
    body: MachineUpdateRequest,
    _principal: AdminAuthDep,
) -> MachineDTO:
    conn = get_db_conn(request)
    repo = MachineRepository(conn)
    existing = await repo.get_by_id(machine_id)
    if existing is None:
        raise ApiError(404, "NOT_FOUND", f"Machine {machine_id!r} not found")

    raw_updates = body.model_dump(exclude_unset=True)
    if (
        "slug" in raw_updates
        and raw_updates["slug"] != existing.slug
        and await repo.get_by_slug(raw_updates["slug"]) is not None
    ):
        raise ApiError(
            409,
            "SLUG_ALREADY_EXISTS",
            f"Machine slug {raw_updates['slug']!r} already exists",
            details={"field": "slug"},
        )

    db_updates: dict[str, Any] = {}
    for key, val in raw_updates.items():
        if key == "allowed_cidrs":
            cleaned = _validate_cidrs(val)
            db_updates["allowed_cidrs_json"] = (
                json.dumps(cleaned) if cleaned is not None else None
            )
        elif key == "display_name" and isinstance(val, str):
            db_updates[key] = val.strip()
        else:
            db_updates[key] = val

    updated = await repo.update(machine_id, **db_updates) if db_updates else existing
    if updated is None:
        raise ApiError(404, "NOT_FOUND", f"Machine {machine_id!r} not found")

    policy_engine = get_policy_engine(request)
    await _reload_policy(conn, policy_engine)
    if "enabled" in raw_updates or "allowed_cidrs" in raw_updates or "slug" in raw_updates:
        await get_registry(request).notify_policy_changed()

    return await _to_machine_dto(conn, updated, policy_engine, include_agents=True)


@router.delete("/machines/{machine_id}", response_model=MachineDeleteResponse)
async def delete_machine(
    request: Request,
    machine_id: str,
    _principal: AdminAuthDep,
) -> MachineDeleteResponse:
    conn = get_db_conn(request)
    repo = MachineRepository(conn)
    existing = await repo.get_by_id(machine_id)
    if existing is None:
        raise ApiError(404, "NOT_FOUND", f"Machine {machine_id!r} not found")

    agents = await AgentRepository(conn).list_by_machine(machine_id)
    discovery_mw = get_discovery_middleware(request)
    if discovery_mw is not None:
        for ag in agents:
            discovery_mw.manager.invalidate_agent(ag.id)

    await repo.delete(machine_id)
    await _reload_policy(conn, get_policy_engine(request))
    await get_registry(request).notify_policy_changed()
    return MachineDeleteResponse(id=existing.id, slug=existing.slug, deleted=True)


# ---------------------------------------------------------------------------
# Agents
# ---------------------------------------------------------------------------


@router.get("/agents", response_model=AgentListResponse)
async def list_agents(
    request: Request,
    _principal: AdminAuthDep,
    machine_id: str | None = Query(default=None),
    enabled: bool | None = Query(default=None),
    client_type: ClientType | None = None,
    discovery_mode: DiscoveryMode | None = None,
    q: str | None = None,
) -> AgentListResponse:
    conn = get_db_conn(request)
    policy_engine = get_policy_engine(request)
    machines_by_id = {m.id: m for m in await MachineRepository(conn).list_all()}
    agents = (
        await AgentRepository(conn).list_by_machine(machine_id)
        if machine_id is not None
        else await AgentRepository(conn).list_all()
    )
    q_lower = q.strip().lower() if q else None

    items: list[AgentDTO] = []
    for ag in agents:
        if enabled is not None and ag.enabled != enabled:
            continue
        if client_type is not None and ag.client_type != client_type:
            continue
        if discovery_mode is not None and ag.discovery_mode != discovery_mode:
            continue
        machine = machines_by_id.get(ag.machine_id)
        if machine is None:
            continue
        if q_lower and q_lower not in f"{ag.slug} {ag.display_name} {machine.slug}".lower():
            continue
        items.append(await _to_agent_dto(conn, ag, machine, policy_engine))
    return AgentListResponse(items=items, total=len(items))


@router.post(
    "/machines/{machine_id}/agents",
    response_model=AgentDTO,
    status_code=status.HTTP_201_CREATED,
)
async def create_agent(
    request: Request,
    machine_id: str,
    body: AgentCreateRequest,
    _principal: AdminAuthDep,
) -> AgentDTO:
    conn = get_db_conn(request)
    machine = await MachineRepository(conn).get_by_id(machine_id)
    if machine is None:
        raise ApiError(404, "NOT_FOUND", f"Machine {machine_id!r} not found")

    agent_repo = AgentRepository(conn)
    if await agent_repo.get_by_machine_and_slug(machine_id, body.slug) is not None:
        raise ApiError(
            409,
            "SLUG_ALREADY_EXISTS",
            f"Agent slug {body.slug!r} already exists on machine {machine.slug!r}",
            details={"field": "slug"},
        )

    created = await agent_repo.create(
        machine_id=machine_id,
        slug=body.slug,
        display_name=body.display_name.strip(),
        client_type=body.client_type,
        discovery_mode=body.discovery_mode,
        pinned_tools_json=json.dumps(body.pinned_tools),
        enabled=body.enabled,
    )
    policy_engine = get_policy_engine(request)
    await _reload_policy(conn, policy_engine)
    return await _to_agent_dto(conn, created, machine, policy_engine)


@router.get("/agents/{agent_id}", response_model=AgentDTO)
async def get_agent(
    request: Request,
    agent_id: str,
    _principal: AdminAuthDep,
) -> AgentDTO:
    conn = get_db_conn(request)
    agent = await AgentRepository(conn).get_by_id(agent_id)
    if agent is None:
        raise ApiError(404, "NOT_FOUND", f"Agent {agent_id!r} not found")
    machine = await MachineRepository(conn).get_by_id(agent.machine_id)
    if machine is None:
        raise ApiError(404, "NOT_FOUND", f"Machine {agent.machine_id!r} not found")
    return await _to_agent_dto(conn, agent, machine, get_policy_engine(request))


@router.patch("/agents/{agent_id}", response_model=AgentDTO)
async def update_agent(
    request: Request,
    agent_id: str,
    body: AgentUpdateRequest,
    _principal: AdminAuthDep,
) -> AgentDTO:
    conn = get_db_conn(request)
    agent_repo = AgentRepository(conn)
    existing = await agent_repo.get_by_id(agent_id)
    if existing is None:
        raise ApiError(404, "NOT_FOUND", f"Agent {agent_id!r} not found")

    raw_updates = body.model_dump(exclude_unset=True)
    if (
        "slug" in raw_updates
        and raw_updates["slug"] != existing.slug
        and await agent_repo.get_by_machine_and_slug(
            existing.machine_id, raw_updates["slug"]
        )
        is not None
    ):
        raise ApiError(
            409,
            "SLUG_ALREADY_EXISTS",
            f"Agent slug {raw_updates['slug']!r} already exists on this machine",
            details={"field": "slug"},
        )

    db_updates: dict[str, Any] = {}
    for key, val in raw_updates.items():
        if key == "pinned_tools":
            db_updates["pinned_tools_json"] = json.dumps(val)
        elif key == "display_name" and isinstance(val, str):
            db_updates[key] = val.strip()
        else:
            db_updates[key] = val

    updated = await agent_repo.update(agent_id, **db_updates) if db_updates else existing
    if updated is None:
        raise ApiError(404, "NOT_FOUND", f"Agent {agent_id!r} not found")

    policy_engine = get_policy_engine(request)
    await _reload_policy(conn, policy_engine)

    if any(k in raw_updates for k in ("discovery_mode", "pinned_tools", "enabled")):
        discovery_mw = get_discovery_middleware(request)
        if discovery_mw is not None:
            discovery_mw.manager.invalidate_agent(agent_id)
        await get_registry(request).notify_policy_changed()

    machine = await MachineRepository(conn).get_by_id(updated.machine_id)
    if machine is None:
        raise ApiError(404, "NOT_FOUND", f"Machine {updated.machine_id!r} not found")
    return await _to_agent_dto(conn, updated, machine, policy_engine)


@router.delete("/agents/{agent_id}", response_model=AgentDeleteResponse)
async def delete_agent(
    request: Request,
    agent_id: str,
    _principal: AdminAuthDep,
) -> AgentDeleteResponse:
    conn = get_db_conn(request)
    agent_repo = AgentRepository(conn)
    existing = await agent_repo.get_by_id(agent_id)
    if existing is None:
        raise ApiError(404, "NOT_FOUND", f"Agent {agent_id!r} not found")

    discovery_mw = get_discovery_middleware(request)
    if discovery_mw is not None:
        discovery_mw.manager.invalidate_agent(agent_id)

    await agent_repo.delete(agent_id)
    await _reload_policy(conn, get_policy_engine(request))
    await get_registry(request).notify_policy_changed()
    return AgentDeleteResponse(id=existing.id, slug=existing.slug, deleted=True)


# ---------------------------------------------------------------------------
# Client Tokens
# ---------------------------------------------------------------------------


@router.get("/agents/{agent_id}/tokens", response_model=ClientTokenListResponse)
async def list_agent_tokens(
    request: Request,
    agent_id: str,
    _principal: AdminAuthDep,
    include_revoked: bool = Query(default=False),
) -> ClientTokenListResponse:
    conn = get_db_conn(request)
    if await AgentRepository(conn).get_by_id(agent_id) is None:
        raise ApiError(404, "NOT_FOUND", f"Agent {agent_id!r} not found")

    now = utc_now_iso()
    tokens = await ClientTokenRepository(conn).list_by_agent(agent_id)
    items = [
        _to_token_dto(t, now_iso=now)
        for t in tokens
        if include_revoked or t.revoked_at is None
    ]
    return ClientTokenListResponse(items=items, total=len(items))


@router.post(
    "/agents/{agent_id}/tokens",
    response_model=ClientTokenCreateResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_agent_token(
    request: Request,
    agent_id: str,
    body: ClientTokenCreateRequest,
    _principal: AdminAuthDep,
) -> ClientTokenCreateResponse:
    conn = get_db_conn(request)
    agent = await AgentRepository(conn).get_by_id(agent_id)
    if agent is None:
        raise ApiError(404, "NOT_FOUND", f"Agent {agent_id!r} not found")

    label = body.label.strip()
    if not label:
        raise ApiError(400, "VALIDATION_ERROR", "Token label must not be empty")

    expires_at = _resolve_expiry(body.expires_at, body.ttl_days)
    issued = await issue_client_token(
        ClientTokenRepository(conn),
        agent_id=agent_id,
        label=label,
        expires_at=expires_at,
    )
    await _reload_policy(conn, get_policy_engine(request))
    logger.warning(
        "client_token.issued_once",
        token_id=issued.record.id,
        token_prefix=issued.record.token_prefix,
        agent_id=agent.id,
        machine_id=agent.machine_id,
        label=issued.record.label,
    )
    return ClientTokenCreateResponse(
        token_record=_to_token_dto(issued.record),
        token=issued.plaintext,
    )


@router.get("/tokens", response_model=GlobalClientTokenListResponse)
async def list_all_tokens(
    request: Request,
    _principal: AdminAuthDep,
    include_revoked: bool = Query(default=False),
    status_filter: Literal["all", "active", "expired", "revoked"] | None = Query(
        default=None, alias="status"
    ),
    machine_id: str | None = Query(default=None),
    agent_id: str | None = Query(default=None),
) -> GlobalClientTokenListResponse:
    """List client tokens across all devices and roles with origin & usage metadata."""
    conn = get_db_conn(request)
    now = utc_now_iso()
    machines_by_id = {m.id: m for m in await MachineRepository(conn).list_all()}
    agents_by_id = {a.id: a for a in await AgentRepository(conn).list_all()}
    tokens = await ClientTokenRepository(conn).list_all()

    call_counts: dict[str, int] = {}
    try:
        cur = await conn.execute(
            """
            SELECT token_prefix, COUNT(*) AS cnt
            FROM audit_logs
            WHERE token_prefix IS NOT NULL AND token_prefix != ''
            GROUP BY token_prefix
            """
        )
        for row in await cur.fetchall():
            call_counts[str(row["token_prefix"])] = int(row["cnt"])
        await cur.close()
    except Exception:
        call_counts = {}

    scoped: list[GlobalClientTokenDTO] = []
    for tok in tokens:
        agent = agents_by_id.get(tok.agent_id)
        if agent is None:
            continue
        machine = machines_by_id.get(agent.machine_id)
        if machine is None:
            continue
        if machine_id is not None and machine.id != machine_id:
            continue
        if agent_id is not None and agent.id != agent_id:
            continue
        tok_status = _token_status(tok, now)
        scoped.append(
            GlobalClientTokenDTO(
                id=tok.id,
                agent_id=tok.agent_id,
                label=tok.label,
                token_prefix=tok.token_prefix,
                expires_at=tok.expires_at,
                revoked_at=tok.revoked_at,
                last_used_at=tok.last_used_at,
                last_ip=tok.last_ip,
                created_at=tok.created_at,
                status=tok_status,
                agent_slug=agent.slug,
                agent_display_name=agent.display_name,
                agent_enabled=agent.enabled,
                machine_id=machine.id,
                machine_slug=machine.slug,
                machine_display_name=machine.display_name,
                machine_enabled=machine.enabled,
                call_count=call_counts.get(tok.token_prefix, 0),
                is_remote_device=(machine.slug != "local"),
            )
        )

    active_count = sum(1 for item in scoped if item.status == "active")
    expired_count = sum(1 for item in scoped if item.status == "expired")
    revoked_count = sum(1 for item in scoped if item.status == "revoked")

    if status_filter in ("active", "expired", "revoked"):
        filtered = [item for item in scoped if item.status == status_filter]
    elif status_filter == "all" or include_revoked:
        filtered = list(scoped)
    else:
        filtered = [item for item in scoped if item.status != "revoked"]

    status_rank = {"active": 0, "expired": 1, "revoked": 2}
    filtered.sort(
        key=lambda item: (
            -status_rank.get(item.status, 3),
            item.last_used_at or "",
            item.created_at,
        ),
        reverse=True,
    )
    return GlobalClientTokenListResponse(
        items=filtered,
        total=len(filtered),
        active_count=active_count,
        revoked_count=revoked_count,
        expired_count=expired_count,
    )


@router.post(
    "/tokens/{token_id}/rotate",
    response_model=ClientTokenRotateResponse,
    status_code=status.HTTP_201_CREATED,
)
async def rotate_token(
    request: Request,
    token_id: str,
    body: ClientTokenRotateRequest,
    _principal: AdminAuthDep,
) -> ClientTokenRotateResponse:
    conn = get_db_conn(request)
    token_repo = ClientTokenRepository(conn)
    old = await token_repo.get_by_id(token_id)
    if old is None:
        raise ApiError(404, "NOT_FOUND", f"Client token {token_id!r} not found")
    if old.revoked_at is not None:
        raise ApiError(409, "CONFLICT", "Cannot rotate an already revoked token")

    new_expires_at = _resolve_expiry(body.expires_at, body.ttl_days)
    new_label = (body.label.strip() if body.label is not None else f"{old.label} (rotated)")[:64]
    if not new_label:
        raise ApiError(400, "VALIDATION_ERROR", "Token label must not be empty")

    plaintext, prefix, token_hash = generate_client_token()
    new_id = new_uuid7()
    now_dt = datetime.now(UTC)
    now_iso = _format_utc_iso(now_dt)

    previous_valid_until: str | None = None
    if body.overlap_minutes > 0:
        overlap_deadline_dt = now_dt + timedelta(minutes=body.overlap_minutes)
        if old.expires_at is not None:
            old_exp_str = (
                old.expires_at[:-1] + "+00:00"
                if old.expires_at.endswith("Z")
                else old.expires_at
            )
            try:
                old_exp_dt = datetime.fromisoformat(old_exp_str)
                if old_exp_dt.tzinfo is None:
                    old_exp_dt = old_exp_dt.replace(tzinfo=UTC)
                effective_dt = min(old_exp_dt, overlap_deadline_dt)
            except ValueError:
                effective_dt = overlap_deadline_dt
        else:
            effective_dt = overlap_deadline_dt
        previous_valid_until = _format_utc_iso(effective_dt)

    await conn.execute("BEGIN IMMEDIATE")
    try:
        await conn.execute(
            """
            INSERT INTO client_tokens (
                id, agent_id, label, token_prefix, token_hash,
                expires_at, revoked_at, last_used_at, last_ip, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)
            """,
            (new_id, old.agent_id, new_label, prefix, token_hash, new_expires_at, now_iso),
        )
        if body.overlap_minutes == 0:
            await conn.execute(
                "UPDATE client_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?",
                (now_iso, old.id),
            )
        else:
            await conn.execute(
                "UPDATE client_tokens SET expires_at = ? WHERE id = ?",
                (previous_valid_until, old.id),
            )
        await conn.commit()
    except Exception:
        await conn.rollback()
        raise

    new_record = await token_repo.get_by_id(new_id)
    updated_old = await token_repo.get_by_id(old.id)
    if new_record is None or updated_old is None:
        raise ApiError(409, "CONFLICT", "Token changed concurrently during rotation. Please refresh and try again.")

    await _reload_policy(conn, get_policy_engine(request))
    logger.warning(
        "client_token.rotated",
        old_token_prefix=old.token_prefix,
        new_token_prefix=new_record.token_prefix,
        overlap_minutes=body.overlap_minutes,
        previous_token_valid_until=previous_valid_until,
    )
    return ClientTokenRotateResponse(
        new_token_record=_to_token_dto(new_record, now_iso=now_iso),
        token=plaintext,
        previous_token=_to_token_dto(updated_old, now_iso=now_iso),
        overlap_minutes=body.overlap_minutes,
        previous_token_valid_until=previous_valid_until,
    )


@router.post(
    "/tokens/{token_id}/reassign-machine",
    response_model=TokenReassignMachineResponse,
)
async def reassign_token_machine(
    request: Request,
    token_id: str,
    body: TokenReassignMachineRequest,
    _principal: AdminAuthDep,
) -> TokenReassignMachineResponse:
    """Atomically promote/move an existing client token to a new or existing remote device profile."""
    conn = get_db_conn(request)
    token_repo = ClientTokenRepository(conn)
    agent_repo = AgentRepository(conn)
    machine_repo = MachineRepository(conn)

    cleaned_cidrs: list[str] | None = None
    clean_display_name = ""
    if body.mode == "create":
        clean_display_name = (body.machine_display_name or "").strip()
        if not body.machine_slug or not clean_display_name:
            raise ApiError(
                400,
                "VALIDATION_ERROR",
                "machine_slug and non-blank machine_display_name are required when mode='create'",
            )
        cleaned_cidrs = _validate_cidrs(body.allowed_cidrs)
    else:
        if not body.target_machine_id:
            raise ApiError(
                400,
                "VALIDATION_ERROR",
                "target_machine_id is required when mode='existing'",
            )

    now_iso = utc_now_iso()
    new_token_plaintext: str | None = None
    active_token_id = token_id
    target_machine_id = ""
    target_agent_id = ""
    old_agent_id = ""
    old_machine_slug = ""
    old_token_prefix = ""
    created_new_machine = False
    created_new_agent = False

    await conn.execute("BEGIN IMMEDIATE")
    try:
        cur = await conn.execute(
            "SELECT * FROM client_tokens WHERE id = ?",
            (token_id,),
        )
        tok_row = await cur.fetchone()
        await cur.close()
        if tok_row is None:
            await conn.rollback()
            raise ApiError(404, "NOT_FOUND", f"Client token {token_id!r} not found")
        if tok_row["revoked_at"] is not None:
            await conn.rollback()
            raise ApiError(409, "CONFLICT", "Cannot reassign a revoked token")
        old_agent_id = str(tok_row["agent_id"])
        old_token_prefix = str(tok_row["token_prefix"])
        tok_label = str(tok_row["label"])
        tok_expires_at = tok_row["expires_at"]

        cur = await conn.execute("SELECT * FROM agents WHERE id = ?", (old_agent_id,))
        old_agent_row = await cur.fetchone()
        await cur.close()
        if old_agent_row is None:
            await conn.rollback()
            raise ApiError(404, "NOT_FOUND", f"Agent {old_agent_id!r} not found")
        old_agent_slug = str(old_agent_row["slug"])
        old_agent_display = str(old_agent_row["display_name"])
        old_agent_client_type = str(old_agent_row["client_type"])
        old_agent_discovery = str(old_agent_row["discovery_mode"])
        old_agent_pinned = str(old_agent_row["pinned_tools_json"] or "[]")
        old_machine_id = str(old_agent_row["machine_id"])

        cur = await conn.execute("SELECT slug FROM machines WHERE id = ?", (old_machine_id,))
        old_machine_row = await cur.fetchone()
        await cur.close()
        old_machine_slug = str(old_machine_row["slug"]) if old_machine_row else ""

        if body.mode == "create":
            assert body.machine_slug is not None
            cur = await conn.execute(
                "SELECT id FROM machines WHERE slug = ?",
                (body.machine_slug,),
            )
            exists_row = await cur.fetchone()
            await cur.close()
            if exists_row is not None:
                await conn.rollback()
                raise ApiError(
                    409,
                    "SLUG_ALREADY_EXISTS",
                    f"Machine slug {body.machine_slug!r} already exists",
                    details={"field": "machine_slug"},
                )
            target_machine_id = new_uuid7()
            created_new_machine = True
            os_hint_val = body.os_hint.value if hasattr(body.os_hint, "value") else body.os_hint
            await conn.execute(
                """
                INSERT INTO machines (
                    id, slug, display_name, os_hint, allowed_cidrs_json,
                    enabled, last_seen_at, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 1, NULL, ?, ?)
                """,
                (
                    target_machine_id,
                    body.machine_slug,
                    clean_display_name,
                    os_hint_val,
                    json.dumps(cleaned_cidrs) if cleaned_cidrs is not None else None,
                    now_iso,
                    now_iso,
                ),
            )
            for role_slug, role_name in DEFAULT_STUDIO_ROLES:
                role_id = new_uuid7()
                if role_slug == old_agent_slug:
                    await conn.execute(
                        """
                        INSERT INTO agents (
                            id, machine_id, slug, display_name, client_type,
                            discovery_mode, pinned_tools_json, enabled, last_seen_at,
                            created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)
                        """,
                        (
                            role_id,
                            target_machine_id,
                            role_slug,
                            old_agent_display,
                            old_agent_client_type,
                            old_agent_discovery,
                            old_agent_pinned,
                            now_iso,
                            now_iso,
                        ),
                    )
                    target_agent_id = role_id
                else:
                    await conn.execute(
                        """
                        INSERT INTO agents (
                            id, machine_id, slug, display_name, client_type,
                            discovery_mode, pinned_tools_json, enabled, last_seen_at,
                            created_at, updated_at
                        ) VALUES (?, ?, ?, ?, 'custom', 'direct', '[]', 1, NULL, ?, ?)
                        """,
                        (role_id, target_machine_id, role_slug, role_name, now_iso, now_iso),
                    )
            created_new_agent = True
        else:
            cur = await conn.execute(
                "SELECT id, slug FROM machines WHERE id = ?",
                (body.target_machine_id,),
            )
            found_row = await cur.fetchone()
            await cur.close()
            if found_row is None:
                await conn.rollback()
                raise ApiError(404, "NOT_FOUND", f"Machine {body.target_machine_id!r} not found")
            target_machine_id = str(found_row["id"])
            target_machine_slug = str(found_row["slug"])
            if old_machine_slug != "local" and target_machine_slug == "local":
                await conn.rollback()
                raise ApiError(
                    403,
                    "FORBIDDEN",
                    "Cannot move a remote-device token onto the Local Workstation profile.",
                )
            cur = await conn.execute(
                "SELECT id FROM agents WHERE machine_id = ? AND slug = ?",
                (target_machine_id, old_agent_slug),
            )
            match_row = await cur.fetchone()
            await cur.close()
            if match_row is not None:
                target_agent_id = str(match_row["id"])

        if not target_agent_id:
            target_agent_id = new_uuid7()
            created_new_agent = True
            await conn.execute(
                """
                INSERT INTO agents (
                    id, machine_id, slug, display_name, client_type,
                    discovery_mode, pinned_tools_json, enabled, last_seen_at,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)
                """,
                (
                    target_agent_id,
                    target_machine_id,
                    old_agent_slug,
                    old_agent_display,
                    old_agent_client_type,
                    old_agent_discovery,
                    old_agent_pinned,
                    now_iso,
                    now_iso,
                ),
            )

        if created_new_machine:
            cur = await conn.execute(
                "SELECT server_id, capability_type, target_pattern, effect "
                "FROM access_rules WHERE scope_type = 'machine' AND scope_id = ?",
                (old_machine_id,),
            )
            machine_rules = await cur.fetchall()
            await cur.close()
            for rule in machine_rules:
                await conn.execute(
                    """
                    INSERT OR IGNORE INTO access_rules (
                        id, scope_type, scope_id, server_id, capability_type,
                        target_pattern, effect, created_at
                    ) VALUES (?, 'machine', ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_uuid7(),
                        target_machine_id,
                        rule["server_id"],
                        rule["capability_type"],
                        rule["target_pattern"],
                        rule["effect"],
                        now_iso,
                    ),
                )

        if created_new_agent and old_agent_id != target_agent_id:
            cur = await conn.execute(
                "SELECT server_id, capability_type, target_pattern, effect "
                "FROM access_rules WHERE scope_type = 'agent' AND scope_id = ?",
                (old_agent_id,),
            )
            agent_rules = await cur.fetchall()
            await cur.close()
            for rule in agent_rules:
                await conn.execute(
                    """
                    INSERT OR IGNORE INTO access_rules (
                        id, scope_type, scope_id, server_id, capability_type,
                        target_pattern, effect, created_at
                    ) VALUES (?, 'agent', ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_uuid7(),
                        target_agent_id,
                        rule["server_id"],
                        rule["capability_type"],
                        rule["target_pattern"],
                        rule["effect"],
                        now_iso,
                    ),
                )

        if body.rotate_token:
            plaintext, prefix, token_hash = generate_client_token()
            new_id = new_uuid7()
            await conn.execute(
                """
                INSERT INTO client_tokens (
                    id, agent_id, label, token_prefix, token_hash,
                    expires_at, revoked_at, last_used_at, last_ip, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)
                """,
                (new_id, target_agent_id, tok_label, prefix, token_hash, tok_expires_at, now_iso),
            )
            upd = await conn.execute(
                "UPDATE client_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
                (now_iso, token_id),
            )
            if upd.rowcount != 1:
                await conn.rollback()
                raise ApiError(409, "CONFLICT", "Token was revoked concurrently")
            active_token_id = new_id
            new_token_plaintext = plaintext
        else:
            upd = await conn.execute(
                "UPDATE client_tokens SET agent_id = ? WHERE id = ? AND revoked_at IS NULL",
                (target_agent_id, token_id),
            )
            if upd.rowcount != 1:
                await conn.rollback()
                raise ApiError(409, "CONFLICT", "Token was revoked concurrently")
        await conn.commit()
    except sqlite3.IntegrityError as exc:
        await conn.rollback()
        logger.warning("client_token.reassign_slug_conflict", error=str(exc))
        raise ApiError(
            409,
            "SLUG_ALREADY_EXISTS",
            "A device or agent with that slug already exists.",
            details={"field": "machine_slug"},
        ) from exc
    except ApiError:
        raise
    except Exception:
        await conn.rollback()
        raise

    target_machine = await machine_repo.get_by_id(target_machine_id)
    target_agent = await agent_repo.get_by_id(target_agent_id)
    updated_tok = await token_repo.get_by_id(active_token_id)
    if target_machine is None or target_agent is None or updated_tok is None:
        raise ApiError(409, "CONFLICT", "Target device, agent, or token changed concurrently. Please refresh and try again.")

    if created_new_machine:
        try:
            await scaffold_default_roles_for_machine(
                conn, target_machine.id, target_machine.slug, grant_installed_presets=True
            )
        except Exception as exc:
            logger.warning(
                "client_token.reassign_preset_grant_failed",
                machine_slug=target_machine.slug,
                error=str(exc),
            )

    policy_engine = get_policy_engine(request)
    await _reload_policy(conn, policy_engine)
    discovery_mw = get_discovery_middleware(request)
    if discovery_mw is not None:
        discovery_mw.manager.invalidate_agent(old_agent_id)
        discovery_mw.manager.invalidate_agent(target_agent.id)
    await get_registry(request).notify_policy_changed()

    logger.info(
        "client_token.reassigned_machine",
        old_token_prefix=old_token_prefix,
        new_token_prefix=updated_tok.token_prefix,
        from_machine_slug=old_machine_slug,
        to_machine_slug=target_machine.slug,
        rotated=body.rotate_token,
    )

    call_count = 0
    try:
        cur = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM audit_logs WHERE token_prefix = ?",
            (updated_tok.token_prefix,),
        )
        row = await cur.fetchone()
        call_count = int(row["cnt"]) if row else 0
        await cur.close()
    except Exception:
        call_count = 0

    tok_dto = GlobalClientTokenDTO(
        id=updated_tok.id,
        agent_id=updated_tok.agent_id,
        label=updated_tok.label,
        token_prefix=updated_tok.token_prefix,
        expires_at=updated_tok.expires_at,
        revoked_at=updated_tok.revoked_at,
        last_used_at=updated_tok.last_used_at,
        last_ip=updated_tok.last_ip,
        created_at=updated_tok.created_at,
        status=_token_status(updated_tok, now_iso),
        agent_slug=target_agent.slug,
        agent_display_name=target_agent.display_name,
        agent_enabled=target_agent.enabled,
        machine_id=target_machine.id,
        machine_slug=target_machine.slug,
        machine_display_name=target_machine.display_name,
        machine_enabled=target_machine.enabled,
        call_count=call_count,
        is_remote_device=(target_machine.slug != "local"),
    )
    machine_dto = await _to_machine_dto(conn, target_machine, policy_engine, include_agents=True)
    agent_dto = await _to_agent_dto(conn, target_agent, target_machine, policy_engine)
    note = (
        "Minted a new token on the remote device and revoked the previous token. Update your remote harness with the new token."
        if body.rotate_token
        else "Reassigned seamlessly with zero remote reconfiguration required for unified /mcp connections."
    )
    return TokenReassignMachineResponse(
        token_record=tok_dto,
        machine=machine_dto,
        agent=agent_dto,
        rotated=body.rotate_token,
        new_token=new_token_plaintext,
        note=note,
    )


@router.post("/tokens/{token_id}/revoke", response_model=ClientTokenDTO)
async def revoke_token(
    request: Request,
    token_id: str,
    _principal: AdminAuthDep,
) -> ClientTokenDTO:
    conn = get_db_conn(request)
    token_repo = ClientTokenRepository(conn)
    existing = await token_repo.get_by_id(token_id)
    if existing is None:
        raise ApiError(404, "NOT_FOUND", f"Client token {token_id!r} not found")

    await revoke_client_token(token_repo, token_id)
    updated = await token_repo.get_by_id(token_id)
    if updated is None:
        raise ApiError(404, "NOT_FOUND", f"Client token {token_id!r} not found")
    await _reload_policy(conn, get_policy_engine(request))
    logger.info("client_token.revoked", token_id=token_id, token_prefix=updated.token_prefix)
    return _to_token_dto(updated)


@router.delete("/tokens/{token_id}", response_model=ClientTokenDeleteResponse)
async def delete_token(
    request: Request,
    token_id: str,
    _principal: AdminAuthDep,
) -> ClientTokenDeleteResponse:
    conn = get_db_conn(request)
    token_repo = ClientTokenRepository(conn)
    existing = await token_repo.get_by_id(token_id)
    if existing is None:
        raise ApiError(404, "NOT_FOUND", f"Client token {token_id!r} not found")

    await token_repo.delete(token_id)
    await _reload_policy(conn, get_policy_engine(request))
    logger.info("client_token.deleted", token_id=token_id, token_prefix=existing.token_prefix)
    return ClientTokenDeleteResponse(id=token_id, deleted=True)
