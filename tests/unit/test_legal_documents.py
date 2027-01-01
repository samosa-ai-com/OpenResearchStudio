"""Tests for bundled legal documents and root legal markdown parity."""

from __future__ import annotations

from pathlib import Path

import pytest

from openresearchstudio.legal import (
    LEGAL_CONTACT_EMAIL,
    LEGAL_EFFECTIVE_DATE,
    LEGAL_LICENSE,
    LEGAL_POLICY_VERSION,
    LEGAL_PUBLISHER,
    get_legal_bundle,
    get_legal_document,
    list_legal_documents,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
LEGAL_DIR = REPO_ROOT / "openresearchstudio" / "legal"


def test_list_and_get_legal_documents() -> None:
    docs = list_legal_documents()
    assert [d["id"] for d in docs] == ["terms", "disclaimer", "privacy", "notices"]
    for doc in docs:
        assert doc["title"]
        assert doc["summary"]
        assert doc["last_updated"] == LEGAL_EFFECTIVE_DATE
        assert len(doc["content"]) > 300
        fetched = get_legal_document(doc["id"])
        assert fetched == doc

    with pytest.raises(KeyError):
        get_legal_document("nonexistent")


def test_root_legal_files_match_bundled_docs_verbatim() -> None:
    mapping = {
        "TERMS.md": "terms.md",
        "DISCLAIMER.md": "disclaimer.md",
        "PRIVACY.md": "privacy-data-retention.md",
    }
    for root_name, bundled_name in mapping.items():
        root_text = (REPO_ROOT / root_name).read_text(encoding="utf-8")
        bundled_text = (LEGAL_DIR / bundled_name).read_text(encoding="utf-8")
        assert root_text == bundled_text, f"{root_name} drifted from {bundled_name}"


def test_required_corporate_and_research_clauses_present() -> None:
    terms = get_legal_document("terms")["content"]
    for needle in [
        LEGAL_PUBLISHER,
        LEGAL_CONTACT_EMAIL,
        "AGPL-3.0-or-later",
        "USD $100",
        "India",
        "18 years old",
        "indemnify",
        "CBRN",
        "DO_NOT_TRACK=1",
    ]:
        assert needle in terms, f"Missing clause in terms.md: {needle}"

    disclaimer = get_legal_document("disclaimer")["content"]
    for needle in [
        "fabricate",
        "ICMJE",
        "COPE",
        "IRB/IEC",
        "HIPAA",
        "Business Associate Agreement",
        "medical device",
        "CBRN",
        "paywalls",
    ]:
        assert needle in disclaimer, f"Missing clause in disclaimer.md: {needle}"

    privacy = get_legal_document("privacy")["content"]
    for needle in [
        LEGAL_PUBLISHER,
        LEGAL_CONTACT_EMAIL,
        "GDPR",
        "CCPA/CPRA",
        "DPDP",
        "do NOT sell personal information",
        "DO_NOT_TRACK=1",
        "ORS_TELEMETRY=0",
        "zero network requests",
    ]:
        assert needle in privacy, f"Missing clause in privacy-data-retention.md: {needle}"

    notices = get_legal_document("notices")["content"]
    assert "AGPL-3.0-or-later" in notices
    assert "K-Dense-AI/scientific-agent-skills" in notices


def test_get_legal_bundle_metadata() -> None:
    bundle = get_legal_bundle(
        terms_accepted=True,
        accepted_version=LEGAL_POLICY_VERSION,
        accepted_at="2027-01-01T00:00:00+00:00",
    )
    assert bundle["publisher"] == LEGAL_PUBLISHER
    assert bundle["license"] == LEGAL_LICENSE
    assert bundle["contact_email"] == LEGAL_CONTACT_EMAIL
    assert bundle["terms_accepted"] is True
    assert bundle["accepted_version"] == LEGAL_POLICY_VERSION
    assert bundle["accepted_at"] == "2027-01-01T00:00:00+00:00"
    assert len(bundle["documents"]) == 4
