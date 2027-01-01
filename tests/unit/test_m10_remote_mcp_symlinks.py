"""Isolated-DB tests for Milestone 10: Remote-Agent MCP Intelligence & Workspace Symlink Discipline.

Covers Roadmap Points #4, #8, #14b, #19 using isolated `tmp_path` DBs and directories only.
"""

from __future__ import annotations

import json
import os
import struct
import zlib
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastmcp.client import Client
from fastmcp.client.transports import FastMCPTransport
from fastmcp.exceptions import ToolError

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.db.repositories import (
    AccessRuleRepository,
    AgentRepository,
    MachineRepository,
)
from openresearchstudio.engine.event_bus import EventBus
from openresearchstudio.mcp_server.studio_provider import (
    _SIMULATED_PRINCIPAL,
    StudioContext,
    build_studio_mcp_server,
)
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.collision_guard import CollisionGuard
from openresearchstudio.studio.diagnostics import DiagnosticsLogger
from openresearchstudio.studio.human_requests import create_human_request
from openresearchstudio.studio.mcp_presets import scaffold_default_roles_for_machine
from openresearchstudio.studio.preferences import update_studio_preferences
from openresearchstudio.studio.projects import create_project, get_project
from openresearchstudio.studio.state_machine import parse_autonomy_request_spec
from openresearchstudio.vault.redactor import SecretRedactor


def _tool_payload(res) -> dict:
    sc = getattr(res, "structured_content", None) or getattr(res, "structuredContent", None)
    if isinstance(sc, dict):
        if "result" in sc and isinstance(sc["result"], dict) and len(sc) == 1:
            return sc["result"]
        return sc
    for blk in getattr(res, "content", []) or []:
        txt = getattr(blk, "text", None)
        if isinstance(txt, str) and txt.strip().startswith("{"):
            return json.loads(txt)
    return {}


def _make_minimal_png(width: int = 4, height: int = 4) -> bytes:
    def _chunk(ctype: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw = b"".join(b"\x00" + b"\x10\x80\xe0" * width for _ in range(height))
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(raw)) + _chunk(b"IEND", b"")


class _MemoryVaultStore:
    def __init__(self, initial: dict[str, str] | None = None) -> None:
        self._data: dict[str, str] = dict(initial or {})

    def list_names(self) -> list[str]:
        return sorted(self._data.keys())

    def get(self, name: str) -> str | None:
        return self._data.get(name)


class _FakeVaultResolver:
    def __init__(self, initial: dict[str, str] | None = None) -> None:
        self.store = _MemoryVaultStore(initial)
        self.active_backend = SimpleNamespace(value="memory")

    def resolve_mapping(self, mapping: dict[str, str]) -> dict[str, str]:
        return dict(mapping)


async def _make_env(tmp_path: Path, *, secrets: dict[str, str] | None = None):
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    db_path = data_dir / "state.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)

    m_repo = MachineRepository(conn)
    local_m = await m_repo.create(slug="local", display_name="Local Workstation")
    await conn.execute("UPDATE machines SET clearance_tier = 'local-only' WHERE id = ?", (local_m.id,))
    remote_m = await m_repo.create(slug="remote-laptop", display_name="Remote Laptop")
    await conn.execute("UPDATE machines SET clearance_tier = 'cloud' WHERE id = ?", (remote_m.id,))
    await conn.commit()
    await scaffold_default_roles_for_machine(conn, local_m.id, local_m.slug, grant_installed_presets=False)
    await scaffold_default_roles_for_machine(conn, remote_m.id, remote_m.slug, grant_installed_presets=False)

    redactor = SecretRedactor()
    diag = DiagnosticsLogger(data_dir=data_dir, redactor=redactor)
    vault_res = _FakeVaultResolver(secrets)
    ctx = StudioContext(
        data_dir=data_dir,
        attestation=AttestationService(b"m10-test-secret-bytes-0123456789"),
        collision_guard=CollisionGuard(),
        domain_packs_dir=Path("domain_packs").resolve(),
        base_url="http://127.0.0.1:8790",
        vault_resolver=vault_res,
        redactor=redactor,
        diagnostics_logger=diag,
        event_bus=EventBus(),
    )
    ctx.db_conn = conn
    sub = build_studio_mcp_server(ctx)
    return conn, ctx, sub, local_m, remote_m, diag, vault_res


def _principal(agent_slug: str, machine_slug: str, machine_id: str):
    return SimpleNamespace(
        agent_slug=agent_slug,
        machine_slug=machine_slug,
        machine_id=machine_id,
    )


@pytest.mark.asyncio
async def test_pillar1_host_resources_scope_local_vs_remote(tmp_path: Path) -> None:
    conn, _ctx, sub, local_m, remote_m, _diag, _vault = await _make_env(tmp_path)
    try:
        async with Client(FastMCPTransport(sub)) as client:
            tok = _SIMULATED_PRINCIPAL.set(_principal("lead-researcher", "local", local_m.id))
            try:
                loc_hr = _tool_payload(await client.call_tool("studio__get_host_resources", {}))
                assert loc_hr["measured_machine"] == "studio_host"
                assert loc_hr["studio_hostname"]
                assert "studio__run_project_job" in loc_hr["applies_to_tools"]
                assert loc_hr["caller_is_remote"] is False
                assert "REMOTE CALLER NOTICE" not in loc_hr["scope_notice"]

                loc_pf = _tool_payload(await client.call_tool("studio__check_preflight_budget", {"required_disk_gb": 0.1}))
                assert loc_pf["measured_machine"] == "studio_host"
                assert loc_pf["caller_is_remote"] is False
                assert not any("not remote machine" in w for w in loc_pf["warnings"])
            finally:
                _SIMULATED_PRINCIPAL.reset(tok)

            tok_r = _SIMULATED_PRINCIPAL.set(_principal("lead-researcher", "remote-laptop", remote_m.id))
            try:
                rem_hr = _tool_payload(await client.call_tool("studio__get_host_resources", {}))
                assert rem_hr["caller_is_remote"] is True
                assert rem_hr["caller_machine_slug"] == "remote-laptop"
                assert "REMOTE CALLER NOTICE" in rem_hr["scope_notice"]
                assert rem_hr["studio_hostname"] in rem_hr["scope_notice"]

                rem_pf = _tool_payload(await client.call_tool("studio__check_preflight_budget", {"required_disk_gb": 0.1}))
                assert rem_pf["caller_is_remote"] is True
                assert "REMOTE CALLER NOTICE" in rem_pf["scope_notice"]
                assert any("remote-laptop" in w for w in rem_pf["warnings"])
            finally:
                _SIMULATED_PRINCIPAL.reset(tok_r)
    finally:
        await conn.close()


def test_parse_autonomy_request_spec_shorthands_and_g5_rejection() -> None:
    all_4 = [
        "gate_1_direction",
        "gate_2_data_prereg",
        "gate_3_analysis_lock",
        "gate_4_journal",
    ]
    assert parse_autonomy_request_spec("", default_all_if_empty=True) == (all_4, [])
    assert parse_autonomy_request_spec(None, default_all_if_empty=True) == (all_4, [])
    assert parse_autonomy_request_spec([], default_all_if_empty=False) == ([], [])
    assert parse_autonomy_request_spec("all", default_all_if_empty=False) == (all_4, [])
    assert parse_autonomy_request_spec("autopilot_to_submission") == (all_4, [])
    assert parse_autonomy_request_spec("G1-G4") == (all_4, [])
    assert parse_autonomy_request_spec("gate_1_direction..gate_4_journal") == (all_4, [])
    assert parse_autonomy_request_spec("G1, G3") == (["gate_1_direction", "gate_3_analysis_lock"], [])
    assert parse_autonomy_request_spec("g2..g4") == (
        ["gate_2_data_prereg", "gate_3_analysis_lock", "gate_4_journal"],
        [],
    )
    # Hard reject G5 and invalid ranges
    assert parse_autonomy_request_spec("G5")[1] == ["G5"]
    assert parse_autonomy_request_spec("G1-G5")[1] == ["G1-G5"]
    assert parse_autonomy_request_spec("gate_5_presubmission")[1] == ["gate_5_presubmission"]
    assert parse_autonomy_request_spec("G4-G2")[1] == ["G4-G2"]


@pytest.mark.asyncio
async def test_pillar2_guided_project_setup_and_rigor_guards(tmp_path: Path) -> None:
    conn, _ctx, sub, local_m, _remote_m, _diag, _vault = await _make_env(tmp_path)
    try:
        tok = _SIMULATED_PRINCIPAL.set(_principal("lead-researcher", "local", local_m.id))
        try:
            async with Client(FastMCPTransport(sub)) as client:
                # Invalid rigor rejected BEFORE creating project folder/row
                with pytest.raises(Exception, match="Invalid rigor_mode"):
                    await client.call_tool(
                        "studio__create_project",
                        {"name": "Bad Rigor", "rigor_mode": "yolo"},
                    )
                assert not (tmp_path / "data" / "projects" / "bad-rigor").exists()

                # Empty-string entries in requested_delegated_gates rejected cleanly
                with pytest.raises(ToolError, match="no valid delegable"):
                    await client.call_tool(
                        "studio__create_project",
                        {"name": "Blank Gates", "requested_delegated_gates": [""]},
                    )
                with pytest.raises(ToolError, match="Cannot pair"):
                    await client.call_tool(
                        "studio__create_project",
                        {
                            "name": "Mismatch Mode",
                            "requested_autonomy_mode": "supervised",
                            "requested_delegated_gates": ["G1"],
                        },
                    )
                # G5 in requested_delegated_gates rejected BEFORE creating project
                with pytest.raises(Exception, match="non-delegable"):
                    await client.call_tool(
                        "studio__create_project",
                        {
                            "name": "Bad G5",
                            "requested_delegated_gates": ["gate_1_direction", "G5"],
                        },
                    )
                assert not (tmp_path / "data" / "projects" / "bad-g5").exists()

                # Valid guided create with requested autonomy -> always initializes supervised + Inbox request
                res = _tool_payload(
                    await client.call_tool(
                        "studio__create_project",
                        {
                            "name": "Guided Study",
                            "description": "Test math proofs",
                            "domain_pack": "mathematics",
                            "rigor_mode": "exploratory",
                            "requested_autonomy_mode": "delegated_gates",
                            "requested_delegated_gates": ["G1", "G2"],
                            "autonomy_rationale": "User asked to run literature and pilot autonomously.",
                        },
                    )
                )
                proj = res["project"]
                assert proj["rigor_mode"] == "exploratory"
                assert proj["autonomy_mode"] == "supervised"
                assert res["autonomy_status"] == "pending_human_approval"
                req = res["autonomy_request"]
                assert req["kind"] == "gate_autonomy_grant"
                assert req["expected_artifact"] == "gate_1_direction,gate_2_data_prereg"

                # Upgrade rigor allowed
                up = _tool_payload(
                    await client.call_tool(
                        "studio__update_project",
                        {
                            "project_id": proj["slug"],
                            "name": "Guided Study v2",
                            "rigor_mode": "preregistered_clinical",
                            "deliverable_type": "benchmark",
                        },
                    )
                )
                assert up["project"]["rigor_mode"] == "preregistered_clinical"
                assert up["project"]["name"] == "Guided Study v2"
                assert up["project"]["deliverable_type"] == "benchmark"

                # Downgrade rigor strictly blocked with HUMAN_SIGN_OFF_REQUIRED
                down = _tool_payload(
                    await client.call_tool(
                        "studio__update_project",
                        {
                            "project_id": proj["slug"],
                            "rigor_mode": "standard",
                        },
                    )
                )
                assert down["status"] == "HUMAN_SIGN_OFF_REQUIRED"
                assert down["error_code"] == "RIGOR_DOWNGRADE_BLOCKED"
                fresh = await get_project(conn, proj["id"])
                assert fresh["rigor_mode"] == "preregistered_clinical"
        finally:
            _SIMULATED_PRINCIPAL.reset(tok)
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_pillar2_approve_autonomy_shorthands_and_rest_rigor(tmp_path: Path) -> None:
    gw_dir = tmp_path / "gw"
    gw_dir.mkdir(parents=True, exist_ok=True)
    cfg = EnvConfig(
        data_dir=gw_dir,
        master_key_file=gw_dir / "master.key",
        env_file=gw_dir / ".env",
        host="127.0.0.1",
        port=8790,
        no_auth=True,
    )
    app = create_gateway_app(config=cfg)
    async with app.router.lifespan_context(app):
        conn = app.state.db_conn
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
            # Invalid rigor rejected without orphan
            r_bad = await ac.post(
                "/api/v1/studio/projects",
                json={"name": "Bad Rest Rigor", "rigor_mode": "relaxed"},
            )
            assert r_bad.status_code == 400
            assert not (cfg.data_dir / "projects" / "bad-rest-rigor").exists()

            r_ok = await ac.post(
                "/api/v1/studio/projects",
                json={"name": "Autonomy Rest", "rigor_mode": "exploratory"},
            )
            assert r_ok.status_code == 201
            pid = r_ok.json()["project"]["id"]
            assert r_ok.json()["project"]["rigor_mode"] == "exploratory"

            # Empty expected_artifact -> defaults to G1..G4 (matching ActionInbox UI)
            r_empty = await create_human_request(conn, project_id=pid, kind="gate_autonomy_grant", title="Default", expected_artifact="")
            resp_empty = await ac.post(f"/api/v1/studio/human-requests/{r_empty['id']}/approve-autonomy", json={})
            assert resp_empty.status_code == 200
            assert resp_empty.json()["policy"]["autonomy_mode"] == "autopilot_to_submission"
            assert len(resp_empty.json()["policy"]["delegated_gates"]) == 4

            # "G1-G4", "all", "autopilot_to_submission", "G1, G3"
            for spec, exp_mode, exp_len in [
                ("G1-G4", "autopilot_to_submission", 4),
                ("all", "autopilot_to_submission", 4),
                ("autopilot_to_submission", "autopilot_to_submission", 4),
                ("G1, G3", "delegated_gates", 2),
                ("gate_1_direction..gate_4_journal", "autopilot_to_submission", 4),
            ]:
                req = await create_human_request(conn, project_id=pid, kind="gate_autonomy_grant", title=spec, expected_artifact=spec)
                rr = await ac.post(f"/api/v1/studio/human-requests/{req['id']}/approve-autonomy", json={})
                assert rr.status_code == 200, f"Failed for {spec}: {rr.text}"
                assert rr.json()["policy"]["autonomy_mode"] == exp_mode
                assert len(rr.json()["policy"]["delegated_gates"]) == exp_len

            # Hard reject G5, G1-G5, and explicit empty []
            for bad_spec in ("G5", "G1-G5", "gate_5_presubmission"):
                req_b = await create_human_request(conn, project_id=pid, kind="gate_autonomy_grant", title=bad_spec, expected_artifact=bad_spec)
                rb = await ac.post(f"/api/v1/studio/human-requests/{req_b['id']}/approve-autonomy", json={})
                assert rb.status_code == 400
            req_e = await create_human_request(conn, project_id=pid, kind="gate_autonomy_grant", title="EmptyOverride", expected_artifact="G1")
            assert (await ac.post(f"/api/v1/studio/human-requests/{req_e['id']}/approve-autonomy", json={"delegated_gates": []})).status_code == 400


@pytest.mark.asyncio
async def test_pillar3_diagnostics_summary_presets_and_add_upstream(tmp_path: Path) -> None:
    conn, _ctx, sub, local_m, remote_m, diag, vault = await _make_env(
        tmp_path,
        secrets={"kaggle_api_token": "KGAT_dummy_value"},
    )
    try:
        fake_ssn = "123" + "-45-" + "6789"
        fake_key = "sk-" + "abcd" * 8
        _ctx.redactor.register(fake_key)
        diag.record_issue(
            title="Test error",
            description=f"Saw {fake_ssn} and {fake_key} in call.",
            category="bug_report",
            severity="error",
        )

        async with Client(FastMCPTransport(sub)) as client:
            # Local caller gets paths; secrets/PHI scrubbed
            tok_l = _SIMULATED_PRINCIPAL.set(_principal("advisory-qa", "local", local_m.id))
            try:
                s_loc = _tool_payload(
                    await client.call_tool("studio__get_diagnostics_summary", {"include_markdown_digest": True})
                )
                assert s_loc["caller_is_remote"] is False
                assert "diagnostics_dir" in s_loc
                assert "studio__get_diagnostics_summary" in s_loc["debug_prompt"]
                assert fake_ssn not in json.dumps(s_loc)
                assert fake_key not in json.dumps(s_loc)
                assert "markdown_digest" in s_loc
            finally:
                _SIMULATED_PRINCIPAL.reset(tok_l)

            # Remote caller omits host-local paths AND scrubs embedded host paths
            diag.record_issue(
                title="Host path incident",
                description=f"Failed reading {tmp_path / 'secret_dir' / 'file.csv'}",
                category="mcp_error",
                severity="warning",
            )
            tok_r = _SIMULATED_PRINCIPAL.set(_principal("reviewer", "remote-laptop", remote_m.id))
            try:
                s_rem = _tool_payload(
                    await client.call_tool("studio__get_diagnostics_summary", {"include_markdown_digest": True})
                )
                assert s_rem["caller_is_remote"] is True
                for pk in ("diagnostics_dir", "global_incidents_path", "global_events_path", "summary_markdown_path", "project_log_path"):
                    assert pk not in s_rem
                assert "Diagnostics Directory:" not in s_rem["markdown_digest"]
                assert str(tmp_path) not in json.dumps(s_rem)
            finally:
                _SIMULATED_PRINCIPAL.reset(tok_r)

            # Presets vault status + guards + add_upstream default grant_roles
            tok_lead_r = _SIMULATED_PRINCIPAL.set(_principal("lead-researcher", "remote-laptop", remote_m.id))
            try:
                presets_res = _tool_payload(await client.call_tool("studio__list_recommended_mcps", {}))
                by_id = {p["id"]: p for p in presets_res["presets"]}
                assert by_id["kaggle"]["required_secrets"][0]["configured"] is True
                assert by_id["kaggle"]["missing_secrets"] == []
                assert by_id["github"]["required_secrets"][0]["configured"] is False
                assert by_id["github"]["missing_secrets"] == ["github_pat"]

                # Path-configured preset blocked cleanly
                sq = _tool_payload(await client.call_tool("studio__install_mcp_preset", {"preset_id": "sqlite"}))
                assert sq["status"] == "PATH_CONFIG_REQUIRED"
                fs = _tool_payload(await client.call_tool("studio__install_mcp_preset", {"preset_id": "filesystem"}))
                assert fs["status"] == "PATH_CONFIG_REQUIRED"

                # Missing secret preset blocked cleanly
                gh = _tool_payload(await client.call_tool("studio__install_mcp_preset", {"preset_id": "github"}))
                assert gh["status"] == "MISSING_SECRETS"
                assert gh["missing_secrets"] == ["github_pat"]
                assert gh["suggested_action_args"][0]["kind"] == "credential_or_secret"

                # Secret-ready preset succeeds
                vault.store._data["github_pat"] = "ghp_dummy"
                gh_ok = _tool_payload(await client.call_tool("studio__install_mcp_preset", {"preset_id": "github"}))
                assert gh_ok["server"]["slug"] == "github"
                assert "lead-researcher" in gh_ok["granted_roles"]
                assert "remote-laptop" in gh_ok["granted_machines"]

                # add_upstream_server with grant_roles=None grants DEFAULT_RESEARCH_ROLES + caller role on remote + local
                add_res = _tool_payload(
                    await client.call_tool(
                        "studio__add_upstream_server",
                        {
                            "slug": "example-http",
                            "display_name": "Example HTTP",
                            "transport": "streamable_http",
                            "url": "https://example.com/mcp",
                            "enabled": False,
                        },
                    )
                )
                assert "lead-researcher" in add_res["granted_roles"]
                assert "data-curator" in add_res["granted_roles"]
                assert set(add_res["granted_machines"]) == {"remote-laptop", "local"}
                rules = await AccessRuleRepository(conn).list_all()
                server_rules = [r for r in rules if r.server_id == add_res["server"]["id"]]
                assert len(server_rules) >= 4  # 2 machines + roles on both
                # Confirm agent records actually have rules on remote-laptop
                r_agents = {a.slug: a.id for a in await AgentRepository(conn).list_by_machine(remote_m.id)}
                assert any(r.scope_id == r_agents["lead-researcher"] for r in server_rules)
            finally:
                _SIMULATED_PRINCIPAL.reset(tok_lead_r)
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_pillar4_workspace_links_security_phi_toctou_and_integration(tmp_path: Path) -> None:
    probe_src = tmp_path / ".symlink_probe_src"
    probe_dst = tmp_path / ".symlink_probe_dst"
    probe_src.write_text("ok", encoding="utf-8")
    try:
        os.symlink(probe_src, probe_dst)
    except OSError as exc:
        if getattr(exc, "winerror", None) == 1314:
            pytest.skip("Windows runner lacks SeCreateSymbolicLinkPrivilege")
        raise
    else:
        probe_dst.unlink(missing_ok=True)
        probe_src.unlink(missing_ok=True)

    gw_dir = tmp_path / "data"
    gw_dir.mkdir(parents=True, exist_ok=True)
    cfg = EnvConfig(
        data_dir=gw_dir,
        master_key_file=gw_dir / "master.key",
        env_file=gw_dir / ".env",
        host="127.0.0.1",
        port=8790,
        no_auth=True,
    )
    app = create_gateway_app(config=cfg)
    async with app.router.lifespan_context(app):
        conn = app.state.db_conn
        m_repo = MachineRepository(conn)
        local_m = await m_repo.get_by_slug("local")
        if local_m is None:
            local_m = await m_repo.create(slug="local", display_name="Local")
            await scaffold_default_roles_for_machine(conn, local_m.id, local_m.slug, grant_installed_presets=False)
        await conn.execute("UPDATE machines SET clearance_tier = 'local-only' WHERE id = ?", (local_m.id,))
        remote_m = await m_repo.create(slug="remote-box", display_name="Remote Box")
        await conn.execute("UPDATE machines SET clearance_tier = 'cloud' WHERE id = ?", (remote_m.id,))
        await conn.commit()
        await scaffold_default_roles_for_machine(conn, remote_m.id, remote_m.slug, grant_installed_presets=False)

        ctx = StudioContext(
            data_dir=cfg.data_dir,
            attestation=app.state.studio_ctx.attestation,
            collision_guard=app.state.studio_ctx.collision_guard,
            domain_packs_dir=Path("domain_packs").resolve(),
            base_url="http://127.0.0.1:8790",
            redactor=app.state.redactor,
            diagnostics_logger=app.state.diagnostics_logger,
            event_bus=app.state.event_bus,
        )
        ctx.db_conn = conn
        sub = build_studio_mcp_server(ctx)

        proj = await create_project(conn, data_dir=cfg.data_dir, name="WS Links Project")
        slug, root = proj["slug"], Path(proj["root_path"])

        # Prepare external files/dirs outside data_dir
        ext_root = tmp_path / "external_exp"
        ext_dir = ext_root / "run_01"
        ext_dir.mkdir(parents=True)
        (ext_dir / "metrics.json").write_text(json.dumps({"auroc": 0.912, "marker": "EXT_GREP_TOKEN"}), encoding="utf-8")
        (ext_dir / "train.py").write_text("print('training model EXT_CODE_HIT')\n", encoding="utf-8")
        ext_fig = ext_root / "roc.png"
        ext_fig.write_bytes(_make_minimal_png())

        # External dir with escaping nested symlink
        bad_nest = ext_root / "bad_nest"
        bad_nest.mkdir()
        secret_outside = tmp_path / "outside_secret.txt"
        secret_outside.write_text("top secret", encoding="utf-8")
        os.symlink(secret_outside, bad_nest / "escape.txt")

        # External file with PHI
        phi_file = ext_root / "phi_notes.txt"
        fake_ssn = "123" + "-45-" + "6789"
        phi_file.write_text(f"Patient SSN: {fake_ssn}\n", encoding="utf-8")

        tok_l = _SIMULATED_PRINCIPAL.set(_principal("lead-researcher", "local", local_m.id))
        try:
            async with Client(FastMCPTransport(sub)) as client:
                # 1. Link external dir + file cleanly
                lk_dir = _tool_payload(
                    await client.call_tool(
                        "studio__link_workspace_artifact",
                        {
                            "project_id": slug,
                            "external_path": str(ext_dir),
                            "rel_path": "results/external_run",
                            "description": "External benchmark run outputs",
                        },
                    )
                )
                assert lk_dir["status"] == "ok"
                assert lk_dir["gitignore_updated"] is True
                gi_text = (root / ".gitignore").read_text(encoding="utf-8")
                assert "results/external_run" in gi_text.splitlines()
                assert "results/external_run/" not in gi_text.splitlines()

                lk_fig = _tool_payload(
                    await client.call_tool(
                        "studio__link_workspace_artifact",
                        {
                            "project_id": slug,
                            "external_path": str(ext_fig),
                            "rel_path": "figures/ext_roc.png",
                        },
                    )
                )
                assert lk_fig["status"] == "ok"

                # 2. Disallowed destinations & sources rejected
                for bad_rel in ("data/foo", "protocol/hyp.md", "manuscript/ext.tex", "results", "DECISIONS.md", ".ors/foo"):
                    with pytest.raises(ToolError):
                        await client.call_tool(
                            "studio__link_workspace_artifact",
                            {"project_id": slug, "external_path": str(ext_fig), "rel_path": bad_rel},
                        )

                # Inside data_dir, project ancestor, existing file collision, escaping nested symlink
                with pytest.raises(ToolError):
                    await client.call_tool(
                        "studio__link_workspace_artifact",
                        {"project_id": slug, "external_path": str(cfg.data_dir / "state.db"), "rel_path": "scratch/db.sqlite"},
                    )
                with pytest.raises(ToolError):
                    await client.call_tool(
                        "studio__link_workspace_artifact",
                        {"project_id": slug, "external_path": str(tmp_path), "rel_path": "scratch/anc"},
                    )
                with pytest.raises(ToolError):
                    await client.call_tool(
                        "studio__link_workspace_artifact",
                        {"project_id": slug, "external_path": str(ext_fig), "rel_path": "notes/00_brief.md"},
                    )
                with pytest.raises(Exception, match="escapes"):
                    await client.call_tool(
                        "studio__link_workspace_artifact",
                        {"project_id": slug, "external_path": str(bad_nest), "rel_path": "results/bad_nest"},
                    )

                # 3. list_artifacts, read_artifact, search_workspace, commit_analysis_run, register_figure all work!
                la = _tool_payload(await client.call_tool("studio__list_artifacts", {"project_id": slug}))
                by_path = {f["path"]: f for f in la["files"]}
                assert by_path["results/external_run/metrics.json"]["is_linked_external"] is True
                assert by_path["figures/ext_roc.png"]["is_linked_external"] is True

                ra = _tool_payload(
                    await client.call_tool(
                        "studio__read_artifact",
                        {"project_id": slug, "rel_path": "results/external_run/metrics.json"},
                    )
                )
                assert ra["is_linked_external"] is True
                assert ra["read_only"] is True
                assert "EXT_GREP_TOKEN" in ra["content"]

                sw = _tool_payload(
                    await client.call_tool(
                        "studio__search_workspace",
                        {"project_id": slug, "query": "EXT_GREP_TOKEN"},
                    )
                )
                assert any(m["path"] == "results/external_run/metrics.json" for m in sw["matches"])

                car = _tool_payload(
                    await client.call_tool(
                        "studio__commit_analysis_run",
                        {
                            "project_id": slug,
                            "run_label": "ext-run-1",
                            "script_path": "results/external_run/train.py",
                            "metrics_path": "results/external_run/metrics.json",
                        },
                    )
                )
                assert car["script_sha256"]
                assert car["metrics_sha256"]

                rf = _tool_payload(
                    await client.call_tool(
                        "studio__register_figure",
                        {
                            "project_id": slug,
                            "rel_path": "figures/ext_roc.png",
                            "caption": "External ROC curve",
                        },
                    )
                )
                assert rf["figure"]["sha256"]

                # 4. Read-only enforcement via write_project_file & workspace_git_ops
                wf = _tool_payload(
                    await client.call_tool(
                        "studio__write_project_file",
                        {
                            "project_id": slug,
                            "rel_path": "results/external_run/metrics.json",
                            "content": "{}",
                        },
                    )
                )
                assert wf["status"] == "WORKSPACE_LINK_READ_ONLY"
                with pytest.raises(ToolError, match="traversal|escapes"):
                    await client.call_tool(
                        "studio__write_project_file",
                        {
                            "project_id": slug,
                            "rel_path": "../outside.txt",
                            "content": "blocked",
                        },
                    )
                with pytest.raises(ToolError, match="WORKSPACE_LINK_READ_ONLY"):
                    await client.call_tool(
                        "studio__workspace_git_ops",
                        {"project_id": slug, "action": "move", "from_path": "results/external_run/train.py", "to_path": "src/train.py"},
                    )

                # 5. Post-link TOCTOU nested symlink escape blocked at read time!
                os.symlink(secret_outside, ext_dir / "toctou_escape.txt")
                la2 = _tool_payload(await client.call_tool("studio__list_artifacts", {"project_id": slug}))
                assert "results/external_run/toctou_escape.txt" not in {f["path"] for f in la2["files"]}
                with pytest.raises(Exception, match="escapes"):
                    await client.call_tool(
                        "studio__read_artifact",
                        {"project_id": slug, "rel_path": "results/external_run/toctou_escape.txt"},
                    )
                (ext_dir / "toctou_escape.txt").unlink()

                # 6. Link PHI file under local-only allowed; verify cloud caller blocked!
                lk_phi = _tool_payload(
                    await client.call_tool(
                        "studio__link_workspace_artifact",
                        {"project_id": slug, "external_path": str(phi_file), "rel_path": "notes/ext_phi.txt"},
                    )
                )
                assert lk_phi["status"] == "ok"
                assert lk_phi["phi_high_count"] >= 1
        finally:
            _SIMULATED_PRINCIPAL.reset(tok_l)

        # Remote/cloud checks
        tok_r = _SIMULATED_PRINCIPAL.set(_principal("lead-researcher", "remote-box", remote_m.id))
        try:
            async with Client(FastMCPTransport(sub)) as client:
                # Remote blocked outside allowed_data_roots FIRST
                with pytest.raises(ToolError, match="allowed_data_roots"):
                    await client.call_tool(
                        "studio__link_workspace_artifact",
                        {"project_id": slug, "external_path": str(ext_fig), "rel_path": "figures/ext_rem.png"},
                    )

                # Allow ext_root, then cloud STILL cannot link PHI file
                await update_studio_preferences(conn, {"allowed_data_roots": [str(ext_root)]})
                phi_blk = _tool_payload(
                    await client.call_tool(
                        "studio__link_workspace_artifact",
                        {"project_id": slug, "external_path": str(phi_file), "rel_path": "notes/ext_phi2.txt"},
                    )
                )
                assert phi_blk["status"] == "PHI_EGRESS_BLOCKED"

                # Cloud cannot read or list existing PHI-flagged workspace link, and action='list' redacts target_path + findings
                phi_rd = _tool_payload(
                    await client.call_tool(
                        "studio__read_artifact",
                        {"project_id": slug, "rel_path": "notes/ext_phi.txt"},
                    )
                )
                assert phi_rd["status"] == "PHI_EGRESS_BLOCKED"
                la_c = _tool_payload(await client.call_tool("studio__list_artifacts", {"project_id": slug}))
                assert "notes/ext_phi.txt" not in {f["path"] for f in la_c["files"]}
                lk_list_c = _tool_payload(
                    await client.call_tool("studio__link_workspace_artifact", {"project_id": slug, "action": "list"})
                )
                phi_entry = next(lk for lk in lk_list_c["workspace_links"] if lk["rel_path"] == "notes/ext_phi.txt")
                assert phi_entry["target_path"] == "<redacted:phi>"
                assert phi_entry["phi_blocked"] is True
                for f in phi_entry["phi_findings"]:
                    assert "excerpt" not in f and "detail" not in f and "file" not in f
                non_phi_entry = next(lk for lk in lk_list_c["workspace_links"] if lk["rel_path"] == "results/external_run")
                assert non_phi_entry["target_path"] == "<host-linked>"

                # Truncated external directory (>200 files) fails closed with PHI_SCAN_INCOMPLETE on cloud
                big_dir = ext_root / "big_dir"
                big_dir.mkdir(exist_ok=True)
                for idx in range(205):
                    (big_dir / f"f_{idx:03d}.txt").write_text("ok", encoding="utf-8")
                trunc_res = _tool_payload(
                    await client.call_tool(
                        "studio__link_workspace_artifact",
                        {"project_id": slug, "external_path": str(big_dir), "rel_path": "results/big_dir"},
                    )
                )
                assert trunc_res["status"] == "PHI_SCAN_INCOMPLETE"
                assert not (root / "results" / "big_dir").exists()
        finally:
            _SIMULATED_PRINCIPAL.reset(tok_r)

        # REST integration (/files, /file, /file-raw, PUT /file block, DELETE child block, DELETE link safe)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
            r_list = await ac.get(f"/api/v1/studio/projects/{slug}/files")
            assert r_list.status_code == 200
            rf_by_p = {f["path"]: f for f in r_list.json()["files"]}
            assert rf_by_p["results/external_run/metrics.json"]["is_linked_external"] is True
            assert len(r_list.json()["workspace_links"]) == 3

            r_read = await ac.get(f"/api/v1/studio/projects/{slug}/file", params={"path": "results/external_run/metrics.json"})
            assert r_read.status_code == 200
            assert r_read.json()["is_linked_external"] is True
            assert r_read.json()["read_only"] is True

            r_raw = await ac.get(f"/api/v1/studio/projects/{slug}/file-raw", params={"path": "figures/ext_roc.png"})
            assert r_raw.status_code == 200
            assert r_raw.content.startswith(b"\x89PNG")

            r_put = await ac.put(
                f"/api/v1/studio/projects/{slug}/file",
                json={"rel_path": "results/external_run/metrics.json", "content": "{}"},
            )
            assert r_put.status_code == 403
            assert r_put.json()["error"]["code"] == "WORKSPACE_LINK_READ_ONLY"

            r_del_child = await ac.delete(
                f"/api/v1/studio/projects/{slug}/file",
                params={"path": "results/external_run/metrics.json"},
            )
            assert r_del_child.status_code == 403
            assert (ext_dir / "metrics.json").exists()

            # Deleting or moving parent folder containing tracked link is blocked cleanly
            r_del_parent = await ac.delete(
                f"/api/v1/studio/projects/{slug}/file",
                params={"path": "results", "recursive": True},
            )
            assert r_del_parent.status_code == 403
            assert r_del_parent.json()["error"]["code"] == "WORKSPACE_LINK_READ_ONLY"
            r_mv_parent = await ac.post(
                f"/api/v1/studio/projects/{slug}/file-move",
                json={"from_path": "results", "to_path": "results_moved"},
            )
            assert r_mv_parent.status_code == 403
            assert r_mv_parent.json()["error"]["code"] == "WORKSPACE_LINK_READ_ONLY"

            # Delete top-level link removes ONLY symlink & DB row; external target stays intact!
            r_del_top = await ac.delete(
                f"/api/v1/studio/projects/{slug}/file",
                params={"path": "results/external_run"},
            )
            assert r_del_top.status_code == 200
            assert r_del_top.json()["unlinked_external"] is True
            assert not (root / "results" / "external_run").is_symlink()
            assert (ext_dir / "metrics.json").exists()
            assert "results/external_run" not in (root / ".gitignore").read_text(encoding="utf-8").splitlines()
