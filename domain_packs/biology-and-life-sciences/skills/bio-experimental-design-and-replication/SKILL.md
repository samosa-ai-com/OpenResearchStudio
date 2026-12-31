---
name: bio-experimental-design-and-replication
description: Biological study design covering biological vs. technical replicates, randomization, blinding, batch-effect balancing, controls, reagent/cell authentication, and power justification.
domain: biology-and-life-sciences
phase: study_and_protocol_design
rigidity: rigid
---

# Biological Experimental Design & Replication

Complete this checklist before starting wet-lab assays, animal experiments, or omics sequencing runs.

## 1. Replicates, Randomization, and Controls
- Explicitly separate **biological replicates** (independent animals, donors, cultures, or field plots) from **technical replicates** (repeated pipetting, plate wells, or sequencing lanes). Never inflate sample size `n` with technical replicates in hypothesis tests.
- Block and randomize samples across plates, flow cells, days, operators, and cage positions so experimental conditions are never confounded with processing batches.
- Define positive, negative, vehicle/sham, and spike-in controls in `protocol/experimental_design.md`, along with exclusion criteria locked before inspecting outcomes.

## 2. Authentication and Traceability
- Record RRIDs, catalog/lot numbers, passage numbers, species/strain, sex as a biological variable, age, housing conditions, and cell-line authentication / mycoplasma status.
- Justify sample size with power analysis (or resource-equation / pilot-variance estimate) and state whether researchers performing acquisition and quantification were blinded to group allocation.
