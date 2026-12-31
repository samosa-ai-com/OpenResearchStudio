---
name: ml-experiment-reproducibility-and-compute
description: Protocol for reproducible ML/AI experiments covering deterministic seeding, environment lockfiles, hyperparameter budgets, multi-seed variance, compute accounting, and checkpoint provenance.
domain: computer-science-ai
phase: study_and_protocol_design
rigidity: rigid
---

# ML Experiment Reproducibility and Compute Protocol

Complete this protocol before launching benchmark runs or ablations.

## 1. Environment and Determinism
- Pin Python, CUDA/cuDNN, PyTorch/JAX/TensorFlow, and exact library versions in a committed lockfile (`uv.lock`, `requirements.lock`, or `environment.yml`).
- Set and log RNG seeds across **all** libraries (`random`, `numpy`, `torch`, `torch.cuda`, DataLoader worker init functions) and disclose unavoidable nondeterministic GPU kernels.
- Track exact git commit SHA, command line, config YAML, hardware model (GPU/CPU/RAM), and runtime per run in `results/` and register via `studio__commit_analysis_run`.

## 2. Multi-Seed Uncertainty and Fair Compute Budgets
- Report **mean ± std** (or median + IQR / bootstrap 95% CI) across at least 3–5 independent random seeds (never cherry-pick the best checkpoint or best seed).
- Match **total compute, parameter count, training tokens/epochs, and hyperparameter tuning budget** across baseline and proposed methods. Disclose total GPU-hours and search grid size so readers can separate algorithmic gains from extra tuning.
- Keep validation-set selection strictly decoupled from the final held-out test set; freeze evaluation checkpoints and thresholds before reading test metrics.

## 3. Data and Model Provenance
- Record dataset version/hash, exact train/val/test split manifest SHA-256, preprocessing code commit, and license restrictions.
- Store pretrained base-model identifiers, exact revision hashes, and fine-tuning recipes so external teams can reproduce the full pipeline cleanly.
