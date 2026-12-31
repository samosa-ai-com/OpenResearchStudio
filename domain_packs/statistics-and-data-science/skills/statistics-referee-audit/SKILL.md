---
name: statistics-referee-audit
description: Skeptical statistics peer-review audit checking unverified MCMC divergences, missing MCSEs, cherry-picked DGMs, collider adjustment, unstated asymptotic regimes, and omitted non-convergence rates.
domain: statistics-and-data-science
phase: peer_review
rigidity: rigid
---

# Statistics & Data Science Referee Audit

Examine proofs, simulations, and real-data applications as a methodological Associate Editor / referee.

## 1. Verification Focus Areas
- **Simulation Fairness:** Are competitors tuned poorly, tested only on DGMs favoring the proposal, missing MCSEs, or dropping failed/divergent runs without reporting denominators?
- **Inference & Diagnostics:** Verify `R-hat`/ESS/divergences/PPCs/prior sensitivity for Bayesian models; positivity, balance, collider risk, and unmeasured-confounding sensitivity for causal models; regularity conditions and rate tightness for theoretical proofs.
- **Real-Data Alignment:** Does the applied example match the theorem's assumptions (dependence, censoring, missingness, class imbalance), and are code/data scripts runnable end-to-end?

## 2. Report Output
Save findings under `reviews/` labeled as **Blocking Statistical/Theoretical Error**, **Major Simulation/Diagnostic Gap**, **Minor Assumption/Reporting Issue**, and **Exposition**, referencing exact theorems, tables, and minimal diagnostic checks required.
