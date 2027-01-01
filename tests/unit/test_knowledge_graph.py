"""Tests for the Project Knowledge Graph builder and REST endpoint."""

from __future__ import annotations

from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.studio.memory import memory_record
from openresearchstudio.studio.projects import create_project


@pytest.mark.asyncio
async def test_project_knowledge_graph_endpoint(tmp_path: Path) -> None:
    cfg = EnvConfig.from_env(
        {
            "ORS_DATA_DIR": str(tmp_path),
            "ORS_HOST": "127.0.0.1",
            "ORS_PORT": "18792",
            "ORS_NO_AUTH": "1",
        }
    )
    app = create_gateway_app(config=cfg)
    async with app.router.lifespan_context(app):
        db = app.state.db_conn
        proj = await create_project(
            db,
            data_dir=tmp_path,
            name="Graph Sleep Study",
            description="Testing knowledge graph edges",
            domain_pack="biomedical-engineering",
        )
        root = Path(proj["root_path"])
        (root / "notes").mkdir(parents=True, exist_ok=True)
        (root / "protocol").mkdir(parents=True, exist_ok=True)
        (root / "briefs").mkdir(parents=True, exist_ok=True)

        (root / "protocol" / "hypotheses.md").write_text("# Hypotheses\n", encoding="utf-8")
        (root / "notes" / "00_brief.md").write_text(
            "# Brief\nSee [hypotheses](../protocol/hypotheses.md).\n",
            encoding="utf-8",
        )
        (root / "briefs" / "gate_1_brief.md").write_text("# Gate 1 Brief\n", encoding="utf-8")

        await db.execute(
            "UPDATE gates SET brief_path = 'briefs/gate_1_brief.md' WHERE project_id = ? AND gate_key = 'gate_1_direction'",
            (proj["id"],),
        )
        await db.execute(
            """
            INSERT INTO comments (
                id, project_id, artifact_path, artifact_kind, anchor_json, artifact_sha256,
                author_role, body, severity, status, created_at, updated_at
            ) VALUES (
                'c-1', ?, 'notes/00_brief.md', 'text', '{}', '',
                'human', 'Check sample size', 'note', 'open', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'
            )
            """,
            (proj["id"],),
        )
        await db.execute(
            """
            INSERT INTO datasets (
                id, name, source_kind, source_ref, storage_mode, local_path, privacy_tier,
                sha256_root, size_bytes, file_count, schema_json, phi_findings_json,
                ingested_by, created_at, updated_at
            ) VALUES (
                'ds-g1', 'Rodent EEG', 'upload', 'local', 'copy', '/tmp/ds-g1', 'deidentified',
                'beef', 512, 1, '{}', '[]', 'human', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'
            )
            """
        )
        await db.execute(
            """
            INSERT INTO project_datasets (project_id, dataset_id, role, notes, attached_at)
            VALUES (?, 'ds-g1', 'primary', '', '2026-12-01T00:00:00Z')
            """,
            (proj["id"],),
        )
        await db.execute(
            """
            INSERT INTO papers (
                id, sha256, doi, title, authors_json, year, venue, source_db, created_at
            ) VALUES ('p-g1', 'sha-g1', '10.1000/sleep', 'Sleep Staging Paper', '["A. Author"]', 2025, 'Nature Methods', 'openalex', '2026-12-01T00:00:00Z')
            """
        )
        await db.execute(
            """
            INSERT INTO project_papers (project_id, paper_id, purpose, reading_status, added_at)
            VALUES (?, 'p-g1', 'core-cited', 'saved', '2026-12-01T00:00:00Z')
            """,
            (proj["id"],),
        )
        await db.commit()

        await memory_record(
            db,
            data_dir=tmp_path,
            category="lessons_learned",
            title="Brief linkage rule",
            lesson="Always double-check protocol/hypotheses.md before Gate 1.",
            scope="project",
            project_id=proj["id"],
            tags=["eeg", "gate1"],
            created_by="human",
        )
        await memory_record(
            db,
            data_dir=tmp_path,
            category="lessons_learned",
            title="Second EEG note",
            lesson="Use animal-grouped splits.",
            scope="project",
            project_id=proj["id"],
            tags=["eeg"],
            created_by="human",
        )

        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.get(f"/api/v1/studio/projects/{proj['slug']}/graph")
            assert resp.status_code == 200
            data = resp.json()

        nodes_by_id = {n["id"]: n for n in data["nodes"]}
        edges = {(e["source"], e["target"], e["relation"]) for e in data["edges"]}

        assert "file:notes/00_brief.md" in nodes_by_id
        assert nodes_by_id["file:notes/00_brief.md"]["meta"]["open_comments"] == 1
        assert "gate:gate_1_direction" in nodes_by_id
        assert "dataset:ds-g1" in nodes_by_id
        assert "paper:p-g1" in nodes_by_id
        assert ("file:notes/00_brief.md", "file:protocol/hypotheses.md", "links_to") in edges
        assert ("gate:gate_1_direction", "file:briefs/gate_1_brief.md", "verifies") in edges
        assert any(rel == "informs" and tgt == "file:protocol/hypotheses.md" for _s, tgt, rel in edges)
        assert any(rel == "shared_tag" for _s, _t, rel in edges)
