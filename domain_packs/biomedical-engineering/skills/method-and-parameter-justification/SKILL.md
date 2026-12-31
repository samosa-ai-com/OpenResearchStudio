---
name: method-and-parameter-justification
description: "Enforces scientific precedent-or-justification discipline across protocol design, analysis, and manuscript drafting: every algorithm, preprocessing step, metric, threshold, and hyperparameter must either cite a verified published source or explicitly justify why a novel/adapted choice was needed with theoretical and empirical support."
domain: general
phase: any
rigidity: rigid
---

# Method & Parameter Precedent-or-Justification Protocol

No unexplained "magic numbers" or ungrounded custom methods may enter the protocol, analysis code, or manuscript Methods section. Every analytical choice follows a strict two-branch rule.

## 1. Core Two-Branch Rule

### Branch A — Published / Validated Precedent (`Published / Standard`)
- Prefer validated, peer-reviewed methods, reporting guidelines, or standard parameter conventions for the domain and modality.
- Every cited precedent **must exist** in the project paper library (`studio__query_literature_cache` / `manuscript/references.bib`).
- Never assert "as is standard practice" or "commonly used" without a verified, real citation. Avoid unverified or unsupported citations.

### Branch B — Novel, Adapted, or Custom Choice (`Adapted / Novel`)
Permitted when scientifically warranted, but **all three** items must be documented before Gate 3 and carried into the manuscript Methods:
1. **Gap / Limitation:** Why existing validated methods or published default parameters were insufficient for this modality, cohort, or research question.
2. **Theoretical Rationale:** Physiological, clinical, statistical, or mathematical reasoning behind the new method or parameter value.
3. **Leakage-Free Empirical Support:** Ablation against the standard published baseline/default, sensitivity sweep across plausible nearby values, or inner/nested-CV selection — **fitted strictly inside training folds, never tuned on held-out test data**.

## 2. Required Ledger (`protocol/methods_justification.md`)

Maintain a compact ledger table updated during Protocol Design, Analysis, and Drafting:

| Component / Step | Method / Parameter Value | Status (`Published` / `Adapted` / `Novel`) | Verified Precedent (`[@key]` / DOI) | Scientific & Empirical Rationale | Sensitivity / Ablation Ref |
| --- | --- | --- | --- | --- | --- |

Ensure the ledger explicitly covers:
- **Cohort & QC:** Inclusion/exclusion criteria, artifact-rejection rules, and missing-data thresholds.
- **Preprocessing & DSP:** Filter family, order, zero-phase choice, cutoff frequencies, window length, overlap, resampling, scaling, and normalization.
- **Features & Metrics:** Custom feature definitions, formulas, clinical cutoffs, and primary/secondary evaluation metrics.
- **Statistical & ML Modeling:** Model architecture, covariate selection, CV split design, multiple-comparison corrections, bootstrap resamples, decision thresholds, and non-default hyperparameters.

## 3. Translating Into Manuscript Methods

- For **`Published / Standard`** steps: cite the verified precedent inline (exact parameter values + reference).
- For **`Adapted / Novel`** steps: include a concise 1–2 sentence rationale citing why the standard alternative was insufficient plus a pointer to the sensitivity sweep or ablation table/supplement.
- Transparently label any post-hoc or exploratory parameter adjustments made after inspecting data. If a confirmatory method or parameter changes after Gate 2 approval, record it via `studio__propose_study_pivot` instead of silently editing the protocol.
