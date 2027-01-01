r"""Deterministic 3-way Number-to-Source Diff Auditor (Decimal exact math).

Verifies inline markers (HTML `<!-- ors-num: ... -->`, LaTeX `% ors-num: ...`, and
`\orsnum{source::field}{value}`) plus `manuscript/numeric_links.json` against canonical
CSV/JSON files in `results/` AND verifies reported values appear in the manuscript text.
"""

from __future__ import annotations

import csv
import json
import re
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from openresearchstudio.studio.auditors.phi_scanner import compute_finding_hash

_HTML_NUM_RE = re.compile(
    r"<!--\s*ors-num:\s*([^:>\s]+)::([^\s:>]+)(?::([^\s>]+))?\s*-->\s*([+-]?\d+(?:\.\d+)?)\s*<!--\s*/ors-num\s*-->"
)
_LATEX_COMMENT_NUM_RE = re.compile(
    r"%\s*ors-num:\s*([^:\s]+)::([^\s:]+)(?::([^\s]+))?\s*->\s*([+-]?\d+(?:\.\d+)?)"
)
_LATEX_MACRO_NUM_RE = re.compile(
    r"\\orsnum\{([^:}\s]+)::([^\s:}]+)(?::([^\s}]+))?\}\{([+-]?\d+(?:\.\d+)?)\}"
)
_MANIFEST_NAME = "numeric_links.json"


def _to_decimal(val: Any) -> Decimal | None:
    if isinstance(val, bool) or val is None:
        return None
    try:
        return Decimal(str(val).strip())
    except (InvalidOperation, ValueError):
        return None


def _lookup_source_value(results_dir: Path, rel_file: str, field_path: str) -> Decimal | None:
    target = (results_dir.parent / rel_file).resolve()
    if not target.is_relative_to(results_dir.resolve()) or not target.exists():
        return None
    suffix = target.suffix.lower()
    if suffix == ".json":
        try:
            data: Any = json.loads(target.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        for part in field_path.split("."):
            if isinstance(data, dict) and part in data:
                data = data[part]
            elif isinstance(data, list) and part.isdigit():
                idx = int(part)
                if 0 <= idx < len(data):
                    data = data[idx]
                else:
                    return None
            else:
                return None
        return _to_decimal(data)
    if suffix == ".csv":
        with target.open("r", encoding="utf-8") as handle:
            rows = list(csv.DictReader(handle))
        parts = field_path.split(".")
        if len(parts) != 2:
            return None
        row_sel, col = parts
        if "=" in row_sel:
            k, v = row_sel.split("=", 1)
            for row in rows:
                if row.get(k) == v and col in row:
                    return _to_decimal(row[col])
        elif row_sel.isdigit():
            idx = int(row_sel)
            if 0 <= idx < len(rows) and col in rows[idx]:
                return _to_decimal(rows[idx][col])
    return None


def _decimals_from_fmt(fmt: str | None, reported_str: str) -> int:
    if fmt:
        m = re.fullmatch(r"\.(\d+)f", fmt.strip())
        if m:
            return int(m.group(1))
    if "." in reported_str:
        return len(reported_str.split(".", 1)[1])
    return 0


def _within_rounding_ulp(src_val: Decimal, rep_val: Decimal, decimals: int) -> bool:
    """Allow standard half-up / half-even ±0.5 ULP rounding agreement."""
    half_ulp = Decimal("0.5") * (Decimal(10) ** (-decimals)) + Decimal("1e-12")
    return abs(src_val - rep_val) <= half_ulp


def audit_numeric_diff(
    project_root: Path,
    *,
    include_results: bool = False,
    target_paths: list[Path] | None = None,
) -> dict[str, Any]:
    """Check every linked manuscript/report number against its source in `results/` with Decimal math."""
    ms_dir = project_root / "manuscript"
    res_dir = project_root / "results"
    findings: list[dict[str, Any]] = []
    checked = 0

    if target_paths is not None:
        ms_files = sorted(p for p in target_paths if p.is_file() and p.suffix.lower() in {".md", ".tex"})
    else:
        from openresearchstudio.studio.auditors.citation_verifier import _is_safe_regular_file

        ms_files = (
            sorted(
                p
                for p in ms_dir.rglob("*")
                if _is_safe_regular_file(p, ms_dir) and p.suffix.lower() in {".md", ".tex"} and "template" not in p.relative_to(ms_dir).parts
            )
            if ms_dir.exists()
            else []
        )
        if include_results and res_dir.exists():
            ms_files.extend(
                p
                for p in sorted(res_dir.rglob("*"))
                if _is_safe_regular_file(p, res_dir) and p.suffix.lower() in {".md", ".tex"} and p not in ms_files
            )

    if not ms_dir.exists() and not ms_files:
        return {
            "auditor": "numeric_diff",
            "passed": True,
            "checked_count": 0,
            "findings": [],
        }

    all_ms_text_parts: list[str] = []

    for fp in ms_files:
        text = fp.read_text(encoding="utf-8", errors="ignore")
        all_ms_text_parts.append(text)
        rel_name = fp.resolve().relative_to(project_root.resolve()).as_posix() if fp.resolve().is_relative_to(project_root.resolve()) else fp.name
        for rx in (_HTML_NUM_RE, _LATEX_COMMENT_NUM_RE, _LATEX_MACRO_NUM_RE):
            for match in rx.finditer(text):
                rel_file, field_path, fmt, reported_str = match.groups()
                checked += 1
                src_val = _lookup_source_value(res_dir, rel_file, field_path)
                if src_val is None:
                    findings.append(
                        {
                            "kind": "missing_numeric_source",
                            "severity": "high",
                            "file": rel_name,
                            "source": f"{rel_file}::{field_path}",
                            "reported": reported_str,
                            "actual": reported_str,
                            "detail": "Linked source metric could not be found in results/.",
                            "finding_hash": compute_finding_hash("missing_numeric_source", rel_name, f"{rel_file}::{field_path}"),
                        }
                    )
                    continue
                rep_val = _to_decimal(reported_str)
                decimals = _decimals_from_fmt(fmt, reported_str)
                expected_str = f"{src_val:.{decimals}f}"
                if rep_val is None or not _within_rounding_ulp(src_val, rep_val, decimals):
                    findings.append(
                        {
                            "kind": "numeric_mismatch",
                            "severity": "high",
                            "file": rel_name,
                            "source": f"{rel_file}::{field_path}",
                            "reported": reported_str,
                            "actual": reported_str,
                            "expected": expected_str,
                            "source_raw": str(src_val),
                            "detail": f"Reported {reported_str} != source {expected_str} (raw {src_val}).",
                            "finding_hash": compute_finding_hash("numeric_mismatch", rel_name, f"{rel_file}::{field_path}", reported_str),
                        }
                    )

    combined_ms_text = "\n".join(all_ms_text_parts)

    manifest_path = ms_dir / _MANIFEST_NAME
    if manifest_path.exists() and (target_paths is None or manifest_path in target_paths):
        raw_manifest = manifest_path.read_text(encoding="utf-8", errors="ignore")
        manifest_checked = 0
        manifest_parse_error = False
        entries: list[dict[str, Any]] = []
        try:
            loaded = json.loads(raw_manifest)
            if isinstance(loaded, list):
                entries = [e for e in loaded if isinstance(e, dict)]
            elif isinstance(loaded, dict) and isinstance(loaded.get("links"), list):
                entries = [e for e in loaded["links"] if isinstance(e, dict)]
            elif raw_manifest.strip():
                manifest_parse_error = True
        except Exception:
            if raw_manifest.strip():
                manifest_parse_error = True

        for entry in entries:
            if "source" in entry and "::" in str(entry.get("source", "")):
                rel_file, field_path = str(entry["source"]).split("::", 1)
            else:
                rel_file = str(entry.get("source_file", ""))
                field_path = str(entry.get("field", ""))
            raw_reported = entry["reported_value"] if "reported_value" in entry else entry.get("reported", "")
            reported_str = str(raw_reported)
            fmt = entry.get("format")
            tolerance = entry.get("tolerance")
            label = str(entry.get("label", f"{rel_file}::{field_path}"))
            checked += 1
            manifest_checked += 1
            src_val = _lookup_source_value(res_dir, rel_file, field_path)
            if src_val is None:
                findings.append(
                    {
                        "kind": "missing_numeric_source",
                        "severity": "high",
                        "label": label,
                        "source": f"{rel_file}::{field_path}",
                        "reported": reported_str,
                        "actual": reported_str,
                        "detail": f"{label}: source {rel_file}::{field_path} not found in results/.",
                        "finding_hash": compute_finding_hash("missing_numeric_source", label, f"{rel_file}::{field_path}"),
                    }
                )
                continue
            rep_val = _to_decimal(raw_reported)
            if tolerance is not None:
                tol = _to_decimal(tolerance)
                if tol is None or rep_val is None:
                    findings.append(
                        {
                            "kind": "numeric_mismatch",
                            "severity": "high",
                            "label": label,
                            "source": f"{rel_file}::{field_path}",
                            "reported": reported_str,
                            "actual": reported_str,
                            "source_raw": str(src_val),
                            "tolerance": tolerance,
                            "detail": f"{label}: invalid reported value or tolerance ({reported_str!r}, tol={tolerance!r}).",
                            "finding_hash": compute_finding_hash("numeric_mismatch", label, reported_str),
                        }
                    )
                    continue
                diff = abs(src_val - rep_val)
                if diff > tol:
                    findings.append(
                        {
                            "kind": "numeric_mismatch",
                            "severity": "high",
                            "label": label,
                            "source": f"{rel_file}::{field_path}",
                            "reported": reported_str,
                            "actual": reported_str,
                            "expected": str(src_val),
                            "source_raw": str(src_val),
                            "tolerance": str(tol),
                            "diff": str(diff),
                            "detail": f"{label}: |{rep_val} - {src_val}| = {diff} > tolerance {tol}.",
                            "finding_hash": compute_finding_hash("numeric_mismatch", label, reported_str, src_val),
                        }
                    )
            else:
                decimals = _decimals_from_fmt(fmt, reported_str)
                expected_str = f"{src_val:.{decimals}f}"
                if rep_val is None or not _within_rounding_ulp(src_val, rep_val, decimals):
                    findings.append(
                        {
                            "kind": "numeric_mismatch",
                            "severity": "high",
                            "label": label,
                            "source": f"{rel_file}::{field_path}",
                            "reported": reported_str,
                            "actual": reported_str,
                            "expected": expected_str,
                            "source_raw": str(src_val),
                            "detail": f"{label}: reported {reported_str} != source {expected_str}.",
                            "finding_hash": compute_finding_hash("numeric_mismatch", label, reported_str, expected_str),
                        }
                    )
            # 3-way check: confirm reported text actually appears in manuscript draft when manuscript exists
            if combined_ms_text and reported_str and reported_str not in combined_ms_text:
                findings.append(
                    {
                        "kind": "unanchored_numeric_link",
                        "severity": "medium",
                        "label": label,
                        "source": f"{rel_file}::{field_path}",
                        "reported": reported_str,
                        "actual": reported_str,
                        "detail": f"{label}: value {reported_str} verified against results/, but exact token not found in manuscript text.",
                        "finding_hash": compute_finding_hash("unanchored_numeric_link", label, reported_str),
                    }
                )

        if manifest_parse_error:
            findings.append(
                {
                    "kind": "unparsed_numeric_manifest",
                    "severity": "high",
                    "file": _MANIFEST_NAME,
                    "detail": "manuscript/numeric_links.json exists and is non-empty, but 0 numeric links were parsed.",
                    "finding_hash": compute_finding_hash("unparsed_numeric_manifest"),
                }
            )

    high_count = sum(1 for f in findings if f.get("severity") == "high")
    return {
        "auditor": "numeric_diff",
        "passed": high_count == 0,
        "checked_count": checked,
        "findings": findings,
    }
