---
name: dimensional-analysis-and-scaling
description: First-principles protocol for SI unit consistency, Buckingham Pi dimensionless groups, asymptotic regime checks, conservation laws, and limiting-case sanity checks before simulation or experiment.
domain: physics-and-engineering
phase: study_and_protocol_design
rigidity: rigid
---

# Dimensional Analysis and Scaling

Apply this protocol before building physical models, designing experiments, or writing PDE/ODE/control solvers.

## 1. Units and Dimensional Consistency
- Record every parameter, observable, boundary condition, and derived constant with explicit **SI base units** (`m, kg, s, A, K, mol, cd`) in `protocol/parameters_and_units.md`.
- Check every equation term-by-term for dimensional homogeneity; flag mixed unit systems (CGS vs. SI, degrees vs. radians, gauge vs. absolute pressure, RMS vs. peak amplitude) immediately.
- Verify arguments of transcendental functions (`exp`, `log`, `sin`, `cos`, `tanh`) are strictly dimensionless.

## 2. Buckingham Pi and Nondimensionalization
- Rescale governing equations with physically meaningful characteristic scales (`L`, `U`, `T`, `P_0`, `ΔT`) to expose dominant **dimensionless groups** (e.g., `Re`, `Ma`, `Pr`, `Pe`, `St`, `Bi`, `Da`, `Fr`, `Kn`, SNR, damping ratio `ζ`).
- Document the exact parameter regime targeted by the study (for example, `Re ≪ 1` Stokes vs. turbulent, thin-film lubrication, lumped vs. distributed thermal capacitance `Bi < 0.1`).
- Use dimensionless groups to design compact experimental/simulation parameter matrices and verify scale invariance across geometries or operating points.

## 3. Conservation Laws and Limiting Cases
- List all physical invariants expected in the system (mass, linear/angular momentum, energy, charge, entropy production ≥ 0, passivity, causality, positivity of concentrations/temperatures/densities).
- Check analytical **limiting cases** (zero coupling, infinite stiffness, frictionless/inviscid limit, steady-state equilibrium, small-amplitude linearization, `N → 1` and `N → ∞`) before trusting full simulations.
