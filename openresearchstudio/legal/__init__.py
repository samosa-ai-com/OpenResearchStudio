"""Canonical bundled legal documents and corporate metadata for OpenResearchStudio."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from openresearchstudio.telemetry.vocab import POLICY_VERSION

LEGAL_DIR = Path(__file__).resolve().parent

LEGAL_PUBLISHER = "Samosa AI Private Limited"
LEGAL_REGISTERED_OFFICE = (
    "LGF Ashirwad Building, Lakhimpur Road, Gola Gokaran Nath, "
    "Kheri - 262802, Uttar Pradesh, India"
)
LEGAL_CONTACT_EMAIL = "contact@samosa-ai.com"
LEGAL_WEBSITE = "https://samosa-ai.com"
LEGAL_LICENSE = "AGPL-3.0-or-later"
LEGAL_EFFECTIVE_DATE = "2027-01-01"
LEGAL_EFFECTIVE_DATE_DISPLAY = "1 January 2027"
LEGAL_POLICY_VERSION = POLICY_VERSION

LEGAL_DOC_SPECS: tuple[dict[str, str], ...] = (
    {
        "id": "terms",
        "title": "Terms of Service",
        "short_title": "Terms",
        "summary": "Eligibility, AGPL-3.0 precedence, acceptable use, liability cap, indemnification, and governing law.",
        "filename": "terms.md",
    },
    {
        "id": "disclaimer",
        "title": "Research Integrity & AI Disclaimer",
        "short_title": "Research Disclaimer",
        "summary": "AI hallucination limits, human authorship, IRB/HIPAA/no-BAA notice, CBRN ban, and paywall compliance.",
        "filename": "disclaimer.md",
    },
    {
        "id": "privacy",
        "title": "Privacy & Data Retention Policy",
        "short_title": "Privacy Policy",
        "summary": "Local-first storage, closed-vocabulary telemetry, opt-out controls, and GDPR/CCPA/DPDP rights.",
        "filename": "privacy-data-retention.md",
    },
    {
        "id": "notices",
        "title": "Open-Source & Third-Party Notices",
        "short_title": "Notices",
        "summary": "GNU AGPL-3.0-or-later license, MIT bundled skill packs, and ecosystem attributions.",
        "filename": "notices.md",
    },
)


def _load_markdown(filename: str) -> str:
    path = LEGAL_DIR / filename
    return path.read_text(encoding="utf-8")


def list_legal_documents() -> list[dict[str, Any]]:
    """Return all bundled legal documents with metadata and markdown content."""
    return [
        {
            "id": spec["id"],
            "title": spec["title"],
            "short_title": spec["short_title"],
            "summary": spec["summary"],
            "last_updated": LEGAL_EFFECTIVE_DATE,
            "content": _load_markdown(spec["filename"]),
        }
        for spec in LEGAL_DOC_SPECS
    ]


def get_legal_document(doc_id: str) -> dict[str, Any]:
    """Return a single legal document by ID, raising KeyError if unknown."""
    key = doc_id.strip().lower()
    for spec in LEGAL_DOC_SPECS:
        if spec["id"] == key:
            return {
                "id": spec["id"],
                "title": spec["title"],
                "short_title": spec["short_title"],
                "summary": spec["summary"],
                "last_updated": LEGAL_EFFECTIVE_DATE,
                "content": _load_markdown(spec["filename"]),
            }
    raise KeyError(f"Unknown legal document: {doc_id}")


def get_legal_bundle(
    *,
    terms_accepted: bool,
    accepted_version: int,
    accepted_at: str | None,
) -> dict[str, Any]:
    """Build the API payload for `GET /api/v1/studio/legal`."""
    return {
        "policy_version": LEGAL_POLICY_VERSION,
        "effective_date": LEGAL_EFFECTIVE_DATE,
        "effective_date_display": LEGAL_EFFECTIVE_DATE_DISPLAY,
        "publisher": LEGAL_PUBLISHER,
        "registered_office": LEGAL_REGISTERED_OFFICE,
        "contact_email": LEGAL_CONTACT_EMAIL,
        "website": LEGAL_WEBSITE,
        "license": LEGAL_LICENSE,
        "terms_accepted": bool(terms_accepted),
        "accepted_version": max(0, int(accepted_version or 0)),
        "accepted_at": accepted_at,
        "documents": list_legal_documents(),
    }
