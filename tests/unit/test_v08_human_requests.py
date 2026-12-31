"""Unit & integration tests for v0.8 universal human-in-the-loop Action Inbox."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.auth.tokens import issue_client_token
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.repositories import (
    AccessRuleRepository,
    AgentRepository,
    ClientTokenRepository,
    MachineRepository,
    UpstreamServerRepository,
)
from openresearchstudio.studio.dataset_mining import mine_literature_datasets
from openresearchstudio.studio.diagnostics import DiagnosticsLogger
from openresearchstudio.studio.human_requests import (
    create_human_request,
    list_human_requests,
)


def _parse_sse(text: str) -> dict[str, Any]:
    for line in text.splitlines():
        if line.startswith("data: "):
            return json.loads(line[6:])
    return json.loads(text)


@pytest.mark.asyncio
async def test_human_requests_all_fulfillment_paths_and_secret_safety() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        cfg = EnvConfig.from_env(
            {
                "ORS_DATA_DIR": tmp,
                "ORS_HOST": "127.0.0.1",
                "ORS_PORT": "18796",
                "ORS_VAULT_BACKEND": "encrypted_file",
            }
        )
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            conn = app.state.db_conn
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:18796") as ac:
                pr = await ac.post("/api/v1/studio/projects", json={"name": "Inbox Test Study"})
                assert pr.status_code == 201
                proj = pr.json()["project"]
                pid = proj["id"]
                slug = proj["slug"]

                # Seed requests covering every fulfillment path
                r_ds = await ac.post(
                    "/api/v1/studio/human-requests",
                    json={
                        "project_id": slug,
                        "kind": "dataset_download",
                        "title": "Download PhysioNet Gait Dataset",
                        "reason": "Cloudflare anti-bot verification blocked automated download.",
                        "target_url": "https://physionet.org/content/gaitpdb/1.0.0/",
                        "priority": "blocking",
                    },
                )
                assert r_ds.status_code == 201
                ds_req_id = r_ds.json()["request"]["id"]
                assert "/inbox?id=" in r_ds.json()["request"]["action_url"]

                r_ds_local = await ac.post(
                    "/api/v1/studio/human-requests",
                    json={
                        "project_id": slug,
                        "kind": "dataset_download",
                        "title": "Link Local Cohort CSV",
                        "priority": "high",
                    },
                )
                ds_local_id = r_ds_local.json()["request"]["id"]

                r_pdf = await ac.post(
                    "/api/v1/studio/human-requests",
                    json={
                        "project_id": slug,
                        "kind": "paper_or_pdf",
                        "title": "Upload Paywalled Methods PDF",
                        "reason": "Journal exposes abstract only.",
                        "priority": "normal",
                    },
                )
                pdf_req_id = r_pdf.json()["request"]["id"]

                r_file = await ac.post(
                    "/api/v1/studio/human-requests",
                    json={
                        "project_id": slug,
                        "kind": "file_upload",
                        "title": "Upload IRB Protocol Doc",
                        "destination_hint": "protocol",
                        "priority": "normal",
                    },
                )
                file_req_id = r_file.json()["request"]["id"]

                r_sec = await ac.post(
                    "/api/v1/studio/human-requests",
                    json={
                        "kind": "credential_or_secret",
                        "title": "Provide Kaggle API Token",
                        "expected_artifact": "kaggle_api_token",
                        "priority": "blocking",
                    },
                )
                sec_req_id = r_sec.json()["request"]["id"]

                r_dec = await ac.post(
                    "/api/v1/studio/human-requests",
                    json={
                        "project_id": slug,
                        "kind": "decision_or_input",
                        "title": "Confirm primary evaluation metric",
                        "priority": "high",
                    },
                )
                dec_req_id = r_dec.json()["request"]["id"]

                # Ordering check: blocking first
                listing = await ac.get("/api/v1/studio/human-requests")
                assert listing.status_code == 200
                data = listing.json()
                assert data["counts"]["open"] == 6
                assert data["counts"]["blocking"] == 2
                assert data["requests"][0]["priority"] == "blocking"

                # live-status reflects attention state + open_human_requests
                ls = await ac.get("/api/v1/studio/live-status")
                assert ls.status_code == 200
                ls_data = ls.json()
                assert ls_data["state"] == "attention"
                assert len(ls_data["attention"]["open_human_requests"]) == 6

                # 1. fulfill-upload: dataset_download
                u_ds = await ac.post(
                    f"/api/v1/studio/human-requests/{ds_req_id}/fulfill-upload",
                    files={"file": ("gait.csv", b"subject_id,val\ns1,1.2\ns2,2.4\n", "text/csv")},
                    data={"privacy_tier": "public", "note": "Downloaded v1.0.0"},
                )
                assert u_ds.status_code == 200
                assert u_ds.json()["request"]["status"] == "fulfilled"
                assert u_ds.json()["request"]["response_artifact"].startswith("dataset:")

                # 2. fulfill-local: zero-copy link
                local_csv = Path(tmp) / "cohort.csv"
                local_csv.write_text("subject_id,score\ns1,0.5\n", encoding="utf-8")
                u_loc = await ac.post(
                    f"/api/v1/studio/human-requests/{ds_local_id}/fulfill-local",
                    json={"local_path": str(local_csv), "mode": "link", "privacy_tier": "deidentified"},
                )
                assert u_loc.status_code == 200
                assert u_loc.json()["request"]["status"] == "fulfilled"
                assert u_loc.json()["request"]["response_meta"]["mode"] == "link"

                # 3. fulfill-upload: paper_or_pdf
                u_pdf = await ac.post(
                    f"/api/v1/studio/human-requests/{pdf_req_id}/fulfill-upload",
                    files={"file": ("methods.pdf", b"%PDF-1.4 fake pdf bytes", "application/pdf")},
                    data={"note": "Institutional download"},
                )
                assert u_pdf.status_code == 200
                assert u_pdf.json()["request"]["status"] == "fulfilled"

                # 4. fulfill-upload: file_upload into project workspace
                u_file = await ac.post(
                    f"/api/v1/studio/human-requests/{file_req_id}/fulfill-upload",
                    files={"file": ("irb.txt", b"IRB approved 2026", "text/plain")},
                )
                assert u_file.status_code == 200
                assert u_file.json()["request"]["response_artifact"] == "protocol/irb.txt"
                assert (Path(proj["root_path"]) / "protocol" / "irb.txt").exists()

                # 5. fulfill-secret: MUST NEVER store raw secret in human_requests DB/API
                secret_val = "sk_super_secret_never_log_123456"
                u_sec = await ac.post(
                    f"/api/v1/studio/human-requests/{sec_req_id}/fulfill-secret",
                    json={
                        "secret_name": "kaggle_api_token",
                        "secret_value": secret_val,
                        "note": "Added token",
                    },
                )
                assert u_sec.status_code == 200
                assert u_sec.json()["request"]["response_artifact"] == "${secret:kaggle_api_token}"
                assert secret_val not in json.dumps(u_sec.json())
                cur = await conn.execute("SELECT response_text, response_artifact, response_meta_json FROM human_requests WHERE id = ?", (sec_req_id,))
                db_row = dict(await cur.fetchone())
                await cur.close()
                assert secret_val not in json.dumps(db_row)

                # 6. respond (text answer)
                resp_dec = await ac.post(
                    f"/api/v1/studio/human-requests/{dec_req_id}/respond",
                    json={"status": "fulfilled", "response_text": "Use subject-grouped AUROC."},
                )
                assert resp_dec.status_code == 200
                assert resp_dec.json()["request"]["status"] == "fulfilled"

                # Verify HANDOFF.md sync & build_next_hint recently_fulfilled
                handoff = (Path(proj["root_path"]) / "HANDOFF.md").read_text(encoding="utf-8")
                assert "Open Human Action Requests" in handoff

                # Test MCP role isolation & tools
                local = await MachineRepository(conn).get_by_slug("local")
                assert local is not None
                agents = {a.slug: a for a in await AgentRepository(conn).list_by_machine(local.id)}
                tok_repo = ClientTokenRepository(conn)
                tokens = {
                    role: (await issue_client_token(tok_repo, agent_id=agents[role].id, label=f"t-{role}")).plaintext
                    for role in ("lead-researcher", "data-curator", "reviewer", "advisory-qa")
                }
                await app.state.policy_engine.reload(
                    server_repo=UpstreamServerRepository(conn),
                    machine_repo=MachineRepository(conn),
                    agent_repo=AgentRepository(conn),
                    token_repo=tok_repo,
                    rule_repo=AccessRuleRepository(conn),
                )

                for role, tok in tokens.items():
                    h = {
                        "Authorization": f"Bearer {tok}",
                        "Accept": "application/json, text/event-stream",
                        "Content-Type": "application/json",
                    }
                    r_init = await ac.post(
                        f"/p/local/{role}/mcp",
                        headers=h,
                        json={
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "initialize",
                            "params": {
                                "protocolVersion": "2025-11-25",
                                "capabilities": {},
                                "clientInfo": {"name": "pytest", "version": "1"},
                            },
                        },
                    )
                    assert r_init.status_code == 200
                    assert "studio__request_human_action" in r_init.text
                    sid = r_init.headers.get("mcp-session-id")
                    if sid:
                        h["mcp-session-id"] = sid
                    r_list = await ac.post(
                        f"/p/local/{role}/mcp",
                        headers=h,
                        json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
                    )
                    names = {t["name"] for t in _parse_sse(r_list.text)["result"]["tools"]}
                    assert "studio__list_human_requests" in names
                    if role in {"lead-researcher", "data-curator"}:
                        assert "studio__request_human_action" in names
                        assert "studio__resolve_human_request" in names
                    else:
                        assert "studio__request_human_action" not in names
                        assert "studio__resolve_human_request" not in names

                # Also verify direct create_human_request / list_human_requests helper
                created = await create_human_request(
                    conn,
                    project_id=pid,
                    kind="manual_action",
                    title="Collect 5 pilot recordings",
                )
                assert created["status"] == "open"
                open_items = await list_human_requests(conn, project_id=pid, status="open")
                assert any(i["id"] == created["id"] for i in open_items)


@pytest.mark.asyncio
async def test_antibot_diagnostics_and_dataset_mining_handoff_hints() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        diag = DiagnosticsLogger(data_dir=Path(tmp))
        diag.record_mcp_call(
            mcp_method="tools/call",
            status="error",
            duration_ms=250,
            server_slug="fetch",
            tool_name="fetch__fetch",
            error_code="HTTPError",
            error_message="403 Forbidden: Cloudflare anti-bot CAPTCHA verification required",
        )
        summary = diag.get_summary()
        assert "studio__request_human_action" in summary["recent_incidents"][0]["suggested_fix"]

    async def fake_search(query: str, **_: Any) -> dict[str, Any]:
        return {
            "query": query,
            "errors": [],
            "papers": [
                {
                    "title": "ICU Benchmark on MIMIC-IV",
                    "year": 2025,
                    "doi": "10.1000/mimic.1",
                    "abstract": "Evaluated on MIMIC-IV clinical database.",
                }
            ],
        }

    mined = await mine_literature_datasets("ICU prediction", search_fn=fake_search)
    mimic = next(d for d in mined["datasets"] if d["dataset_key"] == "mimic-iv")
    assert "studio__request_human_action" in mimic["agent_handoff_hint"]
