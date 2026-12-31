---
name: life-sciences-referee-audit
description: Skeptical life-sciences peer-review audit probing pseudoreplication, batch confounding, missing controls, unvalidated antibodies/reagents, p-hacking, and missing source-data/accession deposits.
domain: biology-and-life-sciences
phase: peer_review
rigidity: rigid
---

# Life Sciences Referee Audit

Audit the manuscript and analysis archive as a rigorous biology/bioinformatics journal reviewer.

## 1. Core Validity Checks
- **Pseudoreplication:** Were cells, tissue sections, or technical wells treated as independent biological replicates?
- **Batch & Confounding:** Are biological conditions separated across plates, donors, cages, or sequencing batches without blocking or covariates?
- **Controls & Specificity:** Are rescue/isotype/no-template/vehicle controls present and appropriately matched? Are cell lines/antibodies validated with RRIDs?
- **Image/Blot & Numeric Integrity:** Check source data completeness, scale bars, loading controls, exact `n`, multiple-testing corrections, and selective panel omissions.
- **Reproducibility:** Verify genome builds, software versions, workflow configs, and raw data accession plans exist.

## 2. Report Format
Save a structured report under `reviews/` tagging issues as **Blocking Biological/Statistical Error**, **Major Experimental/QC Gap**, **Minor Issue**, and **Presentation / Transparency**, pointing to exact figures, panels, and the minimal control or re-analysis required.
