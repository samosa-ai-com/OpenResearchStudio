---
name: dataset-independent-verification
description: "Enforces independent empirical verification of every dataset before Gate 2 or modeling: never trust READMEs, portal cards, or prior papers' counts/labels/splits without verifying file integrity, unique subject IDs, label distributions, missingness, sentinels, units, and discrepancies in protocol/dataset_verification.md."
domain: general
phase: data_discovery
rigidity: rigid
---

# Independent Dataset Verification Protocol

Dataset READMEs, repository cards, and prior papers frequently contain outdated cohort counts, silent mislabeling, undocumented duplicates, hidden missing-value sentinels, or repeated-measure leakage. Independently verify the actual bytes on disk before drafting a preregistration, locking Gate 2, or training any model.

## 1. Core Principle: Verify Against Bytes, Not Documentation

Treat every published description — README, portal summary, codebook, or benchmark paper — as a **hypothesis to check**, never as ground truth. Flag every unverified assumption explicitly and avoid repeating unsupported numbers from third-party documentation in your protocol or manuscript.

## 2. Step-by-Step Verification Workflow

### Step A — Run Studio's Pilot Dry-Run First
- Call `studio__run_pilot_dry_run` on each tabular dataset (pass `max_rows=5000` or higher when needed, plus `label_column` if auto-detection misses the target).
- Whenever a portal card or prior paper states expected counts or schema, pass `expected_spec`:
  - `expected_rows`
  - `expected_subjects`
  - `expected_columns`
  - `expected_classes`
- Record all warnings, `discrepancies`, `phi_findings`, `ragged_row_count`, `possible_headerless`, and `detected_delimiter`.

### Step B — Independent Script Check for Multi-File & Binary Formats
For multi-file directories or binary scientific containers (`.edf`, `.bdf`, `.nii`/`.nii.gz`, `.dcm`, `.parquet`, `.h5`/`.hdf5`, `.mat`, `.wav`/`.flac`, `.mp4`), write a small read-only inspection script in `src/verify_dataset.py` using the **project `.venv`** (never modify raw files under `data/`). Capture exact JSON/CSV summaries under `results/` or `protocol/` and commit them.

## 3. Mandatory Verification Checklist

Check and record every item below in `protocol/dataset_verification.md`:

1. **File inventory & integrity:** total file count, counts by extension, byte sizes, corrupt/unreadable or zero-byte files, and SHA-256 root/file hashes (matching `studio__get_dataset_info`). Check for stray archive members, duplicate filenames, or mismatched metadata sidecars.
2. **Rows vs. unique subject/patient/session IDs:** report total observations alongside unique ID counts for every grouping column (`patient`, `subject`, `participant`, `subj_id`, `pat_id`, `pid`, `speaker`, `case_id`, `donor`, `session_id`, `site_id`, `center_id`). Report `min / median / max` rows per subject to diagnose repeated-measure or multi-site leakage risks and decide `GroupKFold`, `StratifiedGroupKFold`, or leave-one-subject-out (LOSO) splitting.
3. **Label distribution & consistency:** exact class counts and percentages, imbalance ratio, unexpected/extra categories, leading/trailing whitespace, case variants (e.g., `"AD"` vs `"ad"`), single-class collapse, and **conflicting labels within the same subject/patient/session**.
4. **Duplicate & overlap checks:** exact duplicate rows, near-duplicate records sharing identical feature vectors, duplicate IDs across pre-supplied train/validation/test splits, and overlapping subjects across official splits.
5. **Constant & degenerate columns:** zero-variance / single-value columns, ID columns accidentally usable as features, index columns (`Unnamed: 0`), and target-leakage proxies (columns recorded after the outcome or directly encoding the label).
6. **Missingness & hidden sentinels:** per-column missing rates (flagging columns `> 30%` missing) and non-standard sentinel strings/numbers (`?`, `N/A`, `na`, `null`, `none`, `Inf`, `-Inf`, `-999`, `9999`, `-9999`, empty strings, repeated `0` placeholders where zero is physically impossible).
7. **Physical units, sampling rate & range sanity:** verify sampling rates, channel counts, signal durations, timestamps/timezones, voxel spacing, bit depth, and plausible physiological/physical min-median-max ranges (e.g., heart rate, blood pressure, age, amplitude units like uV vs mV). Check for NaN/Inf, flatline channels, clipping/saturation, and inconsistent units across sites or files.
8. **Split provenance & exclusions:** reconcile any official train/val/test split files or subject exclusion lists against the raw inventory so you know exactly which records exist, which are dropped, and why.

## 4. Published/Claimed vs. Observed Discrepancy Table

Include this table in `protocol/dataset_verification.md`:

| Check / Metric | Published / Claimed Source | Claimed Value | Independently Observed Value | Match Status (`Match` / `Minor` / `Material`) | Resolution / Impact |
| --- | --- | --- | --- | --- | --- |

Classify discrepancies clearly:
- **Match:** exact agreement (or documented trivial formatting difference).
- **Minor:** small non-substantive difference (e.g., trailing whitespace, 1-2 documented dropped files) that does not alter cohort integrity or evaluation conclusions.
- **Material:** unexplained row/subject count mismatch, missing subset or modality, corrupt files, conflicting subject labels, train/test subject overlap, undocumented class collapse, wrong physical units/sampling rate, or severe unaddressed missingness/PHI.

## 5. Escalation Rule on Material Discrepancies

If **any Material discrepancy**, file corruption, unexpected split leakage, or missing subset affects study validity or comparability to prior literature:
1. **Pause before Gate 2 and before modeling.** Do not silently patch labels, drop mismatched cohorts without documentation, or guess which source is correct.
2. Write the concrete evidence (file paths, hashes, sample counts, observed vs. claimed values, and exact questions) into `protocol/dataset_verification.md`.
3. Call `studio__request_human_action(kind='decision_or_input', ...)` with the evidence summary, exact discrepancy table highlights, and specific questions so the user can either confirm the intended handling or contact the dataset curators / paper authors.
4. Resume modeling only after the user's decision is logged in `DECISIONS.md` and `protocol/dataset_verification.md` (and via `studio__resolve_human_request` if answered in chat).

## 6. PHI & Hygiene Safeguard

Never paste raw `restricted-phi` rows or identifiable values into `protocol/dataset_verification.md`, chat messages, or MCP tool calls. Report **only** aggregate counts, column names, hashes, and anonymized anomaly summaries (and run `studio__scan_phi` on generated reports when working with clinical cohorts).
