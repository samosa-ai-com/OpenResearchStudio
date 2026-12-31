---
name: formal-verification-lean-coq
description: Workflow for mechanizing mathematical theorems and key lemmas in Lean 4/Mathlib, Coq, or Isabelle/HOL with zero-sorry discipline, axiom audits, and reproducible toolchain pins.
domain: mathematics
phase: full_analysis
rigidity: hybrid
---

# Formal Verification (Lean 4, Coq, Isabelle/HOL)

Use this workflow when mechanizing definitions, lemmas, or counterexample certificates in a proof assistant.

## 1. Toolchain Pinning and Project Layout
- Pin exact compiler and library versions in version files (`lean-toolchain`, `lakefile.toml`/`lakefile.lean`, `_CoqProject`, `opam`, or Isabelle `ROOT`/AFP version) and commit lockfiles (`lake-manifest.json`).
- Keep formal statements separated from proof scripts (for example, `Statements.lean` / `Proofs.lean`) so reviewers can inspect theorem signatures without wading through tactic boilerplate.
- Never silently weaken a theorem statement or add extra unused-looking assumptions to make tactics pass. Map every formal hypothesis 1-to-1 back to the manuscript theorem.

## 2. Zero-Sorry and Axiom Hygiene
- Ban `sorry`, `admit`, `axiom`, `unsafe`, `implemented_by`, `native_decide` (unless explicitly disclosed and justified), and unverified `extern` declarations from finished claims.
- Run explicit axiom-inspection commands at the end of every mechanized milestone:
  - Lean 4: `#print axioms TheoremName` (confirm only standard Lean axioms: `propext`, `Classical.choice`, `Quot.sound`).
  - Coq: `Print Assumptions theorem_name.` (verify closed under the expected logic, noting any classical axioms).
- Record exact command output and build logs under `results/formal_verification_audit.log`.

## 3. Fidelity to the Informal Paper
- Watch for proof-assistant traps: natural-number truncating subtraction (`a - b = 0` when `a < b`), total division by zero (`x / 0 = 0`), coercion insertions between `ℕ`, `ℤ`, `ℝ`, and subtype vs. predicate encodings.
- Document every intentional deviation or strengthening between the informal LaTeX theorem and the formalized signature in `protocol/formalization_mapping.md`.
- Prefer clean, minimal helper lemmas over monolithic tactic blocks; break fragile `simp` chains into explicit `rw`/`exact`/`calc` steps so proofs survive minor library bumps.
