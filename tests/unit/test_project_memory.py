"""Tests for per-project & general Second-Brain Memory, atomic moves, migration, REST API, and MCP tools."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.mcp_server.studio_provider import build_studio_mcp_server
from openresearchstudio.studio.memory import (
    _match_project_id_from_text,
    memory_counts,
    memory_forget,
    memory_record,
    memory_search,
    memory_search_paginated,
    memory_update,
    migrate_memory_storage,
)
from openresearchstudio.studio.projects import create_project


@pytest.mark.asyncio
async def test_per_project_disk_storage_isolation_and_frontmatter(tmp_path: Path) -> None:
    cfg = EnvConfig.from_env(
        {"ORS_DATA_DIR": str(tmp_path), "ORS_HOST": "127.0.0.1", "ORS_PORT": "18790", "ORS_NO_AUTH": "1"}
    )
    app = create_gateway_app(config=cfg)
    async with app.router.lifespan_context(app):
        conn = app.state.db_conn
        p_a = await create_project(conn, data_dir=tmp_path, name="Project Alpha")
        p_b = await create_project(conn, data_dir=tmp_path, name="Project Beta")

        # Record project-scoped & general/lab memories
        m_a = await memory_record(
            conn,
            data_dir=tmp_path,
            category="lessons_learned",
            title="Alpha Split Caveat",
            lesson="Always group by subject ID in Alpha.",
            scope="project",
            project_id=p_a["id"],
            tags=["cv", "alpha"],
            created_by="human",
        )
        m_b = await memory_record(
            conn,
            data_dir=tmp_path,
            category="study_summaries",
            title="Beta Milestone",
            lesson="Beta reached 92% F1 on holdout.",
            scope="project",
            project_id=p_b["id"],
            created_by="lead-researcher",
        )
        # Even if project_id is accidentally passed on scope='lab', lab clears project_id.
        m_lab = await memory_record(
            conn,
            data_dir=tmp_path,
            category="preferences",
            title="Global Style Rule",
            lesson="Use exact sample counts before percentages.",
            scope="lab",
            project_id=p_a["id"],
            created_by="human",
        )

        assert f"/memory/projects/{p_a['slug']}/lessons_learned/" in m_a["markdown_path"].replace("\\", "/")
        assert Path(m_a["markdown_path"]).is_file()
        assert m_a["project_slug"] == p_a["slug"]
        assert m_a["project_name"] == "Project Alpha"

        md_a = Path(m_a["markdown_path"]).read_text(encoding="utf-8")
        assert f'project_id: "{p_a["id"]}"' in md_a
        assert f'project_slug: "{p_a["slug"]}"' in md_a
        assert 'project_name: "Project Alpha"' in md_a

        assert "/memory/general/preferences/" in m_lab["markdown_path"].replace("\\", "/")
        assert m_lab["project_id"] is None
        assert m_lab["project_slug"] is None

        # Strict isolation in memory_search
        only_a = await memory_search(conn, scope="project", project_id=p_a["id"])
        assert [x["id"] for x in only_a] == [m_a["id"]]

        only_lab = await memory_search(conn, scope="lab")
        assert [x["id"] for x in only_lab] == [m_lab["id"]]

        a_plus_lab = await memory_search(conn, scope="all", project_id=p_a["id"])
        assert {x["id"] for x in a_plus_lab} == {m_a["id"], m_lab["id"]}

        # Counts include lab_count, project_count, by_project, and scoped_*
        cnts = await memory_counts(conn, project_id=p_a["id"])
        assert cnts["total"] == 3
        assert cnts["lab_count"] == 1
        assert cnts["project_count"] == 2
        assert cnts["scoped_project_total"] == 1
        assert cnts["scoped_lab_active"] == 1
        assert cnts["scoped_total"] == 2
        assert len(cnts["by_project"]) == 2
        assert {bp["project_slug"] for bp in cnts["by_project"]} == {p_a["slug"], p_b["slug"]}

        # Moving project A -> project B updates disk path, frontmatter, DB, and removes old file
        old_a_path = Path(m_a["markdown_path"])
        moved = await memory_update(
            conn,
            m_a["id"],
            data_dir=tmp_path,
            scope="project",
            project_id=p_b["id"],
            title="Alpha Moved to Beta",
        )
        new_path = Path(moved["markdown_path"])
        assert new_path.is_file()
        assert not old_a_path.exists()
        assert f"/memory/projects/{p_b['slug']}/lessons_learned/" in moved["markdown_path"].replace("\\", "/")
        assert moved["project_slug"] == p_b["slug"]

        # FTS updated cleanly
        fts_hits = await memory_search(conn, query="Moved", scope="project", project_id=p_b["id"])
        assert [h["id"] for h in fts_hits] == [m_a["id"]]

        # PHI firewall blocks promoting sensitive project memory to general/lab scope
        m_phi = await memory_record(
            conn,
            data_dir=tmp_path,
            category="lessons_learned",
            title="Patient Identifier Warning",
            lesson="Observed SSN 123-45-6789 in raw export.",
            scope="project",
            project_id=p_a["id"],
            created_by="human",
        )
        with pytest.raises(PermissionError, match="PHI_FIREWALL_BLOCKED"):
            await memory_update(conn, m_phi["id"], data_dir=tmp_path, scope="lab")

        # Promote clean project memory -> general/lab moves file under memory/general/ and clears project_id
        old_b_path = Path(m_b["markdown_path"])
        promoted = await memory_update(conn, m_b["id"], data_dir=tmp_path, scope="lab")
        assert promoted["scope"] == "lab"
        assert promoted["project_id"] is None
        assert "/memory/general/study_summaries/" in promoted["markdown_path"].replace("\\", "/")
        assert Path(promoted["markdown_path"]).is_file()
        assert not old_b_path.exists()


@pytest.mark.asyncio
async def test_legacy_memory_migration_idempotent_and_zero_data_loss(tmp_path: Path) -> None:
    cfg = EnvConfig.from_env(
        {"ORS_DATA_DIR": str(tmp_path), "ORS_HOST": "127.0.0.1", "ORS_PORT": "18791", "ORS_NO_AUTH": "1"}
    )
    app = create_gateway_app(config=cfg)
    async with app.router.lifespan_context(app):
        conn = app.state.db_conn
        p1 = await create_project(conn, data_dir=tmp_path, name="AlphaStudy: Clinical Video Privacy")
        p2 = await create_project(conn, data_dir=tmp_path, name="Optimal Permutation Designs")

        legacy_dir = tmp_path / "memory" / "lessons_learned"
        legacy_dir.mkdir(parents=True, exist_ok=True)

        # 1. Legacy scope='lab' with project_id set -> must clear project_id and move to memory/general/
        f1 = legacy_dir / "leakage-note-11111111.md"
        f1.write_text("# Leakage Note\nLegacy lab body\n", encoding="utf-8")
        # 2. Legacy scope='project' with valid project_id -> must move to memory/projects/alphastudy/
        f2 = legacy_dir / "sp2-rule-22222222.md"
        f2.write_text("# SP2 Rule\nLegacy project body\n", encoding="utf-8")
        # 3. Legacy scope='project' with NULL project_id whose text names Optimal Permutation Designs
        f3 = legacy_dir / "opd-proof-33333333.md"
        f3.write_text("# OPD Proof\nProof note for Optimal Permutation Designs\n", encoding="utf-8")

        for eid, sc, pid, title, lesson, md in [
            ("11111111-1111-1111-1111-111111111111", "lab", p1["id"], "Leakage Note", "Legacy lab body", str(f1)),
            ("22222222-2222-2222-2222-222222222222", "project", p1["id"], "SP2 Rule", "Legacy project body", str(f2)),
            ("33333333-3333-3333-3333-333333333333", "project", None, "OPD Proof", "Proof note for Optimal Permutation Designs", str(f3)),
        ]:
            await conn.execute(
                """
                INSERT INTO memory_entries (
                    id, scope, project_id, category, title, lesson, applies_when,
                    tags_json, status, markdown_path, created_by, created_at, updated_at
                ) VALUES (?, ?, ?, 'lessons_learned', ?, ?, '', '[]', 'active', ?, 'human', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')
                """,
                (eid, sc, pid, title, lesson, md),
            )
            await conn.execute(
                "INSERT INTO memory_fts (id, title, lesson, applies_when, category, tags_text) VALUES (?, ?, ?, '', 'lessons_learned', '')",
                (eid, title, lesson),
            )
        await conn.commit()

        mig1 = await migrate_memory_storage(conn, data_dir=tmp_path)
        assert mig1["total"] == 3
        assert mig1["migrated_count"] == 3
        assert mig1["normalized_lab_count"] == 1
        assert mig1["inferred_project_count"] == 1
        assert not f1.exists()
        assert not f2.exists()
        assert not f3.exists()
        assert not legacy_dir.exists()  # empty legacy folder cleaned up

        # Verify each migrated row exists on disk at its canonical path
        pag = await memory_search_paginated(conn, scope="all", status="all")
        by_id = {e["id"]: e for e in pag["entries"]}
        assert by_id["11111111-1111-1111-1111-111111111111"]["project_id"] is None
        assert "/memory/general/lessons_learned/" in by_id["11111111-1111-1111-1111-111111111111"]["markdown_path"].replace("\\", "/")
        assert by_id["22222222-2222-2222-2222-222222222222"]["project_slug"] == p1["slug"]
        assert f"/memory/projects/{p1['slug']}/lessons_learned/" in by_id["22222222-2222-2222-2222-222222222222"]["markdown_path"].replace("\\", "/")
        assert by_id["33333333-3333-3333-3333-333333333333"]["project_id"] == p2["id"]
        assert f"/memory/projects/{p2['slug']}/lessons_learned/" in by_id["33333333-3333-3333-3333-333333333333"]["markdown_path"].replace("\\", "/")
        for e in pag["entries"]:
            assert Path(e["markdown_path"]).is_file()

        # Second run is strictly a no-op
        mig2 = await migrate_memory_storage(conn, data_dir=tmp_path)
        assert mig2["migrated_count"] == 0
        assert mig2["skipped_count"] == 3


@pytest.mark.asyncio
async def test_memory_rest_api_and_mcp_roundtrip() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        cfg = EnvConfig.from_env(
            {"ORS_DATA_DIR": tmp, "ORS_HOST": "127.0.0.1", "ORS_PORT": "18792", "ORS_NO_AUTH": "1"}
        )
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            srv = build_studio_mcp_server(app.state.studio_ctx)
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:18792") as ac:
                pa = (await ac.post("/api/v1/studio/projects", json={"name": "Study One"})).json()["project"]
                pb = (await ac.post("/api/v1/studio/projects", json={"name": "Study Two"})).json()["project"]

                # POST without explicit scope auto-selects 'project' when project_id is provided
                r_create = await ac.post(
                    "/api/v1/studio/memory",
                    json={
                        "category": "lessons_learned",
                        "title": "Study One Caveat",
                        "lesson": "Check missing timestamps.",
                        "project_id": pa["id"],
                    },
                )
                assert r_create.status_code == 201
                entry = r_create.json()["entry"]
                assert entry["scope"] == "project"
                assert entry["project_slug"] == pa["slug"]

                # PATCH moves entry to Study Two
                r_patch = await ac.patch(
                    f"/api/v1/studio/memory/{entry['id']}",
                    json={"scope": "project", "project_id": pb["slug"]},
                )
                assert r_patch.status_code == 200
                assert r_patch.json()["entry"]["project_id"] == pb["id"]
                assert r_patch.json()["entry"]["project_slug"] == pb["slug"]

                # PATCH to lab with explicit null project_id
                r_lab = await ac.patch(
                    f"/api/v1/studio/memory/{entry['id']}",
                    json={"scope": "lab", "project_id": None},
                )
                assert r_lab.status_code == 200
                assert r_lab.json()["entry"]["scope"] == "lab"
                assert r_lab.json()["entry"]["project_id"] is None

                # MCP round-trip
                m_res = await srv.call_tool(
                    "studio__memory_record",
                    {
                        "category": "lessons_learned",
                        "title": "MCP Project Memory",
                        "lesson": "Recorded via MCP.",
                        "scope": "project",
                        "project_id": pa["slug"],
                    },
                )
                m_data = m_res.structured_content or json.loads(m_res.content[0].text)
                assert m_data["entry"]["project_slug"] == pa["slug"]

                s_res = await srv.call_tool(
                    "studio__memory_search",
                    {"scope": "project", "project_id": pa["slug"]},
                )
                s_data = s_res.structured_content or json.loads(s_res.content[0].text)
                assert len(s_data["entries"]) == 1
                assert s_data["entries"][0]["title"] == "MCP Project Memory"


@pytest.mark.asyncio
async def test_memory_review_regressions_phi_tags_unassigned_and_forget_root(tmp_path: Path) -> None:
    cfg = EnvConfig.from_env(
        {"ORS_DATA_DIR": str(tmp_path), "ORS_HOST": "127.0.0.1", "ORS_PORT": "18793", "ORS_NO_AUTH": "1"}
    )
    app = create_gateway_app(config=cfg)
    async with app.router.lifespan_context(app):
        conn = app.state.db_conn
        p1 = await create_project(conn, data_dir=tmp_path, name="EEG Cohort One")

        # 1. PHI inside tags must be blocked from lab scope
        with pytest.raises(PermissionError, match="PHI_FIREWALL_BLOCKED"):
            await memory_record(
                conn,
                data_dir=tmp_path,
                category="lessons_learned",
                title="Clean title",
                lesson="Clean lesson body.",
                scope="lab",
                tags=["123-45-6789"],
                created_by="human",
            )

        # 2. Word-boundary matching must not confuse "test" with "testing"
        matched = _match_project_id_from_text(
            "Testing a new protocol",
            [{"id": "p-short", "slug": "test", "name": "Test"}],
        )
        assert matched is None

        # 3. Orphaned high-PHI project memory during migration must NEVER land in memory/general/
        legacy_dir = tmp_path / "memory" / "lessons_learned"
        legacy_dir.mkdir(parents=True, exist_ok=True)
        orphan_md = legacy_dir / "orphan-phi-44444444.md"
        orphan_md.write_text("# Orphan PHI\nSSN 123-45-6789\n", encoding="utf-8")
        await conn.execute(
            """
            INSERT INTO memory_entries (
                id, scope, project_id, category, title, lesson, applies_when,
                tags_json, status, markdown_path, created_by, created_at, updated_at
            ) VALUES (
                '44444444-4444-4444-4444-444444444444', 'project', NULL, 'lessons_learned',
                'Orphan PHI', 'Raw table leaked SSN 123-45-6789', '', '[]', 'active', ?,
                'human', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'
            )
            """,
            (str(orphan_md),),
        )
        await conn.commit()

        mig = await migrate_memory_storage(conn, data_dir=tmp_path)
        assert mig["unassigned_count"] == 1
        assert mig["phi_flagged_count"] == 1
        assert mig["errors"] == []

        row_cur = await conn.execute(
            "SELECT scope, project_id, markdown_path FROM memory_entries WHERE id = '44444444-4444-4444-4444-444444444444'"
        )
        orphan_row = dict(await row_cur.fetchone())
        await row_cur.close()
        assert orphan_row["scope"] == "project"
        assert orphan_row["project_id"] is None
        norm_orphan = orphan_row["markdown_path"].replace("\\", "/")
        assert "/memory/projects/_unassigned/lessons_learned/" in norm_orphan
        assert "/memory/general/" not in norm_orphan
        assert Path(orphan_row["markdown_path"]).is_file()

        # 4. memory_forget must refuse to unlink files outside data_dir/memory/
        outside = tmp_path / "outside-keep.txt"
        outside.write_text("DO NOT DELETE", encoding="utf-8")
        await conn.execute(
            """
            INSERT INTO memory_entries (
                id, scope, project_id, category, title, lesson, applies_when,
                tags_json, status, markdown_path, created_by, created_at, updated_at
            ) VALUES (
                '55555555-5555-5555-5555-555555555555', 'project', ?, 'lessons_learned',
                'Bad Path', 'Points outside memory root', '', '[]', 'active', ?,
                'human', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'
            )
            """,
            (p1["id"], str(outside)),
        )
        await conn.commit()

        deleted = await memory_forget(conn, "55555555-5555-5555-5555-555555555555", data_dir=tmp_path)
        assert deleted is True
        assert outside.exists()
