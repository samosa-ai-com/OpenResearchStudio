<div align="center">

<img src="docs/images/openresearchstudio-logo.svg" width="84" height="84" alt="OpenResearchStudio logo" />

# OpenResearchStudio

### **The right way to do scientific research with AI.**

**Human judgment. AI execution. Zero compromise on research quality.**

OpenResearchStudio is the local-first, harness-invariant control plane that puts **humans and AI in the exact roles they excel at** — end to end, from literature review and hypotheses to experiments, peer review, and submission bundles — inside the coding agent you already use.

[![Version](https://img.shields.io/badge/version-v0.24.0-2563eb?style=flat-square)](https://github.com/samosa-ai-com/OpenResearchStudio/releases)
[![License](https://img.shields.io/badge/license-AGPL--3.0-10b981?style=flat-square)](LICENSE)
[![Protocol](https://img.shields.io/badge/control%20plane-MCP-6366f1?style=flat-square)](#why-harness-invariant-zero-embedded-chatbot)
[![Local-First](https://img.shields.io/badge/storage-local--first-0ea5e9?style=flat-square)](#privacy--anonymous-usage-metrics)
[![Domains](https://img.shields.io/badge/scientific%20packs-12-8b5cf6?style=flat-square)](#documentation)
[![Feedback](https://img.shields.io/badge/feedback-welcome-0f766e?style=flat-square)](#help-shape-openresearchstudio--share-feedback)

[Why This Approach?](#why-openresearchstudio-is-the-right-way-to-do-research-with-ai) · [Quick Install](#quick-install) · [How It Works](#how-it-works) · [Why Harness-Invariant?](#why-harness-invariant-zero-embedded-chatbot) · [Product Tour](#product-tour) · [Share Feedback](#help-shape-openresearchstudio--share-feedback) · [CLI](#cli-reference)

</div>

<br />

![OpenResearchStudio Projects Portfolio & Live MCP Activity](docs/images/01-projects-portfolio.png)

---

## Why OpenResearchStudio Is the Right Way to Do Research with AI

AI can draft a manuscript in 60 seconds — complete with **hallucinated DOIs, unchecked numbers, leaked patient data, and generic prose**. Turning AI loose without scientific guardrails trades real rigor for speed. Conversely, doing every repetitive sweep, citation check, and formatting chore by hand wastes hours researchers should spend thinking.

**OpenResearchStudio refuses that false trade-off.** It pairs **human scientific strengths** (critical judgment, clinical and experimental intuition, framing, voice, and accountability) with **AI execution strengths** (systematic literature sweeps, reproducible scripts, figure hashing, consistency audits, and multi-persona critique) — enforced in code so neither side compromises research quality.

| Dimension | Typical "Prompt-to-Paper" AI Tools | **OpenResearchStudio (Human + AI Synergy)** |
| --- | --- | --- |
| **Scientific rigor** | Blindly jumps from prompt to final draft | **5 hard HMAC-signed approval gates** — AI pauses for human sign-off at every critical boundary |
| **Numbers & citations** | Unverified LLM prose and invented references | **6 deterministic non-LLM auditors** check citations, numeric diffs, integrity, PHI, style, and dual consistency |
| **Raw research data** | Agents can overwrite or fabricate data files | **Raw `data/` write-lock** — agents can never fabricate or silently mutate your source datasets |
| **Data privacy & HIPAA** | Prompts and files sent to opaque cloud wrappers | **100% local-first workspace** with hard **`restricted-phi` egress firewall** blocking sensitive data from cloud models |
| **Your coding harness** | Locked inside a proprietary built-in chatbot | **Harness-invariant MCP** — drive it from Claude Code, Codex CLI, Cursor, Antigravity, OpenCode, Gemini CLI, or Claude Desktop |
| **Review & traceability** | Ephemeral chat threads that vanish | **Revertible git commit per edit**, SHA-256-anchored `(x%, y%)` figure/line comments, and Obsidian-style Knowledge Graphs |
| **Human voice & accountability** | Generic AI boilerplate ("delve", "tapestry") | **Author Voice minimal-diff profiling** — AI assists without erasing your scientific voice; **Gate 5 is permanently human-only** |

---

## What Is OpenResearchStudio?

Every stage of the 9-step research pipeline assigns **AI what AI does fastest** and reserves **humans what only humans should decide**, enforced by hard technical guardrails rather than fragile prompt reminders:

| Research Stage | What Your AI Agent Does | What You Own (Human Judgment) | Enforced Studio Guardrail |
| --- | --- | --- | --- |
| **1 · Literature & Framing** | Multi-source sweeps (OpenAlex, Europe PMC, arXiv), gap map, testable hypotheses | Choose scientific direction, approve research question & scope | **Gate 1 (HMAC-signed)** · Verified DOIs · Ethical 10-tab paywall queue (zero bypassing) |
| **2 · Data, Protocol & Collection** | Dataset discovery, bounded dry-run pilot grading, batch QC, SOP checklists | Physical/clinical collection, DUA/login downloads, privacy tiers, preregistration | **Gate 2** · **Data Write-Lock** (agents cannot fabricate raw `data/`) · Hard `restricted-phi` egress block |
| **3 · Analysis & Experiments** | Sandboxed scripts, ablations, publication figures, revertible git commits | Inspect plots with `(x%, y%)` anchored pins, decide methodological pivots | **Gate 3** · Preflight CPU/RAM/VRAM/disk checks · Class A/B/C pivot rules · 8s typing grace lock |
| **4 · Drafting & Peer Review** | Evidence-locked drafts, BibTeX sync, independent 3-persona review packets | Preserve your voice, verify scientific claims, resolve reviewer findings | **Gate 4** · Author Voice minimal-diff rule · Read-only `reviewer` MCP role tokens |
| **5 · Submission Readiness** | Reporting checklists (TRIPOD+AI, CONSORT-AI, PRISMA, etc.), PDF/DOCX build, bundle export | Final scientific accountability & submission sign-off | **Gate 5 (permanently non-delegable)** · **6 deterministic non-LLM auditors** |

> **Zero vendor lock-in:** Bring your own API keys, local models (Ollama / vLLM), or any coding harness subscription. Optional **Zero-Data-Retention (ZDR)** and **HIPAA/BAA** hosted presets are coming soon — tell us your needs via **Send Feedback** inside the app so we prioritize what researchers actually need.

---

## Why Harness-Invariant (Zero Embedded Chatbot)?

Most AI research studios force you into their own built-in chat box and model wrapper. **OpenResearchStudio intentionally has NO chatbot inside the web app.**

That is one of its greatest strengths:

- **Use the coding agent you already trust.** Connect **Claude Code, Codex CLI, Cursor, Antigravity, OpenCode, Gemini CLI, or Claude Desktop** through one unified MCP server — zero re-learning, and instant compatibility with every future agent release.
- **Chat in your agent; steer in Studio.** Your coding assistant runs sweeps, writes code, and edits manuscripts via MCP. Meanwhile, Studio stays open in your browser as your visual cockpit for files, figures, Knowledge Graphs, anchored comments, Action Inbox handoffs, and **Gates 1–5**.
- **Switch harnesses mid-study with zero lost state.** Start literature review in Claude Code, run ablations in Codex, and run an independent read-only peer review in Cursor or Gemini CLI — every harness reads the exact same SQLite/git workspace, `AGENTS.md` / `CLAUDE.md` / `HANDOFF.md` contracts, and project-scoped **Second-Brain Memory**.
- **Strict role isolation by design.** Mint scoped Bearer tokens (`lead-researcher`, `reviewer`, `advisory-qa`, `data-curator`) with deny-by-default tool allowlists — independent reviewers can inspect artifacts and record verdicts, but cannot edit your files or advance gates.

---

## How It Works

> **Key mental model:** Do **not** try to do everything manually inside the web browser. **Open your coding assistant** and **chat with it** — your agent executes the research inside Studio over MCP while you inspect, comment, and sign **Gates 1–5** in the browser.

| What You Ask Your Coding Agent (via MCP) | What You Do in the Studio Web UI |
| --- | --- |
| Create projects, draft protocols, search literature & build gap maps | Inspect files, PDFs, figures, and Obsidian-style Knowledge Graphs |
| Run analysis scripts, register hashed figures, update citations | Pin anchored inline comments on text/plots & ask your agent to review |
| Run 6 deterministic auditors & prepare submission bundles | Handle human-only Action Inbox tasks (logins, DUAs, paywalled PDFs) |
| Save scoped learnings to project or global Second-Brain memory | Review evidence packs and sign **Gates 1–5** with HMAC approval |

```mermaid
flowchart LR
  A["1. Copy Setup Prompt<br/>into Your Coding Agent"] --> B["2. Agent Installs & Connects<br/>ors doctor + ors setup-agent"]
  B --> C["3. Open Studio in Browser<br/>http://127.0.0.1:8790"]
  C <-->|"Unified MCP Control Plane<br/>(Files · Gates · Comments · Memory · Skills)"| D["4. Talk to Your Agent<br/>& Sign Gates in Studio"]
```

1. **Copy the install prompt below** and paste it into your AI coding assistant.
2. **Let your agent handle setup** — it installs OpenResearchStudio into an isolated `uv` environment, runs `ors doctor`, starts the local server, and wires up MCP via `ors setup-agent`.
3. **Open Studio in your browser** at `http://127.0.0.1:8790`, pick your active scientific fields (**12 domain packs**, **1,311 audited skills**), and confirm green checks in the **Setup Wizard**.
4. **Paste your first research prompt into your coding agent** *(not into the browser)*:

```text
Create a new research project in OpenResearchStudio for [my topic]. Ask me the initial configuration questions (domain, data privacy tier, rigor/autonomy mode), then run Phase 0.
```

5. **Review, comment & sign gates in Studio** — live updates stream in as your agent works, every edit is a revertible git commit, and you stay in complete command of quality and direction.

---

## Quick Install

### Option A — Install with Your AI Coding Agent *(Recommended)*

Copy and paste this prompt into **Claude Code, Codex CLI, Antigravity, Cursor, OpenCode, or Gemini CLI**:

```text
Read docs/AGENT_INSTALL.md from samosa-ai-com/OpenResearchStudio (or my local checkout) and install, verify (ors doctor), start, and connect OpenResearchStudio to this coding harness using ors setup-agent. Follow its safety rules: isolate Python via uv, never ask me to paste tokens or passwords into chat, preserve my existing MCP servers, and ask before installing optional system tools.
```

See [`docs/AGENT_INSTALL.md`](docs/AGENT_INSTALL.md) for the full OS-branching runbook.

### Option B — One-Line Release Installers

No Python, Node, or administrator rights required — provisions what is missing for your user account and verifies download checksums before installing.

**Linux and macOS**

```bash
curl -fsSL https://github.com/samosa-ai-com/OpenResearchStudio/releases/latest/download/install.sh | sh
```

**Windows (PowerShell)**

```powershell
irm https://github.com/samosa-ai-com/OpenResearchStudio/releases/latest/download/install.ps1 -OutFile ors-install.ps1
powershell -ExecutionPolicy Bypass -File ors-install.ps1
```

Then start Studio and connect your harness (`ors setup-agent --list` shows all 7 supported clients):

```bash
ors start
ors setup-agent claude-code --verify
```

### Option C — Official Docker Image

Runs the prebuilt release image bound to `127.0.0.1:8790` (includes `pdftotext` and `pandoc`, excludes LaTeX):

```bash
docker run --rm -it -v studio-data:/data ghcr.io/samosa-ai-com/openresearchstudio:latest ors set-password
docker run -d --name openresearchstudio --restart unless-stopped -p 127.0.0.1:8790:8790 -v studio-data:/data ghcr.io/samosa-ai-com/openresearchstudio:latest
```

---

## Product Tour

*(All screenshots below were captured from a clean, 100% synthetic demo workspace.)*

### 9-Stage Pipeline, HMAC-Signed Gates & Review Packets
Track progress visually across every research stage, configure optional human-authorized delegation (with Gate 5 and safety rails permanently locked), and inspect self-contained HTML/Markdown briefs inline before signing.

![9-Stage Pipeline, HMAC-Signed Gates & Inline Review Packet](docs/images/02-pipeline-gates.png)

### Files Workbench, Knowledge Graph & Universal Anchored Comments
Browse your full 12-folder project workspace, explore interactive **Obsidian-style Knowledge Graphs** linking gates, files, and papers, preview Markdown/KaTeX/Mermaid/CSV/JSON/PDF/HTML briefs, and pin numbered `(x%, y%)` comments directly onto figures or line ranges — synced straight back to your agent with automatic stale-anchor detection.

![Files Workbench & Universal Anchored Figure Comments](docs/images/03-files-anchored-comments.png)

### Human-in-the-Loop Action Inbox & Study Pivots
Whenever an agent hits a DUA/login portal, CAPTCHA, paywalled paper, missing secret, or methodological trade-off, it **pauses cleanly** and posts an actionable card here — zero scraping, zero fabrication, and 1-click fulfillment directly into the right folder or encrypted vault.

![Human-in-the-Loop Action Inbox & Study Pivots](docs/images/04-action-inbox.png)

### Federated Literature, Constellation Map & Deduplicated PDF Library
Search OpenAlex, Europe PMC/PubMed, and arXiv, explore your interactive **Literature Constellation Map** & year histogram, deduplicate PDFs globally by SHA-256, and manage paywalled papers ethically in batches of 10.

![Federated Literature & Deduplicated PDF Library](docs/images/05-literature-library.png)

---

## Help Shape OpenResearchStudio — Share Feedback

We are actively building OpenResearchStudio **with researchers, for researchers** — and your real-world feedback directly shapes what we polish, fix, and prioritize next.

Whether you found a bug, hit a confusing step during setup, love a workflow, or want **Zero-Data-Retention (ZDR)** / **HIPAA-BAA** endpoints prioritized:

- **In-app `Send Feedback` button (teal)** — always one click away at the bottom of the left sidebar (works from any page)
- **Dedicated Settings menu** — open **Settings → Send Feedback** for the full inline feedback form
- **Quick inline 👍 / 👎 controls** — directly on the Setup Wizard, Projects home, Knowledge Graph, and Literature Constellation Map
- **Public discussions & bugs** — [open a GitHub Issue](https://github.com/samosa-ai-com/OpenResearchStudio/issues/new)

> **Privacy promise for feedback:** Written feedback is sent **only** when you explicitly click **Submit Feedback**. Never include confidential PHI, API keys, or unpublished research data.

---

## CLI Reference

| Command | What it does |
| --- | --- |
| `ors start` | Start the app and open `http://127.0.0.1:8790` in your browser |
| `ors service install` | Start automatically when you log in (`ors service uninstall` turns this off) |
| `ors doctor` | Check installation health and show install commands for optional tools |
| `ors setup-agent <client>` | Safely merge OpenResearchStudio into your AI harness config and verify MCP |
| `ors connect --url <URL>` | Stdio bridge for harnesses that prefer stdio over Streamable HTTP (reads `ORS_TOKEN`) |
| `ors upgrade` | Back up your database and update to the latest verified GitHub release |
| `ors rollback` | Return to the previous version and database backup |
| `ors set-password` | Set the admin password (required before exposing to LAN / Tailscale) |

**Optional tools:** `pdftotext` (PDF reading & PHI scanning of PDFs), `pandoc` (Word `.docx` export), and **LaTeX** (manuscript PDF compilation). `ors doctor` prints the exact install command for your OS.

**Uninstall:** `ors service uninstall && uv tool uninstall openresearchstudio` (your projects and `state.db` are preserved).

---

## Documentation

| Document | Summary |
| --- | --- |
| [`docs/AGENT_INSTALL.md`](docs/AGENT_INSTALL.md) | **AI Agent Self-Install Runbook** — OS-branching instructions for coding agents to install, verify, start, and wire up MCP |
| [`docs/BEHAVIORAL_AND_MCP_SPEC.md`](docs/BEHAVIORAL_AND_MCP_SPEC.md) | **Behavioral, Skills & MCP Specification** — Stage 0–9 instructions, approval gates, privacy firewall, and failure playbook |
| [`skill_index/SECURITY_AUDIT_SUMMARY.md`](skill_index/SECURITY_AUDIT_SUMMARY.md) | **Skill Security Audit Summary** — 1,311 canonical indexed skills (61 curated domain-pack + 1,250 bundled MIT) |
| [`TERMS.md`](TERMS.md) | **Terms of Service** — Publisher terms, AGPL-3.0 precedence, acceptable use, liability cap, indemnification, and governing law |
| [`DISCLAIMER.md`](DISCLAIMER.md) | **Research Integrity & AI Disclaimer** — AI hallucinations, human authorship, IRB/HIPAA/no-BAA notice, CBRN ban, and paywall compliance |
| [`PRIVACY.md`](PRIVACY.md) | **Privacy & Data Retention Policy** — Local-first storage, closed-vocabulary schema, zero-research-data guarantee, opt-out, and GDPR/CCPA/DPDP rights |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | **Contributor Guide** — Source setup, verification suite, release steps, and workspace layout |

---

## Privacy & Anonymous Usage Metrics

Official prebuilt releases share minimal, strictly **closed-vocabulary** usage and crash counts to fix bugs, improve coding-harness support, and measure demand for upcoming optional Zero-Data-Retention and HIPAA/BAA endpoints. **Zero research data ever leaves your machine** — no project names, papers, manuscripts, datasets, file paths, prompts, API keys, IP addresses, or PHI.

You can uncheck it in the first-run Terms & Privacy dialog, turn it off anytime (and inspect exact payloads) in **Settings → Privacy & Telemetry**, or set `DO_NOT_TRACK=1` / `ORS_TELEMETRY=0`. See [`PRIVACY.md`](PRIVACY.md).

---

## Legal & License

OpenResearchStudio is published by **Samosa AI Private Limited** and licensed under the **GNU Affero General Public License v3.0 or later** — see [`LICENSE`](LICENSE), [`NOTICE`](NOTICE), [`TERMS.md`](TERMS.md), [`DISCLAIMER.md`](DISCLAIMER.md), and [`PRIVACY.md`](PRIVACY.md).
