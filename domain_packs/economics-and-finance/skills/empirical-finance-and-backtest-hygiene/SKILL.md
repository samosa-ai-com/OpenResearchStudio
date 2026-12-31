---
name: empirical-finance-and-backtest-hygiene
description: Hygiene protocol for empirical asset pricing and quantitative finance covering look-ahead/survivorship bias, delisting returns, transaction costs, multiple-testing haircuts, and walk-forward evaluation.
domain: economics-and-finance
phase: full_analysis
rigidity: rigid
---

# Empirical Finance & Backtest Hygiene

Run this audit before reporting factor returns, forecasting models, portfolio strategies, or risk-adjusted alphas.

## 1. Point-in-Time Data & Bias Prevention
- Verify datasets are **point-in-time** (no restated fundamentals leaked backward) and **survivorship-bias-free** (include delisted firms with proper delisting returns, bankruptcies, mergers, and ticker reuse handling).
- Enforce exact publication/filing lag timestamps (e.g., quarterly earnings available only after filing date, not fiscal period end) and strictly causal forward walk-forward windows with purging/embargoing for overlapping return horizons.

## 2. Costs, Factors & Overfitting Audits
- Report gross **and** net-of-cost performance including bid-ask spreads, market impact/slippage, borrow fees, turnover, capacity limits, and tax/rebalancing conventions.
- Benchmark alphas against standard risk-factor models (CAPM, FF3/FF5, Momentum, q-factor) using Newey-West / HAC SEs and disclose total strategies tested (reporting **Deflated Sharpe Ratio** or Harvey-Liu-Zhu `t > 3` haircut for data-mining risk).
