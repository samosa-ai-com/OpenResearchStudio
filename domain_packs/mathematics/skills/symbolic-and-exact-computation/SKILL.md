---
name: symbolic-and-exact-computation
description: Deterministic computer algebra and exact arithmetic verification using SymPy, SageMath, FLINT, PARI/GP, or exact rationals/interval arithmetic with independent cross-checks.
domain: mathematics
phase: full_analysis
rigidity: rigid
---

# Symbolic and Exact Computation

Follow this procedure whenever a proof, construction, or table relies on symbolic manipulation, exact algebra, or computer-assisted certificates.

## 1. Exactness Over Floating Point
- Never treat floating-point agreement (`abs(a - b) < 1e-12`) as a mathematical proof of identity, rank, determinant zero, singularity, or polynomial factorization.
- Perform algebraic verifications over exact rings and fields (`ℤ`, `ℚ`, `ℚ(√d)`, finite fields `𝔽_q`, cyclotomic fields, polynomial rings `ℚ[x]`, or `SymPy` `Rational`/`Integer` rather than `float`).
- When transcendental constants or real inequalities appear, use certified interval/ball arithmetic (`mpmath.iv`, `Arb`/`python-flint`) and assert that intervals strictly separate (`hi_lhs < lo_rhs`).

## 2. Independent Dual Verification
- Verify critical identities or closed forms by two distinct methods whenever possible (e.g., symbolic derivation + exact substitution over random prime moduli / finite test points; recurrence expansion + generating function coefficients; primal witness + dual certificate).
- Treat every CAS output as a candidate until its defining equations are checked directly:
  - Integrals: differentiate the result and simplify the difference to `0`.
  - ODE/PDE solutions: substitute back into the operator and check all boundary/initial conditions.
  - Linear algebra factorizations / eigenpairs: verify `A v - λ v = 0`, exact orthogonality/rank, and characteristic polynomial roots.
  - Optimization certificates: verify primal feasibility, dual feasibility, and zero duality gap in exact arithmetic.

## 3. Reproducible Certificates
- Save exact, deterministic scripts under `src/` with fixed seeds, pinned CAS versions, and machine-readable certificate outputs in `results/` (e.g., polynomial identities, Gram matrices, witness permutations, Gröbner basis certificates).
- Keep a standalone lightweight **verifier script** separate from the **search/solver script** so referees can independently check the certificate in seconds without re-running expensive searches.
