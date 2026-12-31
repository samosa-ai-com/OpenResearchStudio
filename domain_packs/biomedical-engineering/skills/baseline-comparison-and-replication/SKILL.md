---
name: baseline-comparison-and-replication
description: 3-tier protocol for deciding when to re-run prior authors' code vs. faithfully re-implement vs. transparently compare against published benchmark numbers on shared open datasets.
domain: biomedical-engineering
phase: full_analysis
rigidity: hybrid
---

# Baseline Comparison vs. Method Replication Protocol

## 1. Prefer Shared Open Benchmarks First
- Before designing custom data splits, call `studio__mine_literature_datasets(topic, project_id)` to find public benchmark datasets already used by comparable published studies.
- Evaluating on a widely cited benchmark lowers comparison ambiguity even when prior authors' full pipelines cannot be executed locally.

## 2. 3-Tier Baseline Decision Framework

### Tier 1 — Direct Re-Execution (Strongest Validation)
Use when official code, dependencies, and weights are public and pass `studio__check_preflight_budget`.
- Run prior code inside an isolated project environment (`<project>/.venv/`), never global/shared conda envs.
- Evaluate on the **exact same subject-grouped split** (e.g., `GroupKFold` / `StratifiedGroupKFold` / LOSO) as your proposed method.
- Save logs and SHA-256 digests via `studio__commit_analysis_run`.

### Tier 2 — Faithful Re-Implementation
Use when original code is missing or broken, but algorithm, features, and hyperparameters are documented.
- Re-implement the core baseline cleanly in `src/`, document any unstated hyperparameter defaults, and verify on identical folds.
- Label clearly as *re-implemented baseline* rather than *official authors' code*.

### Tier 3 — Audited Reported-Number Comparison (When Non-Replicable)
Use when a prior study relies on closed code, proprietary weights, undocumented preprocessing, or compute exceeding host limits.
- Anchor comparison on the **exact same public benchmark dataset version and N**.
- Audit whether published numbers used **record-level vs. subject-grouped CV**, class balance, preprocessing fit scope, and metric definitions.
- Explicitly document non-replicability reasons and any split mismatch; **never claim strict apples-to-apples superiority** when splits or preprocessing differ.

## 3. Required Record (`protocol/baseline_comparison.md`)
Maintain a table listing for every prior study: `Paper (Year, DOI)` | `Dataset & Version` | `Tier (1/2/3)` | `Split / Leakage Audit` | `Replicability Status` | `Metric (Exact Definition)` | `Notes / Caveats`.
