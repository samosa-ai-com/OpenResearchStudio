---
name: survey-sampling-and-measurement-rigor
description: AAPOR-aligned survey and observational social-science protocol covering sampling frame, response/attrition rates, nonresponse weighting, question wording, pretesting, and missing-data diagnostics.
domain: social-sciences-and-policy
phase: data_discovery
rigidity: rigid
---

# Survey Sampling & Measurement Rigor

Document and verify survey or administrative social-science datasets before modeling or subgroup comparisons.

## 1. Sampling Frame & Transparency (AAPOR)
- Record target population, sampling frame, coverage exclusions, probability vs. non-probability recruitment mode, fieldwork dates, incentive structure, and exact **AAPOR response, cooperation, and attrition rates**.
- Document **survey weights** (design, post-stratification, raking, trimming bounds) and always propagate strata/PSU/weight structures into point estimates and standard errors (`svydesign` / Taylor linearization / replicate weights).
- Compare sample demographics against census/reference benchmarks and check differential attrition across waves or treatment arms.

## 2. Instrument Quality & Ethics
- Preserve verbatim question wording, response scales, skip logic, and randomization order in `protocol/codebook.md`.
- Flag sensitive demographic/social-desirability items, privacy/k-anonymity disclosure risks, and IRB/consent protections before publishing cross-tabulations with small cell sizes (`n < 10`).
