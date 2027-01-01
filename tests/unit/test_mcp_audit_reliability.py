"""Regression tests for MCP audit reliability, concurrency, schema enums, batch save, edit diagnostics, and report auditing."""

from __future__ import annotations

import asyncio
import json
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from fastmcp.exceptions import ToolError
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
from openresearchstudio.engine.event_bus import EventBus
from openresearchstudio.engine.namespace import (
    ReservedToolNameError,
    format_namespaced_tool_name,
    validate_exposed_tool_name,
)
from openresearchstudio.mcp_server.studio_provider import (
    StudioContext,
    build_studio_mcp_server,
)
from openresearchstudio.paths import resolve_domain_packs_dir
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.collision_guard import CollisionGuard
from openresearchstudio.studio.datasets import link_local_dataset


def _extract_jsonrpc(text: str) -> dict[str, Any]:
    for line in text.splitlines():
        if line.startswith("data: "):
            return json.loads(line[6:])
    return json.loads(text)


def _prop_enum(schema: dict[str, Any], prop_name: str) -> list[Any] | None:
    prop = (schema.get("properties") or {}).get(prop_name) or {}
    if "enum" in prop:
        return list(prop["enum"])
    for opt in prop.get("anyOf") or []:
        if "enum" in opt:
            return list(opt["enum"])
    return None


@pytest.mark.asyncio
async def test_namespace_allows_upstream_search_tools_while_guarding_reserved_exposed_names() -> None:
    entry = format_namespaced_tool_name("biomcp", "search_tools")
    assert entry.exposed_name == "biomcp__search_tools"
    assert entry.original_name == "search_tools"

    with pytest.raises(ReservedToolNameError):
        format_namespaced_tool_name("ors", "anything")
    with pytest.raises(ReservedToolNameError):
        validate_exposed_tool_name("search_tools")
    with pytest.raises(ReservedToolNameError):
        validate_exposed_tool_name("ors__internal")


@pytest.mark.asyncio
async def test_event_bus_close_terminates_subscriber_promptly() -> None:
    bus = EventBus()

    async def _consume() -> list[Any]:
        seen = []
        async for env in bus.subscribe():
            seen.append(env)
        return seen

    task = asyncio.create_task(_consume())
    await asyncio.sleep(0.05)
    t0 = time.monotonic()
    bus.close()
    seen = await asyncio.wait_for(task, timeout=0.5)
    assert seen == []
    assert time.monotonic() - t0 < 0.5
    assert bus.is_closed is True


@pytest.mark.asyncio
async def test_mcp_schemas_expose_explicit_enums() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        ctx = StudioContext(
            data_dir=tmp_path,
            domain_packs_dir=resolve_domain_packs_dir(),
            collision_guard=CollisionGuard(),
            attestation=AttestationService.from_data_dir(tmp_path),
        )
        srv = build_studio_mcp_server(ctx)
        tools = {t.name: (t.parameters or {}) for t in await srv.list_tools()}

        checks = {
            ("studio__save_paper", "purpose"): {"core-cited", "protocol-advisory", "background", "excluded"},
            ("studio__memory_record", "category"): {"lab_context", "lessons_learned", "preferences", "study_summaries"},
            ("studio__add_comment", "artifact_kind"): {"text", "pdf", "image", "table", "media", "metadata"},
            ("studio__add_comment", "severity"): {"note", "info", "suggestion", "minor", "major", "blocker"},
            ("studio__update_human_ai_task", "status"): {"pending", "in_progress", "blocked", "done"},
            ("studio__request_human_action", "kind"): {
                "dataset_download",
                "paper_or_pdf",
                "file_upload",
                "decision_or_input",
                "credential_or_secret",
                "manual_action",
                "gate_autonomy_grant",
            },
            ("studio__advance_phase", "target_phase"): {"init", "lit_review", "drafting", "submission_bundle"},
            ("studio__request_gate_review", "gate_key"): {
                "gate_1_direction",
                "gate_2_data_prereg",
                "gate_3_analysis",
                "gate_4_journal",
                "gate_5_presubmission",
            },
            ("studio__manage_papers", "action"): {"fetch_oa_pdfs", "import_bib", "sync_bib", "batch_save", "update", "unlink"},
            ("studio__compile_manuscript", "format"): {"pdf", "docx", "both"},
            ("studio__submit_review_report", "verdict"): {"accept", "minor_revision", "major_revision", "reject"},
            ("studio__bulk_toggle_skills", "preset"): {"reset_to_active_fields", "biomedical_core", "mathematics_core"},
        }
        for (tool_name, prop_name), expected_subset in checks.items():
            enum_vals = _prop_enum(tools[tool_name], prop_name)
            assert enum_vals is not None, f"Missing enum on {tool_name}.{prop_name}: {tools[tool_name]['properties'].get(prop_name)}"
            assert expected_subset.issubset(set(enum_vals)), f"{tool_name}.{prop_name} enum mismatch: {enum_vals}"


@pytest.mark.asyncio
async def test_concurrent_20_way_http_mcp_writes_preserve_all_commits_and_manifests() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        cfg = EnvConfig.from_env(
            {"ORS_DATA_DIR": tmp, "ORS_HOST": "127.0.0.1", "ORS_PORT": "18792", "ORS_NO_AUTH": "1"}
        )
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            conn = app.state.db_conn
            local = await MachineRepository(conn).get_by_slug("local")
            assert local is not None
            agents = {a.slug: a for a in await AgentRepository(conn).list_by_machine(local.id)}
            tok_repo = ClientTokenRepository(conn)
            issued = await issue_client_token(tok_repo, agent_id=agents["lead-researcher"].id, label="conc-test")
            await app.state.policy_engine.reload(
                server_repo=UpstreamServerRepository(conn),
                machine_repo=MachineRepository(conn),
                agent_repo=AgentRepository(conn),
                token_repo=tok_repo,
                rule_repo=AccessRuleRepository(conn),
            )

            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:18792") as ac:
                pr = await ac.post("/api/v1/studio/projects", json={"name": "Concurrency Study"})
                assert pr.status_code == 201
                proj = pr.json()["project"]
                pid = proj["id"]
                root = Path(proj["root_path"])

                png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
                for i in range(4):
                    (root / "figures" / f"f{i}.png").write_bytes(png_bytes)

                headers = {
                    "Authorization": f"Bearer {issued.plaintext}",
                    "Accept": "application/json, text/event-stream",
                    "Content-Type": "application/json",
                }
                r_init = await ac.post(
                    "/mcp",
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
                sid = r_init.headers.get("mcp-session-id")
                if sid:
                    headers["mcp-session-id"] = sid
                await ac.post("/mcp", headers=headers, json={"jsonrpc": "2.0", "method": "notifications/initialized"})

                commits_before = len(
                    subprocess.run(["git", "log", "--oneline"], cwd=root, capture_output=True, text=True, check=True)
                    .stdout.splitlines()
                )

                async def _call(cid: int, name: str, args: dict[str, Any]) -> tuple[int, str, dict[str, Any]]:
                    resp = await ac.post(
                        "/mcp",
                        headers=headers,
                        json={"jsonrpc": "2.0", "id": cid, "method": "tools/call", "params": {"name": name, "arguments": args}},
                    )
                    assert resp.status_code == 200
                    return cid, name, _extract_jsonrpc(resp.text)

                tasks = []
                for i in range(6):
                    tasks.append(
                        _call(
                            10 + i,
                            "studio__write_project_file",
                            {"project_id": pid, "rel_path": f"results/p_{i}.md", "content": f"# P {i}\n", "commit_message": f"p {i}"},
                        )
                    )
                for i in range(6):
                    tasks.append(
                        _call(
                            20 + i,
                            "studio__save_paper",
                            {
                                "project_id": pid,
                                "title": f"Conc Paper {i}",
                                "authors": [f"Author{i}, Jane"],
                                "year": 2025,
                                "doi": f"10.5555/conc.{i}",
                                "purpose": "core-cited",
                                "fetch_pdf": False,
                            },
                        )
                    )
                for i in range(4):
                    tasks.append(
                        _call(
                            30 + i,
                            "studio__register_figure",
                            {"project_id": pid, "rel_path": f"figures/f{i}.png", "caption": f"Fig {i}"},
                        )
                    )
                for i in range(4):
                    tasks.append(
                        _call(
                            40 + i,
                            "studio__add_comment",
                            {"project_id": pid, "artifact_path": "notes/00_brief.md", "artifact_kind": "text", "body": f"Note {i}"},
                        )
                    )

                results = await asyncio.gather(*tasks)
                for cid, name, payload in results:
                    assert "error" not in payload, f"RPC error on {cid} {name}: {payload}"
                    assert not payload["result"].get("isError"), f"Tool error on {cid} {name}: {payload}"

                commits_after = len(
                    subprocess.run(["git", "log", "--oneline"], cwd=root, capture_output=True, text=True, check=True)
                    .stdout.splitlines()
                )
                assert commits_after - commits_before == 10  # 6 writes + 4 register_figure commits

                fm = json.loads((root / "figures" / "figures_manifest.json").read_text(encoding="utf-8"))
                assert len(fm["figures"]) == 4
                bib = (root / "manuscript" / "references.bib").read_text(encoding="utf-8")
                assert bib.count("@article{") == 6


@pytest.mark.asyncio
async def test_aliases_batch_save_backfill_edit_diagnostics_auditors_and_admin_data_preview() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        cfg = EnvConfig.from_env(
            {"ORS_DATA_DIR": tmp, "ORS_HOST": "127.0.0.1", "ORS_PORT": "18793", "ORS_NO_AUTH": "1"}
        )
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            conn = app.state.db_conn
            ctx = app.state.studio_ctx
            srv = build_studio_mcp_server(ctx)

            async def call(tool_name: str, args: dict[str, Any]) -> Any:
                res = await srv.call_tool(tool_name, args)
                if res.structured_content is not None:
                    return res.structured_content
                return json.loads(res.content[0].text)

            proj_res = await call(
                "studio__create_project",
                {
                    "name": "Reliability Audit Study",
                    "description": "Calibrated sleep staging benchmark with conformal uncertainty.",
                    "domain_pack": "biomedical-engineering",
                },
            )
            proj = proj_res["project"]
            pid = proj["id"]
            root = Path(proj["root_path"])

            # 1. Alias normalization checks
            for alias_cat in ("verification", "finding", "data_hygiene"):
                mr = await call(
                    "studio__memory_record",
                    {"category": alias_cat, "title": f"Cat {alias_cat}", "lesson": "Test lesson", "project_id": pid},
                )
                assert mr["entry"]["category"] == "lessons_learned"

            cmt = await call(
                "studio__add_comment",
                {
                    "project_id": pid,
                    "artifact_path": "notes/00_brief.md",
                    "artifact_kind": "tex",
                    "severity": "critical",
                    "body": "Check proof",
                },
            )
            assert cmt["comment"]["artifact_kind"] == "text"
            assert cmt["comment"]["severity"] == "blocker"

            req = await call(
                "studio__request_human_action",
                {"title": "Access cohort", "kind": "dataset_access", "reason": "DUA gate", "project_id": pid},
            )
            assert req["request"]["kind"] == "dataset_download"

            # 2. Parameter ergonomics: read_artifact(relative_path=...), write_project_file(path=...), match_journals without keywords, skills_load short slug, search_literature(max_results=...)
            await call(
                "studio__write_project_file",
                {"project_id": pid, "path": "results/report.md", "content": "# Technical Report\n\nEpoch uses 4-second epochs.\nRepeated token.\nRepeated token.\nCiting [@smith2025alpha].\n"},
            )
            read_res = await call(
                "studio__read_artifact",
                {"project_id": pid, "relative_path": "results/report.md"},
            )
            assert "4-second epochs" in read_res["content"]

            jm = await call("studio__match_journals", {"project_id": pid})
            assert jm["keywords_used"]
            assert isinstance(jm["matches"], list)

            sk = await call(
                "studio__skills_load",
                {"skill_id": "framing-research-questions", "project_id": pid},
            )
            assert "content" in sk

            with patch(
                "openresearchstudio.mcp_server.studio_provider.search_multi_source",
                new=AsyncMock(return_value={"papers": [], "total_unique": 0}),
            ) as mock_search:
                await call("studio__search_literature", {"query": "sleep staging", "max_results": 5})
                assert mock_search.call_args.kwargs["limit_per_source"] == 5

            # 3. Edit mismatch diagnostics (typo preview, nearest line, overlapping batch edit, multi-match line numbers)
            with pytest.raises(ToolError) as exc_typo:
                await call(
                    "studio__write_project_file",
                    {
                        "project_id": pid,
                        "rel_path": "results/report.md",
                        "edits": [{"old_text": "Epoch uses 4 s epochs.", "new_text": "Updated"}],
                    },
                )
            msg_typo = str(exc_typo.value)
            assert "preview:" in msg_typo
            assert "Nearest line in file: L3" in msg_typo

            with pytest.raises(ToolError) as exc_dup:
                await call(
                    "studio__write_project_file",
                    {
                        "project_id": pid,
                        "rel_path": "results/report.md",
                        "edits": [
                            {"old_text": "Epoch uses 4-second epochs.", "new_text": "Modified epochs."},
                            {"old_text": "Epoch uses 4-second epochs.", "new_text": "Second try."},
                        ],
                    },
                )
            assert "earlier edit in this batch" in str(exc_dup.value)

            with pytest.raises(ToolError) as exc_multi:
                await call(
                    "studio__write_project_file",
                    {
                        "project_id": pid,
                        "rel_path": "results/report.md",
                        "edits": [{"old_text": "Repeated token.", "new_text": "Once."}],
                    },
                )
            assert "at lines [4, 5]" in str(exc_multi.value)

            # 4. batch_save + author = {Unknown} backfill
            saved_unknown = await call(
                "studio__save_paper",
                {
                    "project_id": pid,
                    "title": "Unknown Author Study",
                    "doi": "10.1234/backfill.1",
                    "year": 2025,
                    "purpose": "core-cited",
                    "fetch_pdf": False,
                },
            )
            bib_before = (root / "manuscript" / "references.bib").read_text(encoding="utf-8")
            assert "author = {Unknown}" in bib_before
            assert saved_unknown["citation_key"].lower().startswith("ref2025")

            batch = await call(
                "studio__manage_papers",
                {
                    "project_id": pid,
                    "action": "batch_save",
                    "papers": [
                        {
                            "title": "Unknown Author Study",
                            "authors": ["Smith, Alice", "Jones, Bob"],
                            "doi": "10.1234/backfill.1",
                            "year": 2025,
                            "purpose": "core-cited",
                            "citation_key": "smith2025alpha",
                        },
                        {
                            "title": "Second Batch Paper",
                            "authors": ["Lee, Carol"],
                            "doi": "10.1234/batch.2",
                            "year": 2024,
                            "purpose": "background",
                        },
                        {"title": ""},  # invalid entry should not abort valid ones
                    ],
                },
            )
            assert batch["saved_count"] == 2
            assert batch["deduplicated_count"] == 1
            assert batch["error_count"] == 1
            bib_after = (root / "manuscript" / "references.bib").read_text(encoding="utf-8")
            assert "author = {Unknown}" not in bib_after
            assert "Smith, Alice and Jones, Bob" in bib_after
            assert "smith2025alpha" in bib_after

            # 5. Deterministic auditors: default hint + include_results=True + target_paths
            aud_default = await call("studio__run_deterministic_auditors", {"project_id": pid})
            assert "results/report.md" in aud_default["auditors"]["style_lint"].get("note", "")

            aud_res = await call(
                "studio__run_deterministic_auditors",
                {"project_id": pid, "include_results": True},
            )
            assert aud_res["auditors"]["citation_verifier"]["cited_count"] == 1
            assert aud_res["auditors"]["citation_verifier"]["passed"] is True
            assert aud_res["auditors"]["style_lint"].get("scope") == "results_report"
            assert aud_res["auditors"]["style_lint"]["passed"] is True

            aud_tgt = await call(
                "studio__run_deterministic_auditors",
                {"project_id": pid, "target_paths": ["results/report.md"]},
            )
            assert aud_tgt["auditors"]["citation_verifier"]["cited_count"] == 1

            # 6. Admin REST read-only preview of registered dataset manifest under data/ vs unregistered symlink 403
            ext_dir = Path(tmp) / "ext_ds"
            ext_dir.mkdir()
            manifest_csv = ext_dir / "master_manifest.csv"
            manifest_csv.write_text("subject_id,split\nS01,train\n", encoding="utf-8")
            ds_res = await link_local_dataset(
                conn,
                attestation=ctx.attestation,
                data_dir=Path(tmp),
                local_path=manifest_csv,
                name="Demo Manifest",
                project_id=pid,
                privacy_tier="deidentified",
            )
            sym_name = f"demo-manifest-{ds_res['id'][:8]}"
            sym_path = root / "data" / sym_name
            can_symlink = True
            try:
                if not sym_path.exists() and not sym_path.is_symlink():
                    sym_path.symlink_to(manifest_csv)
                sym_rel = f"data/{sym_name}"
                evil_target = Path(tmp) / "secret_outside.txt"
                evil_target.write_text("top secret\n", encoding="utf-8")
                (root / "data" / "evil_link.txt").symlink_to(evil_target)
            except OSError as exc:
                if getattr(exc, "winerror", None) == 1314:
                    can_symlink = False
                else:
                    raise

            if can_symlink:
                async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:18793") as ac:
                    ok_resp = await ac.get(f"/api/v1/studio/projects/{proj['slug']}/file", params={"path": sym_rel})
                    assert ok_resp.status_code == 200
                    body = ok_resp.json()
                    assert body["is_linked_external"] is True
                    assert body["read_only"] is True
                    assert "subject_id,split" in body["content"]

                    bad_resp = await ac.get(
                        f"/api/v1/studio/projects/{proj['slug']}/file",
                        params={"path": "data/evil_link.txt"},
                    )
                    assert bad_resp.status_code == 403


@pytest.mark.asyncio
async def test_review_regressions_security_locks_citations_and_auditors() -> None:
    from openresearchstudio.studio.concurrency import get_db_write_lock
    from openresearchstudio.studio.paper_library import upsert_paper_and_link
    from openresearchstudio.studio.projects import safe_read_project_file

    # H4: EventBus.publish() after close() must not crash or enqueue
    bus = EventBus()
    bus.close()
    bus.publish("studio.changed", {"kind": "after_close"})

    # L2: Non-weak-referenceable mock object uses fallback DB lock without polluting project locks
    class _NoWeakRef:
        __slots__ = ()

    mock_conn = _NoWeakRef()
    l1 = get_db_write_lock(mock_conn)
    l2 = get_db_write_lock(mock_conn)
    assert l1 is l2

    with tempfile.TemporaryDirectory() as tmp:
        cfg = EnvConfig.from_env(
            {"ORS_DATA_DIR": tmp, "ORS_HOST": "127.0.0.1", "ORS_PORT": "18794", "ORS_NO_AUTH": "1"}
        )
        app = create_gateway_app(config=cfg)
        async with app.router.lifespan_context(app):
            conn = app.state.db_conn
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
                    {"name": "Review Regressions", "description": "Testing review fixes.", "domain_pack": "biomedical-engineering"},
                )
            )["project"]
            pid = proj["id"]
            root = Path(proj["root_path"])

            # H2: safe_read_project_file streams up to max_bytes instead of reading whole huge file
            big_rel = "results/big_output.txt"
            (root / big_rel).write_bytes(b"A" * 200_000)
            read_big = safe_read_project_file(root, big_rel, max_bytes=1024)
            assert read_big["truncated"] is True
            assert len(read_big["content"]) <= 1024

            # H1: include_results=True must skip symlinks inside results/ pointing outside project
            outside_secret = Path(tmp) / "outside_report.md"
            outside_secret.write_text("Citing [@ghost2025].\n", encoding="utf-8")
            can_symlink = True
            try:
                (root / "results" / "escaped_link.md").symlink_to(outside_secret)
            except OSError as exc:
                if getattr(exc, "winerror", None) == 1314:
                    can_symlink = False
                else:
                    raise
            (root / "results" / "local_report.md").write_text("# Local\n\nBody text.\n", encoding="utf-8")
            if can_symlink:
                aud_sym = await call(
                    "studio__run_deterministic_auditors",
                    {"project_id": pid, "include_results": True},
                )
                assert aud_sym["auditors"]["citation_verifier"]["cited_count"] == 0

            # M8: all-missing target_paths fails explicitly
            aud_missing = await call(
                "studio__run_deterministic_auditors",
                {"project_id": pid, "target_paths": ["results/does_not_exist.md"]},
            )
            assert aud_missing["auditors"]["citation_verifier"]["passed"] is False
            assert aud_missing["auditors"]["style_lint"]["passed"] is False
            assert any(
                f.get("kind") == "missing_target_path"
                for f in aud_missing["auditors"]["citation_verifier"].get("findings", [])
            )

            # M7: style_lint with include_results=True still flags missing manuscript Abstract
            (root / "manuscript" / "draft.md").write_text("# Draft\n\nBody without abstract.\n", encoding="utf-8")
            (root / "results" / "local_report.md").write_text(
                "# Report\n\n## Abstract\nNot a manuscript abstract.\nData availability. Code availability. Competing interests. Ethics. Funding.\n",
                encoding="utf-8",
            )
            aud_ms = await call(
                "studio__run_deterministic_auditors",
                {"project_id": pid, "include_results": True},
            )
            ms_kinds = {f.get("kind") for f in aud_ms["auditors"]["style_lint"].get("findings", [])}
            assert "missing_abstract" in ms_kinds
            assert "missing_data_availability" in ms_kinds

            # M3: batch_save inherits top-level purpose when item omits purpose
            bs = await call(
                "studio__manage_papers",
                {
                    "project_id": pid,
                    "action": "batch_save",
                    "purpose": "core-cited",
                    "papers": [{"title": "Inherit Purpose Paper", "doi": "10.9999/inherit.1", "year": 2025}],
                },
            )
            assert bs["saved_count"] == 1
            assert bs["results"][0]["purpose"] == "core-cited"
            assert bs["results"][0]["citation_key"].lower().startswith("ref2025")

            # M1: author backfill regenerates placeholder citation_key even WITHOUT explicit citation_key
            bf = await upsert_paper_and_link(
                conn,
                data_dir=Path(tmp),
                project_id=pid,
                project_root=root,
                title="Inherit Purpose Paper",
                authors=["Adams, Clara"],
                doi="10.9999/inherit.1",
                year=2025,
                purpose="core-cited",
            )
            assert bf["backfilled_authors"] is True
            assert bf["citation_key"].lower().startswith("adams2025")

            # M2: valid non-placeholder citation_key is NOT overwritten; conflict is reported
            valid_key = bf["citation_key"]
            conflict = await upsert_paper_and_link(
                conn,
                data_dir=Path(tmp),
                project_id=pid,
                project_root=root,
                title="Inherit Purpose Paper",
                authors=["Adams, Clara"],
                doi="10.9999/inherit.1",
                year=2025,
                purpose="core-cited",
                citation_key="overwriteAttempt2025",
            )
            assert conflict["citation_key"] == valid_key
            assert conflict.get("citation_key_conflict") is True

            # M2 (new link collision): explicit key already taken by another paper falls back & reports conflict
            dup_new = await upsert_paper_and_link(
                conn,
                data_dir=Path(tmp),
                project_id=pid,
                project_root=root,
                title="Other Paper",
                authors=["Brown, Dan"],
                doi="10.9999/other.2",
                year=2025,
                purpose="background",
                citation_key=valid_key,
            )
            assert dup_new["citation_key"] != valid_key
            assert dup_new.get("citation_key_conflict") is True

            # L6: batch_save with 0 valid papers skips bib sync
            bs_empty = await call(
                "studio__manage_papers",
                {
                    "project_id": pid,
                    "action": "batch_save",
                    "papers": [{"title": ""}],
                },
            )
            assert bs_empty["saved_count"] == 0
            assert bs_empty["bibtex"].get("skipped") is True
