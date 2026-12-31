---
name: numerical-pde-ode-verification-validation
description: ASME V&V-style protocol for code verification (MMS/exact solutions), solution verification (GCI mesh/time refinement), stability criteria (CFL/von Neumann), conservation drift, and experimental validation.
domain: physics-and-engineering
phase: full_analysis
rigidity: rigid
---

# Numerical PDE/ODE Verification and Validation (V&V)

Separate **verification** ("solving the equations right") from **validation** ("solving the right equations").

## 1. Code Verification
- Test solvers against exact analytical solutions and/or the **Method of Manufactured Solutions (MMS)** over all active boundary conditions, source terms, and coupled nonlinear terms.
- Confirm discrete convergence order `p_obs` matches formal scheme order `p_formal` across a structured refinement sequence (at least 3–4 grids or time steps).
- Verify conservation residuals (mass, energy, momentum, divergence-free constraint, symplectic drift) quantitatively as a function of step size and time horizon.

## 2. Solution Verification (Discretization & Solver Error)
- Perform a **mesh / grid / time-step independence study** with consistent refinement ratio `r ≥ 1.3` (typically `r = 2.0`), reporting the **Grid Convergence Index (GCI)** and checking whether solutions lie in the asymptotic convergence range.
- Verify iterative solver residuals, nonlinear Newton convergence tolerances, and domain-size / far-field boundary sensitivity (confirming artificial reflections or truncation boundaries do not corrupt target quantities of interest).
- Document stability limits explicitly (`CFL`, Fourier number, stiff eigenvalue spectrum / implicit vs. explicit choice, artificial viscosity or filtering).

## 3. Experimental Validation
- Compare model predictions against **held-out experimental data** (distinct from calibration conditions!) using validation metrics that account for **both** numerical uncertainty (`u_num`) and experimental measurement uncertainty (`u_exp`).
- Avoid hiding parameter-fitting degrees of freedom: list calibrated vs. independently measured physical constants and report out-of-sample predictive error alongside calibration residuals.
