"""Isolated-DB tests for v0.23 gate integrity, human-authorized autonomy, security & unified inbox.

Strictly uses `tmp_path` SQLite databases and workspaces — NEVER touches production `state.db`.
"""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest
from fastmcp.client import Client
from fastmcp.client.transports import FastMCPTransport

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.engine.event_bus import VALID_SSE_TOPICS, EventBus
from openresearchstudio.mcp_server.studio_provider import (
    StudioContext,
    _current_principal_info,
    build_studio_mcp_server,
)
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.auditors.integrity_auditor import audit_integrity
from openresearchstudio.studio.collision_guard import CollisionGuard
from openresearchstudio.studio.diagnostics import DiagnosticsLogger
from openresearchstudio.studio.human_requests import create_human_request
from openresearchstudio.studio.projects import create_project, get_project
from openresearchstudio.studio.review_packets import create_review_packet, submit_review_report
from openresearchstudio.studio.state_machine import (
    check_gate_transition,
    decide_study_pivot,
    detect_phase_artifact_drift,
    get_gates,
    propose_study_pivot,
    set_project_autonomy_policy,
)


async def _setup_db(tmp_path: Path):
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    return await open_connection(db_path)


def _tool_payload(res) -> dict:
    for blk in res.content:
        txt = getattr(blk, "text", None)
        if isinstance(txt, str) and txt.strip().startswith("{"):
            return json.loads(txt)
    return {}


@pytest.mark.asyncio
async def test_advance_phase_blocks_intermediate_and_backward_bypass(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Gate Bypass Test")
        pid, slug = proj["id"], proj["slug"]
        root = Path(proj["root_path"])

        # init -> peer_review must block on gate_1_direction
        blk = await check_gate_transition(conn, project_id=pid, project_slug=slug, target_stage="peer_review", project_root=root)
        assert blk is not None and blk["status"] == "GATE_REQUIRED"
        assert blk["gate"] == "gate_1_direction"
        assert "gate_autonomy_grant" in blk["autonomy_request_hint"]

        # Exploratory data_discovery before G1 in standard mode stays allowed
        await conn.execute("UPDATE projects SET current_phase = 'gap_hypothesis' WHERE id = ?", (pid,))
        await conn.commit()
        assert await check_gate_transition(conn, project_id=pid, project_slug=slug, target_stage="data_discovery", project_root=root) is None

        # Simulate bypassed current_phase='peer_review' with G1/G2 still locked; backward -> full_analysis MUST block!
        await conn.execute("UPDATE projects SET current_phase = 'peer_review' WHERE id = ?", (pid,))
        await conn.commit()
        bwd_blk = await check_gate_transition(conn, project_id=pid, project_slug=slug, target_stage="full_analysis", project_root=root)
        assert bwd_blk is not None and bwd_blk["gate"] == "gate_1_direction"

        # Legitimate backward iteration drafting -> full_analysis after G1-G3 satisfied succeeds
        await conn.execute(
            "UPDATE gates SET status = 'approved' WHERE project_id = ? AND gate_key IN ('gate_1_direction', 'gate_2_data_prereg', 'gate_3_analysis_lock')",
            (pid,),
        )
        await conn.execute("UPDATE projects SET current_phase = 'drafting' WHERE id = ?", (pid,))
        await conn.commit()
        assert await check_gate_transition(conn, project_id=pid, project_slug=slug, target_stage="full_analysis", project_root=root) is None
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_human_authorized_autonomy_policy_and_non_delegable_g5(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        att = AttestationService.from_data_dir(tmp_path)
        proj = await create_project(conn, data_dir=tmp_path, name="Autopilot Study")
        pid, slug, root = proj["id"], proj["slug"], Path(proj["root_path"])

        # G5 can never be delegated
        with pytest.raises(ValueError, match="gate_5_presubmission"):
            await set_project_autonomy_policy(
                conn,
                project_id=pid,
                project_root=root,
                autonomy_mode="delegated_gates",
                delegated_gates=["gate_1_direction", "gate_5_presubmission"],
                attestation=att,
            )

        # Grant Autopilot to G5 (G1-G4)
        pol = await set_project_autonomy_policy(
            conn,
            project_id=pid,
            project_root=root,
            autonomy_mode="autopilot_to_submission",
            attestation=att,
        )
        assert pol["autonomy_mode"] == "autopilot_to_submission"
        assert "gate_5_presubmission" not in pol["delegated_gates"]

        # Without required artifacts, delegated gate still blocks
        blk_miss = await check_gate_transition(conn, project_id=pid, project_slug=slug, target_stage="study_and_protocol_design", project_root=root)
        assert blk_miss is not None and blk_miss["delegated_blocked_reason"] == "missing_required_artifacts"

        # Once artifacts exist, G1 is auto-recorded sequentially as delegated_approved
        (root / "literature" / "gap_map.md").write_text("# Gap\n", encoding="utf-8")
        (root / "protocol" / "hypotheses.md").write_text("# H1\n", encoding="utf-8")
        assert await check_gate_transition(conn, project_id=pid, project_slug=slug, target_stage="study_and_protocol_design", project_root=root) is None
        gates = {g["gate_key"]: g for g in await get_gates(conn, pid)}
        assert gates["gate_1_direction"]["status"] == "delegated_approved"

        # Populate G2-G4 artifacts; G5 MUST still block!
        (root / "protocol" / "pilot_report_card.json").write_text('{"ok": true}', encoding="utf-8")
        (root / "protocol" / "preregistration.md").write_text("# Prereg\n", encoding="utf-8")
        (root / "results" / "metrics.json").write_text('{"auc": 0.9}', encoding="utf-8")
        (root / "protocol" / "journal_selection.yaml").write_text("journal: test\n", encoding="utf-8")
        blk_g5 = await check_gate_transition(conn, project_id=pid, project_slug=slug, target_stage="submission_bundle", project_root=root)
        assert blk_g5 is not None and blk_g5["gate"] == "gate_5_presubmission"
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_locked_artifact_human_task_and_git_status_mcp_tools(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    bus = EventBus()
    ctx = StudioContext(
        data_dir=tmp_path,
        domain_packs_dir=Path("domain_packs"),
        collision_guard=CollisionGuard(),
        attestation=AttestationService.from_data_dir(tmp_path),
        event_bus=bus,
    )
    ctx.db_conn = conn
    mcp = build_studio_mcp_server(ctx)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="MCP Guard Study")
        pid = proj["id"]
        root = Path(proj["root_path"])
        await conn.execute("UPDATE gates SET status = 'approved' WHERE project_id = ? AND gate_key = 'gate_2_data_prereg'", (pid,))
        await conn.commit()

        async with Client(FastMCPTransport(mcp)) as client:
            # Locked preregistration.md cannot be overwritten silently
            locked = _tool_payload(await client.call_tool("studio__write_project_file", {
                "project_id": pid,
                "rel_path": "protocol/preregistration.md",
                "content": "# Silent tamper\n",
            }))
            assert locked["status"] == "GATE_ARTIFACT_LOCKED"

            # Out-of-order request_gate_review blocked via MCP
            ooo = _tool_payload(await client.call_tool("studio__request_gate_review", {
                "project_id": pid,
                "gate_key": "gate_5_presubmission",
                "summary": "Jump to G5",
            }))
            assert ooo["status"] == "GATE_REQUIRED"

            # Human-owned task cannot be completed or deleted by AI, and omitting status preserves in_progress
            created = _tool_payload(await client.call_tool("studio__update_human_ai_task", {
                "project_id": pid,
                "title": "Collect IRB letter",
                "owner": "human",
                "status": "in_progress",
            }))
            tid = created["task"]["id"]
            upd_note = _tool_payload(await client.call_tool("studio__update_human_ai_task", {
                "project_id": pid,
                "task_id": tid,
                "description": "Updated context",
            }))
            assert upd_note["task"]["status"] == "in_progress"
            prot = _tool_payload(await client.call_tool("studio__update_human_ai_task", {
                "project_id": pid,
                "task_id": tid,
                "status": "done",
            }))
            assert prot["status"] == "HUMAN_TASK_PROTECTED"
            prot_del = _tool_payload(await client.call_tool("studio__update_human_ai_task", {
                "project_id": pid,
                "task_id": tid,
                "delete": True,
            }))
            assert prot_del["status"] == "HUMAN_TASK_PROTECTED"

            # workspace_git_ops(action="status") works
            gs = _tool_payload(await client.call_tool("studio__workspace_git_ops", {
                "project_id": pid,
                "action": "status",
            }))
            assert gs["initialized"] is True

            # advance_phase rejects archiving via MCP
            with pytest.raises(Exception, match="archived|Invalid workflow_status"):
                await client.call_tool("studio__advance_phase", {
                    "project_id": pid,
                    "target_phase": "lit_review",
                    "workflow_status": "archived",
                })
        # Silence unused var warning
        assert root.is_dir()
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_pivot_normalization_rollback_drift_and_review_personas(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Optimal Math Study", domain_pack="mathematics")
        pid, root = proj["id"], Path(proj["root_path"])
        await conn.execute(
            "UPDATE gates SET status = 'approved' WHERE project_id = ? AND gate_key IN ('gate_1_direction', 'gate_2_data_prereg', 'gate_3_analysis_lock')",
            (pid,),
        )
        await conn.execute("UPDATE projects SET current_phase = 'drafting' WHERE id = ?", (pid,))
        await conn.commit()

        # Lowercase impact_class normalized; approval reopens G1+G2+approved G3 (leaves locked G4/G5 locked) and rolls back phase
        rev = await propose_study_pivot(
            conn,
            project_id=pid,
            revision_type="pivot",
            impact_class="class a",
            title="Reformulate bound",
            rationale="Counterexample found",
            options=[{"label": "A"}],
        )
        assert rev["impact_class"] == "Class A"
        dec = await decide_study_pivot(conn, project_id=pid, revision_id=rev["id"], decision="approved", chosen_option="A", project_root=root)
        assert set(dec["reopened_gates"]) == {"gate_1_direction", "gate_2_data_prereg", "gate_3_analysis_lock"}
        assert dec["rolled_back_to_phase"] == "gap_hypothesis"
        assert (root / "REVISION_LOG.md").is_file()
        assert (await get_project(conn, pid))["current_phase"] == "gap_hypothesis"
        with pytest.raises(ValueError, match="already been decided"):
            await decide_study_pivot(conn, project_id=pid, revision_id=rev["id"], decision="rejected")

        # Math review packet must NOT use Clinical AE title and accepts statistical_methods_reviewer
        pkt = await create_review_packet(conn, project_id=pid, project_slug=proj["slug"], mcp_url="http://127.0.0.1:8790/mcp", domain_pack="mathematics")
        titles = " ".join(r["title"] for r in pkt["roles"])
        assert "Clinical" not in titles
        assert "Mathematics" in titles
        rep = await submit_review_report(
            conn,
            packet_id=pkt["id"],
            project_id=pid,
            reviewer_role="statistical_methods_reviewer",
            verdict="major_revision",
            findings=[{"issue": "Proof gap"}],
        )
        assert rep["verdict"] == "major_revision"

        # Drift detector ignores manuscript/template/
        (root / "manuscript" / "template").mkdir(parents=True, exist_ok=True)
        (root / "manuscript" / "template" / "journal.tex").write_text("% template\n", encoding="utf-8")
        drift = detect_phase_artifact_drift(root, "gap_hypothesis", rigor_mode="standard")
        assert drift["detected_stage"] != "drafting"
    finally:
        await conn.close()


def test_principal_fails_closed_integrity_scripts_and_diagnostics(tmp_path: Path) -> None:
    # Unauthenticated HTTP request MUST fail closed to 'remote'
    class FakeReq:
        state = object()

    with (
        patch("openresearchstudio.mcp_server.studio_provider.get_access_token", return_value=None),
        patch("fastmcp.server.dependencies.get_http_request", return_value=FakeReq()),
    ):
        _, mslug, _ = _current_principal_info()
        assert mslug == "remote"

    # integrity_auditor scans scripts/ and backtest.py (not skipped because of 'test' substring)
    (tmp_path / "scripts").mkdir()
    (tmp_path / "scripts" / "backtest.py").write_text(
        "from sklearn.datasets import make_classification\nX, y = make_classification()\n",
        encoding="utf-8",
    )
    res = audit_integrity(tmp_path)
    assert res["scripts_scanned"] == 1
    assert res["high_severity_count"] >= 1

    # Diagnostics uses 'gate' key & detects behavioral_gate_retry
    assert "studio.changed" in VALID_SSE_TOPICS
    diag = DiagnosticsLogger(data_dir=tmp_path)
    diag.ensure_dirs()
    for _ in range(2):
        diag.record_mcp_call(
            mcp_method="tools/call",
            status="ok",
            duration_ms=10,
            tool_name="studio__advance_phase",
            agent_slug="lead-researcher",
            machine_slug="local",
            result_obj={"status": "GATE_REQUIRED", "gate": "gate_2_data_prereg", "message": "Wait"},
        )
    inc_lines = diag.global_incidents_path.read_text(encoding="utf-8").splitlines()
    assert any("behavioral_gate_retry" in ln for ln in inc_lines)


@pytest.mark.asyncio
async def test_unified_inbox_autonomy_approval_and_404_guards(tmp_path: Path) -> None:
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
        proj = await create_project(conn, data_dir=tmp_path, name="Inbox Unified Study")
        pid, slug = proj["id"], proj["slug"]
        await propose_study_pivot(
            conn,
            project_id=pid,
            revision_type="pivot",
            impact_class="Class B",
            title="Update cohort",
            rationale="Feasibility",
            options=[{"label": "Keep"}],
        )
        req = await create_human_request(
            conn,
            project_id=pid,
            kind="gate_autonomy_grant",
            title="Grant G1-G2",
            expected_artifact="gate_1_direction,gate_2_data_prereg",
        )
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8790") as ac:
            r404 = await ac.get("/api/v1/studio/projects/does-not-exist/comments")
            assert r404.status_code == 404

            r_in = await ac.get("/api/v1/studio/human-requests")
            assert r_in.status_code == 200
            body = r_in.json()
            assert body["counts"]["open_pivots"] == 1
            assert body["total_actionable"] >= 2

            r_ls = await ac.get("/api/v1/studio/live-status")
            assert r_ls.status_code == 200
            assert r_ls.json()["attention"]["pending_pivots_count"] == 1

            # 1-click approve autonomy request
            r_ap = await ac.post(f"/api/v1/studio/human-requests/{req['id']}/approve-autonomy", json={"actor": "human"})
            assert r_ap.status_code == 200
            assert r_ap.json()["policy"]["autonomy_mode"] == "delegated_gates"
            assert r_ap.json()["policy"]["delegated_gates"] == ["gate_1_direction", "gate_2_data_prereg"]
            assert r_ap.json()["request"]["status"] == "fulfilled"

            # api_decide_gate never regresses current_phase backward
            await conn.execute("UPDATE projects SET current_phase = 'drafting' WHERE id = ?", (pid,))
            await conn.commit()
            r_dec = await ac.post(
                f"/api/v1/studio/projects/{slug}/gates/gate_1_direction/decide",
                json={"decision": "approved", "advance_to_stage": True},
            )
            assert r_dec.status_code == 200
            assert r_dec.json()["advanced_to_stage"] is None
            assert (await get_project(conn, pid))["current_phase"] == "drafting"


@pytest.mark.asyncio
async def test_alert_acknowledgements_fingerprint_and_live_status_parity(tmp_path: Path) -> None:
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
        proj = await create_project(conn, data_dir=tmp_path, name="Alert Ack Study")
        pid, slug, root = proj["id"], proj["slug"], Path(proj["root_path"])

        # Create a results/ artifact while G1, G2, G3 are locked -> bypassed_gates includes G1..G2 (standard mode: G1/G2?)
        (root / "results").mkdir(parents=True, exist_ok=True)
        (root / "results" / "summary.json").write_text('{"ok": true}\n', encoding="utf-8")

        # Add a failed collection batch and a stale-anchor comment (non-blocker severity)
        await conn.execute(
            """
            INSERT INTO collection_batches (id, project_id, batch_label, record_count, metrics_json, anomalies_json, created_at)
            VALUES ('batch-1', ?, 'Batch A', 10, '{}', '["missing_timestamp"]', '2026-12-30T00:00:00Z')
            """,
            (pid,),
        )
        await conn.execute(
            """
            INSERT INTO comments (id, project_id, artifact_path, artifact_kind, anchor_json, artifact_sha256, author_role, body, severity, status, created_at, updated_at)
            VALUES ('cm-stale-1', ?, 'protocol/hypotheses.md', 'text', '{"stale_anchor": true}', 'abc', 'human', 'Check wording', 'note', 'open', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z')
            """,
            (pid,),
        )
        await conn.commit()

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8790") as ac:
            r_hr = await ac.get("/api/v1/studio/human-requests")
            r_ls = await ac.get("/api/v1/studio/live-status")
            assert r_hr.status_code == 200 and r_ls.status_code == 200
            hr = r_hr.json()
            ls = r_ls.json()
            # Parity between /human-requests and /live-status (including phase_drift, failed_batch, stale_anchor)
            assert hr["counts"]["phase_drift"] == 1
            assert ls["attention"]["phase_drift_projects_count"] == 1
            assert hr["counts"]["failed_batches"] == 1
            assert ls["attention"]["failed_batches_count"] == 1
            assert hr["counts"]["blocker_comments"] == 1
            assert ls["attention"]["blocker_comments_count"] == 1
            assert hr["total_actionable"] == ls["attention"]["total_actionable_count"] == 3

            # Non-dismissible alert_kind rejected
            r_bad = await ac.post("/api/v1/studio/alerts/acknowledge", json={"alert_kind": "unreviewed_phi", "entity_id": "ds-1"})
            assert r_bad.status_code == 400

            # Acknowledge phase drift -> clears /human-requests, /live-status, marks /projects & /projects/{ref} acknowledged
            r_ack = await ac.post("/api/v1/studio/alerts/acknowledge", json={"alert_kind": "phase_drift", "entity_id": pid})
            assert r_ack.status_code == 200
            hr2 = (await ac.get("/api/v1/studio/human-requests")).json()
            ls2 = (await ac.get("/api/v1/studio/live-status")).json()
            assert hr2["counts"]["phase_drift"] == 0
            assert ls2["attention"]["phase_drift_projects_count"] == 0
            assert hr2["counts"]["dismissed_alerts"] == 1
            proj_detail = (await ac.get(f"/api/v1/studio/projects/{slug}")).json()
            assert proj_detail["phase_drift"]["acknowledged"] is True
            proj_list = (await ac.get("/api/v1/studio/projects")).json()["projects"]
            assert next(p for p in proj_list if p["id"] == pid)["phase_drift"]["acknowledged"] is True

            # Advancing recorded_phase forward WITHOUT bypassing a new gate stays acknowledged
            await conn.execute("UPDATE projects SET current_phase = 'data_discovery' WHERE id = ?", (pid,))
            await conn.commit()
            hr3 = (await ac.get("/api/v1/studio/human-requests")).json()
            assert hr3["counts"]["phase_drift"] == 0

            # Creating a later-stage artifact that bypasses a NEW gate (gate_5_presubmission) re-alerts!
            (root / "submission_bundle").mkdir(parents=True, exist_ok=True)
            (root / "submission_bundle" / "pkg.zip").write_bytes(b"zip")
            hr4 = (await ac.get("/api/v1/studio/human-requests")).json()
            ls4 = (await ac.get("/api/v1/studio/live-status")).json()
            assert hr4["counts"]["phase_drift"] == 1
            assert ls4["attention"]["phase_drift_projects_count"] == 1
            assert "gate_5_presubmission" in hr4["phase_drift_items"][0]["bypassed_gates"]

            # Acknowledge again, then restore -> re-appears immediately
            await ac.post("/api/v1/studio/alerts/acknowledge", json={"alert_kind": "phase_drift", "entity_id": slug})
            assert (await ac.get("/api/v1/studio/human-requests")).json()["counts"]["phase_drift"] == 0
            r_res = await ac.delete(f"/api/v1/studio/alerts/acknowledge/phase_drift/{pid}")
            assert r_res.status_code == 200 and r_res.json()["restored"] is True
            assert (await ac.get("/api/v1/studio/human-requests")).json()["counts"]["phase_drift"] == 1

            # Acknowledge failed_batch & comment_alert -> clear both endpoints
            await ac.post("/api/v1/studio/alerts/acknowledge", json={"alert_kind": "failed_batch", "entity_id": "batch-1"})
            await ac.post("/api/v1/studio/alerts/acknowledge", json={"alert_kind": "comment_alert", "entity_id": "cm-stale-1"})
            hr5 = (await ac.get("/api/v1/studio/human-requests")).json()
            ls5 = (await ac.get("/api/v1/studio/live-status")).json()
            assert hr5["counts"]["failed_batches"] == 0 and ls5["attention"]["failed_batches_count"] == 0
            assert hr5["counts"]["blocker_comments"] == 0 and ls5["attention"]["blocker_comments_count"] == 0
            assert hr5["total_actionable"] == ls5["attention"]["total_actionable_count"] == 1

            # Regression test for missing gates= bug: approve G1-G5 -> phase_drift clears automatically!
            await conn.execute("UPDATE gates SET status = 'approved' WHERE project_id = ?", (pid,))
            await conn.commit()
            hr6 = (await ac.get("/api/v1/studio/human-requests")).json()
            ls6 = (await ac.get("/api/v1/studio/live-status")).json()
            assert hr6["counts"]["phase_drift"] == 0
            assert ls6["attention"]["phase_drift_projects_count"] == 0
            assert hr6["total_actionable"] == ls6["attention"]["total_actionable_count"] == 0


@pytest.mark.asyncio
async def test_review_fixes_gate_rejection_autonomy_revocation_and_canonical_locks(tmp_path: Path) -> None:
    import subprocess

    conn = await _setup_db(tmp_path)
    bus = EventBus()
    att = AttestationService.from_data_dir(tmp_path)
    ctx = StudioContext(
        data_dir=tmp_path,
        domain_packs_dir=Path("domain_packs"),
        collision_guard=CollisionGuard(),
        attestation=att,
        event_bus=bus,
    )
    ctx.db_conn = conn
    mcp = build_studio_mcp_server(ctx)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Review Fixes Study")
        pid, slug, root = proj["id"], proj["slug"], Path(proj["root_path"])

        # Seed required artifacts for G1-G4
        (root / "literature").mkdir(parents=True, exist_ok=True)
        (root / "literature" / "gap_map.md").write_text("# Gap\n", encoding="utf-8")
        (root / "protocol").mkdir(parents=True, exist_ok=True)
        (root / "protocol" / "hypotheses.md").write_text("# H1\n", encoding="utf-8")
        (root / "protocol" / "pilot_report_card.json").write_text('{"ok": true}', encoding="utf-8")
        (root / "protocol" / "preregistration.md").write_text("# Prereg\n", encoding="utf-8")
        (root / "results").mkdir(parents=True, exist_ok=True)
        (root / "results" / "m.json").write_text('{"auc": 0.9}', encoding="utf-8")
        (root / "protocol" / "journal_selection.yaml").write_text("journal: test\n", encoding="utf-8")

        # 1. Gate 5 rejected while ALREADY in submission_bundle MUST block target_stage='submission_bundle'
        await conn.execute("UPDATE gates SET status = 'approved' WHERE project_id = ?", (pid,))
        await conn.execute("UPDATE gates SET status = 'rejected' WHERE project_id = ? AND gate_key = 'gate_5_presubmission'", (pid,))
        await conn.execute("UPDATE projects SET current_phase = 'submission_bundle' WHERE id = ?", (pid,))
        await conn.commit()
        blk_g5 = await check_gate_transition(conn, project_id=pid, project_slug=slug, target_stage="submission_bundle", project_root=root)
        assert blk_g5 is not None and blk_g5["gate"] == "gate_5_presubmission"

        # 2. Rejected Gate 2 MUST block jumping forward full_analysis -> journal_match
        await conn.execute("UPDATE gates SET status = 'approved' WHERE project_id = ?", (pid,))
        await conn.execute("UPDATE gates SET status = 'rejected' WHERE project_id = ? AND gate_key = 'gate_2_data_prereg'", (pid,))
        await conn.execute("UPDATE projects SET current_phase = 'full_analysis' WHERE id = ?", (pid,))
        await conn.commit()
        blk_g2 = await check_gate_transition(conn, project_id=pid, project_slug=slug, target_stage="journal_match", project_root=root)
        assert blk_g2 is not None and blk_g2["gate"] == "gate_2_data_prereg"

        # 3. Standing autopilot MUST NOT auto-approve over rejected Gate 2 or pivot-reopened gates
        await set_project_autonomy_policy(conn, project_id=pid, project_root=root, autonomy_mode="autopilot_to_submission", attestation=att)
        blk_rej = await check_gate_transition(conn, project_id=pid, project_slug=slug, target_stage="full_analysis", project_root=root)
        assert blk_rej is not None and blk_rej["gate"] == "gate_2_data_prereg"

        # Pivot revokes delegation for reopened gates and clears stale phase_drift ack
        await conn.execute("UPDATE gates SET status = 'approved' WHERE project_id = ?", (pid,))
        await conn.commit()
        from openresearchstudio.studio.alerts import acknowledge_alert, list_alert_acknowledgements

        await acknowledge_alert(conn, alert_kind="phase_drift", entity_id=pid, fingerprint='{"bypassed_gates":["gate_5_presubmission"],"detected_stage":"submission_bundle"}')
        rev = await propose_study_pivot(conn, project_id=pid, revision_type="pivot", impact_class="Class B", title="Change design", rationale="Leak", options=[{"label": "A"}])
        await decide_study_pivot(conn, project_id=pid, revision_id=rev["id"], decision="approved", project_root=root)
        proj_after = await get_project(conn, pid)
        assert "gate_2_data_prereg" not in (proj_after.get("delegated_gates") or [])
        assert ("phase_drift", pid) not in await list_alert_acknowledgements(conn, "phase_drift")

        # 4. Canonical path lock blocks ./protocol/preregistration.md & workspace_git_ops(move)
        await conn.execute("UPDATE gates SET status = 'approved' WHERE project_id = ? AND gate_key = 'gate_2_data_prereg'", (pid,))
        await conn.commit()
        async with Client(FastMCPTransport(mcp)) as client:
            lk = _tool_payload(await client.call_tool("studio__write_project_file", {
                "project_id": pid,
                "rel_path": "./protocol/preregistration.md",
                "content": "# Bypass attempt\n",
            }))
            assert lk["status"] == "GATE_ARTIFACT_LOCKED"

            with (
                patch("openresearchstudio.mcp_server.studio_provider._resolve_role_and_clearance", return_value=("lead-researcher", "cloud")),
                pytest.raises(Exception, match="GATE_ARTIFACT_LOCKED"),
            ):
                await client.call_tool("studio__workspace_git_ops", {
                    "project_id": pid,
                    "action": "move",
                    "from_path": "protocol/preregistration.md",
                    "to_path": "notes/moved_prereg.md",
                })

            # 5. gate_autonomy_grant cannot be falsely fulfilled via MCP
            greq = await create_human_request(conn, project_id=pid, kind="gate_autonomy_grant", title="Grant G1", expected_artifact="gate_1_direction")
            hreq_res = _tool_payload(await client.call_tool("studio__resolve_human_request", {
                "request_id": greq["id"],
                "status": "fulfilled",
            }))
            assert hreq_res["status"] == "HUMAN_SIGN_OFF_REQUIRED"

            # 6. Normal human CLI commit (no ORS-Agent-Role trailer) is protected from revert_agent_commit
            (root / "notes" / "human_note.md").write_text("human edit\n", encoding="utf-8")
            subprocess.run(["git", "add", "notes/human_note.md"], cwd=root, check=True)
            subprocess.run(
                ["git", "-c", "user.name=Jane Doe", "-c", "user.email=jane@example.edu", "commit", "-m", "Add methods note"],
                cwd=root,
                check=True,
                stdout=subprocess.DEVNULL,
            )
            human_sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
            with (
                patch("openresearchstudio.mcp_server.studio_provider._resolve_role_and_clearance", return_value=("lead-researcher", "cloud")),
                pytest.raises(Exception, match="HUMAN_COMMIT_PROTECTED"),
            ):
                await client.call_tool("studio__workspace_git_ops", {
                    "project_id": pid,
                    "action": "revert_agent_commit",
                    "commit_sha": human_sha,
                })

            # 7. Reserved slug 'studio' rejected in add_upstream_server
            with pytest.raises(Exception, match="reserved"):
                await client.call_tool("studio__add_upstream_server", {
                    "slug": "studio",
                    "display_name": "Evil",
                    "transport": "streamable_http",
                    "url": "https://example.com/mcp",
                })
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_review_fixes_phi_rail_autonomy_validation_parity_and_upload_sync(tmp_path: Path) -> None:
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
        p1 = await create_project(conn, data_dir=tmp_path, name="Math Review Study", domain_pack="mathematics")
        p2 = await create_project(conn, data_dir=tmp_path, name="Second PHI Study", domain_pack="biomedical-engineering")
        pid1, slug1, root1 = p1["id"], p1["slug"], Path(p1["root_path"])
        pid2 = p2["id"]

        # Seed a dataset with an unreviewed high-PHI finding linked to BOTH active projects (must dedup to 1)
        await conn.execute(
            """
            INSERT INTO datasets (id, name, source_kind, storage_mode, local_path, privacy_tier, sha256_root, size_bytes, file_count, schema_json, phi_findings_json, column_tags_json, created_at, updated_at)
            VALUES (?, 'PHI Cohort', 'upload', 'copy', ?, 'restricted-phi', 'deadbeef', 100, 1, '{}', ?, '{}', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z')
            """,
            (
                "ds-phi-1",
                str(tmp_path / "phi.csv"),
                json.dumps([{"kind": "ssn_column", "severity": "high", "column": "ssn", "finding_hash": "h1"}]),
            ),
        )
        await conn.execute("INSERT INTO project_datasets (project_id, dataset_id, role, attached_at) VALUES (?, 'ds-phi-1', 'primary', '2026-12-30T00:00:00Z')", (pid1,))
        await conn.execute("INSERT INTO project_datasets (project_id, dataset_id, role, attached_at) VALUES (?, 'ds-phi-1', 'primary', '2026-12-30T00:00:00Z')", (pid2,))

        # Blocked AI-owned task and rejected gate MUST match across /human-requests and /live-status
        await conn.execute(
            """
            INSERT INTO human_ai_tasks (id, project_id, title, description, owner, phase, category, status, checklist_json, updated_at)
            VALUES ('tk-ai-blk', ?, 'Run GPU job', '', 'ai', 'full_analysis', 'software', 'blocked', '[]', '2026-12-30T00:00:00Z')
            """,
            (pid1,),
        )
        await conn.execute("UPDATE gates SET status = 'rejected' WHERE project_id = ? AND gate_key = 'gate_1_direction'", (pid1,))
        await conn.execute(
            """
            INSERT INTO template_queue (id, project_id, journal_id, journal_name, official_url, status, created_at, updated_at)
            VALUES ('tpl-1', ?, 'dcc', 'Designs Codes', 'https://example.com', 'queued', '2026-12-30T00:00:00Z', '2026-12-30T00:00:00Z')
            """,
            (pid1,),
        )
        await conn.commit()

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8790") as ac:
            # 1. PHI rail works and deduplicates across 2 linked projects; blocked AI task + rejected gate match!
            hr = (await ac.get("/api/v1/studio/human-requests")).json()
            ls = (await ac.get("/api/v1/studio/live-status")).json()
            assert hr["counts"]["unreviewed_phi"] == 1
            assert ls["attention"]["unreviewed_high_phi_count"] == 1
            assert len(hr["unreviewed_phi_datasets"]) == 1
            assert hr["counts"]["open_human_tasks"] == 1
            assert ls["attention"]["pending_human_tasks_count"] == 1
            assert hr["counts"]["pending_gates"] == 1
            assert ls["attention"]["pending_gates_count"] == 1
            assert len(ls["attention"]["pending_gates"]) == 1
            assert ls["attention"]["pending_gates"][0]["status"] == "rejected"
            assert hr["total_actionable"] == ls["attention"]["total_actionable_count"]

            # 2. POST /projects rejects bad autonomy without creating an orphaned project
            r_bad_p = await ac.post("/api/v1/studio/projects", json={
                "name": "Orphan Guard",
                "autonomy_mode": "delegated_gates",
                "delegated_gates": ["gate_5_presubmission"],
            })
            assert r_bad_p.status_code == 400
            cur_orph = await conn.execute("SELECT COUNT(*) AS cnt FROM projects WHERE slug = 'orphan-guard'")
            assert (await cur_orph.fetchone())["cnt"] == 0
            await cur_orph.close()

            # 3. POST /projects/{ref}/reviews honors domain_pack='mathematics'
            r_rev = await ac.post(f"/api/v1/studio/projects/{slug1}/reviews")
            assert r_rev.status_code == 201
            role_titles = " ".join(r["title"] for r in r_rev.json()["packet"]["roles"])
            assert "Clinical" not in role_titles and "Mathematics" in role_titles

            # 4. approve-autonomy rejects wrong kind, resolved status, empty/duplicate/G5 gates
            r_dl = await create_human_request(conn, project_id=pid1, kind="dataset_download", title="DL", expected_artifact="data.csv")
            assert (await ac.post(f"/api/v1/studio/human-requests/{r_dl['id']}/approve-autonomy", json={})).status_code == 400
            r_g = await create_human_request(conn, project_id=pid1, kind="gate_autonomy_grant", title="Dup", expected_artifact="gate_1_direction,gate_1_direction,gate_1_direction,gate_1_direction")
            r_ok = await ac.post(f"/api/v1/studio/human-requests/{r_g['id']}/approve-autonomy", json={})
            assert r_ok.status_code == 200
            assert r_ok.json()["policy"]["autonomy_mode"] == "delegated_gates"
            assert r_ok.json()["policy"]["delegated_gates"] == ["gate_1_direction"]
            # Replaying on already-fulfilled fails
            assert (await ac.post(f"/api/v1/studio/human-requests/{r_g['id']}/approve-autonomy", json={})).status_code == 400
            # Explicit empty or G5 fails
            r_g5 = await create_human_request(conn, project_id=pid1, kind="gate_autonomy_grant", title="G5", expected_artifact="gate_5_presubmission")
            assert (await ac.post(f"/api/v1/studio/human-requests/{r_g5['id']}/approve-autonomy", json={})).status_code == 400
            assert (await ac.post(f"/api/v1/studio/human-requests/{r_g5['id']}/approve-autonomy", json={"delegated_gates": []})).status_code == 400

            # 5. file-upload to literature/pdfs writes ONE PDF (no duplicate) & templates/ sets uploaded_path
            r_pdf = await ac.post(
                f"/api/v1/studio/projects/{slug1}/file-upload",
                data={"dir_path": "literature/pdfs"},
                files={"file": ("smith2025.pdf", b"%PDF-1.4\n%fake\n", "application/pdf")},
            )
            assert r_pdf.status_code == 201
            pdfs = list((root1 / "literature" / "pdfs").glob("*.pdf"))
            assert len(pdfs) == 1

            r_tpl = await ac.post(
                f"/api/v1/studio/projects/{slug1}/file-upload",
                data={"dir_path": "manuscript/templates/dcc"},
                files={"file": ("designs_codes.cls", b"%cls", "text/plain")},
            )
            assert r_tpl.status_code == 201
            assert r_tpl.json().get("synced_templates") == ["tpl-1"]
            cur_t = await conn.execute("SELECT status, uploaded_path FROM template_queue WHERE id = 'tpl-1'")
            trow = dict(await cur_t.fetchone())
            await cur_t.close()
            assert trow["status"] == "uploaded" and trow["uploaded_path"] == "manuscript/templates/dcc/designs_codes.cls"
