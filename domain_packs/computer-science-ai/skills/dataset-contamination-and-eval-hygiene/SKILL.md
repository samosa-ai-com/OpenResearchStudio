---
name: dataset-contamination-and-eval-hygiene
description: Audit procedure for train/test leakage, near-duplicate overlap, benchmark contamination in pretrained/LLM evaluations, temporal cutoffs, group splits, and metric gaming risks.
domain: computer-science-ai
phase: data_discovery
rigidity: rigid
---

# Dataset Contamination and Evaluation Hygiene

Run this audit before finalizing splits or reporting benchmark scores (especially for foundation models, vision/NLP corpora, and tabular ML).

## 1. Exact, Near-Duplicate, and Structural Leakage
- Check exact hash overlap **and** near-duplicate overlap (MinHash/LSH, n-gram Jaccard, perceptual image hashing, or embedding cosine similarity) between train, validation, and test splits.
- Enforce **entity/group-level splits** (by user, author, repo, document, video, scene, or time window) when samples share latent provenance; never shuffle time-series or sequential logs randomly across splits.
- Verify normalization, scaling, PCA, vocabulary fitting, TF-IDF, target encoding, and feature selection are fit **only on the training fold** inside cross-validation pipelines.

## 2. Pretraining and LLM Benchmark Contamination
- Document pretrained model training cutoff dates vs. evaluation dataset creation dates; prefer post-cutoff or freshly constructed held-out splits when possible.
- Record contamination checks (exact/normalized n-gram overlap, canary strings, paraphrase probes, or split-half performance drops) and report **contaminated vs. clean subset** scores separately if any overlap is found.
- Keep prompt templates, few-shot exemplars, system messages, decoding parameters (`temperature`, `top_p`, `max_tokens`), and parser/extractor code version-controlled and identical across compared models.

## 3. Metric Integrity
- Verify evaluation harness matches official benchmark implementations verbatim (tokenization, macro vs. micro averaging, rounding, tie handling, class-imbalance metrics such as PR-AUC/F1/MCC alongside accuracy).
- Save raw per-example predictions under `results/` so paired significance tests and error audits can be re-run without re-evaluating heavy models.
