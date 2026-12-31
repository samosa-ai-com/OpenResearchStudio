"""Isolated-DB tests for v0.18 smart subject inference & interdisciplinary domain blending.

Strictly uses `tmp_path` SQLite databases and workspaces — NEVER touches production `state.db`.
"""

from __future__ import annotations

import json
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
from openresearchstudio.studio.domain_inference import infer_project_domains
from openresearchstudio.studio.journals import get_project_checklists, load_journals
from openresearchstudio.studio.preferences import update_studio_preferences
from openresearchstudio.studio.projects import create_project
from openresearchstudio.studio.skill_librarian import skills_recommend, sync_skill_catalog
from openresearchstudio.studio.state_machine import build_next_hint

REPO_ROOT = Path(__file__).resolve().parents[2]
DOMAIN_PACKS_DIR = REPO_ROOT / "domain_packs"
CATALOG_PATH = REPO_ROOT / "skill_index" / "catalog.json"


async def _setup_db(tmp_path: Path):
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    return await open_connection(db_path)


def test_infer_project_domains_archetypes() -> None:
    # 1. Pure/computational combinatorics -> mathematics
    math_res = infer_project_domains(
        "Graph Theory and Finite-Field Combinatorics",
        "Ramsey bounds, finite fields, orthogonal arrays, and formal verification in Lean 4.",
        domain_packs_dir=DOMAIN_PACKS_DIR,
    )
    assert math_res["primary"] == "mathematics"
    assert math_res["inferred"] is True
    assert math_res["confidence"] == "high"

    # 2. Interdisciplinary biomedical + ML -> biomedical-engineering + secondary computer-science-ai
    bme_ml_res = infer_project_domains(
        "Parkinson's Voice Biomarker Leakage Audit",
        "Quantifying subject-level data leakage vs leakage-free StratifiedGroupKFold, probability calibration (Brier score, ECE), and feature-family ablations on a clinical cohort.",
        domain_packs_dir=DOMAIN_PACKS_DIR,
    )
    assert bme_ml_res["primary"] == "biomedical-engineering"
    assert "computer-science-ai" in bme_ml_res["secondary"]
    assert bme_ml_res["inferred"] is True

    # 3. PDE/CFD/metrology -> physics-and-engineering
    phys_res = infer_project_domains(
        "Navier-Stokes CFD Solver Verification and Sensor Drift Study",
        "ASME V&V mesh refinement, grid convergence index, manufactured solutions, and GUM uncertainty budget with calibration traceability.",
        domain_packs_dir=DOMAIN_PACKS_DIR,
    )
    assert phys_res["primary"] == "physics-and-engineering"
    assert phys_res["inferred"] is True

    # 4. Neutral title -> fallback_pack with inferred=False
    neutral = infer_project_domains(
        "Quarterly Notes",
        "Collecting initial notes and meeting summaries.",
        domain_packs_dir=DOMAIN_PACKS_DIR,
        fallback_pack="physics-and-engineering",
    )
    assert neutral["primary"] == "physics-and-engineering"
    assert neutral["inferred"] is False
    assert neutral["confidence"] == "fallback"
    assert neutral["secondary"] == []


@pytest.mark.asyncio
async def test_create_project_auto_infer_settings_fallback_and_blending(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        await sync_skill_catalog(conn, catalog_path=CATALOG_PATH)
        await update_studio_preferences(conn, {"default_domain_pack": "physics-and-engineering"})

        # Neutral title uses Settings default_domain_pack
        p_neutral = await create_project(
            conn,
            data_dir=tmp_path,
            name="Workspace Alpha",
            description="General scratch project.",
            domain_pack=None,
            domain_packs_dir=DOMAIN_PACKS_DIR,
        )
        assert p_neutral["domain_pack"] == "physics-and-engineering"
        assert p_neutral["secondary_domain_packs"] == []

        # Descriptive interdisciplinary title auto-infers primary + secondary
        p_inter = await create_project(
            conn,
            data_dir=tmp_path,
            name="Parkinson's Voice Biomarker Leakage Audit",
            description="Clinical cohort data leakage, StratifiedGroupKFold, Brier score, ECE, and ablations.",
            domain_pack="auto",
            domain_packs_dir=DOMAIN_PACKS_DIR,
        )
        assert p_inter["domain_pack"] == "biomedical-engineering"
        assert "computer-science-ai" in p_inter["secondary_domain_packs"]

        # project.yaml and AGENTS.md record domain_pack & secondary_domain_packs
        root = Path(p_inter["root_path"])
        assert "secondary_domain_packs:" in (root / "project.yaml").read_text(encoding="utf-8")
        assert "computer-science-ai" in (root / "AGENTS.md").read_text(encoding="utf-8")

        # Blended build_next_hint includes both primary & secondary info and stage skills
        hint = await build_next_hint(conn, p_inter["id"])
        assert hint["domain_pack"] == "biomedical-engineering"
        assert "computer-science-ai" in hint["secondary_domain_packs"]

        # Blended skills_recommend surfaces skills from BOTH primary and secondary packs
        recs = await skills_recommend(
            conn,
            phase="full_analysis",
            domain_pack=p_inter["domain_pack"],
            secondary_domain_packs=p_inter["secondary_domain_packs"],
            project_context=f"{p_inter['name']} {p_inter['description']}",
            limit=8,
        )
        rec_domains = {r["domain"] for r in recs}
        assert "computer-science-ai" in rec_domains
        assert any(r["name"] == "ml-benchmarking-and-ablation-rigor" for r in recs)

        # Blended checklists & comma-separated load_journals include both packs
        cl = await get_project_checklists(conn, project=p_inter, domain_packs_dir=DOMAIN_PACKS_DIR)
        cl_packs = {c["domain_pack"] for c in cl["checklists"]}
        assert cl_packs == {"biomedical-engineering", "computer-science-ai"}

        blended_j = load_journals(DOMAIN_PACKS_DIR, "biomedical-engineering,computer-science-ai")
        assert len(blended_j) == 8 + 7
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_api_and_mcp_v18_inference_and_secondary_packs(tmp_path: Path) -> None:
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
            # Infer endpoint
            inf_res = await client.post(
                "/api/v1/studio/domain-packs/infer",
                json={
                    "name": "Graph Theory and Finite-Field Combinatorics",
                    "description": "Ramsey bounds, finite fields, orthogonal arrays, and Lean 4 formal verification.",
                },
            )
            assert inf_res.status_code == 200
            assert inf_res.json()["primary"] == "mathematics"
            assert inf_res.json()["inferred"] is True

            # Auto-create via REST with omitted domain_pack
            p_res = await client.post(
                "/api/v1/studio/projects",
                json={
                    "name": "Parkinson's Voice Biomarker Study",
                    "description": "Clinical cohort with machine learning ablations, data leakage audit, and Brier score ECE.",
                },
            )
            assert p_res.status_code == 201
            proj = p_res.json()["project"]
            assert proj["domain_pack"] == "biomedical-engineering"
            assert "computer-science-ai" in proj["secondary_domain_packs"]

            # PATCH secondary_domain_packs validation & update
            bad_patch = await client.patch(
                f"/api/v1/studio/projects/{proj['slug']}",
                json={"secondary_domain_packs": ["not-a-pack"]},
            )
            assert bad_patch.status_code == 400

            good_patch = await client.patch(
                f"/api/v1/studio/projects/{proj['slug']}",
                json={"secondary_domain_packs": ["mathematics", "biomedical-engineering"]},
            )
            assert good_patch.status_code == 200
            assert good_patch.json()["project"]["secondary_domain_packs"] == ["mathematics"]

            # Blended journals via comma-separated query param
            j_res = await client.get("/api/v1/studio/journals?domain_pack=biomedical-engineering,mathematics")
            assert j_res.status_code == 200
            assert len(j_res.json()["journals"]) == 8 + 7

    # MCP create_project auto-infers + skills_recommend & match_journals blend secondary packs
    conn = await _setup_db(tmp_path / "mcp_v18")
    try:
        await sync_skill_catalog(conn, catalog_path=CATALOG_PATH)
        await update_studio_preferences(
            conn,
            {
                "enabled_domain_packs": [
                    "biomedical-engineering",
                    "mathematics",
                    "computer-science-ai",
                    "physics-and-engineering",
                ]
            },
        )
        ctx = StudioContext(
            data_dir=tmp_path / "mcp_v18",
            domain_packs_dir=DOMAIN_PACKS_DIR,
            attestation=AttestationService(b"test-secret-key-for-v18-tests-32b"),
            collision_guard=CollisionGuard(),
            base_url="http://127.0.0.1:8790",
        )
        ctx.db_conn = conn
        srv = build_studio_mcp_server(ctx)
        async with Client(FastMCPTransport(srv)) as mcp_client:
            r_create = await mcp_client.call_tool(
                "studio__create_project",
                {
                    "name": "Navier-Stokes Quantum PDE",
                    "description": "CFD solver with mesh refinement, finite element verification, and symbolic computation using sympy and formal proofs.",
                },
            )
            created = json.loads(r_create.content[0].text)["project"]
            assert created["domain_pack"] == "physics-and-engineering"
            assert "mathematics" in created["secondary_domain_packs"]

            r_rec = await mcp_client.call_tool(
                "studio__skills_recommend",
                {"project_id": created["slug"], "phase": "full_analysis", "limit": 8},
            )
            rec_data = json.loads(r_rec.content[0].text)
            assert rec_data["domain_pack"] == "physics-and-engineering"
            assert "mathematics" in rec_data["secondary_domain_packs"]
            assert any(s["domain"] == "mathematics" for s in rec_data["skills"])

            r_match = await mcp_client.call_tool(
                "studio__match_journals",
                {"keywords": ["pde", "numerical analysis"], "project_id": created["slug"]},
            )
            match_data = json.loads(r_match.content[0].text)
            assert match_data["domain_pack"] == "physics-and-engineering"
            assert "mathematics" in match_data["secondary_domain_packs"]
            assert len(match_data["matches"]) == 7 + 7
    finally:
        await conn.close()
