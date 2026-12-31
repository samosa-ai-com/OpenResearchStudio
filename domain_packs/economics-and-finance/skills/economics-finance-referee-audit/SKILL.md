---
name: economics-finance-referee-audit
description: Critical economics and finance referee audit checking parallel-trends failures, biased TWFE, weak instruments, look-ahead/survivorship bias, improper clustering, p-hacking, and missing replication instructions.
domain: economics-and-finance
phase: peer_review
rigidity: rigid
---

# Economics & Finance Referee Audit

Evaluate the manuscript and replication package as a demanding journal referee.

## 1. Identification & Data Audits
- **Causal Threats:** Are there unaddressed pre-trends, anticipation effects, staggered TWFE negative weights, questionable IV exclusion restrictions, weak first stages, RDD cutoff bunching, or endogenous post-treatment controls?
- **Finance Hygiene:** Check point-in-time alignment, survivorship/delisting treatment, realistic transaction costs, overlapping-horizon inference, and multiple-testing/backtest overfitting.
- **Inference & Magnitude:** Confirm clustering matches assignment level, small-cluster corrections are applied, and magnitudes pass sanity checks against known literature elasticities.

## 2. Report Output
Save a structured referee report under `reviews/` grouping comments into **Major Identification/Data Concerns**, **Robustness & Mechanism Checks**, **Minor Technical Issues**, and **Replication & Exposition**, tying each point to exact tables, figures, and specifications.
