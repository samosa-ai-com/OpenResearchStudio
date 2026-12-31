"""Unit & integration tests for v0.9 visual briefs, gate review packets & skill."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from typing import Any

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
from openresearchstudio.studio.journals import export_submission_bundle
from openresearchstudio.studio.projects import create_project, get_project
from openresearchstudio.studio.skill_librarian import skills_load, skills_search, sync_skill_catalog


def _parse_sse(text: str) -> dict[str, Any]:
    for line in text.splitlines():
        if line.startswith("data: "):
            return json.loads(line[6:])
    return json.loads(text)


async def test_v09_visual_briefs_gate_packets_and_zero_new_tools() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        cfg = EnvConfig.from_env(
            {"ORS_DATA_DIR": tmp, "ORS_HOST": "127.0.0.1", "ORS_PORT": "18797"}
        )
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            conn = app.state.db_conn

            # 1. Migration 0006 applied (gates.brief_path column exists)
            cur = await conn.execute("PRAGMA table_info(gates)")
            cols = {r[1] for r in await cur.fetchall()}
            await cur.close()
            assert "brief_path" in cols

            # 2. Scaffolded project includes briefs/ subdirectory
            proj = await create_project(
                conn,
                data_dir=Path(tmp),
                name="Visual Brief Demo",
                description="Testing v0.9 visual artifacts",
                slug="visual-brief-demo",
            )
            root = Path(proj["root_path"])
            assert (root / "briefs").is_dir()

            # Create briefs, required artifacts, and a figure
            (root / "briefs" / "gate_1_lit_map.html").write_text(
                "<html><head><title>Lit Map</title></head><body><h1>PRISMA</h1></body></html>",
                encoding="utf-8",
            )
            (root / "briefs" / "notes.md").write_text("# Notes\n\n$$E=mc^2$$\n", encoding="utf-8")
            (root / "literature" / "gap_map.md").write_text("# Gap Map\n", encoding="utf-8")
            (root / "protocol" / "pilot_report_card.json").write_text(
                json.dumps({"verdict": "GO", "feasibility_score": 92, "checks": []}),
                encoding="utf-8",
            )
            (root / "results" / "metrics.json").write_text(
                json.dumps({"auc": 0.91, "f1": 0.84}),
                encoding="utf-8",
            )
            (root / "figures" / "roc.png").write_bytes(b"\x89PNG\r\n\x1a\n")

            # Add paper + paywall item for Gate 1 live snapshot
            async with AsyncClient(
                transport=ASGITransport(app=app),
                base_url="http://127.0.0.1:18797",
            ) as ac:
                r_paper = await ac.post(
                    f"/api/v1/studio/projects/{proj['slug']}/papers",
                    json={
                        "title": "Biomedical Voice Modeling",
                        "year": 2025,
                        "purpose": "core-cited",
                    },
                )
                assert r_paper.status_code == 201

                # 3. Call MCP studio__request_gate_review with brief_path; verify brief_url & tool count
                local = await MachineRepository(conn).get_by_slug("local")
                assert local is not None
                agents = {a.slug: a for a in await AgentRepository(conn).list_by_machine(local.id)}
                tok_repo = ClientTokenRepository(conn)
                lead_tok = (
                    await issue_client_token(
                        tok_repo, agent_id=agents["lead-researcher"].id, label="lead"
                    )
                ).plaintext
                await app.state.policy_engine.reload(
                    server_repo=UpstreamServerRepository(conn),
                    machine_repo=MachineRepository(conn),
                    agent_repo=AgentRepository(conn),
                    token_repo=tok_repo,
                    rule_repo=AccessRuleRepository(conn),
                )

                headers = {
                    "Authorization": f"Bearer {lead_tok}",
                    "Accept": "application/json, text/event-stream",
                    "Content-Type": "application/json",
                }
                r_init = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=headers,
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
                assert "visual-brief" in r_init.text.lower() or "briefs/" in r_init.text
                sid = r_init.headers.get("mcp-session-id")
                if sid:
                    headers["mcp-session-id"] = sid

                r_tools = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=headers,
                    json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
                )
                tool_names = [
                    t["name"]
                    for t in _parse_sse(r_tools.text)["result"]["tools"]
                    if t["name"].startswith("studio__")
                ]
                # Zero new MCP tools added in v0.9 (same 58 lead-researcher studio__* tools as v0.8)
                assert "studio__request_gate_review" in tool_names
                assert not any("visual_brief" in n for n in tool_names)

                r_call = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=headers,
                    json={
                        "jsonrpc": "2.0",
                        "id": 3,
                        "method": "tools/call",
                        "params": {
                            "name": "studio__request_gate_review",
                            "arguments": {
                                "project_id": proj["slug"],
                                "gate_key": "gate_1_direction",
                                "summary": "Literature review complete.",
                                "brief_path": "briefs/gate_1_lit_map.html",
                            },
                        },
                    },
                )
                assert r_call.status_code == 200
                call_data = _parse_sse(r_call.text)["result"]
                structured = call_data.get("structuredContent") or json.loads(
                    call_data["content"][0]["text"]
                )
                assert structured["gate"]["brief_path"] == "briefs/gate_1_lit_map.html"
                assert "/files?path=briefs/gate_1_lit_map.html" in structured["brief_url"]

                # 4. Gate evidence packet endpoints across gates
                r_g1 = await ac.get(
                    f"/api/v1/studio/projects/{proj['slug']}/gate-packet/gate_1_direction"
                )
                assert r_g1.status_code == 200
                g1 = r_g1.json()
                assert g1["brief_candidates"][0]["path"] == "briefs/gate_1_lit_map.html"
                assert g1["brief_candidates"][0]["source"] == "attached"
                assert g1["brief_candidates"][1]["path"] == "briefs/notes.md"
                assert g1["brief_candidates"][1]["source"] == "auto"
                art_map = {a["path"]: a["exists"] for a in g1["artifacts"]}
                assert art_map["literature/gap_map.md"] is True
                assert art_map["protocol/hypotheses.md"] is False
                assert g1["figures"][0]["name"] == "roc.png"
                assert g1["snapshot"]["papers_total"] == 1
                assert g1["snapshot"]["papers_by_purpose"]["core-cited"] == 1

                r_g2 = await ac.get(
                    f"/api/v1/studio/projects/{proj['slug']}/gate-packet/gate_2_data_prereg"
                )
                assert r_g2.status_code == 200
                assert r_g2.json()["snapshot"]["pilot_report"]["verdict"] == "GO"

                r_g3 = await ac.get(
                    f"/api/v1/studio/projects/{proj['slug']}/gate-packet/gate_3_analysis_lock"
                )
                assert r_g3.status_code == 200
                assert r_g3.json()["snapshot"]["metrics_preview"]["auc"] == 0.91
                assert r_g3.json()["snapshot"]["figures_count"] == 1

                r_g4 = await ac.get(
                    f"/api/v1/studio/projects/{proj['slug']}/gate-packet/gate_4_journal"
                )
                assert r_g4.status_code == 200
                assert "journal_selection_exists" in r_g4.json()["snapshot"]

                r_g5 = await ac.get(
                    f"/api/v1/studio/projects/{proj['slug']}/gate-packet/gate_5_presubmission"
                )
                assert r_g5.status_code == 200
                assert r_g5.json()["snapshot"]["review_packets_count"] == 0

                r_bad = await ac.get(
                    f"/api/v1/studio/projects/{proj['slug']}/gate-packet/nonexistent_gate"
                )
                assert r_bad.status_code == 400

            # 5. export_submission_bundle excludes briefs/
            proj_fresh = await get_project(conn, proj["id"])
            bundle = export_submission_bundle(project=proj_fresh, auditor_results={})
            assert not any(p.startswith("briefs/") for p in bundle["included_paths"])

            # 6. Skill indexed & loadable
            repo_root = Path(__file__).resolve().parents[2]
            await sync_skill_catalog(
                conn,
                catalog_path=repo_root / "skill_index" / "catalog.json",
                custom_skills_dir=Path(tmp) / "custom_skills",
            )
            hits = await skills_search(conn, query="visual research briefs")
            assert any(h["id"] == "ors:visual-research-briefs" for h in hits)
            loaded = await skills_load(
                conn,
                skill_id="ors:visual-research-briefs",
                allowed_roots=[repo_root / "domain_packs", Path(tmp)],
            )
            assert "briefs/<topic>.html" in loaded["content"]
