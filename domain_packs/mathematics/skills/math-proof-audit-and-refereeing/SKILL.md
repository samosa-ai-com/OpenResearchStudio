---
name: math-proof-audit-and-refereeing
description: Line-by-line adversarial mathematical refereeing protocol checking hidden assumptions, quantifier inversions, external citation hypotheses, boundary cases, and computational certificate gaps.
domain: mathematics
phase: peer_review
rigidity: rigid
---

# Mathematical Proof Audit and Refereeing

Adopt the stance of a skeptical journal referee verifying every logical transition independently from the paper text alone.

## 1. Line-by-Line Logical Verification Checklist
- Check every theorem statement against its proof: are **all** conclusions proved, and does the proof silently assume anything extra (e.g., positivity, symmetry, smoothness, compactness, connectedness, distinct eigenvalues, finite variance, characteristic zero)?
- Audit every inequality direction, sign, constant dependence, index range (`i = 1..n` vs. `0..n-1`), and strictness (`<` vs. `≤`).
- Scrutinize phrases that commonly conceal gaps: "clearly", "trivially", "straightforward", "by symmetry", "by continuity", "by standard arguments", "similarly", and "WLOG". Expand and verify each one mentally or symbolically.

## 2. External Results and Computations
- Verify every cited theorem matches the exact hypotheses used at the call site (check edge cases and version differences across textbooks/papers).
- If computer calculations, SAT/ILP runs, or numerical tables are used to complete a proof, check whether an independent verifier script and raw certificates exist under `results/` and whether exact arithmetic was used wherever exactness is required.
- Flag any unverified computational claim as a **Major Gap** until independently reproduced.

## 3. Referee Report Structure
Produce a structured report under `reviews/` classifying every issue strictly as:
- **Fatal / Blocking Error:** invalid step, false lemma, or counterexample breaking a main theorem.
- **Major Gap:** missing justification, unchecked external hypothesis, uncertified computation, or ambiguous quantifier order.
- **Minor Error:** fixable index typo, missing edge-case remark, or small notation clash.
- **Exposition / Polish:** clarity, proof roadmap, or citation precision suggestion.

For each finding, state the exact lemma/equation line, the minimal failing case or missing justification, and a concrete repair path.
