---
name: physics-engineering-referee-audit
description: Skeptical referee audit for physics and engineering papers checking dimensional consistency, conservation laws, V&V convergence evidence, uncertainty propagation, calibration leakage, and physical plausibility.
domain: physics-and-engineering
phase: peer_review
rigidity: rigid
---

# Physics and Engineering Referee Audit

Examine the manuscript, simulation logs, and measurement tables as a domain referee checking physical validity before publication.

## 1. Physical Plausibility and Scaling Checks
- Spot-check headline equations and numerical values by order-of-magnitude estimation and dimensional analysis; verify limiting cases and conservation laws hold.
- Check whether unstated approximations (incompressibility, linearity, steady state, thermal equilibrium, thin-wall, lossless medium, zero delay) remain valid across the **entire** reported parameter range.

## 2. Numerical V&V and Experimental Rigor
- For simulation studies: verify code verification (MMS/exact benchmark), grid/time-step independence (`GCI` or refinement table), boundary-domain size check, and iterative convergence tolerances are actually documented — not asserted without evidence.
- For experimental studies: verify complete Type A + Type B uncertainty budget, instrument calibration dates, repeated independent builds/runs (not repeated readings on a single glitchy trace), and separation of calibration runs from validation runs.
- For control/signal studies: check actuator saturation, noise amplification, causal vs. non-causal filtering, and robustness under plant uncertainty.

## 3. Structured Report
Save a referee report under `reviews/` grouping findings as **Blocking Physical/Method Error**, **Major Verification/Uncertainty Gap**, **Minor Technical Issue**, and **Presentation / Figures**, citing exact equations, figures, tables, and the minimal check or additional run required to resolve each item.
