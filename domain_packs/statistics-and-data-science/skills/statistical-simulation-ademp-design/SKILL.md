---
name: statistical-simulation-ademp-design
description: Morris et al. ADEMP protocol for principled Monte Carlo simulation studies covering Aims, Data-generating mechanisms, Estimands, Methods, Performance measures, MCSE reporting, and parallel-safe RNG streams.
domain: statistics-and-data-science
phase: study_and_protocol_design
rigidity: rigid
---

# Statistical Simulation Design (ADEMP)

Pre-specify every simulation study using the **ADEMP** framework in `protocol/simulation_plan.md` before running sweeps.

## 1. Explicit ADEMP Specification
- **Aims:** State the exact property investigated (finite-sample bias, coverage, robustness to misspecification, power, scalability).
- **Data-Generating Mechanisms (DGMs):** Cover realistic and adversarial regimes (varying `n`, `p`, effect size, correlation, heavy tails, heteroskedasticity, missingness mechanisms MCAR/MAR/MNAR, unmeasured confounding). Separate parameters varied factorially from fixed settings.
- **Estimands / Targets:** Define exact true population quantities (`θ`, `ATE`, `ATT`, hazard ratio, posterior quantile) analytically or via huge reference draws.
- **Methods:** Include oracle benchmarks, standard classical/Bayesian competitors, and the proposed estimator with matched tuning effort.
- **Performance Measures:** Pair bias, empirical SE, model-based SE, MSE/RMSE, nominal vs. empirical 95% coverage, interval width, and failure/non-convergence rates.

## 2. Monte Carlo Uncertainty & RNG Hygiene
- Always compute and report **Monte Carlo Standard Errors (MCSE)** for every summary metric and choose `n_sim` so MCSE is far smaller than differences between methods (e.g., for 95% coverage, `n_sim = 1,900` gives `MCSE ≈ 0.5%`).
- Use independent parallel-safe RNG streams (`SeedSequence`/`PCG64`/`Philox`) and record exact non-convergence counts rather than silently dropping failed runs.
