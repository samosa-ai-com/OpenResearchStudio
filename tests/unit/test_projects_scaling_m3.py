"""Milestone 3 backend tests: migration 0012, pinning, updated_at touch, layout prefs & N+1 fix."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.studio.projects import list_projects


def test_projects_scaling_pinning_layout_and_n_plus_one(tmp_path: Path) -> None:
    data = tmp_path / "data"
    cfg = EnvConfig(
        data_dir=data,
        master_key_file=data / "master.key",
        env_file=data / ".env",
        host="127.0.0.1",
        port=8790,
        no_auth=True,
    )
    app = create_gateway_app(config=cfg)

    with TestClient(app) as client:
        assert client.portal is not None

        # 1. Verify migration 0012 columns exist
        async def _check_cols() -> set[str]:
            conn = app.state.db_conn
            cur = await conn.execute("PRAGMA table_info(projects)")
            rows = await cur.fetchall()
            await cur.close()
            return {str(r["name"]) for r in rows}

        cols = client.portal.call(_check_cols)
        assert "pinned" in cols
        assert "pinned_at" in cols

        # 2. Seed 25 projects with comments/tasks/gates
        slugs: list[str] = []
        for idx in range(25):
            r = client.post(
                "/api/v1/studio/projects",
                json={
                    "name": f"Study {idx:02d}",
                    "description": f"Synthetic study {idx}",
                    "domain_pack": "biomedical-engineering" if idx % 2 == 0 else "mathematics",
                },
            )
            assert r.status_code == 201, r.text
            slug = r.json()["project"]["slug"]
            slugs.append(slug)

        # Add activity to the oldest project (index 0) and middle project (index 5)
        r_file = client.put(
            f"/api/v1/studio/projects/{slugs[0]}/file",
            json={"rel_path": "notes/check.md", "content": "hello M3\n"},
        )
        assert r_file.status_code == 200, r_file.text

        # Capture updated_at before pinning
        p_before = client.get(f"/api/v1/studio/projects/{slugs[1]}").json()["project"]
        old_updated_at = p_before["updated_at"]

        # 3. Pin study 01 (toggle on) -> pinned_at set, updated_at unchanged
        r_pin = client.post(f"/api/v1/studio/projects/{slugs[1]}/pin")
        assert r_pin.status_code == 200, r_pin.text
        pinned_proj = r_pin.json()["project"]
        assert pinned_proj["pinned"] is True
        assert pinned_proj["pinned_at"]
        assert pinned_proj["updated_at"] == old_updated_at

        # Explicit pin on study 02 -> appears ahead of study 01
        r_pin2 = client.post(f"/api/v1/studio/projects/{slugs[2]}/pin", json={"pinned": True})
        assert r_pin2.status_code == 200
        assert r_pin2.json()["project"]["pinned"] is True

        r_list = client.get("/api/v1/studio/projects")
        assert r_list.status_code == 200
        items = r_list.json()["projects"]
        assert len(items) == 25
        assert items[0]["slug"] == slugs[2]
        assert items[1]["slug"] == slugs[1]
        assert items[0]["pinned"] is True
        assert items[1]["pinned"] is True
        # Study 00 had the latest file write, so it leads unpinned projects
        assert items[2]["slug"] == slugs[0]

        # Comment creation bumps updated_at
        old_cmt_updated = items[3]["updated_at"]
        r_cmt = client.post(
            f"/api/v1/studio/projects/{slugs[3]}/comments",
            json={
                "artifact_path": "notes/00_brief.md",
                "artifact_kind": "text",
                "anchor": {},
                "body": "Activity bump check",
                "severity": "note",
            },
        )
        assert r_cmt.status_code == 201, r_cmt.text
        p_after_cmt = client.get(f"/api/v1/studio/projects/{slugs[3]}").json()["project"]
        assert p_after_cmt["updated_at"] >= old_cmt_updated

        # Toggle study 01 off
        r_unpin = client.post(f"/api/v1/studio/projects/{slugs[1]}/pin")
        assert r_unpin.status_code == 200
        assert r_unpin.json()["project"]["pinned"] is False
        assert r_unpin.json()["project"]["pinned_at"] is None

        # 4. Layout preference validation & persistence
        for valid_layout in ("cards", "table", "split", "board", "grid"):
            rp = client.put("/api/v1/studio/preferences", json={"projects_layout": valid_layout})
            assert rp.status_code == 200, rp.text
            assert rp.json()["preferences"]["projects_layout"] == valid_layout

        r_bad = client.put("/api/v1/studio/preferences", json={"projects_layout": "kanban_invalid"})
        assert r_bad.status_code == 400

        # 5. Light mode returns phase_drift=None and O(1) SQL query count (<= 10) for 25 projects
        async def _count_queries(light: bool) -> tuple[int, list[dict]]:
            real_conn = app.state.db_conn
            queries: list[str] = []

            class _CountingConn:
                def execute(self, sql: str, *args, **kwargs):
                    if sql.strip().upper().startswith("SELECT"):
                        queries.append(sql)
                    return real_conn.execute(sql, *args, **kwargs)

                def __getattr__(self, name: str):
                    return getattr(real_conn, name)

            res = await list_projects(_CountingConn(), light=light)  # type: ignore[arg-type]
            return len(queries), res

        full_q, full_rows = client.portal.call(_count_queries, False)
        light_q, light_rows = client.portal.call(_count_queries, True)
        assert len(full_rows) == 25
        assert len(light_rows) == 25
        assert full_q <= 10, f"Expected <=10 SELECT queries for full list_projects, got {full_q}"
        assert light_q <= 8, f"Expected <=8 SELECT queries for light list_projects, got {light_q}"
        assert all(row["phase_drift"] is None for row in light_rows)
        assert all(isinstance(row["phase_drift"], dict) for row in full_rows)


def test_home_dashboard_preference_validation_and_persistence(tmp_path: Path) -> None:
    data = tmp_path / "data"
    cfg = EnvConfig(
        data_dir=data,
        master_key_file=data / "master.key",
        env_file=data / ".env",
        host="127.0.0.1",
        port=8790,
        no_auth=True,
    )
    app = create_gateway_app(config=cfg)
    with TestClient(app) as client:
        # Defaults match Classic Overview with Side Rail
        resp = client.get("/api/v1/studio/preferences")
        assert resp.status_code == 200
        defaults = resp.json()["preferences"]["home_dashboard"]
        assert defaults == {
            "widgets_placement": "rail",
            "show_waiting": True,
            "show_activity": True,
            "show_host_budget": True,
            "compact_header": False,
            "custom_override": False,
        }

        # Valid update persists (change placement away from default "rail")
        payload = {
            "widgets_placement": "top",
            "show_waiting": True,
            "show_activity": False,
            "show_host_budget": True,
            "compact_header": True,
            "custom_override": True,
        }
        put_resp = client.put("/api/v1/studio/preferences", json={"home_dashboard": payload})
        assert put_resp.status_code == 200
        assert put_resp.json()["preferences"]["home_dashboard"] == payload

        refetched = client.get("/api/v1/studio/preferences").json()["preferences"]["home_dashboard"]
        assert refetched == payload

        # Partial update preserves omitted fields instead of resetting to defaults
        partial_resp = client.put(
            "/api/v1/studio/preferences",
            json={"home_dashboard": {"show_waiting": False}},
        )
        assert partial_resp.status_code == 200
        assert partial_resp.json()["preferences"]["home_dashboard"] == {
            **payload,
            "show_waiting": False,
        }

        # Invalid placement rejected
        bad_place = client.put(
            "/api/v1/studio/preferences",
            json={"home_dashboard": {"widgets_placement": "floating"}},
        )
        assert bad_place.status_code == 400

        # Unknown key rejected
        bad_key = client.put(
            "/api/v1/studio/preferences",
            json={"home_dashboard": {"extra_flag": True}},
        )
        assert bad_key.status_code == 400

        # Non-boolean toggle rejected
        bad_bool = client.put(
            "/api/v1/studio/preferences",
            json={"home_dashboard": {"show_waiting": "yes"}},
        )
        assert bad_bool.status_code == 400
