---
name: experimental-uncertainty-and-metrology
description: GUM-aligned measurement uncertainty budget workflow covering Type A/B uncertainties, propagation of error, calibration traceability, systematic drift, noise floors, and significant-digit reporting.
domain: physics-and-engineering
phase: data_discovery
rigidity: rigid
---

# Experimental Uncertainty and Metrology (GUM)

Follow this procedure when processing physical measurements, sensor logs, laboratory instrumentation, or benchmark experimental datasets.

## 1. Type A and Type B Uncertainty Budget
- Build a structured uncertainty budget table in `protocol/uncertainty_budget.md` listing every input quantity `x_i`, nominal value, units, sensitivity coefficient `c_i = ∂f/∂x_i`, and standard uncertainty `u(x_i)`:
  - **Type A:** statistical variability from repeated independent trials (standard error of the mean, accounting for autocorrelation / effective sample size).
  - **Type B:** instrument calibration certificates, sensor resolution/quantization (`a / √3` rectangular or `a / √6` triangular), manufacturer drift/accuracy specs, temperature sensitivity, and physical constant uncertainties.
- Record instrument model, serial/calibration date, sampling rate, anti-aliasing filter cutoff, excitation/power levels, and ambient lab conditions (temperature, humidity, pressure).

## 2. Propagation and Combined Uncertainty
- Combine uncorrelated components in quadrature (`u_c = √(Σ (c_i u_i)^2)`) and explicitly add covariance terms (`2 c_i c_j u(x_i, x_j)`) whenever quantities share a common calibration reference, instrument, or background subtraction.
- Use Monte Carlo uncertainty propagation (GUM Supplement 1) whenever measurement models are strongly nonlinear, asymmetric, or near physical boundaries (e.g., positivity constraints, near-zero denominators).
- Report expanded uncertainty `U = k · u_c` stating the coverage factor (`k = 2` for ≈95% normal confidence, or Welch-Satterthwaite `ν_eff` Student-t factor for small degrees of freedom).

## 3. Noise, Drift, and Reporting
- Inspect raw time traces for baseline drift, saturation/clipping, dropped samples, quantization steps, 50/60 Hz interference, and warm-up transients before filtering or averaging.
- Never report unphysical precision: round uncertainties to **1–2 significant digits** and match the decimal place of the measured value to its uncertainty (`12.34 ± 0.12 m/s`, never `12.341827 ± 0.12 m/s`).
