"""Isolated-DB tests for v0.19 12-field catalog, user activation toggles, and onboarding defaults.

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
from openresearchstudio.studio.journals import (
    list_checklists,
    list_domain_packs,
    load_journals,
)
from openresearchstudio.studio.preferences import (
    DEFAULT_ENABLED_DOMAIN_PACKS,
    get_studio_preferences,
    update_studio_preferences,
)
from openresearchstudio.studio.projects import create_project
from openresearchstudio.studio.skill_librarian import (
    set_skill_enabled,
    skills_load,
    skills_recommend,
    sync_skill_catalog,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
DOMAIN_PACKS_DIR = REPO_ROOT / "domain_packs"
CATALOG_PATH = REPO_ROOT / "skill_index" / "catalog.json"

ALL_12_PACKS = {
    "biomedical-engineering",
    "biology-and-life-sciences",
    "neuroscience-and-psychology",
    "physics-and-engineering",
    "chemistry-and-materials",
    "earth-climate-and-environment",
    "mathematics",
    "computer-science-ai",
    "statistics-and-data-science",
    "economics-and-finance",
    "social-sciences-and-policy",
    "humanities-law-and-interdisciplinary",
}

NEW_32_SKILL_REPOS = {
    "openresearchstudio/biology-and-life-sciences",
    "openresearchstudio/neuroscience-and-psychology",
    "openresearchstudio/chemistry-and-materials",
    "openresearchstudio/earth-climate-and-environment",
    "openresearchstudio/statistics-and-data-science",
    "openresearchstudio/economics-and-finance",
    "openresearchstudio/social-sciences-and-policy",
    "openresearchstudio/humanities-law-and-interdisciplinary",
}


async def _setup_db(tmp_path: Path):
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    return await open_connection(db_path)


def test_all_12_packs_journals_and_checklists_discovered() -> None:
    packs = list_domain_packs(DOMAIN_PACKS_DIR)
    by_id = {p["id"]: p for p in packs}
    assert set(by_id) == ALL_12_PACKS
    assert all(p["group"] in {"health_life", "physical_earth", "math_computing", "social_humanities"} for p in packs)

    # 8 + 7 + 7 + 7 (existing 4) + 8 * 5 (new 8) = 69 journals
    assert len(load_journals(DOMAIN_PACKS_DIR, "all")) == 69
    # 8 + 3 + 3 + 3 (existing 4) + 8 * 2 (new 8) = 33 checklists
    assert len(list_checklists(DOMAIN_PACKS_DIR, "all")) == 33


@pytest.mark.asyncio
async def test_default_3_active_skills_sync_and_override_preservation(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        prefs = await get_studio_preferences(conn)
        assert prefs["enabled_domain_packs"] == list(DEFAULT_ENABLED_DOMAIN_PACKS)
        assert prefs["enabled_domain_packs"] == [
            "biomedical-engineering",
            "mathematics",
            "computer-science-ai",
        ]
        assert prefs["fields_onboarding_completed"] is False

        stats = await sync_skill_catalog(conn, catalog_path=CATALOG_PATH)
        assert stats["indexed_searchable"] >= 1311
        assert stats["quarantined"] == 0
        cur_q = await conn.execute(
            "SELECT COUNT(*) FROM skills WHERE origin = 'domain_pack' AND audit_status = 'quarantined'"
        )
        assert (await cur_q.fetchone())[0] == 0
        await cur_q.close()

        # Verify all 32 new ors:* skills are clean, verified, and loadable < 7,500 chars
        cur_new = await conn.execute(
            "SELECT id, domain, audit_status, audit_notes, origin, precedence, enabled FROM skills WHERE origin = 'domain_pack' AND source_repo IN ({})".format(
                ",".join("?" for _ in NEW_32_SKILL_REPOS)
            ),
            sorted(NEW_32_SKILL_REPOS),
        )
        new_rows = await cur_new.fetchall()
        await cur_new.close()
        assert len(new_rows) == 32
        for r in new_rows:
            assert r["audit_status"] == "verified"
            assert r["audit_notes"] == "Clean static scan."
            assert int(r["precedence"]) == 30
            assert int(r["enabled"]) == 0  # inactive by default until user activates the field
            loaded = await skills_load(conn, skill_id=r["id"], allowed_roots=[DOMAIN_PACKS_DIR])
            assert 100 < len(loaded["content"]) < 7500

        # Active 3 packs + general + universal ors:* stay enabled by default
        cur_on = await conn.execute(
            "SELECT id, enabled FROM skills WHERE id IN (?, ?, ?, ?, ?)",
            (
                "ors:biomed-stats-decision-tree",
                "ors:math-proof-strategy-and-rigor",
                "ors:ml-benchmarking-and-ablation-rigor",
                "ors:comprehensive-literature-review",
                "ors:omics-and-bioinformatics-qc",
            ),
        )
        smap = {r["id"]: bool(r["enabled"]) for r in await cur_on.fetchall()}
        await cur_on.close()
        assert smap["ors:biomed-stats-decision-tree"] is True
        assert smap["ors:math-proof-strategy-and-rigor"] is True
        assert smap["ors:ml-benchmarking-and-ablation-rigor"] is True
        assert smap["ors:comprehensive-literature-review"] is True
        assert smap["ors:omics-and-bioinformatics-qc"] is False

        # Explicit project in an inactive field still receives its own recommended skills
        econ_recs = await skills_recommend(conn, phase="full_analysis", domain_pack="economics-and-finance", limit=8)
        assert any(r["name"] == "empirical-finance-and-backtest-hygiene" for r in econ_recs)

        # Manual per-skill override survives enabled_domain_packs sync
        await set_skill_enabled(conn, skill_id="ors:omics-and-bioinformatics-qc", enabled=True)

        # Enable economics-and-finance & chemistry-and-materials
        await update_studio_preferences(
            conn,
            {
                "enabled_domain_packs": [
                    "biomedical-engineering",
                    "mathematics",
                    "computer-science-ai",
                    "economics-and-finance",
                    "chemistry-and-materials",
                ],
                "fields_onboarding_completed": True,
            },
        )
        cur_after = await conn.execute(
            "SELECT id, enabled FROM skills WHERE id IN (?, ?, ?, ?)",
            (
                "ors:empirical-finance-and-backtest-hygiene",
                "ors:computational-chemistry-and-dft-rigor",
                "ors:omics-and-bioinformatics-qc",
                "ors:archival-and-primary-source-provenance",
            ),
        )
        amap = {r["id"]: bool(r["enabled"]) for r in await cur_after.fetchall()}
        await cur_after.close()
        assert amap["ors:empirical-finance-and-backtest-hygiene"] is True
        assert amap["ors:computational-chemistry-and-dft-rigor"] is True
        assert amap["ors:omics-and-bioinformatics-qc"] is True  # preserved manual override
        assert amap["ors:archival-and-primary-source-provenance"] is False
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_allowed_packs_inference_api_and_mcp_config(tmp_path: Path) -> None:
    # Auto-inference respects allowed_packs
    econ_title = "Difference-in-Differences Causal Identification in Labor Economics"
    econ_desc = "Staggered DiD event study with instrumental variables and AEA replication package."
    inf_restricted = infer_project_domains(
        econ_title,
        econ_desc,
        domain_packs_dir=DOMAIN_PACKS_DIR,
        allowed_packs=list(DEFAULT_ENABLED_DOMAIN_PACKS),
        fallback_pack="biomedical-engineering",
    )
    assert inf_restricted["primary"] == "biomedical-engineering"
    assert inf_restricted["inferred"] is False

    inf_open = infer_project_domains(
        econ_title,
        econ_desc,
        domain_packs_dir=DOMAIN_PACKS_DIR,
        allowed_packs=[*DEFAULT_ENABLED_DOMAIN_PACKS, "economics-and-finance"],
    )
    assert inf_open["primary"] == "economics-and-finance"
    assert inf_open["inferred"] is True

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
            dp_all = await client.get("/api/v1/studio/domain-packs")
            assert dp_all.status_code == 200
            body_all = dp_all.json()
            assert len(body_all["domain_packs"]) == 12
            assert body_all["fields_onboarding_completed"] is False
            assert body_all["enabled_domain_packs"] == list(DEFAULT_ENABLED_DOMAIN_PACKS)

            dp_en = await client.get("/api/v1/studio/domain-packs?only_enabled=true")
            assert dp_en.status_code == 200
            assert {p["id"] for p in dp_en.json()["domain_packs"]} == set(DEFAULT_ENABLED_DOMAIN_PACKS)

            j_en = await client.get("/api/v1/studio/journals?only_enabled=true")
            assert j_en.status_code == 200
            assert len(j_en.json()["journals"]) == 8 + 7 + 7

            # Activate economics-and-finance via PUT /preferences
            put_res = await client.put(
                "/api/v1/studio/preferences",
                json={
                    "enabled_domain_packs": [*DEFAULT_ENABLED_DOMAIN_PACKS, "economics-and-finance"],
                    "fields_onboarding_completed": True,
                },
            )
            assert put_res.status_code == 200
            assert put_res.json()["preferences"]["fields_onboarding_completed"] is True

            # Inference endpoint now detects economics-and-finance
            inf_api = await client.post(
                "/api/v1/studio/domain-packs/infer",
                json={"name": econ_title, "description": econ_desc},
            )
            assert inf_api.status_code == 200
            assert inf_api.json()["primary"] == "economics-and-finance"

            # MCP auto-create picks up newly activated field
            p_res = await client.post(
                "/api/v1/studio/projects",
                json={"name": econ_title, "description": econ_desc},
            )
            assert p_res.status_code == 201
            assert p_res.json()["project"]["domain_pack"] == "economics-and-finance"

    # MCP studio__update_studio_config toggles enabled_domain_packs
    conn = await _setup_db(tmp_path / "mcp_v19")
    try:
        await sync_skill_catalog(conn, catalog_path=CATALOG_PATH)
        ctx = StudioContext(
            data_dir=tmp_path / "mcp_v19",
            domain_packs_dir=DOMAIN_PACKS_DIR,
            attestation=AttestationService(b"test-secret-key-for-v19-tests-32b"),
            collision_guard=CollisionGuard(),
            base_url="http://127.0.0.1:8790",
        )
        ctx.db_conn = conn
        srv = build_studio_mcp_server(ctx)
        async with Client(FastMCPTransport(srv)) as mcp_client:
            r_upd = await mcp_client.call_tool(
                "studio__update_studio_config",
                {
                    "enabled_domain_packs": [*DEFAULT_ENABLED_DOMAIN_PACKS, "chemistry-and-materials"],
                    "fields_onboarding_completed": True,
                },
            )
            upd_data = json.loads(r_upd.content[0].text)["preferences"]
            assert "chemistry-and-materials" in upd_data["enabled_domain_packs"]
            assert upd_data["fields_onboarding_completed"] is True

        proj = await create_project(
            conn,
            data_dir=tmp_path / "mcp_v19",
            name="Catalysis and NMR HRMS Study",
            description="Organic synthesis with rdkit and computational chemistry DFT.",
            domain_pack="auto",
            domain_packs_dir=DOMAIN_PACKS_DIR,
        )
        assert proj["domain_pack"] == "chemistry-and-materials"
    finally:
        await conn.close()
