---
name: economics-aea-replication-and-writing
description: Writing and AEA Data Editor replication standards covering master scripts, data provenance statements, table formatting (robust SEs, clustering, N, R^2), economic magnitude framing, and JEL codes.
domain: economics-and-finance
phase: drafting
rigidity: hybrid
---

# Economics Writing & AEA Replication Standards

Follow these conventions when drafting economics and finance manuscripts targeting AER, Econometrica, QJE, JF, or J. Econometrics.

## 1. Economic Clarity & Regression Tables
- Interpret every key coefficient in **economic units** (percentage points, dollars, standard deviations, elasticities) alongside statistical significance — never equate small p-values with economic importance.
- Include in every regression table: dependent variable mean/SD, fixed effects indicators, clustering level, exact `N`, `R^2`/adjusted `R^2`, first-stage F (for IV), and exact notes defining control variables and estimator.
- Classify contribution cleanly with **JEL classification codes** and transparent abstract summarizing question, identification, data, headline magnitude, and mechanism.

## 2. AEA-Style Replication Package
- Provide a **README** detailing raw/restricted data provenance, citations, licensing, compute runtime, directory layout, and a single master script (`master.do` / `run_all.py` / `main.R`) regenerating every table and figure deterministically into `results/`.
- Never redistribute proprietary licensed datasets (CRSP/Compustat/Bloomberg) — document exact pull scripts, dates, and variables plus synthetic smoke-test data if needed.
