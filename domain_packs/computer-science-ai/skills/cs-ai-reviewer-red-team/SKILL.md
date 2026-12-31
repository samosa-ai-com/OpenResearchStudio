---
name: cs-ai-reviewer-red-team
description: Adversarial NeurIPS/ICML/ICLR/systems peer-review protocol probing weak baselines, missing ablations, compute/tuning asymmetry, leakage/contamination, overclaiming, and double-blind slips.
domain: computer-science-ai
phase: peer_review
rigidity: rigid
---

# CS & AI Reviewer Red-Team Protocol

Review the manuscript and experimental logs as a critical Area Chair and senior conference reviewer.

## 1. Experimental Validity Audit
- **Baseline strength:** Are recent competitive baselines missing, weakly tuned, or handicapped by lower parameter/compute/token budgets?
- **Causal attribution:** Do ablations isolate the claimed mechanism, or could gains come from a secondary trick (extra data, stronger backbone, learning-rate schedule, longer training, better prompts, post-processing)?
- **Variance & significance:** Are improvements larger than seed/bootstrap noise (`± std`), and are paired tests reported across the right unit?
- **Leakage & contamination:** Are splits strictly entity/time-grouped, hyperparameter tuning isolated from test sets, and pretrained LLM/benchmark overlap audited?

## 2. Theory, Systems & Claims Alignment
- Verify every informal prose claim ("always", "dramatically", "state-of-the-art", "provably optimal", "scales linearly") matches exact table numbers, asymptotic assumptions, and tested ranges.
- Check mathematical proofs in appendix for hidden assumptions and systems plots for missing warmup/tail-latency/memory details.
- Check anonymization compliance (self-citations in third person, scrubbed repo links, metadata) if targeting double-blind review.

## 3. Structured Review Output
Write a crisp review under `reviews/` containing:
1. **Summary** (2–4 sentences describing the core contribution accurately).
2. **Strengths** (verifiable empirical, theoretical, or artifact merits).
3. **Weaknesses** tagged as **Critical / Major / Minor**, each tied to exact section/table/figure numbers with the smallest decisive experiment, proof fix, or wording revision needed.
4. **Questions for Authors** (targeted questions that would shift the accept/reject verdict).
5. **Reproducibility & Ethics Check** (missing checklist items, seeds, code, or limitations).
