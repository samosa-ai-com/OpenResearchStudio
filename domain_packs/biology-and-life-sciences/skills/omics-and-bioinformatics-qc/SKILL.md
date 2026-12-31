---
name: omics-and-bioinformatics-qc
description: QC and reproducibility procedure for bulk/single-cell RNA-seq, genomics, proteomics, and bioinformatics pipelines covering reference pinning, batch correction, multiple testing, and accession archival.
domain: biology-and-life-sciences
phase: full_analysis
rigidity: rigid
---

# Omics & Bioinformatics QC

Apply this workflow to sequencing, differential expression, variant calling, single-cell, microbiome, and multi-omics analyses.

## 1. Reference Pinning and Read/Sample QC
- Pin exact genome build (e.g., `GRCh38.p14`), annotation release (`GENCODE`/`Ensembl`), workflow manager commit (`Nextflow`/`Snakemake`), and container tags in `protocol/pipeline_manifest.md`.
- Run and archive sample-level QC (read depth, alignment/mapping rates, duplication, mitochondrial/ribosomal fraction, doublet scores, ambient RNA, library complexity) and document every dropped outlier sample.
- Inspect PCA/MDS plots colored by **batch, donor, sex, plate, and sequencing run** before differential testing; model covariates explicitly in the design matrix rather than testing batch-corrected residuals blindly.

## 2. Differential Testing and Enrichment
- Use count-aware statistical models (negative binomial GLM, quasi-likelihood, or pseudobulk aggregation across biological replicates for single-cell DE — never treat thousands of cells from one donor as independent replicates).
- Report exact adjusted p-values (`BH FDR` / `q-value`), log2 fold changes with uncertainty/shrinkage, background universe definition for pathway enrichment, and raw/processed accession targets (GEO, SRA, ENA, Zenodo).
