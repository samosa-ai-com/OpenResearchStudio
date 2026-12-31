"""Production readiness regression tests (v0.21.0).

Covers:
1. Portable relative paths in skill_index/catalog.json & security_audit_report.json,
   all 1,311 skills resolving under domain_packs/ or bundled_skills/, MIT LICENSE
   notices present, and path-traversal rejection in skills_load().
2. Single version source of truth.
3. PHI scanner failing loudly on unread PDFs (missing pdftotext or non-zero exit).
4. Cross-platform/Windows compatibility: symlink OSError fallbacks & cleanup,
   _venv_python_path, _is_blocked_fs_path, and detect_user_service.
5. ors doctor bundled-assets & optional research-tools checks, plus ors start CLI.
"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path
from unittest.mock import patch

import pytest

import openresearchstudio
from openresearchstudio.cli.doctor import (
    _check_bundled_assets,
    _check_optional_research_tools,
)
from openresearchstudio.cli.main import _build_parser
from openresearchstudio.cli.upgrade import detect_user_service
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.paths import (
    default_skill_allowed_roots,
    resolve_skill_catalog_path,
    resolve_skill_file_path,
)
from openresearchstudio.studio.auditors.phi_scanner import scan_path
from openresearchstudio.studio.datasets import (
    _is_blocked_fs_path,
    _link_dataset_into_project,
    _unlink_dataset_from_project,
)
from openresearchstudio.studio.job_runner import _venv_python_path
from openresearchstudio.studio.paper_library import _ensure_project_symlink
from openresearchstudio.studio.skill_librarian import skills_load, sync_skill_catalog

REPO_ROOT = Path(__file__).resolve().parents[2]
CATALOG_PATH = REPO_ROOT / "skill_index" / "catalog.json"
AUDIT_REPORT_PATH = REPO_ROOT / "skill_index" / "security_audit_report.json"


def test_version_has_a_single_source() -> None:
    assert re.fullmatch(r"\d+\.\d+\.\d+", openresearchstudio.__version__)
    pyproject = (REPO_ROOT / "pyproject.toml").read_text(encoding="utf-8")
    assert 'dynamic = ["version"]' in pyproject
    assert 'path = "openresearchstudio/__init__.py"' in pyproject


def test_catalog_uses_only_relative_paths_and_licenses_present() -> None:
    cat = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    assert cat["path_mode"] == "relative_to_asset_root"
    assert cat["total_canonical"] == 1311
    assert cat["quarantined"] == 0
    assert len(cat["skills"]) == 1311

    for entry in cat["skills"]:
        fp = str(entry["file_path"])
        assert not fp.startswith("/"), f"Absolute POSIX path in catalog: {entry['id']} -> {fp}"
        assert not (len(fp) > 2 and fp[1] == ":"), f"Windows drive path in catalog: {entry['id']} -> {fp}"
        assert fp.startswith(("domain_packs/", "bundled_skills/")), f"Unexpected root for {entry['id']}: {fp}"
        resolved = resolve_skill_file_path(fp, asset_root=REPO_ROOT)
        assert resolved.is_file(), f"Missing skill file on disk: {entry['id']} -> {resolved}"

    rep = json.loads(AUDIT_REPORT_PATH.read_text(encoding="utf-8"))
    for item in rep:
        rfp = str(item.get("file_path", ""))
        assert not rfp.startswith("/"), f"Absolute path in security_audit_report: {item['id']} -> {rfp}"

    expected_repos = (
        "science-superpowers",
        "academic-writing-skills",
        "pfc-scientific-research-agent",
        "claude-scientific-writer",
        "scientific-agent-skills",
        "medical-research-skills",
        "scientific-agents",
    )
    for repo in expected_repos:
        lic = REPO_ROOT / "bundled_skills" / repo / "LICENSE"
        assert lic.is_file() and lic.stat().st_size > 100, f"Missing MIT LICENSE for {repo}"


@pytest.mark.asyncio
async def test_relative_skills_load_and_traversal_blocked(tmp_path: Path) -> None:
    db_path = tmp_path / "state.db"
    await run_migrations(db_path)
    conn = await open_connection(db_path)
    try:
        stats = await sync_skill_catalog(conn, catalog_path=resolve_skill_catalog_path())
        assert stats["total_rows"] == 1311
        roots = default_skill_allowed_roots(tmp_path)

        s_dp = await skills_load(conn, skill_id="ors:math-proof-strategy-and-rigor", allowed_roots=roots)
        s_bundled = await skills_load(conn, skill_id="scientific-agent-skills:sympy", allowed_roots=roots)
        assert len(s_dp["content"]) > 100
        assert len(s_bundled["content"]) > 100

        # Files a bundled skill mentions but that are not shipped are reported, never implied
        s_partial = await skills_load(
            conn, skill_id="claude-scientific-writer:citation-management", allowed_roots=roots, max_chars=24000
        )
        assert "scripts/search_openalex.py" in s_partial["missing_companion_files"]
        assert "https://github.com/K-Dense-AI/claude-scientific-writer" in s_partial["companion_note"]
        assert "missing_companion_files" not in s_dp

        # Traversal outside allowed_roots must still be rejected
        await conn.execute(
            """
            INSERT INTO skills (
                id, name, description, domain, phase, category, rigidity,
                origin, project_id, source_repo, license, audit_status, audit_notes,
                file_path, sha256, precedence, enabled, language, updated_at
            ) VALUES (
                'test:escape', 'escape', 'Escape attempt', 'general', 'any', 'domain', 'flexible',
                'builtin', NULL, 'test', 'MIT', 'verified', 'test',
                '../../etc/passwd', 'abc', 10, 1, 'en', '2026-01-01T00:00:00Z'
            )
            """
        )
        await conn.commit()
        with pytest.raises(PermissionError, match="escapes allowed roots"):
            await skills_load(conn, skill_id="test:escape", allowed_roots=roots)
    finally:
        await conn.close()


def test_phi_scanner_flags_unread_pdfs(tmp_path: Path) -> None:
    pdf = tmp_path / "sample.pdf"
    pdf.write_bytes(b"%PDF-1.4\nfake pdf bytes\n")

    with patch("openresearchstudio.studio.auditors.phi_scanner.shutil.which", return_value=None):
        res_missing = scan_path(pdf)
    assert res_missing["passed"] is False
    assert res_missing["files_scanned"] == 0
    assert res_missing["unscanned_count"] == 1
    assert res_missing["unscanned_files"] == [{"file": "sample.pdf", "reason": "pdftotext_not_installed"}]
    assert any(f["kind"] == "phi_pdf_unscanned" and f["severity"] == "high" for f in res_missing["findings"])

    fake_fail = subprocess.CompletedProcess(args=["pdftotext"], returncode=1, stdout="", stderr="corrupt")
    with (
        patch("openresearchstudio.studio.auditors.phi_scanner.shutil.which", return_value="/usr/bin/pdftotext"),
        patch("openresearchstudio.studio.auditors.phi_scanner.subprocess.run", return_value=fake_fail),
    ):
        res_fail = scan_path(pdf)
    assert res_fail["passed"] is False
    assert res_fail["files_scanned"] == 0
    assert res_fail["unscanned_count"] == 1
    assert res_fail["unscanned_files"] == [{"file": "sample.pdf", "reason": "pdftotext_failed_rc_1"}]


def test_dismissed_unread_pdf_does_not_cover_a_replaced_file(tmp_path: Path) -> None:
    folder = tmp_path / "bundle"
    folder.mkdir()
    pdf = folder / "report.pdf"
    pdf.write_bytes(b"%PDF-1.4 first")
    with patch("openresearchstudio.studio.auditors.phi_scanner.shutil.which", return_value=None):
        dismissed = {f["finding_hash"] for f in scan_path(folder)["findings"]}
        assert scan_path(folder, dismissed_hashes=dismissed)["passed"] is True

        pdf.write_bytes(b"%PDF-1.4 a different document")
        replaced = scan_path(folder, dismissed_hashes=dismissed)
    assert replaced["passed"] is False
    assert replaced["unscanned_count"] == 1


def test_windows_compatibility_helpers(tmp_path: Path) -> None:
    # _venv_python_path
    vdir = tmp_path / ".venv"
    assert _venv_python_path(vdir, platform="win32") == vdir / "Scripts" / "python.exe"
    assert _venv_python_path(vdir, platform="linux") == vdir / "bin" / "python"

    # _is_blocked_fs_path for Windows system paths
    assert _is_blocked_fs_path(r"C:\Windows\System32", platform="win32") is True
    assert _is_blocked_fs_path(r"C:\Program Files\App", platform="win32") is True
    assert _is_blocked_fs_path(r"D:\System Volume Information", platform="win32") is True
    assert _is_blocked_fs_path(r"D:\Research\Data", platform="win32") is False

    # Symlink OSError fallback for paper library
    blob = tmp_path / "blob.pdf"
    blob.write_bytes(b"%PDF-1.4 content")
    proj = tmp_path / "proj"
    proj.mkdir()
    with patch("openresearchstudio.studio.paper_library.os.symlink", side_effect=OSError("denied")):
        rel = _ensure_project_symlink(proj, "Test Paper", "1234567890", blob)
    assert (proj / rel).is_file()
    assert (proj / rel).read_bytes() == b"%PDF-1.4 content"

    # Symlink OSError fallback for file dataset + unlink
    ds_file = tmp_path / "cohort.csv"
    ds_file.write_text("id,val\n1,2\n", encoding="utf-8")
    with patch("openresearchstudio.studio.datasets.os.symlink", side_effect=OSError("denied")):
        _link_dataset_into_project(proj, "abcd1234-xxxx", "My Cohort", ds_file)
    assert list((proj / "data").glob("*-abcd1234"))
    _unlink_dataset_from_project(proj, "abcd1234-xxxx")
    assert not list((proj / "data").glob("*-abcd1234"))

    # Symlink OSError fallback for large directory dataset -> pointer JSON + unlink
    ds_dir = tmp_path / "big_ds"
    ds_dir.mkdir()
    (ds_dir / "part.bin").write_bytes(b"abc")
    fake_mklink_fail = subprocess.CompletedProcess(args=["cmd"], returncode=1, stdout="", stderr="denied")
    with (
        patch("openresearchstudio.studio.datasets.os.symlink", side_effect=OSError("denied")),
        patch("openresearchstudio.studio.datasets.subprocess.run", return_value=fake_mklink_fail),
        patch("openresearchstudio.studio.datasets._dir_size_bounded", return_value=999_999_999),
    ):
        _link_dataset_into_project(proj, "efgh5678-xxxx", "Huge Cohort", ds_dir)
    ptrs = list((proj / "data").glob("*-efgh5678.ors-link.json"))
    assert len(ptrs) == 1
    assert json.loads(ptrs[0].read_text(encoding="utf-8"))["target_path"] == str(ds_dir)
    _unlink_dataset_from_project(proj, "efgh5678-xxxx")
    assert not list((proj / "data").glob("*-efgh5678*"))

    # Windows service detection reports none when no scheduled task exists
    miss = subprocess.CompletedProcess(args=["schtasks"], returncode=1, stdout="", stderr="not found")
    svc_none = detect_user_service(platform="win32", command_runner=lambda _c, _e: miss)
    assert svc_none.kind == "none"
    assert "legacy" not in svc_none.instruction.lower()

    hit = subprocess.CompletedProcess(args=["schtasks"], returncode=0, stdout="OK", stderr="")
    svc_hit = detect_user_service(platform="win32", command_runner=lambda _c, _e: hit)
    assert svc_hit.kind == "schtasks"
    assert "OpenResearchStudio" in svc_hit.restart_command


def test_doctor_checks_and_start_cli() -> None:
    assets_chk = _check_bundled_assets()
    assert assets_chk.name == "bundled_assets"
    assert assets_chk.details["domain_packs"] == 12
    assert assets_chk.details["catalog_skills"] == 1311

    with patch("openresearchstudio.cli.doctor.shutil.which", return_value=None):
        tools_chk = _check_optional_research_tools(env=None)
    assert tools_chk.status == "warn"
    assert "pdftotext" in tools_chk.message
    assert "pandoc" in tools_chk.message
    with patch("openresearchstudio.cli.doctor.shutil.which", return_value=None):
        on_windows = _check_optional_research_tools(env=None, platform="win32")
        on_macos = _check_optional_research_tools(env=None, platform="darwin")
    assert "winget install JohnMacFarlane.Pandoc" in on_windows.message
    assert "brew install poppler" in on_macos.message

    parser = _build_parser()
    ns = parser.parse_args(["start", "--no-browser", "--port", "9090"])
    assert ns.command == "start"
    assert ns.no_browser is True
    assert ns.port == 9090
