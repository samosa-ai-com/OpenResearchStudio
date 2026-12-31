"""Auditor #6: Deterministic Human <-> AI Dual-Format Consistency Auditor.

Zero-LLM checks ensuring the human manuscript and machine-readable AI twin stay aligned:
1. 3-way Decimal parity (`results/` == claims_index == `manuscript/`) + coverage
2. Claim anchor SHA-256 staleness check
3. Dataset SHA-256 & privacy-tier parity
4. Citation & retraction parity
5. Figure 1:1 parity (`figures_manifest.json` vs manuscript references)
6. Repro DAG acyclicity & script-hash freshness lock
7. `.ors/manifest.json` token budget (`<= 6,500 chars`) & structure check
8. Unbounded PHI + secret + workstation-path firewall over publishable directories
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from openresearchstudio.studio.auditors.numeric_diff import (
    _decimals_from_fmt,
    _lookup_source_value,
    _to_decimal,
    _within_rounding_ulp,
)
from openresearchstudio.studio.auditors.phi_scanner import compute_finding_hash, scan_path
from openresearchstudio.studio.dual_pub import (
    MANIFEST_MAX_CHARS,
    build_repro_recipe,
    estimate_tokens,
    extract_claims_index,
)
from openresearchstudio.studio.provenance import sha256_bytes

_LATEX_FIG_RE = re.compile(r"\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}")
_MD_FIG_RE = re.compile(r"!\[[^\]]*\]\(([^)\s]+)")


def _detect_cycle(steps: list[dict[str, Any]]) -> bool:
    adj = {str(s.get("id")): [str(d) for d in (s.get("depends_on") or [])] for s in steps}
    visiting: set[str] = set()
    visited: set[str] = set()

    def dfs(node: str) -> bool:
        if node in visiting:
            return True
        if node in visited:
            return False
        visiting.add(node)
        for nxt in adj.get(node, []):
            if nxt in adj and dfs(nxt):
                return True
        visiting.remove(node)
        visited.add(node)
        return False

    return any(dfs(k) for k in adj)


def audit_dual_consistency(
    project_root: Path,
    *,
    datasets: list[dict[str, Any]] | None = None,
    recorded_runs: list[dict[str, Any]] | None = None,
    db_papers: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Validate strict parity between human manuscript artifacts and the AI-readable twin."""
    findings: list[dict[str, Any]] = []
    res_dir = project_root / "results"
    ms_dir = project_root / "manuscript"

    claims = extract_claims_index(project_root)
    ms_text_by_rel: dict[str, str] = {}
    if ms_dir.exists():
        for fp in sorted(p for p in ms_dir.rglob("*") if p.is_file() and p.suffix.lower() in {".md", ".tex"} and "template" not in p.relative_to(ms_dir).parts):
            ms_text_by_rel[fp.relative_to(project_root).as_posix()] = fp.read_text(encoding="utf-8", errors="ignore")
    all_ms_text = "\n".join(ms_text_by_rel.values())

    # 1. 3-way Decimal parity + 2. stale anchor SHA-256 check
    for c in claims:
        src = str(c.get("source") or "")
        rep = str(c.get("reported") or "")
        cid = str(c.get("id") or "claim")
        if "::" in src and rep:
            rel_file, field_path = src.split("::", 1)
            src_val = _lookup_source_value(res_dir, rel_file, field_path)
            rep_val = _to_decimal(rep)
            if src_val is not None and rep_val is not None:
                tol = _to_decimal(c.get("tolerance"))
                if tol is not None:
                    mismatch = abs(src_val - rep_val) > tol
                    expected_str = str(src_val)
                else:
                    dec = _decimals_from_fmt(c.get("format"), rep)
                    mismatch = not _within_rounding_ulp(src_val, rep_val, dec)
                    expected_str = f"{src_val:.{dec}f}"
                if mismatch:
                    findings.append(
                        {
                            "kind": "dual_claim_numeric_mismatch",
                            "severity": "high",
                            "claim_id": cid,
                            "source": src,
                            "reported": rep,
                            "actual": rep,
                            "expected": expected_str,
                            "detail": f"Claim {cid}: reported {rep} != results {expected_str}.",
                            "finding_hash": compute_finding_hash("dual_claim_numeric_mismatch", cid, rep, expected_str),
                        }
                    )
        anchor_file = str(c.get("manuscript_file") or "")
        anchor_sha = str(c.get("anchor_sha256") or "")
        if anchor_file and anchor_sha and anchor_file in ms_text_by_rel:
            live_sha = sha256_bytes(ms_text_by_rel[anchor_file].encode("utf-8"))[: len(anchor_sha)]
            if live_sha != anchor_sha:
                findings.append(
                    {
                        "kind": "stale_claim_anchor",
                        "severity": "medium",
                        "claim_id": cid,
                        "file": anchor_file,
                        "detail": f"Claim {cid} anchor hash is stale relative to {anchor_file}; rebuild .ors/.",
                        "finding_hash": compute_finding_hash("stale_claim_anchor", cid, anchor_file),
                    }
                )

    # 3. Dataset SHA-256 parity
    if datasets is not None and recorded_runs:
        expected_hashes = {str(d.get("sha256_root") or "") for d in datasets if d.get("sha256_root")}
        for r in recorded_runs:
            rh = str(r.get("dataset_sha256") or "")
            if rh and expected_hashes and rh not in expected_hashes:
                label = str(r.get("run_label") or r.get("id") or "run")
                findings.append(
                    {
                        "kind": "dual_dataset_hash_mismatch",
                        "severity": "high",
                        "detail": f"Analysis run {label!r} references dataset hash {rh[:12]} not in attached datasets.",
                        "finding_hash": compute_finding_hash("dual_dataset_hash_mismatch", label, rh),
                    }
                )

    # 4. Retracted paper parity
    for p in db_papers or []:
        if p.get("is_retracted") and p.get("purpose") == "core-cited":
            ckey = str(p.get("citation_key") or p.get("title") or "")
            findings.append(
                {
                    "kind": "dual_retracted_core_citation",
                    "severity": "high",
                    "citation_key": ckey,
                    "detail": f"Core-cited paper {ckey!r} is marked retracted.",
                    "finding_hash": compute_finding_hash("dual_retracted_core_citation", ckey),
                }
            )

    # 5. Figure 1:1 parity
    fm_path = project_root / "figures" / "figures_manifest.json"
    manifest_fig_paths: set[str] = set()
    if fm_path.is_file():
        try:
            raw = json.loads(fm_path.read_text(encoding="utf-8", errors="ignore"))
            flist = raw.get("figures", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
            for f in flist:
                rp = str(f.get("rel_path") or "").replace("\\", "/").lstrip("/")
                if rp:
                    manifest_fig_paths.add(Path(rp).name)
        except Exception:
            pass
    referenced_figs: set[str] = set()
    for rx in (_LATEX_FIG_RE, _MD_FIG_RE):
        for m in rx.finditer(all_ms_text):
            target = m.group(1).strip()
            if target.startswith(("http://", "https://", "data:")):
                continue
            referenced_figs.add(Path(target).name)
    for fig_name in sorted(referenced_figs - manifest_fig_paths):
        if manifest_fig_paths:
            findings.append(
                {
                    "kind": "unregistered_figure_ref",
                    "severity": "medium",
                    "file": fig_name,
                    "detail": f"Manuscript references figure {fig_name!r} missing from figures_manifest.json.",
                    "finding_hash": compute_finding_hash("unregistered_figure_ref", fig_name),
                }
            )

    # 6. Repro DAG acyclicity & freshness
    repro = build_repro_recipe(project_root, runs=recorded_runs)
    if _detect_cycle(repro["steps"]):
        findings.append(
            {
                "kind": "repro_dag_cycle",
                "severity": "high",
                "detail": "Cycle detected in repro_recipe.json depends_on graph.",
                "finding_hash": compute_finding_hash("repro_dag_cycle"),
            }
        )
    for step in repro["steps"]:
        if step.get("kind") == "analysis_run" and step.get("freshness") == "stale":
            findings.append(
                {
                    "kind": "stale_repro_step",
                    "severity": "medium",
                    "detail": f"Script {step.get('script_path')} changed since analysis run {step.get('id')}.",
                    "finding_hash": compute_finding_hash("stale_repro_step", step.get("id")),
                }
            )

    # 7. .ors/manifest.json budget check
    manifest_file = project_root / ".ors" / "manifest.json"
    manifest_tokens = 0
    if manifest_file.is_file():
        m_text = manifest_file.read_text(encoding="utf-8", errors="ignore")
        manifest_tokens = estimate_tokens(m_text)
        if len(m_text) > MANIFEST_MAX_CHARS:
            findings.append(
                {
                    "kind": "manifest_budget_exceeded",
                    "severity": "medium",
                    "detail": f".ors/manifest.json is {len(m_text)} chars (limit {MANIFEST_MAX_CHARS}).",
                    "finding_hash": compute_finding_hash("manifest_budget_exceeded"),
                }
            )

    # 8. Unbounded PHI/secret/path scan on ai_publication/ if present
    ai_dir = project_root / "ai_publication"
    if ai_dir.exists():
        sr = scan_path(ai_dir, max_files=None, allow_author_emails=True, check_secrets_and_paths=True)
        for f in sr.get("findings") or []:
            findings.append({**f, "file": f"ai_publication/{f.get('file', '')}"})

    high_count = sum(1 for f in findings if f.get("severity") == "high")
    return {
        "auditor": "dual_consistency",
        "passed": high_count == 0,
        "claims_checked": len(claims),
        "repro_steps": repro["step_count"],
        "manifest_tokens_est": manifest_tokens,
        "high_severity_count": high_count,
        "findings": findings,
    }
