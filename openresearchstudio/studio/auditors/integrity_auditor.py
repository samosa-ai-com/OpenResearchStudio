"""Forensic anti-fabrication, leakage, and hash-consistency auditor (`integrity_auditor`)."""

from __future__ import annotations

import ast
import io
import re
import tokenize
from pathlib import Path
from typing import Any

from openresearchstudio.studio.auditors.phi_scanner import compute_finding_hash

_SYNTHETIC_CALLS = frozenset(
    {
        "make_classification",
        "make_regression",
        "make_blobs",
        "make_moons",
        "make_circles",
    }
)
_HARDCODED_METRIC_KEYS = frozenset(
    {"auc", "auroc", "accuracy", "f1", "mae", "rmse", "r2", "kappa", "p_value", "pvalue"}
)
_PATIENT_ID_HINT_RE = re.compile(r"\b(patient_id|subject_id|participant_id|mrn|subj_id)\b", re.I)


def _attr_tail(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return node.attr
    return ""


def _strip_comments_for_code_scan(src: str) -> str:
    """Keep string literals and code identifiers while dropping `#` comments."""
    try:
        tokens = tokenize.generate_tokens(io.StringIO(src).readline)
        return " ".join(tok.string for tok in tokens if tok.type != tokenize.COMMENT)
    except Exception:
        return src


def _allow_lines(src: str) -> set[int]:
    """Lines explicitly opted out via `# ors-allow: <reason>` pragma."""
    return {idx for idx, line in enumerate(src.splitlines(), start=1) if "ors-allow:" in line.lower()}


def scan_python_file(path: Path) -> list[dict[str, Any]]:
    """Run AST checks for synthetic data generators, leakage, and hardcoded metrics."""
    findings: list[dict[str, Any]] = []
    try:
        src = path.read_text(encoding="utf-8", errors="ignore")
        tree = ast.parse(src, filename=str(path))
    except SyntaxError as exc:
        return [
            {
                "kind": "syntax_error",
                "severity": "medium",
                "file": path.name,
                "line": exc.lineno or 0,
                "detail": str(exc),
                "finding_hash": compute_finding_hash("syntax_error", path.name, exc.lineno or 0),
            }
        ]

    allowed = _allow_lines(src)
    code_only = _strip_comments_for_code_scan(src)
    has_patient_col = bool(_PATIENT_ID_HINT_RE.search(code_only))
    has_group_split = bool(re.search(r"\b(GroupKFold|StratifiedGroupKFold|LeaveOneGroupOut|LOSO)\b", code_only))

    for node in ast.walk(tree):
        lineno = getattr(node, "lineno", 0)
        if lineno in allowed:
            continue
        if isinstance(node, ast.Call):
            tail = _attr_tail(node.func)
            if tail in _SYNTHETIC_CALLS:
                findings.append(
                    {
                        "kind": "synthetic_generator",
                        "severity": "high",
                        "file": path.name,
                        "line": lineno,
                        "detail": f"Production script calls synthetic generator `{tail}()`.",
                        "finding_hash": compute_finding_hash("synthetic_generator", path.name, tail, lineno),
                    }
                )
            elif tail in {"train_test_split", "KFold", "StratifiedKFold"} and has_patient_col and not has_group_split:
                findings.append(
                    {
                        "kind": "possible_patient_leakage",
                        "severity": "high",
                        "file": path.name,
                        "line": lineno,
                        "detail": (
                            f"`{tail}` used while patient/subject ID appears in code without "
                            "GroupKFold/LeaveOneGroupOut."
                        ),
                        "finding_hash": compute_finding_hash("possible_patient_leakage", path.name, tail, lineno),
                    }
                )
            elif tail == "dropna":
                findings.append(
                    {
                        "kind": "silent_row_drop",
                        "severity": "medium",
                        "file": path.name,
                        "line": lineno,
                        "detail": "Check that dropped row counts are explicitly logged to results/.",
                        "finding_hash": compute_finding_hash("silent_row_drop", path.name, lineno),
                    }
                )
        elif isinstance(node, ast.Dict):
            metric_hits = 0
            literal_nums = 0
            for k, v in zip(node.keys, node.values, strict=False):
                if isinstance(k, ast.Constant) and isinstance(k.value, str):
                    if k.value.lower() in _HARDCODED_METRIC_KEYS:
                        metric_hits += 1
                        if isinstance(v, ast.Constant) and isinstance(v.value, (int, float)):
                            literal_nums += 1
            if metric_hits >= 2 and literal_nums == metric_hits:
                findings.append(
                    {
                        "kind": "hardcoded_metrics_dict",
                        "severity": "high",
                        "file": path.name,
                        "line": lineno,
                        "detail": "Dict contains multiple hardcoded literal evaluation metrics.",
                        "finding_hash": compute_finding_hash("hardcoded_metrics_dict", path.name, lineno),
                    }
                )
    return findings


def audit_integrity(
    project_root: Path,
    *,
    expected_dataset_hashes: set[str] | None = None,
    recorded_runs: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Scan `src/*.py` and `scripts/*.py` for fabrication/leakage risks and verify recorded run hashes."""
    findings: list[dict[str, Any]] = []
    scanned = 0
    for dirname in ("src", "scripts"):
        scan_dir = project_root / dirname
        if not scan_dir.exists():
            continue
        for py in sorted(scan_dir.rglob("*.py")):
            rel_parts = {pt.lower() for pt in py.relative_to(scan_dir).parts}
            fname_l = py.name.lower()
            if (
                fname_l.startswith("test_")
                or fname_l.endswith("_test.py")
                or "tests" in rel_parts
                or "test" in rel_parts
                or "__pycache__" in rel_parts
                or ".venv" in rel_parts
                or "simulations" in rel_parts
                or fname_l.startswith("pilot_")
            ):
                continue
            scanned += 1
            findings.extend(scan_python_file(py))

    if recorded_runs and expected_dataset_hashes is not None:
        for run in recorded_runs:
            ds_hash = run.get("dataset_sha256")
            if ds_hash and ds_hash not in expected_dataset_hashes:
                label = str(run.get("run_label", run.get("id", "unknown")))
                findings.append(
                    {
                        "kind": "dataset_hash_mismatch",
                        "severity": "high",
                        "run_label": label,
                        "detail": f"Run dataset_sha256 {str(ds_hash)[:12]} does not match attached datasets.",
                        "finding_hash": compute_finding_hash("dataset_hash_mismatch", label, ds_hash),
                    }
                )

    high_count = sum(1 for f in findings if f.get("severity") == "high")
    return {
        "auditor": "integrity_auditor",
        "passed": high_count == 0,
        "scripts_scanned": scanned,
        "high_severity_count": high_count,
        "findings": findings,
    }
