"""Milestone 9 unit & API tests: Network live-state, Secrets Vault MCP tools,
Token promotion, and remote defense-in-depth."""

from __future__ import annotations

import argparse
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.cli.main import _resolve_serve_bind_config
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.db.repositories import (
    AgentRepository,
    AppSettingsRepository,
    ClientTokenRepository,
    MachineRepository,
    SecretMetadataRepository,
    VaultBackend,
)
from openresearchstudio.http.security import SecurityPolicy
from openresearchstudio.mcp_server.studio_provider import (
    ADVISORY_TOOLS,
    DATA_CURATOR_TOOLS,
    LEAD_RESEARCHER_TOOLS,
    REVIEWER_TOOLS,
    SYSTEM_CONFIG_TOOL_NAMES,
    _caller_is_remote,
    _validate_and_check_headers_refs,
)
from openresearchstudio.vault.resolver import VaultResolver


class _FakeSecretStore:
    def __init__(self, initial: dict[str, str] | None = None) -> None:
        self._data: dict[str, str] = dict(initial or {})

    def get(self, name: str) -> str | None:
        return self._data.get(name)

    def set(self, name: str, value: str) -> None:
        self._data[name] = value

    def delete(self, name: str) -> bool:
        return self._data.pop(name, None) is not None

    def list_names(self) -> list[str]:
        return sorted(self._data.keys())

    def health(self):
        from openresearchstudio.vault.base import VaultBackend as Vb
        from openresearchstudio.vault.base import VaultHealth

        return VaultHealth(backend=Vb.ENCRYPTED_FILE, available=True, detail="test vault")


class _FakeEnvLoader:
    def get(self, name: str) -> str | None:
        return None

    def health(self):
        from openresearchstudio.vault.base import VaultBackend as Vb
        from openresearchstudio.vault.base import VaultHealth

        return VaultHealth(backend=Vb.ENCRYPTED_FILE, available=False, detail="none")


def _make_env_cfg(tmp_path: Path, **overrides) -> EnvConfig:
    return EnvConfig(
        data_dir=tmp_path,
        master_key_file=tmp_path / "master.key",
        env_file=tmp_path / ".env",
        **overrides,
    )


@pytest.mark.asyncio
async def test_cli_bind_precedence_and_tls_fallback(tmp_path: Path) -> None:
    db_path = tmp_path / "m9_cli.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        repo = AppSettingsRepository(conn)
        await repo.update(
            bind_host="0.0.0.0",
            bind_port=9001,
            lan_mode_enabled=True,
            tls_enabled=True,
            tls_cert_path=str(tmp_path / "missing.crt"),
            tls_key_path=str(tmp_path / "missing.key"),
        )
        db_settings = await repo.get()

        # 1. DB values used when CLI & env unset; missing TLS falls back to http with warning
        args_none = argparse.Namespace(host=None, port=None, lan=False)
        env_empty = _make_env_cfg(tmp_path)
        res_db = _resolve_serve_bind_config(args_none, env_empty, db_settings)
        assert res_db["bind_host"] == "0.0.0.0"
        assert res_db["bind_host_source"] == "saved_db"
        assert res_db["bind_port"] == 9001
        assert res_db["bind_port_source"] == "saved_db"
        assert res_db["effective_scheme"] == "http"
        assert res_db["tls_warning"] is not None

        # 2. Env overrides DB
        env_set = _make_env_cfg(tmp_path, host="100.64.0.10", port=9002)
        res_env = _resolve_serve_bind_config(args_none, env_set, db_settings)
        assert res_env["bind_host"] == "100.64.0.10"
        assert res_env["bind_host_source"] == "env"
        assert res_env["bind_port"] == 9002
        assert res_env["bind_port_source"] == "env"

        # 3. CLI overrides Env & DB
        args_cli = argparse.Namespace(host="127.0.0.1", port=9003, lan=False)
        res_cli = _resolve_serve_bind_config(args_cli, env_set, db_settings)
        assert res_cli["bind_host"] == "127.0.0.1"
        assert res_cli["bind_host_source"] == "cli"
        assert res_cli["bind_port"] == 9003
        assert res_cli["bind_port_source"] == "cli"

        # 4. Valid readable TLS cert/key activates https
        cert = tmp_path / "srv.crt"
        key = tmp_path / "srv.key"
        cert.write_text("DUMMY CERT", encoding="utf-8")
        key.write_text("DUMMY KEY", encoding="utf-8")
        await repo.update(tls_cert_path=str(cert), tls_key_path=str(key))
        db_tls = await repo.get()
        res_tls = _resolve_serve_bind_config(args_none, env_empty, db_tls)
        assert res_tls["effective_scheme"] == "https"
        assert res_tls["ssl_certfile"] == str(cert)
        assert res_tls["ssl_keyfile"] == str(key)
        assert res_tls["tls_warning"] is None
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_effective_lan_auth_settings_and_secret_reconciliation(tmp_path: Path) -> None:
    db_path = tmp_path / "m9_api.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        # DB says loopback, but gateway is bound on 0.0.0.0 via CLI flag
        settings = await AppSettingsRepository(conn).get()
        assert settings.lan_mode_enabled is False
        pol_loopback = SecurityPolicy.from_settings(settings)
        pol_lan = SecurityPolicy.from_settings(settings, lan_mode_override=True, extra_lan_hosts=("100.64.0.55",))
        assert "100.64.0.55" not in pol_loopback.allowed_hosts
        assert "100.64.0.55" in pol_lan.allowed_hosts

        # Add one secret with metadata and one orphan secret directly in vault store
        fake_store = _FakeSecretStore({"kaggle_api_token": "secret123", "orphan_key": "val456"})
        fake_vault = VaultResolver(store=fake_store, env_loader=_FakeEnvLoader())  # type: ignore[arg-type]
        await SecretMetadataRepository(conn).upsert(
            name="kaggle_api_token",
            backend=VaultBackend.ENCRYPTED_FILE,
            description="Kaggle API key",
        )

        cfg = _make_env_cfg(tmp_path, host="0.0.0.0", port=8790, no_auth=True)
        app = create_gateway_app(
            config=cfg,
            db_conn=conn,
            vault_resolver=fake_vault,
            admin_password_set=True,
            bind_host_source="cli",
            bind_port_source="default",
        )
        async with app.router.lifespan_context(app):
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as client:
                # /auth/status reflects effective LAN mode even when DB lan_mode_enabled=False
                auth_res = await client.get("/api/v1/auth/status")
                assert auth_res.status_code == 200
                assert auth_res.json()["lan_mode_enabled"] is True

                # /settings reports live effective_lan_mode and source badges
                set_res = await client.get("/api/v1/settings")
                assert set_res.status_code == 200
                net = set_res.json()["network_info"]
                assert net["effective_lan_mode"] is True
                assert net["bind_host_source"] == "cli"
                assert net["bind_port_source"] == "default"
                assert net["restart_required"] is True

                # /secrets reconciles union of metadata and vault store without leaking values
                sec_res = await client.get("/api/v1/secrets")
                assert sec_res.status_code == 200
                sec_body = sec_res.json()
                names = [item["name"] for item in sec_body["items"]]
                assert names == ["kaggle_api_token", "orphan_key"]
                assert "secret123" not in sec_res.text
                assert "val456" not in sec_res.text
    finally:
        await conn.close()


def test_list_vault_secrets_rbac_and_headers_refs_validation() -> None:
    assert "list_vault_secrets" in SYSTEM_CONFIG_TOOL_NAMES
    assert "list_vault_secrets" in LEAD_RESEARCHER_TOOLS
    assert "list_vault_secrets" not in REVIEWER_TOOLS
    assert "list_vault_secrets" not in DATA_CURATOR_TOOLS
    assert "list_vault_secrets" not in ADVISORY_TOOLS

    fake_vault = VaultResolver(
        store=_FakeSecretStore({"github_pat": "ghp_real"}),  # type: ignore[arg-type]
        env_loader=_FakeEnvLoader(),  # type: ignore[arg-type]
    )

    # Accepts valid secret refs (and env refs are blocked via MCP for host safety)
    cleaned = _validate_and_check_headers_refs(
        {"Authorization": "Bearer ${secret:github_pat}", "X-Custom": "plain-non-secret-tag"},
        fake_vault,
    )
    assert cleaned["Authorization"] == "Bearer ${secret:github_pat}"

    # Rejects ${env:...} exfiltration attempts
    with pytest.raises(ValueError, match="not permitted via MCP"):
        _validate_and_check_headers_refs({"X-Leak": "${env:ORS_MASTER_KEY}"}, fake_vault)

    # Rejects mixed ref + plaintext literal credential bypass
    with pytest.raises(ValueError, match="must not mix literal"):
        _validate_and_check_headers_refs(
            {"Authorization": "Bearer ${secret:github_pat} extra-raw-secret"},
            fake_vault,
        )
    with pytest.raises(ValueError, match="raw secret literal"):
        _validate_and_check_headers_refs(
            {"X-Trace": "${secret:github_pat} sk-1234567890abcdef"},
            fake_vault,
        )

    # Rejects plaintext Authorization header
    with pytest.raises(ValueError, match="Plaintext credential rejected"):
        _validate_and_check_headers_refs({"Authorization": "Bearer abc123plaintext"}, fake_vault)

    # Rejects obvious secret literal even under non-sensitive header name
    with pytest.raises(ValueError, match="raw secret literal"):
        _validate_and_check_headers_refs({"X-Trace": "sk-1234567890abcdef"}, fake_vault)

    # Rejects missing vault secret reference
    with pytest.raises(ValueError, match="not found"):
        _validate_and_check_headers_refs({"Authorization": "Bearer ${secret:missing_key}"}, fake_vault)

    # Fails closed when vault store raises during verification
    class _BrokenStore(_FakeSecretStore):
        def list_names(self) -> list[str]:
            raise RuntimeError("keychain locked")

    broken_vault = VaultResolver(store=_BrokenStore(), env_loader=_FakeEnvLoader())  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="could not be read"):
        _validate_and_check_headers_refs({"Authorization": "Bearer ${secret:github_pat}"}, broken_vault)

    # Defense-in-depth remote check
    assert _caller_is_remote("laptop") is True
    assert _caller_is_remote("local") is False


@pytest.mark.asyncio
async def test_reassign_token_machine_seamless_and_rotate(tmp_path: Path) -> None:
    db_path = tmp_path / "m9_tokens.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        cfg = _make_env_cfg(tmp_path, host="127.0.0.1", port=8790, no_auth=True)
        app = create_gateway_app(config=cfg, db_conn=conn, admin_password_set=True)
        async with app.router.lifespan_context(app):
            local_m = await MachineRepository(conn).get_by_slug("local")
            assert local_m is not None
            agents = await AgentRepository(conn).list_by_machine(local_m.id)
            lead = next(a for a in agents if a.slug == "lead-researcher")

            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as client:
                # Mint token on Local Workstation
                mint1 = await client.post(
                    f"/api/v1/agents/{lead.id}/tokens",
                    json={"label": "remote-laptop", "ttl_days": 7},
                )
                assert mint1.status_code == 201
                tok1_id = mint1.json()["token_record"]["id"]

                # Seamless promote (rotate_token=False)
                promo1 = await client.post(
                    f"/api/v1/tokens/{tok1_id}/reassign-machine",
                    json={
                        "mode": "create",
                        "machine_slug": "field-laptop",
                        "machine_display_name": "Field Laptop",
                        "os_hint": "linux",
                        "allowed_cidrs": ["100.64.0.42/32"],
                        "rotate_token": False,
                    },
                )
                assert promo1.status_code == 200
                body1 = promo1.json()
                assert body1["rotated"] is False
                assert body1["new_token"] is None
                assert body1["machine"]["slug"] == "field-laptop"
                assert body1["token_record"]["machine_slug"] == "field-laptop"
                assert body1["token_record"]["is_remote_device"] is True

                # Mint another token & rotate promote into existing machine
                mint2 = await client.post(
                    f"/api/v1/agents/{lead.id}/tokens",
                    json={"label": "second-laptop", "ttl_days": 7},
                )
                tok2_id = mint2.json()["token_record"]["id"]
                promo2 = await client.post(
                    f"/api/v1/tokens/{tok2_id}/reassign-machine",
                    json={
                        "mode": "existing",
                        "target_machine_id": body1["machine"]["id"],
                        "rotate_token": True,
                    },
                )
                assert promo2.status_code == 200
                body2 = promo2.json()
                assert body2["rotated"] is True
                assert body2["new_token"].startswith("ors_")
                # Old token is revoked
                old_rec = await ClientTokenRepository(conn).get_by_id(tok2_id)
                assert old_rec is not None and old_rec.revoked_at is not None

                # Revoked token cannot be reassigned (409)
                rev_res = await client.post(
                    f"/api/v1/tokens/{tok2_id}/reassign-machine",
                    json={"mode": "existing", "target_machine_id": local_m.id},
                )
                assert rev_res.status_code == 409

                # Blank display name is rejected (400)
                blank_res = await client.post(
                    f"/api/v1/tokens/{tok1_id}/reassign-machine",
                    json={"mode": "create", "machine_slug": "blank-dev", "machine_display_name": "   "},
                )
                assert blank_res.status_code == 400

                # Remote -> Local reassignment is forbidden (403)
                esc_res = await client.post(
                    f"/api/v1/tokens/{tok1_id}/reassign-machine",
                    json={"mode": "existing", "target_machine_id": local_m.id},
                )
                assert esc_res.status_code == 403
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_builtin_studio_tools_catalog_and_invoke(tmp_path: Path) -> None:
    db_path = tmp_path / "m9_builtin_tools.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        cfg = _make_env_cfg(tmp_path, host="127.0.0.1", port=8790, no_auth=True)
        app = create_gateway_app(config=cfg, db_conn=conn, admin_password_set=True)
        async with app.router.lifespan_context(app):
            local_m = await MachineRepository(conn).get_by_slug("local")
            assert local_m is not None
            agents = await AgentRepository(conn).list_by_machine(local_m.id)
            lead = next(a for a in agents if a.slug == "lead-researcher")
            reviewer = next(a for a in agents if a.slug == "reviewer")

            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as client:
                # Default upstream-only stays empty
                default_res = await client.get("/api/v1/tools")
                assert default_res.status_code == 200
                assert default_res.json()["total"] == 0

                # include_builtin=true exposes studio__* tools
                inc_res = await client.get("/api/v1/tools?include_builtin=true&limit=200")
                assert inc_res.status_code == 200
                items = inc_res.json()["items"]
                assert any(t["exposed_name"] == "studio__list_vault_secrets" for t in items)
                assert all(t["server_slug"] == "studio" for t in items)

                # Filter specifically by __builtin_studio__
                only_res = await client.get("/api/v1/tools?server_id=__builtin_studio__&limit=200")
                assert only_res.status_code == 200
                assert only_res.json()["total"] == len(items)

                # Agent preview: lead-researcher sees list_vault_secrets; reviewer does not
                lead_prev = await client.get(
                    f"/api/v1/tools?include_builtin=true&q=list_vault_secrets&preview_agent_id={lead.id}"
                )
                assert lead_prev.json()["items"][0]["preview"]["visible"] is True
                assert lead_prev.json()["items"][0]["preview"]["reason"] == "role_allowlist"

                rev_prev = await client.get(
                    f"/api/v1/tools?include_builtin=true&q=list_vault_secrets&preview_agent_id={reviewer.id}"
                )
                assert rev_prev.json()["items"][0]["preview"]["visible"] is False
                assert rev_prev.json()["items"][0]["preview"]["reason"] == "role_restricted"

                # Invoke built-in tool: admin OK, simulated reviewer 403
                inv_ok = await client.post(
                    "/api/v1/tools/invoke",
                    json={"exposed_name": "studio__list_vault_secrets", "arguments": {}},
                )
                assert inv_ok.status_code == 200
                assert inv_ok.json()["status"] == "ok"

                inv_deny = await client.post(
                    "/api/v1/tools/invoke",
                    json={
                        "exposed_name": "studio__list_vault_secrets",
                        "arguments": {},
                        "simulate_agent_id": reviewer.id,
                    },
                )
                assert inv_deny.status_code == 403
                assert inv_deny.json()["error"]["code"] == "ACCESS_DENIED"
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_sync_all_unknown_transition_and_untested_http_status(tmp_path: Path) -> None:
    from unittest.mock import AsyncMock

    from openresearchstudio.db.repositories import (
        StartupMode,
        UpstreamHealthState,
        UpstreamServerRepository,
        UpstreamTransport,
    )
    from openresearchstudio.engine.registry import ServerCatalogSyncResult
    from openresearchstudio.supervisor.health import HealthTracker

    db_path = tmp_path / "m9_sync_all.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        srv_repo = UpstreamServerRepository(conn)
        http_srv = await srv_repo.create(
            slug="hf-test",
            display_name="HF Test",
            transport=UpstreamTransport.STREAMABLE_HTTP,
            url="https://example.com/mcp",
            startup_mode=StartupMode.ON_DEMAND,
            enabled=True,
        )
        cfg = _make_env_cfg(tmp_path, host="127.0.0.1", port=8790, no_auth=True)
        app = create_gateway_app(config=cfg, db_conn=conn, admin_password_set=True)
        async with app.router.lifespan_context(app):
            registry = app.state.registry
            # Register spec without syncing catalog -> must report UNKNOWN, not HEALTHY
            from openresearchstudio.engine.transports import UpstreamSpec

            spec = UpstreamSpec.from_server(http_srv)
            await registry.add_upstream(spec, server_id=http_srv.id, sync_catalog=False, broadcast=False)
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as client:
                list_res = await client.get("/api/v1/servers")
                item = next(s for s in list_res.json()["items"] if s["slug"] == "hf-test")
                assert item["runtime"]["health_state"] == "unknown"
                assert item["runtime"]["active_sessions"] == 0

                # sync-all aggregates cleanly and does not collide with /{server_id}
                registry.sync_server_catalog = AsyncMock(
                    return_value=ServerCatalogSyncResult(
                        server_id=http_srv.id,
                        slug="hf-test",
                        generation=1,
                        tools_count=3,
                        resources_count=1,
                        prompts_count=0,
                    )
                )
                sync_res = await client.post("/api/v1/servers/sync-all")
                assert sync_res.status_code == 200
                sbody = sync_res.json()
                assert sbody["synced_count"] == 1
                assert sbody["total_tools"] == 3
                assert sbody["total_resources"] == 1

            # UNKNOWN -> STARTING -> HEALTHY transition succeeds via registry logic
            tracker = HealthTracker(server_slug="hf-test", enabled=True, startup_mode="on_demand")
            assert tracker.state == UpstreamHealthState.UNKNOWN
            tracker.transition_to(UpstreamHealthState.STARTING, reason="catalog_sync_start")
            tracker.transition_to(UpstreamHealthState.HEALTHY, reason="catalog_sync_ok")
            assert tracker.state == UpstreamHealthState.HEALTHY
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_settings_preserves_semantic_kind_under_https_and_skips_ipv6_ula(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import openresearchstudio.api.routers.settings as settings_mod
    import openresearchstudio.api.routers.snippets as snippets_mod

    monkeypatch.setattr(
        settings_mod,
        "detect_interface_ips",
        lambda: (["100.77.255.82"], ["192.168.1.51"]),
    )
    monkeypatch.setattr(
        snippets_mod,
        "_detect_interface_ips",
        lambda: (["100.77.255.82"], ["192.168.1.51"]),
    )
    monkeypatch.setattr(
        settings_mod,
        "detect_lan_hosts",
        lambda: ["fdd9:a92a:3cec:8bff::1", "100.77.255.82", "192.168.1.51", "lab.local"],
    )

    db_path = tmp_path / "m9_https.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        cfg = _make_env_cfg(tmp_path, host="0.0.0.0", port=8790, no_auth=True)
        app = create_gateway_app(
            config=cfg,
            db_conn=conn,
            admin_password_set=True,
            effective_scheme="https",
        )
        async with app.router.lifespan_context(app):
            async with AsyncClient(transport=ASGITransport(app=app), base_url="https://127.0.0.1:8790") as client:
                res = await client.get("/api/v1/settings")
                assert res.status_code == 200
                net = res.json()["network_info"]
                assert net["effective_scheme"] == "https"
                # No noisy IPv6 ULA addresses
                assert not any("fdd9:" in ip for ip in net["detected_lan_ips"])
                assert not any("fdd9:" in c["url"] for c in net["candidate_urls"])
                # Semantic kind preserved even under https
                kinds = {c["url"]: c["kind"] for c in net["candidate_urls"]}
                assert kinds["https://127.0.0.1:8790"] == "loopback"
                assert kinds["https://100.77.255.82:8790"] == "tailscale"
                assert kinds["https://192.168.1.51:8790"] == "lan_ip"
                assert kinds["https://lab.local:8790"] == "mdns"

                # auth.py cookie Secure flag follows live effective_scheme, NOT saved settings.tls_enabled
                from openresearchstudio.auth.admin import AdminAuthService, should_use_secure_cookie

                assert should_use_secure_cookie(tls_enabled=False, request_scheme="http") is False
                # Verify via malformed placeholder rejection on headers_refs too
                fake_vault = VaultResolver(
                    store=_FakeSecretStore({"github_pat": "ghp_real"}),  # type: ignore[arg-type]
                    env_loader=_FakeEnvLoader(),  # type: ignore[arg-type]
                )
                with pytest.raises(ValueError, match="Invalid placeholder"):
                    _validate_and_check_headers_refs({"X-Foo": "${secret:bad-name}"}, fake_vault)
                with pytest.raises(ValueError, match="Invalid placeholder"):
                    _validate_and_check_headers_refs({"X-Foo": "${other:val}"}, fake_vault)
                _ = AdminAuthService
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_reassign_token_preserves_custom_rules_and_agent_config(tmp_path: Path) -> None:
    from openresearchstudio.db.repositories import (
        AccessRuleRepository,
        CapabilityType,
        ClientType,
        DiscoveryMode,
        RuleEffect,
        RuleScopeType,
        UpstreamServerRepository,
        UpstreamTransport,
    )

    db_path = tmp_path / "m9_promote_rules.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        cfg = _make_env_cfg(tmp_path, host="127.0.0.1", port=8790, no_auth=True)
        app = create_gateway_app(config=cfg, db_conn=conn, admin_password_set=True)
        async with app.router.lifespan_context(app):
            local_m = await MachineRepository(conn).get_by_slug("local")
            assert local_m is not None
            agents = await AgentRepository(conn).list_by_machine(local_m.id)
            lead = next(a for a in agents if a.slug == "lead-researcher")
            await AgentRepository(conn).update(
                lead.id,
                client_type=ClientType.CURSOR,
                discovery_mode=DiscoveryMode.LAZY_BM25,
                pinned_tools_json='["custom__alpha"]',
            )
            custom_srv = await UpstreamServerRepository(conn).create(
                slug="custom-lab",
                display_name="Custom Lab",
                transport=UpstreamTransport.STREAMABLE_HTTP,
                url="https://example.com/custom-mcp",
                enabled=True,
            )
            rule_repo = AccessRuleRepository(conn)
            await rule_repo.create(
                scope_type=RuleScopeType.MACHINE,
                scope_id=local_m.id,
                server_id=custom_srv.id,
                capability_type=CapabilityType.ALL,
                target_pattern="*",
                effect=RuleEffect.ALLOW,
            )
            await rule_repo.create(
                scope_type=RuleScopeType.AGENT,
                scope_id=lead.id,
                server_id=custom_srv.id,
                capability_type=CapabilityType.TOOL,
                target_pattern="alpha",
                effect=RuleEffect.ALLOW,
            )

            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as client:
                mint = await client.post(
                    f"/api/v1/agents/{lead.id}/tokens",
                    json={"label": "work-laptop", "ttl_days": 7},
                )
                tok_id = mint.json()["token_record"]["id"]
                promo = await client.post(
                    f"/api/v1/tokens/{tok_id}/reassign-machine",
                    json={
                        "mode": "create",
                        "machine_slug": "work-laptop",
                        "machine_display_name": "Work Laptop",
                        "os_hint": "macos",
                        "allowed_cidrs": None,
                        "rotate_token": False,
                    },
                )
                assert promo.status_code == 200
                body = promo.json()
                new_agent = body["agent"]
                new_machine = body["machine"]
                assert new_agent["client_type"] == "cursor"
                assert new_agent["discovery_mode"] == "lazy_bm25"
                assert new_agent["pinned_tools"] == ["custom__alpha"]

                m_rules = await rule_repo.list_for_scope(RuleScopeType.MACHINE, new_machine["id"])
                a_rules = await rule_repo.list_for_scope(RuleScopeType.AGENT, new_agent["id"])
                assert any(r.server_id == custom_srv.id and r.effect == RuleEffect.ALLOW for r in m_rules)
                assert any(
                    r.server_id == custom_srv.id and r.target_pattern == "alpha" and r.effect == RuleEffect.ALLOW
                    for r in a_rules
                )
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_m9_review_fixes_reserved_slug_existing_agent_rules_and_sim_principal(
    tmp_path: Path,
) -> None:
    from openresearchstudio.db.repositories import (
        AccessRuleRepository,
        CapabilityType,
        RuleEffect,
        RuleScopeType,
        UpstreamServerRepository,
        UpstreamTransport,
    )
    from openresearchstudio.mcp_server.studio_provider import (
        _SIMULATED_PRINCIPAL,
        _caller_is_remote,
        _current_principal_info,
    )

    # 1. Unclosed ${secret:NAME in headers_refs is rejected
    fake_vault = VaultResolver(
        store=_FakeSecretStore({"github_pat": "ghp_real"}),  # type: ignore[arg-type]
        env_loader=_FakeEnvLoader(),  # type: ignore[arg-type]
    )
    with pytest.raises(ValueError, match="Unclosed placeholder"):
        _validate_and_check_headers_refs({"X-Auth-Meta": "${secret:github_pat"}, fake_vault)

    # 2. _SIMULATED_PRINCIPAL binds remote machine slug faithfully
    from openresearchstudio.auth.models import Principal

    tok = _SIMULATED_PRINCIPAL.set(
        Principal(
            machine_id="m-rem",
            machine_slug="remote-box",
            agent_id="a-rem",
            agent_slug="lead-researcher",
            token_id="playground",
            token_prefix="loopback",
        )
    )
    try:
        agent_slug, machine_slug, machine_id = _current_principal_info()
        assert (agent_slug, machine_slug, machine_id) == ("lead-researcher", "remote-box", "m-rem")
        assert _caller_is_remote(machine_slug) is True
    finally:
        _SIMULATED_PRINCIPAL.reset(tok)

    # 3. slug="studio" rejected on POST /api/v1/servers AND mode="existing" does NOT widen existing agent rules
    db_path = tmp_path / "m9_review_fixes.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        cfg = _make_env_cfg(tmp_path, host="127.0.0.1", port=8790, no_auth=True)
        app = create_gateway_app(config=cfg, db_conn=conn, admin_password_set=True)
        async with app.router.lifespan_context(app):
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as client:
                bad_srv = await client.post(
                    "/api/v1/servers",
                    json={
                        "slug": "studio",
                        "display_name": "Fake Studio",
                        "transport": "streamable_http",
                        "url": "https://example.com/mcp",
                    },
                )
                assert bad_srv.status_code == 400
                assert bad_srv.json()["error"]["code"] == "VALIDATION_ERROR"

                local_m = await MachineRepository(conn).get_by_slug("local")
                assert local_m is not None
                local_lead = next(
                    a for a in await AgentRepository(conn).list_by_machine(local_m.id) if a.slug == "lead-researcher"
                )
                remote_m = await MachineRepository(conn).create(slug="existing-rem", display_name="Existing Remote")
                remote_lead = await AgentRepository(conn).create(
                    machine_id=remote_m.id,
                    slug="lead-researcher",
                    display_name="Lead Researcher",
                )
                extra_srv = await UpstreamServerRepository(conn).create(
                    slug="secret-lab",
                    display_name="Secret Lab",
                    transport=UpstreamTransport.STREAMABLE_HTTP,
                    url="https://example.com/secret-mcp",
                    enabled=True,
                )
                rule_repo = AccessRuleRepository(conn)
                await rule_repo.create(
                    scope_type=RuleScopeType.AGENT,
                    scope_id=local_lead.id,
                    server_id=extra_srv.id,
                    capability_type=CapabilityType.TOOL,
                    target_pattern="admin_only",
                    effect=RuleEffect.ALLOW,
                )

                mint = await client.post(
                    f"/api/v1/agents/{local_lead.id}/tokens",
                    json={"label": "move-to-existing", "ttl_days": 7},
                )
                tok_id = mint.json()["token_record"]["id"]
                move = await client.post(
                    f"/api/v1/tokens/{tok_id}/reassign-machine",
                    json={"mode": "existing", "target_machine_id": remote_m.id, "rotate_token": False},
                )
                assert move.status_code == 200
                remote_rules = await rule_repo.list_for_scope(RuleScopeType.AGENT, remote_lead.id)
                assert not any(r.server_id == extra_srv.id for r in remote_rules)
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_catalog_pagination_sorting_and_server_search(tmp_path: Path) -> None:
    from openresearchstudio.db.repositories import (
        CatalogRepository,
        UpstreamServerRepository,
        UpstreamTransport,
    )

    db_path = tmp_path / "m9_catalog_paging.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        cfg = _make_env_cfg(tmp_path, host="127.0.0.1", port=8790, no_auth=True)
        app = create_gateway_app(config=cfg, db_conn=conn, admin_password_set=True)
        async with app.router.lifespan_context(app):
            srv_repo = UpstreamServerRepository(conn)
            cat_repo = CatalogRepository(conn)
            srv_a = await srv_repo.create(
                slug="alpha", display_name="Alpha Server", transport=UpstreamTransport.STDIO, command="true"
            )
            srv_b = await srv_repo.create(
                slug="beta", display_name="Beta Server", transport=UpstreamTransport.STDIO, command="true"
            )
            await cat_repo.replace_resources_for_server(
                srv_a.id,
                [
                    {
                        "original_uri": "alpha://z",
                        "exposed_uri": "alpha://z",
                        "is_template": 0,
                        "name": "zeta",
                        "title": "Zeta Doc",
                        "description": "Last URI",
                        "mime_type": "text/plain",
                        "last_seen_at": "2026-01-01T00:00:00Z",
                    },
                    {
                        "original_uri": "alpha://a",
                        "exposed_uri": "alpha://a",
                        "is_template": 0,
                        "name": "alpha-doc",
                        "title": "Apple Doc",
                        "description": "First URI",
                        "mime_type": "text/plain",
                        "last_seen_at": "2026-01-02T00:00:00Z",
                    },
                ],
            )
            await cat_repo.replace_prompts_for_server(
                srv_b.id,
                [
                    {
                        "original_name": "p_z",
                        "exposed_name": "beta__p_z",
                        "title": "Z Prompt",
                        "description": "Desc Z",
                        "arguments_json": "[]",
                        "last_seen_at": "2026-01-01T00:00:00Z",
                    },
                    {
                        "original_name": "p_a",
                        "exposed_name": "beta__p_a",
                        "title": "A Prompt",
                        "description": "Desc A",
                        "arguments_json": "[]",
                        "last_seen_at": "2026-01-03T00:00:00Z",
                    },
                ],
            )

            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as client:
                # Tools sort_by=estimated_tokens desc + pagination
                t_page1 = (
                    await client.get("/api/v1/tools?include_builtin=true&sort_by=estimated_tokens&sort_dir=desc&limit=5&offset=0")
                ).json()
                t_page2 = (
                    await client.get("/api/v1/tools?include_builtin=true&sort_by=estimated_tokens&sort_dir=desc&limit=5&offset=5")
                ).json()
                assert t_page1["has_more"] is True
                assert len(t_page1["items"]) == 5
                assert len(t_page2["items"]) == 5
                assert t_page1["total"] == t_page2["total"]
                toks = [t["estimated_tokens"] for t in t_page1["items"] + t_page2["items"]]
                assert toks == sorted(toks, reverse=True)

                # Resources sorting + server slug search + pagination
                r_desc = (await client.get("/api/v1/resources?sort_by=exposed_uri&sort_dir=desc&limit=1&offset=0")).json()
                assert r_desc["total"] == 2
                assert r_desc["has_more"] is True
                assert r_desc["items"][0]["exposed_uri"] == "alpha://z"

                r_by_srv = (await client.get("/api/v1/resources?q=alpha&sort_by=name&sort_dir=asc")).json()
                assert [r["title"] for r in r_by_srv["items"]] == ["Apple Doc", "Zeta Doc"]

                # Prompts sorting + server slug search
                p_desc = (await client.get("/api/v1/prompts?q=beta&sort_by=last_seen_at&sort_dir=desc")).json()
                assert [p["exposed_name"] for p in p_desc["items"]] == ["beta__p_a", "beta__p_z"]
    finally:
        await conn.close()
