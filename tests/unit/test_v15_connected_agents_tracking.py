"""Isolated-DB tests for v0.15 connected-agent tracking, global tokens API, and role scaffolding.

Strictly uses `tmp_path` SQLite databases — NEVER touches production `state.db`.
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

from openresearchstudio.app import create_gateway_app
from openresearchstudio.auth.policy import PolicyEngine
from openresearchstudio.auth.tokens import issue_client_token
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.db.repositories import (
    AccessRuleRepository,
    AgentRepository,
    AuditLogRepository,
    AuditStatus,
    ClientTokenRepository,
    MachineRepository,
    UpstreamServerRepository,
    UpstreamTransport,
    backfill_last_seen_from_audit_logs,
)
from openresearchstudio.engine.auth_middleware import PolicyTokenVerifier
from openresearchstudio.engine.event_bus import EventBus
from openresearchstudio.studio.mcp_presets import DEFAULT_STUDIO_ROLES


def _make_cfg(tmp_path: Path) -> EnvConfig:
    return EnvConfig(
        data_dir=tmp_path,
        master_key_file=tmp_path / "master.key",
        env_file=tmp_path / ".env",
        host="127.0.0.1",
        port=8790,
        no_auth=True,
    )


@pytest.mark.asyncio
async def test_policy_token_verifier_persists_usage_throttles_emits_pulse_and_never_fails_auth(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        m_repo = MachineRepository(conn)
        a_repo = AgentRepository(conn)
        t_repo = ClientTokenRepository(conn)
        s_repo = UpstreamServerRepository(conn)
        r_repo = AccessRuleRepository(conn)

        machine = await m_repo.create(slug="local", display_name="Local Workstation")
        agent = await a_repo.create(
            machine_id=machine.id, slug="lead-researcher", display_name="Lead Researcher"
        )
        issued = await issue_client_token(t_repo, agent_id=agent.id, label="laptop")

        policy = PolicyEngine()
        await policy.reload(
            server_repo=s_repo,
            machine_repo=m_repo,
            agent_repo=a_repo,
            token_repo=t_repo,
            rule_repo=r_repo,
        )

        bus = EventBus()
        published: list[tuple[str, dict]] = []
        orig_publish = bus.publish

        def _capture(topic: str, payload: dict, **kwargs):
            published.append((topic, dict(payload)))
            return orig_publish(topic, payload, **kwargs)

        bus.publish = _capture  # type: ignore[method-assign]

        verifier = PolicyTokenVerifier(
            policy,
            db_conn=conn,
            event_bus=bus,
            touch_interval_s=60.0,
        )

        with patch(
            "openresearchstudio.engine.auth_middleware._current_client_ip",
            return_value="100.64.0.20",
        ), patch(
            "openresearchstudio.engine.auth_middleware._current_request_meta",
            return_value=("streamable_http", "ClaudeCode/1.0"),
        ):
            tok = await verifier.verify_token(issued.plaintext)
            assert tok is not None

        t_after = await t_repo.get_by_id(issued.record.id)
        a_after = await a_repo.get_by_id(agent.id)
        m_after = await m_repo.get_by_id(machine.id)
        assert t_after is not None and t_after.last_used_at is not None
        assert t_after.last_ip == "100.64.0.20"
        assert a_after is not None and a_after.last_seen_at == t_after.last_used_at
        assert m_after is not None and m_after.last_seen_at == t_after.last_used_at

        # SSE client.connected event emitted once within 60s window
        assert len(published) == 1
        assert published[0][0] == "client.connected"
        assert published[0][1]["client_ip"] == "100.64.0.20"
        assert published[0][1]["client_name"] == "ClaudeCode/1.0"
        assert published[0][1]["machine_display_name"] == "Local Workstation"

        first_ts = t_after.last_used_at

        # Second verify within throttle window & same IP does NOT rewrite or re-emit SSE pulse
        with patch(
            "openresearchstudio.engine.auth_middleware._current_client_ip",
            return_value="100.64.0.20",
        ):
            tok2 = await verifier.verify_token(issued.plaintext)
            assert tok2 is not None
        t_same = await t_repo.get_by_id(issued.record.id)
        assert t_same is not None and t_same.last_used_at == first_ts
        assert len(published) == 1

        # Changing client_ip bypasses throttle and persists new IP immediately
        with patch(
            "openresearchstudio.engine.auth_middleware._current_client_ip",
            return_value="192.0.2.99",
        ):
            tok3 = await verifier.verify_token(issued.plaintext)
            assert tok3 is not None
        t_new_ip = await t_repo.get_by_id(issued.record.id)
        assert t_new_ip is not None and t_new_ip.last_ip == "192.0.2.99"

        # DB failure during touch must NEVER break authentication
        class _BrokenConn:
            async def execute(self, *args, **kwargs):
                raise RuntimeError("sqlite locked")

            async def commit(self):
                raise RuntimeError("sqlite locked")

        verifier.set_db_conn(_BrokenConn())
        with patch(
            "openresearchstudio.engine.auth_middleware._current_client_ip",
            return_value="10.0.0.5",
        ):
            tok4 = await verifier.verify_token(issued.plaintext)
            assert tok4 is not None
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_backfill_last_seen_from_audit_logs_is_idempotent_and_preserves_newer(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        m_repo = MachineRepository(conn)
        a_repo = AgentRepository(conn)
        t_repo = ClientTokenRepository(conn)
        audit_repo = AuditLogRepository(conn)

        machine = await m_repo.create(slug="local", display_name="Local Workstation")
        agent = await a_repo.create(
            machine_id=machine.id, slug="lead-researcher", display_name="Lead Researcher"
        )
        tok_old = await issue_client_token(t_repo, agent_id=agent.id, label="laptop")
        tok_new = await issue_client_token(t_repo, agent_id=agent.id, label="desktop")

        # Older and newer audit rows for tok_old
        await audit_repo.append(
            mcp_method="tools/call",
            status=AuditStatus.OK,
            duration_ms=10,
            machine_id=machine.id,
            agent_id=agent.id,
            token_prefix=tok_old.record.token_prefix,
            client_ip="127.0.0.1",
            ts="2026-12-20T01:00:00.000Z",
        )
        await audit_repo.append(
            mcp_method="tools/call",
            status=AuditStatus.OK,
            duration_ms=12,
            machine_id=machine.id,
            agent_id=agent.id,
            token_prefix=tok_old.record.token_prefix,
            client_ip="100.64.0.20",
            ts="2026-12-30T06:33:47.620Z",
        )
        # tok_new already has a newer last_used_at than its audit entry
        await conn.execute(
            "UPDATE client_tokens SET last_used_at = ?, last_ip = ? WHERE id = ?",
            ("2026-12-31T00:00:00.000Z", "192.0.2.50", tok_new.record.id),
        )
        await conn.commit()
        await audit_repo.append(
            mcp_method="tools/call",
            status=AuditStatus.OK,
            duration_ms=8,
            machine_id=machine.id,
            agent_id=agent.id,
            token_prefix=tok_new.record.token_prefix,
            client_ip="10.0.0.1",
            ts="2026-12-29T00:00:00.000Z",
        )

        updated_first = await backfill_last_seen_from_audit_logs(conn)
        assert updated_first == 1

        t_old_after = await t_repo.get_by_id(tok_old.record.id)
        t_new_after = await t_repo.get_by_id(tok_new.record.id)
        a_after = await a_repo.get_by_id(agent.id)
        m_after = await m_repo.get_by_id(machine.id)

        assert t_old_after is not None
        assert t_old_after.last_used_at == "2026-12-30T06:33:47.620Z"
        assert t_old_after.last_ip == "100.64.0.20"

        assert t_new_after is not None
        assert t_new_after.last_used_at == "2026-12-31T00:00:00.000Z"
        assert t_new_after.last_ip == "192.0.2.50"

        assert a_after is not None and a_after.last_seen_at == "2026-12-31T00:00:00.000Z"
        assert m_after is not None and m_after.last_seen_at == "2026-12-31T00:00:00.000Z"

        # Running again is idempotent (0 updates)
        updated_second = await backfill_last_seen_from_audit_logs(conn)
        assert updated_second == 0
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_global_tokens_api_filters_counts_call_count_and_never_leaks_hash(
    tmp_path: Path,
) -> None:
    app = create_gateway_app(config=_make_cfg(tmp_path))
    async with app.router.lifespan_context(app):
        conn = app.state.db_conn
        m_repo = MachineRepository(conn)
        a_repo = AgentRepository(conn)
        t_repo = ClientTokenRepository(conn)
        audit_repo = AuditLogRepository(conn)

        local_m = await m_repo.get_by_slug("local")
        assert local_m is not None
        lead_a = await a_repo.get_by_machine_and_slug(local_m.id, "lead-researcher")
        assert lead_a is not None

        remote_m = await m_repo.create(slug="macbook", display_name="MacBook Pro")
        remote_a = await a_repo.create(
            machine_id=remote_m.id, slug="lead-researcher", display_name="Lead Researcher"
        )

        tok_laptop = await issue_client_token(t_repo, agent_id=lead_a.id, label="laptop")
        tok_revoked = await issue_client_token(t_repo, agent_id=lead_a.id, label="old-cli")
        await t_repo.revoke(tok_revoked.record.id)
        tok_expired = await issue_client_token(
            t_repo,
            agent_id=remote_a.id,
            label="old-mac",
            expires_at="2020-01-01T00:00:00.000Z",
        )

        for _ in range(3):
            await audit_repo.append(
                mcp_method="tools/call",
                status=AuditStatus.OK,
                duration_ms=5,
                machine_id=local_m.id,
                agent_id=lead_a.id,
                token_prefix=tok_laptop.record.token_prefix,
                client_ip="100.64.0.20",
            )

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r_default = await client.get("/api/v1/tokens")
            assert r_default.status_code == 200
            body = r_default.json()
            assert body["active_count"] == 1
            assert body["revoked_count"] == 1
            assert body["expired_count"] == 1
            # Default excludes revoked tokens
            labels_default = [i["label"] for i in body["items"]]
            assert "laptop" in labels_default
            assert "old-mac" in labels_default
            assert "old-cli" not in labels_default
            assert "token_hash" not in r_default.text
            assert tok_laptop.plaintext not in r_default.text

            r_all = await client.get("/api/v1/tokens?include_revoked=true")
            assert r_all.status_code == 200
            all_items = r_all.json()["items"]
            assert len(all_items) == 3
            # Ordered: active, expired, revoked
            assert [i["status"] for i in all_items] == ["active", "expired", "revoked"]
            laptop_row = all_items[0]
            assert laptop_row["call_count"] == 3
            assert laptop_row["machine_slug"] == "local"
            assert laptop_row["is_remote_device"] is False
            assert all_items[1]["id"] == tok_expired.record.id
            assert all_items[1]["is_remote_device"] is True

            r_status_active = await client.get("/api/v1/tokens?status=active")
            assert r_status_active.status_code == 200
            assert [i["label"] for i in r_status_active.json()["items"]] == ["laptop"]

            r_machine = await client.get(
                f"/api/v1/tokens?machine_id={remote_m.id}&include_revoked=true"
            )
            assert r_machine.status_code == 200
            assert r_machine.json()["total"] == 1
            assert r_machine.json()["expired_count"] == 1
            assert r_machine.json()["items"][0]["machine_display_name"] == "MacBook Pro"


@pytest.mark.asyncio
async def test_create_machine_scaffold_default_roles_and_preset_grants(
    tmp_path: Path,
) -> None:
    app = create_gateway_app(config=_make_cfg(tmp_path))
    async with app.router.lifespan_context(app):
        conn = app.state.db_conn
        # Install one known preset server (`fetch`) so scaffolding grants rules to it
        s_repo = UpstreamServerRepository(conn)
        fetch_srv = await s_repo.create(
            slug="fetch",
            display_name="Fetch (Web & Papers)",
            transport=UpstreamTransport.STDIO,
            command="uvx",
            args_json='["mcp-server-fetch"]',
            enabled=True,
        )

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # Default scaffold_default_roles=False keeps backwards compatibility (0 roles)
            r_bare = await client.post(
                "/api/v1/machines",
                json={
                    "slug": "bare-laptop",
                    "display_name": "Bare Laptop",
                    "os_hint": "linux",
                },
            )
            assert r_bare.status_code == 201
            assert r_bare.json()["agent_count"] == 0
            assert r_bare.json()["agents"] == []

            # What the device may read is sent back, so the settings page can show it
            assert r_bare.json()["clearance_tier"] == "cloud"
            r_clear = await client.patch(
                f"/api/v1/studio/machines/{r_bare.json()['id']}/clearance",
                json={"clearance_tier": "local-only"},
            )
            assert r_clear.status_code == 200
            r_list = await client.get("/api/v1/machines")
            tiers = {m["slug"]: m["clearance_tier"] for m in r_list.json()["items"]}
            assert tiers["bare-laptop"] == "local-only"

            # scaffold_default_roles=True creates all 4 roles & grants installed preset rules
            r_scaf = await client.post(
                "/api/v1/machines",
                json={
                    "slug": "macbook-pro",
                    "display_name": "MacBook Pro",
                    "os_hint": "macos",
                    "allowed_cidrs": ["100.64.0.0/10"],
                    "scaffold_default_roles": True,
                },
            )
            assert r_scaf.status_code == 201
            scaf = r_scaf.json()
            assert scaf["agent_count"] == len(DEFAULT_STUDIO_ROLES)
            role_slugs = {a["slug"] for a in scaf["agents"]}
            assert role_slugs == {slug for slug, _ in DEFAULT_STUDIO_ROLES}

            r_rules = await client.get(f"/api/v1/rules/matrix?scope_type=machine&scope_id={scaf['id']}")
            assert r_rules.status_code == 200
            rule_repo = AccessRuleRepository(conn)
            machine_rules = await rule_repo.list_for_scope("machine", scaf["id"])
            assert any(r.server_id == fetch_srv.id and r.effect.value == "allow" for r in machine_rules)
            lead_agent = next(a for a in scaf["agents"] if a["slug"] == "lead-researcher")
            agent_rules = await rule_repo.list_for_scope("agent", lead_agent["id"])
            assert any(r.server_id == fetch_srv.id and r.effect.value == "allow" for r in agent_rules)


@pytest.mark.asyncio
async def test_revoke_single_token_invalidates_only_that_token_immediately(
    tmp_path: Path,
) -> None:
    app = create_gateway_app(config=_make_cfg(tmp_path))
    async with app.router.lifespan_context(app):
        conn = app.state.db_conn
        m_repo = MachineRepository(conn)
        a_repo = AgentRepository(conn)
        t_repo = ClientTokenRepository(conn)
        policy = app.state.policy_engine

        local_m = await m_repo.get_by_slug("local")
        assert local_m is not None
        lead_a = await a_repo.get_by_machine_and_slug(local_m.id, "lead-researcher")
        assert lead_a is not None

        tok_laptop = await issue_client_token(t_repo, agent_id=lead_a.id, label="laptop")
        tok_desktop = await issue_client_token(t_repo, agent_id=lead_a.id, label="desktop")
        await policy.reload(
            server_repo=UpstreamServerRepository(conn),
            machine_repo=m_repo,
            agent_repo=a_repo,
            token_repo=t_repo,
            rule_repo=AccessRuleRepository(conn),
        )

        verifier = PolicyTokenVerifier(policy, db_conn=conn)
        assert await verifier.verify_token(tok_laptop.plaintext) is not None
        assert await verifier.verify_token(tok_desktop.plaintext) is not None

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r_rev = await client.post(f"/api/v1/tokens/{tok_laptop.record.id}/revoke")
            assert r_rev.status_code == 200
            assert r_rev.json()["status"] == "revoked"

        assert await verifier.verify_token(tok_laptop.plaintext) is None
        assert await verifier.verify_token(tok_desktop.plaintext) is not None
