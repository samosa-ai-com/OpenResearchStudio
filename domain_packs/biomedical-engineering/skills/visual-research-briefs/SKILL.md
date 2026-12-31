---
name: visual-research-briefs
description: Create self-contained interactive HTML or rich scientific Markdown visual briefs (Mermaid, KaTeX, callouts, embedded figures) so humans can rapidly understand literature reviews, protocols, results, and gate review packets.
domain: biomedical-engineering
phase: lit_review
rigidity: flexible
---

# Visual Research Briefs

Use visual briefs whenever a human needs to understand, compare, or sign off on complex research work — without inventing any new MCP tools.

## 1. When to Create a Visual Brief
- Completing a **literature review or gap synthesis** (before Gate 1).
- Presenting **study/protocol design, hypotheses, or dataset feasibility** (before Gate 2).
- Explaining **methodology pipelines, ablation results, failure modes, or tradeoffs** (before Gate 3).
- Summarizing **journal selection criteria** (before Gate 4) or **peer-review rebuttals & pre-submission readiness** (before Gate 5).
- Answering any complex analytical question where a diagram, matrix, or interactive comparison is clearer than prose.

## 2. Two Supported Formats (Pick the Best Fit)

### Format A — Interactive Offline HTML (`briefs/<topic>.html`)
Best for sortable matrices, tabbed walkthroughs, PRISMA funnels, interactive metric explorers, and SVG diagrams.
- **Strictly offline / self-contained:** inline `<style>`, inline `<svg>`, and inline `<script>` only.
- **NO external network URLs:** Studio enforces `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;`. External CDN scripts, Google Fonts, or remote images will be blocked.
- Support both light and dark modes with `@media (prefers-color-scheme: dark)` CSS variables, clean system typography, and generous spacing.
- Keep data honest: never fabricate metrics, citations, or placeholder p-values. Never embed `restricted-phi` rows.

### Format B — Rich Scientific Markdown (`briefs/<topic>.md`)
Best for narrative syntheses that mix equations, diagrams, and existing project plots.
- Use ` ```mermaid ` fences for PRISMA flows, study pipelines, DAGs, and architecture diagrams.
- Use `$...$` inline and `$$...$$` display math (rendered with KaTeX).
- Use GitHub-style callouts: `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`.
- Embed project plots with relative paths such as `![ROC Comparison](../figures/roc_curve.png)` (resolved safely via Studio's `file-raw` endpoint).

## 3. Delivery Workflow (Zero Extra Tools)
1. Write the brief using `studio__write_project_file(project_id, "briefs/<topic>.html" | "briefs/<topic>.md", content)`.
2. When pausing for a human gate, pass `brief_path="briefs/<topic>.html"` (or `.md`) to `studio__request_gate_review` — Studio attaches it inline right above **Approve / Revise / Reject**.
3. Share the clickable deep link `/projects/<slug>/files?path=briefs/<topic>.html` in chat so the user can jump straight to the rendered visual and leave anchored comments.
