"""Milestone 6 backend tests: paper/paywall pagination, sorting, summary, SSE broadcasts, and _next_hint nudges."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.mcp_server.studio_provider import StudioContext, build_studio_mcp_server
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.collision_guard import CollisionGuard
from openresearchstudio.studio.state_machine import build_next_hint


class _RecordingEventBus:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []

    def publish(self, topic: str, payload: dict[str, Any]) -> None:
        self.events.append((topic, payload))


def _make_client(tmp_path: Path) -> tuple[Any, EnvConfig]:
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
    return app, cfg


def test_papers_and_paywall_pagination_sorting_filtering_and_summary(tmp_path: Path) -> None:
    app, _cfg = _make_client(tmp_path)
    with TestClient(app) as client:
        r_proj = client.post("/api/v1/studio/projects", json={"name": "M6 Lit Study"})
        assert r_proj.status_code == 201, r_proj.text
        slug = r_proj.json()["project"]["slug"]
        pid = r_proj.json()["project"]["id"]

        seeded = [
            ("Gamma Networks", 2021, "core-cited", "10.1000/gamma", "https://example.org/gamma.pdf"),
            ("Alpha Transformers", 2024, "background", "10.1000/alpha", None),
            ("Delta Baselines", 2019, "protocol-advisory", "10.1000/delta", "https://example.org/delta.pdf"),
            ("Beta Sleep Staging", 2023, "core-cited", "10.1000/beta", None),
            ("Epsilon NoYear", None, "excluded", "10.1000/epsilon", None),
        ]
        paper_ids: dict[str, str] = {}
        for title, year, purpose, doi, oa_url in seeded:
            rp = client.post(
                f"/api/v1/studio/projects/{slug}/papers",
                json={
                    "title": title,
                    "authors": ["Author A"],
                    "year": year,
                    "venue": "TestConf",
                    "doi": doi,
                    "abstract": f"Abstract for {title}",
                    "source_db": "openalex",
                    "oa_pdf_url": oa_url,
                    "purpose": purpose,
                },
            )
            assert rp.status_code == 201, rp.text
            paper_ids[title] = rp.json()["paper"]["paper_id"]

        # Mark Gamma Networks as having a local PDF symlink so pdf_status=has_pdf matches it
        assert client.portal is not None

        async def _mark_gamma_pdf() -> None:
            conn = app.state.db_conn
            await conn.execute(
                "UPDATE project_papers SET symlink_path = ? WHERE project_id = ? AND paper_id = ?",
                ("literature/pdfs/gamma.pdf", pid, paper_ids["Gamma Networks"]),
            )
            await conn.commit()

        client.portal.call(_mark_gamma_pdf)

        # Pagination + unfiltered summary
        r_p1 = client.get(
            f"/api/v1/studio/projects/{slug}/papers?limit=2&offset=0&sort=title_asc&include_summary=true"
        )
        assert r_p1.status_code == 200, r_p1.text
        d1 = r_p1.json()
        assert d1["total"] == 5
        assert d1["limit"] == 2
        assert d1["offset"] == 0
        assert [p["title"] for p in d1["papers"]] == ["Alpha Transformers", "Beta Sleep Staging"]
        summary = d1["summary"]
        assert summary["total"] == 5
        assert summary["purpose_counts"]["core-cited"] == 2
        assert summary["purpose_counts"]["protocol-advisory"] == 1
        assert summary["purpose_counts"]["background"] == 1
        assert summary["purpose_counts"]["excluded"] == 1
        assert summary["pdf_counts"] == {"has_pdf": 1, "oa_available": 1, "no_pdf": 4}
        assert "doi:10.1000/gamma" in summary["saved_keys"]
        assert "title:epsilon noyear" in summary["saved_keys"]
        assert [y["year"] for y in summary["year_counts"]] == [2019, 2021, 2023, 2024]

        # Filtered query still preserves project-wide summary
        r_filt = client.get(
            f"/api/v1/studio/projects/{slug}/papers?q=Alpha&purpose=background&include_summary=true"
        )
        assert r_filt.status_code == 200
        df = r_filt.json()
        assert df["total"] == 1
        assert [p["title"] for p in df["papers"]] == ["Alpha Transformers"]
        assert df["summary"]["total"] == 5

        # Sort modes
        r_ydesc = client.get(f"/api/v1/studio/projects/{slug}/papers?sort=year_desc")
        assert [p["title"] for p in r_ydesc.json()["papers"]] == [
            "Alpha Transformers",
            "Beta Sleep Staging",
            "Gamma Networks",
            "Delta Baselines",
            "Epsilon NoYear",
        ]
        r_yasc = client.get(f"/api/v1/studio/projects/{slug}/papers?sort=year_asc")
        assert [p["title"] for p in r_yasc.json()["papers"]] == [
            "Delta Baselines",
            "Gamma Networks",
            "Beta Sleep Staging",
            "Alpha Transformers",
            "Epsilon NoYear",
        ]
        r_purp = client.get(f"/api/v1/studio/projects/{slug}/papers?sort=purpose_asc")
        assert r_purp.json()["papers"][0]["purpose"] == "core-cited"
        assert r_purp.json()["papers"][1]["purpose"] == "core-cited"
        assert r_purp.json()["papers"][2]["purpose"] == "protocol-advisory"
        assert r_purp.json()["papers"][3]["purpose"] == "background"

        # pdf_status filters
        assert [
            p["title"]
            for p in client.get(f"/api/v1/studio/projects/{slug}/papers?pdf_status=has_pdf").json()["papers"]
        ] == ["Gamma Networks"]
        assert [
            p["title"]
            for p in client.get(f"/api/v1/studio/projects/{slug}/papers?pdf_status=oa_available").json()["papers"]
        ] == ["Delta Baselines"]
        assert len(
            client.get(f"/api/v1/studio/projects/{slug}/papers?pdf_status=no_pdf").json()["papers"]
        ) == 4

        # Verify oa_available is mutually exclusive with has_pdf when extracted fulltext exists
        async def _mark_delta_fulltext() -> None:
            conn = app.state.db_conn
            await conn.execute(
                "INSERT OR REPLACE INTO paper_fulltext (paper_id, extracted_text, extracted_at) VALUES (?, ?, ?)",
                (paper_ids["Delta Baselines"], "Full text extracted content", "2027-01-01T00:00:00Z"),
            )
            await conn.commit()

        client.portal.call(_mark_delta_fulltext)
        r_excl = client.get(f"/api/v1/studio/projects/{slug}/papers?include_summary=true")
        assert r_excl.status_code == 200
        assert r_excl.json()["summary"]["pdf_counts"] == {"has_pdf": 2, "oa_available": 0, "no_pdf": 3}
        assert client.get(f"/api/v1/studio/projects/{slug}/papers?pdf_status=oa_available").json()["papers"] == []

        # include_summary=false omits summary, clamping handles limit/offset boundaries
        r_nosum = client.get(f"/api/v1/studio/projects/{slug}/papers?include_summary=false&limit=0&offset=-5")
        assert r_nosum.status_code == 200
        assert "summary" not in r_nosum.json()
        assert r_nosum.json()["limit"] == 1
        assert r_nosum.json()["offset"] == 0

        # Invalid params -> 400
        assert client.get(f"/api/v1/studio/projects/{slug}/papers?sort=invalid_col").status_code == 400
        assert client.get(f"/api/v1/studio/projects/{slug}/papers?pdf_status=bogus").status_code == 400

        # Paywall queue seeding
        rq = client.post(
            f"/api/v1/studio/projects/{slug}/paywall-queue",
            json={
                "items": [
                    {"title": "Zeta Paper", "doi": "10.2000/zeta", "priority": 2},
                    {"title": "Alpha Paywall", "doi": "10.2000/alpha", "priority": 1},
                    {"title": "Beta Paywall", "doi": "10.2000/beta", "priority": 3},
                ]
            },
        )
        assert rq.status_code == 201, rq.text
        queued = rq.json()["queued"]
        assert len(queued) == 3

        # Resolve Beta Paywall
        beta_id = next(q["id"] for q in queued if q["title"] == "Beta Paywall")
        assert (
            client.patch(
                f"/api/v1/studio/projects/{slug}/paywall-queue/{beta_id}",
                json={"status": "resolved"},
            ).status_code
            == 200
        )

        # Backwards-compatible call with no params returns all items + counts + queued_keys
        r_all = client.get(f"/api/v1/studio/projects/{slug}/paywall-queue")
        assert r_all.status_code == 200
        da = r_all.json()
        assert len(da["items"]) == 3
        assert da["total"] == 3
        assert da["counts"] == {
            "queued": 2,
            "opened": 0,
            "resolved": 1,
            "skipped": 0,
            "open": 2,
            "closed": 1,
            "all": 3,
        }
        assert "doi:10.2000/alpha" in da["queued_keys"]
        assert "doi:10.2000/beta" not in da["queued_keys"]

        # Open filter + pagination + sort + search
        r_open = client.get(
            f"/api/v1/studio/projects/{slug}/paywall-queue?status=open&sort=priority_asc&limit=1&offset=0"
        )
        assert r_open.status_code == 200
        do = r_open.json()
        assert do["total"] == 2
        assert [i["title"] for i in do["items"]] == ["Alpha Paywall"]

        r_search = client.get(f"/api/v1/studio/projects/{slug}/paywall-queue?status=all&q=zeta")
        assert r_search.status_code == 200
        assert [i["title"] for i in r_search.json()["items"]] == ["Zeta Paper"]

        r_closed = client.get(f"/api/v1/studio/projects/{slug}/paywall-queue?status=closed")
        assert r_closed.status_code == 200
        assert [i["title"] for i in r_closed.json()["items"]] == ["Beta Paywall"]

        assert client.get(f"/api/v1/studio/projects/{slug}/paywall-queue?status=bogus").status_code == 400
        assert client.get(f"/api/v1/studio/projects/{slug}/paywall-queue?sort=bogus").status_code == 400


@pytest.mark.asyncio
async def test_mcp_sse_broadcasts_and_next_hint_nudges(tmp_path: Path) -> None:
    app, cfg = _make_client(tmp_path)
    bus = _RecordingEventBus()
    async with app.router.lifespan_context(app):
        conn = app.state.db_conn
        ctx = StudioContext(
            data_dir=cfg.data_dir,
            domain_packs_dir=Path("domain_packs").resolve(),
            collision_guard=CollisionGuard(),
            attestation=AttestationService(b"0123456789abcdef0123456789abcdef"),
            base_url="http://127.0.0.1:8790",
            event_bus=bus,
        )
        ctx.db_conn = conn
        sub = build_studio_mcp_server(ctx)
        tools = {t.name: t for t in await sub.list_tools()}

        async def _call(name: str, args: dict[str, Any]) -> Any:
            res = await tools[name].run(args)
            return res.structured_content

        created = await _call("studio__create_project", {"name": "M6 SSE Study"})
        slug = created["project"]["slug"]
        pid = created["project"]["id"]
        bus.events.clear()

        await _call(
            "studio__save_paper",
            {
                "project_id": slug,
                "title": "SSE Paper One",
                "doi": "10.3000/sse1",
                "purpose": "core-cited",
            },
        )
        pw_res = await _call(
            "studio__queue_paywalled_papers",
            {
                "project_id": slug,
                "items": [{"title": "Paywalled SSE Paper", "doi": "10.3000/pw1", "priority": 1}],
            },
        )
        pw_id = pw_res["queued"][0]["id"]

        hr_res = await _call(
            "studio__request_human_action",
            {
                "project_id": slug,
                "kind": "manual_action",
                "title": "Confirm IRB Approval",
                "reason": "Needed before analysis.",
            },
        )
        hr_id = hr_res["request"]["id"]

        # Verify _next_hint includes both human request & paywall auto-sync nudges
        hint = await build_next_hint(conn, pid)
        assert hint["open_human_requests_count"] == 1
        assert hint["open_paywall_count"] == 1
        assert any("studio__resolve_human_request" in n for n in hint["nudges"])
        assert any("studio__resolve_paywalled_papers" in n for n in hint["nudges"])

        await _call(
            "studio__resolve_paywalled_papers",
            {"project_id": slug, "queue_ids": [pw_id], "status": "resolved"},
        )
        await _call(
            "studio__resolve_human_request",
            {"request_id": hr_id, "status": "fulfilled", "response_text": "Approved in chat"},
        )

        emitted_kinds = [payload.get("kind") for topic, payload in bus.events if topic == "studio.changed"]
        assert "paper_saved" in emitted_kinds
        assert emitted_kinds.count("paywall_updated") >= 2
        assert "human_request_created" in emitted_kinds
        assert "human_request_resolved" in emitted_kinds

        # Regression: HUMAN_TASK_PROTECTED & HUMAN_SIGN_OFF_REQUIRED remain enforced
        ht_res = await _call(
            "studio__update_human_ai_task",
            {"project_id": slug, "title": "Human signed form", "owner": "human", "status": "pending"},
        )
        ht_id = ht_res["task"]["id"]
        ht_block = await _call(
            "studio__update_human_ai_task",
            {"project_id": slug, "task_id": ht_id, "status": "done"},
        )
        assert ht_block["status"] == "HUMAN_TASK_PROTECTED"

        ag_res = await _call(
            "studio__request_human_action",
            {
                "project_id": slug,
                "kind": "gate_autonomy_grant",
                "title": "Allow G1-G3 autopilot",
                "reason": "Testing guard.",
            },
        )
        ag_block = await _call(
            "studio__resolve_human_request",
            {"request_id": ag_res["request"]["id"], "status": "fulfilled"},
        )
        assert ag_block["status"] == "HUMAN_SIGN_OFF_REQUIRED"
