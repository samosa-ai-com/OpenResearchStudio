---
name: statistics-manuscript-and-tables
description: Standards for JASA, Annals of Statistics, JRSS-B, Biometrika, and Statistical Science covering formal assumptions, theorem/proof clarity, ADEMP/MCSE tables, estimand precision, and reproducible software companions.
domain: statistics-and-data-science
phase: drafting
rigidity: hybrid
---

# Statistics & Data Science Manuscript Standards

Follow these conventions when drafting methodological or applied statistics articles.

## 1. Theory & Methodology Precision
- State every regularity, moment, smoothness, identifiability, and asymptotic regime assumption (`p/n → γ` vs. fixed `p`) explicitly and discuss how violations affect finite-sample performance.
- Distinguish **estimand** (target quantity), **estimator** (algorithm), and **estimate** (observed value on data); state exact uncertainty quantification guarantees (valid asymptotic, doubly robust, conformal finite-sample, or posterior credible interval calibration).

## 2. Tables, Plots, and Software
- Format simulation tables with **nested loop plots or faceted dot-whisker graphics** plus MCSEs in parentheses or caption notes; disclose convergence failures and runtime scaling.
- Document a clean reproducible software vignette (`R` package / Python module with unit tests, seeded examples, and synthetic toy dataset) matching manuscript figures and tables.
