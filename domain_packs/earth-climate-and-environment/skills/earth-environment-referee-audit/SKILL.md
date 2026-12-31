---
name: earth-environment-referee-audit
description: Skeptical geoscience/climate/ecology referee audit checking random spatial CV leakage, unweighted latitude grids, raw-cycle inflation, autocorrelation-naive p-values, single-reanalysis reliance, and FAIR data gaps.
domain: earth-climate-and-environment
phase: peer_review
rigidity: rigid
---

# Earth, Climate & Environment Referee Audit

Review manuscripts and analysis archives as a rigorous Earth-system, environmental-science, or remote-sensing referee.

## 1. Core Scientific Audits
- **Spatial/Temporal Integrity:** Were random splits used across autocorrelated grids or time series? Were grid-cell areas weighted properly? Were trends tested without accounting for serial/spatial autocorrelation?
- **Climatology & Baselines:** Are skill scores inflated by seasonal cycles instead of anomalies? Are bias-correction or downscaling pipelines tested strictly out-of-sample?
- **Observational & Model Uncertainty:** Does the study rely on one reanalysis/satellite product without checking sensor breaks, cloud masks, or multi-product spread? Are ensemble spread and internal variability separated?
- **FAIR & Cartography:** Verify DOIs for input datasets, exact CRS/projection metadata, accessible colormaps, and reproducibility scripts.

## 2. Report Structure
Write a structured report under `reviews/` classifying issues as **Blocking Data/Validation Error**, **Major Uncertainty/Attribution Gap**, **Minor Analytical/Map Issue**, and **FAIR / Clarity**, referencing specific figures, equations, and regions.
