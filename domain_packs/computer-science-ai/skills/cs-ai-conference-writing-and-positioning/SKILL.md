---
name: cs-ai-conference-writing-and-positioning
description: Writing standards for top CS/AI conferences and journals covering crisp contribution bullets, problem-framing, related-work positioning, NeurIPS/ICML/ICLR page-budget discipline, and limitation honesty.
domain: computer-science-ai
phase: drafting
rigidity: hybrid
---

# CS & AI Conference Writing and Positioning

Follow these conventions when drafting manuscripts for NeurIPS, ICML, ICLR, CVPR, JMLR, IEEE TPAMI, or ACM surveys.

## 1. Opening and Contribution Precision
- Use the first page to establish: (a) the exact bottleneck or open problem, (b) why strong existing methods fall short under specific conditions, (c) the core insight behind your approach, and (d) 3–4 crisp, falsifiable **contribution bullets** backed by exact section/table/theorem references.
- Avoid hype, vague novelty claims, and undefined buzzwords; distinguish empirical findings, theoretical guarantees, and engineering artifacts cleanly.

## 2. Related Work and Figures
- Organize **Related Work** conceptually around technical axes (not a flat chronological laundry list) and explicitly contrast closest prior work in a compact comparison matrix when space permits.
- Design a self-contained **Figure 1** overview diagram summarizing the mechanism, assumption, or headline empirical trade-off with legible fonts at single-column/two-column print width.
- Format Results tables with bold best / underlined second-best strictly verified against computed full-precision outputs, variance (`± std` or CI), arrows (`↑`/`↓`) marking metric direction, and footnotes noting any literature-copied numbers or distinct compute budgets.

## 3. Mandatory Sections and Ethics/Reproducibility
- Include dedicated **Limitations** (concrete failure regimes, assumptions, compute costs, and out-of-scope scenarios), **Broader Impact / Ethics** (where requested by the venue), and **Reproducibility Statement** pointing to code, configs, seeds, and checklist items.
- Respect double-blind anonymization rules strictly: strip author names, institutional URLs, grant numbers, self-identifying git paths, and acknowledgments during review submissions.
