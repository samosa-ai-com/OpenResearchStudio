"""Tests for v0.11: Auth/CSRF hardening, Human PHI governance, calibrated rigor modes & pivots, build/citations/auditors."""

from __future__ import annotations

import io
import os
import zipfile
from pathlib import Path

import httpx
import pytest

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.mcp_server.studio_provider import STUDIO_INSTRUCTIONS
from openresearchstudio.studio.attestation import AttestationService
from openresearchstudio.studio.auditors.citation_verifier import audit_citations
from openresearchstudio.studio.auditors.phi_scanner import scan_columns, scan_path
from openresearchstudio.studio.data_grading import grade_csv_pilot
from openresearchstudio.studio.datasets import (
    decide_dataset_phi_finding,
    get_dataset,
    link_local_dataset,
)
from openresearchstudio.studio.manuscript_build import (
    compile_latex_to_pdf,
    export_manuscript_docx,
)
from openresearchstudio.studio.memory import memory_record
from openresearchstudio.studio.paper_library import (
    import_bibtex_or_ris,
    list_project_papers,
    sync_project_bibtex,
    upsert_paper_and_link,
)
from openresearchstudio.studio.projects import create_project
from openresearchstudio.studio.review_packets import create_review_packet, submit_review_report
from openresearchstudio.studio.skill_librarian import (
    skills_load,
    skills_recommend,
    sync_skill_catalog,
)
from openresearchstudio.studio.state_machine import (
    check_gate_for_stage,
    decide_study_pivot,
    propose_study_pivot,
)


async def _setup_db(tmp_path: Path):
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    return await open_connection(db_path)


def test_phi_scanner_biomedical_false_positives_and_formats(tmp_path: Path) -> None:
    # 1. Token boundaries stop biomedical false positives
    safe_cols = ["mrna_expression", "dobutamine_dose", "phoneme_label", "mobile_imu_x", "phone_accel"]
    assert scan_columns(safe_cols) == []

    # Real identifiers still trigger
    bad_cols = ["mrn", "patient_name", "dob", "ssn"]
    hits = scan_columns(bad_cols)
    assert len(hits) == 4
    assert all(h["severity"] == "high" and h.get("finding_hash") for h in hits)

    # 2. EDF non-anonymous header detection (stdlib)
    hdr = bytearray(b" " * 256)
    hdr[0:8] = b"0       "
    hdr[8:88] = b"John Doe 12-JAN-1975".ljust(80)
    (tmp_path / "sub1.edf").write_bytes(bytes(hdr))
    edf_res = scan_path(tmp_path / "sub1.edf")
    assert any(f["kind"] == "edf_patient_header" for f in edf_res["findings"])

    # 3. DICOM Group 0010 detection
    dcm = bytearray(b"\x00" * 128 + b"DICM")
    dcm += b"\x10\x00\x10\x00PN\x08\x00Jane^Doe"
    (tmp_path / "scan.dcm").write_bytes(bytes(dcm))
    dcm_res = scan_path(tmp_path / "scan.dcm")
    assert any(f["kind"] == "dicom_patientname" for f in dcm_res["findings"])

    # 4. DOCX & XLSX inspection
    docx_path = tmp_path / "note.docx"
    with zipfile.ZipFile(docx_path, "w") as zf:
        zf.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Patient SSN 123-45-6789</w:t></w:r></w:p></w:body></w:document>')
    assert any(f["kind"] == "text_ssn" for f in scan_path(docx_path)["findings"])

    xlsx_path = tmp_path / "sheet.xlsx"
    with zipfile.ZipFile(xlsx_path, "w") as zf:
        zf.writestr("xl/sharedStrings.xml", "<si><t>mrn</t></si>")
        zf.writestr("xl/worksheets/sheet1.xml", '<sheetData><row r="1"><c t="s"><v>0</v></c></row></sheetData>')
    assert any(f["kind"] == "phi_column" for f in scan_path(xlsx_path)["findings"])

    # 5. Unregistered secrets & workstation paths
    sec_file = tmp_path / "leak.py"
    sec_file.write_text('TOKEN = "sk-1234567890abcdefghijklmnop"\nP = "/home/alice/secret.csv"\n', encoding="utf-8")
    sec_res = scan_path(sec_file, check_secrets_and_paths=True)
    kinds = {f["kind"] for f in sec_res["findings"]}
    assert "secret_openai_key" in kinds
    assert "host_path_leak" in kinds


@pytest.mark.asyncio
async def test_human_phi_governance_and_redaction(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    att = AttestationService.from_data_dir(tmp_path)
    try:
        csv_p = tmp_path / "cohort.csv"
        csv_p.write_text("mrn,age,score\n1234567,55,0.82\n2345678,61,0.91\n", encoding="utf-8")
        ds = await link_local_dataset(
            conn,
            attestation=att,
            project_id=None,
            name="Test Cohort",
            local_path=csv_p,
            privacy_tier="deidentified",
        )
        # Single-file sha256_root is now the real file SHA-256!
        assert ds["sha256_root"] == ds["file_sha256"]
        assert ds["unreviewed_high_phi_count"] == 1

        # Cloud token sees held sample_rows while high PHI finding is unreviewed
        cloud_ds = await get_dataset(conn, ds["id"], allow_raw_rows=False, token_clearance="cloud")
        assert cloud_ds["schema"]["phi_egress_blocked"] is True
        assert cloud_ds["schema"]["sample_rows"] == []

        # Dismiss as false positive -> clears hold & pilot penalty
        fhash = ds["phi_findings"][0]["finding_hash"]
        ds_fp = await decide_dataset_phi_finding(
            conn,
            dataset_id=ds["id"],
            finding_hash=fhash,
            decision="dismissed_fp",
            column="mrn",
            note="Synthetic ID code",
        )
        assert ds_fp["unreviewed_high_phi_count"] == 0
        cloud_after = await get_dataset(conn, ds["id"], allow_raw_rows=False, token_clearance="cloud")
        assert len(cloud_after["schema"]["sample_rows"]) == 2

        pilot = grade_csv_pilot(csv_p, ignored_columns={"mrn"})
        assert pilot["phi_findings"] == []

        # Confirm PHI + escalate -> hard-locks cloud rows AND local_path
        ds_phi = await decide_dataset_phi_finding(
            conn,
            dataset_id=ds["id"],
            finding_hash=fhash,
            decision="confirmed_phi",
            column="mrn",
            escalate_dataset=True,
        )
        assert ds_phi["privacy_tier"] == "restricted-phi"
        cloud_locked = await get_dataset(conn, ds["id"], allow_raw_rows=False, token_clearance="cloud")
        assert cloud_locked["local_path"] == "[REDACTED: restricted-phi]"
        assert cloud_locked["schema"]["sample_rows"] == []
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_rigor_modes_waivers_and_two_step_pivots(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Rigor Study")
        pid = proj["id"]
        slug = proj["slug"]

        # Standard mode: data_discovery is unlocked before G1; full_analysis still requires G2
        assert await check_gate_for_stage(conn, project_id=pid, project_slug=slug, target_stage="data_discovery", rigor_mode="standard") is None
        assert await check_gate_for_stage(conn, project_id=pid, project_slug=slug, target_stage="drafting", rigor_mode="standard") is None
        assert (await check_gate_for_stage(conn, project_id=pid, project_slug=slug, target_stage="full_analysis", rigor_mode="standard"))["gate"] == "gate_2_data_prereg"

        # Preregistered clinical mode enforces strict G1 before data_discovery and G4 before drafting
        assert (await check_gate_for_stage(conn, project_id=pid, project_slug=slug, target_stage="data_discovery", rigor_mode="preregistered_clinical"))["gate"] == "gate_1_direction"
        assert (await check_gate_for_stage(conn, project_id=pid, project_slug=slug, target_stage="drafting", rigor_mode="preregistered_clinical"))["gate"] == "gate_4_journal"

        # Exploratory allows full_analysis without G2
        assert await check_gate_for_stage(conn, project_id=pid, project_slug=slug, target_stage="full_analysis", rigor_mode="exploratory") is None

        # Waived gate satisfies requirement
        await conn.execute("UPDATE gates SET status = 'waived' WHERE project_id = ? AND gate_key IN ('gate_1_direction', 'gate_2_data_prereg')", (pid,))
        await conn.commit()
        assert await check_gate_for_stage(conn, project_id=pid, project_slug=slug, target_stage="full_analysis", rigor_mode="standard") is None

        # Two-step pivot: proposing Class A MUST NOT reopen gates until approved
        rev = await propose_study_pivot(
            conn,
            project_id=pid,
            revision_type="pivot",
            impact_class="Class A",
            title="Switch primary endpoint",
            rationale="Reviewer guidance",
            options=[{"label": "A"}],
        )
        cur = await conn.execute("SELECT status FROM gates WHERE project_id = ? AND gate_key = 'gate_1_direction'", (pid,))
        assert (await cur.fetchone())["status"] == "waived"
        await cur.close()

        decided = await decide_study_pivot(conn, project_id=pid, revision_id=rev["id"], decision="approved", chosen_option="A")
        assert set(decided["reopened_gates"]) == {"gate_1_direction", "gate_2_data_prereg"}
        cur2 = await conn.execute("SELECT status FROM gates WHERE project_id = ? AND gate_key = 'gate_1_direction'", (pid,))
        assert (await cur2.fetchone())["status"] == "revision_requested"
        await cur2.close()

        # Backward transition from drafting -> full_analysis never re-blocks
        assert await check_gate_for_stage(conn, project_id=pid, project_slug=slug, target_stage="full_analysis", current_phase="drafting", rigor_mode="standard") is None
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_auth_csrf_voice_symlink_and_regressions(tmp_path: Path) -> None:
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
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8790") as client:
            # Cross-origin CSRF blocked even in --no-auth mode!
            r_evil = await client.get("/api/v1/studio/projects", headers={"Origin": "https://evil.com"})
            assert r_evil.status_code == 403
            # Same-origin allowed
            r_ok = await client.get("/api/v1/studio/projects", headers={"Origin": "http://127.0.0.1:8790"})
            assert r_ok.status_code == 200
            # Client token rejected on Studio REST API (403 or 401 — never allowed!)
            r_tok = await client.get("/api/v1/studio/projects", headers={"Authorization": "Bearer ors_12345678secret"})
            assert r_tok.status_code in {401, 403}

            # Voice sample direct access and symlink escape to master.key blocked
            secret_target = tmp_path / "master.key"
            secret_target.write_text("SECRET", encoding="utf-8")
            r_voice_direct = await client.post("/api/v1/studio/voice-profile/samples/from-local", json={"local_path": str(secret_target)})
            assert r_voice_direct.status_code == 403
            evil_link = tmp_path / "innocent.txt"
            try:
                os.symlink(secret_target, evil_link)
            except OSError:
                evil_link = None
            if evil_link is not None:
                r_voice = await client.post("/api/v1/studio/voice-profile/samples/from-local", json={"local_path": str(evil_link)})
                assert r_voice.status_code == 403

            # Projectless paper_or_pdf upload succeeds (no HTTP 500)
            r_hr = await client.post(
                "/api/v1/studio/human-requests",
                json={"kind": "paper_or_pdf", "title": "Need PDF", "reason": "Paywall"},
            )
            assert r_hr.status_code == 201
            hr_id = r_hr.json()["request"]["id"]
            r_up = await client.post(
                f"/api/v1/studio/human-requests/{hr_id}/fulfill-upload",
                files={"file": ("paper.pdf", b"%PDF-1.4\nhello", "application/pdf")},
            )
            assert r_up.status_code == 200

            # Full archive backup returns valid ZIP with state.db
            r_bak = await client.get("/api/v1/backup/full-archive")
            assert r_bak.status_code == 200, f"{r_bak.status_code}: {r_bak.text}"
            with zipfile.ZipFile(io.BytesIO(r_bak.content), "r") as zf:
                assert "state.db" in zf.namelist()


@pytest.mark.asyncio
async def test_citations_fts_memory_skills_and_reviews(tmp_path: Path) -> None:
    conn = await _setup_db(tmp_path)
    try:
        proj = await create_project(conn, data_dir=tmp_path, name="Citation Study")
        root = Path(proj["root_path"])

        # Project-scoped memory without project_id raises ValueError
        with pytest.raises(ValueError):
            await memory_record(conn, data_dir=tmp_path, category="lessons_learned", title="Bad", lesson="Orphan", scope="project", project_id=None)

        # Save paper -> auto citation_key + references.bib + preserves reading_status on re-save
        saved = await upsert_paper_and_link(
            conn,
            data_dir=tmp_path,
            project_id=proj["id"],
            project_root=root,
            title="Acoustic Voice Biomarkers in Parkinsonism",
            authors=["Jane Smith"],
            year=2025,
            doi="10.1000/voice2025",
            is_retracted=False,
            is_oa=True,
            oa_pdf_url="https://example.org/paper.pdf",
            purpose="core-cited",
        )
        ckey = saved["citation_key"]
        assert ckey
        assert (root / "manuscript" / "references.bib").is_file()
        await conn.execute("UPDATE project_papers SET reading_status = 'read', notes = 'Keep me' WHERE project_id = ? AND paper_id = ?", (proj["id"], saved["paper_id"]))
        await conn.commit()
        await upsert_paper_and_link(conn, data_dir=tmp_path, project_id=proj["id"], project_root=root, title="Acoustic Voice Biomarkers in Parkinsonism", doi="10.1000/voice2025", purpose="core-cited")
        listed = await list_project_papers(conn, proj["id"], query="parkinsonism")
        assert len(listed) == 1
        assert listed[0]["reading_status"] == "read"
        assert listed[0]["notes"] == "Keep me"

        # Import BibTeX + verify SQLite citation_verifier + Markdown [@key]
        await import_bibtex_or_ris(conn, data_dir=tmp_path, project_id=proj["id"], project_root=root, raw_text='@article{doe2024,\n  title={Retracted Trial},\n  author={John Doe},\n  year={2024},\n  doi={10.1000/retracted}\n}')
        await conn.execute("UPDATE papers SET is_retracted = 1 WHERE doi = '10.1000/retracted'")
        await conn.commit()
        await sync_project_bibtex(conn, project_id=proj["id"], project_root=root)
        (root / "manuscript" / "draft.md").write_text(f"We cite [@{ckey}] and [@doe2024] and [@ghost2099].\n", encoding="utf-8")
        db_papers = await list_project_papers(conn, proj["id"], include_abstract=False)
        cit = audit_citations(root, db_papers=db_papers)
        assert cit["passed"] is False
        kinds = {f["kind"] for f in cit["findings"]}
        assert "retracted_reference" in kinds
        assert "unverified_citation" in kinds

        # sync_skill_catalog preserves project_overlay in skills_fts
        p_skill_dir = root / "skills" / "proj-only"
        p_skill_dir.mkdir(parents=True, exist_ok=True)
        (p_skill_dir / "SKILL.md").write_text("---\nname: proj-only\ndescription: Custom project skill\n---\nBody\n", encoding="utf-8")
        await sync_skill_catalog(conn, catalog_path=None, project_skills_dir=root / "skills", project_id=proj["id"])
        # Re-sync with no catalog_path and no project_skills_dir must keep proj-only in FTS!
        await sync_skill_catalog(conn, catalog_path=None)
        cur_fts = await conn.execute("SELECT id FROM skills_fts WHERE skills_fts MATCH 'proj'")
        fts_ids = [r["id"] for r in await cur_fts.fetchall()]
        await cur_fts.close()
        assert any("proj-only" in s for s in fts_ids)

        # review_packets auto-completes once all 3 roles submit
        pkt = await create_review_packet(conn, project_id=proj["id"], project_slug=proj["slug"], mcp_url="http://localhost/mcp")
        assert "studio__submit_review_report" in pkt["roles"][0]["prompt"]
        for rspec in pkt["roles"]:
            await submit_review_report(conn, packet_id=pkt["id"], project_id=proj["id"], reviewer_role=rspec["role"], verdict="accept", findings=[])
        cur_pk = await conn.execute("SELECT status FROM review_packets WHERE id = ?", (pkt["id"],))
        assert (await cur_pk.fetchone())["status"] == "completed"
        await cur_pk.close()
    finally:
        await conn.close()


def test_manuscript_pdf_and_docx_build(tmp_path: Path) -> None:
    import shutil

    ms = tmp_path / "manuscript"
    ms.mkdir()
    (ms / "main.tex").write_text(
        r"\documentclass{article}\begin{document}\section{Intro}Hello world.\end{document}",
        encoding="utf-8",
    )
    if shutil.which("latexmk") or shutil.which("pdflatex") or shutil.which("xelatex"):
        pdf_res = compile_latex_to_pdf(tmp_path, tex_rel_path="manuscript/main.tex")
        assert pdf_res["ok"] is True
        assert (tmp_path / str(pdf_res["pdf_rel_path"])).is_file()

    if shutil.which("pandoc"):
        docx_res = export_manuscript_docx(tmp_path, source_rel_path="manuscript/main.tex")
        assert docx_res["ok"] is True
        assert (tmp_path / str(docx_res["docx_rel_path"])).is_file()
    elif not (shutil.which("latexmk") or shutil.which("pdflatex") or shutil.which("xelatex")):
        pytest.skip("Neither LaTeX nor pandoc installed on host")


@pytest.mark.asyncio
async def test_method_and_parameter_justification_safeguards(tmp_path: Path) -> None:
    repo_root = Path(__file__).resolve().parent.parent.parent
    catalog_path = repo_root / "skill_index" / "catalog.json"

    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        await sync_skill_catalog(conn, catalog_path=catalog_path)

        loaded = await skills_load(
            conn,
            skill_id="ors:method-and-parameter-justification",
            allowed_roots=[repo_root / "domain_packs"],
        )
        assert loaded["audit_status"] == "verified"
        assert "protocol/methods_justification.md" in loaded["content"]

        cur = await conn.execute(
            "SELECT precedence, audit_status FROM skills WHERE id = ?",
            ("ors:method-and-parameter-justification",),
        )
        row = await cur.fetchone()
        await cur.close()
        assert row is not None
        assert int(row["precedence"]) == 30
        assert row["audit_status"] == "verified"

        for phase in ("study_and_protocol_design", "full_analysis", "drafting"):
            recs = await skills_recommend(conn, phase=phase, domain_pack="biomedical-engineering", limit=5)
            assert any(r["id"] == "ors:method-and-parameter-justification" for r in recs), f"missing in {phase}"

        assert "ors:method-and-parameter-justification" in STUDIO_INSTRUCTIONS
        assert "protocol/methods_justification.md" in STUDIO_INSTRUCTIONS

        proj = await create_project(conn, data_dir=tmp_path, name="Methods Audit Test")
        pkt = await create_review_packet(conn, project_id=proj["id"], project_slug=proj["slug"], mcp_url="http://localhost/mcp")
        stats_role = next(r for r in pkt["roles"] if r["role"] == "statistical_methods_reviewer")
        assert "magic-number" in stats_role["prompt"]
        assert "method/parameter provenance" in stats_role["prompt"]
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_confirmed_patient_data_leaves_the_inbox_but_stays_protected(tmp_path: Path) -> None:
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
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8790"
        ) as ac:
            up = await ac.post(
                "/api/v1/studio/datasets/upload",
                files={"file": ("cohort.csv", b"mrn,ssn,score\n1234567,1,0.8\n2345678,2,0.9\n", "text/csv")},
                data={"privacy_tier": "deidentified"},
            )
            assert up.status_code == 201
            ds = up.json()["dataset"]
            findings = [f for f in ds["phi_findings"] if f["severity"] == "high"]
            assert len(findings) == 2

            async def waiting() -> list[int]:
                inbox = (await ac.get("/api/v1/studio/human-requests")).json()
                live = (await ac.get("/api/v1/studio/live-status")).json()
                rows = inbox["unreviewed_phi_datasets"]
                assert live["attention"]["unreviewed_high_phi_count"] == len(rows)
                return [r["unreviewed_high_phi_count"] for r in rows]

            assert await waiting() == [2]
            for left, finding in zip(([1], []), findings, strict=True):
                res = await ac.post(
                    f"/api/v1/studio/datasets/{ds['id']}/phi-findings/{finding['finding_hash']}/decide",
                    json={"decision": "confirmed_phi", "column": finding["column"]},
                )
                assert res.status_code == 200
                assert await waiting() == left

        # Nothing is waiting for a person any more, but cloud agents still get no rows.
        cloud = await get_dataset(conn, ds["id"], token_clearance="cloud")
        assert cloud["privacy_tier"] == "deidentified"
        assert cloud["schema"]["phi_egress_blocked"] is True
        assert cloud["schema"]["sample_rows"] == []
