---
name: neuro-psych-referee-audit
description: Critical neuroscience and psychology peer-review protocol checking circular analysis/double-dipping, motion confounds, stimulus-level random effects, multiple comparisons, and preregistration deviations.
domain: neuroscience-and-psychology
phase: peer_review
rigidity: rigid
---

# Neuroscience & Psychology Referee Audit

Review manuscripts and analysis scripts as a methodological referee checking reproducibility and inference validity.

## 1. Validity & Confound Audit
- Check for **double-dipping** (ROI/band/time-window selection driven by the test contrast), **unmodeled stimulus random effects** ("language-as-fixed-effect fallacy"), and **differential motion/artifact rates** between groups.
- Verify multiple-comparison correction covers the full search space (voxels × time × frequencies × ROIs × behavioral endpoints) with valid cluster-forming thresholds.
- Check whether exclusions, covariate adjustments, or stopping rules deviate from preregistration, and whether null claims are backed by equivalence tests (TOST) or Bayes factors rather than non-significant p-values.

## 2. Structured Review Output
Write a concise report under `reviews/` classifying items as **Fatal Inference/Leakage Error**, **Major Method/Power/QC Gap**, **Minor Reporting Issue**, or **Open-Science / Clarity**, citing exact sections, contrasts, and concrete repairs.
