---
name: apa-jars-and-neuro-reporting
description: Reporting standards for neuroscience and psychology manuscripts following APA JARS-Quant, COBIDAS, exact F/t/mixed-model reporting, unthresholded map sharing, and open-materials disclosures.
domain: neuroscience-and-psychology
phase: drafting
rigidity: hybrid
---

# APA JARS & Neuroscience Reporting Standards

Follow these conventions when drafting manuscripts for Nature Neuroscience, Neuron, NeuroImage, Psychological Science, or Behavior Research Methods.

## 1. Statistical & Methodological Transparency
- Report full test statistics with degrees of freedom, exact p-values (e.g., `p = .014`, never `p < .05` alone), standardized effect sizes (`d`, `η_p^2`, `r`, or raw slope in meaningful units) with 95% CIs, and explicit descriptions of random-effects structures for mixed models.
- Follow **JARS-Quant** headings for participant recruitment/demographics, sample-size determination, all data exclusions, all manipulations, and all measured variables (no undisclosed flexibility).
- Document exact preprocessing software versions, coordinates space (`MNI152`/`fsaverage`), atlas names, filter bands, and re-referencing schemes per **COBIDAS**.

## 2. Open Materials and Figures
- Include task stimuli, scripts, preregistration links, de-identified BIDS/NWB datasets, and unthresholded statistical maps (e.g., NeuroVault/OSF) in the **Open Practices / Data Availability** statement.
- Display individual-participant distributions on behavioral plots and clearly label coordinate planes, colorbars, and laterality (`L/R`) on brain figures.
