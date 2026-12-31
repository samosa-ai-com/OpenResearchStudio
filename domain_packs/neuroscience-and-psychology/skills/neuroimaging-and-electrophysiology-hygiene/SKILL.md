---
name: neuroimaging-and-electrophysiology-hygiene
description: Rigorous analysis hygiene for fMRI, EEG/MEG, Neuropixels, and calcium imaging covering BIDS/NWB standardization, motion/artifact rejection, cluster-FWE/FDR corrections, and double-dipping prevention.
domain: neuroscience-and-psychology
phase: full_analysis
rigidity: rigid
---

# Neuroimaging & Electrophysiology Hygiene

Use this procedure for MRI/fMRI, EEG/MEG, spike-sorting, LFP, and calcium-imaging datasets.

## 1. Data Standardization and Artifact QC
- Organize raw and derived data using **BIDS** (neuroimaging/EEG/MEG) or **NWB** (electrophysiology/optophysiology) schemas with validated sidecar JSON metadata (`RepetitionTime`, `SamplingFrequency`, channel units, reference scheme, event timings).
- Audit and report head motion (framewise displacement / DVARS), bad-channel interpolation counts, blink/EMG ICA components, spike-sorting cluster quality (ISI violations, SNR, drift correction), and whether artifact rates differ across groups or conditions.

## 2. Inference and Leakage Prevention
- Eliminate circular analysis (**double-dipping**): define ROIs, time windows, frequency bands, or feature masks **independently** of the contrast being tested (anatomical atlases, orthogonal localizers, or nested training folds).
- Apply proper family-wise error / cluster-extent / TFCE / FDR corrections across voxels, electrodes, time points, and frequencies — disclose exact cluster-forming thresholds and smoothing kernels.
- Report effect-size maps and individual-subject variability alongside thresholded statistical maps.
