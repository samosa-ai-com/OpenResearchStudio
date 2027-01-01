"""Tests for bundled legal documents and root legal markdown parity."""

from __future__ import annotations

from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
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


async def test_legal_endpoint_and_consent_timestamp_persistence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ORS_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("ORS_VAULT_BACKEND", "encrypted_file")
    monkeypatch.setenv("ORS_TELEMETRY", "0")
    app = create_gateway_app(config=EnvConfig.from_env())
    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://127.0.0.1:8790",
        ) as ac:
            r_before = await ac.get("/api/v1/studio/legal")
            assert r_before.status_code == 200
            data_before = r_before.json()
            assert data_before["publisher"] == LEGAL_PUBLISHER
            assert data_before["terms_accepted"] is False
            assert data_before["accepted_version"] == 0
            assert data_before["accepted_at"] is None
            assert [d["id"] for d in data_before["documents"]] == [
                "terms",
                "disclaimer",
                "privacy",
                "notices",
            ]

            r_reject = await ac.post(
                "/api/v1/studio/telemetry/consent",
                json={
                    "terms_accepted": False,
                    "telemetry_enabled": False,
                    "surface": "first_run",
                },
            )
            assert r_reject.status_code == 400

            r_accept = await ac.post(
                "/api/v1/studio/telemetry/consent",
                json={
                    "terms_accepted": True,
                    "telemetry_enabled": False,
                    "surface": "first_run",
                },
            )
            assert r_accept.status_code == 200
            status_after = r_accept.json()
            assert status_after["terms_accepted"] is True
            assert status_after["terms_accepted_version"] == LEGAL_POLICY_VERSION
            assert isinstance(status_after["terms_accepted_at"], str)
            assert status_after["terms_accepted_at"].endswith("Z")

            r_status = await ac.get("/api/v1/studio/telemetry/status")
            assert r_status.status_code == 200
            assert r_status.json()["terms_accepted_at"] == status_after["terms_accepted_at"]

            r_after = await ac.get("/api/v1/studio/legal")
            assert r_after.status_code == 200
            data_after = r_after.json()
            assert data_after["terms_accepted"] is True
            assert data_after["accepted_version"] == LEGAL_POLICY_VERSION
            assert data_after["accepted_at"] == status_after["terms_accepted_at"]
