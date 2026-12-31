"""Unit & integration tests for v0.7 features: diagnostics, literature dataset mining, presets & skill."""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient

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
from openresearchstudio.studio.dataset_mining import mine_literature_datasets
from openresearchstudio.studio.diagnostics import DiagnosticsLogger
from openresearchstudio.studio.mcp_presets import (
    RECOMMENDED_MCP_PRESETS,
    check_preset_runtime,
    get_mcp_preset,
    install_mcp_preset,
)
from openresearchstudio.studio.skill_librarian import skills_load, skills_search, sync_skill_catalog
from openresearchstudio.vault.redactor import SecretRedactor


def test_diagnostics_logger_records_errors_soft_blocks_loops_and_project_mirrors() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        data_dir = Path(tmp)
        proj_root = data_dir / "projects" / "demo-study"
        (proj_root / "logs").mkdir(parents=True)

        redactor = SecretRedactor()
        redactor.register("super-secret-token-xyz")
        diag = DiagnosticsLogger(data_dir=data_dir, redactor=redactor, slow_call_threshold_ms=5000)
        diag.register_project("p-1", "demo-study", proj_root)

        # 1. Hard MCP error with secret leak attempt
        diag.record_mcp_call(
            mcp_method="tools/call",
            status="error",
            duration_ms=120,
            server_slug="studio",
            tool_name="studio__write_project_file",
            project_ref="p-1",
            agent_slug="lead-researcher",
            machine_slug="local",
            error_code="RuntimeError",
            error_message="boom with super-secret-token-xyz",
            redacted_args='{"project_id":"p-1"}',
        )

        # 2. Soft GATE_REQUIRED twice -> triggers behavioral_gate_retry
        for _ in range(2):
            diag.record_mcp_call(
                mcp_method="tools/call",
                status="ok",
                duration_ms=40,
                server_slug="studio",
                tool_name="studio__advance_phase",
                project_ref="demo-study",
                agent_slug="lead-researcher",
                machine_slug="local",
                result_obj={
                    "status": "GATE_REQUIRED",
                    "gate_key": "gate_2",
                    "message": "Waiting for Gate 2 human sign-off",
                },
            )

        # 3. Failed deterministic auditor soft payload + slow call + 3x identical loop
        diag.record_mcp_call(
            mcp_method="tools/call",
            status="ok",
            duration_ms=6500,
            server_slug="studio",
            tool_name="studio__run_deterministic_auditors",
            project_ref="demo-study",
            agent_slug="lead-researcher",
            machine_slug="local",
            result_obj={
                "all_passed": False,
                "auditors": {
                    "citation_verifier": {"passed": False, "findings": [{"id": 1}, {"id": 2}]},
                    "style_lint": {"passed": True, "findings": []},
                },
            },
        )
        for _ in range(3):
            diag.record_mcp_call(
                mcp_method="tools/call",
                status="ok",
                duration_ms=10,
                server_slug="studio",
                tool_name="studio__get_gate_status",
                project_ref="demo-study",
                agent_slug="lead-researcher",
                machine_slug="local",
                redacted_args='{"project_id":"demo-study"}',
            )

        summary = diag.get_summary(project_ref="demo-study")
        assert summary["total_incidents"] >= 6
        cats = summary["counts_by_category"]
        assert cats["mcp_error"] == 1
        assert cats["policy_or_gate_block"] == 2
        assert cats["behavioral_gate_retry"] == 1
        assert cats["auditor_failure"] == 1
        assert cats["slow_tool_call"] == 1
        assert cats["behavioral_loop"] == 1
        assert Path(summary["project_log_path"]).resolve() == (proj_root / "logs" / "diagnostics.jsonl").resolve()

        # Secret must be scrubbed everywhere
        raw_incidents = Path(summary["global_incidents_path"]).read_text(encoding="utf-8")
        assert "super-secret-token-xyz" not in raw_incidents
        assert Path(summary["summary_markdown_path"]).exists()
        assert (proj_root / "logs" / "INCIDENTS.md").exists()
        proj_jsonl = (proj_root / "logs" / "diagnostics.jsonl").read_text(encoding="utf-8")
        assert "super-secret-token-xyz" not in proj_jsonl
        assert "auditor_failure" in proj_jsonl

        md = diag.build_forensic_markdown(project_ref="demo-study")
        assert "OpenResearchStudio Forensic Diagnostics Report" in md
        assert "BEHAVIORAL_GATE_RETRY" in md


@pytest.mark.asyncio
async def test_mine_literature_datasets_extracts_urls_registry_metrics_and_ranks() -> None:
    saved = [
        {
            "title": "Reproducible Parkinson Voice Classification on UCI",
            "year": 2024,
            "venue": "IEEE TBME",
            "doi": "10.1109/tbme.2024.001",
            "citation_count": 15,
            "abstract": (
                "We evaluate XGBoost on the UCI Parkinson's voice dataset using LOSO cross-validation, "
                "achieving AUROC 0.91. Code: https://github.com/example-lab/pd-voice-bench"
            ),
        }
    ]

    async def fake_search(query: str, **_: Any) -> dict[str, Any]:
        return {
            "query": query,
            "errors": [],
            "papers": [
                {
                    "title": "Leakage Audit of Little et al. Parkinson Dataset",
                    "year": 2025,
                    "venue": "Scientific Reports",
                    "doi": "10.1038/s41598-025-99999",
                    "citation_count": 42,
                    "abstract": (
                        "Using the UCI Parkinson's dataset (https://archive.ics.uci.edu/dataset/174/parkinsons) "
                        "and PTB-XL ECG dataset, leave-one-subject-out CV drops accuracy from 95% to 78%."
                    ),
                },
                {
                    "title": "OpenNeuro and PhysioNet EEG Seizure Benchmark",
                    "year": 2024,
                    "venue": "Nature Medicine",
                    "doi": "10.1038/nm.2024.777",
                    "citation_count": 100,
                    "abstract": (
                        "Evaluated on CHB-MIT, MIT-BIH, Sleep-EDF, MIMIC-IV, and "
                        "https://openneuro.org/datasets/ds001787 plus https://physionet.org/content/gaitpdb/1.0.0/ "
                        "and Zenodo 10.5281/zenodo.1234567 and GSE98765."
                    ),
                },
                {
                    "title": "Hugging Face Bio Corpus Study",
                    "year": 2025,
                    "venue": "arXiv",
                    "doi": "10.48550/arxiv.2501.00001",
                    "citation_count": 5,
                    "abstract": "Data available at https://huggingface.co/datasets/org-test/bio-bench for benchmark evaluation.",
                },
                # Duplicate DOI of saved paper — must deduplicate
                {
                    "title": "Duplicate entry",
                    "year": 2024,
                    "doi": "10.1109/tbme.2024.001",
                    "citation_count": 15,
                    "abstract": "UCI Parkinson's voice dataset",
                },
            ],
        }

    res = await mine_literature_datasets(
        "Parkinson voice classification",
        saved_papers=saved,
        search_fn=fake_search,
    )
    assert res["papers_analyzed"] == 4
    assert res["saved_papers_scanned"] == 1
    assert res["papers_with_datasets"] >= 4

    by_key = {d["dataset_key"]: d for d in res["datasets"]}
    # UCI Parkinson's appears in 2 distinct papers (saved + live)
    assert "uci-parkinsons" in by_key
    assert by_key["uci-parkinsons"]["paper_count"] == 2
    assert by_key["uci-parkinsons"]["code_available_papers"] == 1
    assert any(p["from_saved_library"] for p in by_key["uci-parkinsons"]["papers"])
    assert any(p["metric_snippets"] for p in by_key["uci-parkinsons"]["papers"])

    # Direct URLs & accessions extracted
    assert "physionet:gaitpdb" in by_key
    assert "openneuro:ds001787" in by_key
    assert "zenodo:1234567" in by_key
    assert "geo:GSE98765" in by_key
    assert "hf:org-test/bio-bench" in by_key
    assert "mit-bih" in by_key
    assert "ptb-xl" in by_key
    assert "sleep-edf" in by_key
    assert "mimic-iv" in by_key
    assert by_key["mimic-iv"]["access_type"] == "credentialed"


@pytest.mark.asyncio
async def test_mcp_presets_endpoints_rbac_isolation_and_diagnostics_rest() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        cfg = EnvConfig.from_env({"ORS_DATA_DIR": tmp, "ORS_HOST": "127.0.0.1", "ORS_PORT": "18792"})
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            conn = app.state.db_conn

            # Verify curated preset specs & runtime check
            assert len(RECOMMENDED_MCP_PRESETS) == 13
            ready, detail = check_preset_runtime(RECOMMENDED_MCP_PRESETS[0])
            assert isinstance(ready, bool) and bool(detail)

            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:18792") as ac:
                # 1. Create a project & trigger a 404 HTTP error for diagnostics capture
                pr = await ac.post("/api/v1/studio/projects", json={"name": "v07 Diag Study"})
                assert pr.status_code == 201
                slug = pr.json()["project"]["slug"]

                r404 = await ac.get(f"/api/v1/studio/projects/{slug}/nonexistent-route")
                assert r404.status_code == 404

                # Manual issue report
                r_issue = await ac.post(
                    "/api/v1/studio/diagnostics/issues",
                    json={
                        "title": "Test friction issue",
                        "description": "Agent needed clearer guidance on benchmark splits.",
                        "category": "behavioral_issue",
                        "severity": "warning",
                        "project_ref": slug,
                    },
                )
                assert r_issue.status_code == 201

                r_sum = await ac.get("/api/v1/studio/diagnostics/summary", params={"project_ref": slug})
                assert r_sum.status_code == 200
                s_data = r_sum.json()
                assert s_data["total_incidents"] >= 2
                assert s_data["project_slug"] == slug
                assert "debug_prompt" in s_data

                r_exp = await ac.get("/api/v1/studio/diagnostics/export", params={"project_ref": slug})
                assert r_exp.status_code == 200
                assert "text/markdown" in r_exp.headers["content-type"]
                assert "Test friction issue" in r_exp.text

                # 2. Check /datasets/mine-literature with saved paper
                sp = await ac.post(
                    f"/api/v1/studio/projects/{slug}/papers",
                    json={
                        "title": "Sleep Staging on Sleep-EDF",
                        "abstract": "We benchmark on Sleep-EDF and PTB-XL achieving F1 0.84.",
                        "year": 2025,
                    },
                )
                assert sp.status_code == 201
                mine = await ac.post(
                    "/api/v1/studio/datasets/mine-literature",
                    json={"query": "", "project_id": slug, "include_saved_papers": True},
                )
                assert mine.status_code == 200
                keys = {d["dataset_key"] for d in mine.json()["datasets"]}
                assert {"sleep-edf", "ptb-xl"} <= keys

                # 3. Check MCP presets REST + auto-RBAC (lead-researcher & data-curator allowed; reviewer denied!)
                r_presets = await ac.get("/api/v1/studio/mcp-presets")
                assert r_presets.status_code == 200
                preset_payload = r_presets.json()
                assert preset_payload["total"] == 13
                blood = next((p for p in preset_payload["presets"] if p["id"] == "blood_browser"), None)
                assert blood is not None
                assert blood["essential"] is False
                assert "experimental" in blood["tags"]
                assert blood["env_refs"].get("BLOOD_BROWSER_NO_UPDATE_NOTIFIER") == "1"
                assert blood["supported_platforms"] == ["linux", "darwin"]

                install_res = await install_mcp_preset(
                    conn,
                    preset_id="fetch",
                    enabled=False,  # avoid spawning subprocess in unit test
                    policy_engine=app.state.policy_engine,
                )
                assert install_res["already_installed"] is False
                assert set(install_res["granted_roles"]) == {"lead-researcher", "data-curator"}

                # Re-install is idempotent
                install_res2 = await install_mcp_preset(
                    conn,
                    preset_id="fetch",
                    enabled=False,
                    policy_engine=app.state.policy_engine,
                )
                assert install_res2["already_installed"] is True

                # Verify rules allow lead-researcher & data-curator, NOT reviewer
                local = await MachineRepository(conn).get_by_slug("local")
                assert local is not None
                srv = await UpstreamServerRepository(conn).get_by_slug("fetch")
                assert srv is not None
                agents = {a.slug: a for a in await AgentRepository(conn).list_by_machine(local.id)}
                rules = await AccessRuleRepository(conn).list_all()
                agent_allow_ids = {r.scope_id for r in rules if r.scope_type.value == "agent" and r.server_id == srv.id and r.effect.value == "allow"}
                assert agents["lead-researcher"].id in agent_allow_ids
                assert agents["data-curator"].id in agent_allow_ids
                assert agents["reviewer"].id not in agent_allow_ids
                assert agents["advisory-qa"].id not in agent_allow_ids

                # 4. Verify baseline-comparison-and-replication skill is indexed and loadable
                repo_root = Path(__file__).resolve().parents[2]
                await sync_skill_catalog(
                    conn,
                    catalog_path=repo_root / "skill_index" / "catalog.json",
                    custom_skills_dir=Path(tmp) / "custom_skills",
                )
                hits = await skills_search(conn, query="baseline comparison replication")
                assert any(h["id"] == "ors:baseline-comparison-and-replication" for h in hits)
                loaded = await skills_load(
                    conn,
                    skill_id="ors:baseline-comparison-and-replication",
                    allowed_roots=[repo_root / "domain_packs", Path(tmp)],
                )
                assert "Tier 1" in loaded["content"] and "Tier 3" in loaded["content"]

                # 5. Verify new MCP tool exposure & 4-role isolation
                tok_repo = ClientTokenRepository(conn)
                lead_tok = (await issue_client_token(tok_repo, agent_id=agents["lead-researcher"].id, label="lead")).plaintext
                rev_tok = (await issue_client_token(tok_repo, agent_id=agents["reviewer"].id, label="rev")).plaintext
                await app.state.policy_engine.reload(
                    server_repo=UpstreamServerRepository(conn),
                    machine_repo=MachineRepository(conn),
                    agent_repo=AgentRepository(conn),
                    token_repo=tok_repo,
                    rule_repo=AccessRuleRepository(conn),
                )

                def _parse_sse(text: str) -> dict[str, Any]:
                    for line in text.splitlines():
                        if line.startswith("data: "):
                            return json.loads(line[6:])
                    return json.loads(text)

                for role_slug, tok in (("lead-researcher", lead_tok), ("reviewer", rev_tok)):
                    h = {
                        "Authorization": f"Bearer {tok}",
                        "Accept": "application/json, text/event-stream",
                        "Content-Type": "application/json",
                    }
                    r_init = await ac.post(
                        f"/p/local/{role_slug}/mcp",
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
                    assert "baseline-comparison-and-replication" in r_init.text
                    sid = r_init.headers.get("mcp-session-id")
                    if sid:
                        h["mcp-session-id"] = sid
                    r_list = await ac.post(
                        f"/p/local/{role_slug}/mcp",
                        headers=h,
                        json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
                    )
                    names = {t["name"] for t in _parse_sse(r_list.text)["result"]["tools"]}
                    assert "studio__report_diagnostic_issue" in names
                    if role_slug == "lead-researcher":
                        assert "studio__mine_literature_datasets" in names
                        assert "studio__list_recommended_mcps" in names
                        assert "studio__install_mcp_preset" in names
                    else:
                        assert "studio__mine_literature_datasets" not in names
                        assert "studio__install_mcp_preset" not in names


def test_blood_browser_platform_gate(monkeypatch: pytest.MonkeyPatch) -> None:
    preset = get_mcp_preset("blood_browser")
    assert preset is not None
    monkeypatch.setattr(sys, "platform", "win32")
    ready, detail = check_preset_runtime(preset)
    assert ready is False
    assert detail == "Linux/macOS/WSL only"

    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr("shutil.which", lambda cmd: "/usr/bin/npx" if cmd == "npx" else None)
    ready_linux, detail_linux = check_preset_runtime(preset)
    assert ready_linux is True
    assert detail_linux == "npx ready"
