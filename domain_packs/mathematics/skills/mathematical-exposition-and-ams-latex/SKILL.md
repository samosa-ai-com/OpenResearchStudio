---
name: mathematical-exposition-and-ams-latex
description: Conventions for clear mathematical writing, AMS-LaTeX theorem environments, notation tables, proof readability, cross-referencing, bibliography hygiene, and arXiv/journal readiness.
domain: mathematics
phase: drafting
rigidity: hybrid
---

# Mathematical Exposition and AMS-LaTeX Standards

Follow these conventions when drafting mathematical manuscripts, notes, and arXiv preprints.

## 1. Macro and Notation Consistency
- Maintain a single **Notation Table** and shared macro file (`manuscript/macros.tex`) defining number sets (`\mathbb{R}`, `\mathbb{Z}`, `\mathbb{N}` — explicitly specifying whether `0 \in \mathbb{N}`), operators (`\operatorname{rank}`, `\operatorname{supp}`), norms, and index conventions.
- Never overload the same symbol for two distinct objects in the same section (for instance, reusing `k` as both dimension and loop index, or `p` as both probability and prime).
- Prefer standard AMS environments (`amsmath`, `amsthm`, `amssymb`, `mathtools`) with numbered theorems/lemmas/definitions/remarks sharing a single sequential counter per section (`\newtheorem{theorem}{Theorem}[section]`) so readers can locate references effortlessly.

## 2. Structural Clarity for Proofs and Theorems
- State the main theorem(s) early in the Introduction with self-contained plain-English intuition before technical definitions.
- Give a short **proof outline / roadmap** for proofs longer than one page, explaining the role of each lemma and how they combine.
- End every proof with `\begin{proof} ... \end{proof}` (placing `\qedhere` properly on display equations) and cite exact equation/lemma tags via `\eqref{...}` and `\ref{...}` (never "above", "below", or hard-coded numbers).

## 3. Citations, Figures, and Build Hygiene
- Cite exact theorem numbers and page/section references when invoking results from books or long papers (`\cite[Theorem~3.2]{key}`).
- Use vector graphics (`PDF`/`EPS`/`TikZ`/`PGFPlots`) for diagrams, commutative diagrams (`tikz-cd`), and convergence plots; label axes with units/rates and verify fonts remain readable at print column width.
- Compile cleanly with zero undefined references, zero duplicate labels, and zero unresolved BibTeX keys; avoid unnecessary custom fonts or fragile `\write18` shell escapes for arXiv compatibility.
