---
name: computational-chemistry-and-dft-rigor
description: Reproducibility and accuracy protocol for DFT, quantum chemistry, MD, cheminformatics, and MLIP calculations covering functional/basis sets, dispersion, convergence, scaffold splits, and XYZ/input archival.
domain: chemistry-and-materials
phase: full_analysis
rigidity: rigid
---

# Computational Chemistry & DFT Rigor

Apply this protocol to electronic-structure, molecular-dynamics, docking, battery-modeling, and cheminformatics workflows.

## 1. Method Specification and Convergence
- Record exact software/version, **functional, basis set, pseudopotential/ECP, dispersion correction** (`D3BJ`, `D4`, `MBD`), solvation model (`PCM`/`SMD`/explicit), spin state/multiplicity, charge, and k-point mesh + plane-wave cutoff for periodic DFT.
- Confirm geometry optimization converged without spurious imaginary frequencies (or **exactly one** imaginary mode tracing the intended IRC for transition states).
- Verify energy, k-point, basis-set, and MD-equilibration / finite-size convergence quantitatively and compute error bars via block averaging or independent replicas.

## 2. Cheminformatics & Property Prediction Hygiene
- Standardize chemical structures (canonical SMILES, tautomer/protonation state, salt stripping, deduplication by InChIKey) before splitting datasets.
- Use **scaffold, temporal, or cluster splits** — never random splits over congeneric series — and validate docking/ML potentials against experimental baselines with uncertainty estimates.
- Archive optimized geometries (`.xyz`/`.cif`/`.pdb`) and full input decks in `results/` for Supporting Information.
