---
name: physical-modeling-and-control-diagnostics
description: Diagnostic checklist for dynamical systems, state-space/control design, stability margins, observability/controllability, sensor noise amplification, actuator saturation, and signal/spectral processing.
domain: physics-and-engineering
phase: full_analysis
rigidity: hybrid
---

# Physical Modeling and Control Diagnostics

Use this workflow for robotics, control theory, signal processing, electrical/mechanical systems, and dynamical modeling studies.

## 1. Plant Model and Structural Properties
- Document linearization operating point, model reduction assumptions, neglected high-frequency dynamics/delays, and parameter uncertainty bounds.
- Verify **controllability**, **observability**, minimum-phase vs. non-minimum-phase zeros, and internal stability (eigenvalues / poles, Lyapunov or LaSalle argument for nonlinear systems) before comparing controller performance.
- Separate **plant-model mismatch** tests from nominal simulation results (sweep mass, inertia, friction, delay, and stiffness across realistic tolerance intervals).

## 2. Control Robustness and Signal Hygiene
- Report stability **margins** (gain margin, phase margin, disk/vector margin, sensitivity peaks `‖S‖_∞`, `‖T‖_∞`) alongside time-domain metrics (rise time, settling time, overshoot, steady-state error, RMS tracking error).
- Check **actuator limits** (saturation, slew rate, quantization, control effort `∫ u^2 dt`), time delays, sampling/discretization jitter, and anti-windup behavior — never claim superiority by ignoring unbounded control inputs.
- For spectral and filter analysis, specify window function, segment length, overlap, detrending, zero-phase vs. causal delay, and Nyquist / aliasing checks cleanly.
