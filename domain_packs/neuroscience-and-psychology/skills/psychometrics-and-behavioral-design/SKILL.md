---
name: psychometrics-and-behavioral-design
description: Behavioral, cognitive, and psychology study protocol covering construct validity, reliability (alpha/omega/ICC), counterbalancing, order effects, preregistration, and sample-size/SESOI justification.
domain: neuroscience-and-psychology
phase: study_and_protocol_design
rigidity: rigid
---

# Psychometrics & Behavioral Study Design

Complete this protocol before launching behavioral tasks, questionnaires, or human cognitive experiments.

## 1. Measurement Validity and Reliability
- Document exact instrument versions, scoring keys, reverse-coded items, language adaptations, and prior validation evidence for every questionnaire or cognitive task.
- Pre-specify internal consistency (`McDonald's ω`, Cronbach's `α` with CIs), test-retest reliability (`ICC`), and factor-structure / measurement-invariance checks when comparing groups.
- Define attention checks, outlier/reaction-time trimming rules, and participant exclusion thresholds **before** data collection in `protocol/preregistration.md`.

## 2. Experimental Control and Power
- Counterbalance stimulus order, condition sequence, response-hand mapping, and block structure to prevent fatigue, practice, and carryover confounds.
- Justify sample size with power for the **smallest effect size of interest (SESOI)** and account for repeated-measures clustering (crossed subject × item random effects in mixed models).
- Include IRB/ethics approval, informed consent procedures, compensation details, and debriefing plans.
