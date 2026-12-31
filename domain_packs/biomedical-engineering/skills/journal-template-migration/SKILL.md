---
name: journal-template-migration
description: Migrates an existing scientific manuscript cleanly from one target journal template to another (e.g., IEEE LaTeX to Word/Nature/Annals) while preserving all verified numbers, citations, and locked claims.
domain: general
phase: journal_match
rigidity: rigid
---

# Journal-to-Journal Template Migration Procedure

## 1. Pre-Migration Lock
- Snapshot the existing `manuscript/` directory (git commit) before touching any file.
- Verify the target template exists in `manuscript/template/`. If missing and unavailable automatically, add it to the **Template Request Queue** (`queue_journal_template`) with the official publisher URL and ask the user to upload it.

## 2. Content & Rule Mapping (Zero Silent Loss)
Build a migration checklist mapping Source Venue → Target Venue:
- **Document format:** LaTeX (`.tex`/`.cls`/`.bst`) ↔ Word (`.docx`) / Typst.
- **Section order & headings:** e.g., IEEE `Introduction / Methods / Results / Discussion / Conclusion` vs. structured medical formats.
- **Abstract:** Structured vs. unstructured + exact word cap.
- **Citation style:** IEEE numbered ↔ Vancouver ↔ APA ↔ Nature superscript; verify all `.bib` entries & DOIs transfer cleanly.
- **Reporting checklist & required statements:** Update checklist (`TRIPOD+AI`, `STROBE`, `ARRIVE`, `CONSORT-AI`, etc.), ethics, data/code availability, COI, and ICMJE AI-use disclosure.
- **Figures & Supplementary:** Adapt single-column vs. double-column widths, DPI, captions, and supplemental cross-references.

## 3. Mandatory Post-Migration Verification
- Re-run **`citation_verifier.py`**, **`numeric_diff.py`**, **`style_lint.py`**, and **`phi_scanner.py`**.
- Log the switch via `propose_study_pivot(revision_type="journal_migration")` and **re-open Gate 4** for human sign-off.
- Emit a *Still to change* diff summary for any manual layout/figure tweaks needed.
