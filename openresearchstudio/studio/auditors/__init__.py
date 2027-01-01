"""Deterministic peer-review, citation, numeric, integrity, PHI, style, and dual-consistency auditors."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import aiosqlite

from openresearchstudio.studio.auditors.citation_verifier import audit_citations
from openresearchstudio.studio.auditors.integrity_auditor import audit_integrity
from openresearchstudio.studio.auditors.numeric_diff import audit_numeric_diff
from openresearchstudio.studio.auditors.phi_scanner import scan_path
from openresearchstudio.studio.auditors.style_lint import audit_style
from openresearchstudio.studio.author_voice import load_voice_profile
from openresearchstudio.studio.datasets import list_datasets
from openresearchstudio.studio.journals import load_journals
from openresearchstudio.studio.paper_library import list_project_papers


def _apply_waivers(
    auditor_name: str,
    result: dict[str, Any],
    waivers_by_auditor: dict[str, dict[str, dict[str, Any]]],
    *,
    never_waive_kinds: set[str] | None = None,
) -> dict[str, Any]:
    """Mark waived non-Tier-1 findings while preserving them transparently in `waived_findings`."""
    wmap = waivers_by_auditor.get(auditor_name, {})
    if not wmap:
        return result
    never = never_waive_kinds or set()
    active: list[dict[str, Any]] = []
    waived: list[dict[str, Any]] = []
    for f in result.get("findings") or []:
        fhash = str(f.get("finding_hash") or "")
        kind = str(f.get("kind") or "")
        if fhash in wmap and kind not in never:
            waived.append({**f, "waived": True, "waiver": wmap[fhash]})
        else:
            active.append(f)
    high_count = sum(1 for f in active if f.get("severity") == "high")
    out = dict(result)
    out["findings"] = active
    out["waived_findings"] = waived
    out["high_severity_count"] = high_count
    out["passed"] = high_count == 0
    return out


async def run_all_auditors(
    conn: aiosqlite.Connection,
    *,
    project: dict[str, Any],
    data_dir: Path,
    domain_packs_dir: Path | None = None,
    scan_for_export: bool = False,
    include_reproducibility_code: bool = False,
    abstract_max_words_override: int | None = None,
    include_results: bool = False,
    target_paths: list[str] | None = None,
) -> dict[str, Any]:
    """Centralized runner invoking all 6 deterministic auditors with full SQLite context & waivers."""
    from openresearchstudio.studio.path_security import resolve_within_root

    root = Path(project["root_path"])
    pid = str(project["id"])
    phase = str(project.get("current_phase") or "submission_bundle")
    resolved_targets: list[Path] | None = None
    missing_targets: list[str] = []
    if target_paths is not None:
        resolved_targets = []
        for raw_tp in target_paths:
            clean_tp = str(raw_tp or "").strip()
            if not clean_tp:
                continue
            tp = resolve_within_root(root, clean_tp)
            if tp.is_file():
                resolved_targets.append(tp)
            else:
                missing_targets.append(clean_tp)
    from openresearchstudio.paths import resolve_domain_packs_dir

    dp_dir = domain_packs_dir or resolve_domain_packs_dir()

    # Resolve target journal style caps
    abstract_max_words = 250
    forbid_em_dash = False
    target_jid = project.get("target_journal_id")
    if target_jid:
        journals = load_journals(
            dp_dir,
            project.get("domain_pack", "biomedical-engineering"),
            custom_journals_dir=data_dir / "custom_journals",
        )
        matched = next((j for j in journals if j.get("id") == target_jid), None)
        if matched is None:
            all_journals = load_journals(
                dp_dir,
                "all",
                custom_journals_dir=data_dir / "custom_journals",
            )
            matched = next((j for j in all_journals if j.get("id") == target_jid), None)
        if matched:
            raw_max = matched.get("abstract_max_words") or (matched.get("limits") or {}).get("abstract_words")
            if raw_max:
                try:
                    abstract_max_words = int(raw_max)
                except (TypeError, ValueError):
                    pass
            forbid_em_dash = bool(matched.get("forbid_em_dash", False))
    if abstract_max_words_override is not None and int(abstract_max_words_override) > 0:
        abstract_max_words = int(abstract_max_words_override)

    # Load DB context for citations & integrity
    db_papers = await list_project_papers(conn, pid, include_abstract=False, limit=2000)
    datasets = await list_datasets(conn, project_id=pid, allow_raw_rows=False, token_clearance="cloud")
    expected_hashes = {str(d.get("sha256_root")) for d in datasets if d.get("sha256_root")}

    recorded_runs: list[dict[str, Any]] = []
    try:
        cur_runs = await conn.execute(
            "SELECT id, run_label, script_path, dataset_sha256, metrics_json, status FROM analysis_runs WHERE project_id = ?",
            (pid,),
        )
        recorded_runs = [dict(r) for r in await cur_runs.fetchall()]
        await cur_runs.close()
    except Exception:
        pass
    if not recorded_runs:
        try:
            cur_s = await conn.execute(
                "SELECT id, trigger, note FROM provenance_snapshots WHERE project_id = ? AND trigger LIKE 'analysis_run:%'",
                (pid,),
            )
            for r in await cur_s.fetchall():
                try:
                    meta = json.loads(r["note"] or "{}")
                except Exception:
                    meta = {}
                recorded_runs.append(
                    {
                        "id": r["id"],
                        "run_label": str(r["trigger"]).split(":", 1)[-1],
                        "dataset_sha256": meta.get("dataset_sha256"),
                    }
                )
            await cur_s.close()
        except Exception:
            pass

    # Load project waivers
    waivers_by_auditor: dict[str, dict[str, dict[str, Any]]] = {}
    try:
        cur_w = await conn.execute(
            "SELECT id, auditor_name, finding_hash, rationale, waived_by, created_at FROM auditor_waivers WHERE project_id = ?",
            (pid,),
        )
        for wr in await cur_w.fetchall():
            aname = str(wr["auditor_name"])
            waivers_by_auditor.setdefault(aname, {})[str(wr["finding_hash"])] = dict(wr)
        await cur_w.close()
    except Exception:
        pass

    voice_prof = load_voice_profile(data_dir)

    # Scan manuscript/ plus figures/, reviews/, submission/, and results/ on export
    # (and src/, protocol/ whenever reproducibility code is included in the bundle).
    if scan_for_export:
        combined_findings: list[dict[str, Any]] = []
        combined_unscanned: list[dict[str, Any]] = []
        files_scanned = 0
        truncated = False
        export_folders = ["manuscript", "figures", "reviews", "submission", "results"]
        if include_reproducibility_code:
            export_folders.extend(["src", "protocol"])
        for folder in export_folders:
            fdir = root / folder
            if not fdir.exists():
                continue
            sr = scan_path(fdir, max_files=None, allow_author_emails=(folder in {"manuscript", "submission"}), check_secrets_and_paths=True)
            files_scanned += int(sr.get("files_scanned", 0))
            truncated = truncated or bool(sr.get("truncated_scan"))
            for f in sr.get("findings") or []:
                combined_findings.append({**f, "file": f"{folder}/{f.get('file', '')}"})
            for uf in sr.get("unscanned_files") or []:
                combined_unscanned.append({**uf, "file": f"{folder}/{uf.get('file', '')}"})
        high_cnt = sum(1 for f in combined_findings if f.get("severity") == "high")
        phi_res: dict[str, Any] = {
            "auditor": "phi_scanner",
            "passed": high_cnt == 0,
            "files_scanned": files_scanned,
            "truncated_scan": truncated,
            "unscanned_count": len(combined_unscanned),
            "unscanned_files": combined_unscanned,
            "high_severity_count": high_cnt,
            "findings": combined_findings,
        }
    else:
        if resolved_targets is not None:
            combined_findings = []
            combined_unscanned = []
            files_scanned = 0
            truncated = False
            for tp in resolved_targets:
                sr = scan_path(tp)
                files_scanned += int(sr.get("files_scanned", 0))
                truncated = truncated or bool(sr.get("truncated_scan"))
                rel_tp = tp.resolve().relative_to(root.resolve()).as_posix()
                for f in sr.get("findings") or []:
                    combined_findings.append({**f, "file": rel_tp})
                for uf in sr.get("unscanned_files") or []:
                    combined_unscanned.append({**uf, "file": rel_tp})
            high_cnt = sum(1 for f in combined_findings if f.get("severity") == "high")
            phi_res = {
                "auditor": "phi_scanner",
                "passed": high_cnt == 0,
                "files_scanned": files_scanned,
                "truncated_scan": truncated,
                "unscanned_count": len(combined_unscanned),
                "unscanned_files": combined_unscanned,
                "high_severity_count": high_cnt,
                "findings": combined_findings,
            }
        elif include_results and (root / "results").exists():
            combined_findings = []
            combined_unscanned = []
            files_scanned = 0
            truncated = False
            for folder in ("manuscript", "results"):
                fdir = root / folder
                if not fdir.exists():
                    continue
                sr = scan_path(fdir)
                files_scanned += int(sr.get("files_scanned", 0))
                truncated = truncated or bool(sr.get("truncated_scan"))
                for f in sr.get("findings") or []:
                    combined_findings.append({**f, "file": f"{folder}/{f.get('file', '')}"})
                for uf in sr.get("unscanned_files") or []:
                    combined_unscanned.append({**uf, "file": f"{folder}/{uf.get('file', '')}"})
            high_cnt = sum(1 for f in combined_findings if f.get("severity") == "high")
            phi_res = {
                "auditor": "phi_scanner",
                "passed": high_cnt == 0,
                "files_scanned": files_scanned,
                "truncated_scan": truncated,
                "unscanned_count": len(combined_unscanned),
                "unscanned_files": combined_unscanned,
                "high_severity_count": high_cnt,
                "findings": combined_findings,
            }
        else:
            phi_res = scan_path(root / "manuscript")

    results: dict[str, Any] = {
        "citation_verifier": _apply_waivers(
            "citation_verifier",
            audit_citations(
                root,
                db_papers=db_papers,
                include_results=include_results,
                target_paths=resolved_targets,
            ),
            waivers_by_auditor,
        ),
        "numeric_diff": _apply_waivers(
            "numeric_diff",
            audit_numeric_diff(
                root,
                include_results=include_results,
                target_paths=resolved_targets,
            ),
            waivers_by_auditor,
        ),
        "integrity_auditor": _apply_waivers(
            "integrity_auditor",
            audit_integrity(root, expected_dataset_hashes=expected_hashes, recorded_runs=recorded_runs),
            waivers_by_auditor,
        ),
        # Tier-1 direct PHI and unregistered secrets are NEVER waivable via auditor_waivers
        "phi_scanner": _apply_waivers(
            "phi_scanner",
            phi_res,
            waivers_by_auditor,
            never_waive_kinds={
                "text_ssn",
                "text_mrn",
                "text_dob",
                "phi_column",
                "phi_filename",
                "edf_patient_header",
                "dicom_patientname",
                "dicom_patientid",
                "dicom_patientbirthdate",
                "dicom_patientaddress",
                "nifti_patient_header",
                "secret_openai_key",
                "secret_github_pat",
                "secret_aws_key",
                "secret_pem_private_key",
            },
        ),
        "style_lint": _apply_waivers(
            "style_lint",
            audit_style(
                root,
                abstract_max_words=abstract_max_words,
                forbid_em_dash=forbid_em_dash,
                voice_profile=voice_prof,
                phase=phase,
                include_results=include_results,
                target_paths=resolved_targets,
            ),
            waivers_by_auditor,
        ),
    }

    # Auditor #6: Dual-Format Consistency (wired cleanly once dual_consistency.py exists)
    try:
        from openresearchstudio.studio.auditors.dual_consistency import audit_dual_consistency

        dual_res = audit_dual_consistency(
            root,
            datasets=datasets,
            recorded_runs=recorded_runs,
            db_papers=db_papers,
        )
        results["dual_consistency"] = _apply_waivers("dual_consistency", dual_res, waivers_by_auditor)
    except ImportError:
        pass

    if missing_targets:
        for key in ("citation_verifier", "numeric_diff", "style_lint"):
            if key in results:
                note = str(results[key].get("note") or "")
                extra = f"Ignored missing target_paths: {missing_targets}."
                results[key]["note"] = f"{note} {extra}".strip()
        if resolved_targets is not None and len(resolved_targets) == 0:
            for key in ("citation_verifier", "style_lint"):
                if key in results:
                    results[key]["passed"] = False
                    f_list = list(results[key].get("findings") or [])
                    f_list.append(
                        {
                            "kind": "missing_target_path",
                            "severity": "high",
                            "detail": f"None of the requested target_paths exist: {missing_targets}.",
                        }
                    )
                    results[key]["findings"] = f_list

    return results


__all__ = [
    "audit_citations",
    "audit_integrity",
    "audit_numeric_diff",
    "audit_style",
    "run_all_auditors",
    "scan_path",
]
