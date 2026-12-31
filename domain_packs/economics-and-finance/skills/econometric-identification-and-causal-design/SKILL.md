---
name: econometric-identification-and-causal-design
description: Quasi-experimental causal identification protocol covering DiD/staggered event studies, IV/weak instruments, RDD bandwidth/manipulation, synthetic controls, clustered SEs, and Oster/placebo checks.
domain: economics-and-finance
phase: study_and_protocol_design
rigidity: rigid
---

# Econometric Identification & Causal Design

Specify the exact identifying variation and falsification tests in `protocol/identification_strategy.md` before estimating headline regressions.

## 1. Design-Specific Assumptions & Diagnostics
- **Difference-in-Differences (DiD):** Show event-study **pre-trends**, use heterogeneity-robust estimators for staggered adoption (e.g., Callaway-Sant'Anna, Sun-Abraham, Borusyak-Jaravel-Spiess) rather than biased TWFE alone, and run Rambachan-Roth honest-parallel-trends sensitivity checks.
- **Instrumental Variables (IV):** Justify exclusion restriction qualitatively, report **effective/Kleibergen-Paap F-statistics**, Anderson-Rubin weak-IV-robust CIs, and separate LATE interpretation from ATE.
- **Regression Discontinuity (RDD):** Report McCrary/Cattaneo density manipulation tests, covariate balance at the cutoff, local-polynomial MSE-optimal bandwidths with bias-corrected robust CIs, and donut/bandwidth sensitivity plots.

## 2. Inference and Specification Transparency
- Cluster standard errors at the level of **treatment assignment** (using wild cluster bootstrap when clusters `< 40`) and control multiple-hypothesis testing (Romano-Wolf / Anderson sharpened q-values) across outcome tables.
- Pre-register primary specifications and include placebo outcomes, placebo cutoffs/dates, and leave-one-unit-out robustness tables.
