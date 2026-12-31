# OpenResearchStudio — Behavioral, Skills & Step-by-Step MCP Specification

> **Purpose:** Reference contract describing OpenResearchStudio's features, skills engine, stage-by-stage agent instructions, cross-harness MCP payloads, privacy guardrails, and expected failure/edge-case behaviors.

---

## 1. Feature Matrix & Core UX Behavior

### Explicitly IN v1
| Screen | Concrete Capabilities & Expected UX |
| --- | --- |
| **1. Projects & Portfolio** | Create/archive projects, select `deliverable_type` (`paper` active in v1; `thesis`/`grant`/`irb_protocol` schema-ready), see phase pill, pending gate badge, data-tier badge (`public` / `deidentified` / `restricted-phi`), open-comment counter, human-owned vs. AI-owned task counts |
| **2. Data Organizer (Drag & Drop)** | Drop files/folders/ZIPs; drag dataset cards **across projects** without duplicating multi-GB files; choose `managed` copy vs. read-only `linked` symlink per item (path-traversal validated via `path_security.py`); assign privacy tier; preview CSV/Parquet heads, EDF header metadata, and video stills; inspect **Feasibility Report Cards** & rolling `collection_batches` QC history |
| **3. Files & Artifact Viewer/Editor** | Tree browser; inline editor (Markdown with `[[wiki-links]]`, YAML, Python/R, LaTeX, BibTeX); rich viewers (PDF, PNG/SVG figures, sortable CSV, JSON diff, video stills); **Universal Anchored Comments** on *every* file type (line/char range for text/code/LaTeX, page+box for PDF, `(x%, y%, w%, h%)` pin for images/figures, `(row, col)` for CSV/tables, timestamp/key for videos/datasets) stored in SQLite and pinned to file SHA-256; 1-click **Open in VS Code / Jupyter** |
| **4. Pipeline, Gates & Human-AI Plan** | Adaptive lifecycle timeline (showing Paused-Active collection state & Pivot branches); Gate 1–5 artifact review panel with **HMAC-signed** Approve / Reject / Request-Revision buttons; **Human-vs-AI Responsibility Matrix** (`human` / `ai` / `joint` checklist); revertible per-agent git commit diff viewer |
| **5. Literature & Shared PDF Library** | Deduplicated global PDF/XML store (`<DATA_ROOT>/library/papers/<sha256[:2]>/<sha256>.pdf`), symlinked into each project's `literature/pdfs/` with zero duplicate disk usage; tag each paper's `purpose` (`core-cited` / `protocol-advisory` / `background` / `excluded`); gap/contradiction table; verified vs. unverified Crossref/PubMed/EPMC badges; Zotero sync status |
| **6. Journal & Submission Readiness** | Curated **12 domain packs (69 journals, 33 reporting checklists)** YAML matcher; author-guideline rules; interactive checklists (TRIPOD+AI, STROBE, CONSORT-AI, DECIDE-AI, CLAIM, ARRIVE, PRISMA 2020, ICMJE AI-Use, and discipline-specific standards); non-LLM audit panel (`citation_verifier`, `numeric_diff`, `phi_scanner`, `style_lint`, `integrity_auditor`); 1-click **Submission Bundle Exporter** (compiled PDFs, source archive, cover letter, checklist, AI disclosure, provenance bundle JSON) |
| **7. Skills & Connectors Hub** | Domain pack switcher; searchable **security-audited** 1,311-skill index + **first-class Custom Lab Skill Studio** (incl. **Author Voice / Writing-Style Profile** + Minimal-Diff Editing rule); upstream MCP CRUD + live health + write-only encrypted API-key vault; giant-MCP proxy toggle; optional **Samosa AI AIR** ZDR & HIPAA-BAA endpoint presets (zero lock-in) |
| **8. MCP Access & Audit Log** | Create/rotate/revoke role tokens (`lead-researcher`, `reviewer`, `advisory-qa`, `data-curator`); copy snippets (Claude Code, Claude Desktop, Codex CLI, Cursor, OpenCode, `curl`); live SSE audit stream with redacted args; SHA-256 provenance snapshots; host hardware/resource monitor; automatic session handoff & tracking ledger (`HANDOFF.md`, `DECISIONS.md`, `REVISION_LOG.md`) |

### Cross-Cutting Pillars
- **Per-Skill Security & Safety Audit:** Before indexing bundled skills, every `SKILL.md` passes deterministic static security checks for prompt injection, hidden shell/exfiltration commands, destructive operations, or unsafe fabrication directives. Flagged skills are quarantined or annotated.
- **Author Voice Extraction & Minimal-Diff Editing:** User-supplied past papers/writing samples build `<DATA_ROOT>/author_voice_profile.md` (cadence, hedging, terminology, preferred transitions, banned AI-clichés), with continuous auto-learning from human edits. When asked for grammar/clarity edits on human text, agents MUST apply **surgical, minimal-diff edits** preserving the author's wording instead of flattening into generic AI prose. *(Honesty boundary: focuses on authentic human voice preservation alongside ICMJE AI-use disclosure — no watermark-evasion tooling.)*
- **Systematic Session Continuity & Handoff:** Every project auto-maintains `HANDOFF.md` (active phase, open comments, active jobs, pending human decisions), `DECISIONS.md` (signed choices + overrides), and `REVISION_LOG.md` so any harness/session resumes without re-explaining rules.

### Explicitly Out of Core Scope
- **No embedded chatbot, LLM loop, or CLI agent wrapper** inside Studio (core invariant).
- **No built-in Overleaf/CRDT clone, full IDE, or embedded JupyterLab** (use lightweight editors + 1-click handoff).
- **No automatic thesis/grant/IRB drafting UI** in core (database schema stays ready via `deliverable_type`).
- **No built-in multi-model review runner** by default (Studio ships the zero-key Review Packet + read-only `reviewer` MCP tokens for any second harness).
- **No dynamic scraping of paywalled journal sites** (ships curated YAML packs across 12 domain packs + human-editable rules).
- **No blockchain mainnet requirement** (defaults to local SQLite hash chain; optional external anchoring stays pluggable).
- **No remote SSH/Slurm/Modal job scheduler** in core (local venv/conda + optional Docker sandbox first).

---

## 2. Skills Engine — How Skills Work

### 2.1 Corpus & Taxonomy (1,311 Audited Skills + Expert Personas)
Indexed into SQLite FTS5 (`skills_fts`) with metadata tags: `domain`, `phase`, `category`, `rigidity` (`rigid` | `flexible`), `source_repo`, `license`, `audit_status`.
- **Process / Methodology Skills (`rigid`, 16 skills from `science-superpowers`):** `using-science-superpowers`, `framing-research-questions`, `establishing-feasibility-first`, `preregistering-analysis`, `executing-analysis`, `investigating-anomalous-results`, `verifying-results-before-claiming`, `requesting-red-team-review`, `receiving-critical-review`, `reporting-and-archiving-findings`, etc.
- **Domain / Analysis Skills (`flexible`, 177 skills from `scientific-agent-skills` + 605 from `medical-research-skills`):** e.g., `neurokit2`, `shap`, `statsmodels`, `statistical-power`, `sample-size-power-calculator`, `pytorch-lightning`, `scikit-bio`, `systematic-review-screener`, `irb-application-assistant`, `fda-guideline-search`.
- **Writing, Review & Submission Skills (`hybrid`, `WenyuChiou/academic-writing-skills` + `claude-scientific-writer` + `medical-research-skills` + `pfc-scientific-research-agent`):** evidence-locked drafting, `.docx` Track Changes, `journal-matchmaker`, `style-journal-rewrite`, `cover-letter-drafter`, `rebuttal-letter-strategist`, `blind-review-sanitizer`.
- **Expert Reviewer Personas (503 `AGENTS.md` profiles from `scientific-agents`):** loaded when generating 3-reviewer peer-review packets or domain critiques.

### 2.2 Four-Level Instruction Priority Ladder
1. **Human partner's explicit instructions & signed Gate decisions** *(highest priority — human can override any workflow skill, recorded in audit log; **cannot** bypass hard `restricted-phi` security or `execution_boundary.yaml` host safety without explicit UI unlock).*
2. **Rigid methodology skills** (`preregistering-analysis`, `investigating-anomalous-results`, `verifying-results-before-claiming`) — must be followed verbatim when active.
3. **Flexible domain / execution skills** (library APIs, plotting, journal style guides) — adapted to study context.
4. **Default model/harness behavior** *(lowest priority).*

### 2.3 Process-First Rule & Feasibility Opt-In
- Before peeking at confirmatory data or jumping into code, the agent checks `skills_recommend(project_id, phase)`.
- **Process skills fire before execution skills** (e.g., `framing-research-questions` before data exploration; `investigating-anomalous-results` before "fixing" a surprising metric).
- `establishing-feasibility-first` is **explicitly human-opt-in** (never entered silently to bypass pre-registration).

### 2.4 Three-Tool Progressive Disclosure (Zero Context Bloat)
1. `skills_recommend(project_id, phase)` → returns top 3–5 ranked skill IDs + 1-line rationale + `rigidity` tag.
2. `skills_search(query, domain?, phase?, category?)` → SQLite FTS5 search, returns top 10 compact stubs.
3. `skills_load(skill_id, section?, max_chars=8000)` → reads only the requested `SKILL.md` (or one heading section) with strict path-traversal protection.

### 2.5 Custom Lab / User Skill Overlays, Deduplication & Giant-MCP Proxy
- **Deduplication & Merging:** Hash + semantic/name-cluster check across the bundled skill library (1,311 canonical skills total across 12 domain packs and 7 MIT-licensed skill packs) so agents do not receive conflicting instructions or waste FTS5 slots.
- **Precedence order for skills:** `<project>/skills/` (highest) → `<DATA_ROOT>/custom_skills/` → built-in audited canonical packs (lowest). Overlays are tagged `origin: lab_overlay` and isolated from universal scientific integrity gates.
- **Giant-MCP Script-Proxy Guard:** Any upstream MCP exposing **`> 25` tools** (configurable per server; e.g., `ToolUniverse`) defaults to **script-proxy mode** (agent searches tool definitions and executes bounded calls rather than injecting hundreds of schemas into context). Users can switch individual servers to `direct` if using a small toolset.
- **Interactive Visual Artifacts & Presentations:** Sandboxed `<iframe sandbox="allow-scripts">` HTML/SVG preview tab in Files & Comments for offline visual research briefs.

---

## 3. Stages 0–2 + Gate 1 — Exact Instructions & Expected Behavior

### Stage 0: `init` (Project Setup & Human-AI Split)
- **Entry:** New project created in UI or via `init_project_config`.
- **Auto-Recommended Skills:** `using-science-superpowers`, `framing-research-questions`.
- **Allowed Mutating Tools:** `init_project_config`, `update_human_ai_matrix`, `write_project_file` (notes/framing only).
- **Agent MUST:**
  1. Read `project_overview` and `get_host_resources` (CPU/RAM/VRAM/disk/envs).
  2. Ask clarifying questions about the scientific objective, deliverable type (`paper` now), target population/modality, available custom data, physical/hardware constraints, and timeline.
  3. Build the initial **Human-vs-AI Responsibility Matrix** (`update_human_ai_matrix`): explicitly tag physical experiments, patient recruitment, IRB/consent, device recording, and wet-lab tasks as `human`-owned; tag lit review, software pipelines, QC scripts, stats, and drafting as `ai`-owned; tag protocol trade-offs and interpretation as `joint`.
  4. Recommend a domain pack + Tier-1 connectors + data privacy tier (`public` / `deidentified` / `restricted-phi`).
- **Expected Artifacts:** `project.yaml`, `AGENTS.md`, `protocol/human_ai_matrix.json`, `notes/00_brief.md`.
- **Forbidden:** Downloading large datasets or running heavy modeling before checking `get_host_resources` (if local disk/RAM/VRAM is tight, ask the human whether to downsample, switch mounts, or use a user-provided SSH GPU host), or claiming feasibility before framing is approved.

### Stage 1: `lit_review` (Multi-Source Literature Review & Shared Library)
- **Entry:** Project initialized (`human_ai_matrix` drafted).
- **Auto-Recommended Skills:** `literature-review`, `systematic-review-screener`.
- **Allowed Mutating Tools:** `save_literature_corpus`, `queue_paywalled_papers`, `write_project_file` (`literature/`, `notes/`), Tier-1 search MCPs (`openalex` backbone + `pubmed`/EPMC + `biorxiv`/`medrxiv` + `arxiv` + `semantic_scholar` + `crossref` + `unpaywall` OA resolver + optional `zotero`/`CORE`).
- **Agent MUST:**
  1. Search across **≥ 2 independent databases** (using **OpenAlex** 270M+ works as the cross-disciplinary backbone, paired with **PubMed/Europe PMC** for biomedical/MeSH, **bioRxiv/medRxiv/arXiv** for preprints, **Semantic Scholar** for citation influence, **Crossref** for canonical DOI verification, and **Unpaywall** for legal OA PDF resolution).
  2. Deduplicate by DOI/PMID/arXiv ID; store open-access PDFs/XMLs into the **global SHA-256 deduplicated library** (`<DATA_ROOT>/library/papers/`) and symlink into `literature/pdfs/`.
  3. **Paywalled Papers Queue (Zero Bypassing):** When a high-relevance paper has no legal OA full text (only abstract available), call `queue_paywalled_papers` with DOI, publisher URL, abstract, and rationale. Studio UI groups them into **"Open Next Batch (5–10 tabs)"** for manual institutional download; dropping downloaded PDFs onto the queue auto-matches by DOI/title, deduplicates into the global library, and marks `resolved`.
  4. Tag every entry with `purpose` (`core-cited` | `background` | `excluded`) and record exact verification source (Crossref/PubMed/EPMC JSON).
  5. Synthesize consensus, contradictions, sample sizes, evaluation metrics, failure modes, and methodological gaps.
- **Expected Artifacts:** `literature/corpus.json`, `literature/pdfs/*` (symlinks), `literature/paywall_queue.json`, `literature/verified_*.json`, `literature/lit_review.md`.
- **Forbidden:** Citing papers from memory without live API verification; bypassing paywalls or scraping gated publishers; opening >10 browser tabs at once; creating duplicate PDF copies across projects; mixing unverified web blog posts into `core-cited`.

### Stage 2: `gap_hypothesis` → **`Gate 1 (Direction Approval)`**
- **Entry:** `literature/lit_review.md` saved.
- **Auto-Recommended Skills:** `framing-research-questions`, `aim-and-hypothesis-designer`.
- **Allowed Mutating Tools:** `save_gap_hypothesis`, `request_gate_review(gate="gate_1_direction")`, `write_project_file` (`literature/`, `protocol/`).
- **Agent MUST:**
  1. Produce ranked research gaps (novelty, clinical/scientific impact, feasibility under **actual human + host constraints**).
  2. For the top gap(s), write testable primary + alternate hypotheses with **explicit falsifiability criteria**, required data/sample size, confounding risks, and a "what would make us pivot" trigger.
  3. Submit **Gate 1** via `request_gate_review` and **STOP**.
- **Expected Artifacts:** Artifact A (`literature/gap_map.md`) + Artifact B (`protocol/hypotheses.md`).
- **Human Gate 1 Exit Criteria:** User clicks **Approve** (HMAC-signed) in Studio UI on one chosen hypothesis/direction (or Rejects / Requests Revision with anchored comments).
- **Forbidden:** Starting dataset download, writing analysis code, or skipping straight to Stage 3–5 before Gate 1 is signed.

---

## 4. Stages 3–4 + Gate 2 — Protocol Advisory, Data & Paused-Active Collection

### Stage 3: `study_and_protocol_design` (Hardware / Acquisition Advisory — Separate from Main Lit Review!)
- **Entry:** Gate 1 HMAC-signed.
- **Auto-Recommended Skills:** `sample-size-power-calculator`, `statistical-power`, `irb-application-assistant` (when human subjects involved), `preregistering-analysis`.
- **Allowed Mutating Tools:** `save_protocol_and_checklist`, `update_human_ai_matrix`, `write_project_file` (`protocol/`, `notes/`), search MCPs (including `protocols.io` / vendor docs / literature).
- **Agent MUST:**
  1. Explicitly check whether the study uses **existing public/custom datasets** (`4a`), **new human-collected physical/hardware data** (`4b`), or **both (hybrid)**.
  2. When new data collection or hardware is involved, run **dedicated protocol/hardware advisory research** — searching literature & device manuals on sampling rates, electrode/camera placement, task paradigms, sync triggers, artifact avoidance, blinding, and calibration — tagging those sources as `purpose: protocol-advisory` so they **do not pollute** the manuscript's `core-cited` bibliography!
  3. Reason transparently with the human about trade-offs (e.g., *"With device X at 250 Hz, frequency band Y is fine, but watch for Z aliasing; here is why protocol A beats B"*).
  4. Generate practical, printable **human checklists, SOPs, CRFs/REDCap field dictionaries, and pre-registration draft** (`protocol/preregistration.md`).
- **Expected Artifacts:** `protocol/sop_and_hardware_guide.md`, `protocol/human_collection_checklist.md`, `protocol/preregistration.md` (draft), `protocol/power_analysis.md`.
- **Forbidden:** Assuming software can execute physical/wet-lab/clinical steps; silently choosing hardware configs without citing rationale; skipping power/sample-size feasibility check.

### Stage 4a (`data_discovery`) & Stage 4b (`live_data_collection` — Paused-Active Human Loop) → **`Gate 2 (Data & Preregistration)`**
- **Entry:** Stage 3 SOP/data plan drafted.
- **Auto-Recommended Skills:** `establishing-feasibility-first` (only if human opts in!), `preregistering-analysis`, `investigating-anomalous-results`.
- **Allowed Mutating Tools:** `stage_dataset_metadata`, `log_collection_batch_qc`, `save_pilot_report_card`, `propose_study_pivot`, `request_gate_review(gate="gate_2_data_prereg")`, `write_project_file` (`protocol/`, `src/pilot_*`).
- **Agent MUST (Branch 4a — Public/Existing Data):**
  1. Discover candidates across PhysioNet, OpenNeuro, Zenodo, Hugging Face, OpenML, Figshare, Dryad, OSF, UCI, and ClinicalTrials.gov (`data_grading`).
  2. Check dataset download size against `get_host_resources` free disk **before downloading**.
  3. Run a bounded dry-run pilot (e.g., 50 rows / small subset), check missingness, schema fit, label integrity, patient-level leakage risks (`GroupKFold` / `LOSO` requirement), and privacy tier (`phi_scanner`).
- **Agent MUST (Branch 4b — Paused-Active Human Data Collection):**
  1. Enter **`PAUSED_AWAITING_HUMAN_DATA`** status — clearly display human checklist progress & expected next batch in UI and `AGENTS.md` (zero nagging loops or fabricated data!).
  2. On **every new daily/weekly batch** the human drops in via Drag-and-Drop (or `log_collection_batch_qc`), automatically run **rolling QC + incremental pilot check**: file integrity, channel/frame completeness, missingness, SNR/artifact rate, class balance, inter-rater drift, and protocol compliance.
  3. When QC flags an issue, research/cite practical adjustments (*"3 of 5 recordings show 60 Hz notch leakage / clipped amplitude; adjust electrode prep or camera exposure per Ref X"*) and wait for human decision before editing SOP (`protocol_revisions`).
- **Human Gate 2 Exit Criteria:** Lightweight multi-perspective pre-gate check (Data Integrity + Stats/Leakage + Domain/SOP) passes, then human signs (HMAC) **Artifact C** (`protocol/pilot_report_card.json`) + **locked** `protocol/preregistration.md` (primary endpoint, splits, exclusion rules, statistical tests, multiple-comparison correction, backup plan).
- **Forbidden:** Writing raw dataset files directly into `data/` (**Data Write-Lock** — every dataset must come from a verified external URL/DOI + checksum or an HMAC-signed human upload); peeking at held-out/confirmatory splits during pilot tuning; faking synthetic data to bypass `PAUSED_AWAITING_HUMAN_DATA`; locking Gate 2 with unresolved `restricted-phi` leaks.

---

## 5. Stages 5–6 + Gates 3–4 — Analysis, Safety, Pivots & Journal Match

### Stage 5: `full_analysis` → **`Gate 3 (Analysis & Claims Lock)`**
- **Entry:** Gate 2 HMAC-signed (`preregistration.md` locked).
- **Auto-Recommended Skills:** `executing-analysis`, `investigating-anomalous-results`, `verifying-results-before-claiming`, **curated prescriptive procedure skills** (`domain_packs/biomedical-engineering/skills/`: `biomed-stats-decision-tree`, `leakage-free-ml-training`, `biosignal-and-kinematics-dsp`), plus audited MIT domain skills (`neurokit2`, `statsmodels`, `shap`, `matplotlib`, `pytorch-lightning`).
- **Allowed Mutating Tools:** `commit_analysis_run`, `register_figure`, `propose_study_pivot`, `request_gate_review(gate="gate_3_analysis_lock")`, `write_project_file` (`src/`, `results/`, `figures/`, `notes/`).
- **Agent MUST:**
  1. Call `get_host_resources` and confirm RAM/VRAM/disk budget before running heavy training/DSP jobs.
  2. Obey `execution_boundary.yaml`: write/delete **only** inside `<project>/` or `<project>/scratch/`; never alter global/system/shared conda envs without explicit human approval.
  3. Log every run via `commit_analysis_run` (git commit SHA, script, parameters, random seed, env snapshot, dataset SHA-256, wall time, outputs).
  4. Never overwrite historical run artifacts — write new versioned run folders (`results/run_002/`).
  5. When results look anomalous, **stop and run `investigating-anomalous-results`** before re-running or silently dropping outliers.
  6. Generate publication-quality vector+raster figures (`PDF`/`SVG` + 300–600 DPI `PNG`) registered in `figures/figure_registry.json` with exact generating script + source CSV links.
  7. Pass **`integrity_auditor.py`** (static + runtime scan for synthetic/mock generators like `np.random` / `make_classification`, hardcoded metric dicts, train-test patient-ID leakage, silent row/outlier dropping, and git/dataset hash mismatch), **`numeric_diff.py`**, and a lightweight **multi-perspective pre-gate review** (Methodology/Stats, Forensic Code/Data, Clinical/Domain) + `verifying-results-before-claiming` before requesting **Gate 3**.
- **Human Gate 3 Exit Criteria:** Human inspects figures/tables/results (leaving anchored pins directly on figures if anything needs fixing!) and HMAC-signs **Locked Claims & Primary Results**.
- **Forbidden:** Writing raw dataset files into `data/`; post-hoc switching of primary endpoints without calling `propose_study_pivot` (logged deviation!); deleting outside scratch; reporting numbers not backed by a registered `results/` artifact.

### First-Class Mid-Study Pivot / Redesign (`propose_study_pivot`, Callable From Any Stage)
- Triggers whenever recruitment stalls, hardware breaks, pilot QC fails, hypotheses collapse, or logistics change.
- **Agent MUST:**
  1. Preserve 100% of prior history (git commit + `protocol_revisions` entry).
  2. Present **2–3 concrete redesign options** (e.g., narrow claim to pilot/methods paper, switch to public benchmark validation, adjust task/endpoint, change target venue) with trade-offs and updated power/feasibility impact.
  3. Classify impact (`Class A` semantic contract change → re-opens Gate 1/2; `Class B` method/sample change → logs deviation & updates Gate 2/3) and pause for human sign-off.

### Stage 6: `journal_match` → **`Gate 4 (Target Venue & Guidelines)`**
- **Entry:** Gate 3 HMAC-signed.
- **Auto-Recommended Skills:** `journal-matchmaker`, `style-journal-rewrite`.
- **Allowed Mutating Tools:** `save_journal_selection`, `request_gate_review(gate="gate_4_journal")`, `write_project_file` (`protocol/`, `manuscript/`).
- **Agent MUST:**
  1. Match locked findings & study archetype against the 12 domain packs (69 curated journals across biomedical, mathematics, CS/AI, physics, life sciences, neuroscience, statistics, chemistry, climate, economics, social sciences, and humanities) + optional OpenAlex venue checks.
  2. Present top 3 journal candidates with scope fit, word/page/abstract limits, format (`IEEEtran` LaTeX vs. `.docx`), open-access notes, and required reporting checklist (TRIPOD+AI / STROBE / CONSORT-AI / DECIDE-AI / CLAIM / ARRIVE / PRISMA 2020).
  3. Pause for human selection at **Gate 4**.
- **Expected Artifacts:** `protocol/journal_selection.yaml`, initialized `manuscript/checklist_<standard>.md`, template scaffold (`IEEEtran` or `.docx` structure).
- **Target Journal Template Request Queue:** If a journal's official template (`.cls`/`.bst`/`.docx`/Overleaf zip) is not bundled and cannot be fetched automatically, queue it with the publisher URL + drag-and-drop upload slot into `manuscript/template/` (never scrape gated/paywalled portals).
- **Journal-to-Journal Migration Skill (`journal-template-migration`):** Transfers an existing manuscript between two venues (e.g., *IEEE TNSRE* double-column LaTeX → *Annals of Neurology* `.docx` or *Scientific Reports*): preserves 100% of verified numbers, `\cite{}` keys, figures, and locked claims; re-maps section structure, abstract format/word cap, citation style, checklist, figure widths/DPI, and supplementary placement; re-runs `numeric_diff.py` & `citation_verifier.py`; logs the switch in `protocol_revisions`; and re-opens **Gate 4** with a *Still to change* diff checklist.

---

## 6. Stages 7–9 + Gate 5 — Drafting, Peer Review & Submission

### Stage 7: `drafting` (Evidence-Locked Writing & `Class A/B/C` Change Control)
- **Entry:** Gate 4 HMAC-signed.
- **Auto-Recommended Skills:** `WenyuChiou/academic-writing-skills`, `claude-scientific-writer`, `style-journal-rewrite`, `author-voice-and-minimal-edit` *(and `journal-template-migration` when switching venues)*.
- **Allowed Mutating Tools:** `write_project_file` (`manuscript/`, respecting `8s` typing guard + git commits), `run_deterministic_auditors`, `reply_to_comment`, `resolve_comment`.
- **Agent MUST:**
  1. State the intended readership (1 line) and output a **Pre-Draft Alignment Blueprint** (topic sentences + `WHAT/WHY/HOW` + evidence links) for author confirmation before drafting full new sections.
  2. Follow **evidence-locked writing**: separate confirmed results (linked to `results/`), cited mechanisms (linked to `literature/verified_*.json` — **never** `protocol-advisory`-only manuals unless explicitly moved to `core-cited`), and author-locked terminology.
  3. Write in recommended non-linear order: Methods → Results → Discussion/Limitations → Conclusion → Title/Abstract/Highlights → References & Supplementary.
  4. Classify every requested edit as **Class A** (semantic/question/claim → ripples through whole chain), **Class B** (data/method/numbers → ripples through results/figures/abstract/SM), or **Class C** (metadata/authors/funding → updates submission files), and report any *Still to change* downstream items instead of silently ignoring them.
  5. Check `list_comments(status='open')` whenever revising and resolve/reply cleanly per pin.
- **Forbidden:** Inventing numbers, citations, ethics approvals, or author details; silently changing locked primary claims; polishing fluent prose over a broken evidence link.

### Stage 8: `peer_review` (Independent Multi-Agent Read-Only Panel)
- **Entry:** Draft complete + `run_deterministic_auditors` passes without blockers (or warnings documented).
- **Auto-Recommended Skills:** `requesting-red-team-review`, `receiving-critical-review`, `paper-review`, `scientific-agents` expert personas.
- **Allowed Tools:** Lead calls `prepare_review_packet` → Studio mints **3 short-lived read-only `reviewer` MCP tokens** + tailored prompts for:
  1. **Domain / Clinical Associate Editor** (clinical relevance, scope, novelty, limitations honesty, ethics/demographics).
  2. **Statistical & Methods Reviewer** (leakage, CV splits, power, multiple comparisons, signal processing math, uncertainty caveats).
  3. **Forensic Numerical, Citation & Leakage Auditor** (every number vs. `results/`, every `\cite{}` vs. Crossref/EPMC, PHI/confidential leaks, journal formatting rules).
- **Reviewer Token Isolation:** Read-only access to `manuscript/`, `results/`, `figures/`, `src/`, `literature/verified_*.json` + **exactly one write tool**: `submit_review_report(reviewer_role, verdict, findings_json)`. Mutating tools are **hidden** from `tools/list`.
- **Loop:** Lead parses findings into `reviews/roundN_response.md` (with change, evidence, manuscript effect, and remaining boundary), loops back to **Stage 7** for Major/Minor Revisions, then re-audits.

### Stage 9: **`Gate 5 (Pre-Submission Sign-Off)`** → `submission_bundle`
- **Automated Blockers (must all PASS before Gate 5 unlocks):**
  1. `citation_verifier.py` — 0 unresolved DOIs/PMIDs, 0 retracted references.
  2. `numeric_diff.py` — 0 table/claim mismatches or double-rounding drift against source `results/`.
  3. `integrity_auditor.py` — 0 synthetic/leakage/hash-drift flags in production runs.
  4. `phi_scanner.py` — 0 leaked PHI/IDs in manuscript, figures, supplement, or public export bundle.
  5. `style_lint.py` — abstract word cap, required statements (ethics, data/code availability, COI, ICMJE AI-use disclosure), clean PDF compile.
  6. 0 unresolved **high-severity** review comments or open `reviewer` blockers (`stale_anchor` pins re-checked).
- **Artifacts Generated:** `submission/` containing compiled `main.pdf` + `supplementary.pdf`, clean source archive, cover letter (`cover-letter-drafter`), filled reporting checklist, ICMJE AI-use disclosure, point-by-point response (if resubmission), and SHA-256 `provenance_bundle.json`.

---

## 7. Cross-Harness MCP Contract Templates

### 7.1 `InitializeResult.instructions` (Verbatim Draft)
```text
You are connected to OpenResearchStudio, a local-first, gate-enforced research companion.
Core rules:
1. Check project_overview and get_human_ai_plan first. Respect the human-vs-AI boundary: never simulate or fabricate physical/clinical/wet-lab data.
2. Call skills_recommend(project_id, phase) before acting on a new phase or task; load only needed skills via skills_load.
3. Follow the project's state machine. Never try to bypass GATE_REQUIRED errors — summarize the artifacts, share the review_url, and wait for human sign-off.
4. For general questions or advice, use read-only Advisory tools only — do not mutate files or advance phases unless asked.
5. Check _next_hint.open_comments_count; when the user asks about comments, call list_comments(status='open') and address each pinned location precisely.
6. Respect host safety (get_host_resources + execution_boundary.yaml): never delete outside project/scratch or alter global environments.
7. Never return or copy raw rows from restricted-phi datasets. Never invent citations, numbers, or pass/verified statuses.
```

### 7.2 Auto-Synced `<project>/AGENTS.md` Template (Updated on Every State Change)
```markdown
# OpenResearchStudio Project Contract — {{project_name}}
<!-- AUTO-GENERATED by OpenResearchStudio. Human notes go in notes/, not here. -->
- **Deliverable:** {{deliverable_type}} | **Phase:** {{current_phase}} | **Pending Gate:** {{pending_gate_or_none}}
- **Data Tiers Active:** {{data_tiers_summary}} (NEVER expose raw rows of `restricted-phi`!)
- **Open Human Comments:** {{open_comments_count}} (call `list_comments(status="open")` when asked)
- **Target Venue:** {{journal_or_unselected}} | **Checklist:** {{checklist_or_none}}
- **Host Resources:** {{cpu}} CPU | {{ram_free_gb}} GB free RAM | {{gpu_summary}} | {{disk_free_gb}} GB free disk
- **Allowed Write/Delete Roots:** `{{project_root}}/` and `{{project_root}}/scratch/` (NEVER touch global envs or files outside)
- **Human-Owned Tasks Pending:** {{human_tasks_summary}}
- **Recommended Skills Right Now:** {{top_skills_csv}}
- **Allowed Next Actions:** {{allowed_next_actions_csv}}
```

### 7.3 `execution_boundary.yaml` Template
```yaml
version: "1.0"
scope: project
approval_model: hmac_signed_gates
allowed_write_roots:
  - "{{project_root}}"
allowed_delete_roots:
  - "{{project_root}}/scratch"
host_budgets:
  max_ram_pct: 75
  max_vram_pct: 85
  min_free_disk_gb: 20
  default_run_timeout_s: 3600
prohibitions:
  - delete_outside_scratch
  - modify_global_or_shared_conda_env
  - alter_os_or_driver_config
  - fabricate_pass_or_verified_status
  - overwrite_historical_run_artifacts
  - bypass_human_gate_approval
  - egress_raw_restricted_phi_via_mcp
```

### 7.4 Standard Tool Response Envelope (`_next_hint`) & Guards
- **Every successful tool response appends:**
  ```json
  "_next_hint": {
    "current_phase": "stage_4b_live_data_collection",
    "status": "PAUSED_AWAITING_HUMAN_DATA",
    "pending_human_gate": null,
    "open_comments_count": 3,
    "recommended_skills": ["investigating-anomalous-results", "preregistering-analysis"],
    "allowed_next_actions": ["log_collection_batch_qc", "save_protocol_and_checklist", "propose_study_pivot"]
  }
  ```
- **Gate block (`GATE_REQUIRED`):** returns `gate`, `message`, `review_url`, `required_artifacts`, `missing_checks`.
- **Human-edit collision guard (`USER_EDITING_LOCK`):** if a human typed in that file within `typing_grace_ms=8000`, `write_project_file` refuses cleanly with `retry_after_ms` instead of clobbering their keystrokes.
- **Advisory Q&A Mode:** read-only tools (`project_overview`, `read_artifact`, `search_notes`, `list_datasets_metadata`, `query_literature_cache`, `get_gate_status`, `get_human_ai_plan`, `list_comments`, `get_comment_thread`, `memory_search`) are guaranteed side-effect-free for quick questions anytime.

### 7.5 Cross-Project Research Second-Brain Memory (Exposed via MCP)
- **Storage:** Readable Markdown wiki under `<DATA_ROOT>/memory/` (`lab_context/`, `lessons_learned/`, `preferences/`, `study_summaries/`) mirrored into SQLite FTS5 `memory_entries` (`scope`: `project` | `lab`, `category`, `applies_when`, `source_project`, `status`: `active` | `proposed`).
- **MCP Tools:** `memory_search(query, scope='all'|'lab'|'project', tags?)`, `memory_record(category, title, lesson, scope, applies_when, source_project?)` *(promotes to global `lab` scope as `proposed` until human approves so one project never pollutes global memory)*, `memory_forget(entry_id)`.
- **Mistake-Prevention Auto-Surfacing:** When entering a matching domain/phase, `_next_hint` surfaces relevant active lessons (e.g., *"Never pool heterogeneous acquisition batches without cross-batch calibration"*).
- **Cross-Project Privacy Firewall:** `phi_scanner.py` runs on every `memory_record` before persisting to `lab` scope so PHI or identifiable notes from a clinical project can never bleed into other projects.

---

## 8. Privacy/HIPAA, Samosa AI AIR & Failure Playbook

| # | Scenario / Failure Mode | Deterministic Studio Behavior |
| --- | --- | --- |
| 1 | Human edits a file in browser while agent calls `write_project_file` | Returns `USER_EDITING_LOCK` + `retry_after_ms` (`8s` grace); never overwrites unsaved human work |
| 2 | Cloud harness requests raw rows/frames of a `restricted-phi` dataset | Returns `PHI_EGRESS_BLOCKED`; exposes only schema + synthetic sample; logs redacted audit entry; allows local-only/HIPAA-BAA tokens only |
| 3 | Daily/batch human data drop fails QC (missing channels, noise, drift) | Flags anomaly inside `collection_batches`, pauses advancement to full analysis, prompts protocol-advisory lookup & literature-backed adjustment proposal |
| 4 | Hardware fails / recruitment stalls / hypothesis collapses mid-study | `propose_study_pivot` versions prior state (`git` + `protocol_revisions`), drafts 2–3 redesign options, re-opens Gate 1/2 on `Class A` changes |
| 5 | `citation_verifier.py` finds missing DOI/PMID or retracted paper | Hard-blocks **Gate 5** with exact `\cite{key}` list and lookup error |
| 6 | `numeric_diff.py` catches stale cell or double-rounding drift | Hard-blocks **Gate 5** with table name, cell value, and source CSV/JSON value |
| 7 | File or figure regenerates after human pinned comments on it | Thread preserved; anchor flagged `stale_anchor: true` with old vs. new SHA-256; requires human/agent re-check before Gate 5 |
| 8 | Host RAM/VRAM/disk too low for job or dataset download | Pre-flight check aborts cleanly with free-resource report and suggests downsampled pilot, alternate mount, or user-provided SSH GPU |
| 9 | `reviewer` agent attempts to edit manuscript/code or approve a gate | Mutating tools are **hidden** from `tools/list` (deny-by-default); direct call rejected and logged; only `submit_review_report` allowed |
| 10 | Repository hygiene check detects leaked local paths, IPs, or secrets | `scripts/check_public_sanitization.py` fails CI with exact file:line matches |
| 11 | Agent attempts to write/fabricate raw dataset files directly into `data/` | Blocked by **Data Write-Lock**; `data/` accepts only verified external URL/DOI+checksum downloads or HMAC-signed human uploads |
| 12 | `integrity_auditor.py` detects synthetic generators, leakage, hardcoded metrics, or hash drift in `src/`/`results/` | Hard-blocks **Gate 3** and **Gate 5** with exact file, line, and mismatched commit/dataset SHA-256 |

### Samosa AI AIR Endpoint Presets (Optional, Zero Lock-In)
- **Settings → Model Endpoints** provides copy-paste config snippets (never mandatory proxying!) for any harness:
  1. **BYOK** (user's own OpenAI / Anthropic / Google / OpenRouter keys)
  2. **Local-Only** (Ollama / vLLM / ROCm / CUDA — valid for `restricted-phi`)
  3. **Samosa AI AIR — ZDR** (Zero Data Retention / no-training — valid for `public` & `deidentified`)
  4. **Samosa AI AIR — HIPAA / BAA Tier** *(when live with contracted BAA providers — valid for `restricted-phi`)*
