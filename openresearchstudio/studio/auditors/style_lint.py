"""Deterministic journal style, word-cap, and required-statement linter."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from openresearchstudio.studio.auditors.phi_scanner import compute_finding_hash
from openresearchstudio.studio.author_voice import (
    compare_draft_to_voice,
    detect_overclaims,
)

_LATEX_ABS_RE = re.compile(r"\\begin\{abstract\}(.*?)\\end\{abstract\}", re.S | re.I)
_MD_ABS_RE = re.compile(r"#+\s*abstract\s*\n(.*?)(?:\n#+|\Z)", re.S | re.I)

DEFAULT_REQUIRED_STATEMENTS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "ethics_or_irb",
        re.compile(
            r"\b(ethics|irb|institutional review board|declaration of helsinki|iacuc|arrive|animal care|not applicable)\b",
            re.I,
        ),
    ),
    ("data_availability", re.compile(r"\bdata\s+(?:and\s+code\s+)?availability\b", re.I)),
    ("conflict_of_interest", re.compile(r"\b(conflict[s]?\s+of\s+interest|competing\s+interest[s]?)\b", re.I)),
    ("ai_use_disclosure", re.compile(r"\b(icmje|generative\s+ai|ai[- ]assisted|artificial\s+intelligence.*disclosure)\b", re.I)),
)


def audit_style(
    project_root: Path,
    *,
    abstract_max_words: int = 250,
    forbid_em_dash: bool = False,
    voice_profile: dict[str, Any] | None = None,
    phase: str = "submission_bundle",
) -> dict[str, Any]:
    """Check abstract word count, required submission statements, formatting, overclaims & voice drift."""
    ms_dir = project_root / "manuscript"
    if not ms_dir.exists():
        return {
            "auditor": "style_lint",
            "passed": True,
            "findings": [],
            "note": "No manuscript directory present.",
        }

    candidates = [
        p
        for p in sorted(ms_dir.rglob("*"))
        if p.is_file()
        and p.suffix.lower() in {".tex", ".md"}
        and "checklist" not in p.name.lower()
        and "template" not in p.relative_to(ms_dir).parts
    ]
    if not candidates:
        return {
            "auditor": "style_lint",
            "passed": True,
            "findings": [],
            "note": "No manuscript draft files present.",
        }

    combined = "\n".join(p.read_text(encoding="utf-8", errors="ignore") for p in candidates)
    findings: list[dict[str, Any]] = []
    # Downgrade missing boilerplate sections to medium during early drafting.
    req_severity = "medium" if phase in {"init", "lit_review", "gap_hypothesis", "full_analysis", "journal_match", "drafting"} else "high"

    abs_match = _LATEX_ABS_RE.search(combined) or _MD_ABS_RE.search(combined)
    abs_words = 0
    if abs_match:
        cleaned = re.sub(r"\\[a-zA-Z]+\{([^}]*)\}", r"\1", abs_match.group(1))
        cleaned = re.sub(r"\\[a-zA-Z]+", " ", cleaned)
        abs_words = len(re.findall(r"[A-Za-z0-9'-]+", cleaned))
        if abs_words > abstract_max_words:
            findings.append(
                {
                    "kind": "abstract_too_long",
                    "severity": req_severity,
                    "word_count": abs_words,
                    "limit": abstract_max_words,
                    "detail": f"Abstract has {abs_words} words (limit: {abstract_max_words}).",
                    "finding_hash": compute_finding_hash("abstract_too_long", abstract_max_words),
                }
            )
    else:
        findings.append(
            {
                "kind": "missing_abstract",
                "severity": "medium",
                "detail": "Could not detect an Abstract section in manuscript files.",
                "finding_hash": compute_finding_hash("missing_abstract"),
            }
        )

    for label, pattern in DEFAULT_REQUIRED_STATEMENTS:
        if not pattern.search(combined):
            findings.append(
                {
                    "kind": f"missing_{label}",
                    "severity": req_severity,
                    "detail": f"Required statement missing: {label.replace('_', ' ')}.",
                    "finding_hash": compute_finding_hash(f"missing_{label}"),
                }
            )

    if forbid_em_dash and "—" in combined:
        findings.append(
            {
                "kind": "em_dash_detected",
                "severity": "medium",
                "detail": "Em dash (—) found; journal rule prefers alternative punctuation.",
                "finding_hash": compute_finding_hash("em_dash_detected"),
            }
        )

    for hit in detect_overclaims(combined):
        findings.append(
            {
                "kind": "overclaiming_detected",
                "severity": "medium",
                "phrase": hit["phrase"],
                "detail": f"Potential overclaiming phrase '{hit['phrase']}' — calibrate to evidence strength.",
                "finding_hash": compute_finding_hash("overclaiming_detected", hit["phrase"]),
            }
        )

    voice_comparison: dict[str, Any] | None = None
    has_voice = bool(
        voice_profile
        and voice_profile.get("enabled", True)
        and (
            voice_profile.get("samples")
            or voice_profile.get("learned_rules")
            or voice_profile.get("custom_rules")
        )
    )
    if has_voice and voice_profile is not None:
        voice_comparison = compare_draft_to_voice(combined, voice_profile)
        for vf in voice_comparison.get("findings") or []:
            if vf.get("kind") == "overclaiming_detected":
                continue
            vf.setdefault("finding_hash", compute_finding_hash(vf.get("kind", "voice"), vf.get("detail", "")))
            findings.append(vf)

    high_count = sum(1 for f in findings if f.get("severity") == "high")
    out: dict[str, Any] = {
        "auditor": "style_lint",
        "passed": high_count == 0,
        "abstract_words": abs_words,
        "abstract_limit": abstract_max_words,
        "findings": findings,
    }
    if voice_comparison is not None:
        out["voice_comparison"] = voice_comparison
    return out
