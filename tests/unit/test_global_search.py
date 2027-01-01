"""Tests for global Studio search across workspace files and SQLite research records."""

from __future__ import annotations

from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.studio.global_search import global_studio_search
from openresearchstudio.studio.memory import memory_record
from openresearchstudio.studio.projects import create_project


@pytest.mark.asyncio
async def test_global_studio_search_endpoint_and_content_snippets(tmp_path: Path) -> None:
    cfg = EnvConfig.from_env(
        {
            "ORS_DATA_DIR": str(tmp_path),
            "ORS_HOST": "127.0.0.1",
            "ORS_PORT": "18791",
            "ORS_NO_AUTH": "1",
        }
    )
    app = create_gateway_app(config=cfg)
    async with app.router.lifespan_context(app):
        db = app.state.db_conn
        proj_a = await create_project(
            db,
            data_dir=tmp_path,
            name="Alpha Sleep Study",
            description="Neonatal sleep staging",
            domain_pack="biomedical-engineering",
        )
        root_a = Path(proj_a["root_path"])
        (root_a / "notes").mkdir(parents=True, exist_ok=True)
        (root_a / "notes" / "alpha_brief.md").write_text(
            "# Brief\nIncludes unique_kalman_filter note for staging.\n",
            encoding="utf-8",
        )
        # Ignored directories must never leak into search results
        (root_a / ".ors").mkdir(parents=True, exist_ok=True)
        (root_a / ".ors" / "alpha_secret.json").write_text("{}", encoding="utf-8")

        proj_b = await create_project(
            db,
            data_dir=tmp_path,
            name="Beta Math Study",
            description="Permutation designs",
            domain_pack="mathematics",
        )
        root_b = Path(proj_b["root_path"])
        (root_b / "notes").mkdir(parents=True, exist_ok=True)
        (root_b / "notes" / "beta_brief.md").write_text("# Beta\n", encoding="utf-8")

        await db.execute(
            """
            INSERT INTO papers (
                id, sha256, doi, title, authors_json, year, venue, source_db, created_at
            ) VALUES (?, ?, ?, ?, '["A. Researcher"]', 2025, 'Nature Methods', 'openalex', '2026-12-01T00:00:00Z')
            """,
            ("paper-1", "sha-paper-1", "10.1000/kalman2025", "Kalman Smoothing for Neonatal EEG"),
        )
        await db.execute(
            """
            INSERT INTO project_papers (project_id, paper_id, purpose, reading_status, added_at)
            VALUES (?, ?, 'core-cited', 'saved', '2026-12-01T00:00:00Z')
            """,
            (proj_a["id"], "paper-1"),
        )
        await db.execute(
            """
            INSERT INTO datasets (
                id, name, source_kind, source_ref, storage_mode, local_path, privacy_tier,
                sha256_root, size_bytes, file_count, schema_json, phi_findings_json,
                ingested_by, created_at, updated_at
            ) VALUES (
                'ds-1', 'Kalman EEG Cohort', 'upload', 'local', 'copy', '/tmp/ds-1', 'deidentified',
                'deadbeef', 1024, 1, '{}', '[]', 'human', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'
            )
            """
        )
        await db.execute(
            """
            INSERT INTO project_datasets (project_id, dataset_id, role, notes, attached_at)
            VALUES (?, 'ds-1', 'primary', '', '2026-12-01T00:00:00Z')
            """,
            (proj_a["id"],),
        )
        await db.execute(
            """
            INSERT INTO comments (
                id, project_id, artifact_path, artifact_kind, anchor_json, artifact_sha256,
                author_role, body, severity, status, created_at, updated_at
            ) VALUES (
                'cm-1', ?, 'notes/alpha_brief.md', 'text', '{}', 'abc',
                'human', 'Check kalman window length here', 'note', 'open',
                '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'
            )
            """,
            (proj_a["id"],),
        )
        await db.execute(
            """
            INSERT INTO human_ai_tasks (
                id, project_id, title, description, owner, phase, category, status,
                checklist_json, updated_at
            ) VALUES (
                'tk-1', ?, 'Verify kalman dataset split', '', 'human', 'full_analysis',
                'data', 'pending', '[]', '2026-12-01T00:00:00Z'
            )
            """,
            (proj_a["id"],),
        )
        await db.commit()

        await memory_record(
            db,
            data_dir=tmp_path,
            category="lessons_learned",
            title="Kalman Baseline Caveat",
            lesson="Always apply subject-grouped CV with kalman preprocessing.",
            scope="project",
            project_id=proj_a["id"],
        )

        # Short query returns empty buckets immediately
        short = await global_studio_search(db, "a")
        assert short["files"] == []
        assert short["papers"] == []

        # Filename search prioritizes active project and ignores .ors/
        brief_hits = await global_studio_search(
            db, "brief", active_project_slug=proj_b["slug"]
        )
        assert brief_hits["files"][0]["project_slug"] == proj_b["slug"]
        assert all(".ors" not in f["path"] for f in brief_hits["files"])

        # REST API endpoint returns files (with content snippet), papers, datasets, memories, comments, tasks
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://127.0.0.1:18791",
        ) as client:
            resp = await client.get(
                "/api/v1/studio/search",
                params={"q": "kalman", "project_slug": proj_a["slug"]},
            )
            assert resp.status_code == 200
            data = resp.json()
            assert any("unique_kalman_filter" in (f.get("snippet") or "") for f in data["files"])
            assert len(data["papers"]) == 1
            assert data["papers"][0]["title"] == "Kalman Smoothing for Neonatal EEG"
            assert len(data["datasets"]) == 1
            assert data["datasets"][0]["name"] == "Kalman EEG Cohort"
            assert len(data["memories"]) == 1
            assert len(data["comments"]) == 1
            assert len(data["tasks"]) == 1
