"""Milestone 7 backend tests: deterministic portal copy-paste kit, last-audit hydration & custom journals."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.studio.auditors.style_lint import audit_style
from openresearchstudio.studio.portal_kit import (
    build_field_formats,
    count_abstract_words,
    strip_ors_markers,
)


def _make_client(tmp_path: Path) -> TestClient:
    data = tmp_path / "data"
    cfg = EnvConfig(
        data_dir=data,
        master_key_file=data / "master.key",
        env_file=data / ".env",
        host="127.0.0.1",
        port=8790,
        no_auth=True,
    )
    app = create_gateway_app(config=cfg)
    return TestClient(app)


def test_strip_ors_markers_word_count_and_xss_safe_html() -> None:
    raw_tex = (
        r"Accuracy reached \orsnum{metrics::acc}{0.942} and AUROC was "
        r"<!-- ors-num: metrics::auc -->0.981<!-- /ors-num --> "
        r"% ors-num: metrics::f1 -> 0.91"
        "\n<script>alert(1)</script> **bold** item."
    )
    stripped = strip_ors_markers(raw_tex)
    assert "orsnum" not in stripped
    assert "ors-num" not in stripped
    assert "0.942" in stripped
    assert "0.981" in stripped

    md_fmt = build_field_formats("<script>alert('xss')</script> **important** *result*", source_kind="markdown")
    assert "<script>" not in md_fmt["html"]
    assert "&lt;script&gt;" in md_fmt["html"]
    assert "<strong>important</strong>" in md_fmt["html"]
    assert "<em>result</em>" in md_fmt["html"]
    assert r"\textbf{important}" in md_fmt["latex"]
    assert r"\textit{result}" in md_fmt["latex"]


def test_portal_kit_latex_extraction_and_word_count_parity(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        r_proj = client.post("/api/v1/studio/projects", json={"name": "M7 Portal Study"})
        assert r_proj.status_code == 201
        proj = r_proj.json()["project"]
        slug = proj["slug"]
        root = Path(proj["root_path"])

        # Custom journal WITHOUT custom_ prefix (verifies is_custom fix!)
        r_cj = client.post(
            "/api/v1/studio/journals",
            json={
                "name": "Sleep AI Journal",
                "publisher": "Test Press",
                "abstract_max_words": 20,
                "author_guidelines_url": "https://example.org/guidelines",
            },
        )
        assert r_cj.status_code == 201, r_cj.text
        cj = r_cj.json()["journal"]
        assert cj["is_custom"] is True
        assert not cj["id"].startswith("custom_")

        # Select custom journal
        assert (
            client.post(
                f"/api/v1/studio/projects/{slug}/journal",
                json={"journal_id": cj["id"], "reporting_standard": "TRIPOD+AI"},
            ).status_code
            == 200
        )

        # Write LaTeX manuscript with internal markers, nested braces, authors, declarations
        abs_body = (
            r"We evaluate a \textbf{trustworthy} model achieving accuracy "
            r"\orsnum{metrics::acc}{0.95} on three species. "
            r"Results confirm strong generalization across developmental cohorts."
        )
        tex = (
            r"\title[Short Sleep AI]{Trustworthy \textbf{Cross-Species} Sleep Staging}" "\n"
            r"\author{Jane Doe\textsuperscript{1}* \and John Smith\textsuperscript{1} <john@example.edu>}" "\n"
            r"\affil[1]{University Lab}" "\n"
            r"\keywords{sleep staging, EEG, cross-species}" "\n"
            r"\begin{abstract}" "\n"
            f"{abs_body}\n"
            r"\end{abstract}" "\n"
            r"\section*{Ethics Approval}" "\n"
            r"Approved by IRB protocol 1234." "\n"
            r"\section*{Funding}" "\n"
            r"Funded by Grant XYZ." "\n"
            r"\section*{Data and Code Availability}" "\n"
            r"Code is available at https://example.org/repo." "\n"
            r"\section*{Competing Interests}" "\n"
            r"None declared." "\n"
            r"\section*{AI-Use Disclosure}" "\n"
            r"ICMJE compliant generative AI assistance disclosed." "\n"
            r"\section*{Author Contributions}" "\n"
            r"JD and JS designed and verified the study." "\n"
            r"\section*{Acknowledgments}" "\n"
            r"Thanks to the lab team." "\n"
        )
        (root / "manuscript").mkdir(parents=True, exist_ok=True)
        (root / "manuscript" / "main.tex").write_text(tex, encoding="utf-8")
        (root / "submission").mkdir(parents=True, exist_ok=True)
        (root / "submission" / "cover_letter.md").write_text(
            "Dear Editor,\n\nWe submit our manuscript with accuracy <!-- ors-num: metrics::acc -->0.95<!-- /ors-num -->.\n",
            encoding="utf-8",
        )

        # Last audit before running -> has_audit False
        r_last0 = client.get(f"/api/v1/studio/projects/{slug}/auditors/last")
        assert r_last0.status_code == 200
        assert r_last0.json()["has_audit"] is False

        # Run auditors -> hydrates last_audit.json
        r_run = client.post(f"/api/v1/studio/projects/{slug}/auditors/run")
        assert r_run.status_code == 200
        r_last1 = client.get(f"/api/v1/studio/projects/{slug}/auditors/last")
        assert r_last1.status_code == 200
        assert r_last1.json()["has_audit"] is True
        assert r_last1.json()["ran_at"]
        assert "style_lint" in r_last1.json()["auditors"]

        # Portal Kit extraction
        r_kit = client.get(f"/api/v1/studio/projects/{slug}/submission/portal-kit")
        assert r_kit.status_code == 200, r_kit.text
        kit = r_kit.json()
        assert kit["target_journal"]["id"] == cj["id"]
        assert kit["target_journal"]["abstract_max_words"] == 20
        assert kit["manuscript_source"] == "manuscript/main.tex"

        f = kit["fields"]
        assert f["title"]["plain"] == "Trustworthy Cross-Species Sleep Staging"
        assert "<strong>Cross-Species</strong>" in f["title"]["html"]
        assert f["running_title"]["plain"] == "Short Sleep AI"
        assert f["authors"]["count"] == 2
        assert f["authors"]["authors_list"][0]["name"] == "Jane Doe"
        assert f["authors"]["authors_list"][0]["corresponding"] is True
        assert f["authors"]["authors_list"][1]["email"] == "john@example.edu"
        assert f["keywords"]["items"] == ["sleep staging", "EEG", "cross-species"]
        assert "orsnum" not in f["abstract"]["plain"]
        assert "orsnum" not in f["abstract"]["latex"]
        assert "0.95" in f["abstract"]["plain"]
        assert "ors-num" not in f["cover_letter"]["plain"]
        assert f["cover_letter"]["source"] == "submission/cover_letter.md"

        # Word count parity with style_lint (exact match even with \orsnum markers!)
        style_res = audit_style(root, abstract_max_words=10)
        too_long = next((x for x in style_res["findings"] if x["kind"] == "abstract_too_long"), None)
        assert too_long is not None
        assert too_long["word_count"] == count_abstract_words(abs_body) == f["abstract"]["word_count"]
        assert f["abstract"]["word_limit"] == 20
        assert f["abstract"]["within_limit"] is (f["abstract"]["word_count"] <= 20)

        # Empty {} last_audit.json returns has_audit: False (never vacuous all_passed: True)
        (root / ".ors" / "last_audit.json").write_text("{}", encoding="utf-8")
        assert client.get(f"/api/v1/studio/projects/{slug}/auditors/last").json()["has_audit"] is False

        # All 7 declarations detected
        assert len(kit["declarations"]) == 7
        assert all(d["found"] for d in kit["declarations"])
        assert kit["populated_count"] == kit["total_fields_count"] == 13

        # Verify custom journal delete works
        r_del = client.delete(f"/api/v1/studio/journals/{cj['id']}")
        assert r_del.status_code == 200


def test_portal_kit_markdown_and_citation_cff_fallback(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        r_proj = client.post("/api/v1/studio/projects", json={"name": "M7 MD Study"})
        proj = r_proj.json()["project"]
        slug = proj["slug"]
        root = Path(proj["root_path"])

        (root / "CITATION.cff").write_text(
            "cff-version: 1.2.0\n"
            "title: CFF Fallback Title\n"
            "authors:\n"
            "  - given-names: Ada\n"
            "    family-names: Lovelace\n"
            "    affiliation: Analytical Engine Lab\n"
            "    orcid: 0000-0001-2345-6789\n"
            "keywords:\n"
            "  - algorithms\n"
            "  - computing\n",
            encoding="utf-8",
        )
        (root / "manuscript").mkdir(parents=True, exist_ok=True)
        (root / "manuscript" / "draft.md").write_text(
            "# Markdown Study Title\n\n"
            "## Abstract\n\n"
            "This study reports **strong** accuracy with <img src=x onerror=alert(1)> safety.\n\n"
            "## Ethics\n\nNot applicable.\n",
            encoding="utf-8",
        )

        kit = client.get(f"/api/v1/studio/projects/{slug}/submission/portal-kit").json()
        assert kit["fields"]["title"]["plain"] == "Markdown Study Title"
        assert kit["fields"]["authors"]["authors_list"][0]["name"] == "Ada Lovelace"
        assert kit["fields"]["authors"]["authors_list"][0]["orcid"] == "0000-0001-2345-6789"
        assert kit["fields"]["keywords"]["items"] == ["algorithms", "computing"]
        assert "<img" not in kit["fields"]["abstract"]["html"]
        assert "&lt;img" in kit["fields"]["abstract"]["html"]
        assert "<strong>strong</strong>" in kit["fields"]["abstract"]["html"]
        ethics = next(d for d in kit["declarations"] if d["key"] == "ethics")
        assert ethics["found"] is True


def test_portal_kit_security_and_latex_edge_cases(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        r_proj = client.post("/api/v1/studio/projects", json={"name": "M7 Edge Study"})
        proj = r_proj.json()["project"]
        slug = proj["slug"]
        root = Path(proj["root_path"])

        # Secret file outside project_root linked via symlink must NEVER be read
        secret = tmp_path / "host_secret.txt"
        secret.write_text("SUPER_SECRET_TOKEN_DO_NOT_LEAK", encoding="utf-8")
        (root / "submission").mkdir(parents=True, exist_ok=True)
        can_symlink = True
        try:
            (root / "submission" / "cover_letter.txt").symlink_to(secret)
            (root / "CITATION.cff").symlink_to(secret)
        except OSError as exc:
            if getattr(exc, "winerror", None) == 1314:
                can_symlink = False
            else:
                raise

        # \titlerunning before \title, \keywords with \sep, author credentials with commas, AI-Use Disclosure only
        (root / "manuscript").mkdir(parents=True, exist_ok=True)
        (root / "manuscript" / "main.tex").write_text(
            r"\titlerunning{Short Running}" "\n"
            r"\title{Full \textbf{Title} After Running}" "\n"
            r"\author{Jane Doe, MD, PhD \and John Smith <john@example.edu>}" "\n"
            r"\keywords{sleep \sep EEG \sep ML}" "\n"
            r"\section*{AI-Use Disclosure}" "\n"
            r"ICMJE disclosed." "\n",
            encoding="utf-8",
        )

        kit = client.get(f"/api/v1/studio/projects/{slug}/submission/portal-kit").json()
        if can_symlink:
            assert "SUPER_SECRET_TOKEN_DO_NOT_LEAK" not in str(kit)
            assert kit["fields"]["cover_letter"]["found"] is False
        assert kit["fields"]["title"]["plain"] == "Full Title After Running"
        assert kit["fields"]["running_title"]["plain"] == "Short Running"
        assert kit["fields"]["keywords"]["items"] == ["sleep", "EEG", "ML"]
        assert kit["fields"]["authors"]["count"] == 2
        assert "john@example.edu" not in kit["fields"]["authors"]["authors_list"][1]["name"]
        ai_decl = next(d for d in kit["declarations"] if d["key"] == "ai_use_disclosure")
        coi_decl = next(d for d in kit["declarations"] if d["key"] == "competing_interests")
        assert ai_decl["found"] is True
        assert coi_decl["found"] is False
