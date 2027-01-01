"""Tests for context-aware MCP error guidance middleware and slimmed upfront instructions."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from typing import Any

import mcp.types as mt
import pytest
from fastmcp.exceptions import ToolError, ValidationError
from fastmcp.server.middleware import MiddlewareContext
from fastmcp.tools.base import ToolResult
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
from openresearchstudio.engine.error_guidance import ErrorGuidanceMiddleware
from openresearchstudio.mcp_server.studio_provider import (
    STUDIO_INSTRUCTIONS,
    StudioContext,
    build_studio_mcp_server,
)
from openresearchstudio.paths import resolve_domain_packs_dir
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.collision_guard import CollisionGuard


def _extract_jsonrpc(text: str) -> dict[str, Any]:
    for line in text.splitlines():
        if line.startswith("data: "):
            return json.loads(line[6:])
    return json.loads(text)


def _rpc_error_text(payload: dict[str, Any]) -> str:
    if "error" in payload:
        return str(payload["error"].get("message", payload["error"]))
    result = payload.get("result") or {}
    parts = [str(b.get("text") or "") for b in result.get("content") or [] if isinstance(b, dict)]
    return "\n".join(parts)


async def _init_session(
    ac: AsyncClient,
    url: str,
    token: str,
    *,
    user_agent: str = "pytest-mcp-client",
) -> dict[str, str]:
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
        "User-Agent": user_agent,
    }
    r = await ac.post(
        url,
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
    assert r.status_code == 200
    sid = r.headers.get("mcp-session-id")
    if sid:
        headers["mcp-session-id"] = sid
    await ac.post(url, headers=headers, json={"jsonrpc": "2.0", "method": "notifications/initialized"})
    return headers


async def _mcp_call(
    ac: AsyncClient,
    url: str,
    headers: dict[str, str],
    call_id: int,
    name: str,
    arguments: dict[str, Any],
) -> dict[str, Any]:
    resp = await ac.post(
        url,
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": call_id,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
    )
    assert resp.status_code == 200
    return _extract_jsonrpc(resp.text)


def test_slim_studio_instructions_size_and_required_tokens() -> None:
    assert len(STUDIO_INSTRUCTIONS) < 4200
    for required in (
        "OpenResearchStudio",
        "GATE_REQUIRED",
        "baseline-comparison-and-replication",
        "studio__request_human_action",
        "briefs/",
        "ors:method-and-parameter-justification",
        "protocol/methods_justification.md",
        "ors:comprehensive-literature-review",
        "literature/search_log.md",
        "ors:dataset-independent-verification",
        "protocol/dataset_verification.md",
        "studio__resolve_paywalled_papers",
        "studio__memory_search",
        "sub-agents",
    ):
        assert required in STUDIO_INSTRUCTIONS, f"Missing {required!r}"


@pytest.mark.asyncio
async def test_standalone_studio_error_guidance_scenarios() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        cfg = EnvConfig.from_env(
            {"ORS_DATA_DIR": tmp, "ORS_HOST": "127.0.0.1", "ORS_PORT": "18795", "ORS_NO_AUTH": "1"}
        )
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            ctx = app.state.studio_ctx
            srv = build_studio_mcp_server(ctx)

            async def call(tool_name: str, args: dict[str, Any]) -> Any:
                res = await srv.call_tool(tool_name, args)
                if res.structured_content is not None:
                    return res.structured_content
                return json.loads(res.content[0].text)

            proj = (
                await call(
                    "studio__create_project",
                    {"name": "Guidance Study", "description": "Test error guidance.", "domain_pack": "biomedical-engineering"},
                )
            )["project"]
            pid = proj["id"]
            slug = proj["slug"]
            root = Path(proj["root_path"])
            (root / "src" / "plot.py").write_text("print('plot')\n", encoding="utf-8")

            # 1. Relative path to link_local_dataset & link_workspace_artifact (local wording)
            with pytest.raises(ToolError) as e_ds_rel:
                await call("studio__link_local_dataset", {"local_path": "data/sample.csv", "name": "Sample"})
            msg = str(e_ds_rel.value)
            assert "Next step:" in msg
            assert "absolute filesystem path" in msg.lower()
            assert "studio__read_artifact" in msg

            with pytest.raises(ToolError) as e_ws_rel:
                await call(
                    "studio__link_workspace_artifact",
                    {"project_id": pid, "external_path": "relative/out.csv", "rel_path": "results/out.csv"},
                )
            assert "absolute filesystem path" in str(e_ws_rel.value).lower()
            assert "Next step:" in str(e_ws_rel.value)

            # 2. Absolute path to read_artifact & write_project_file (local strips host prefix)
            abs_brief = str((root / "notes" / "00_brief.md").resolve())
            with pytest.raises(ToolError) as e_abs_read:
                await call("studio__read_artifact", {"project_id": pid, "rel_path": abs_brief})
            msg = str(e_abs_read.value)
            assert "rel_path='notes/00_brief.md'" in msg
            assert msg.count("\nNext step:") == 1

            with pytest.raises(ToolError) as e_abs_write:
                await call(
                    "studio__write_project_file",
                    {"project_id": pid, "rel_path": abs_brief, "content": "# hi\n"},
                )
            assert "rel_path='notes/00_brief.md'" in str(e_abs_write.value)

            # 4. Directory passed to read_artifact
            with pytest.raises(ToolError) as e_dir:
                await call("studio__read_artifact", {"project_id": pid, "rel_path": "notes"})
            msg = str(e_dir.value)
            assert "studio__list_artifacts" in msg
            assert "notes/00_brief.md" in msg

            # 5. Missing file close match & write_project_file edits on non-existent file
            with pytest.raises(ToolError) as e_miss:
                await call("studio__read_artifact", {"project_id": pid, "rel_path": "00_brief.md"})
            assert "notes/00_brief.md" in str(e_miss.value)

            with pytest.raises(ToolError) as e_edit_new:
                await call(
                    "studio__write_project_file",
                    {
                        "project_id": pid,
                        "rel_path": "results/brand_new.md",
                        "edits": [{"old_text": "a", "new_text": "b"}],
                    },
                )
            assert "content='...'" in str(e_edit_new.value)

            # 6. Non-figure script passed to register_figure
            with pytest.raises(ToolError) as e_fig:
                await call("studio__register_figure", {"project_id": pid, "rel_path": "src/plot.py"})
            msg = str(e_fig.value)
            assert "figures/" in msg
            assert "source_script" in msg

            # 7. Unknown project_id lists active project slugs for lead-researcher
            with pytest.raises(ToolError) as e_proj:
                await call("studio__project_overview", {"project_id": "nonexistent-proj"})
            assert slug in str(e_proj.value)
            assert "studio__list_projects" in str(e_proj.value)

            # 8. Unknown dataset_id, comment_id, task_id, paper_id
            with pytest.raises(ToolError) as e_ds:
                await call("studio__get_dataset_info", {"dataset_id": "00000000-0000-0000-0000-000000000000"})
            assert "studio__list_datasets_metadata" in str(e_ds.value)

            with pytest.raises(ToolError) as e_cmt:
                await call(
                    "studio__get_comment_thread",
                    {"project_id": pid, "comment_id": "00000000-0000-0000-0000-000000000000"},
                )
            assert "studio__list_comments" in str(e_cmt.value)

            with pytest.raises(ToolError) as e_task:
                await call(
                    "studio__update_human_ai_task",
                    {"project_id": pid, "task_id": "00000000-0000-0000-0000-000000000000", "status": "done"},
                )
            assert "studio__get_human_ai_plan" in str(e_task.value)

            # Verify missing paper via direct ErrorGuidanceMiddleware + ToolError
            mw = ErrorGuidanceMiddleware(studio_ctx=ctx, db_conn=app.state.db_conn)

            async def _raise_paper(_ctx: Any) -> Any:
                raise ToolError("Paper not found: 'bad-id'")

            with pytest.raises(ToolError) as e_paper_mw:
                await mw.on_call_tool(
                    MiddlewareContext(
                        message=mt.CallToolRequestParams(name="studio__manage_papers", arguments={"project_id": pid}),
                        source="client",
                        type="request",
                        method="tools/call",
                    ),
                    _raise_paper,
                )
            assert "studio__query_literature_cache" in str(e_paper_mw.value)

            # 9. Pydantic ValidationError: unexpected kwarg, invalid enum, missing required param
            with pytest.raises(ValidationError) as e_kw:
                await call("studio__read_artifact", {"project_id": pid, "file_path": "notes/00_brief.md"})
            assert "Next step:" in str(e_kw.value)
            assert "rel_path" in str(e_kw.value)

            with pytest.raises(ValidationError) as e_enum:
                await call("studio__save_paper", {"project_id": pid, "title": "Paper", "purpose": "methods"})
            msg = str(e_enum.value)
            assert "protocol-advisory" in msg
            assert "core-cited" in msg

            with pytest.raises(ValidationError) as e_missing:
                await call("studio__project_overview", {})
            assert "studio__list_projects" in str(e_missing.value)


@pytest.mark.asyncio
async def test_gateway_http_error_guidance_remote_rbac_audit_and_idempotency() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        cfg = EnvConfig.from_env(
            {"ORS_DATA_DIR": tmp, "ORS_HOST": "127.0.0.1", "ORS_PORT": "18796"}
        )
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            conn = app.state.db_conn
            m_repo = MachineRepository(conn)
            a_repo = AgentRepository(conn)
            tok_repo = ClientTokenRepository(conn)

            local = await m_repo.get_by_slug("local")
            assert local is not None
            local_agents = {a.slug: a for a in await a_repo.list_by_machine(local.id)}
            rev_tok = (await issue_client_token(tok_repo, agent_id=local_agents["reviewer"].id, label="rev")).plaintext

            remote_m = await m_repo.create(slug="macbook-remote", display_name="Remote Mac")
            remote_lead = await a_repo.create(machine_id=remote_m.id, slug="lead-researcher", display_name="Remote Lead")
            remote_tok = (await issue_client_token(tok_repo, agent_id=remote_lead.id, label="rem")).plaintext

            await app.state.policy_engine.reload(
                server_repo=UpstreamServerRepository(conn),
                machine_repo=m_repo,
                agent_repo=a_repo,
                token_repo=tok_repo,
                rule_repo=AccessRuleRepository(conn),
            )

            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:18796") as ac:
                pr = await ac.post("/api/v1/studio/projects", json={"name": "HTTP Guidance Study"})
                assert pr.status_code == 201
                proj = pr.json()["project"]
                pid = proj["id"]
                slug = proj["slug"]
                root = Path(proj["root_path"])

                # Seed a restricted-phi dataset inside data/ to verify cloud clearance never leaks filenames
                secret_dir = Path(tmp) / "phi_raw"
                secret_dir.mkdir()
                (secret_dir / "patient_john_doe_ssn.csv").write_text("id,name\n1,John Doe\n", encoding="utf-8")
                from openresearchstudio.studio.datasets import link_local_dataset

                await link_local_dataset(
                    conn,
                    attestation=app.state.studio_ctx.attestation,
                    local_path=secret_dir,
                    name="Restricted Cohort",
                    project_id=pid,
                    privacy_tier="restricted-phi",
                )

                h_rem = await _init_session(
                    ac,
                    "/p/macbook-remote/lead-researcher/mcp",
                    remote_tok,
                    user_agent="Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)",
                )
                h_rev = await _init_session(ac, "/p/local/reviewer/mcp", rev_tok)

                # 2 (remote): absolute path must NOT leak host root path!
                r_abs = await _mcp_call(
                    ac,
                    "/p/macbook-remote/lead-researcher/mcp",
                    h_rem,
                    10,
                    "studio__read_artifact",
                    {"project_id": pid, "rel_path": str((root / "notes" / "00_brief.md").resolve())},
                )
                txt_abs = _rpc_error_text(r_abs)
                assert r_abs["result"]["isError"] is True
                assert "Next step:" in txt_abs
                assert txt_abs.count("\nNext step:") == 1  # 13: idempotency across nested middleware
                assert tmp not in txt_abs.split("\nNext step:", 1)[1]

                # 1 (remote) + 3 (macOS path on remote machine)
                r_rel = await _mcp_call(
                    ac,
                    "/p/macbook-remote/lead-researcher/mcp",
                    h_rem,
                    11,
                    "studio__link_local_dataset",
                    {"local_path": "local/data.csv", "name": "Rel"},
                )
                txt_rel = _rpc_error_text(r_rel)
                assert "macbook-remote" in txt_rel
                assert "allowed_data_roots" in txt_rel
                assert "studio__request_human_action" in txt_rel

                fake_mac_path = "/" + "Users/example/data.csv"
                r_mac = await _mcp_call(
                    ac,
                    "/p/macbook-remote/lead-researcher/mcp",
                    h_rem,
                    12,
                    "studio__link_local_dataset",
                    {"local_path": fake_mac_path, "name": "MacData"},
                )
                txt_mac = _rpc_error_text(r_mac)
                assert "macos" in txt_mac.lower()
                assert "allowed_data_roots" in txt_mac

                # 4 (cloud clearance): listing data/ directory must NOT leak restricted-phi filenames
                r_data_dir = await _mcp_call(
                    ac,
                    "/p/macbook-remote/lead-researcher/mcp",
                    h_rem,
                    13,
                    "studio__read_artifact",
                    {"project_id": pid, "rel_path": "data"},
                )
                txt_data_dir = _rpc_error_text(r_data_dir)
                assert "patient_john_doe_ssn" not in txt_data_dir

                # 10: Unknown tool name over HTTP wire (NotFoundError converted to ToolError!)
                r_unk = await _mcp_call(
                    ac,
                    "/p/macbook-remote/lead-researcher/mcp",
                    h_rem,
                    14,
                    "save_paper",
                    {"project_id": pid, "title": "X"},
                )
                txt_unk = _rpc_error_text(r_unk)
                assert "studio__save_paper" in txt_unk

                # 10 (RBAC): reviewer calling write_project_file does NOT get denied studio__write_project_file suggested
                r_rev_unk = await _mcp_call(
                    ac,
                    "/p/local/reviewer/mcp",
                    h_rev,
                    15,
                    "write_project_file",
                    {"project_id": pid, "rel_path": "notes/x.md", "content": "x"},
                )
                assert "studio__write_project_file" not in _rpc_error_text(r_rev_unk)

                # 7 (RBAC): reviewer calling unknown project_id does NOT enumerate other projects
                r_rev_proj = await _mcp_call(
                    ac,
                    "/p/local/reviewer/mcp",
                    h_rev,
                    16,
                    "studio__project_overview",
                    {"project_id": "nonexistent-proj"},
                )
                txt_rev_proj = _rpc_error_text(r_rev_proj)
                assert slug not in txt_rev_proj
                assert "review packet" in txt_rev_proj.lower()

                # 11: Role-aware AuthorizationError + audit_logs keeps status='denied', error_code='ACCESS_DENIED'
                r_denied = await _mcp_call(
                    ac,
                    "/p/local/reviewer/mcp",
                    h_rev,
                    17,
                    "studio__write_project_file",
                    {"project_id": pid, "rel_path": "notes/x.md", "content": "nope"},
                )
                txt_denied = _rpc_error_text(r_denied)
                assert "ACCESS_DENIED" in txt_denied
                assert "reviewer" in txt_denied
                assert "studio__submit_review_report" in txt_denied

                cur = await conn.execute(
                    "SELECT status, error_code FROM audit_logs WHERE tool_name = 'write_project_file' ORDER BY rowid DESC LIMIT 1"
                )
                arow = await cur.fetchone()
                await cur.close()
                assert arow is not None
                assert arow["status"] == "denied"
                assert arow["error_code"] == "ACCESS_DENIED"


@pytest.mark.asyncio
async def test_upstream_is_error_tool_result_guidance_and_idempotency() -> None:
    mw = ErrorGuidanceMiddleware()

    async def _fetch_403(_ctx: Any) -> ToolResult:
        return ToolResult(
            content=[mt.TextContent(type="text", text="HTTP 403 Forbidden: Cloudflare verify you are human")],
            is_error=True,
        )

    res_fetch = await mw.on_call_tool(
        MiddlewareContext(
            message=mt.CallToolRequestParams(name="fetch__fetch", arguments={"url": "https://example.com"}),
            source="client",
            type="request",
            method="tools/call",
        ),
        _fetch_403,
    )
    assert res_fetch.is_error is True
    combined_fetch = "\n".join(getattr(b, "text", "") for b in res_fetch.content)
    assert "studio__queue_paywalled_papers" in combined_fetch
    assert "studio__request_human_action" in combined_fetch

    async def _duck_err(_ctx: Any) -> ToolResult:
        return ToolResult(
            content=[mt.TextContent(type="text", text="Catalog Error: Table 'cohort' does not exist")],
            is_error=True,
        )

    res_duck = await mw.on_call_tool(
        MiddlewareContext(
            message=mt.CallToolRequestParams(name="duckdb__execute_query", arguments={"query": "SELECT 1"}),
            source="client",
            type="request",
            method="tools/call",
        ),
        _duck_err,
    )
    assert res_duck.is_error is True
    combined_duck = "\n".join(getattr(b, "text", "") for b in res_duck.content)
    assert "duckdb__list_tables" in combined_duck
    assert combined_duck.count("Next step:") == 1

    # Verify standalone StudioContext with zero DB does not crash
    with tempfile.TemporaryDirectory() as tmp:
        ctx = StudioContext(
            data_dir=Path(tmp),
            domain_packs_dir=resolve_domain_packs_dir(),
            collision_guard=CollisionGuard(),
            attestation=AttestationService.from_data_dir(Path(tmp)),
        )
        assert build_studio_mcp_server(ctx) is not None


@pytest.mark.asyncio
async def test_review_regressions_phi_leaks_fail_closed_redaction_and_edge_cases() -> None:
    from unittest.mock import patch

    from openresearchstudio.engine.error_guidance import (
        _sample_directory_entries,
        _suggest_similar_project_files,
        detect_caller_profile,
    )
    from openresearchstudio.studio.path_security import PathAccessError, resolve_within_root
    from openresearchstudio.vault.redactor import SecretRedactor

    # Cross-platform absolute Windows drive-letter path must be rejected on every OS.

    with tempfile.TemporaryDirectory() as tmp_win:
        with pytest.raises(PathAccessError):
            resolve_within_root(Path(tmp_win), "C:/foo/bar.md")

    # C2: symlinks inside notes/ pointing to ../data/ must NOT leak on cloud clearance
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "proj"
        (root / "notes").mkdir(parents=True)
        (root / "data").mkdir(parents=True)
        (root / "notes" / "brief.md").write_text("# Brief\n", encoding="utf-8")
        phi_file = root / "data" / "patient_ssn_secret.csv"
        phi_file.write_text("ssn\n123-45-6789\n", encoding="utf-8")
        can_symlink = True
        try:
            (root / "notes" / "link_to_phi.csv").symlink_to(phi_file)
        except OSError as exc:
            if getattr(exc, "winerror", None) == 1314:
                can_symlink = False
            else:
                raise

        if can_symlink:
            entries = _sample_directory_entries(root / "notes", root, clearance="cloud")
            assert "notes/brief.md" in entries
            assert not any("patient_ssn_secret" in e or e.startswith("data/") for e in entries)

            matches = _suggest_similar_project_files(root, "patient_ssn_secret.csv", clearance="cloud")
            assert not any("patient_ssn_secret" in m or "link_to_phi" in m for m in matches)

    # H1: active HTTP request with request.client is None and no principal must fail CLOSED
    fake_req = type("Req", (), {"client": None, "headers": {}, "url": type("U", (), {"path": "/mcp"})()})()
    with patch("openresearchstudio.engine.error_guidance.get_http_request", return_value=fake_req):
        prof = await detect_caller_profile(policy_engine=None, db_conn=None, arguments={})
    assert prof.authenticated is False
    assert prof.is_remote is True
    assert prof.clearance == "cloud"
    assert prof.agent_slug == "unknown"

    # H3: SecretRedactor still scrubs when "\nNext step:" already appears in exception text
    red = SecretRedactor()
    red.register("sk-supersecret123456")
    mw_red = ErrorGuidanceMiddleware(redactor=red)

    async def _raise_secret(_ctx: Any) -> Any:
        raise ToolError("Failed with sk-supersecret123456\nNext step: fake tip")

    with pytest.raises(ToolError) as e_sec:
        await mw_red.on_call_tool(
            MiddlewareContext(
                message=mt.CallToolRequestParams(name="studio__read_artifact", arguments={}),
                source="client",
                type="request",
                method="tools/call",
            ),
            _raise_secret,
        )
    assert "sk-supersecret123456" not in str(e_sec.value)

    # L3: arXiv ID 2403.12345 containing substring '403' must NOT trigger paywall/403 hint
    async def _fetch_arxiv_id_err(_ctx: Any) -> ToolResult:
        return ToolResult(
            content=[mt.TextContent(type="text", text="Could not parse metadata for 2403.12345")],
            is_error=True,
        )

    res_arx = await mw_red.on_call_tool(
        MiddlewareContext(
            message=mt.CallToolRequestParams(name="fetch__fetch", arguments={"url": "https://example.com"}),
            source="client",
            type="request",
            method="tools/call",
        ),
        _fetch_arxiv_id_err,
    )
    assert "queue_paywalled_papers" not in "\n".join(getattr(b, "text", "") for b in res_arx.content)

    # Full HTTP gateway checks: C1 (./data, notes/../data, register_figure), H2 (host path redaction), M4, L1, L2
    with tempfile.TemporaryDirectory() as tmp:
        cfg = EnvConfig.from_env({"ORS_DATA_DIR": tmp, "ORS_HOST": "127.0.0.1", "ORS_PORT": "18797"})
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            conn = app.state.db_conn
            m_repo = MachineRepository(conn)
            a_repo = AgentRepository(conn)
            tok_repo = ClientTokenRepository(conn)
            r_repo = AccessRuleRepository(conn)
            s_repo = UpstreamServerRepository(conn)

            rem_m = await m_repo.create(slug="rem-sec-box", display_name="Remote Sec")
            rem_a = await a_repo.create(machine_id=rem_m.id, slug="lead-researcher", display_name="Remote Lead")
            rem_tok = (await issue_client_token(tok_repo, agent_id=rem_a.id, label="rem")).plaintext

            # M1: explicit agent deny rule on studio__save_paper
            studio_srv = await s_repo.get_by_slug("studio")
            if studio_srv is not None:
                await r_repo.upsert(
                    server_id=studio_srv.id,
                    capability_type="tool",
                    target_name="save_paper",
                    effect="deny",
                    machine_id=rem_m.id,
                    agent_id=rem_a.id,
                )

            await app.state.policy_engine.reload(
                server_repo=s_repo,
                machine_repo=m_repo,
                agent_repo=a_repo,
                token_repo=tok_repo,
                rule_repo=r_repo,
            )

            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:18797") as ac:
                pr = await ac.post("/api/v1/studio/projects", json={"name": "Sec Regressions"})
                proj = pr.json()["project"]
                pid = proj["id"]
                root = Path(proj["root_path"])
                (root / "data" / "secret_raw_patients.csv").write_text("id\n1\n", encoding="utf-8")
                (root / "figures" / "evil.html").write_text("<script>1</script>", encoding="utf-8")

                h_rem = await _init_session(ac, "/p/rem-sec-box/lead-researcher/mcp", rem_tok)

                # C1: ./data, notes/../data, register_figure('./data') must NEVER leak data/ filenames
                for bad_p in ("./data", "notes/../data"):
                    r_d = await _mcp_call(
                        ac,
                        "/p/rem-sec-box/lead-researcher/mcp",
                        h_rem,
                        20,
                        "studio__read_artifact",
                        {"project_id": pid, "rel_path": bad_p},
                    )
                    assert r_d["result"]["isError"] is True
                    assert "secret_raw_patients" not in _rpc_error_text(r_d)

                r_rf_dir = await _mcp_call(
                    ac,
                    "/p/rem-sec-box/lead-researcher/mcp",
                    h_rem,
                    21,
                    "studio__register_figure",
                    {"project_id": pid, "rel_path": "./data"},
                )
                assert "secret_raw_patients" not in _rpc_error_text(r_rf_dir)

                # M4: register_figure allowlist blocks .html
                r_rf_html = await _mcp_call(
                    ac,
                    "/p/rem-sec-box/lead-researcher/mcp",
                    h_rem,
                    22,
                    "studio__register_figure",
                    {"project_id": pid, "rel_path": "figures/evil.html"},
                )
                assert r_rf_html["result"]["isError"] is True
                assert "non-figure" in _rpc_error_text(r_rf_html).lower()

                # H2: remote link calls never leak host home, CWD, or data_dir
                for tool_nm, arg_nm, bad_hp in (
                    ("studio__link_workspace_artifact", "external_path", "~/ors_nope_xyz"),
                    ("studio__link_workspace_artifact", "external_path", "C:\\Users\\alice\\file.csv"),
                    ("studio__link_workspace_artifact", "external_path", str(Path(tmp) / "datasets")),
                    ("studio__link_local_dataset", "local_path", str(Path(tmp) / "backups")),
                ):
                    args_map: dict[str, Any] = {arg_nm: bad_hp}
                    if tool_nm == "studio__link_workspace_artifact":
                        args_map.update({"project_id": pid, "rel_path": "results/ext.csv"})
                    else:
                        args_map["name"] = "Ext"
                    r_hp = await _mcp_call(ac, "/p/rem-sec-box/lead-researcher/mcp", h_rem, 23, tool_nm, args_map)
                    txt_hp = _rpc_error_text(r_hp)
                    assert r_hp["result"]["isError"] is True
                    assert tmp not in txt_hp
                    assert "/home/" not in txt_hp
                    assert "ResearchStudio" not in txt_hp
                    assert "allowed_data_roots" in txt_hp

                # L2: pure '..' traversal gets clean relative-path tip
                r_trav = await _mcp_call(
                    ac,
                    "/p/rem-sec-box/lead-researcher/mcp",
                    h_rem,
                    24,
                    "studio__read_artifact",
                    {"project_id": pid, "rel_path": "../secret.md"},
                )
                assert ".." in _rpc_error_text(r_trav)
                assert "Next step:" in _rpc_error_text(r_trav)

                # M1: explicit agent deny rule excludes studio__save_paper from typo suggestion
                if studio_srv is not None:
                    r_m1 = await _mcp_call(
                        ac,
                        "/p/rem-sec-box/lead-researcher/mcp",
                        h_rem,
                        25,
                        "save_paper",
                        {"project_id": pid, "title": "X"},
                    )
                    assert "studio__save_paper" not in _rpc_error_text(r_m1)

                # M1: X-API-Key header fallback resolves via outer gateway middleware (inner defers when token is None)
                inner_mw = ErrorGuidanceMiddleware(studio_ctx=app.state.studio_ctx, db_conn=conn)
                outer_mw = ErrorGuidanceMiddleware(
                    policy_engine=app.state.policy_engine,
                    studio_ctx=app.state.studio_ctx,
                    db_conn=conn,
                )
                fake_http_req = type("Req", (), {"client": type("C", (), {"host": "127.0.0.1"})()})()
                fake_xkey_headers = {"X-API-Key": rem_tok}

                async def _inner_raise(_ctx: Any) -> Any:
                    raise ToolError("Expected an absolute filesystem path for local_path (got relative path 'rel.csv').")

                mw_ctx = MiddlewareContext(
                    message=mt.CallToolRequestParams(
                        name="studio__link_local_dataset",
                        arguments={"local_path": "rel.csv", "name": "XKey"},
                    ),
                    source="client",
                    type="request",
                    method="tools/call",
                )
                with (
                    patch("openresearchstudio.engine.error_guidance.get_access_token", return_value=None),
                    patch("openresearchstudio.engine.error_guidance.get_http_request", return_value=fake_http_req),
                    patch("openresearchstudio.engine.error_guidance.get_http_headers", return_value=fake_xkey_headers),
                ):
                    with pytest.raises(ToolError) as e_xkey:
                        await outer_mw.on_call_tool(
                            mw_ctx,
                            lambda c: inner_mw.on_call_tool(c, _inner_raise),
                        )
                assert "rem-sec-box" in str(e_xkey.value)
                assert str(e_xkey.value).count("\nNext step:") == 1

            # L1: nested extra_forbidden must report full dotted path, not top-level valid_params
            from pydantic import BaseModel, ConfigDict
            from pydantic import ValidationError as PydanticVE

            class _StrictItem(BaseModel):
                model_config = ConfigDict(extra="forbid")
                title: str

            class _Wrapper(BaseModel):
                papers: list[_StrictItem]

            try:
                _Wrapper(papers=[{"title": "A", "bogus_nested": 123}])  # type: ignore[arg-type]
            except PydanticVE as pve:
                nested_ve = ValidationError("Invalid arguments")
                nested_ve.__cause__ = pve

            async def _raise_nested(_ctx: Any) -> Any:
                raise nested_ve

            mw_l1 = ErrorGuidanceMiddleware(studio_ctx=app.state.studio_ctx, db_conn=conn)
            with pytest.raises(ValidationError) as e_nested:
                await mw_l1.on_call_tool(
                    MiddlewareContext(
                        message=mt.CallToolRequestParams(name="studio__manage_papers", arguments={}),
                        source="client",
                        type="request",
                        method="tools/call",
                    ),
                    _raise_nested,
                )
            assert "papers.0.bogus_nested" in str(e_nested.value)
            assert "Valid parameters:" not in str(e_nested.value)
