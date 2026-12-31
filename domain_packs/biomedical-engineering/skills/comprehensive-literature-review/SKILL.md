---
name: comprehensive-literature-review
description: Enforces deep, multi-angle, full-text-first literature reviews screening 50-100+ unique candidate papers with PRISMA-style search logs, backward/forward citation snowballing, paywall queue management, and parallel sub-agent delegation before Gate 1.
domain: general
phase: lit_review
rigidity: rigid
---

# Comprehensive Literature Review Protocol

A single narrow search query with 8 results misses foundational work, recent state of the art, competing baselines, and contradictory or negative findings. Follow this structured, auditable protocol before proposing research directions or requesting Gate 1.

## 1. Multi-Angle Search Strategy (Breadth Before Selection)

Design **at least 5 distinct query angles** before calling `studio__search_literature`:
1. **Core phenomenon & synonyms** (clinical, engineering, MeSH, and colloquial terms; abbreviations spelled out).
2. **Methods & architectures** (classical baselines, current state-of-the-art families, domain-standard transforms).
3. **Datasets & benchmarks** (open cohorts, challenge datasets, validation standards — pair with `studio__mine_literature_datasets`).
4. **Foundational classics** (`sort="citations"`, open year range) that established the task, metric, or clinical framing.
5. **Recent frontier & negative evidence** (`year_from` covering the last 3-5 years, plus queries containing terms such as `failure`, `limitation`, `reproducibility`, `bias`, `leakage`, `external validation`, or `negative`).

Run **paginated, multi-source sweeps** using `studio__search_literature`:
- Set `limit_per_source >= 20` (up to `50-100` where supported) across `openalex`, `europe_pmc`, `arxiv`, and `crossref` (plus `semantic_scholar` when configured).
- Sweep `page=1, 2, ...` while `source_stats[src].has_more` is true and results remain on-topic.
- Run both `sort="relevance"` and `sort="citations"` sweeps, plus targeted `year_from` / `year_to` windows so recent preprints do not drown out seminal papers or vice versa.
- Record **every** query string, source, filter, date, total hits, and returned count in `literature/search_log.md`.

## 2. Citation Snowballing

From the top 8-12 anchor papers identified in initial sweeps:
- **Backward snowballing:** inspect their reference lists (via full text, Crossref, OpenAlex, or Semantic Scholar) to capture seminal datasets, definitions, and classical baselines.
- **Forward snowballing:** search papers citing those anchors (via OpenAlex or Semantic Scholar) to capture replications, critiques, errata, and improved benchmarks.
- Check retraction flags (`is_retracted`) and exclude or explicitly document retracted items. Never cite a retracted paper as supporting evidence.

## 3. Screening Volume & PRISMA-Style Funnel

Before finalizing `literature/gap_map.md` or requesting Gate 1:
- Aim to gather and screen **at least 50-100+ unique deduplicated candidate papers** (fewer only when a genuinely niche topic exhausts the databases — document the exact database hit counts proving exhaustion in `literature/search_log.md`).
- Cover all four evidence buckets:
  1. Foundational classics and standard protocols/guidelines.
  2. Recent state-of-the-art methods (last 2-3 years).
  3. Competing baselines and benchmark evaluations (record exact metrics, splits, and cohort sizes).
  4. Negative, null, replication-failure, or contradictory findings.
- Maintain a **PRISMA-style screening funnel** in `literature/search_log.md`:
  - Records identified per database/query and total before deduplication
  - Duplicates removed (DOI, PMID, arXiv ID, normalized title)
  - Title/abstract screened and excluded count with primary reason codes (`out_of_scope`, `wrong_modality`, `non_empirical`, `retracted`, `abstract_only_insufficient`, etc.)
  - Full-text assessed (OA PDF fetched vs. paywalled queued vs. human uploaded)
  - Final included papers categorized by purpose (`core-cited`, `protocol-advisory`, `background`, `excluded`)
- Save screened papers via `studio__save_paper` so `manuscript/references.bib` stays synchronized with verified metadata.

## 4. Full-Text First (Zero Abstract-Only Guessing)

Abstracts routinely omit leakage risks, preprocessing details, exact cohort exclusions, split strategies, hyperparameters, confidence intervals, and secondary failures.
- Check `has_fulltext` and `fulltext_chars` in `studio__query_literature_cache`.
- For every **`core-cited`** and **`protocol-advisory`** paper with stored full text, read the extracted text using `studio__query_literature_cache(..., include_fulltext=True, fulltext_offset=..., fulltext_max_chars=12000)` before quoting methods, sample sizes, hyperparameters, or metrics.
- For open-access PDFs that have not yet been fetched, request fetching or download through Studio's OA workflow so text is indexed.
- For **paywalled core papers** needing full text or supplements:
  - Call `studio__queue_paywalled_papers` with DOI, title, authors, publisher URL, priority, and a concise rationale stating *which* methods or claims need full-text verification.
  - Also call `studio__request_human_action(kind='paper_or_pdf')` for urgent blocking papers and share the returned `action_url` so the user can upload them in one click.
  - Never infer unreported methods, parameter values, split rules, or numeric results from an abstract alone — explicitly mark missing details as `[abstract-only: full text needed]`.
- Keep the queue tidy: once a paper is uploaded, superseded, or deemed unnecessary after screening, clear it with `studio__resolve_paywalled_papers` (status `resolved` or `skipped` with a brief note).

## 5. Parallel Sub-Agent Delegation

When the active harness supports parallel sub-agents (and no PHI is involved):
- Assign **independent query angles** (e.g., clinical framing, DSP/ML methods, benchmark datasets, negative/contradictory studies) to separate read-only sub-agents to run sweeps in parallel.
- Batch **title/abstract screening** across disjoint slices of candidate papers (e.g., 25-40 papers per sub-agent), returning structured JSON/Markdown tables (`title`, `doi`, `decision`, `reason`, `bucket`, `fulltext_needed`).
- **Serialize all workspace writes** (`literature/search_log.md`, `literature/gap_map.md`, `studio__save_paper`) through the lead coordinator so git commits, citation keys, and queue entries never collide.

## 6. Required Outputs Before Gate 1

1. `literature/search_log.md` — all query strings, filters, pagination counts, snowball seeds, PRISMA funnel counts, and screening criteria.
2. `literature/gap_map.md` — evidence synthesis matrix linking every gap, baseline metric, and contested claim to verified citation keys from `studio__query_literature_cache`, explicitly flagging any unverified citations, unsupported numbers, or pending full-text reads.
3. Open `paywall_queue` entries either resolved (`studio__resolve_paywalled_papers`) or explicitly summarized in the Gate 1 brief with why remaining items are deferred or awaited.
