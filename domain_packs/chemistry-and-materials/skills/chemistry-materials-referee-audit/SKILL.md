---
name: chemistry-materials-referee-audit
description: Critical peer-review audit for chemistry and materials papers checking missing spectral/purity proof, trace-metal/blank artifacts, DFT basis/spin pitfalls, random-split cheminformatics leakage, and mass-balance gaps.
domain: chemistry-and-materials
phase: peer_review
rigidity: rigid
---

# Chemistry & Materials Referee Audit

Review manuscripts and Supporting Information skeptically to verify chemical identity, catalytic claims, and computational accuracy.

## 1. Key Failure Modes to Audit
- **Characterization & Purity:** Missing HRMS, incomplete `13C NMR`, cropped NMR baselines hiding impurities, missing XRD/elemental mass balance, or unverified active-mass loading in battery/catalyst metrics.
- **Controls & Artifacts:** Missing metal-free/no-catalyst/dark/background controls, uncalibrated reference electrodes, or stability claims based on short cycle counts.
- **Computational Validity:** Missing dispersion/solvation justification, unverified spin states or imaginary frequencies, non-converged plane-wave/k-point meshes, or random train/test splits inflating QSAR/MLIP metrics.

## 2. Report Output
Save findings under `reviews/` categorized as **Blocking Characterization/Chemistry Error**, **Major Control/Computational Gap**, **Minor SI/Formatting Issue**, and **Clarity**, specifying the exact compound/figure/table and minimum data needed to resolve each item.
