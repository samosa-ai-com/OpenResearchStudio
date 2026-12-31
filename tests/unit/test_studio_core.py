"""Unit tests for OpenResearchStudio core engine, security, auditors & memory."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from openresearchstudio.app import _display_base_url
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.auditors.citation_verifier import audit_citations
from openresearchstudio.studio.auditors.integrity_auditor import audit_integrity
from openresearchstudio.studio.auditors.numeric_diff import audit_numeric_diff
from openresearchstudio.studio.auditors.phi_scanner import scan_columns, scan_text
from openresearchstudio.studio.auditors.style_lint import audit_style
from openresearchstudio.studio.collision_guard import CollisionGuard
from openresearchstudio.studio.comments import add_comment, list_comments, set_comment_status
from openresearchstudio.studio.data_grading import grade_csv_pilot
from openresearchstudio.studio.datasets import (
    browse_local_fs,
    copy_local_dataset,
    find_tabular_file_for_pilot,
    get_dataset,
    ingest_uploaded_dataset,
    link_local_dataset,
    move_dataset_between_projects,
    unregister_dataset,
    update_dataset,
)
from openresearchstudio.studio.host_resources import check_preflight_budget, get_host_resources
from openresearchstudio.studio.journals import (
    export_submission_bundle,
    load_journals,
    match_journals,
)
from openresearchstudio.studio.literature import _clean_html_text, _is_junk_title, search_europe_pmc
from openresearchstudio.studio.memory import (
    memory_counts,
    memory_forget,
    memory_record,
    memory_search,
    memory_set_status,
)
from openresearchstudio.studio.paper_library import (
    get_next_paywall_batch,
    queue_paywalled_papers,
    resolve_paywall_upload,
    upsert_paper_and_link,
)
from openresearchstudio.studio.path_security import PathAccessError, resolve_within_root
from openresearchstudio.studio.preferences import get_studio_preferences, update_studio_preferences
from openresearchstudio.studio.projects import (
    create_project,
    create_project_folder,
    delete_project,
    delete_project_path,
    ensure_data_root_structure,
    inspect_git_commit,
    list_git_commits,
    list_project_directories,
    list_project_files,
    move_project_path,
    revert_git_commit,
    safe_read_project_file,
    save_uploaded_project_file,
    update_project,
    write_project_file_guarded,
)
from openresearchstudio.studio.provenance import compare_manifests, hash_directory
from openresearchstudio.studio.skill_librarian import (
    _parse_frontmatter,
    bulk_toggle_skills,
    query_skills_catalog,
    set_skill_enabled,
    skills_load,
    skills_recommend,
    skills_search,
    sync_skill_catalog,
)
from openresearchstudio.studio.state_machine import (
    GateRequiredError,
    build_next_hint,
    propose_study_pivot,
    require_gate_approved,
)


async def _setup_db(tmp_path: Path):
    ensure_data_root_structure(tmp_path)
    db_path = tmp_path / "test.db"
    await run_migrations(db_path)
    return await open_connection(db_path)


def test_path_security_blocks_traversal(tmp_path: Path) -> None:
    root = tmp_path / "proj"
    root.mkdir()
    with pytest.raises(PathAccessError):
        resolve_within_root(root, "../secret.txt")
    with pytest.raises(PathAccessError):
        resolve_within_root(root, "/etc/passwd")
    assert resolve_within_root(root, "notes/a.md") == (root / "notes/a.md").resolve()


def test_provenance_hashing_and_diff(tmp_path: Path) -> None:
    d = tmp_path / "bundle"
    d.mkdir()
    (d / "a.txt").write_text("hello", encoding="utf-8")
    snap1 = hash_directory(d)
    (d / "a.txt").write_text("hello world", encoding="utf-8")
    snap2 = hash_directory(d)
    assert snap1["root_hash"] != snap2["root_hash"]
    diff = compare_manifests(snap1["manifest"], snap2["manifest"])
    assert "file:a.txt" in diff["changed"]


def test_attestation_hmac_sign_and_verify(tmp_path: Path) -> None:
    att = AttestationService.from_data_dir(tmp_path)
    payload = {"gate": "gate_1_direction", "decision": "approved"}
    sig = att.sign(payload)
    assert att.verify(payload, sig)
    assert not att.verify({"gate": "gate_1_direction", "decision": "rejected"}, sig)


def test_collision_guard_8s_grace() -> None:
    guard = CollisionGuard(grace_ms=8000)
    guard.record_human_edit("p1", "manuscript/main.tex", now_monotonic=100.0)
    blocked = guard.check_agent_write("p1", "manuscript/main.tex", now_monotonic=103.0)
    assert not blocked.allowed
    assert blocked.retry_after_ms >= 4999
    ok = guard.check_agent_write("p1", "manuscript/main.tex", now_monotonic=109.0)
    assert ok.allowed


def test_host_resources_and_preflight(tmp_path: Path) -> None:
    res = get_host_resources(tmp_path)
    assert res["cpu_cores_logical"] >= 1
    assert res["ram_total_gb"] > 0
    bad = check_preflight_budget(data_dir=tmp_path, required_disk_gb=999999.0)
    assert not bad["ok"]
    assert bad["blockers"]


def test_phi_scanner_and_csv_pilot(tmp_path: Path) -> None:
    hits = scan_columns(["subject_id", "mrn", "dob", "score"])
    assert {h["column"] for h in hits} == {"mrn", "dob"}
    text_hits = scan_text("Patient SSN 123-45-6789 DOB: 01/02/2010")
    assert len(text_hits) >= 2

    csv_file = tmp_path / "pilot.csv"
    csv_file.write_text("subject_id,score,label\n" + "\n".join(f"S{i},{i*0.1:.2f},{i%2}" for i in range(25)), encoding="utf-8")
    card = grade_csv_pilot(csv_file)
    assert card["has_group_id"] is True
    assert card["recommendation"] == "go"


def test_all_five_auditors(tmp_path: Path) -> None:
    proj = tmp_path / "proj"
    (proj / "manuscript").mkdir(parents=True)
    (proj / "results").mkdir()
    (proj / "literature").mkdir()
    (proj / "src").mkdir()

    # Citation verifier catches missing/unverified
    (proj / "manuscript" / "main.tex").write_text(
        r"""
\begin{abstract}Short test abstract.\end{abstract}
See \cite{good2025} and \cite{ghost2026}.
<!-- ors-num: results/metrics.json::auc:.3f -->0.850<!-- /ors-num -->
Ethics / IRB approved. Data availability: public. Conflict of interest: none. ICMJE AI-use disclosure included.
""",
        encoding="utf-8",
    )
    (proj / "manuscript" / "refs.bib").write_text("@article{good2025, doi={10.1000/good}}\n", encoding="utf-8")
    (proj / "literature" / "verified_epmc.json").write_text(
        json.dumps([{"citation_key": "good2025", "doi": "10.1000/good"}]),
        encoding="utf-8",
    )
    cit = audit_citations(proj)
    assert not cit["passed"]
    assert any(f["citation_key"] == "ghost2026" for f in cit["findings"])

    # Numeric diff catches rounding/value mismatch
    (proj / "results" / "metrics.json").write_text(json.dumps({"auc": 0.9124}), encoding="utf-8")
    num = audit_numeric_diff(proj)
    assert not num["passed"]
    assert num["findings"][0]["expected"] == "0.912"

    # Style lint passes
    sty = audit_style(proj, abstract_max_words=250)
    assert sty["passed"]

    # Integrity auditor catches synthetic generator + leakage + hardcoded dict
    (proj / "src" / "train.py").write_text(
        "from sklearn.datasets import make_classification\n"
        "from sklearn.model_selection import train_test_split\n"
        "X, y = make_classification(n_samples=100)\n"
        "patient_id = [1]*100\n"
        "train_test_split(X, y)\n"
        "scores = {'auc': 0.95, 'accuracy': 0.92}\n",
        encoding="utf-8",
    )
    integ = audit_integrity(proj)
    assert not integ["passed"]
    kinds = {f["kind"] for f in integ["findings"]}
    assert "synthetic_generator" in kinds
    assert "possible_patient_leakage" in kinds
    assert "hardcoded_metrics_dict" in kinds


@pytest.mark.asyncio
async def test_project_gates_pivot_comments_and_data_write_lock(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Test Study")
        root = Path(proj["root_path"])
        assert (root / "AGENTS.md").exists()
        assert (root / "CLAUDE.md").exists()
        assert (root / "HANDOFF.md").exists()
        assert (root / "execution_boundary.yaml").exists()

        # Hard Gate 1 block
        with pytest.raises(GateRequiredError) as exc_info:
            await require_gate_approved(conn, project_id=proj["id"], project_slug=proj["slug"], target_stage="full_analysis")
        assert exc_info.value.payload["status"] == "GATE_REQUIRED"

        # Data Write-Lock blocks agents from writing raw files into data/
        guard = CollisionGuard()
        with pytest.raises(PermissionError, match="DATA_WRITE_LOCK"):
            write_project_file_guarded(
                project=proj,
                rel_path="data/fake.csv",
                content="a,b\n1,2\n",
                collision_guard=guard,
                actor_role="lead-researcher",
            )

        # Agent write creates revertible git commit
        w1 = write_project_file_guarded(
            project=proj,
            rel_path="notes/a.md",
            content="v1",
            collision_guard=guard,
            actor_role="lead-researcher",
            commit_message="add note v1",
        )
        assert w1["status"] == "ok" and w1["git_commit_sha"]
        revert_git_commit(root, w1["git_commit_sha"])
        assert not (root / "notes/a.md").exists()

        # Universal anchored comment + stale_anchor detection on file change
        (root / "figures" / "fig1.png").write_bytes(b"PNGv1")
        cmt = await add_comment(
            conn,
            project_id=proj["id"],
            project_root=root,
            artifact_path="figures/fig1.png",
            artifact_kind="image",
            anchor={"x_pct": 25.0, "y_pct": 60.0},
            body="Fix axis label",
        )
        assert not cmt["stale_anchor"]
        (root / "figures" / "fig1.png").write_bytes(b"PNGv2-updated")
        listed = await list_comments(conn, project_id=proj["id"], project_root=root)
        assert listed[0]["stale_anchor"] is True
        await set_comment_status(conn, comment_id=cmt["id"], status="resolved")

        # Pivot re-opens gates
        rev = await propose_study_pivot(
            conn,
            project_id=proj["id"],
            revision_type="pivot",
            impact_class="Class A",
            title="Switch endpoint",
            rationale="Recruitment cap",
            options=[{"id": "opt1", "label": "Use secondary outcome"}],
        )
        assert rev["impact_class"] == "Class A"

        hint = await build_next_hint(conn, proj["id"])
        assert hint["current_phase"] == "init"
        assert "recommended_skills" in hint
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_datasets_phi_block_and_cross_project_move(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    att = AttestationService.from_data_dir(tmp_path)
    try:
        p1 = await create_project(conn, data_dir=tmp_path, name="Proj One")
        p2 = await create_project(conn, data_dir=tmp_path, name="Proj Two")
        ds = await ingest_uploaded_dataset(
            conn,
            data_dir=tmp_path,
            attestation=att,
            project_id=p1["id"],
            name="Restricted Cohort",
            filename="cohort.csv",
            raw_bytes=b"mrn,age\n123456,10\n",
            privacy_tier="restricted-phi",
        )
        cloud_view = await get_dataset(conn, ds["id"], allow_raw_rows=False, token_clearance="cloud")
        assert cloud_view["schema"].get("phi_egress_blocked") is True
        assert cloud_view["schema"]["sample_rows"] == []

        local_view = await get_dataset(conn, ds["id"], allow_raw_rows=False, token_clearance="local-only")
        assert len(local_view["schema"]["sample_rows"]) == 1

        await move_dataset_between_projects(conn, dataset_id=ds["id"], from_project_id=p1["id"], to_project_id=p2["id"])
        moved = await get_dataset(conn, ds["id"], allow_raw_rows=True)
        assert [p["project_id"] for p in moved["projects"]] == [p2["id"]]
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_dedup_paper_library_and_paywall_batch_cap(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        p1 = await create_project(conn, data_dir=tmp_path, name="Alpha")
        p2 = await create_project(conn, data_dir=tmp_path, name="Beta")
        pdf = b"%PDF-1.4 dummy-paper-bytes"
        r1 = await upsert_paper_and_link(
            conn, data_dir=tmp_path, project_id=p1["id"], project_root=Path(p1["root_path"]),
            title="Shared Paper", doi="10.1000/shared", pdf_bytes=pdf, purpose="core-cited",
        )
        r2 = await upsert_paper_and_link(
            conn, data_dir=tmp_path, project_id=p2["id"], project_root=Path(p2["root_path"]),
            title="Shared Paper", doi="10.1000/shared", pdf_bytes=pdf, purpose="protocol-advisory",
        )
        assert r1["paper_id"] == r2["paper_id"]
        assert r2["deduplicated"] is True
        stored_blobs = list((tmp_path / "library" / "papers").rglob("*.pdf"))
        assert len(stored_blobs) == 1  # Zero duplication!

        # Paywall queue batch capped at 10
        await queue_paywalled_papers(
            conn,
            project_id=p1["id"],
            items=[{"title": f"Gated {i}", "doi": f"10.1000/g{i}", "publisher_url": f"https://doi.org/10.1000/g{i}"} for i in range(15)],
        )
        b1 = await get_next_paywall_batch(conn, project_id=p1["id"], batch_size=50, mark_opened=True)
        assert len(b1) == 10
        resolved = await resolve_paywall_upload(
            conn, data_dir=tmp_path, project_id=p1["id"], project_root=Path(p1["root_path"]),
            queue_id=b1[0]["id"], filename="g0.pdf", pdf_bytes=b"%PDF-1.4 gated-0",
        )
        assert resolved["resolved_queue_id"] == b1[0]["id"]
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_memory_phi_firewall_and_skill_librarian(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        # PHI firewall blocks lab-scope SSN
        with pytest.raises(PermissionError, match="PHI_FIREWALL_BLOCKED"):
            await memory_record(
                conn, data_dir=tmp_path, category="lessons_learned",
                title="Bad Note", lesson="SSN 123-45-6789 leaked", scope="lab", created_by="lead-researcher",
            )
        m = await memory_record(
            conn, data_dir=tmp_path, category="lessons_learned",
            title="Always group CV by subject", lesson="Use GroupKFold on repeated trials.", scope="lab", created_by="human",
        )
        found = await memory_search(conn, query="GroupKFold", scope="lab")
        assert any(x["id"] == m["id"] for x in found)
        assert await memory_forget(conn, m["id"])

        # Skill Librarian indexes repo catalog with exact uniqueness & language defaults
        repo_root = Path(__file__).resolve().parent.parent.parent
        catalog_path = repo_root / "skill_index" / "catalog.json"
        raw_catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
        stats = await sync_skill_catalog(conn, catalog_path=catalog_path)
        assert stats["total_rows"] == len(raw_catalog["skills"])
        cur = await conn.execute("SELECT COUNT(*) AS cnt FROM skills")
        db_total = int((await cur.fetchone())["cnt"])
        await cur.close()
        assert db_total == len(raw_catalog["skills"])
        assert stats["non_english"] == 5
        assert stats["disabled"] >= stats["non_english"]
        cur_en = await conn.execute("SELECT COUNT(*) AS cnt FROM skills WHERE language != 'en' AND enabled = 0")
        assert int((await cur_en.fetchone())["cnt"]) == 5
        await cur_en.close()

        # Non-English skills are excluded from default enabled search, visible when filtered
        zh_enabled = await skills_search(conn, language="zh", enabled_filter="enabled", limit=20)
        assert zh_enabled == []
        zh_page = await query_skills_catalog(conn, language="zh", enabled_filter="disabled", limit=20)
        assert zh_page["total"] == 5
        assert zh_page["counts"]["non_english"] == 5
        zh_names = {s["name"] for s in zh_page["skills"]}
        assert "nsfc-grant-writer" in zh_names
        assert "paper-review-zh-cn" in zh_names
        assert "academic-abstract-refiner" not in zh_names

        # CJK search matches disabled Chinese skill when requested
        cjk_hits = await query_skills_catalog(conn, query="审稿", enabled_filter="all")
        assert any(s["name"] == "paper-review-zh-cn" for s in cjk_hits["skills"])

        # Explicit enable persists across sync_skill_catalog even when include_non_english_skills is False
        await set_skill_enabled(conn, "medical-research-skills:nsfc-grant-writer", True)
        await sync_skill_catalog(conn, catalog_path=catalog_path)
        zh_after_sync = await skills_search(conn, language="zh", enabled_filter="enabled", limit=20)
        assert [s["id"] for s in zh_after_sync] == ["medical-research-skills:nsfc-grant-writer"]

        # Turning on include_non_english_skills enables remaining non-overridden non-English skills
        await update_studio_preferences(conn, {"include_non_english_skills": True})
        zh_all_on = await skills_search(conn, language="zh", enabled_filter="enabled", limit=20)
        assert len(zh_all_on) == 5

        # Explicit override stays respected when flipping global pref back off
        await update_studio_preferences(conn, {"include_non_english_skills": False})
        zh_after_off = await skills_search(conn, language="zh", enabled_filter="enabled", limit=20)
        assert [s["id"] for s in zh_after_off] == ["medical-research-skills:nsfc-grant-writer"]

        # Bulk toggle presets
        res_off_ne = await bulk_toggle_skills(conn, preset="disable_non_english")
        assert res_off_ne["counts"]["non_english"] == 5
        assert await skills_search(conn, language="non_en", enabled_filter="enabled", limit=20) == []
        res_personas = await bulk_toggle_skills(conn, preset="disable_personas")
        assert res_personas["updated_count"] > 100
        assert await skills_search(conn, category="persona", enabled_filter="enabled", limit=20) == []
        res_bio = await bulk_toggle_skills(conn, preset="biomedical_core")
        assert res_bio["counts"]["enabled"] > 500
        res_en = await bulk_toggle_skills(conn, preset="enable_all_english")
        assert res_en["counts"]["enabled"] == len(raw_catalog["skills"]) - raw_catalog["non_english"] - raw_catalog["quarantined"]

        # Default search & load still work
        hits = await skills_search(conn, query="leakage")
        assert any("leakage-free-ml-training" in h["name"] for h in hits)
        loaded = await skills_load(
            conn,
            skill_id="ors:leakage-free-ml-training",
            allowed_roots=[repo_root / "domain_packs", repo_root / "bundled_skills"],
            max_chars=1200,
        )
        assert "GroupKFold" in loaded["content"]
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_fs_browser_local_ingest_memory_filters_and_preferences(tmp_path: Path) -> None:
    # Build mock local directory with normal file, subdir, hidden file, and sensitive files
    browse_root = tmp_path / "workspace"
    (browse_root / "sub").mkdir(parents=True)
    (browse_root / "data.csv").write_text("id,val\n1,42\n", encoding="utf-8")
    (browse_root / ".hidden").write_text("secret", encoding="utf-8")
    (browse_root / "master.key").write_text("nope", encoding="utf-8")
    ssh_dir = browse_root / ".ssh"
    ssh_dir.mkdir()
    (ssh_dir / "id_ed25519").write_text("PRIVATE KEY", encoding="utf-8")
    (ssh_dir / "cert.pem").write_text("PEM", encoding="utf-8")

    listing = browse_local_fs(str(browse_root), show_hidden=False, data_dir=tmp_path)
    names = [e["name"] for e in listing["entries"]]
    assert names == ["sub", "data.csv"]  # dirs first, hidden & master.key excluded
    assert listing["breadcrumbs"][-1]["path"] == str(browse_root.resolve())
    assert any(r["label"] == "Studio Data" for r in listing["quick_roots"])

    listing_hidden = browse_local_fs(str(browse_root), show_hidden=True, data_dir=tmp_path)
    hidden_names = [e["name"] for e in listing_hidden["entries"]]
    assert ".hidden" in hidden_names
    assert "master.key" not in hidden_names

    listing_ssh = browse_local_fs(str(ssh_dir), show_hidden=True, data_dir=tmp_path)
    assert listing_ssh["entries"] == []

    import sys

    if sys.platform == "win32":
        import os

        with pytest.raises(PermissionError):
            browse_local_fs(os.environ.get("SystemRoot", r"C:\Windows"))
        with pytest.raises(PermissionError):
            browse_local_fs(os.environ.get("ProgramFiles", r"C:\Program Files"))
    else:
        with pytest.raises(PermissionError):
            browse_local_fs("/proc")
        with pytest.raises(PermissionError):
            browse_local_fs("/sys")
        with pytest.raises(PermissionError):
            browse_local_fs("/dev")

    conn = await _setup_db(tmp_path)
    att = AttestationService.from_data_dir(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Local Ingest Study")

        # Link local file
        linked = await link_local_dataset(
            conn,
            attestation=att,
            project_id=proj["id"],
            name="Linked CSV",
            local_path=browse_root / "data.csv",
            privacy_tier="deidentified",
        )
        assert linked["storage_mode"] == "linked"

        # Copy local directory (skips sensitive master.key & .ssh/id_ed25519)
        copied = await copy_local_dataset(
            conn,
            data_dir=tmp_path,
            attestation=att,
            project_id=proj["id"],
            name="Copied Dir",
            local_path=browse_root,
            privacy_tier="public",
        )
        assert copied["storage_mode"] == "managed"
        assert copied["source_kind"] == "local_copy"
        copied_files = [p.name for p in Path(copied["local_path"]).rglob("*") if p.is_file()]
        assert "data.csv" in copied_files
        assert "master.key" not in copied_files
        assert "id_ed25519" not in copied_files

        # Memory filters (human vs agent, status, sort, counts)
        m_h = await memory_record(
            conn,
            data_dir=tmp_path,
            category="preferences",
            title="Beta preference",
            lesson="Prefer crisp figures.",
            scope="lab",
            created_by="human",
        )
        m_a = await memory_record(
            conn,
            data_dir=tmp_path,
            category="lessons_learned",
            title="Alpha lesson",
            lesson="Check calibration curve.",
            scope="lab",
            created_by="lead-researcher",
        )
        await memory_set_status(conn, m_h["id"], "archived")

        counts = await memory_counts(conn)
        assert counts["total"] == 2
        assert counts["human_authored"] == 1
        assert counts["agent_authored"] == 1
        assert counts["proposed"] == 1
        assert counts["archived"] == 1

        only_agent = await memory_search(conn, author="agent", status="proposed")
        assert [e["id"] for e in only_agent] == [m_a["id"]]
        assert only_agent[0]["created_by"] == "lead-researcher"

        all_sorted = await memory_search(conn, status="all", sort="title_asc")
        assert [e["title"] for e in all_sorted] == ["Alpha lesson", "Beta preference"]

        # Preferences round-trip
        defaults = await get_studio_preferences(conn)
        assert defaults["active_model_preset"] == "byok"
        assert defaults["include_non_english_skills"] is False
        updated = await update_studio_preferences(
            conn,
            {
                "active_model_preset": "local-ollama",
                "preset_base_urls": {"local-ollama": "http://127.0.0.1:11434/v1"},
            },
        )
        assert updated["active_model_preset"] == "local-ollama"
        assert updated["preset_base_urls"]["local-ollama"] == "http://127.0.0.1:11434/v1"
    finally:
        await conn.close()


def test_journal_matcher() -> None:
    repo_root = Path(__file__).resolve().parent.parent.parent
    journals = load_journals(repo_root / "domain_packs", domain_pack="biomedical-engineering")
    assert len(journals) == 8
    all_journals = load_journals(repo_root / "domain_packs")
    assert len(all_journals) == 69
    ranked = match_journals(journals, keywords=["kinematics", "rehabilitation", "eeg"], preferred_format="latex")
    assert ranked[0]["id"] in {"ieee_tnsre", "ieee_tbme"}


def test_numeric_diff_dual_schemas_and_unparsed_manifest(tmp_path: Path) -> None:
    ms = tmp_path / "manuscript"
    res = tmp_path / "results"
    ms.mkdir()
    res.mkdir()
    (res / "metrics.json").write_text(json.dumps({"auc": 0.91234, "n": 42}), encoding="utf-8")

    # Legacy list schema
    (ms / "numeric_links.json").write_text(
        json.dumps([{"source_file": "results/metrics.json", "field": "auc", "reported": "0.912", "format": ".3f", "label": "auc"}]),
        encoding="utf-8",
    )
    out_legacy = audit_numeric_diff(tmp_path)
    assert out_legacy["passed"] is True
    assert out_legacy["checked_count"] == 1

    # Object {"links": [...]} schema with tolerance
    (ms / "numeric_links.json").write_text(
        json.dumps(
            {
                "links": [
                    {"label": "auc", "source": "results/metrics.json::auc", "reported_value": 0.9124, "tolerance": 0.0005},
                    {"label": "n", "source": "results/metrics.json::n", "reported_value": 42, "tolerance": 0.0005},
                ]
            }
        ),
        encoding="utf-8",
    )
    out_obj = audit_numeric_diff(tmp_path)
    assert out_obj["passed"] is True
    assert out_obj["checked_count"] == 2

    # Tolerance failure
    (ms / "numeric_links.json").write_text(
        json.dumps({"links": [{"label": "auc", "source": "results/metrics.json::auc", "reported_value": 0.95, "tolerance": 0.0005}]}),
        encoding="utf-8",
    )
    out_fail = audit_numeric_diff(tmp_path)
    assert out_fail["passed"] is False
    assert out_fail["findings"][0]["kind"] == "numeric_mismatch"

    # Non-empty unparsed manifest must fail loudly (never silent zero-check pass)
    (ms / "numeric_links.json").write_text(json.dumps({"wrong_key": [{"x": 1}]}), encoding="utf-8")
    out_unparsed = audit_numeric_diff(tmp_path)
    assert out_unparsed["passed"] is False
    assert out_unparsed["checked_count"] == 0
    assert any(f["kind"] == "unparsed_numeric_manifest" for f in out_unparsed["findings"])

    # Invalid JSON manifest must also fail loudly
    (ms / "numeric_links.json").write_text("{not-json", encoding="utf-8")
    out_bad_json = audit_numeric_diff(tmp_path)
    assert out_bad_json["passed"] is False
    assert any(f["kind"] == "unparsed_numeric_manifest" for f in out_bad_json["findings"])


def test_export_submission_bundle_filters_latex_scratch_and_includes_cover_letter(tmp_path: Path) -> None:
    import zipfile

    ms = tmp_path / "manuscript"
    figs = tmp_path / "figures"
    sub = tmp_path / "submission"
    ms.mkdir()
    figs.mkdir()
    sub.mkdir()
    (ms / "main.tex").write_text("doc", encoding="utf-8")
    (ms / "main.pdf").write_bytes(b"%PDF-1.4")
    for ext in (".aux", ".log", ".out", ".blg", ".bbl", ".fls", ".fdb_latexmk", ".synctex.gz"):
        (ms / f"main{ext}").write_text("scratch", encoding="utf-8")
    (figs / "fig1.png").write_bytes(b"png")
    (sub / "cover_letter.md").write_text("Dear Editor", encoding="utf-8")
    (sub / "old_bundle.zip").write_bytes(b"zip")

    res = export_submission_bundle(
        project={"slug": "demo", "root_path": str(tmp_path)},
        auditor_results={},
    )
    assert "included_paths" in res
    paths = set(res["included_paths"])
    assert "manuscript/main.tex" in paths
    assert "manuscript/main.pdf" in paths
    assert "figures/fig1.png" in paths
    assert "submission/cover_letter.md" in paths
    assert "provenance_bundle.json" in paths
    assert "submission/old_bundle.zip" not in paths
    for ext in (".aux", ".log", ".out", ".blg", ".bbl", ".fls", ".fdb_latexmk", ".synctex.gz"):
        assert f"manuscript/main{ext}" not in paths
    with zipfile.ZipFile(res["bundle_path"], "r") as zf:
        assert set(zf.namelist()) == paths


def test_style_lint_data_and_code_availability(tmp_path: Path) -> None:
    ms = tmp_path / "manuscript"
    ms.mkdir()
    (ms / "main.tex").write_text(
        r"""
\begin{abstract}Compact test abstract.\end{abstract}
\section{Ethics Statement}IRB exempt.
\section{Data and Code Availability}All code and data are public.
\section{Competing Interests}None declared.
\section{Generative AI Disclosure}AI-assisted drafting disclosed per ICMJE.
""",
        encoding="utf-8",
    )
    sty = audit_style(tmp_path, abstract_max_words=250)
    assert sty["passed"] is True
    assert not any(f["kind"] == "missing_data_availability" for f in sty["findings"])


@pytest.mark.asyncio
async def test_literature_epmc_cleanup_and_junk_filtering() -> None:
    assert _clean_html_text("A <i>Parkinson&#39;s</i> <b>voice</b> study<sup>2</sup>") == "A Parkinson's voice study2"
    assert _is_junk_title("Abstracts") is True
    assert _is_junk_title("ePoster.") is True
    assert _is_junk_title("Short") is True
    assert _is_junk_title("Leakage-free voice biomarker validation") is False

    class _FakeResp:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return {
                "resultList": {
                    "result": [
                        {"title": "Abstracts", "abstractText": "noise"},
                        {"title": "Erratum.", "abstractText": "noise"},
                        {
                            "title": "Acoustic <i>biomarkers</i> in Parkinson&#39;s disease",
                            "abstractText": "<b>Methods:</b> We evaluated <i>jitter</i> &amp; shimmer.",
                            "journalTitle": "J Biomed Eng",
                            "pubYear": "2025",
                            "doi": "10.1000/test-epmc",
                            "isOpenAccess": "Y",
                        },
                    ]
                }
            }

    class _FakeClient:
        async def get(self, url: str, params: dict | None = None) -> _FakeResp:
            return _FakeResp()

    papers = await search_europe_pmc(_FakeClient(), "parkinson voice", limit=5)  # type: ignore[arg-type]
    assert len(papers) == 1
    assert papers[0]["title"] == "Acoustic biomarkers in Parkinson's disease"
    assert papers[0]["abstract"] == "Methods: We evaluated jitter & shimmer."


def test_display_base_url_never_emits_wildcard(monkeypatch: pytest.MonkeyPatch) -> None:
    import socket
    from types import SimpleNamespace

    import psutil

    monkeypatch.setattr(
        psutil,
        "net_if_addrs",
        lambda: {"tailscale0": [SimpleNamespace(family=socket.AF_INET, address="100.77.88.99")]},
    )
    assert _display_base_url("0.0.0.0", 8790) == "http://100.77.88.99:8790"
    assert _display_base_url("::", 8790) == "http://100.77.88.99:8790"

    monkeypatch.setattr(psutil, "net_if_addrs", lambda: {})
    assert _display_base_url("0.0.0.0", 8790) == "http://127.0.0.1:8790"
    assert _display_base_url("127.0.0.1", 8790) == "http://127.0.0.1:8790"


def test_parse_frontmatter_ignores_nested_description() -> None:
    text = (
        "---\n"
        "name: demo-skill\n"
        "description: Real top-level description for demo.\n"
        "metadata:\n"
        "  openclaw:\n"
        "    envVars:\n"
        "    - name: API_KEY\n"
        "      description: Should NOT overwrite top-level description.\n"
        "---\n\n# Body\n"
    )
    meta, body = _parse_frontmatter(text)
    assert meta["name"] == "demo-skill"
    assert meta["description"] == "Real top-level description for demo."
    assert body.startswith("# Body")


@pytest.mark.asyncio
async def test_skills_recommend_excludes_personas_and_unrelated_phases(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        rows = [
            ("p1", "nuclear-physicist", "Expert in init physics", "general", "peer_review", "persona"),
            ("p2", "unrelated-ml-skill", "Init analysis helper", "biomedical-engineering", "full_analysis", "domain"),
            ("p3", "matching-any-skill", "Helps init a biomedical study", "biomedical-engineering", "any", "domain"),
            ("p4", "matching-init-skill", "Structured init checklist", "biomedical-engineering", "init", "process"),
        ]
        for sid, name, desc, dom, ph, cat in rows:
            await conn.execute(
                """
                INSERT INTO skills (
                    id, name, description, domain, phase, category, rigidity,
                    origin, source_repo, license, audit_status, audit_notes,
                    file_path, sha256, precedence, enabled, language, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'flexible', 'builtin', 'test', 'MIT', 'verified', '', '/tmp/x', '', 10, 1, 'en', '2026-01-01T00:00:00Z')
                """,
                (sid, name, desc, dom, ph, cat),
            )
            await conn.execute(
                "INSERT INTO skills_fts (id, name, description, domain, phase, category) VALUES (?, ?, ?, ?, ?, ?)",
                (sid, name, desc, dom, ph, cat),
            )
        await conn.commit()
        recs = await skills_recommend(conn, phase="init", domain_pack="biomedical-engineering", limit=5)
        rec_ids = {r["id"] for r in recs}
        assert "p1" not in rec_ids
        assert "p2" not in rec_ids
        assert rec_ids == {"p3", "p4"}
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_link_local_dataset_returns_file_sha256_and_note(tmp_path: Path) -> None:
    import hashlib

    conn = await _setup_db(tmp_path)
    att = AttestationService.from_data_dir(tmp_path)
    try:
        src = tmp_path / "sample.csv"
        raw = b"id,val\n1,2\n"
        src.write_bytes(raw)
        ds = await link_local_dataset(
            conn,
            attestation=att,
            project_id=None,
            name="Single CSV",
            local_path=src,
            privacy_tier="public",
        )
        assert ds["file_sha256"] == hashlib.sha256(raw).hexdigest()
        assert "sha256_root is a manifest tree hash" in ds["sha256_note"]
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_list_git_commits_and_list_project_files_skip_venvs(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Git And Files Study")
        root = Path(proj["root_path"])
        guard = CollisionGuard()
        write_project_file_guarded(
            project=proj,
            rel_path="notes/finding.md",
            content="Real finding",
            collision_guard=guard,
            actor_role="lead-researcher",
            commit_message="add finding note",
        )

        # list_git_commits must parse ORS-* trailers cleanly without splitting records
        commits = list_git_commits(root, limit=10)
        assert len(commits) == 2
        assert commits[0]["subject"] == "add finding note"
        assert commits[0]["agent_role"] == "lead-researcher"
        assert commits[0]["phase"] == "init"
        assert commits[1]["agent_role"] == "system"
        assert commits[1]["phase"] == "init"

        # create_project .gitignore should ignore .venv/ and venv/
        gitignore = (root / ".gitignore").read_text(encoding="utf-8")
        assert ".venv/" in gitignore
        assert "venv/" in gitignore

        # list_project_files must exclude virtualenvs and node_modules while keeping real files
        (root / ".venv" / "lib" / "python3.12").mkdir(parents=True)
        (root / ".venv" / "lib" / "python3.12" / "noise.py").write_text("x = 1\n", encoding="utf-8")
        (root / "venv" / "bin").mkdir(parents=True)
        (root / "venv" / "bin" / "python").write_text("#!/bin/sh\n", encoding="utf-8")
        (root / "node_modules" / "pkg").mkdir(parents=True)
        (root / "node_modules" / "pkg" / "index.js").write_text("export {};\n", encoding="utf-8")
        (root / "src" / "__pycache__").mkdir(parents=True)
        (root / "src" / "__pycache__" / "mod.cpython-312.pyc").write_bytes(b"\x00")
        (root / "src" / "real.py").write_text("print('ok')\n", encoding="utf-8")

        files = [f["path"] for f in list_project_files(root)]
        assert "notes/finding.md" in files
        assert "src/real.py" in files
        assert not any(p.startswith(".venv/") for p in files)
        assert not any(p.startswith("venv/") for p in files)
        assert not any(p.startswith("node_modules/") for p in files)
        assert not any("__pycache__" in p for p in files)
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_workspace_file_explorer_crud_binary_zip_and_checklists(tmp_path: Path) -> None:
    import zipfile

    conn = await _setup_db(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Explorer CRUD Study")
        root = Path(proj["root_path"])

        # list_project_directories includes empty canonical folders & excludes caches/venvs
        (root / ".venv" / "bin").mkdir(parents=True)
        dirs = [d["path"] for d in list_project_directories(root)]
        assert "literature/pdfs" in dirs
        assert "manuscript/template" in dirs
        assert "reviews" in dirs
        assert not any(d == ".venv" or d.startswith(".venv/") for d in dirs)

        # list_project_files includes mtime
        file_entries = list_project_files(root)
        assert file_entries
        assert all("mtime" in f for f in file_entries)

        # Create folder, upload file, inspect binary/zip
        created = create_project_folder(root, "notes/sub")
        assert created["path"] == "notes/sub"
        assert (root / "notes" / "sub").is_dir()

        up = save_uploaded_project_file(root, "notes/sub", "draft.md", b"# Hello\n", phase="init")
        assert up["rel_path"] == "notes/sub/draft.md"
        assert (root / "notes" / "sub" / "draft.md").read_text(encoding="utf-8") == "# Hello\n"

        # Binary PNG does not decode garbage
        png = root / "figures" / "tiny.png"
        png.write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
        png_info = safe_read_project_file(root, "figures/tiny.png")
        assert png_info["is_binary"] is True
        assert png_info["content"] == ""
        assert png_info["mime_hint"] == "image/png"

        # ZIP returns structured zip_entries
        zp = root / "submission" / "pkg.zip"
        with zipfile.ZipFile(zp, "w") as zf:
            zf.writestr("manuscript/main.tex", "\\documentclass{article}")
            zf.writestr("cover.md", "Dear Editor")
        zip_info = safe_read_project_file(root, "submission/pkg.zip")
        assert zip_info["is_binary"] is True
        assert zip_info["content"] == ""
        assert [e["name"] for e in zip_info["zip_entries"]] == ["manuscript/main.tex", "cover.md"]

        # Move / rename and git safety
        mv = move_project_path(root, "notes/sub/draft.md", "notes/renamed.md", phase="init")
        assert mv["to_path"] == "notes/renamed.md"
        assert (root / "notes" / "renamed.md").exists()
        assert not (root / "notes" / "sub" / "draft.md").exists()

        with pytest.raises(PathAccessError):
            move_project_path(root, ".git/config", "notes/stolen.txt")
        with pytest.raises(ValueError, match="itself"):
            move_project_path(root, "notes", "notes/inside")

        # Delete non-empty dir fails without recursive=True
        with pytest.raises(ValueError, match="not empty"):
            delete_project_path(root, "notes", recursive=False)
        del_res = delete_project_path(root, "notes/renamed.md", phase="init")
        assert del_res["deleted"] == "notes/renamed.md"
        assert not (root / "notes" / "renamed.md").exists()
        # Revertible via git
        revert_git_commit(root, del_res["git_commit_sha"])
        assert (root / "notes" / "renamed.md").exists()

        # Persisted checklist state table exists from migration 0004
        await conn.execute(
            """
            INSERT INTO project_checklist_items (project_id, checklist_id, item_id, checked, note, updated_at)
            VALUES (?, 'tripod_plus_ai', 'tripod_plus_ai_1', 1, 'Done', '2026-12-27T10:00:00Z')
            """,
            (proj["id"],),
        )
        await conn.commit()
        cur = await conn.execute(
            "SELECT checked, note FROM project_checklist_items WHERE project_id = ? AND item_id = 'tripod_plus_ai_1'",
            (proj["id"],),
        )
        row = await cur.fetchone()
        await cur.close()
        assert row is not None and row["checked"] == 1 and row["note"] == "Done"
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_update_delete_project_inspect_commit_and_dataset_crud(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    att = AttestationService.from_data_dir(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Lifecycle Study", description="Initial brief")
        root = Path(proj["root_path"])

        # Update project metadata & sync AGENTS.md
        updated = await update_project(
            conn,
            id_or_slug=proj["slug"],
            data_dir=tmp_path,
            name="Renamed Study",
            description="Updated brief",
            workflow_status="archived",
        )
        assert updated["name"] == "Renamed Study"
        assert updated["description"] == "Updated brief"
        assert updated["workflow_status"] == "archived"
        assert "Renamed Study" in (root / "AGENTS.md").read_text(encoding="utf-8")

        with pytest.raises(ValueError, match="workflow_status"):
            await update_project(conn, id_or_slug=proj["slug"], data_dir=tmp_path, workflow_status="bogus")

        # inspect_git_commit returns stat & summary and rejects invalid SHA
        commits = list_git_commits(root, limit=5)
        assert commits
        info = inspect_git_commit(root, commits[0]["sha"])
        assert info["sha"] == commits[0]["sha"]
        assert "init: scaffold" in info["summary"]
        assert "AGENTS.md" in info["stat"]
        with pytest.raises(ValueError, match="Invalid commit SHA"):
            inspect_git_commit(root, "not-a-sha;rm -rf /")

        # Dataset update, tabular pilot lookup, and safe unregister (keeps external file)
        ext_tsv = tmp_path / "external_cohort.tsv"
        ext_tsv.write_text(
            "subject_id\tscore\tlabel\n" + "\n".join(f"S{i}\t{i * 0.2:.2f}\t{i % 2}" for i in range(12)),
            encoding="utf-8",
        )
        ds = await link_local_dataset(
            conn,
            attestation=att,
            project_id=proj["id"],
            name="External TSV",
            local_path=ext_tsv,
            privacy_tier="public",
        )
        patched_ds = await update_dataset(conn, dataset_id=ds["id"], name="Cohort TSV", privacy_tier="deidentified")
        assert patched_ds["name"] == "Cohort TSV"
        assert patched_ds["privacy_tier"] == "deidentified"
        with pytest.raises(ValueError, match="privacy_tier"):
            await update_dataset(conn, dataset_id=ds["id"], privacy_tier="invalid-tier")

        found_tab = find_tabular_file_for_pilot(Path(ds["local_path"]))
        assert found_tab == ext_tsv
        card = grade_csv_pilot(found_tab)
        assert card["column_count"] == 3
        assert card["has_group_id"] is True
        assert card["recommendation"] == "go"

        unreg = await unregister_dataset(conn, dataset_id=ds["id"])
        assert unreg["deleted"] == ds["id"]
        assert ext_tsv.exists()  # external file preserved on disk

        # delete_project defaults to preserving disk files
        del_meta = await delete_project(conn, id_or_slug=proj["slug"], delete_files=False, data_dir=tmp_path)
        assert del_meta["files_deleted"] is False
        assert root.exists()

        # delete_project with delete_files=True removes managed project dir
        p2 = await create_project(conn, data_dir=tmp_path, name="Disposable Study")
        p2_root = Path(p2["root_path"])
        assert p2_root.exists()
        del_full = await delete_project(conn, id_or_slug=p2["slug"], delete_files=True, data_dir=tmp_path)
        assert del_full["files_deleted"] is True
        assert not p2_root.exists()
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_new_studio_rest_endpoints_end_to_end(tmp_path: Path) -> None:
    from types import SimpleNamespace

    import httpx
    from fastapi import FastAPI

    from openresearchstudio.api.routers import studio_projects, studio_research
    from openresearchstudio.studio.collision_guard import CollisionGuard

    conn = await _setup_db(tmp_path)
    app = FastAPI()
    app.state.db_conn = conn
    app.state.studio_ctx = SimpleNamespace(
        data_dir=tmp_path,
        domain_packs_dir=Path(__file__).resolve().parent.parent.parent / "domain_packs",
        attestation=AttestationService.from_data_dir(tmp_path),
        collision_guard=CollisionGuard(),
        base_url="http://127.0.0.1:8790",
    )
    app.include_router(studio_projects.router, prefix="/api/v1")
    app.include_router(studio_research.router, prefix="/api/v1")

    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # Create -> Patch -> Commit Inspect -> Delete project
            cr = await client.post("/api/v1/studio/projects", json={"name": "API Study", "description": "v1"})
            assert cr.status_code == 201
            slug = cr.json()["project"]["slug"]

            pr = await client.patch(
                f"/api/v1/studio/projects/{slug}",
                json={"name": "API Study v2", "description": "updated", "workflow_status": "archived"},
            )
            assert pr.status_code == 200
            assert pr.json()["project"]["name"] == "API Study v2"
            assert pr.json()["project"]["workflow_status"] == "archived"

            detail = await client.get(f"/api/v1/studio/projects/{slug}")
            sha = detail.json()["commits"][0]["sha"]
            ci = await client.get(f"/api/v1/studio/projects/{slug}/commits/{sha}")
            assert ci.status_code == 200
            assert ci.json()["sha"] == sha
            assert "AGENTS.md" in ci.json()["stat"]

            # Add + Delete task
            tr = await client.post(f"/api/v1/studio/projects/{slug}/tasks", json={"title": "Temp task", "owner": "human"})
            assert tr.status_code == 201
            tid = tr.json()["id"]
            dt = await client.delete(f"/api/v1/studio/tasks/{tid}")
            assert dt.status_code == 200
            assert dt.json()["deleted"] == tid

            # Discover open datasets (short-circuited cleanly under pytest)
            disc = await client.post("/api/v1/studio/datasets/discover", json={"query": "gait"})
            assert disc.status_code == 200
            assert "candidates" in disc.json()

            # Upload dataset -> Pilot -> Patch -> Delete
            csv_bytes = ("subject_id,val\n" + "\n".join(f"S{i},{i}" for i in range(15))).encode("utf-8")
            up = await client.post(
                "/api/v1/studio/datasets/upload",
                files={"file": ("gait.csv", csv_bytes, "text/csv")},
                data={"name": "Gait CSV", "project_id": slug, "privacy_tier": "public"},
            )
            assert up.status_code == 201
            ds_id = up.json()["dataset"]["id"]

            pil = await client.post(f"/api/v1/studio/datasets/{ds_id}/pilot")
            assert pil.status_code == 200
            assert pil.json()["report"]["recommendation"] == "go"

            pds = await client.patch(f"/api/v1/studio/datasets/{ds_id}", json={"privacy_tier": "deidentified"})
            assert pds.status_code == 200
            assert pds.json()["dataset"]["privacy_tier"] == "deidentified"

            dds = await client.delete(f"/api/v1/studio/datasets/{ds_id}")
            assert dds.status_code == 200
            assert dds.json()["deleted"] == ds_id

            # Save paper -> Patch purpose -> Unlink
            sp = await client.post(
                f"/api/v1/studio/projects/{slug}/papers",
                json={"title": "Test Paper", "doi": "10.1000/api-test", "purpose": "core-cited"},
            )
            assert sp.status_code == 201
            paper_id = sp.json()["paper"]["paper_id"]
            pp = await client.patch(
                f"/api/v1/studio/projects/{slug}/papers/{paper_id}",
                json={"purpose": "protocol-advisory"},
            )
            assert pp.status_code == 200
            assert pp.json()["purpose"] == "protocol-advisory"
            dp = await client.delete(f"/api/v1/studio/projects/{slug}/papers/{paper_id}")
            assert dp.status_code == 200
            assert dp.json()["deleted"] is True

            # Queue paywall paper -> Delete
            pq = await client.post(
                f"/api/v1/studio/projects/{slug}/paywall-queue",
                json={"items": [{"title": "Locked Paper", "doi": "10.1000/locked"}]},
            )
            assert pq.status_code == 201
            qid = pq.json()["queued"][0]["id"]
            dpq = await client.delete(f"/api/v1/studio/projects/{slug}/paywall-queue/{qid}")
            assert dpq.status_code == 200
            assert dpq.json()["deleted"] is True

            # Delete project cleanly
            dproj = await client.delete(f"/api/v1/studio/projects/{slug}?delete_files=true")
            assert dproj.status_code == 200
            assert dproj.json()["files_deleted"] is True
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_activity_tracker_and_live_status_endpoint(tmp_path: Path) -> None:
    from types import SimpleNamespace

    import httpx
    from fastapi import FastAPI

    from openresearchstudio.api.routers import studio_research
    from openresearchstudio.engine.activity_tracker import (
        AgentActivityTracker,
        describe_mcp_action,
        extract_project_ref,
    )
    from openresearchstudio.studio.collision_guard import CollisionGuard

    label, tab = describe_mcp_action(
        "studio__write_project_file", "studio", {"rel_path": "manuscript/main.tex"}
    )
    assert label == "Writing manuscript/main.tex"
    assert tab == "files"
    assert extract_project_ref({"project_slug": "demo-study"}) == "demo-study"

    conn = await _setup_db(tmp_path)
    tracker = AgentActivityTracker()
    app = FastAPI()
    app.state.db_conn = conn
    app.state.activity_tracker = tracker
    app.state.studio_ctx = SimpleNamespace(
        data_dir=tmp_path,
        domain_packs_dir=Path(__file__).resolve().parent.parent.parent / "domain_packs",
        attestation=AttestationService.from_data_dir(tmp_path),
        collision_guard=CollisionGuard(),
        base_url="http://127.0.0.1:8790",
    )
    app.include_router(studio_research.router, prefix="/api/v1")

    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Live Status Study")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. Idle state when no agents, no pending gates/comments/memories
            r_idle = await client.get("/api/v1/studio/live-status")
            assert r_idle.status_code == 200
            assert r_idle.json()["state"] == "idle"
            assert r_idle.json()["active_project"]["slug"] == proj["slug"]

            # 2. Attention state when a gate is pending
            await conn.execute(
                "UPDATE gates SET status = 'pending' WHERE project_id = ? AND gate_key = 'gate_1_direction'",
                (proj["id"],),
            )
            await conn.commit()
            r_att = await client.get("/api/v1/studio/live-status")
            assert r_att.json()["state"] == "attention"
            assert len(r_att.json()["attention"]["pending_gates"]) == 1

            # 3. Running state while an MCP call is in flight
            started = tracker.start_call(
                mcp_method="tools/call",
                server_slug="studio",
                tool_name="run_deterministic_auditors",
                raw_args={"project_id": proj["slug"]},
                agent_id="agent-1",
                agent_slug="lead-researcher",
                machine_slug="local",
            )
            r_run = await client.get("/api/v1/studio/live-status")
            data_run = r_run.json()
            assert data_run["state"] == "running"
            assert data_run["in_flight"][0]["action_label"] == "Running 6 deterministic auditors"
            assert data_run["in_flight"][0]["elapsed_ms"] >= 0
            assert data_run["active_project"]["suggested_tab"] == "submission"

            # 4. Active state immediately after call finishes
            tracker.finish_call(started["call_id"], status="ok", duration_ms=145)
            r_act = await client.get("/api/v1/studio/live-status")
            data_act = r_act.json()
            assert data_act["state"] == "active"
            assert data_act["in_flight"] == []
            assert data_act["active_agents"][0]["calls_last_5m"] == 1
            assert data_act["recent_activity"][0]["duration_ms"] == 145

            # 5. Cold-start hydration from persistent audit_logs
            fresh_tracker = AgentActivityTracker()
            app.state.activity_tracker = fresh_tracker
            await conn.execute(
                """
                INSERT INTO audit_logs (
                    ts, actor_type, mcp_method, server_slug, tool_name, status, duration_ms, redacted_args
                ) VALUES (
                    '2026-12-27T12:00:00.000Z', 'agent', 'tools/call', 'studio',
                    'search_literature', 'ok', 220, ?
                )
                """,
                (json.dumps({"project_slug": proj["slug"], "query": "parkinson voice"}),),
            )
            await conn.commit()
            r_cold = await client.get("/api/v1/studio/live-status")
            assert any(
                x["tool_name"] == "search_literature" and x["project_slug"] == proj["slug"]
                for x in r_cold.json()["recent_activity"]
            )
    finally:
        await conn.close()
