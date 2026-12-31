"""Unit & integration tests for v0.10 Scientific Author Voice Profiler & Edit-Diff Learning."""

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
from openresearchstudio.studio.auditors.style_lint import audit_style
from openresearchstudio.studio.author_voice import (
    load_voice_profile,
    voice_skill_path,
)
from openresearchstudio.studio.projects import create_project, write_project_file_guarded
from openresearchstudio.studio.skill_librarian import skills_load, skills_search, sync_skill_catalog


def _parse_sse(text: str) -> dict[str, Any]:
    for line in text.splitlines():
        if line.startswith("data: "):
            return json.loads(line[6:])
    return json.loads(text)


async def test_v10_author_voice_multi_author_filter_skill_and_edit_diff() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        data_dir = Path(tmp)
        cfg = EnvConfig.from_env(
            {"ORS_DATA_DIR": tmp, "ORS_HOST": "127.0.0.1", "ORS_PORT": "18798"}
        )
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            conn = app.state.db_conn

            async with AsyncClient(
                transport=ASGITransport(app=app),
                base_url="http://127.0.0.1:18798",
            ) as ac:
                # 1. Section-scoped first-author paper excludes co-author Abstract & Discussion
                multi_author_paper = """
# Abstract
This paper undeniably proves that our groundbreaking method always causes 100% accurate results across every hospital in the entire world without any limitations whatsoever.

# Methods
We evaluated acoustic features using subject-grouped cross-validation across 32 participants to prevent speaker identity leakage. Each recording was normalized prior to feature extraction, and we fit scalers strictly inside each training fold. However, missing frames were excluded before computing summary statistics.

In this protocol, we repeated the split across five random seeds to quantify sampling variance. The calibration curves were assessed with Brier scores alongside out-of-fold AUROC values. These choices appear consistent with TRIPOD-AI reporting standards.

# Discussion
Notably this tapestry of results represents a pivotal testament to seamless AI transformation across clinical domains everywhere.
"""
                r1 = await ac.post(
                    "/api/v1/studio/voice-profile/samples",
                    json={
                        "title": "JBHI First-Author (Methods Only)",
                        "text": multi_author_paper,
                        "authorship_tier": "first_author_sections",
                        "authored_sections": ["methods"],
                    },
                )
                assert r1.status_code == 201
                p1 = r1.json()
                assert p1["sample"]["authored_sections"] == ["methods"]
                assert p1["sample"]["weight"] == 0.8
                # Abstract overclaim and Discussion cliches must NOT enter profile or flaws
                all_flaw_msgs = " ".join(f["message"] for f in p1["profile"]["filtered_out_flaws"])
                assert "undeniably" not in all_flaw_msgs.lower()
                assert "methods" in p1["profile"]["metrics_by_section"]
                assert "abstract" not in p1["profile"]["metrics_by_section"]
                assert "discussion" not in p1["profile"]["metrics_by_section"]
                assert p1["profile"]["skill_synced"] is True
                assert voice_skill_path(data_dir).is_file()

                # 2. Sole-author flawed sample triggers Science-First clamping, overclaim & exemplar rejection
                flawed_sample = """
# Results
Our preliminary experiment on a tiny subset of recordings proves that acoustic jitter always causes severe tremor progression and undeniably guarantees clinical deployment readiness across all patient cohorts regardless of recording hardware, microphone placement, ambient noise levels, room acoustics, or medication state during acquisition.

We also observed observed repeated words inside this sentence so it should be skipped from clean exemplars immediately.

We evaluated logistic regression with L2 regularization on held-out subjects. The median AUROC reached 0.78 (95% CI 0.69–0.86), suggesting modest but reproducible discriminative value. In contrast, record-level splits inflated AUROC to 0.96, which appears consistent with speaker identity leakage rather than disease signal.
"""
                r2 = await ac.post(
                    "/api/v1/studio/voice-profile/samples",
                    json={
                        "title": "Flawed Draft Sample",
                        "text": flawed_sample,
                        "authorship_tier": "sole_author",
                    },
                )
                assert r2.status_code == 201
                prof = r2.json()["profile"]
                flaw_kinds = {f["kind"] for f in prof["filtered_out_flaws"]}
                assert "overclaiming_filtered" in flaw_kinds
                assert "clamped_readability" in flaw_kinds
                assert "exemplar_rejected" in flaw_kinds
                # Clamped median must stay <= 24 words
                assert prof["targets_overall"]["sentence_len_median"] <= 24.0
                # Clean exemplar keeps the valid Results paragraph and excludes the flawed one
                res_exemplars = prof["exemplars"].get("results", [])
                assert len(res_exemplars) == 1
                assert "observed observed" not in res_exemplars[0]["text"]
                assert "proves that" not in res_exemplars[0]["text"].lower()

                # 3. Auto-synced lab overlay skill indexed at precedence 50
                repo_root = Path(__file__).resolve().parents[2]
                await sync_skill_catalog(
                    conn,
                    catalog_path=repo_root / "skill_index" / "catalog.json",
                    custom_skills_dir=data_dir / "custom_skills",
                )
                hits = await skills_search(conn, query="my author voice")
                voice_hit = next((h for h in hits if h["id"] == "lab:my-author-voice"), None)
                assert voice_hit is not None
                assert voice_hit["precedence"] == 50
                loaded = await skills_load(
                    conn,
                    skill_id="lab:my-author-voice",
                    allowed_roots=[repo_root / "domain_packs", data_dir],
                )
                assert "DO NOT COPY" in loaded["content"]
                assert "Science-First" in loaded["content"]

                # 4. PRELUDE/CIPHER edit-diff learning from `ORS-Agent-Role: human` git commits
                proj = await create_project(
                    conn,
                    data_dir=data_dir,
                    name="Voice Diff Study",
                    slug="voice-diff-study",
                )
                guard = app.state.studio_ctx.collision_guard
                agent_draft = (
                    "# Results\n"
                    "Notably, we utilize a very elaborate and computationally expensive classification pipeline in order to thoroughly evaluate all of the individual vocal acoustic recordings collected across participants. "
                    "Furthermore, this model was trained by our analysis pipeline and evaluated carefully on the held-out folds.\n"
                )
                human_edit = (
                    "# Results\n"
                    "We use a concise pipeline to evaluate vocal recordings. "
                    "We trained the model on held-out folds. We reported calibrated AUROC.\n"
                )
                write_project_file_guarded(
                    project=proj,
                    rel_path="manuscript/draft.md",
                    content=agent_draft,
                    collision_guard=guard,
                    actor_role="lead-researcher",
                    commit_message="agent draft",
                )
                write_project_file_guarded(
                    project=proj,
                    rel_path="manuscript/draft.md",
                    content=human_edit,
                    collision_guard=guard,
                    actor_role="human",
                    commit_message="human style edit",
                    bypass_typing_guard=True,
                )

                r_scan = await ac.post(
                    "/api/v1/studio/voice-profile/learn-from-edits",
                    json={"project_id": proj["slug"], "apply": False},
                )
                assert r_scan.status_code == 200
                scan = r_scan.json()
                assert scan["commits_scanned"] == 1
                assert scan["files_scanned"] == 1
                rule_kinds = {r["kind"] for r in scan["candidate_rules"]}
                assert "sentence_length" in rule_kinds or "removed_opener" in rule_kinds or "lexical_swap" in rule_kinds
                assert len(scan["diff_snippets"]) >= 1

                r_apply = await ac.post(
                    "/api/v1/studio/voice-profile/learn-from-edits",
                    json={"project_id": proj["slug"], "apply": True},
                )
                assert r_apply.status_code == 200
                assert len(r_apply.json()["profile"]["learned_rules"]) >= 1

                # 5. Advisory style_lint check keeps passed=True even with drift & overclaim notes
                compliant_ms = (
                    "# Abstract\n"
                    "We evaluated acoustic biomarkers with subject-grouped validation. "
                    "This result proves that speaker leakage inflates performance.\n\n"
                    "## Ethics\nIRB approved. Data availability: public. Conflict of interest: none. "
                    "ICMJE generative AI disclosure included.\n"
                )
                (Path(proj["root_path"]) / "manuscript" / "main.md").write_text(
                    compliant_ms, encoding="utf-8"
                )
                lint_res = audit_style(
                    Path(proj["root_path"]),
                    voice_profile=load_voice_profile(data_dir),
                )
                assert lint_res["passed"] is True
                assert "voice_comparison" in lint_res
                assert any(f["kind"] == "overclaiming_detected" for f in lint_res["findings"])

                # 6. Check-text endpoint
                r_chk = await ac.post(
                    "/api/v1/studio/voice-profile/check-text",
                    json={"text": "This study undeniably proves that AI is groundbreaking and seamless."},
                )
                assert r_chk.status_code == 200
                assert r_chk.json()["alignment_score"] < 100

                # 7. Zero new MCP tools added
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
                h = {
                    "Authorization": f"Bearer {lead_tok}",
                    "Accept": "application/json, text/event-stream",
                    "Content-Type": "application/json",
                }
                r_init = await ac.post(
                    "/p/local/lead-researcher/mcp",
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
                sid = r_init.headers.get("mcp-session-id")
                if sid:
                    h["mcp-session-id"] = sid
                r_tools = await ac.post(
                    "/p/local/lead-researcher/mcp",
                    headers=h,
                    json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
                )
                names = [
                    t["name"]
                    for t in _parse_sse(r_tools.text)["result"]["tools"]
                    if t["name"].startswith("studio__")
                ]
                assert not any("voice" in n for n in names)

                # 8. Delete sample cleanly
                r_del = await ac.delete(f"/api/v1/studio/voice-profile/samples/{p1['sample']['id']}")
                assert r_del.status_code == 200
                assert len(r_del.json()["profile"]["samples"]) == 1
