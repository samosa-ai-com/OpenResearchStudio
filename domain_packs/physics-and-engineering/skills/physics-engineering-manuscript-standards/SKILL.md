---
name: physics-engineering-manuscript-standards
description: Publication standards for APS, Nature Physics, IEEE Control/Signal Processing, and JCP covering SI/uncertainty notation, equation clarity, figure error bars, apparatus/solver specs, and data/code availability.
domain: physics-and-engineering
phase: drafting
rigidity: hybrid
---

# Physics and Engineering Manuscript Standards

Follow these conventions when drafting manuscripts for Physical Review, Nature Physics, JCP, IEEE Transactions, or npj Computational Materials.

## 1. SI Notation, Equations, and Uncertainty
- Use consistent SI units with upright Roman unit text separated by a thin space (`9.81\,\mathrm{m\,s^{-2}}`), italic symbols for scalars, bold upright/italic consistently for vectors/tensors, and explicit definitions of every symbol upon first appearance.
- Pair every key experimental or simulated parameter with its uncertainty and units (`(1.42 \pm 0.05)\,\mathrm{GPa}`), stating whether error bars denote `1σ`, `95% CI`, or expanded `k=2` uncertainty.
- Keep numbered display equations grammatical and cite them with `Eq.~(\ref{...})` (APS/IEEE style) or venue template macros.

## 2. Apparatus, Simulations, and Figures
- Include a clear **Experimental Setup** or **Numerical Method** section sufficient for independent replication: schematic diagram, dimensions/materials/tolerances, boundary/initial conditions, mesh sizes, time-step rules, and hardware/software versions.
- Ensure every plot specifies physical quantities and units on both axes (e.g., `Frequency (Hz)` or dimensionless `Re`), colorblind-safe colormaps (prefer `viridis`/`cividis` over rainbow/`jet`), clear legends, error bars or uncertainty bands, and reference scaling lines (e.g., `k^{-5/3}`, `O(h^2)`).

## 3. Data, Code, and Supplemental Material
- Provide a concise **Data and Code Availability** statement archiving raw measurement traces, calibration logs, simulation configs, and post-processing scripts (or stating justified access constraints).
- Match abstract length, letter vs. article structure, and reference format strictly to the target journal guide (APS REVTeX vs. IEEEtran vs. Nature Portfolio).
