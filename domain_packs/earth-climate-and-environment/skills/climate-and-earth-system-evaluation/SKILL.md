---
name: climate-and-earth-system-evaluation
description: Model evaluation and attribution procedure for climate, Earth system, oceanography, and ecology covering baseline climatologies, area-weighted metrics, internal variability ensembles, bias correction, and uncertainty bounds.
domain: earth-climate-and-environment
phase: full_analysis
rigidity: rigid
---

# Climate & Earth System Evaluation

Apply this procedure to climate projections, environmental predictions, biogeochemical modeling, and remote-sensing inversions.

## 1. Proper Weighting, Baselines, and Skill Metrics
- Weight gridded global/regional metrics by **grid-cell area** (`cos(lat)` or exact geodesic area) and account for seasonal cycles (compute anomalies against a clearly specified baseline climatology period, e.g., `1991–2020`, never raw values that inflate `R^2`).
- Benchmark against simple statistical/persistence/climatology baselines and multi-model ensemble medians; decompose error into bias, variance, and phase/correlation components.
- For extremes and detection/attribution studies, report return-period uncertainties, non-stationarity checks, and multiple observational reference products (e.g., ERA5 vs. station networks) to bound observational uncertainty.

## 2. Ensembles, Autocorrelation, and Bias Correction
- Account for **temporal and spatial autocorrelation** via effective degrees of freedom, block bootstrap, or Newey-West / spatial-HAC estimators when computing trend p-values or confidence intervals.
- Separate **internal variability**, **model-structure spread**, and **scenario/forcing uncertainty** cleanly; validate bias-correction / downscaling methods out-of-sample (never on the calibration period alone).
