"""Isolated-DB tests for v0.17 multi-domain packs (Mathematics, CS/AI, Physics & Eng).

Strictly uses `tmp_path` SQLite databases and workspaces — NEVER touches production `state.db`.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastmcp.client import Client
from fastmcp.client.transports import FastMCPTransport
from httpx import ASGITransport, AsyncClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.mcp_server.studio_provider import (
    StudioContext,
    build_studio_mcp_server,
)
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.collision_guard import CollisionGuard
from openresearchstudio.studio.journals import (
    get_project_checklists,
    list_checklists,
    list_domain_packs,
    load_checklist,
    load_journals,
)
from openresearchstudio.studio.projects import create_project
from openresearchstudio.studio.skill_librarian import (
    bulk_toggle_skills,
    skills_load,
    skills_recommend,
    sync_skill_catalog,
)
from openresearchstudio.studio.state_machine import get_stage_skills

REPO_ROOT = Path(__file__).resolve().parents[2]
DOMAIN_PACKS_DIR = REPO_ROOT / "domain_packs"
CATALOG_PATH = REPO_ROOT / "skill_index" / "catalog.json"

EXPECTED_NEW_SKILLS: dict[str, dict[str, str]] = {
    # Mathematics (7)
    "ors:math-proof-strategy-and-rigor": {"domain": "mathematics", "phase": "full_analysis"},
    "ors:formal-verification-lean-coq": {"domain": "mathematics", "phase": "full_analysis"},
    "ors:symbolic-and-exact-computation": {"domain": "mathematics", "phase": "full_analysis"},
    "ors:combinatorics-and-extremal-constructions": {"domain": "mathematics", "phase": "full_analysis"},
    "ors:numerical-analysis-and-error-bounds": {"domain": "mathematics", "phase": "study_and_protocol_design"},
    "ors:mathematical-exposition-and-ams-latex": {"domain": "mathematics", "phase": "drafting"},
    "ors:math-proof-audit-and-refereeing": {"domain": "mathematics", "phase": "peer_review"},
    # Computer Science & AI/ML (6)
    "ors:ml-experiment-reproducibility-and-compute": {"domain": "computer-science-ai", "phase": "study_and_protocol_design"},
    "ors:dataset-contamination-and-eval-hygiene": {"domain": "computer-science-ai", "phase": "data_discovery"},
    "ors:ml-benchmarking-and-ablation-rigor": {"domain": "computer-science-ai", "phase": "full_analysis"},
    "ors:systems-and-algorithms-complexity-audit": {"domain": "computer-science-ai", "phase": "full_analysis"},
    "ors:cs-ai-conference-writing-and-positioning": {"domain": "computer-science-ai", "phase": "drafting"},
    "ors:cs-ai-reviewer-red-team": {"domain": "computer-science-ai", "phase": "peer_review"},
    # Physics & Applied Engineering (6)
    "ors:dimensional-analysis-and-scaling": {"domain": "physics-and-engineering", "phase": "study_and_protocol_design"},
    "ors:numerical-pde-ode-verification-validation": {"domain": "physics-and-engineering", "phase": "full_analysis"},
    "ors:experimental-uncertainty-and-metrology": {"domain": "physics-and-engineering", "phase": "data_discovery"},
    "ors:physical-modeling-and-control-diagnostics": {"domain": "physics-and-engineering", "phase": "full_analysis"},
    "ors:physics-engineering-manuscript-standards": {"domain": "physics-and-engineering", "phase": "drafting"},
    "ors:physics-engineering-referee-audit": {"domain": "physics-and-engineering", "phase": "peer_review"},
}


async def _setup_db(tmp_path: Path):
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    return await open_connection(db_path)


def test_domain_packs_discovery_journals_and_checklists() -> None:
    packs = list_domain_packs(DOMAIN_PACKS_DIR)
    by_id = {p["id"]: p for p in packs}
    assert set(by_id) >= {
        "biomedical-engineering",
        "mathematics",
        "computer-science-ai",
        "physics-and-engineering",
    }
    assert by_id["mathematics"]["skills_count"] == 7
    assert by_id["mathematics"]["journals_count"] == 7
    assert by_id["mathematics"]["checklists_count"] == 3
    assert by_id["computer-science-ai"]["skills_count"] == 6
    assert by_id["computer-science-ai"]["journals_count"] == 7
    assert by_id["computer-science-ai"]["checklists_count"] == 3
    assert by_id["physics-and-engineering"]["skills_count"] == 6
    assert by_id["physics-and-engineering"]["journals_count"] == 7
    assert by_id["physics-and-engineering"]["checklists_count"] == 3

    all_journals = load_journals(DOMAIN_PACKS_DIR, "all")
    assert len(all_journals) == 69
    math_journals = load_journals(DOMAIN_PACKS_DIR, "mathematics")
    assert len(math_journals) == 7
    assert all(j["domain_pack"] == "mathematics" for j in math_journals)

    all_checklists = list_checklists(DOMAIN_PACKS_DIR, "all")
    assert len(all_checklists) == 33
    loaded_cl = load_checklist(DOMAIN_PACKS_DIR, "math_proof_verification", "all")
    assert loaded_cl is not None
    assert loaded_cl["domain_pack"] == "mathematics"


@pytest.mark.asyncio
async def test_new_domain_skills_audited_loadable_and_isolated(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        stats = await sync_skill_catalog(conn, catalog_path=CATALOG_PATH)
        assert stats["indexed_searchable"] >= 1280
        assert stats["quarantined"] == 0
        cur_q = await conn.execute(
            "SELECT COUNT(*) FROM skills WHERE origin = 'domain_pack' AND audit_status = 'quarantined'"
        )
        assert (await cur_q.fetchone())[0] == 0
        await cur_q.close()

        for sid, expected in EXPECTED_NEW_SKILLS.items():
            cur = await conn.execute(
                "SELECT id, domain, phase, origin, precedence, audit_status, audit_notes, language FROM skills WHERE id = ?",
                (sid,),
            )
            row = await cur.fetchone()
            await cur.close()
            assert row is not None, f"Missing catalog skill {sid}"
            assert row["domain"] == expected["domain"]
            assert row["phase"] == expected["phase"]
            assert row["origin"] == "domain_pack"
            assert int(row["precedence"]) == 30
            assert row["audit_status"] == "verified"
            assert row["audit_notes"] == "Clean static scan."
            assert row["language"] == "en"

            loaded = await skills_load(conn, skill_id=sid, allowed_roots=[DOMAIN_PACKS_DIR])
            assert loaded["audit_status"] == "verified"
            assert 100 < len(loaded["content"]) < 7500

        # Domain-specific recommendations prioritize each pack's skills without cross-domain leaks
        math_recs = await skills_recommend(conn, phase="full_analysis", domain_pack="mathematics", limit=8)
        math_ids = {r["id"] for r in math_recs}
        assert "ors:math-proof-strategy-and-rigor" in math_ids
        assert "ors:combinatorics-and-extremal-constructions" in math_ids
        assert "ors:biomed-stats-decision-tree" not in math_ids

        cs_recs = await skills_recommend(conn, phase="full_analysis", domain_pack="computer-science-ai", limit=8)
        cs_ids = {r["id"] for r in cs_recs}
        assert "ors:ml-benchmarking-and-ablation-rigor" in cs_ids
        assert "ors:systems-and-algorithms-complexity-audit" in cs_ids
        assert "ors:math-proof-strategy-and-rigor" not in cs_ids

        phys_recs = await skills_recommend(conn, phase="full_analysis", domain_pack="physics-and-engineering", limit=8)
        phys_ids = {r["id"] for r in phys_recs}
        assert "ors:numerical-pde-ode-verification-validation" in phys_ids
        assert "ors:physical-modeling-and-control-diagnostics" in phys_ids
        assert "ors:biomed-stats-decision-tree" not in phys_ids

        assert "biomed-stats-decision-tree" in get_stage_skills("full_analysis", "biomedical-engineering")
        assert "math-proof-strategy-and-rigor" in get_stage_skills("full_analysis", "mathematics")

        # Bulk toggle presets enable target domain + universal ors:* skills and disable other domain-only skills
        await bulk_toggle_skills(conn, preset="mathematics_core")
        cur = await conn.execute("SELECT id, enabled FROM skills WHERE id IN (?, ?, ?, ?)", (
            "ors:math-proof-strategy-and-rigor",
            "ors:comprehensive-literature-review",
            "ors:biomed-stats-decision-tree",
            "scientific-agent-skills:sympy",
        ))
        state_map = {r["id"]: bool(r["enabled"]) for r in await cur.fetchall()}
        await cur.close()
        assert state_map["ors:math-proof-strategy-and-rigor"] is True
        assert state_map["ors:comprehensive-literature-review"] is True
        assert state_map["scientific-agent-skills:sympy"] is True
        assert state_map["ors:biomed-stats-decision-tree"] is False

        await bulk_toggle_skills(conn, preset="cs_ai_core")
        cur = await conn.execute("SELECT id, enabled FROM skills WHERE id IN (?, ?, ?, ?)", (
            "ors:ml-benchmarking-and-ablation-rigor",
            "ors:leakage-free-ml-training",
            "ors:math-proof-strategy-and-rigor",
            "scientific-agent-skills:pytorch-lightning",
        ))
        state_map = {r["id"]: bool(r["enabled"]) for r in await cur.fetchall()}
        await cur.close()
        assert state_map["ors:ml-benchmarking-and-ablation-rigor"] is True
        assert state_map["ors:leakage-free-ml-training"] is True
        assert state_map["scientific-agent-skills:pytorch-lightning"] is True
        assert state_map["ors:math-proof-strategy-and-rigor"] is False

        await bulk_toggle_skills(conn, preset="physics_engineering_core")
        cur = await conn.execute("SELECT id, enabled FROM skills WHERE id IN (?, ?, ?)", (
            "ors:numerical-pde-ode-verification-validation",
            "scientific-agent-skills:qiskit",
            "ors:ml-benchmarking-and-ablation-rigor",
        ))
        state_map = {r["id"]: bool(r["enabled"]) for r in await cur.fetchall()}
        await cur.close()
        assert state_map["ors:numerical-pde-ode-verification-validation"] is True
        assert state_map["scientific-agent-skills:qiskit"] is True
        assert state_map["ors:ml-benchmarking-and-ablation-rigor"] is False
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_api_and_mcp_multidomain_endpoints(tmp_path: Path) -> None:
    cfg = EnvConfig(
        data_dir=tmp_path,
        master_key_file=tmp_path / "master.key",
        env_file=tmp_path / ".env",
        host="127.0.0.1",
        port=8790,
        no_auth=True,
    )
    app = create_gateway_app(config=cfg)
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            # Domain packs discovery
            dp_res = await client.get("/api/v1/studio/domain-packs")
            assert dp_res.status_code == 200
            dp_ids = {p["id"] for p in dp_res.json()["domain_packs"]}
            assert {"biomedical-engineering", "mathematics", "computer-science-ai", "physics-and-engineering"} <= dp_ids

            # Filtered journals & all journals
            j_math = await client.get("/api/v1/studio/journals?domain_pack=mathematics")
            assert j_math.status_code == 200
            assert len(j_math.json()["journals"]) == 7
            assert len(j_math.json()["checklists"]) == 3

            j_all = await client.get("/api/v1/studio/journals")
            assert j_all.status_code == 200
            assert len(j_all.json()["journals"]) == 69

            # Match across all packs
            m_res = await client.post("/api/v1/studio/journals/match", json={"keywords": ["combinatorics", "permutation"]})
            assert m_res.status_code == 200
            assert m_res.json()["matches"][0]["domain_pack"] == "mathematics"

            # Create project, switch domain_pack via PATCH, verify validation rejects bogus pack
            p_res = await client.post("/api/v1/studio/projects", json={"name": "Permutations Study", "domain_pack": "biomedical-engineering"})
            assert p_res.status_code == 201
            slug = p_res.json()["project"]["slug"]

            bad_patch = await client.patch(f"/api/v1/studio/projects/{slug}", json={"domain_pack": "astrology-invalid"})
            assert bad_patch.status_code == 400

            good_patch = await client.patch(f"/api/v1/studio/projects/{slug}", json={"domain_pack": "mathematics"})
            assert good_patch.status_code == 200
            assert good_patch.json()["project"]["domain_pack"] == "mathematics"

            # Checklists follow the project's switched domain_pack
            cl_res = await client.get(f"/api/v1/studio/projects/{slug}/checklists")
            assert cl_res.status_code == 200
            assert len(cl_res.json()["checklists"]) == 3
            assert all(cl["domain_pack"] == "mathematics" for cl in cl_res.json()["checklists"])

    # MCP match_journals respects project_id and defaults to all packs
    conn = await _setup_db(tmp_path / "mcp_sub")
    try:
        proj = await create_project(
            conn,
            data_dir=tmp_path / "mcp_sub",
            name="PDE Solver Study",
            domain_pack="physics-and-engineering",
        )
        gen_proj = await create_project(
            conn,
            data_dir=tmp_path / "mcp_sub",
            name="Interdisciplinary Study",
            domain_pack="general",
        )
        gen_cl = await get_project_checklists(conn, project=gen_proj, domain_packs_dir=DOMAIN_PACKS_DIR)
        assert len(gen_cl["checklists"]) == 33

        ctx = StudioContext(
            data_dir=tmp_path / "mcp_sub",
            domain_packs_dir=DOMAIN_PACKS_DIR,
            attestation=AttestationService(b"test-secret-key-for-v17-tests-32b"),
            collision_guard=CollisionGuard(),
            base_url="http://127.0.0.1:8790",
        )
        ctx.db_conn = conn
        srv = build_studio_mcp_server(ctx)
        async with Client(FastMCPTransport(srv)) as mcp_client:
            res_proj = await mcp_client.call_tool(
                "studio__match_journals",
                {"keywords": ["pde", "solver"], "project_id": proj["slug"]},
            )
            data_proj = res_proj.data if hasattr(res_proj, "data") else res_proj.structured_content
            assert data_proj["domain_pack"] == "physics-and-engineering"
            assert len(data_proj["matches"]) == 7
            assert data_proj["matches"][0]["id"] == "journal_computational_physics"

            res_all = await mcp_client.call_tool(
                "studio__match_journals",
                {"keywords": ["transformer", "benchmark"]},
            )
            data_all = res_all.data if hasattr(res_all, "data") else res_all.structured_content
            assert data_all["domain_pack"] == "all"
            assert len(data_all["matches"]) == 69
            assert data_all["matches"][0]["domain_pack"] == "computer-science-ai"
    finally:
        await conn.close()
