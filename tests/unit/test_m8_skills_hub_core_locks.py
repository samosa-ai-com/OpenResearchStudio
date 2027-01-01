"""Milestone 8 unit & API tests: Core skill locks, non-shadowing presets, and override reset."""

from __future__ import annotations

from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.paths import resolve_skill_catalog_path
from openresearchstudio.studio.preferences import update_studio_preferences
from openresearchstudio.studio.skill_librarian import (
    CORE_PROTECTED_SKILL_IDS,
    CoreSkillProtectedError,
    bulk_toggle_skills,
    get_skill_counts,
    query_skills_catalog,
    set_skill_enabled,
    skills_recommend,
    sync_skill_catalog,
)


async def _init_catalog_conn(tmp_path: Path):
    db_path = tmp_path / "m8.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    catalog_path = resolve_skill_catalog_path()
    await sync_skill_catalog(conn, catalog_path=catalog_path)
    return conn, catalog_path


@pytest.mark.asyncio
async def test_core_skill_locks_and_sync_recovery(tmp_path: Path) -> None:
    conn, catalog_path = await _init_catalog_conn(tmp_path)
    try:
        assert len(CORE_PROTECTED_SKILL_IDS) == 7
        core_id = "ors:comprehensive-literature-review"
        normal_id = "ors:biomed-stats-decision-tree"

        # Core skill DTOs expose is_core=True and counts expose core_protected
        cat = await query_skills_catalog(conn, query="comprehensive-literature-review", limit=10)
        matched = {s["id"]: s for s in cat["skills"]}
        assert matched[core_id]["is_core"] is True
        assert cat["counts"]["core_protected"] == len(CORE_PROTECTED_SKILL_IDS)

        recs = await skills_recommend(conn, phase="lit_review", domain_pack="biomedical-engineering", limit=8)
        assert all("is_core" in r for r in recs)

        # Single disable on core skill raises CoreSkillProtectedError
        with pytest.raises(CoreSkillProtectedError):
            await set_skill_enabled(conn, core_id, False)

        # Normal skill can still be disabled
        toggled = await set_skill_enabled(conn, normal_id, False)
        assert toggled["enabled"] is False
        assert toggled["is_core"] is False

        # Bulk disable targeting ONLY core skills raises CoreSkillProtectedError
        with pytest.raises(CoreSkillProtectedError):
            await bulk_toggle_skills(conn, skill_ids=[core_id], enabled=False)

        # Mixed bulk disable keeps core active and reports skipped_core_count
        mixed = await bulk_toggle_skills(conn, skill_ids=[core_id, normal_id], enabled=False)
        assert mixed["skipped_core_count"] == 1
        assert mixed["updated_count"] == 1

        # Filter-based disable across general domain skips core skills
        filt = await bulk_toggle_skills(conn, domain="general", enabled=False)
        assert filt["skipped_core_count"] >= 5

        cur = await conn.execute(
            "SELECT id, enabled FROM skills WHERE id = ?",
            (core_id,),
        )
        row = await cur.fetchone()
        await cur.close()
        assert row is not None and bool(row["enabled"]) is True

        # Even if a stale DB override disables a core skill, sync_skill_catalog restores enabled=1
        await conn.execute(
            """
            INSERT INTO skill_preferences (skill_id, enabled, updated_at)
            VALUES (?, 0, '2026-01-01T00:00:00Z')
            ON CONFLICT(skill_id) DO UPDATE SET enabled = 0
            """,
            (core_id,),
        )
        await conn.execute("UPDATE skills SET enabled = 0 WHERE id = ?", (core_id,))
        await conn.commit()

        await sync_skill_catalog(conn, catalog_path=catalog_path)
        cur2 = await conn.execute("SELECT enabled FROM skills WHERE id = ?", (core_id,))
        row2 = await cur2.fetchone()
        await cur2.close()
        assert row2 is not None and bool(row2["enabled"]) is True

        # Orphaned & stale core rows in skill_preferences must NOT inflate counts["overrides"]
        await conn.execute(
            """
            INSERT INTO skill_preferences (skill_id, enabled, updated_at)
            VALUES ('lab:deleted-custom-skill', 1, '2026-01-01T00:00:00Z')
            """
        )
        await conn.commit()
        counts = await get_skill_counts(conn)
        cur_ov = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM skill_preferences WHERE skill_id = ?",
            (normal_id,),
        )
        has_normal = int((await cur_ov.fetchone())["cnt"])
        await cur_ov.close()
        # Only real non-core skills present in `skills` are counted as active overrides
        assert counts["overrides"] >= has_normal
        assert counts["overrides"] < (await (await conn.execute("SELECT COUNT(*) FROM skill_preferences")).fetchone())[0]
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_include_non_english_pref_respects_quarantine(tmp_path: Path) -> None:
    conn, _ = await _init_catalog_conn(tmp_path)
    try:
        await conn.execute(
            "UPDATE skills SET audit_status = 'quarantined', enabled = 0 WHERE language != 'en'"
        )
        await conn.commit()
        await update_studio_preferences(conn, {"include_non_english_skills": True})
        cur = await conn.execute(
            "SELECT COUNT(*) AS cnt FROM skills WHERE language != 'en' AND enabled = 1"
        )
        row = await cur.fetchone()
        await cur.close()
        assert int(row["cnt"] or 0) == 0
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_english_only_does_not_enable_personas_or_inactive_fields(tmp_path: Path) -> None:
    conn, _ = await _init_catalog_conn(tmp_path)
    try:
        # Disable personas first and ensure economics (inactive by default) is off
        await bulk_toggle_skills(conn, preset="disable_personas")
        await update_studio_preferences(
            conn,
            {
                "enabled_domain_packs": ["biomedical-engineering"],
                "include_non_english_skills": False,
            },
        )
        cur_before = await conn.execute(
            """
            SELECT
                SUM(CASE WHEN category = 'persona' AND enabled = 1 THEN 1 ELSE 0 END) AS personas_on,
                SUM(CASE WHEN id = 'ors:empirical-finance-and-backtest-hygiene' AND enabled = 1 THEN 1 ELSE 0 END) AS econ_on
            FROM skills
            """
        )
        before = await cur_before.fetchone()
        await cur_before.close()
        assert int(before["personas_on"] or 0) == 0
        assert int(before["econ_on"] or 0) == 0

        # Apply english_only preset: must NOT enable personas or inactive-domain skills
        await bulk_toggle_skills(conn, preset="english_only")
        cur_after = await conn.execute(
            """
            SELECT
                SUM(CASE WHEN language != 'en' AND enabled = 1 THEN 1 ELSE 0 END) AS non_en_on,
                SUM(CASE WHEN category = 'persona' AND enabled = 1 THEN 1 ELSE 0 END) AS personas_on,
                SUM(CASE WHEN id = 'ors:empirical-finance-and-backtest-hygiene' AND enabled = 1 THEN 1 ELSE 0 END) AS econ_on
            FROM skills
            """
        )
        after = await cur_after.fetchone()
        await cur_after.close()
        assert int(after["non_en_on"] or 0) == 0
        assert int(after["personas_on"] or 0) == 0
        assert int(after["econ_on"] or 0) == 0
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_api_core_protection_and_reset_overrides(tmp_path: Path) -> None:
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
            core_id = "ors:method-and-parameter-justification"
            inactive_econ = "ors:empirical-finance-and-backtest-hygiene"

            # PATCH core skill disabled -> 400 CORE_SKILL_PROTECTED
            bad_patch = await client.patch(f"/api/v1/studio/skills/{core_id}", json={"enabled": False})
            assert bad_patch.status_code == 400
            assert bad_patch.json()["error"]["code"] == "CORE_SKILL_PROTECTED"

            # GET /skills/{id} includes is_core=True
            detail = await client.get(f"/api/v1/studio/skills/{core_id}")
            assert detail.status_code == 200
            assert detail.json()["is_core"] is True

            # Explicit bulk disable targeting only core skill -> 400 CORE_SKILL_PROTECTED
            bad_bulk = await client.post(
                "/api/v1/studio/skills/bulk-toggle",
                json={"skill_ids": [core_id], "enabled": False},
            )
            assert bad_bulk.status_code == 400
            assert bad_bulk.json()["error"]["code"] == "CORE_SKILL_PROTECTED"

            # Manually override an inactive-field skill ON
            ov_res = await client.patch(f"/api/v1/studio/skills/{inactive_econ}", json={"enabled": True})
            assert ov_res.status_code == 200
            assert ov_res.json()["enabled"] is True
            assert ov_res.json()["is_core"] is False

            counts_before = await get_skill_counts(app.state.db_conn)
            assert counts_before["overrides"] >= 1

            # POST /skills/reset-overrides clears all manual overrides and restores active-field defaults
            reset_res = await client.post("/api/v1/studio/skills/reset-overrides", json={})
            assert reset_res.status_code == 200
            body = reset_res.json()
            assert body["cleared_overrides"] >= 1
            assert body["counts"]["overrides"] == 0
            assert body["counts"]["core_protected"] == len(CORE_PROTECTED_SKILL_IDS)

            # Verify inactive_econ returned to disabled while core stays enabled
            econ_after = await client.get(f"/api/v1/studio/skills/{inactive_econ}")
            assert econ_after.status_code == 200
            assert econ_after.json()["enabled"] is False

            core_after = await client.get(f"/api/v1/studio/skills/{core_id}")
            assert core_after.status_code == 200
            assert core_after.json()["enabled"] is True

            # Also verify bulk-toggle preset="reset_to_active_fields"
            await client.patch(f"/api/v1/studio/skills/{inactive_econ}", json={"enabled": True})
            preset_reset = await client.post(
                "/api/v1/studio/skills/bulk-toggle",
                json={"preset": "reset_to_active_fields"},
            )
            assert preset_reset.status_code == 200
            assert preset_reset.json()["counts"]["overrides"] == 0


@pytest.mark.asyncio
async def test_memory_pagination_endpoint(tmp_path: Path) -> None:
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
            for idx in range(10):
                res = await client.post(
                    "/api/v1/studio/memory",
                    json={
                        "category": "lessons_learned",
                        "scope": "lab",
                        "title": f"Lesson {idx:02d}" if idx != 3 else "UniqueAlpha Lesson",
                        "lesson": f"Always verify metric {idx} before concluding.",
                        "tags": ["qa"],
                    },
                )
                assert res.status_code == 201

            p1 = await client.get("/api/v1/studio/memory?limit=4&offset=0")
            assert p1.status_code == 200
            b1 = p1.json()
            assert b1["total"] == 10
            assert b1["limit"] == 4
            assert b1["offset"] == 0
            assert len(b1["entries"]) == 4

            p2 = await client.get("/api/v1/studio/memory?limit=4&offset=8")
            assert p2.status_code == 200
            b2 = p2.json()
            assert b2["total"] == 10
            assert b2["offset"] == 8
            assert len(b2["entries"]) == 2
            assert b2["counts"]["total"] == 10

            fq = await client.get("/api/v1/studio/memory?query=UniqueAlpha&limit=4&offset=0")
            assert fq.status_code == 200
            assert fq.json()["total"] == 1
            assert fq.json()["entries"][0]["title"] == "UniqueAlpha Lesson"

            # FTS5 reserved keywords and punctuation-only queries must never return 500
            for tricky_q in ("OR", "AND", "NOT", "do NOT skip", "---"):
                tq = await client.get(f"/api/v1/studio/memory?query={tricky_q}&limit=4&offset=0")
                assert tq.status_code == 200, f"Query {tricky_q!r} returned {tq.status_code}"
            assert (await client.get("/api/v1/studio/memory?query=---&limit=4&offset=0")).json()["total"] == 0

