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
from openresearchstudio.studio.portal_kit import count_abstract_words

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
    include_results: bool = False,
    target_paths: list[Path] | None = None,
) -> dict[str, Any]:
    """Check abstract word count, required submission statements, formatting, overclaims & voice drift."""
    ms_dir = project_root / "manuscript"
    res_dir = project_root / "results"
    ms_resolved = ms_dir.resolve() if ms_dir.exists() else None

    if target_paths is not None:
        candidates = [
            p
            for p in sorted(target_paths)
            if p.is_file() and p.suffix.lower() in {".tex", ".md"} and "checklist" not in p.name.lower()
        ]
    else:
        from openresearchstudio.studio.auditors.citation_verifier import _is_safe_regular_file

        candidates = (
            [
                p
                for p in sorted(ms_dir.rglob("*"))
                if _is_safe_regular_file(p, ms_dir)
                and p.suffix.lower() in {".tex", ".md"}
                and "checklist" not in p.name.lower()
                and "template" not in p.relative_to(ms_dir).parts
            ]
            if ms_dir.exists()
            else []
        )
        if include_results and res_dir.exists():
            candidates.extend(
                p
                for p in sorted(res_dir.rglob("*"))
                if _is_safe_regular_file(p, res_dir) and p.suffix.lower() in {".tex", ".md"} and p not in candidates
            )

    if not candidates:
        from openresearchstudio.studio.auditors.citation_verifier import _is_safe_regular_file

        res_reports = (
            sorted(p for p in res_dir.rglob("*") if _is_safe_regular_file(p, res_dir) and p.suffix.lower() in {".tex", ".md"})
            if res_dir.exists()
            else []
        )
        note = "No manuscript directory present." if not ms_dir.exists() else "No manuscript draft files present."
        if res_reports:
            sample = [p.relative_to(project_root).as_posix() for p in res_reports[:5]]
            note += f" Found {len(res_reports)} report(s) in results/: {sample}; pass include_results=True or target_paths=[...] to audit them."
        return {
            "auditor": "style_lint",
            "passed": True,
            "findings": [],
            "note": note,
        }

    ms_candidates = [
        p for p in candidates if ms_resolved is not None and p.resolve().is_relative_to(ms_resolved)
    ]
    is_results_only = not ms_candidates

    combined = "\n".join(p.read_text(encoding="utf-8", errors="ignore") for p in candidates)
    ms_combined = "\n".join(p.read_text(encoding="utf-8", errors="ignore") for p in ms_candidates)
    findings: list[dict[str, Any]] = []
    # Downgrade missing boilerplate sections to medium during early drafting.
    req_severity = "medium" if phase in {"init", "lit_review", "gap_hypothesis", "full_analysis", "journal_match", "drafting"} else "high"

    abs_match = (_LATEX_ABS_RE.search(ms_combined) or _MD_ABS_RE.search(ms_combined)) if ms_candidates else None
    abs_words = 0
    if not is_results_only:
        if abs_match:
            abs_words = count_abstract_words(abs_match.group(1))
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
            if not pattern.search(ms_combined):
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
    if is_results_only:
        out["scope"] = "results_report"
    if voice_comparison is not None:
        out["voice_comparison"] = voice_comparison
    return out
