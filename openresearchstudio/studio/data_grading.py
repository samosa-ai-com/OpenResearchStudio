"""Multi-source public dataset discovery & bounded dry-run feasibility grading."""

from __future__ import annotations

import asyncio
import csv
import os
import re
import statistics
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

from openresearchstudio.studio.auditors.phi_scanner import scan_columns

ZENODO_RECORDS_URL = "https://zenodo.org/api/records"
HF_DATASETS_SEARCH_URL = "https://huggingface.co/api/datasets"
OPENML_DATASETS_URL = "https://www.openml.org/api/v1/json/data/list/data_name/{query}/limit/{limit}"

_GROUP_ID_TOKENS: tuple[str, ...] = (
    "patient",
    "subject",
    "participant",
    "subj_id",
    "pat_id",
    "pid",
    "speaker",
    "case_id",
    "donor",
    "session_id",
    "site_id",
    "center_id",
)
_LABEL_NAMES = frozenset(
    {
        "label",
        "target",
        "class",
        "outcome",
        "diagnosis",
        "dx",
        "group",
        "status",
        "category",
        "y",
        "stage",
        "disease",
    }
)
_STANDARD_MISSING = frozenset({"", "na", "nan", "null", "none"})
_SENTINEL_TOKENS = frozenset({"?", "n/a", "inf", "-inf", "-999", "9999", "-9999"})
_NUMERIC_RE = re.compile(r"^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$")


async def discover_datasets(
    topic: str,
    *,
    limit_per_source: int = 5,
    timeout_s: float = 8.0,
) -> dict[str, Any]:
    """Search Zenodo, Hugging Face, and OpenML concurrently for candidate open datasets."""
    if os.getenv("PYTEST_CURRENT_TEST"):
        return {"topic": topic, "candidates": [], "errors": []}

    async def _zenodo(client: httpx.AsyncClient) -> list[dict[str, Any]]:
        r = await client.get(ZENODO_RECORDS_URL, params={"q": topic, "type": "dataset", "size": limit_per_source})
        r.raise_for_status()
        out: list[dict[str, Any]] = []
        for hit in r.json().get("hits", {}).get("hits", []):
            md = hit.get("metadata") or {}
            out.append(
                {
                    "source": "zenodo",
                    "dataset_id": str(hit.get("id")),
                    "title": md.get("title") or "Untitled",
                    "doi": md.get("doi"),
                    "license": (md.get("license") or {}).get("id", "unknown"),
                    "url": hit.get("links", {}).get("self_html") or f"https://zenodo.org/records/{hit.get('id')}",
                }
            )
        return out

    async def _hf(client: httpx.AsyncClient) -> list[dict[str, Any]]:
        r = await client.get(HF_DATASETS_SEARCH_URL, params={"search": topic, "limit": limit_per_source})
        r.raise_for_status()
        out: list[dict[str, Any]] = []
        for ds in r.json():
            dsid = ds.get("id") or ""
            out.append(
                {
                    "source": "huggingface",
                    "dataset_id": dsid,
                    "title": dsid,
                    "downloads": ds.get("downloads", 0),
                    "url": f"https://huggingface.co/datasets/{dsid}",
                }
            )
        return out

    async def _openml(client: httpx.AsyncClient) -> list[dict[str, Any]]:
        encoded = quote(topic.strip() or "clinical", safe="")
        r = await client.get(OPENML_DATASETS_URL.format(query=encoded, limit=limit_per_source))
        out: list[dict[str, Any]] = []
        if r.status_code == 200:
            for ds in (r.json().get("data") or {}).get("dataset", []):
                out.append(
                    {
                        "source": "openml",
                        "dataset_id": str(ds.get("did")),
                        "title": ds.get("name"),
                        "url": f"https://www.openml.org/d/{ds.get('did')}",
                    }
                )
        return out

    candidates: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    sources = ("zenodo", "huggingface", "openml")
    async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=True) as client:
        results = await asyncio.gather(
            _zenodo(client),
            _hf(client),
            _openml(client),
            return_exceptions=True,
        )
    for src, res in zip(sources, results, strict=False):
        if isinstance(res, BaseException):
            errors.append({"source": src, "error": str(res)[:160]})
        else:
            candidates.extend(res)

    return {"topic": topic, "candidates": candidates, "errors": errors}


def _detect_delimiter(sample_lines: list[str], suffix: str) -> tuple[str, bool]:
    """Return `(delimiter, use_whitespace_split)` for CSV/TSV/semicolon/whitespace `.data` files."""
    if suffix == ".tsv":
        return "\t", False
    non_empty = [ln for ln in sample_lines if ln.strip()]
    if not non_empty:
        return ",", False
    counts = {d: sum(ln.count(d) for ln in non_empty[:10]) for d in (",", "\t", ";")}
    best_delim, best_count = max(counts.items(), key=lambda kv: kv[1])
    if best_count > 0:
        return best_delim, False
    if suffix == ".data" or any(len(ln.split()) > 1 for ln in non_empty[:5]):
        return " ", True
    return ",", False


def _looks_headerless(first_row: list[str]) -> bool:
    if not first_row:
        return False
    stripped = [v.strip() for v in first_row if v.strip() != ""]
    if not stripped:
        return False
    numeric_count = sum(1 for v in stripped if _NUMERIC_RE.fullmatch(v))
    return numeric_count == len(stripped) or (len(stripped) >= 2 and numeric_count / len(stripped) >= 0.6)


def _match_group_id_columns(columns: list[str]) -> list[str]:
    matched: list[str] = []
    for col in columns:
        cl = col.strip().lower()
        for tok in _GROUP_ID_TOKENS:
            if tok == "pid":
                if cl == "pid" or cl.endswith("_pid") or cl.startswith("pid_"):
                    matched.append(col)
                    break
            elif tok in cl:
                matched.append(col)
                break
    return matched


def _detect_label_column(columns: list[str], explicit: str | None) -> str | None:
    if explicit:
        for col in columns:
            if col == explicit or col.strip().lower() == explicit.strip().lower():
                return col
        return None
    for col in columns:
        cl = col.strip().lower()
        if cl in _LABEL_NAMES:
            return col
    for col in columns:
        cl = col.strip().lower()
        if any(cl.endswith(f"_{nm}") or cl.startswith(f"{nm}_") for nm in ("label", "target", "diagnosis", "class", "outcome")):
            return col
    return None


def grade_csv_pilot(
    csv_path: Path,
    *,
    max_rows: int = 5000,
    ignored_columns: set[str] | None = None,
    dismissed_hashes: set[str] | None = None,
    label_column: str | None = None,
    group_id_column: str | None = None,
    expected_spec: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run an independent verification & feasibility report card on a tabular dataset."""
    if not csv_path.exists():
        raise FileNotFoundError(f"CSV not found: {csv_path}")
    if csv_path.is_dir():
        return grade_dataset_directory_summary(
            csv_path,
            ignored_columns=ignored_columns,
            dismissed_hashes=dismissed_hashes,
        )
    bounded_rows = max(1, min(100_000, int(max_rows)))
    suffix = csv_path.suffix.lower()

    if suffix == ".xlsx":
        from openresearchstudio.studio.doc_readers import parse_xlsx_rows

        parsed_xl = parse_xlsx_rows(csv_path, max_rows=bounded_rows + 1)
        xl_rows = parsed_xl.get("rows") or []
        columns = [str(c) for c in xl_rows[0]] if xl_rows else []
        rows = [[str(c) for c in r] for r in xl_rows[1 : bounded_rows + 1]]
        total_rows = len(xl_rows) - 1 if xl_rows else 0
        ragged_row_count = sum(1 for r in rows if columns and len(r) != len(columns))
        possible_headerless = _looks_headerless(columns)
        delim = "xlsx"
        ws_split = False
    elif suffix in {".jsonl", ".ndjson", ".json"}:
        import json as _json

        recs: list[dict[str, Any]] = []
        if suffix in {".jsonl", ".ndjson"}:
            with csv_path.open("r", encoding="utf-8", errors="ignore") as fh:
                for raw_ln in fh:
                    raw_ln = raw_ln.strip()
                    if not raw_ln:
                        continue
                    try:
                        obj = _json.loads(raw_ln)
                    except Exception:
                        continue
                    if isinstance(obj, dict):
                        recs.append(obj)
                    if len(recs) >= bounded_rows:
                        break
        else:
            try:
                loaded = _json.loads(csv_path.read_text(encoding="utf-8", errors="ignore"))
                if isinstance(loaded, list):
                    recs = [x for x in loaded if isinstance(x, dict)][:bounded_rows]
                elif isinstance(loaded, dict):
                    recs = [loaded]
            except Exception:
                recs = []
        col_order: list[str] = []
        seen_c: set[str] = set()
        for rec in recs:
            for k in rec.keys():
                ks = str(k)
                if ks not in seen_c:
                    seen_c.add(ks)
                    col_order.append(ks)
        columns = col_order
        rows = [[str(rec.get(c, "")) if rec.get(c) is not None else "" for c in columns] for rec in recs]
        total_rows = len(recs)
        ragged_row_count = 0
        possible_headerless = False
        delim = suffix.lstrip(".")
        ws_split = False
    else:
        with csv_path.open("r", encoding="utf-8", errors="ignore") as handle:
            sample_lines = []
            for _ in range(20):
                ln = handle.readline()
                if not ln:
                    break
                sample_lines.append(ln)

        delim, ws_split = _detect_delimiter(sample_lines, suffix)
        columns = []
        rows = []
        total_rows = 0
        ragged_row_count = 0

        with csv_path.open("r", encoding="utf-8", errors="ignore") as handle:
            if ws_split:
                first_raw = handle.readline()
                first_row = first_raw.split() if first_raw else []
                if first_row:
                    possible_headerless = _looks_headerless(first_row)
                    if possible_headerless:
                        columns = [f"col_{i}" for i in range(len(first_row))]
                        rows.append(first_row)
                        total_rows = 1
                    else:
                        columns = first_row
                    for raw_ln in handle:
                        parts = raw_ln.split()
                        if not parts:
                            continue
                        total_rows += 1
                        if len(parts) != len(columns):
                            ragged_row_count += 1
                        if len(rows) < bounded_rows:
                            rows.append(parts)
                else:
                    possible_headerless = False
            else:
                reader = csv.reader(handle, delimiter=delim)
                first_row = next(reader, [])
                possible_headerless = _looks_headerless(first_row)
                if possible_headerless:
                    columns = [f"col_{i}" for i in range(len(first_row))]
                    rows.append(first_row)
                    total_rows = 1
                else:
                    columns = first_row
                for r in reader:
                    if not r or (len(r) == 1 and r[0].strip() == ""):
                        continue
                    total_rows += 1
                    if columns and len(r) != len(columns):
                        ragged_row_count += 1
                    if len(rows) < bounded_rows:
                        rows.append(r)

    n_rows = len(rows)
    n_cols = len(columns)
    full_scan = total_rows <= bounded_rows

    missing_cells = 0
    col_missing: list[int] = [0] * n_cols
    col_non_null_vals: list[set[str]] = [set() for _ in range(n_cols)]
    sentinel_counts: Counter[str] = Counter()
    row_sigs: Counter[tuple[str, ...]] = Counter()

    for r in rows:
        padded = [r[i].strip() if i < len(r) else "" for i in range(n_cols)]
        row_sigs[tuple(padded)] += 1
        for i, val in enumerate(padded):
            vl = val.lower()
            if vl in _SENTINEL_TOKENS:
                sentinel_counts[vl] += 1
                col_missing[i] += 1
                missing_cells += 1
            elif vl in _STANDARD_MISSING:
                col_missing[i] += 1
                missing_cells += 1
            else:
                col_non_null_vals[i].add(val)

    total_cells = max(1, n_rows * n_cols)
    missing_pct = round((missing_cells / total_cells) * 100.0, 2)
    high_missing_columns = [
        columns[i]
        for i in range(n_cols)
        if n_rows > 0 and (col_missing[i] / n_rows) > 0.30
    ]
    constant_columns = [
        columns[i]
        for i in range(n_cols)
        if n_rows > 0 and len(col_non_null_vals[i]) <= 1
    ]
    duplicate_row_count = sum(cnt - 1 for cnt in row_sigs.values() if cnt > 1)
    duplicate_row_pct = round((duplicate_row_count / max(1, n_rows)) * 100.0, 2)

    dismissed = dismissed_hashes or set()
    phi_hits = [
        h
        for h in scan_columns(columns, ignored_columns=ignored_columns, file_label=csv_path.name)
        if h.get("finding_hash") not in dismissed
    ]

    group_id_columns = _match_group_id_columns(columns)
    if group_id_column:
        g_clean = group_id_column.strip()
        matched_explicit = next((c for c in columns if c.strip().lower() == g_clean.lower()), None)
        if matched_explicit and matched_explicit not in group_id_columns:
            group_id_columns.insert(0, matched_explicit)
        elif matched_explicit in group_id_columns:
            group_id_columns.remove(matched_explicit)
            group_id_columns.insert(0, matched_explicit)
    has_group_id = bool(group_id_columns)
    unique_groups: dict[str, int] = {}
    rows_per_group: dict[str, dict[str, float]] = {}
    col_idx = {c: i for i, c in enumerate(columns)}

    for gc in group_id_columns:
        gi = col_idx[gc]
        gcounts: Counter[str] = Counter()
        for r in rows:
            gv = r[gi].strip() if gi < len(r) else ""
            if gv and gv.lower() not in _STANDARD_MISSING and gv.lower() not in _SENTINEL_TOKENS:
                gcounts[gv] += 1
        unique_groups[gc] = len(gcounts)
        if gcounts:
            vals = list(gcounts.values())
            rows_per_group[gc] = {
                "min": float(min(vals)),
                "median": float(statistics.median(vals)),
                "max": float(max(vals)),
            }

    detected_label = _detect_label_column(columns, label_column)
    label_distribution: dict[str, int] = {}
    imbalance_ratio: float | None = None
    label_variants: list[str] = []
    conflicting_group_labels: dict[str, int] = {}

    if detected_label is not None and detected_label in col_idx:
        li = col_idx[detected_label]
        raw_labels: Counter[str] = Counter()
        norm_to_raw: dict[str, set[str]] = defaultdict(set)
        for r in rows:
            rv = r[li] if li < len(r) else ""
            sv = rv.strip()
            if sv and sv.lower() not in _STANDARD_MISSING and sv.lower() not in _SENTINEL_TOKENS:
                raw_labels[rv] += 1
                norm_to_raw[sv.lower()].add(rv)
        label_distribution = dict(raw_labels.most_common(20))
        if len(raw_labels) >= 2:
            mc = raw_labels.most_common()
            imbalance_ratio = round(mc[0][1] / max(1, mc[-1][1]), 2)
        elif len(raw_labels) == 1:
            imbalance_ratio = None
        for norm_k, variants in norm_to_raw.items():
            if len(variants) > 1:
                label_variants.append(f"{norm_k}: {sorted(variants)}")

        for gc in group_id_columns:
            gi = col_idx[gc]
            grp_labels: dict[str, set[str]] = defaultdict(set)
            for r in rows:
                gv = r[gi].strip() if gi < len(r) else ""
                lv = r[li].strip() if li < len(r) else ""
                if (
                    gv
                    and lv
                    and gv.lower() not in _STANDARD_MISSING
                    and lv.lower() not in _STANDARD_MISSING
                    and lv.lower() not in _SENTINEL_TOKENS
                ):
                    grp_labels[gv].add(lv)
            conflicts = sum(1 for s in grp_labels.values() if len(s) > 1)
            conflicting_group_labels[gc] = conflicts

    score = 100
    warnings: list[str] = []
    discrepancies: list[str] = []

    if missing_pct > 20:
        score -= 25
        warnings.append(f"High missingness in sample: {missing_pct}%.")
    elif missing_pct > 5:
        score -= 10
        warnings.append(f"Moderate missingness in sample: {missing_pct}%.")
    if high_missing_columns:
        warnings.append(f"Columns with >30% missing values: {high_missing_columns[:10]}.")
    if sentinel_counts:
        warnings.append(f"Hidden sentinel values detected: {dict(sentinel_counts)}.")
    if phi_hits:
        score -= 30
        warnings.append(f"Potential PHI column headers detected: {[h['column'] for h in phi_hits]}.")
    if has_group_id:
        warnings.append("Subject/patient ID column present — enforce GroupKFold or LOSO splitting.")
    if n_rows < 10:
        score -= 20
        warnings.append(f"Very small sample ({n_rows} rows) — verify full dataset size.")
    if duplicate_row_count > 0:
        if duplicate_row_pct >= 5.0:
            score -= 15
        else:
            score -= 5
        warnings.append(f"Duplicate rows detected: {duplicate_row_count} ({duplicate_row_pct}%).")
    if constant_columns:
        score -= 10
        warnings.append(f"Constant/zero-variance columns detected: {constant_columns[:10]}.")
    if ragged_row_count > 0:
        score -= 15
        warnings.append(f"Ragged rows with mismatched column count: {ragged_row_count}.")
    if possible_headerless:
        score -= 10
        warnings.append("First row appears numeric — file may be headerless; verify schema manually.")
    if detected_label is not None and n_rows > 0:
        if len(label_distribution) == 1:
            score -= 25
            warnings.append(f"Single-class collapse in label column '{detected_label}': {list(label_distribution.keys())}.")
        if label_variants:
            score -= 10
            warnings.append(f"Label case/whitespace variants detected in '{detected_label}': {label_variants[:5]}.")
        for gc, cnt in conflicting_group_labels.items():
            if cnt > 0:
                score -= 20
                warnings.append(f"Conflicting labels within {cnt} unique '{gc}' group(s).")
        if imbalance_ratio is not None and imbalance_ratio >= 10.0:
            warnings.append(f"Severe class imbalance in '{detected_label}': ratio {imbalance_ratio}:1.")

    if expected_spec:
        exp_rows = expected_spec.get("expected_rows")
        if exp_rows is not None and int(exp_rows) != total_rows:
            discrepancies.append(f"Row count mismatch: expected {exp_rows}, observed {total_rows}.")
            score -= 20
        exp_subjects = expected_spec.get("expected_subjects")
        if exp_subjects is not None:
            if not unique_groups:
                discrepancies.append(f"Subject count mismatch: expected {exp_subjects}, no group ID column detected.")
                score -= 20
            else:
                primary_gc = group_id_columns[0]
                obs_subj = unique_groups[primary_gc]
                if int(exp_subjects) != obs_subj:
                    discrepancies.append(
                        f"Subject count mismatch on '{primary_gc}': expected {exp_subjects}, observed {obs_subj}."
                    )
                    score -= 20
        exp_cols = expected_spec.get("expected_columns")
        if isinstance(exp_cols, list) and exp_cols:
            obs_set = {c.strip().lower() for c in columns}
            missing_cols = [str(c) for c in exp_cols if str(c).strip().lower() not in obs_set]
            if missing_cols:
                discrepancies.append(f"Missing expected columns: {missing_cols}.")
                score -= 15
        exp_classes = expected_spec.get("expected_classes")
        if isinstance(exp_classes, list) and exp_classes:
            obs_cls = {str(k).strip().lower() for k in label_distribution}
            exp_cls = {str(c).strip().lower() for c in exp_classes}
            if obs_cls != exp_cls:
                discrepancies.append(f"Class set mismatch: expected {sorted(exp_cls)}, observed {sorted(obs_cls)}.")
                score -= 15
        elif isinstance(exp_classes, int) and exp_classes != len(label_distribution):
            discrepancies.append(
                f"Class count mismatch: expected {exp_classes}, observed {len(label_distribution)}."
            )
            score -= 15
        if discrepancies:
            warnings.extend(discrepancies)

    clamped_score = max(0, score)
    return {
        "file": csv_path.name,
        "detected_delimiter": "whitespace" if ws_split else delim,
        "ragged_row_count": ragged_row_count,
        "possible_headerless": possible_headerless,
        "total_rows": total_rows,
        "sampled_rows": n_rows,
        "full_scan": full_scan,
        "column_count": n_cols,
        "columns": columns,
        "missing_pct": missing_pct,
        "high_missing_columns": high_missing_columns,
        "constant_columns": constant_columns,
        "sentinel_counts": dict(sentinel_counts),
        "duplicate_row_count": duplicate_row_count,
        "duplicate_row_pct": duplicate_row_pct,
        "has_group_id": has_group_id,
        "group_id_columns": group_id_columns,
        "unique_groups": unique_groups,
        "rows_per_group": rows_per_group,
        "label_column": detected_label,
        "label_distribution": label_distribution,
        "imbalance_ratio": imbalance_ratio,
        "label_variants": label_variants,
        "conflicting_group_labels": conflicting_group_labels,
        "discrepancies": discrepancies,
        "phi_findings": phi_hits,
        "feasibility_score": clamped_score,
        "recommendation": "go" if clamped_score >= 70 else ("caution" if clamped_score >= 45 else "no-go"),
        "warnings": warnings,
    }


def grade_dataset_directory_summary(
    root: Path,
    *,
    ignored_columns: set[str] | None = None,
    dismissed_hashes: set[str] | None = None,
    max_files: int = 5000,
) -> dict[str, Any]:
    """Summarize non-CSV/multi-file biomedical directories without crashing on binary formats."""
    from openresearchstudio.studio.auditors.phi_scanner import scan_path

    if root.is_file():
        files = [root]
        base = root.parent
    elif root.is_dir():
        files = []
        for p in sorted(root.rglob("*")):
            if p.is_file():
                files.append(p)
                if len(files) >= max_files:
                    break
        base = root
    else:
        raise FileNotFoundError(f"Dataset path not found: {root}")

    ext_counts: Counter[str] = Counter()
    total_bytes = 0
    zero_byte_files: list[str] = []
    sample_files: list[str] = []
    for fp in files:
        name_l = fp.name.lower()
        ext = ".nii.gz" if name_l.endswith(".nii.gz") else (fp.suffix.lower() or "(no_ext)")
        ext_counts[ext] += 1
        try:
            sz = fp.stat().st_size
        except OSError:
            sz = 0
        total_bytes += sz
        rel = fp.relative_to(base).as_posix()
        if sz == 0:
            zero_byte_files.append(rel)
        if len(sample_files) < 25:
            sample_files.append(rel)

    phi_scan = scan_path(root, max_files=200, ignored_columns=ignored_columns)
    dismissed = dismissed_hashes or set()
    active_phi = [
        f for f in (phi_scan.get("findings") or []) if f.get("finding_hash") not in dismissed
    ]

    warnings: list[str] = []
    score = 85
    if not files:
        score = 20
        warnings.append("Dataset directory contains no files.")
    if zero_byte_files:
        score -= 20
        warnings.append(f"Found {len(zero_byte_files)} empty (0-byte) file(s): {zero_byte_files[:5]}.")
    if any(f.get("severity") == "high" for f in active_phi):
        score -= 30
        warnings.append("High-severity PHI findings detected in dataset files/headers.")
    warnings.append(
        "Non-CSV/binary dataset format detected — run an independent verification script via "
        "studio__run_project_job to validate headers, sampling rates, shapes, and subject counts."
    )
    clamped = max(0, score)
    return {
        "file": root.name,
        "format_mode": "directory_summary",
        "file_count": len(files),
        "truncated_file_scan": len(files) >= max_files,
        "total_bytes": total_bytes,
        "extension_counts": dict(ext_counts.most_common(20)),
        "zero_byte_files": zero_byte_files[:20],
        "sample_files": sample_files,
        "phi_findings": active_phi[:50],
        "feasibility_score": clamped,
        "recommendation": "go" if clamped >= 70 else ("caution" if clamped >= 45 else "no-go"),
        "warnings": warnings,
    }
