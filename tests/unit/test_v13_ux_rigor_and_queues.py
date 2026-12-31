"""Unit tests for OpenResearchStudio v0.13: skills, rigor, search, verification, queues & MCP fixes."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import httpx
import pytest

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.mcp_server.studio_provider import (
    ADVISORY_TOOLS,
    LEAD_RESEARCHER_TOOLS,
    REVIEWER_TOOLS,
    STUDIO_INSTRUCTIONS,
    StudioContext,
    build_studio_mcp_server,
)
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.collision_guard import CollisionGuard
from openresearchstudio.studio.comments import add_comment, list_comments, set_comment_status
from openresearchstudio.studio.data_grading import discover_datasets, grade_csv_pilot
from openresearchstudio.studio.datasets import extract_tabular_schema
from openresearchstudio.studio.human_requests import create_human_request, resolve_human_request
from openresearchstudio.studio.journals import queue_journal_template, upload_journal_template
from openresearchstudio.studio.literature import search_europe_pmc, search_multi_source
from openresearchstudio.studio.memory import memory_record, memory_search
from openresearchstudio.studio.paper_library import (
    _index_paper_fts,
    get_next_paywall_batch,
    list_project_papers,
    queue_paywalled_papers,
    upsert_paper_and_link,
)
from openresearchstudio.studio.projects import create_project, update_project
from openresearchstudio.studio.review_packets import create_review_packet
from openresearchstudio.studio.skill_librarian import (
    skills_load,
    skills_recommend,
    sync_skill_catalog,
)
from openresearchstudio.studio.state_machine import STAGE_ALLOWED_NEXT_ACTIONS, build_next_hint

REPO_ROOT = Path(__file__).resolve().parent.parent.parent


async def _setup_db(tmp_path: Path):
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    return await open_connection(db_path)


def _make_config(tmp_path: Path) -> EnvConfig:
    return EnvConfig.from_env(
        {
            "ORS_DATA_DIR": str(tmp_path),
            "ORS_HOST": "127.0.0.1",
            "ORS_PORT": "18799",
        }
    )


async def _call_mcp_tool(sub: Any, name: str, args: dict[str, Any]) -> dict[str, Any]:
    res = await sub.call_tool(name, args)
    if getattr(res, "structured_content", None) is not None:
        return dict(res.structured_content)
    for block in getattr(res, "content", []) or []:
        text = getattr(block, "text", None)
        if text:
            return json.loads(text)
    raise AssertionError(f"Unexpected MCP result from {name}: {res!r}")


@pytest.mark.asyncio
async def test_v13_new_skills_and_exact_match_tie_breaking(tmp_path: Path) -> None:
    catalog_path = REPO_ROOT / "skill_index" / "catalog.json"
    cat = json.loads(catalog_path.read_text(encoding="utf-8"))
    assert cat["non_english"] == 5
    assert cat["quarantined"] == 0
    excluded_q = {q["id"] for q in cat.get("quarantined_skills_excluded", [])}
    assert {"scientific-agent-skills:paperclip", "scientific-agent-skills:pi-agent"}.issubset(excluded_q)
    assert not any(
        s["origin"] == "domain_pack" and s["audit_status"] == "quarantined"
        for s in cat["skills"]
    )

    conn = await _setup_db(tmp_path)
    try:
        await sync_skill_catalog(conn, catalog_path=catalog_path)
        for sid, expected_phases in (
            ("ors:comprehensive-literature-review", ("lit_review", "gap_hypothesis", "peer_review")),
            (
                "ors:dataset-independent-verification",
                ("study_and_protocol_design", "data_discovery", "live_data_collection", "full_analysis", "peer_review"),
            ),
        ):
            cur = await conn.execute(
                "SELECT origin, precedence, audit_status, language, audit_notes FROM skills WHERE id = ?",
                (sid,),
            )
            row = await cur.fetchone()
            await cur.close()
            assert row is not None, f"Missing {sid}"
            assert row["origin"] == "domain_pack"
            assert int(row["precedence"]) == 30
            assert row["audit_status"] == "verified"
            assert row["language"] == "en"
            assert row["audit_notes"] == "Clean static scan."

            loaded = await skills_load(conn, skill_id=sid, allowed_roots=[REPO_ROOT / "domain_packs"])
            assert loaded["audit_status"] == "verified"
            assert len(loaded["content"]) < 7500

            for ph in expected_phases:
                recs = await skills_recommend(conn, phase=ph, domain_pack="biomedical-engineering")
                assert any(r["id"] == sid for r in recs), f"{sid} not recommended in {ph}"

        # Exact-match tie-breaking beats higher-precedence substring match
        await conn.execute(
            """
            INSERT INTO skills (
                id, name, description, domain, phase, category, rigidity,
                origin, project_id, source_repo, license, audit_status, audit_notes,
                file_path, sha256, precedence, enabled, language, updated_at
            ) VALUES (
                'lab:fake-substr', 'my-literature-review-helper', 'Substring decoy',
                'general', 'lit_review', 'lab', 'flexible',
                'lab_overlay', NULL, 'custom_skills', 'LAB', 'verified', 'test',
                '/tmp/decoy.md', 'abc', 95, 1, 'en', '2026-01-01T00:00:00Z'
            )
            """
        )
        await conn.commit()
        recs_lit = await skills_recommend(conn, phase="lit_review", domain_pack="biomedical-engineering", limit=8)
        assert any(r["name"].lower() == "literature-review" for r in recs_lit)
        assert not any(r["id"] == "lab:fake-substr" for r in recs_lit)
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_paywall_queue_dedup_resolve_and_autoresolve(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        p1 = await create_project(conn, data_dir=tmp_path, name="Paywall One")
        p2 = await create_project(conn, data_dir=tmp_path, name="Paywall Two")

        # Dedup by DOI and URL
        q1 = await queue_paywalled_papers(
            conn,
            project_id=p1["id"],
            items=[
                {"title": "Paper A", "doi": "10.1000/Alpha", "publisher_url": "https://doi.org/10.1000/alpha"},
                {"title": "Paper A Dup", "doi": "10.1000/alpha", "publisher_url": "https://example.org/other"},
                {"title": "Paper B", "publisher_url": "https://example.org/b"},
                {"title": "Paper B Dup", "publisher_url": "https://EXAMPLE.ORG/b"},
                {"title": "Paper C", "doi": "10.1000/gamma", "publisher_url": "https://doi.org/10.1000/gamma"},
            ],
        )
        assert len(q1) == 3

        # Other project item must remain untouched by p1 operations
        q2 = await queue_paywalled_papers(
            conn,
            project_id=p2["id"],
            items=[{"title": "Paper Other", "doi": "10.1000/alpha", "publisher_url": "https://doi.org/10.1000/alpha"}],
        )
        assert len(q2) == 1

        # mark_opened transitions queued -> opened
        opened = await get_next_paywall_batch(conn, project_id=p1["id"], batch_size=2, mark_opened=True)
        assert len(opened) == 2
        assert all(it["status"] == "opened" for it in opened)

        # include_opened=True (default) returns queued+opened; include_opened=False returns queued only
        all_open = await get_next_paywall_batch(conn, project_id=p1["id"], batch_size=20, mark_opened=False, include_opened=True)
        assert len(all_open) == 3
        only_queued = await get_next_paywall_batch(conn, project_id=p1["id"], batch_size=20, mark_opened=False, include_opened=False)
        assert len(only_queued) == 1

        # Auto-resolve on upsert_paper_and_link when pdf_bytes stored
        await upsert_paper_and_link(
            conn,
            data_dir=tmp_path,
            project_id=p1["id"],
            project_root=Path(p1["root_path"]),
            title="Paper A",
            doi="10.1000/ALPHA",
            pdf_bytes=b"%PDF-1.4 paper a content",
        )
        rem_after_upload = await get_next_paywall_batch(conn, project_id=p1["id"], batch_size=20, mark_opened=False)
        assert len(rem_after_upload) == 2
        # p2 item with same DOI must still be queued
        assert len(await get_next_paywall_batch(conn, project_id=p2["id"], batch_size=20, mark_opened=False)) == 1

        # MCP tool studio__resolve_paywalled_papers & studio__get_paywall_batch
        assert "resolve_paywalled_papers" in LEAD_RESEARCHER_TOOLS
        assert "resolve_paywalled_papers" not in ADVISORY_TOOLS
        assert "resolve_paywalled_papers" not in REVIEWER_TOOLS
        assert "resolve_paywalled_papers" in STAGE_ALLOWED_NEXT_ACTIONS["lit_review"]
        assert "submit_review_report" not in STAGE_ALLOWED_NEXT_ACTIONS["peer_review"]

        ctx = StudioContext(
            data_dir=tmp_path,
            domain_packs_dir=REPO_ROOT / "domain_packs",
            collision_guard=CollisionGuard(),
            attestation=AttestationService.from_data_dir(tmp_path),
        )
        ctx.db_conn = conn
        sub = build_studio_mcp_server(ctx)

        gb = await _call_mcp_tool(sub, "studio__get_paywall_batch", {"project_id": p1["slug"]})
        assert gb["open_count"] == 2
        assert gb["queued_count"] == 1
        assert gb["opened_count"] == 1

        r_skip = await _call_mcp_tool(
            sub,
            "studio__resolve_paywalled_papers",
            {"project_id": p1["slug"], "dois": ["10.1000/gamma"], "status": "skipped", "note": "Out of scope"},
        )
        assert r_skip["updated_count"] == 1
        assert r_skip["remaining_open_count"] == 1

        r_all = await _call_mcp_tool(
            sub,
            "studio__resolve_paywalled_papers",
            {"project_id": p1["slug"], "all_open": True, "status": "resolved"},
        )
        assert r_all["updated_count"] == 1
        assert r_all["remaining_open_count"] == 0
        # p2 still unaffected
        assert len(await get_next_paywall_batch(conn, project_id=p2["id"], batch_size=20, mark_opened=False)) == 1
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_literature_cache_fulltext_and_over_500_clamp_fix(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Fulltext Test")
        root = Path(proj["root_path"])

        # Seed 505 papers to verify 500 clamp is raised to 5000
        res_first = await upsert_paper_and_link(
            conn,
            data_dir=tmp_path,
            project_id=proj["id"],
            project_root=root,
            title="Anchor Fulltext Paper",
            doi="10.1000/anchor-ft",
            pdf_bytes=b"%PDF-1.4 stub",
            sync_bib=False,
        )
        long_ft = "METHOD_TOKEN_ALPHA " + ("lorem ipsum " * 1200) + " TAIL_TOKEN_OMEGA"
        await _index_paper_fts(conn, res_first["paper_id"], full_text=long_ft)
        for i in range(504):
            pid = f"p-{i:04d}"
            await conn.execute(
                "INSERT INTO papers (id, title, authors_json, source_db, created_at) VALUES (?, ?, '[]', 'openalex', '2026-01-01T00:00:00Z')",
                (pid, f"Bulk Study {i}"),
            )
            await conn.execute(
                "INSERT INTO project_papers (project_id, paper_id, purpose, reading_status, citation_key, notes, added_at) VALUES (?, ?, 'background', 'unread', ?, '', '2026-01-01T00:00:00Z')",
                (proj["id"], pid, f"bulk{i}"),
            )
        await conn.commit()

        many = await list_project_papers(conn, proj["id"], include_abstract=False, limit=600)
        assert len(many) == 505

        ctx = StudioContext(
            data_dir=tmp_path,
            domain_packs_dir=REPO_ROOT / "domain_packs",
            collision_guard=CollisionGuard(),
            attestation=AttestationService.from_data_dir(tmp_path),
        )
        ctx.db_conn = conn
        sub = build_studio_mcp_server(ctx)

        q_res = await _call_mcp_tool(
            sub,
            "studio__query_literature_cache",
            {
                "project_id": proj["slug"],
                "paper_id": res_first["paper_id"],
                "include_fulltext": True,
                "fulltext_offset": 0,
                "fulltext_max_chars": 500,
            },
        )
        assert q_res["total"] == 1
        assert q_res["has_more"] is False
        p = q_res["papers"][0]
        assert p["has_fulltext"] is True
        assert p["fulltext_chars"] == len(long_ft)
        assert p["fulltext"].startswith("METHOD_TOKEN_ALPHA")
        assert p["fulltext_truncated"] is True

        q_page = await _call_mcp_tool(
            sub,
            "studio__query_literature_cache",
            {"project_id": proj["slug"], "limit": 100, "offset": 0},
        )
        assert q_page["total"] == 505
        assert q_page["has_more"] is True

        # read_artifact allows symlink inside literature/pdfs/ and includes PDF hint
        ra = await _call_mcp_tool(
            sub,
            "studio__read_artifact",
            {"project_id": proj["slug"], "rel_path": res_first["symlink_path"]},
        )
        assert ra["is_binary"] is True
        assert "query_literature_cache" in ra["hint"]
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_memory_comments_tasks_and_template_sibling_fixes(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Sibling Fixes")
        other = await create_project(conn, data_dir=tmp_path, name="Other Project")

        # Hyphenated FTS search + proposed visibility
        await memory_record(
            conn,
            data_dir=tmp_path,
            category="lessons_learned",
            title="Use group-kfold and multi_site splits",
            lesson="Avoid leakage across repeat visits in multi_site cohorts.",
            scope="lab",
            created_by="lead-researcher",
        )
        found_proposed = await memory_search(conn, query="group-kfold", include_proposed=True)
        assert len(found_proposed) == 1
        assert found_proposed[0]["status"] == "proposed"
        found_under = await memory_search(conn, query="multi_site", include_proposed=True)
        assert len(found_under) == 1

        # Comments status="all" & rowcount/project_id check
        c1 = await add_comment(
            conn,
            project_id=proj["id"],
            project_root=Path(proj["root_path"]),
            artifact_path="notes/00_brief.md",
            artifact_kind="text",
            anchor={},
            body="Open comment",
        )
        c2 = await add_comment(
            conn,
            project_id=proj["id"],
            project_root=Path(proj["root_path"]),
            artifact_path="notes/00_brief.md",
            artifact_kind="text",
            anchor={},
            body="Resolved comment",
        )
        await set_comment_status(conn, comment_id=c2["id"], status="resolved", project_id=proj["id"])
        all_cmts = await list_comments(conn, project_id=proj["id"], project_root=Path(proj["root_path"]), status="all")
        assert {c["id"] for c in all_cmts} == {c1["id"], c2["id"]}
        with pytest.raises(KeyError):
            await set_comment_status(conn, comment_id=c1["id"], status="resolved", project_id=other["id"])

        # Preserve human_requests response_text/response_artifact when omitted
        hr = await create_human_request(conn, project_id=proj["id"], kind="decision_or_input", title="Confirm cutoff")
        hr1 = await resolve_human_request(
            conn,
            request_id=hr["id"],
            status="fulfilled",
            response_text="Use 40 Hz",
            response_artifact="protocol/decision.md",
        )
        hr2 = await resolve_human_request(conn, request_id=hr["id"], status="fulfilled")
        assert hr2["response_text"] == hr1["response_text"] == "Use 40 Hz"
        assert hr2["response_artifact"] == hr1["response_artifact"] == "protocol/decision.md"

        # Journal template dedup & project_id scoping
        t1 = await queue_journal_template(
            conn,
            project_id=proj["id"],
            journal_id="tbme",
            journal_name="IEEE TBME",
            official_url="https://example.org/tbme",
        )
        t2 = await queue_journal_template(
            conn,
            project_id=proj["id"],
            journal_id="tbme",
            journal_name="IEEE TBME",
            official_url="https://example.org/tbme",
        )
        assert t1["id"] == t2["id"]
        with pytest.raises(KeyError):
            await upload_journal_template(
                conn,
                project_root=Path(other["root_path"]),
                template_id=t1["id"],
                filename="tpl.zip",
                data=b"zip",
                project_id=other["id"],
            )

        # MCP tools: memory_search default include_proposed, update_human_ai_task owner preservation, get_human_ai_plan status="all", resolve_comment reopen
        ctx = StudioContext(
            data_dir=tmp_path,
            domain_packs_dir=REPO_ROOT / "domain_packs",
            collision_guard=CollisionGuard(),
            attestation=AttestationService.from_data_dir(tmp_path),
        )
        ctx.db_conn = conn
        sub = build_studio_mcp_server(ctx)

        ms_res = await _call_mcp_tool(sub, "studio__memory_search", {"query": "group-kfold"})
        assert len(ms_res["entries"]) == 1

        created_t = await _call_mcp_tool(
            sub,
            "studio__update_human_ai_task",
            {"project_id": proj["slug"], "title": "Collect cohort", "owner": "human", "status": "pending"},
        )
        tid = created_t["task"]["id"]
        updated_t = await _call_mcp_tool(
            sub,
            "studio__update_human_ai_task",
            {"project_id": proj["slug"], "task_id": tid, "title": "Collect cohort", "status": "in_progress"},
        )
        assert updated_t["task"]["owner"] == "human"
        assert updated_t["task"]["status"] == "in_progress"

        plan = await _call_mcp_tool(sub, "studio__get_human_ai_plan", {"project_id": proj["slug"], "status": "all"})
        assert plan["total"] == 1
        assert len(plan["tasks"]) == 1

        reopened = await _call_mcp_tool(
            sub,
            "studio__resolve_comment",
            {"project_id": proj["slug"], "comment_id": c2["id"], "status": "open"},
        )
        assert reopened["status"] == "open"

        # build_next_hint includes new counters & nudges
        hint = await build_next_hint(conn, proj["id"])
        assert "open_templates_count" in hint
        assert "papers_count" in hint
        assert "memory_entries_count" in hint
        assert "nudges" in hint
    finally:
        await conn.close()


def test_grade_csv_pilot_blind_trust_checks(tmp_path: Path) -> None:
    # Clean 12-row CSV must still return "go"
    clean = tmp_path / "clean.csv"
    clean.write_text(
        "subject_id,score,label\n" + "\n".join(f"S{i},{i * 0.5:.2f},{i % 2}" for i in range(12)),
        encoding="utf-8",
    )
    c_card = grade_csv_pilot(clean)
    assert c_card["recommendation"] == "go"
    assert c_card["total_rows"] == 12
    assert c_card["full_scan"] is True
    assert c_card["duplicate_row_count"] == 0
    assert c_card["constant_columns"] == []
    assert c_card["discrepancies"] == []

    # Dirty semicolon CSV: duplicates, constant col, single-class collapse, sentinels, conflicting labels, expected_spec
    dirty = tmp_path / "dirty.csv"
    dirty.write_text(
        "\n".join(
            [
                "pat_id;feat;const_col;diagnosis",
                "P1;1.0;7;AD",
                "P1;1.0;7;AD",  # duplicate
                "P1;2.0;7;ad ",  # variant + repeated subject
                "P1;3.0;7;HC",  # conflicting label within P1
                "P2;?;7;AD",
                "P2;-999;7;AD",
                "P3;Inf;7;AD",
                "P3;4.0;7;AD",
                "P4;5.0;7;AD",
                "P5;6.0;7;AD",
            ]
        ),
        encoding="utf-8",
    )
    d_card = grade_csv_pilot(
        dirty,
        expected_spec={
            "expected_rows": 100,
            "expected_subjects": 50,
            "expected_columns": ["pat_id", "age"],
            "expected_classes": ["AD", "HC", "MCI"],
        },
    )
    assert d_card["detected_delimiter"] == ";"
    assert d_card["has_group_id"] is True
    assert d_card["group_id_columns"] == ["pat_id"]
    assert d_card["unique_groups"]["pat_id"] == 5
    assert d_card["rows_per_group"]["pat_id"]["max"] == 4.0
    assert d_card["duplicate_row_count"] == 1
    assert d_card["constant_columns"] == ["const_col"]
    assert d_card["sentinel_counts"]["?"] == 1
    assert d_card["sentinel_counts"]["-999"] == 1
    assert d_card["sentinel_counts"]["inf"] == 1
    assert d_card["conflicting_group_labels"]["pat_id"] == 1
    assert d_card["label_variants"]
    assert len(d_card["discrepancies"]) == 4
    assert d_card["recommendation"] != "go"

    # Single-class collapse + headerless numeric CSV
    collapse = tmp_path / "collapse.csv"
    collapse.write_text("speaker,val,label\n" + "\n".join(f"SP{i},{i},healthy" for i in range(12)), encoding="utf-8")
    col_card = grade_csv_pilot(collapse)
    assert col_card["has_group_id"] is True
    assert any("Single-class collapse" in w for w in col_card["warnings"])

    headerless = tmp_path / "noheader.data"
    headerless.write_text("\n".join(f"{i} {i * 1.5:.1f} {i % 2}" for i in range(12)), encoding="utf-8")
    hl_card = grade_csv_pilot(headerless)
    assert hl_card["detected_delimiter"] == "whitespace"
    assert hl_card["possible_headerless"] is True

    # Directory file_inventory in extract_tabular_schema
    inv_dir = tmp_path / "ds_dir"
    inv_dir.mkdir()
    (inv_dir / "a.csv").write_text("x,y\n1,2\n", encoding="utf-8")
    (inv_dir / "b.txt").write_text("notes", encoding="utf-8")
    (inv_dir / "c.txt").write_text("more notes", encoding="utf-8")
    sc = extract_tabular_schema(inv_dir)
    assert sc["file_inventory"] == {".csv": 1, ".txt": 2}
    assert sc["total_files"] == 3


@pytest.mark.asyncio
async def test_search_multi_source_dedup_merge_retraction_and_429(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)

    class _FakeResp:
        def __init__(self, status_code: int, payload: Any = None, text: str = "") -> None:
            self.status_code = status_code
            self._payload = payload
            self.text = text

        def raise_for_status(self) -> None:
            if self.status_code >= 400:
                raise httpx.HTTPStatusError(
                    f"HTTP {self.status_code}",
                    request=httpx.Request("GET", "https://example.org"),
                    response=httpx.Response(self.status_code),
                )

        def json(self) -> Any:
            return self._payload

    class _FakeAsyncClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> _FakeAsyncClient:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def get(self, url: str, params: dict[str, Any] | None = None, headers: dict[str, str] | None = None) -> _FakeResp:
            if "openalex.org" in url:
                return _FakeResp(
                    200,
                    {
                        "meta": {"count": 100},
                        "results": [
                            {
                                "title": "Shared Biomarker Study for Tremor",
                                "doi": "https://doi.org/10.1000/merge-1",
                                "publication_year": 2024,
                                "cited_by_count": 12,
                                "is_retracted": False,
                                "open_access": {"is_oa": False, "oa_url": None},
                                "abstract_inverted_index": {"Short": [0], "abs": [1]},
                                "authorships": [{"author": {"display_name": "Ada Lovelace"}}],
                                "primary_location": {"landing_page_url": "https://doi.org/10.1000/merge-1"},
                            }
                        ],
                    },
                )
            if "ebi.ac.uk/europepmc" in url:
                return _FakeResp(
                    200,
                    {
                        "hitCount": 42,
                        "resultList": {
                            "result": [
                                {
                                    "title": "Shared Biomarker Study for Tremor",
                                    "doi": "10.1000/merge-1",
                                    "pmid": "998877",
                                    "pmcid": "PMC12345",
                                    "pubYear": "2024",
                                    "citedByCount": 55,
                                    "isOpenAccess": "Y",
                                    "abstractText": "Much longer detailed full abstract covering methods and results clearly.",
                                    "pubTypeList": {"pubType": ["Journal Article", "Retracted Publication"]},
                                }
                            ]
                        },
                    },
                )
            if "api.semanticscholar.org" in url:
                return _FakeResp(429, {"message": "Too Many Requests"})
            if "api.crossref.org" in url:
                return _FakeResp(200, {"message": {"total-results": 0, "items": []}})
            raise AssertionError(f"Unexpected URL: {url}")

    monkeypatch.setattr(httpx, "AsyncClient", _FakeAsyncClient)

    # Europe PMC direct retraction check
    async with _FakeAsyncClient() as fc:
        epmc_rows = await search_europe_pmc(fc, "tremor", limit=5)  # type: ignore[arg-type]
        assert len(epmc_rows) == 1
        assert epmc_rows[0]["is_retracted"] is True

    # Multi-source merge + stats + S2 429 grace
    res = await search_multi_source(
        "tremor biomarker",
        sources=("openalex", "europe_pmc", "crossref", "semantic_scholar"),
        limit_per_source=20,
        page=1,
        year_from=2020,
        sort="citations",
    )
    assert len(res["papers"]) == 1
    merged = res["papers"][0]
    assert merged["citation_count"] == 55
    assert "Much longer detailed" in merged["abstract"]
    assert merged["is_oa"] is True
    assert merged["oa_pdf_url"] == "https://europepmc.org/articles/PMC12345?pdf=render"
    assert merged["is_retracted"] is True
    assert res["paywalled_candidates"] == []
    assert res["source_stats"]["openalex"]["total_hits"] == 100
    assert res["source_stats"]["openalex"]["has_more"] is True
    assert res["source_stats"]["europe_pmc"]["total_hits"] == 42
    assert any(e["source"] == "semantic_scholar" and "429" in e["error"] for e in res["errors"])

    # OpenML URL-encoding preserves full multi-word query
    seen_urls: list[str] = []

    class _FakeDsClient:
        async def __aenter__(self) -> _FakeDsClient:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def get(self, url: str, params: dict[str, Any] | None = None) -> _FakeResp:
            seen_urls.append(url)
            if "zenodo" in url:
                return _FakeResp(200, {"hits": {"hits": []}})
            if "huggingface" in url:
                return _FakeResp(200, [])
            return _FakeResp(200, {"data": {"dataset": []}})

    monkeypatch.setattr(httpx, "AsyncClient", _FakeDsClient)
    await discover_datasets("parkinson voice")
    assert any("parkinson%20voice" in u for u in seen_urls)


@pytest.mark.asyncio
async def test_instructions_and_review_packets_v13() -> None:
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
        assert required in STUDIO_INSTRUCTIONS, f"Missing {required!r} in STUDIO_INSTRUCTIONS"

    import tempfile

    with tempfile.TemporaryDirectory() as td:
        tmp_path = Path(td)
        conn = await _setup_db(tmp_path)
        try:
            proj = await create_project(conn, data_dir=tmp_path, name="Review Check")
            pkt = await create_review_packet(conn, project_id=proj["id"], project_slug=proj["slug"], mcp_url="http://localhost/mcp")
            by_role = {r["role"]: r["prompt"] for r in pkt["roles"]}
            assert "literature/search_log.md" in by_role["clinical_associate_editor"]
            assert "protocol/dataset_verification.md" in by_role["statistical_methods_reviewer"]
            assert "magic-number" in by_role["statistical_methods_reviewer"]
            assert "method/parameter provenance" in by_role["statistical_methods_reviewer"]
            assert "has_fulltext=True" in by_role["forensic_numerical_citation_auditor"]
            assert "studio__submit_review_report" in by_role["clinical_associate_editor"]
        finally:
            await conn.close()


@pytest.mark.asyncio
async def test_v13_rest_contracts_multifile_paywall_fileraw_and_livestatus(tmp_path: Path) -> None:
    cfg = _make_config(tmp_path)
    app = create_gateway_app(config=cfg)
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:18799") as ac:
            conn = app.state.db_conn
            proj = await create_project(conn, data_dir=tmp_path, name="REST v13 Study")
            arch = await create_project(conn, data_dir=tmp_path, name="Archived Study")
            await update_project(conn, id_or_slug=arch["id"], data_dir=tmp_path, workflow_status="archived")

            # 1. Multi-file fulfill-upload (file_upload) + single legacy file=
            hr_multi = await create_human_request(
                conn,
                project_id=proj["id"],
                kind="file_upload",
                title="Upload protocol files",
                destination_hint="protocol",
            )
            r_multi = await ac.post(
                f"/api/v1/studio/human-requests/{hr_multi['id']}/fulfill-upload",
                files=[
                    ("files", ("a.txt", b"alpha", "text/plain")),
                    ("files", ("b.txt", b"beta", "text/plain")),
                ],
                data={"note": "Two files uploaded"},
            )
            assert r_multi.status_code == 200
            md = r_multi.json()
            assert md["request"]["status"] == "fulfilled"
            assert md["request"]["response_meta"]["count"] == 2
            assert md["request"]["response_meta"]["uploaded_files"] == ["a.txt", "b.txt"]
            assert len(md["results"]) == 2
            assert md["result"] == md["results"][0]
            assert (Path(proj["root_path"]) / "protocol" / "a.txt").exists()
            assert (Path(proj["root_path"]) / "protocol" / "b.txt").exists()

            # Legacy single file=
            hr_single = await create_human_request(
                conn,
                project_id=proj["id"],
                kind="file_upload",
                title="Single upload",
                destination_hint="notes",
            )
            r_single = await ac.post(
                f"/api/v1/studio/human-requests/{hr_single['id']}/fulfill-upload",
                files={"file": ("single.txt", b"one", "text/plain")},
            )
            assert r_single.status_code == 200
            assert r_single.json()["request"]["response_artifact"] == "notes/single.txt"
            assert r_single.json()["request"]["response_meta"]["count"] == 1

            # 2 & 3. Paywall PATCH + POST /resolve + gate_1_direction counts opened
            queued = await queue_paywalled_papers(
                conn,
                project_id=proj["id"],
                items=[
                    {"title": "PW One", "doi": "10.1000/pw1", "publisher_url": "https://doi.org/10.1000/pw1"},
                    {"title": "PW Two", "doi": "10.1000/pw2", "publisher_url": "https://doi.org/10.1000/pw2"},
                ],
            )
            r_patch = await ac.patch(
                f"/api/v1/studio/projects/{proj['slug']}/paywall-queue/{queued[0]['id']}",
                json={"status": "opened", "note": "Opened in browser"},
            )
            assert r_patch.status_code == 200
            assert r_patch.json()["updated_count"] == 1
            assert r_patch.json()["remaining_open_count"] == 2

            # gate_1_direction counts BOTH queued and opened
            r_g1 = await ac.get(f"/api/v1/studio/projects/{proj['slug']}/gate-packet/gate_1_direction")
            assert r_g1.status_code == 200
            assert r_g1.json()["snapshot"]["paywall_open_count"] == 2

            r_res = await ac.post(
                f"/api/v1/studio/projects/{proj['slug']}/paywall-queue/resolve",
                json={"all_open": True, "status": "skipped", "note": "Superseded"},
            )
            assert r_res.status_code == 200
            assert r_res.json()["updated_count"] == 2
            assert r_res.json()["remaining_open_count"] == 0

            # 4. POST /projects/{ref}/lit-search accepts expanded LitSearchIn
            r_ls = await ac.post(
                f"/api/v1/studio/projects/{proj['slug']}/lit-search",
                json={
                    "query": "parkinson gait",
                    "limit_per_source": 30,
                    "sources": ["openalex", "crossref"],
                    "page": 2,
                    "year_from": 2020,
                    "year_to": 2026,
                    "sort": "citations",
                },
            )
            assert r_ls.status_code == 200
            assert r_ls.json()["sources_queried"] == ["openalex", "crossref"]
            assert r_ls.json()["page"] == 2

            # 5. file-raw serves symlink inside literature/pdfs/ pointing into data_dir/library/papers, blocks escape
            paper = await upsert_paper_and_link(
                conn,
                data_dir=tmp_path,
                project_id=proj["id"],
                project_root=Path(proj["root_path"]),
                title="Serveable PDF",
                doi="10.1000/serve-pdf",
                pdf_bytes=b"%PDF-1.4 serve me",
            )
            r_ok = await ac.get(f"/api/v1/studio/projects/{proj['slug']}/file-raw?path={paper['symlink_path']}")
            assert r_ok.status_code == 200
            assert r_ok.content == b"%PDF-1.4 serve me"

            outside_secret = tmp_path / "outside.txt"
            outside_secret.write_text("SECRET", encoding="utf-8")
            bad_link = Path(proj["root_path"]) / "literature" / "pdfs" / "escape.pdf"
            try:
                os.symlink(outside_secret, bad_link)
            except OSError:
                bad_link = None
            if bad_link is not None:
                r_bad = await ac.get(f"/api/v1/studio/projects/{proj['slug']}/file-raw?path=literature/pdfs/escape.pdf")
                assert r_bad.status_code == 403

            # 6. live-status filters archived projects, includes revision_requested gates, exposes exact counts
            await create_human_request(conn, project_id=arch["id"], kind="manual_action", title="Hidden archived req")
            await memory_record(
                conn,
                data_dir=tmp_path,
                category="lessons_learned",
                title="Archived proposed memory",
                lesson="Should not show in active count",
                scope="project",
                project_id=arch["id"],
            )
            await conn.execute(
                "UPDATE memory_entries SET status = 'proposed' WHERE project_id = ?",
                (arch["id"],),
            )
            await conn.execute(
                "UPDATE gates SET status = 'revision_requested' WHERE project_id = ? AND gate_key = 'gate_1_direction'",
                (proj["id"],),
            )
            await conn.commit()

            for i in range(12):
                await create_human_request(conn, project_id=proj["id"], kind="manual_action", title=f"Req {i}")

            r_live = await ac.get("/api/v1/studio/live-status")
            assert r_live.status_code == 200
            att = r_live.json()["attention"]
            assert att["open_human_requests_count"] == 12
            assert len(att["open_human_requests"]) == 10
            assert all(hr["project_id"] != arch["id"] for hr in att["open_human_requests"])
            assert att["proposed_memories"] == 0
            assert att["pending_gates_count"] == 1
            assert att["pending_gates"][0]["status"] == "revision_requested"

            r_hr = await ac.get("/api/v1/studio/human-requests")
            assert r_hr.status_code == 200
            assert any(g["status"] == "revision_requested" for g in r_hr.json()["pending_gates"])
