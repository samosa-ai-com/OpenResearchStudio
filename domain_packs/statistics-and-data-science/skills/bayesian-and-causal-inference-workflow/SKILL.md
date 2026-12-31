---
name: bayesian-and-causal-inference-workflow
description: Principled Bayesian (prior/posterior predictive, SBC, R-hat/ESS, LOO-CV) and causal inference (DAGs, target estimands, positivity, sensitivity analysis) workflow for rigorous statistical modeling.
domain: statistics-and-data-science
phase: full_analysis
rigidity: rigid
---

# Bayesian & Causal Inference Workflow

Use this workflow for probabilistic models (PyMC/Stan/NumPyro), hierarchical inference, survival analysis, and causal effect estimation.

## 1. Bayesian Workflow Diagnostics (WAMBS-aligned)
- Perform **prior predictive checks** confirming priors generate plausible domain scales without dominating weak evidence.
- Verify sampler convergence before interpreting posteriors: zero divergent transitions (or document reparameterization), `R-hat < 1.01`, bulk and tail `ESS ≥ 400`, energy/BFMI check, and visual trace/rank plots.
- Run **posterior predictive checks (PPC)**, compare models via out-of-sample `PSIS-LOO`/`WAIC` (checking Pareto `k` diagnostics), and run **prior sensitivity** checks (especially on variance/hierarchical-scale parameters and small samples).

## 2. Causal Inference Discipline
- Draw an explicit **DAG / structural causal model** separating confounders, mediators, colliders, and instruments; justify every adjustment variable and flag any potential collider/post-treatment conditioning.
- Check **consistency, exchangeability, and positivity/overlap** (propensity-score distributions, extreme IPW weights, effective sample size after weighting).
- Pair point estimates and CIs with formal **sensitivity analysis** for unmeasured confounding (e.g., E-values, Rosenbaum bounds, Oster δ, Cinelli-Hazlett robustness values).
