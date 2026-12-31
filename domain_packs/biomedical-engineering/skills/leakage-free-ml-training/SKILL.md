---
name: leakage-free-ml-training
description: Strict leakage-free ML training, cross-validation, calibration, conformal uncertainty, explainability, and ablation protocol for clinical and biomedical cohorts.
domain: biomedical-engineering
phase: full_analysis
rigidity: rigid
---

# Leakage-Free Clinical ML Training Procedure

## 1. Splitting & Leakage Prevention (Mandatory)
- **Group by subject/patient/site:** ALWAYS use `GroupKFold`, `StratifiedGroupKFold`, or `LeaveOneGroupOut` (LOSO) whenever multiple videos, nights, epochs, or visits come from the same individual.
- **Fit transforms INSIDE each fold only:** Scalers, imputers, PCA, feature selectors, threshold optimizers, and hyperparameters MUST be fitted strictly on training folds (nested CV or inner CV).
- **Never touch held-out test splits** during feature engineering or model selection.

## 2. Baselines, Ablations & Uncertainty
- Compare against simple, interpretable domain baselines on identical splits.
- Run factorial / leave-one-block-out ablations so every claimed gain is isolated from ensemble size or hyperparameter tuning.
- Quantify uncertainty with **calibration curves / Brier / ECE** and **conformal prediction intervals or sets** — explicitly disclosing exchangeability caveats under within-patient clustering.

## 3. Explainability & Reproducibility
- Prefer out-of-fold TreeSHAP / permutation importance over single-split in-sample feature importance.
- Pin random seeds, save exact dataset SHA-256 + git commit SHA + package versions into `analysis_runs`, and write every run to a **new versioned folder** (`results/run_XXX/`).
- Never use synthetic data generators inside production `src/` scripts (`integrity_auditor.py` hard-blocks Gate 3/5).
