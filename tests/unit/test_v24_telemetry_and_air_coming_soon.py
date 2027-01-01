"""Tests for closed-vocabulary telemetry, privacy consent flow, build injection, and Coming Soon AIR presets."""

from __future__ import annotations

import gzip
import importlib.util
import json
import os
import zipfile
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest
from httpx import ASGITransport, AsyncClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.studio.air_presets import (
    COMING_SOON_PRESET_IDS,
    build_preset_details,
    default_air_presets,
)
from openresearchstudio.studio.preferences import (
    get_studio_preferences,
    update_studio_preferences,
)
from openresearchstudio.telemetry import (
    POLICY_VERSION,
    TelemetryService,
    app_version_code,
    render_canonical_vocab,
    validate_event,
)
from openresearchstudio.telemetry.vocab import EVENT_SPECS, VOCAB_PATH

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_canonical_vocab_byte_parity_and_no_free_text() -> None:
    on_disk = VOCAB_PATH.read_text(encoding="utf-8")
    assert on_disk == render_canonical_vocab()
    assert on_disk.endswith("\n")

    parsed = json.loads(on_disk)
    assert parsed["product"] == "openresearchstudio"
    assert parsed["schema"] == 1
    assert {"consent", "app_start", "dataset_registered", "endpoint_interest_requested"} <= set(
        parsed["events"]
    )
    for name, spec in parsed["events"].items():
        props = spec["props"]
        assert "platform" in props and props["platform"]["optional"] is False, name
        for key, pspec in props.items():
            kind = pspec["vocab"]["kind"]
            assert kind in {"bool", "count", "words"}, f"{name}.{key} disallowed kind {kind}"
            if kind == "words":
                words = pspec["vocab"]["words"]
                assert words and words == sorted(words)


def test_validate_event_rejects_unknown_and_free_text() -> None:
    ok, err = validate_event(
        "app_start",
        {
            "platform": "linux",
            "bind_scope": "loopback",
            "has_projects": True,
            "runtime": "wheel",
        },
    )
    assert ok and err is None

    ok, err = validate_event("unknown_event", {"platform": "linux"})
    assert not ok and err == "event_unknown"

    ok, err = validate_event(
        "app_start",
        {
            "platform": "linux",
            "bind_scope": "loopback",
            "has_projects": True,
            "runtime": "wheel",
            "project_name": "secret-study",
        },
    )
    assert not ok and err == "prop_unknown:project_name"

    ok, err = validate_event(
        "app_start",
        {
            "platform": "android",
            "bind_scope": "loopback",
            "has_projects": True,
            "runtime": "wheel",
        },
    )
    assert not ok and err == "prop_vocab:platform"

    assert app_version_code("0.23.0") == 2300
    assert app_version_code("1.2.3") == 10203
    assert "endpoint_interest_requested" in EVENT_SPECS


def test_env_config_honors_do_not_track_and_ors_telemetry() -> None:
    cfg_dnt = EnvConfig.from_env({"DO_NOT_TRACK": "1", "ORS_TELEMETRY": "1"})
    assert cfg_dnt.telemetry_env_override is False
    assert cfg_dnt.telemetry_env_disabled_reason == "DO_NOT_TRACK"

    cfg_off = EnvConfig.from_env({"ORS_TELEMETRY": "0"})
    assert cfg_off.telemetry_env_override is False
    assert cfg_off.telemetry_env_disabled_reason == "ORS_TELEMETRY"

    cfg_default = EnvConfig.from_env({})
    assert cfg_default.telemetry_env_override is None
    assert cfg_default.telemetry_url == ""
    assert cfg_default.telemetry_key == ""


def test_coming_soon_presets_and_preferences_validation() -> None:
    presets = build_preset_details(
        default_air_presets(),
        active_preset_id="samosa-air-zdr",
        preset_base_urls={"samosa-air-zdr": "https://example.invalid"},
        mcp_url="http://127.0.0.1:8790/mcp",
        requested_air_tiers=["zdr"],
    )
    by_id = {p["id"]: p for p in presets}
    assert by_id["byok"]["status"] == "available"
    assert by_id["byok"]["active"] is True
    assert by_id["local-ollama"]["status"] == "available"
    assert by_id["samosa-air-zdr"]["status"] == "coming_soon"
    assert by_id["samosa-air-zdr"]["active"] is False
    assert by_id["samosa-air-zdr"]["base_url"] == ""
    assert by_id["samosa-air-zdr"]["interest_requested"] is True
    assert by_id["samosa-air-hipaa-baa"]["status"] == "coming_soon"
    assert by_id["samosa-air-hipaa-baa"]["interest_requested"] is False
    assert "samosa-air-zdr" in COMING_SOON_PRESET_IDS


async def test_preferences_block_activating_coming_soon_preset(tmp_path: Path) -> None:
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        with pytest.raises(ValueError, match="coming soon"):
            await update_studio_preferences(conn, {"active_model_preset": "samosa-air-hipaa-baa"})
        prefs = await update_studio_preferences(
            conn,
            {"requested_air_tiers": ["zdr", "zdr", "hipaa_baa"]},
        )
        assert prefs["requested_air_tiers"] == ["zdr", "hipaa_baa"]
        loaded = await get_studio_preferences(conn)
        assert loaded["active_model_preset"] == "byok"
    finally:
        await conn.close()


async def test_telemetry_first_run_unchecked_and_dnt_make_zero_http_calls(tmp_path: Path) -> None:
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json={"install_id": "a" * 32, "token": "tok", "region": "other", "config": {"enabled": True, "sample": 1.0}})

    try:
        cfg = EnvConfig.from_env(
            {
                "ORS_DATA_DIR": str(tmp_path),
                "ORS_TELEMETRY_URL": "https://tel.test",
                "ORS_TELEMETRY_KEY": "openresearchstudio_01_secret",
            }
        )
        svc = TelemetryService(
            conn=conn,
            config=cfg,
            app_version="0.23.0",
            transport=httpx.MockTransport(handler),
            platform_name="linux",
        )
        # Unchecked on first run -> zero network calls.
        status = await svc.record_consent(
            terms_accepted=True,
            telemetry_enabled=False,
            surface="first_run",
            flush_now=False,
        )
        assert status["terms_accepted"] is True
        assert status["telemetry_enabled"] is False
        assert await svc.record_event("feature_used", {"feature": "lit_search"}) is False
        flush_res = await svc.flush_once()
        assert flush_res["skipped_reason"] == "disabled"
        assert calls == []

        # DNT=1 overrides even if enabled=True.
        dnt_cfg = EnvConfig.from_env(
            {
                "ORS_DATA_DIR": str(tmp_path),
                "ORS_TELEMETRY_URL": "https://tel.test",
                "ORS_TELEMETRY_KEY": "openresearchstudio_01_secret",
                "DO_NOT_TRACK": "1",
            }
        )
        dnt_svc = TelemetryService(
            conn=conn,
            config=dnt_cfg,
            app_version="0.23.0",
            transport=httpx.MockTransport(handler),
            platform_name="linux",
        )
        st_dnt = await dnt_svc.record_consent(
            terms_accepted=True,
            telemetry_enabled=True,
            surface="settings",
            flush_now=False,
        )
        assert st_dnt["env_disabled"] is True
        assert st_dnt["telemetry_enabled"] is False
        assert await dnt_svc.flush_once() == {"sent": 0, "dropped": 0, "skipped_reason": "env_disabled"}
        assert calls == []
        await svc.close()
        await dnt_svc.close()
    finally:
        await conn.close()


async def test_telemetry_accept_flush_opt_out_and_server_controls(tmp_path: Path) -> None:
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    seen_requests: list[tuple[str, dict[str, object]]] = []
    event_response: dict[str, object] = {"status": 200, "body": {"enabled": True}}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/install":
            payload = json.loads(request.content.decode("utf-8"))
            seen_requests.append(("/v1/install", payload))
            assert request.headers["authorization"] == "Bearer openresearchstudio_01_key"
            assert payload["device"] == {"sdk": 0, "device_class": "desktop", "platform": "linux"}
            return httpx.Response(
                200,
                json={
                    "install_id": "b" * 32,
                    "token": "inst-tok",
                    "region": "other",
                    "config": {"enabled": True, "sample": 1.0},
                },
            )
        if request.url.path == "/v1/events":
            assert request.headers["content-encoding"] == "gzip"
            assert request.headers["authorization"] == "Bearer inst-tok"
            decoded = json.loads(gzip.decompress(request.content).decode("utf-8"))
            seen_requests.append(("/v1/events", decoded))
            return httpx.Response(
                int(event_response["status"]),  # type: ignore[arg-type]
                json=event_response["body"],
            )
        return httpx.Response(404)

    try:
        cfg = EnvConfig.from_env(
            {
                "ORS_DATA_DIR": str(tmp_path),
                "ORS_TELEMETRY_URL": "https://tel.test",
                "ORS_TELEMETRY_KEY": "openresearchstudio_01_key",
            }
        )
        svc = TelemetryService(
            conn=conn,
            config=cfg,
            app_version="0.23.0",
            transport=httpx.MockTransport(handler),
            platform_name="linux",
        )
        await svc.record_consent(
            terms_accepted=True,
            telemetry_enabled=True,
            surface="first_run",
            flush_now=False,
        )
        interest = await svc.record_endpoint_interest(tier="hipaa_baa", flush_now=False)
        assert interest["telemetry_event_queued"] is True
        res = await svc.flush_once()
        assert res["sent"] == 4
        assert [p for p, _ in seen_requests] == ["/v1/install", "/v1/events"]
        sent_events = seen_requests[1][1]["events"]
        assert [e["name"] for e in sent_events] == [  # type: ignore[index]
            "consent",
            "setup_step",
            "app_start",
            "endpoint_interest_requested",
        ]
        assert sent_events[0]["props"]["policy_version"] == POLICY_VERSION  # type: ignore[index]

        # Queue one event then opt out in Settings -> queued event purged, single declined consent sent.
        assert await svc.record_event("feature_used", {"feature": "lit_search"}) is True
        await svc.record_consent(
            terms_accepted=True,
            telemetry_enabled=False,
            surface="settings",
            flush_now=False,
        )
        res_opt_out = await svc.flush_once(allow_register=False, consent_only=True)
        assert res_opt_out["sent"] == 1
        last_events = seen_requests[-1][1]["events"]
        assert len(last_events) == 1  # type: ignore[arg-type]
        assert last_events[0]["name"] == "consent"  # type: ignore[index]
        assert last_events[0]["props"]["usage_data"] == "declined"  # type: ignore[index]

        # Re-enable and verify server enabled:false pauses + purges.
        await svc.record_consent(
            terms_accepted=True,
            telemetry_enabled=True,
            surface="settings",
            flush_now=False,
        )
        event_response["body"] = {"enabled": False}
        await svc.flush_once()
        st = await svc.get_status()
        assert st["queued_count"] == 0
        assert await svc.record_event("feature_used", {"feature": "pilot_run"}) is False

        # Reset clears install ID & history.
        st_reset = await svc.reset_install()
        assert st_reset["registered"] is False
        assert st_reset["recent_payloads"] == []
        await svc.close()
    finally:
        await conn.close()


async def test_telemetry_http_routes_end_to_end(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ORS_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("ORS_VAULT_BACKEND", "encrypted_file")
    app = create_gateway_app(config=EnvConfig.from_env())
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as ac:
            r = await ac.get("/api/v1/studio/telemetry/status")
            assert r.status_code == 200
            body = r.json()
            assert body["terms_accepted"] is False
            assert body["configured_in_build"] is False

            r_air = await ac.get("/api/v1/studio/hub/air-presets")
            assert r_air.status_code == 200
            presets = {p["id"]: p for p in r_air.json()["presets"]}
            assert presets["samosa-air-zdr"]["status"] == "coming_soon"

            r_bad = await ac.put("/api/v1/studio/preferences", json={"active_model_preset": "samosa-air-zdr"})
            assert r_bad.status_code == 400

            r_c = await ac.post(
                "/api/v1/studio/telemetry/consent",
                json={"terms_accepted": True, "telemetry_enabled": True, "surface": "first_run"},
            )
            assert r_c.status_code == 200
            assert r_c.json()["terms_accepted"] is True

            r_i = await ac.post("/api/v1/studio/telemetry/interest", json={"tier": "zdr"})
            assert r_i.status_code == 200
            assert "zdr" in r_i.json()["requested_air_tiers"]


def test_build_release_wheel_injects_and_restores_blank_config(tmp_path: Path) -> None:
    spec = importlib.util.spec_from_file_location(
        "build_release_wheel", REPO_ROOT / "scripts" / "build_release_wheel.py"
    )
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    # Confirm the real committed config stays blank.
    real_cfg = REPO_ROOT / "openresearchstudio" / "telemetry" / "_build_config.py"
    real_text = real_cfg.read_text(encoding="utf-8")
    assert 'BUILD_TELEMETRY_URL: str = ""' in real_text
    assert 'BUILD_TELEMETRY_KEY: str = ""' in real_text

    # Stage an isolated mock project tree under tmp_path so clean checkouts without ui_dist/ pass
    # and the real repository working tree is never mutated by pytest.
    fake_root = tmp_path / "repo"
    (fake_root / "openresearchstudio" / "ui_dist").mkdir(parents=True)
    (fake_root / "openresearchstudio" / "ui_dist" / "index.html").write_text("<html></html>", encoding="utf-8")
    fake_cfg = fake_root / "openresearchstudio" / "telemetry" / "_build_config.py"
    fake_cfg.parent.mkdir(parents=True)
    fake_cfg.write_text(real_text, encoding="utf-8")
    for i in range(12):
        pack_dir = fake_root / "domain_packs" / f"p{i}"
        pack_dir.mkdir(parents=True)
        (pack_dir / "pack.yaml").write_text("id: p\n", encoding="utf-8")
    (fake_root / "skill_index").mkdir(parents=True)
    (fake_root / "skill_index" / "catalog.json").write_text("{}", encoding="utf-8")
    (fake_root / "bundled_skills").mkdir(parents=True)
    out_dir = tmp_path / "dist"

    captured: list[str] = []

    def fake_run(cmd: list[str], *, cwd: Path) -> None:
        captured.append(fake_cfg.read_text(encoding="utf-8"))
        whl = out_dir / "openresearchstudio-0.0.0-py3-none-any.whl"
        with zipfile.ZipFile(whl, "w") as zf:
            zf.writestr("openresearchstudio/ui_dist/index.html", "<html></html>")
            for i in range(12):
                zf.writestr(f"openresearchstudio/_data/domain_packs/p{i}/pack.yaml", "id: p")
            zf.writestr("openresearchstudio/_data/skill_index/catalog.json", "{}")
            zf.writestr("openresearchstudio/telemetry/schema-1/vocab.v2.json", "{}")
            for legal_name in (
                "terms.md",
                "disclaimer.md",
                "privacy-data-retention.md",
                "notices.md",
            ):
                zf.writestr(f"openresearchstudio/legal/{legal_name}", "# legal")
            for i in range(1250):
                zf.writestr(f"openresearchstudio/_data/bundled_skills/s{i}/SKILL.md", "# s")

    env_patch = {
        "ORS_BUILD_TELEMETRY_URL": "https://injected.example",
        "ORS_BUILD_TELEMETRY_KEY": "openresearchstudio_01_injected",
    }
    with (
        patch.dict(os.environ, env_patch, clear=False),
        patch.object(mod, "ROOT", fake_root),
        patch.object(mod, "BUILD_CONFIG_PATH", fake_cfg),
        patch.object(mod, "_run", side_effect=fake_run),
        patch("sys.argv", ["build_release_wheel.py", "--skip-ui", "--out-dir", str(out_dir)]),
    ):
        rc = mod.main()

    assert rc == 0
    assert captured and "https://injected.example" in captured[0]
    assert fake_cfg.read_text(encoding="utf-8") == real_text
    assert real_cfg.read_text(encoding="utf-8") == real_text


async def test_telemetry_status_does_not_block_begin_immediate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Blocker #1 regression: GET /telemetry/status must not leave an open transaction on db_conn."""
    monkeypatch.setenv("ORS_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("ORS_VAULT_BACKEND", "encrypted_file")
    app = create_gateway_app(config=EnvConfig.from_env())
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as ac:
            r = await ac.get("/api/v1/studio/telemetry/status")
            assert r.status_code == 200
        # Calling BEGIN IMMEDIATE on app.state.db_conn must succeed without OperationalError.
        conn = app.state.db_conn
        assert conn is not None
        assert conn.in_transaction is False
        await conn.execute("BEGIN IMMEDIATE")
        await conn.rollback()


async def test_install_disabled_and_pause_recovery_and_dead_token_upgrade(tmp_path: Path) -> None:
    """Major #2 & #3 regressions: /v1/install enabled:false pauses, 24h expiry recovers, 401/403 re-registers on upgrade."""
    import time

    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    mode: dict[str, object] = {"install_enabled": False, "events_status": 200, "events_body": {"enabled": True}}
    install_calls = 0
    event_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal install_calls, event_calls
        if request.url.path == "/v1/install":
            install_calls += 1
            return httpx.Response(
                200,
                json={
                    "install_id": f"{install_calls:032x}",
                    "token": f"tok-{install_calls}",
                    "region": "other",
                    "config": {"enabled": mode["install_enabled"], "sample": None},
                },
            )
        if request.url.path == "/v1/events":
            event_calls += 1
            return httpx.Response(
                int(mode["events_status"]),  # type: ignore[arg-type]
                json=mode["events_body"],
            )
        return httpx.Response(404)

    try:
        cfg = EnvConfig.from_env(
            {
                "ORS_DATA_DIR": str(tmp_path),
                "ORS_TELEMETRY_URL": "https://tel.test",
                "ORS_TELEMETRY_KEY": "openresearchstudio_01_key",
            }
        )
        svc = TelemetryService(
            conn=conn,
            config=cfg,
            app_version="0.23.0",
            transport=httpx.MockTransport(handler),
            platform_name="linux",
        )
        await svc.record_consent(terms_accepted=True, telemetry_enabled=True, surface="first_run", flush_now=False)
        res1 = await svc.flush_once()
        assert res1["skipped_reason"] == "server_disabled"
        assert install_calls == 1 and event_calls == 0

        # Immediate second flush must stay paused (not leak queued events).
        res2 = await svc.flush_once()
        assert res2["skipped_reason"] == "server_paused"
        assert event_calls == 0

        # Simulate 24h pause expiry -> recovery resumes recording & resets server_enabled=1.
        await conn.execute("UPDATE telemetry_state SET paused_until_ms = ? WHERE id = 1", (int(time.time() * 1000) - 1000,))
        await conn.commit()
        assert await svc.record_event("feature_used", {"feature": "lit_search"}) is True
        res3 = await svc.flush_once()
        assert res3["sent"] >= 1
        assert event_calls == 1

        # 403 marks token dead for 0.23.0 and clears credentials.
        mode["events_status"] = 403
        await svc.record_event("feature_used", {"feature": "pilot_run"})
        res4 = await svc.flush_once()
        assert res4["skipped_reason"] == "token_dead"

        # Upgrading to 0.24.0 re-registers cleanly instead of reusing the revoked token.
        mode["install_enabled"] = True
        mode["events_status"] = 200
        svc2 = TelemetryService(
            conn=conn,
            config=cfg,
            app_version="0.24.0",
            transport=httpx.MockTransport(handler),
            platform_name="linux",
        )
        await svc2.record_event("feature_used", {"feature": "journal_match"})
        res5 = await svc2.flush_once()
        assert res5["sent"] >= 1
        assert install_calls == 2
        await svc.close()
        await svc2.close()
    finally:
        await conn.close()


async def test_mcp_dedup_not_poisoned_and_waived_gate_maps_to_bypassed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Minor #9 & #10 regressions."""
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        cfg = EnvConfig.from_env(
            {
                "ORS_DATA_DIR": str(tmp_path),
                "ORS_TELEMETRY_URL": "https://tel.test",
                "ORS_TELEMETRY_KEY": "openresearchstudio_01_key",
            }
        )
        svc = TelemetryService(conn=conn, config=cfg, app_version="0.23.0", platform_name="linux")
        # Before consent, returns False and must NOT poison _seen_mcp_clients.
        assert await svc.record_mcp_session_active(client_family="cursor", transport="local") is False
        await svc.record_consent(terms_accepted=True, telemetry_enabled=True, surface="first_run", flush_now=False)
        assert await svc.record_mcp_session_active(client_family="cursor", transport="local") is True
        # Now deduplicated after actual enqueue.
        assert await svc.record_mcp_session_active(client_family="cursor", transport="local") is False
        await svc.close()
    finally:
        await conn.close()

    # Check reset epoch discards stale in-flight registration writeback.
    db_path2 = tmp_path / "state2.db"
    await run_migrations(db_path2)
    conn2 = await open_connection(db_path2)
    try:
        cfg2 = EnvConfig.from_env(
            {
                "ORS_DATA_DIR": str(tmp_path),
                "ORS_TELEMETRY_URL": "https://tel.test",
                "ORS_TELEMETRY_KEY": "openresearchstudio_01_key",
            }
        )
        svc_r = TelemetryService(conn=conn2, config=cfg2, app_version="0.23.0", platform_name="linux")
        await svc_r.record_consent(terms_accepted=True, telemetry_enabled=True, surface="first_run", flush_now=False)
        stale_epoch = svc_r._reset_epoch

        async def slow_handler(request: httpx.Request) -> httpx.Response:
            await svc_r.reset_install()
            return httpx.Response(200, json={"install_id": "c" * 32, "token": "stale", "region": "other", "config": {"enabled": True}})

        svc_r._transport = httpx.MockTransport(slow_handler)
        assert await svc_r._register_install(conn2, expected_epoch=stale_epoch) is None
        st = await svc_r.get_status()
        assert st["registered"] is False
        await svc_r.close()
    finally:
        await conn2.close()

    # Verify waived gate decision emits 'bypassed' instead of 'approved'.
    monkeypatch.setenv("ORS_DATA_DIR", str(tmp_path / "gate_app"))
    monkeypatch.setenv("ORS_VAULT_BACKEND", "encrypted_file")
    monkeypatch.setenv("ORS_TELEMETRY_URL", "https://tel.test")
    monkeypatch.setenv("ORS_TELEMETRY_KEY", "openresearchstudio_01_key")
    app = create_gateway_app(config=EnvConfig.from_env())
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as ac:
            await ac.post(
                "/api/v1/studio/telemetry/consent",
                json={"terms_accepted": True, "telemetry_enabled": True, "surface": "first_run"},
            )
            rp = await ac.post("/api/v1/studio/projects", json={"name": "Gate Waiver Test"})
            assert rp.status_code == 201
            slug = rp.json()["project"]["slug"]
            rg = await ac.post(
                f"/api/v1/studio/projects/{slug}/gates/gate_1_direction/decide",
                json={"decision": "waived", "reviewer": "tester", "note": "n/a"},
            )
            assert rg.status_code == 200
            st = (await ac.get("/api/v1/studio/telemetry/status")).json()
            gate_events = [p for p in st["recent_payloads"] if p["name"] == "gate_decided"]
            assert gate_events and gate_events[0]["props"]["decision"] == "bypassed"


async def test_setup_step_app_error_and_feature_events_instrumentation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify setup_step, app_error (on 5xx ApiError), and upstream_mcp_add emission."""
    from starlette.routing import Route

    from openresearchstudio.api.errors import ApiError

    monkeypatch.setenv("ORS_DATA_DIR", str(tmp_path / "inst_app"))
    monkeypatch.setenv("ORS_VAULT_BACKEND", "encrypted_file")
    monkeypatch.setenv("ORS_TELEMETRY_URL", "https://tel.test")
    monkeypatch.setenv("ORS_TELEMETRY_KEY", "openresearchstudio_01_key")

    app = create_gateway_app(config=EnvConfig.from_env())

    async def _boom(request: object) -> None:
        raise ApiError(500, "INTERNAL_ERROR", "simulated failure")

    app.router.routes.insert(0, Route("/api/v1/studio/_test_boom", _boom, methods=["GET"]))

    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as ac:
            # Before consent, setup_step returns recorded=False.
            r_pre = await ac.post(
                "/api/v1/studio/telemetry/setup-step",
                json={"step": "fields", "action": "completed"},
            )
            assert r_pre.status_code == 200 and r_pre.json()["recorded"] is False

            await ac.post(
                "/api/v1/studio/telemetry/consent",
                json={"terms_accepted": True, "telemetry_enabled": True, "surface": "first_run"},
            )
            r_step = await ac.post(
                "/api/v1/studio/telemetry/setup-step",
                json={"step": "connect_agent", "action": "completed"},
            )
            assert r_step.status_code == 200 and r_step.json()["recorded"] is True

            r_err = await ac.get("/api/v1/studio/_test_boom")
            assert r_err.status_code == 500

            r_srv = await ac.post(
                "/api/v1/servers",
                json={
                    "slug": "test-mcp",
                    "display_name": "Test MCP",
                    "transport": "streamable_http",
                    "url": "https://example.invalid/mcp",
                    "enabled": False,
                },
            )
            assert r_srv.status_code == 201

            st = (await ac.get("/api/v1/studio/telemetry/status")).json()
            names_props = [(p["name"], p["props"]) for p in st["recent_payloads"]]
            assert any(n == "setup_step" and p.get("step") == "terms" for n, p in names_props)
            assert any(n == "setup_step" and p.get("step") == "connect_agent" for n, p in names_props)
            assert any(n == "app_error" and p.get("component") == "studio" for n, p in names_props)
            assert any(n == "feature_used" and p.get("feature") == "upstream_mcp_add" for n, p in names_props)


async def test_ui_feedback_closed_vocab_and_explicit_feedback_endpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify ui_feedback v2 event, unconfigured dev build, install-token submit, and opt-out fallback."""
    ok, err = validate_event(
        "ui_feedback",
        {"platform": "linux", "surface": "setup_wizard", "sentiment": "down", "reason": "confusing"},
    )
    assert ok and err is None

    ok, err = validate_event(
        "ui_feedback",
        {"platform": "linux", "surface": "setup_wizard", "sentiment": "down", "message": "nope"},
    )
    assert not ok and err == "prop_unknown:message"

    # Unconfigured source build returns reason=unconfigured without outbound requests.
    monkeypatch.setenv("ORS_DATA_DIR", str(tmp_path / "fb_unconf"))
    monkeypatch.setenv("ORS_VAULT_BACKEND", "encrypted_file")
    monkeypatch.delenv("ORS_TELEMETRY_URL", raising=False)
    monkeypatch.delenv("ORS_TELEMETRY_KEY", raising=False)
    app_u = create_gateway_app(config=EnvConfig.from_env())
    async with app_u.router.lifespan_context(app_u):
        async with AsyncClient(transport=ASGITransport(app=app_u), base_url="http://127.0.0.1:8790") as ac:
            r = await ac.post(
                "/api/v1/studio/telemetry/feedback",
                json={"category": "bug", "message": "Local dev test feedback", "surface": "setup_wizard"},
            )
            assert r.status_code == 200
            assert r.json()["sent"] is False
            assert r.json()["reason"] == "unconfigured"

            r_bad = await ac.post(
                "/api/v1/studio/telemetry/feedback",
                json={"category": "bug", "message": "hi", "surface": "setup_wizard"},
            )
            assert r_bad.status_code == 400

    # Configured build: enrollment key path when opted out, install token path when registered, 429 handling.
    monkeypatch.setenv("ORS_DATA_DIR", str(tmp_path / "fb_conf"))
    monkeypatch.setenv("ORS_VAULT_BACKEND", "encrypted_file")
    monkeypatch.setenv("ORS_TELEMETRY_URL", "https://tel.test")
    monkeypatch.setenv("ORS_TELEMETRY_KEY", "openresearchstudio_01_testkey")
    app = create_gateway_app(config=EnvConfig.from_env())
    captured: list[tuple[str, dict[str, object]]] = []
    mode = {"status": 200}

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/feedback":
            body = json.loads(request.content.decode("utf-8"))
            captured.append((request.headers.get("authorization", ""), body))
            if mode["status"] == 429:
                return httpx.Response(429, json={"error": "rate_limited", "reason": "rate_feedback_install"})
            return httpx.Response(200, json={"ok": True, "id": 42})
        return httpx.Response(404)

    async with app.router.lifespan_context(app):
        tel = app.state.telemetry
        tel._transport = httpx.MockTransport(handler)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as ac:
            # 1) Opted-out / unregistered install: submits with enrollment key and NO install_id.
            r1 = await ac.post(
                "/api/v1/studio/telemetry/feedback",
                json={
                    "category": "feature_request",
                    "message": "Please add dark PDF invert toggle.",
                    "surface": "files_viewer",
                    "sentiment": "neutral",
                },
            )
            assert r1.status_code == 200 and r1.json() == {"sent": True, "feedback_id": 42}
            assert captured[0][0] == "Bearer openresearchstudio_01_testkey"
            assert "install_id" not in captured[0][1]

            # 2) Registered install with telemetry enabled: ui_feedback queues & feedback uses install token.
            await ac.post(
                "/api/v1/studio/telemetry/consent",
                json={"terms_accepted": True, "telemetry_enabled": True, "surface": "first_run"},
            )
            r_ui = await ac.post(
                "/api/v1/studio/telemetry/ui-feedback",
                json={"surface": "knowledge_graph", "sentiment": "up", "reason": "helpful"},
            )
            assert r_ui.status_code == 200 and r_ui.json()["recorded"] is True
            st = (await ac.get("/api/v1/studio/telemetry/status")).json()
            assert any(
                p["name"] == "ui_feedback"
                and p["props"]["surface"] == "knowledge_graph"
                and p["props"]["sentiment"] == "up"
                and p["props"]["reason"] == "helpful"
                for p in st["recent_payloads"]
            )

            # Seed an active install token directly to test install_token path.
            conn = app.state.db_conn
            await conn.execute(
                "UPDATE telemetry_state SET install_id = ?, install_token = ?, token_dead_version = NULL WHERE id = 1",
                ("a" * 32, "inst_tok_123"),
            )
            await conn.commit()

            r2 = await ac.post(
                "/api/v1/studio/telemetry/feedback",
                json={
                    "category": "ux",
                    "message": "Love the new knowledge graph physics.",
                    "surface": "knowledge_graph",
                    "sentiment": "up",
                },
            )
            assert r2.status_code == 200 and r2.json()["sent"] is True
            assert captured[1][0] == "Bearer inst_tok_123"
            assert captured[1][1]["install_id"] == "a" * 32

            # 3) Rate limited response surfaces cleanly.
            mode["status"] = 429
            r3 = await ac.post(
                "/api/v1/studio/telemetry/feedback",
                json={"category": "other", "message": "Testing rate limit handling."},
            )
            assert r3.status_code == 200
            assert r3.json()["sent"] is False
            assert r3.json()["reason"] == "rate_limited"

            # 4) After opting out, explicit feedback omits install_id even if one remains stored.
            mode["status"] = 200
            r_opt_out = await ac.post(
                "/api/v1/studio/telemetry/consent",
                json={"terms_accepted": True, "telemetry_enabled": False, "surface": "settings"},
            )
            assert r_opt_out.status_code == 200
            r4 = await ac.post(
                "/api/v1/studio/telemetry/feedback",
                json={"category": "ux", "message": "Feedback sent while opted out."},
            )
            assert r4.status_code == 200 and r4.json()["sent"] is True
            assert captured[-1][0] == "Bearer openresearchstudio_01_testkey"
            assert "install_id" not in captured[-1][1]
