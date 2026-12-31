---
name: biomed-stats-decision-tree
description: Prescriptive biomedical & clinical biostatistics procedure covering clustered/longitudinal designs, bootstrap CIs, Holm-Bonferroni/FDR, ICC/kappa/alpha, Bland-Altman LoA, and power analysis.
domain: biomedical-engineering
phase: full_analysis
rigidity: rigid
---

# Biomedical Statistics Decision Tree

Follow this procedure before selecting or reporting any inferential statistic.

## 1. Identify Data Independence Structure
- **Repeated measures / multiple trials per patient?** NEVER treat trials as independent rows. Use patient-clustered bootstrap CIs (≥ 2,000 resamples by `subject_id`), linear mixed-effects models, or patient-aggregated deltas alongside limb/trial-level summaries.
- **Multi-rater clinical scores?** Report exact rater design (fully crossed vs. nested/anchor), Cohen's κ (binary/weighted ordinal), Fleiss' κ or Krippendorff's α (≥ 3 raters), and ICC with model/type/definition (e.g., `ICC(2,1)`).

## 2. Continuous Agreement & Effect Sizes
- Always pair correlation (`r` or `ρ`) with **error/agreement** (MAE, RMSE, Bland-Altman bias & 95% Limits of Agreement contextualized in clinical scale units).
- Report exact `n`, `n_events` / `n_improved`, and 95% CIs — never p-values alone.
- Disclose underpowered subgroups (e.g., `n < 15`) and avoid claiming formal equivalence without a pre-specified margin and TOST test.

## 3. Multiple Comparisons & Rounding
- Pre-register the exact hypothesis family in `protocol/preregistration.md`.
- Apply **Holm-Bonferroni** for confirmatory family-wise error control or **Benjamini-Hochberg FDR** for exploratory panels.
- Compute ALL tables/plots from full-precision stored values (`results/*.csv|json`); round **once** only at display time to eliminate double-rounding drift.
