---
name: life-sciences-manuscript-and-figures
description: Standards for Nature/Cell/eLife/PLOS life-sciences manuscripts covering MDAR reporting, exact n/test annotations on plots, uncropped gel/blot integrity, and data/code accession statements.
domain: biology-and-life-sciences
phase: drafting
rigidity: hybrid
---

# Life Sciences Manuscript & Figures Standards

Follow these conventions when drafting biological and life-sciences articles.

## 1. Figure and Data Transparency
- Prefer individual data points overlaid on box/violin/dot-strip summaries over bare bar charts with SEM; state exact `n`, definition of center/error bars, number of independent experiments, and statistical test + two-sided/one-sided specification in every legend.
- For microscopy and blots: include calibrated scale bars, note any global brightness/contrast adjustments applied uniformly across compared lanes/panels, and keep raw uncropped source blots/images archived under `results/` or Source Data files.
- Use colorblind-safe palettes (avoid red-green pairings for fluorescence overlays in final figures; prefer magenta-green or viridis/cividis).

## 2. MDAR, Reagents, and Availability
- Provide a structured **Materials/Reagents Table** (RRIDs, antibodies with dilutions/validations, primers, strains, software versions).
- Include dedicated **Data Availability** and **Code Availability** sections with repository DOIs/accessions, ethics/IACUC/IRB approvals, and completed MDAR/MINSEQE checklist references.
