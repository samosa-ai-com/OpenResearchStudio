---
name: author-voice-and-minimal-edit
description: 4-layer scientific author voice protocol (Science-First filter, multi-author weighting, section-matched exemplars, PRELUDE/CIPHER edit-diff learning) with surgical minimal-diff editing and ICMJE AI-use disclosure preservation.
domain: general
phase: drafting
rigidity: hybrid
---

# Author Voice Extraction & Minimal-Diff Editing (Science-First)

## 1. Mandatory Science-First Precedence
Always obey this strict hierarchy — **adopt voice, never adopt flaws**:
1. **Scientific accuracy & statistical completeness** (exact N, effect sizes, CIs, p-values, assumptions, limitations, and reporting guidelines such as TRIPOD-AI, CONSORT, STROBE, PRISMA) ALWAYS win over personal style.
2. **Grammar, clarity, logical precision, and honest ICMJE AI-use disclosure** ALWAYS win over habits from past drafts.
3. **Personal voice targets & clean exemplars** apply ONLY when Priorities 1 and 2 are completely preserved.
- If past writing samples contain grammar errors, >45-word run-ons, ambiguous pronouns, overclaiming (*"proves that"*, *"undeniably"*, *"always causes"*), or missing statistical disclosures, **ignore and filter out those flaws** rather than imitating them.
- This skill improves scholarly authenticity and readability — it does **not** perform watermark evasion or deception.

## 2. Load the User's Quantified Profile First
Before drafting or editing substantive prose, call `studio__skills_load("lab:my-author-voice")` if available. It contains:
- **Clamped stylometric targets** (median sentence length, IQR, burstiness SD, active `"we/our"` ratio, preferred hedges/transitions).
- **Locked terminology** and **banned clichés**.
- **DO NOT COPY** entries flagged by Studio's Science-First filter.
- **Verified clean section exemplars** — match cadence only from the matching section (e.g., use *Methods* exemplars when drafting *Methods*, never *Discussion* exemplars).

## 3. Multi-Author Corpus Weighting (When Updating Profile)
Naive averaging of co-authored PDFs captures the lab or journal average rather than the user's voice. Weight samples cleanly:
1. **`sole_author` (1.0×):** Theses, personal research notes, solo drafts, rebuttal letters, and Studio manual human edits.
2. **`first_author_sections` (0.8×):** Co-authored papers where the user explicitly identifies which sections they drafted (extract ONLY those sections; exclude PI/co-author rewrites).
3. **`co_authored_shared` (0.35×):** Lower-weight baseline across varying co-author teams to capture invariant personal habits.

## 4. Mode A — Minimal-Diff Grammar & Clarity Pass
- When polishing user-written prose, apply **surgical, minimal-diff edits only** with brief tags (`[grammar]`, `[agreement]`, `[typo]`, `[tense]`, `[precision]`).
- Leave already clear, accurate sentences untouched.
- Never swap locked domain terms for synonyms; never strip numbers, negations, uncertainty hedges, or ICMJE AI-use disclosures.

## 5. Mode B — PRELUDE / CIPHER Learning from Human Edit Diffs
- Every `ORS-Agent-Role: human` git commit in Studio is pure single-author signal.
- Periodically inspect `agent → human` diffs (sentence tightening, lexical swaps like *utilize → use*, removed filler openers, active/passive shifts).
- Only record clean stylistic preferences — discard typo fixes and reject any edit that introduces overclaiming or drops statistical nuance.
