---
name: ml-benchmarking-and-ablation-rigor
description: Structured procedure for strong baselines, orthogonal component ablations, Pareto efficiency curves, statistical significance tests (paired bootstrap/McNemar/Wilcoxon), and failure-mode slicing.
domain: computer-science-ai
phase: full_analysis
rigidity: rigid
---

# ML Benchmarking and Ablation Rigor

Use this workflow before locking claims or drafting Results tables.

## 1. Baselines and Parity
- Include simple well-tuned baselines (e.g., linear/logistic, GBDT, standard CNN/Transformer, greedy/rule heuristic) **plus** the strongest recent published baselines with verified hyperparameters.
- Flag any baseline numbers copied from prior papers as **literature-reported** (citing exact split/metric/compute conditions); never mix unmatched protocols inside the same ranking column without explicit footnotes.
- When re-running external codebases, log upstream commit SHA, patches, and exact replication delta relative to the paper's published score.

## 2. Orthogonal Ablations and Sensitivity Analysis
- Ablate **one component at a time** (leave-one-out or cumulative add-in with identical seeds and tuning budget) to isolate where gains actually originate.
- Include negative controls and capacity-matched controls (e.g., verifying a new architectural module beats a plain MLP/layer with the same parameter count and FLOPs).
- Plot accuracy vs. latency / memory / FLOPs / token cost Pareto frontiers and run sensitivity sweeps on the 2–3 most critical hyperparameters.

## 3. Statistical Significance and Slice Analysis
- Apply paired tests across identical test instances or seeds (paired bootstrap CI, McNemar's test for paired classifiers, Wilcoxon signed-rank across datasets/tasks) and control family-wise error or FDR across multi-task matrices.
- Slice errors across difficulty strata, rare classes, sequence lengths, distribution shifts, and calibration buckets (ECE/Brier); report concrete qualitative **failure cases**, not just cherry-picked wins.
