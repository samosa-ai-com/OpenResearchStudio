"""MCP contract tests over real Streamable HTTP endpoints & 4 role profiles."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from openresearchstudio.api.routers.snippets import _discover_candidate_base_urls
from openresearchstudio.app import create_gateway_app
from openresearchstudio.auth.tokens import issue_client_token
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.repositories import (
    AccessRuleRepository,
    AgentRepository,
    ClientTokenRepository,
    MachineRepository,
    UpstreamServerRepository,
)
from openresearchstudio.mcp_server.studio_provider import (
    ROLE_ALLOWLISTS,
    SYSTEM_CONFIG_TOOL_NAMES,
    TOOL_METADATA,
    StudioContext,
    build_studio_mcp_server,
)
from openresearchstudio.studio.state_machine import STAGE_ALLOWED_NEXT_ACTIONS


def _extract_json_rpc_payload(text: str) -> dict:
    for line in text.splitlines():
        if line.startswith("data: "):
            return json.loads(line[6:])
    return json.loads(text)


@pytest.mark.asyncio
async def test_mcp_role_isolation_instructions_and_gate_enforcement() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        cfg = EnvConfig.from_env({"ORS_DATA_DIR": tmp, "ORS_HOST": "127.0.0.1", "ORS_PORT": "18791"})
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            conn = app.state.db_conn
            local = await MachineRepository(conn).get_by_slug("local")
            assert local is not None
            agents = {a.slug: a for a in await AgentRepository(conn).list_by_machine(local.id)}
            assert set(agents.keys()) >= {"lead-researcher", "reviewer", "advisory-qa", "data-curator"}

            tok_repo = ClientTokenRepository(conn)
            tokens: dict[str, str] = {}
            for slug in ("lead-researcher", "reviewer", "advisory-qa", "data-curator"):
                issued = await issue_client_token(tok_repo, agent_id=agents[slug].id, label=f"t-{slug}")
                tokens[slug] = issued.plaintext

            await app.state.policy_engine.reload(
                server_repo=UpstreamServerRepository(conn),
                machine_repo=MachineRepository(conn),
                agent_repo=AgentRepository(conn),
                token_repo=tok_repo,
                rule_repo=AccessRuleRepository(conn),
            )

            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:18791") as ac:
                # Seed a project via REST
                pr = await ac.post("/api/v1/studio/projects", json={"name": "Contract Study"})
                assert pr.status_code == 201
                proj_id = pr.json()["project"]["id"]

                sessions: dict[str, str] = {}
                for slug, tok in tokens.items():
                    h = {
                        "Authorization": f"Bearer {tok}",
                        "Accept": "application/json, text/event-stream",
                        "Content-Type": "application/json",
                    }
                    r_init = await ac.post(
                        f"/p/local/{slug}/mcp",
                        headers=h,
                        json={
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "initialize",
                            "params": {
                                "protocolVersion": "2025-11-25",
                                "capabilities": {},
                                "clientInfo": {"name": "pytest", "version": "1"},
                            },
                        },
                    )
                    assert r_init.status_code == 200
                    assert "OpenResearchStudio" in r_init.text
                    assert "GATE_REQUIRED" in r_init.text
                    sid = r_init.headers.get("mcp-session-id")
                    if sid:
                        h["mcp-session-id"] = sid
                    sessions[slug] = sid or ""

                    r_list = await ac.post(
                        f"/p/local/{slug}/mcp",
                        headers=h,
                        json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
                    )
                    assert r_list.status_code == 200
                    data = _extract_json_rpc_payload(r_list.text)
                    tool_names = {t["name"] for t in data["result"]["tools"]}

                    if slug == "lead-researcher":
                        assert "studio__write_project_file" in tool_names
                        assert "studio__advance_phase" in tool_names
                        assert "studio__create_project" in tool_names
                        assert "studio__link_local_dataset" in tool_names
                        assert "studio__create_custom_skill" in tool_names
                        assert "studio__bulk_toggle_skills" in tool_names
                        assert "studio__update_human_ai_task" in tool_names
                        assert "studio__select_journal" in tool_names
                        assert "studio__commit_analysis_run" in tool_names
                        assert "studio__register_figure" in tool_names
                        for cfg_tool in SYSTEM_CONFIG_TOOL_NAMES:
                            assert f"studio__{cfg_tool}" in tool_names
                        assert "studio__submit_review_report" not in tool_names
                    elif slug == "reviewer":
                        assert "studio__submit_review_report" in tool_names
                        assert "studio__write_project_file" not in tool_names
                        assert "studio__advance_phase" not in tool_names
                        for cfg_tool in SYSTEM_CONFIG_TOOL_NAMES:
                            assert f"studio__{cfg_tool}" not in tool_names
                    elif slug == "advisory-qa":
                        assert "studio__project_overview" in tool_names
                        assert "studio__skills_search" in tool_names
                        assert "studio__write_project_file" not in tool_names
                        assert "studio__submit_review_report" not in tool_names
                        for cfg_tool in SYSTEM_CONFIG_TOOL_NAMES:
                            assert f"studio__{cfg_tool}" not in tool_names
                    elif slug == "data-curator":
                        assert "studio__discover_datasets" in tool_names
                        assert "studio__link_local_dataset" in tool_names
                        assert "studio__create_project" not in tool_names
                        assert "studio__write_project_file" not in tool_names
                        for cfg_tool in SYSTEM_CONFIG_TOOL_NAMES:
                            assert f"studio__{cfg_tool}" not in tool_names

                # Verify lead-researcher calling advance_phase hits GATE_REQUIRED + _next_hint
                h_lead = {
                    "Authorization": f"Bearer {tokens['lead-researcher']}",
                    "Accept": "application/json, text/event-stream",
                    "Content-Type": "application/json",
                }
                if sessions["lead-researcher"]:
                    h_lead["mcp-session-id"] = sessions["lead-researcher"]
                r_call = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 3,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__advance_phase",
                            "arguments": {"project_id": proj_id, "target_phase": "full_analysis"},
                        },
                    },
                )
                assert r_call.status_code == 200
                assert "GATE_REQUIRED" in r_call.text
                assert "_next_hint" in r_call.text

                # Verify Skill Librarian works over MCP
                r_sk = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 4,
                        "method": "tools/call",
                        "params": {"name": "studio__skills_recommend", "arguments": {"project_id": proj_id}},
                    },
                )
                assert r_sk.status_code == 200
                assert "recommended_skills" in r_sk.text

                # Verify reviewer direct call to write_project_file is denied!
                h_rev = {
                    "Authorization": f"Bearer {tokens['reviewer']}",
                    "Accept": "application/json, text/event-stream",
                    "Content-Type": "application/json",
                }
                if sessions["reviewer"]:
                    h_rev["mcp-session-id"] = sessions["reviewer"]
                r_denied = await ac.post(
                    "/p/local/reviewer/mcp",
                    headers=h_rev,
                    json={
                        "jsonrpc": "2.0",
                        "id": 5,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__write_project_file",
                            "arguments": {"project_id": proj_id, "rel_path": "notes/hack.md", "content": "nope"},
                        },
                    },
                )
                assert r_denied.status_code == 200
                assert "error" in r_denied.text.lower() or "denied" in r_denied.text.lower() or "not found" in r_denied.text.lower()
                assert not (Path(tmp) / "projects" / "contract-study" / "notes" / "hack.md").exists()

                # Verify reviewer & advisory-qa cannot call system config tools
                for denied_role in ("reviewer", "advisory-qa"):
                    hr = {
                        "Authorization": f"Bearer {tokens[denied_role]}",
                        "Accept": "application/json, text/event-stream",
                        "Content-Type": "application/json",
                    }
                    if sessions[denied_role]:
                        hr["mcp-session-id"] = sessions[denied_role]
                    r_cfg_denied = await ac.post(
                        f"/p/local/{denied_role}/mcp",
                        headers=hr,
                        json={
                            "jsonrpc": "2.0",
                            "id": 6,
                            "method": "tools/call",
                            "params": {
                                "name": "studio__update_studio_config",
                                "arguments": {"include_non_english_skills": True},
                            },
                        },
                    )
                    assert r_cfg_denied.status_code == 200
                    assert "error" in r_cfg_denied.text.lower() or "denied" in r_cfg_denied.text.lower() or "not found" in r_cfg_denied.text.lower()

                # Verify lead-researcher can call new project + system config MCP tools
                r_cp = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 7,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__create_project",
                            "arguments": {"name": "MCP Created Study"},
                        },
                    },
                )
                assert r_cp.status_code == 200
                assert "mcp-created-study" in r_cp.text

                r_bt = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 8,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__bulk_toggle_skills",
                            "arguments": {"preset": "disable_non_english"},
                        },
                    },
                )
                assert r_bt.status_code == 200
                assert "updated_count" in r_bt.text

                r_add_srv = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 9,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__add_upstream_server",
                            "arguments": {
                                "slug": "demo-http",
                                "display_name": "Demo HTTP",
                                "transport": "streamable_http",
                                "url": "https://example.invalid/mcp",
                                "enabled": False,
                            },
                        },
                    },
                )
                assert r_add_srv.status_code == 200
                assert "demo-http" in r_add_srv.text

                r_list_srv = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 10,
                        "method": "tools/call",
                        "params": {"name": "studio__list_upstream_servers", "arguments": {}},
                    },
                )
                assert r_list_srv.status_code == 200
                assert "demo-http" in r_list_srv.text

                r_upd_cfg = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 11,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__update_studio_config",
                            "arguments": {
                                "active_model_preset": "local-ollama",
                                "preset_base_url": "http://127.0.0.1:11434/v1",
                                "include_non_english_skills": False,
                            },
                        },
                    },
                )
                assert r_upd_cfg.status_code == 200
                assert "local-ollama" in r_upd_cfg.text

                r_get_cfg = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 12,
                        "method": "tools/call",
                        "params": {"name": "studio__get_studio_config", "arguments": {}},
                    },
                )
                assert r_get_cfg.status_code == 200
                assert "local-ollama" in r_get_cfg.text

                # Exercise the 4 newly implemented MCP write tools + save_paper metadata parity
                r_task_new = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 13,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__update_human_ai_task",
                            "arguments": {
                                "project_id": proj_id,
                                "title": "Verify IRB waiver",
                                "owner": "human",
                                "category": "irb",
                                "status": "pending",
                                "description": "Confirm exemption status.",
                            },
                        },
                    },
                )
                assert r_task_new.status_code == 200
                task_payload = _extract_json_rpc_payload(r_task_new.text)
                task_obj = json.loads(task_payload["result"]["content"][0]["text"])["task"]
                assert task_obj["title"] == "Verify IRB waiver"
                task_id = task_obj["id"]

                r_task_upd = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 14,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__update_human_ai_task",
                            "arguments": {
                                "project_id": proj_id,
                                "task_id": task_id,
                                "title": "Verify IRB waiver",
                                "owner": "human",
                                "status": "done",
                            },
                        },
                    },
                )
                assert r_task_upd.status_code == 200
                assert "HUMAN_TASK_PROTECTED" in r_task_upd.text

                r_ai_task_new = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 140,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__update_human_ai_task",
                            "arguments": {
                                "project_id": proj_id,
                                "title": "Run baseline check",
                                "owner": "ai",
                                "status": "pending",
                            },
                        },
                    },
                )
                assert r_ai_task_new.status_code == 200
                ai_task_id = json.loads(_extract_json_rpc_payload(r_ai_task_new.text)["result"]["content"][0]["text"])["task"]["id"]

                r_ai_task_upd = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 141,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__update_human_ai_task",
                            "arguments": {
                                "project_id": proj_id,
                                "task_id": ai_task_id,
                                "status": "done",
                            },
                        },
                    },
                )
                assert r_ai_task_upd.status_code == 200
                assert '"status": "done"' in r_ai_task_upd.text or '"status":"done"' in r_ai_task_upd.text

                r_sel_j = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 15,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__select_journal",
                            "arguments": {
                                "project_id": proj_id,
                                "journal_id": "ieee_tbme",
                                "reporting_standard": "TRIPOD+AI",
                            },
                        },
                    },
                )
                assert r_sel_j.status_code == 200
                assert "ieee_tbme" in r_sel_j.text
                assert "TRIPOD+AI" in r_sel_j.text

                proj_root = Path(tmp) / "projects" / "contract-study"
                (proj_root / "src" / "run.py").write_text("print('ok')\n", encoding="utf-8")
                (proj_root / "results" / "metrics.json").write_text('{"auc": 0.85}\n', encoding="utf-8")
                (proj_root / "figures" / "fig1.png").write_bytes(b"PNGDATA")

                r_car = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 16,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__commit_analysis_run",
                            "arguments": {
                                "project_id": proj_id,
                                "run_label": "run_001",
                                "script_path": "src/run.py",
                                "metrics_path": "results/metrics.json",
                                "seed": 42,
                                "notes": "baseline CV",
                            },
                        },
                    },
                )
                assert r_car.status_code == 200
                assert "analysis_run:run_001" in r_car.text
                assert "script_sha256" in r_car.text

                r_fig = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 17,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__register_figure",
                            "arguments": {
                                "project_id": proj_id,
                                "rel_path": "figures/fig1.png",
                                "caption": "ROC comparison",
                                "source_script": "src/run.py",
                                "source_results": "results/metrics.json",
                            },
                        },
                    },
                )
                assert r_fig.status_code == 200
                assert "figures_manifest.json" in r_fig.text
                manifest_data = json.loads((proj_root / "figures" / "figures_manifest.json").read_text(encoding="utf-8"))
                assert manifest_data["figures"][0]["rel_path"] == "figures/fig1.png"

                r_paper = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h_lead,
                    json={
                        "jsonrpc": "2.0",
                        "id": 18,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__save_paper",
                            "arguments": {
                                "project_id": proj_id,
                                "title": "Voice Biomarker Leakage Audit",
                                "authors": ["Alice Doe", "Bob Roe"],
                                "source_db": "europe_pmc",
                                "is_oa": True,
                                "abstract": "Summary abstract.",
                                "oa_pdf_url": "https://example.org/paper.pdf",
                                "doi": "10.1000/parity",
                            },
                        },
                    },
                )
                assert r_paper.status_code == 200
                assert '"is_oa": true' in r_paper.text or '"is_oa":true' in r_paper.text
                cur_p = await conn.execute("SELECT authors_json, source_db, abstract, oa_pdf_url FROM papers WHERE doi = '10.1000/parity'")
                p_row = await cur_p.fetchone()
                await cur_p.close()
                assert p_row is not None
                assert json.loads(p_row["authors_json"]) == ["Alice Doe", "Bob Roe"]
                assert p_row["source_db"] == "europe_pmc"
                assert p_row["abstract"] == "Summary abstract."
                assert p_row["oa_pdf_url"] == "https://example.org/paper.pdf"

                # Verify new REST endpoints
                r_sk_page = await ac.get("/api/v1/studio/skills?language=zh&enabled_filter=all&limit=10")
                assert r_sk_page.status_code == 200
                sk_data = r_sk_page.json()
                assert sk_data["total"] == 5
                assert "facets" in sk_data and "counts" in sk_data
                assert sk_data["counts"]["total"] == sk_data["counts"]["verified"] + sk_data["counts"]["patched"] + sk_data["counts"]["quarantined"]

                r_sk_patch = await ac.patch(
                    "/api/v1/studio/skills/medical-research-skills:nsfc-grant-writer",
                    json={"enabled": True},
                )
                assert r_sk_patch.status_code == 200
                assert r_sk_patch.json()["enabled"] is True

                r_sk_bulk = await ac.post(
                    "/api/v1/studio/skills/bulk-toggle",
                    json={"preset": "disable_non_english"},
                )
                assert r_sk_bulk.status_code == 200

                r_sk_custom = await ac.post(
                    "/api/v1/studio/skills/custom",
                    json={
                        "name": "Lab SOP Check",
                        "description": "Custom lab check.",
                        "body": "# Lab SOP Check\nVerify units.",
                    },
                )
                assert r_sk_custom.status_code == 201
                assert r_sk_custom.json()["skill_id"] == "lab:lab-sop-check"

                # Filesystem browser + unified ingest-local (link & copy)
                local_src = Path(tmp) / "sample_data"
                local_src.mkdir()
                (local_src / "measurements.csv").write_text("subject,x\nS1,1.5\n", encoding="utf-8")

                r_fs = await ac.get(f"/api/v1/studio/fs/browse?path={local_src}")
                assert r_fs.status_code == 200
                assert [e["name"] for e in r_fs.json()["entries"]] == ["measurements.csv"]

                import os
                import sys

                blocked_path = (
                    os.environ.get("SystemRoot", r"C:\Windows")
                    if sys.platform == "win32"
                    else "/proc"
                )
                r_fs_proc = await ac.get("/api/v1/studio/fs/browse", params={"path": blocked_path})
                assert r_fs_proc.status_code == 403

                r_ing_link = await ac.post(
                    "/api/v1/studio/datasets/ingest-local",
                    json={
                        "local_path": str(local_src / "measurements.csv"),
                        "project_id": proj_id,
                        "privacy_tier": "deidentified",
                        "mode": "link",
                    },
                )
                assert r_ing_link.status_code == 201
                assert r_ing_link.json()["dataset"]["storage_mode"] == "linked"

                r_ing_copy = await ac.post(
                    "/api/v1/studio/datasets/ingest-local",
                    json={
                        "local_path": str(local_src),
                        "name": "Copied Measurements",
                        "project_id": proj_id,
                        "privacy_tier": "public",
                        "mode": "copy",
                    },
                )
                assert r_ing_copy.status_code == 201
                assert r_ing_copy.json()["dataset"]["storage_mode"] == "managed"

                # Memory API with counts & filters
                await ac.post(
                    "/api/v1/studio/memory",
                    json={"title": "Lab Note", "lesson": "Always log seeds.", "category": "lessons_learned", "scope": "lab"},
                )
                r_mem = await ac.get("/api/v1/studio/memory?author=human&status=active&sort=title_asc")
                assert r_mem.status_code == 200
                assert r_mem.json()["counts"]["human_authored"] >= 1

                # Preferences, AIR presets & role-tools matrix
                r_prefs = await ac.put(
                    "/api/v1/studio/preferences",
                    json={"active_model_preset": "local-ollama", "preset_base_urls": {"local-ollama": "http://localhost:11434/v1"}},
                )
                assert r_prefs.status_code == 200
                r_air = await ac.get("/api/v1/studio/hub/air-presets")
                assert r_air.status_code == 200
                air_data = r_air.json()
                assert air_data["active_preset_id"] == "local-ollama"
                ollama_preset = next(p for p in air_data["presets"] if p["id"] == "local-ollama")
                assert ollama_preset["base_url"] == "http://localhost:11434/v1"
                assert "agent_prompt" in ollama_preset and "snippets" in ollama_preset

                r_rt = await ac.get("/api/v1/studio/role-tools")
                assert r_rt.status_code == 200
                rt_data = r_rt.json()
                assert "project_research" in rt_data["groups"]
                assert "system_config" in rt_data["groups"]
                add_srv_entry = next(t for t in rt_data["tools"] if t["name"] == "add_upstream_server")
                assert add_srv_entry["roles"]["lead-researcher"] is True
                assert add_srv_entry["roles"]["reviewer"] is False
                assert add_srv_entry["roles"]["advisory-qa"] is False
                assert add_srv_entry["roles"]["data-curator"] is False


def test_snippets_tailscale_host_priority() -> None:
    from types import SimpleNamespace

    fake_req = SimpleNamespace(
        headers={"host": "100.64.0.10:8790"},
        app=SimpleNamespace(state=SimpleNamespace(bind_port=8790, effective_scheme="http")),
    )
    cands = _discover_candidate_base_urls(fake_req)  # type: ignore[arg-type]
    assert cands[0].url == "http://100.64.0.10:8790"
    assert cands[0].label == "Tailscale IP"
    assert cands[0].kind == "tailscale"


@pytest.mark.asyncio
async def test_stage_allowed_next_actions_all_registered_studio_tools(tmp_path: Path) -> None:
    from openresearchstudio.studio.attestation import AttestationService
    from openresearchstudio.studio.collision_guard import CollisionGuard

    ctx = StudioContext(
        data_dir=tmp_path,
        domain_packs_dir=Path(__file__).resolve().parent.parent.parent / "domain_packs",
        collision_guard=CollisionGuard(),
        attestation=AttestationService.from_data_dir(tmp_path),
    )
    sub = build_studio_mcp_server(ctx)
    registered_full = {t.name for t in await sub.list_tools()}
    registered_bare = {name.removeprefix("studio__") for name in registered_full}

    all_stage_actions = {
        action
        for actions in STAGE_ALLOWED_NEXT_ACTIONS.values()
        for action in actions
    }
    phantom = sorted(all_stage_actions - registered_bare)
    assert not phantom, f"Phantom actions in STAGE_ALLOWED_NEXT_ACTIONS: {phantom}"

    all_allowlisted = set().union(*ROLE_ALLOWLISTS.values())
    missing_from_server = sorted(all_allowlisted - registered_bare)
    assert not missing_from_server, f"Allowlisted tools missing @sub.tool handler: {missing_from_server}"
    missing_from_meta = sorted(registered_bare - set(TOOL_METADATA.keys()))
    assert not missing_from_meta, f"Registered tools missing TOOL_METADATA entry: {missing_from_meta}"
