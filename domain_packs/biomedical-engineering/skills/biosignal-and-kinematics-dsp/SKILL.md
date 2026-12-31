---
name: biosignal-and-kinematics-dsp
description: Verified signal-processing procedure for clinical pose kinematics, EEG/PSG, EMG, and physiological time-series (zero-phase SOS filtering, edge padding, interpolation, PSD/PAC, artifact gating).
domain: biomedical-engineering
phase: full_analysis
rigidity: hybrid
---

# Biosignal & Kinematics DSP Procedure

## 1. Preprocessing & Filtering
- Use **second-order sections (SOS) zero-phase IIR filtering** (`scipy.signal.butter(..., output='sos')` + `sosfiltfilt`) with edge-context padding to avoid numerical instability and phase distortion.
- Report exact sampling rate (`fs`), effective order (doubled under `filtfilt`), and bilinear-warped cutoff frequency.
- Document notch harmonic filtering (50/60 Hz) and verify spectral leakage around line noise.

## 2. Missing Data & Keypoint Kinematics
- Gate low-confidence pose keypoints BEFORE interpolation (e.g., confidence-gated PCHIP); track interpolated fraction per clip and exclude clips above pre-registered threshold.
- Scale-normalize 2D kinematics (e.g., anthropometric segment length) and disclose perspective/oblique-camera limits for monocular smartphone video.

## 3. Spectral, Coupling & Artifact QC
- Compute Welch/multitaper PSD with explicit window, overlap, and resolution. Separate periodic peaks from 1/f aperiodic slope when appropriate (e.g., IRASA).
- For phase-amplitude coupling (PAC) or event-locked analyses, include surrogate/permutation null controls.
- Flag high-artifact epochs/clips via objective signal-quality metrics before modeling; log all exclusion counts.
