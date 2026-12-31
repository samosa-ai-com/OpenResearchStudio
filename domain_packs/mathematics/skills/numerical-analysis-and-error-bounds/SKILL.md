---
name: numerical-analysis-and-error-bounds
description: Stability, conditioning, convergence-order verification, truncation vs. rounding error budgeting, step-size/grid refinement studies, and reproducibility rules for numerical mathematics.
domain: mathematics
phase: study_and_protocol_design
rigidity: rigid
---

# Numerical Analysis and Error Bounds

Follow this protocol whenever designing or reporting numerical algorithms, solvers, quadrature, optimization routines, or empirical convergence studies.

## 1. Error Sources and Conditioning
- Analyze problem **conditioning** (condition number `κ(A)`, sensitivity constants, Lipschitz bounds) separately from algorithm **stability** (backward vs. forward error, growth factor, CFL/spectral stability).
- Quantify floating-point precision (`float32`, `float64`, `float128`, or arbitrary precision), cancellation risk, and stopping tolerances before running parameter sweeps.
- Specify how stopping criteria relate to the target accuracy (residual norms scaled by matrix/RHS norms, dual gap, Cauchy step difference) and prevent premature termination.

## 2. Convergence Order and Refinement Design
- Verify theoretical convergence rate `O(h^p)` or spectral decay empirically with a systematic refinement ladder (at least 4–5 halvings/doublings of `h` or `N`) while ensuring truncation error dominates machine epsilon (`ε_mach`).
- Report observed order via log-log slope `p_obs = log(e_k / e_{k+1}) / log(h_k / h_{k+1})` in a table rather than claiming convergence from a single visually smooth plot.
- Use manufactured solutions, exact analytical benchmarks, or high-precision reference solutions (`h_ref ≪ h_test`) and compute discrete norms (`L^2`, `L^∞`, `H^1`, energy norm) consistently with exact quadrature weights.

## 3. Fairness, Complexity, and Rigor
- Compare numerical methods on **accuracy vs. wall-clock / FLOP / evaluation-count work-precision diagrams**, not iteration count alone.
- Pin BLAS/LAPACK/OpenMP thread counts, hardware model, compiler flags, and random seeds when reporting timing benchmarks.
- Distinguish heuristic stopping behavior from guaranteed rigorous enclosures (e.g., interval Newton, certified eigenvalue bounds via Sylvester inertia or Lehmann-Goerisch).
