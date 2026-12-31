---
name: math-proof-strategy-and-rigor
description: Structured proof architecture covering quantifier hygiene, hypothesis bookkeeping, lemma decomposition, edge/degenerate case exhaustion, counterexample stress-testing, and proof-by-contradiction audits.
domain: mathematics
phase: full_analysis
rigidity: rigid
---

# Mathematical Proof Strategy and Rigor

Apply this procedure before claiming any theorem, proposition, lemma, or corollary is proved.

## 1. Statement Hygiene and Quantifiers
- State every domain, ambient space, topology, ring/field characteristic, finiteness assumption, measurability condition, and boundary convention explicitly in the theorem statement.
- Record quantifier order unambiguously (for example, distinguish uniform constants `∃C ∀n` from pointwise constants `∀n ∃C`, and specify what parameters each constant depends on).
- Separate **definitions**, **standing assumptions**, **axioms/external theorems invoked**, and **new claims** in `protocol/proof_plan.md`.

## 2. Decomposition and Proof Graph
- Decompose non-trivial proofs into named, independently checkable lemmas arranged in an acyclic dependency graph (DAG).
- For every invoked external theorem, record the exact citation, statement hypotheses, and a line-by-line check showing that your setup satisfies every hypothesis (including edge cases such as characteristic 2, zero measure, empty sets, singular matrices, or `n = 0, 1, 2`).
- Mark any unproven sub-claim explicitly as `CONJECTURE` or `TODO_LEMMA` — never mask an unverified step with phrases such as "clearly", "obviously", "it is easy to see", or "without loss of generality" without explicit justification.

## 3. Stress-Testing Against Counterexamples
- Before drafting a full proof, actively try to break the statement on small, extremal, degenerate, and boundary instances (empty set, trivial group, `n = 0, 1, 2, 3`, disconnected graphs, non-convex sets, unbounded sequences, non-normal operators).
- Whenever a proof invokes "without loss of generality", name the exact symmetry, group action, or reduction map and prove that it preserves both hypotheses and conclusion.
- For bijections, isomorphisms, or dualities, verify both directions explicitly (`⇒` and `⇐`, injectivity and surjectivity, well-definedness independent of representative choice).

## 4. Analytical & Convergence Checks
- Verify every exchange of limits, integrals, sums, derivatives, or expectation (name the exact theorem: Dominated Convergence, Monotone Convergence, Fubini-Tonelli, uniform convergence, or Weierstrass M-test).
- Check division by potentially zero terms, branch cuts, compactness requirements, and strict vs. non-strict inequalities (`<` vs. `≤`) in every induction and contradiction step.
