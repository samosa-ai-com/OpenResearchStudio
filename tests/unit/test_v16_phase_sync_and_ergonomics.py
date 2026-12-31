"""Isolated-DB tests for v0.16 phase sync, drift detection, gate safety, and MCP parameter aliases.

Strictly uses `tmp_path` SQLite databases and workspaces — NEVER touches production `state.db`.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastmcp.client import Client
from fastmcp.client.transports import FastMCPTransport

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.mcp_server.studio_provider import (
    LEAD_RESEARCHER_TOOLS,
    StudioContext,
    build_studio_mcp_server,
)
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.collision_guard import CollisionGuard
from openresearchstudio.studio.memory import memory_record
from openresearchstudio.studio.paper_library import queue_paywalled_papers
from openresearchstudio.studio.projects import create_project, get_project
from openresearchstudio.studio.state_machine import (
    STAGE_ALLOWED_NEXT_ACTIONS,
    STAGES,
    build_next_hint,
    detect_phase_artifact_drift,
    get_gates,
    request_gate_review,
)


async def _setup_db(tmp_path: Path):
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    return await open_connection(db_path)


def test_advance_phase_in_all_non_terminal_stage_allowed_actions() -> None:
    non_terminal = [s for s in STAGES if s != "submission_bundle"]
    for stage in non_terminal:
        actions = STAGE_ALLOWED_NEXT_ACTIONS[stage]
        assert "advance_phase" in actions, f"Missing advance_phase in {stage}"
    assert "request_gate_review" in STAGE_ALLOWED_NEXT_ACTIONS["lit_review"]
    for stage, actions in STAGE_ALLOWED_NEXT_ACTIONS.items():
        for act in actions:
            assert act in LEAD_RESEARCHER_TOOLS, f"Unknown tool {act!r} in {stage}"


@pytest.mark.asyncio
async def test_request_gate_review_auto_syncs_phase_without_bypassing_locked_gates(
    tmp_path: Path,
) -> None:
    conn = await _setup_db(tmp_path)
    try:
        p1 = await create_project(conn, data_dir=tmp_path, name="Secure Sync Study")
        assert p1["current_phase"] == "init"

        # Requesting Gate 1 from init safely advances to gap_hypothesis
        g1 = await request_gate_review(
            conn,
            project_id=p1["id"],
            gate_key="gate_1_direction",
            summary="Lit review and hypotheses ready",
        )
        assert g1["status"] == "pending"
        p1_after = await get_project(conn, p1["id"])
        assert p1_after["current_phase"] == "gap_hypothesis"

        # Requesting Gate 3 from init while Gate 1 & 2 are still locked MUST NOT advance phase!
        p2 = await create_project(conn, data_dir=tmp_path, name="Blocked Gate Study")
        g3 = await request_gate_review(
            conn,
            project_id=p2["id"],
            gate_key="gate_3_analysis_lock",
            summary="Trying to jump ahead",
        )
        assert g3["status"] == "pending"
        p2_after = await get_project(conn, p2["id"])
        assert p2_after["current_phase"] == "init"
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_detect_phase_artifact_drift_and_hint_nudges(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Drift Study")
        root = Path(proj["root_path"])
        gates = await get_gates(conn, proj["id"])

        # Empty init project is in sync
        d0 = detect_phase_artifact_drift(root, "init", rigor_mode="standard", papers_count=0, gates=gates)
        assert d0["out_of_sync"] is False
        assert d0["detected_stage"] == "init"
        assert d0["bypassed_gates"] == []

        # Pending Gate 1 + gap_map.md -> ahead without bypassed gates
        (root / "literature" / "gap_map.md").write_text("# Gaps\n", encoding="utf-8")
        gates_p1 = [{**g, "status": "pending"} if g["gate_key"] == "gate_1_direction" else g for g in gates]
        d1 = detect_phase_artifact_drift(
            root,
            "init",
            rigor_mode="standard",
            papers_count=47,
            pending_gate="gate_1_direction",
            gates=gates_p1,
        )
        assert d1["out_of_sync"] is True
        assert d1["detected_stage"] == "gap_hypothesis"
        assert d1["bypassed_gates"] == []
        assert "47 saved papers" in d1["evidence"]

        # Direct filesystem results/ artifact with Gates 1 & 2 locked -> bypassed_gates reported
        res_dir = root / "results" / "run_001"
        res_dir.mkdir(parents=True, exist_ok=True)
        (res_dir / "out.json").write_text("{}", encoding="utf-8")
        d2 = detect_phase_artifact_drift(
            root,
            "init",
            rigor_mode="standard",
            papers_count=45,
            pending_gate=None,
            gates=gates,
        )
        assert d2["out_of_sync"] is True
        assert d2["detected_stage"] == "full_analysis"
        assert d2["bypassed_gates"] == ["gate_1_direction", "gate_2_data_prereg"]

        # build_next_hint includes phase_drift and actionable nudge
        hint = await build_next_hint(conn, proj["id"])
        assert hint["phase_drift"]["out_of_sync"] is True
        assert hint["phase_drift"]["bypassed_gates"] == ["gate_1_direction", "gate_2_data_prereg"]
        assert any("studio__request_gate_review" in n for n in hint["nudges"])
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_mcp_auto_advance_and_parameter_alias_fixes(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        ctx = StudioContext(
            data_dir=tmp_path,
            domain_packs_dir=Path(__file__).resolve().parent.parent.parent / "domain_packs",
            collision_guard=CollisionGuard(),
            attestation=AttestationService.from_data_dir(tmp_path),
            base_url="http://127.0.0.1:8790",
        )
        ctx.db_conn = conn
        mcp = build_studio_mcp_server(ctx)
        proj = await create_project(conn, data_dir=tmp_path, name="MCP Ergonomics Study")
        pid = proj["id"]

        async with Client(FastMCPTransport(mcp)) as client:
            # 1. save_paper auto-advances init -> lit_review
            r_save = await client.call_tool(
                "studio__save_paper",
                {
                    "project_id": pid,
                    "title": "Test Paper on Combinatorial Bounds",
                    "year": 2025,
                    "fetch_pdf": False,
                },
            )
            save_payload = json.loads(r_save.content[0].text)
            assert save_payload["auto_advanced_phase"] == "lit_review"
            assert (await get_project(conn, pid))["current_phase"] == "lit_review"

            # 2. write_project_file("protocol/hypotheses.md") auto-advances lit_review -> gap_hypothesis
            r_hyp = await client.call_tool(
                "studio__write_project_file",
                {
                    "project_id": pid,
                    "rel_path": "protocol/hypotheses.md",
                    "content": "# Hypotheses\n\nH1: test\n",
                },
            )
            hyp_payload = json.loads(r_hyp.content[0].text)
            assert hyp_payload["auto_advanced_phase"] == "gap_hypothesis"
            assert (await get_project(conn, pid))["current_phase"] == "gap_hypothesis"

            # 3. Writing results/foo.json while Gate 1 & 2 are locked MUST NOT auto-advance!
            r_res = await client.call_tool(
                "studio__write_project_file",
                {
                    "project_id": pid,
                    "rel_path": "results/foo.json",
                    "content": "{}",
                },
            )
            res_payload = json.loads(r_res.content[0].text)
            assert "auto_advanced_phase" not in res_payload
            assert (await get_project(conn, pid))["current_phase"] == "gap_hypothesis"

            # 4. read_artifact accepts BOTH path= and rel_path=
            r_read_alias = await client.call_tool(
                "studio__read_artifact",
                {"project_id": pid, "path": "protocol/hypotheses.md"},
            )
            assert "H1: test" in r_read_alias.content[0].text
            r_read_canon = await client.call_tool(
                "studio__read_artifact",
                {"project_id": pid, "rel_path": "protocol/hypotheses.md"},
            )
            assert "H1: test" in r_read_canon.content[0].text

            # 5. update_human_ai_task accepts status="completed" -> "done"
            r_task = await client.call_tool(
                "studio__update_human_ai_task",
                {
                    "project_id": pid,
                    "title": "Finish literature sweep",
                    "owner": "ai",
                    "status": "completed",
                },
            )
            task_payload = json.loads(r_task.content[0].text)
            assert task_payload["task"]["status"] == "done"

            # 6. project_overview exposes top-level phase_drift
            r_ov = await client.call_tool(
                "studio__project_overview",
                {"project_id": pid, "include_manifest": False},
            )
            ov_payload = json.loads(r_ov.content[0].text)
            assert ov_payload["phase_drift"]["out_of_sync"] is True
            assert ov_payload["phase_drift"]["detected_stage"] == "full_analysis"

        # 7. queue_paywalled_papers accepts label priorities & numeric priorities
        queued = await queue_paywalled_papers(
            conn,
            project_id=pid,
            items=[
                {"title": "High Prio", "doi": "10.1000/a", "priority": "high"},
                {"title": "Med Prio", "doi": "10.1000/b", "priority": "medium"},
                {"title": "Low Prio", "doi": "10.1000/c", "priority": "low"},
                {"title": "Num Prio", "doi": "10.1000/d", "priority": 1},
            ],
        )
        assert len(queued) == 4
        cur_pw = await conn.execute(
            "SELECT doi, priority FROM paywall_queue WHERE project_id = ? ORDER BY doi ASC",
            (pid,),
        )
        pw_rows = await cur_pw.fetchall()
        await cur_pw.close()
        assert [(r["doi"], r["priority"]) for r in pw_rows] == [
            ("10.1000/a", 1),
            ("10.1000/b", 2),
            ("10.1000/c", 3),
            ("10.1000/d", 1),
        ]

        # 8. memory_record normalizes aliases and lists valid categories on unknown values
        m1 = await memory_record(
            conn,
            data_dir=tmp_path,
            category="decision",
            title="Use stratified splits",
            lesson="Always group by subject.",
            project_id=pid,
        )
        assert m1["category"] == "lessons_learned"
        m2 = await memory_record(
            conn,
            data_dir=tmp_path,
            category="summary",
            title="Gate 1 summary",
            lesson="45 papers screened.",
            project_id=pid,
        )
        assert m2["category"] == "study_summaries"
        with pytest.raises(ValueError, match="lessons_learned"):
            await memory_record(
                conn,
                data_dir=tmp_path,
                category="totally_bogus",
                title="Bad",
                lesson="Nope",
                project_id=pid,
            )
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_api_projects_and_detail_include_phase_drift(tmp_path: Path) -> None:
    import httpx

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
        conn = app.state.db_conn
        proj = await create_project(conn, data_dir=tmp_path, name="API Drift Study")
        (Path(proj["root_path"]) / "results" / "metrics.json").write_text("{}", encoding="utf-8")

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            r_list = await client.get("/api/v1/studio/projects")
            assert r_list.status_code == 200
            item = next(p for p in r_list.json()["projects"] if p["id"] == proj["id"])
            assert item["phase_drift"]["out_of_sync"] is True
            assert item["phase_drift"]["detected_stage"] == "full_analysis"
            assert item["phase_drift"]["bypassed_gates"] == ["gate_1_direction", "gate_2_data_prereg"]

            r_det = await client.get(f"/api/v1/studio/projects/{proj['slug']}")
            assert r_det.status_code == 200
            body = r_det.json()
            assert body["phase_drift"]["out_of_sync"] is True
            assert body["project"]["phase_drift"]["detected_stage"] == "full_analysis"
