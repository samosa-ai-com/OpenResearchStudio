<div align="center">

<img src="web/public/favicon.svg" width="80" height="80" alt="OpenResearchStudio logo" />

# OpenResearchStudio

**The local-first, harness-invariant control plane for human-led, AI-accelerated scientific research.**

Run end-to-end research — literature review, hypotheses, dataset verification, experiments, drafting, peer review, and submission bundles — with **human expertise and AI execution enforced at every step**, inside the coding agent you already use.

![Version](https://img.shields.io/badge/version-v0.23.0-2563eb)
![License](https://img.shields.io/badge/license-AGPL--3.0-10b981)
![Protocol](https://img.shields.io/badge/control%20plane-MCP-6366f1)
![Local-First](https://img.shields.io/badge/storage-local--first-0ea5e9)
![Domains](https://img.shields.io/badge/scientific%20packs-12-8b5cf6)

[Quick Install](#quick-install) · [What It Does](#what-is-openresearchstudio) · [Why Harness-Invariant?](#why-harness-invariant-zero-embedded-chatbot) · [How It Works](#how-it-works) · [Product Tour](#product-tour) · [CLI & Docker](#cli-reference) · [Docs](#documentation)

</div>

<br />

![OpenResearchStudio Projects Portfolio & Live MCP Activity](docs/images/01-projects-portfolio.png)

---

## What Is OpenResearchStudio?

**OpenResearchStudio** is a local web workspace paired with a single **Model Context Protocol (MCP)** control plane for end-to-end scientific research. Instead of letting an AI agent race blindly from prompt to paper — inventing citations, fabricating data, or skipping validation — Studio separates what **humans** do best from what **AI** does best using **hard HMAC-signed approval gates**, a **privacy firewall**, **universal SHA-256-anchored comments**, and **deterministic non-LLM auditors**.

| Research Stage | What Your AI Agent Does | What You Own (Human Judgment) | Enforced Studio Guardrail |
| --- | --- | --- | --- |
| **Literature & Framing** | Multi-source sweeps (OpenAlex, Europe PMC, arXiv), gap map, testable hypotheses | Choose scientific direction, approve research question & scope | **Gate 1 (HMAC-signed)** · Verified DOIs · Ethical 10-tab paywall queue (zero bypassing) |
| **Data, Protocol & Collection** | Dataset discovery, bounded dry-run pilot grading, batch QC, SOP checklists | Physical/clinical collection, DUA/login downloads, privacy tiers, preregistration | **Gate 2** · **Data Write-Lock** (agents cannot fabricate raw `data/`) · Hard `restricted-phi` egress block |
| **Analysis & Experiments** | Sandboxed scripts, ablations, publication figures, revertible git commits | Inspect plots with `(x%, y%)` anchored pins, decide methodological pivots | **Gate 3** · Preflight CPU/RAM/VRAM/disk checks · Class A/B/C pivot rules · 8s typing grace lock |
| **Drafting & Peer Review** | Evidence-locked drafts, BibTeX sync, independent 3-persona review packets | Preserve your voice, verify scientific claims, resolve reviewer findings | **Gate 4** · Author Voice minimal-diff rule · Read-only `reviewer` MCP role tokens |
| **Submission Readiness** | Reporting checklists (TRIPOD+AI, CONSORT-AI, PRISMA, etc.), PDF/DOCX build, bundle export | Final scientific accountability & submission sign-off | **Gate 5 (permanently non-delegable)** · **6 deterministic non-LLM auditors** (citations, numeric diff, integrity, PHI, style, dual consistency) |

> **Zero vendor lock-in:** Bring your own API keys, local models (Ollama / vLLM), or any coding harness subscription. Upcoming optional **Samosa AI AIR** presets plug in separately without restricting any feature.

---

## Why Harness-Invariant (Zero Embedded Chatbot)?

Most AI research tools lock you inside their own built-in chat UI and model wrapper. **OpenResearchStudio intentionally has NO chatbot inside the web app.**

That is one of its biggest advantages:

- **Use the coding agent you already trust.** Connect **Claude Code, Codex CLI, Cursor, Antigravity, OpenCode, Gemini CLI, or Claude Desktop** through one unified MCP server — with zero re-learning and immediate compatibility with every future agent release.
- **Studio is your live visual control plane; your agent does the work.** You chat directly in your terminal or IDE to run sweeps, write code, and edit manuscripts. Meanwhile, Studio stays open in your browser so you can inspect figures, drop datasets, pin anchored comments, handle Action Inbox requests, and click **Approve / Revise / Reject** on gates.
- **Switch harnesses mid-study with zero state loss.** Start a literature review in Claude Code, run ablations in Codex, and run an independent read-only peer review in Cursor or Gemini CLI — every harness reads the exact same SQLite/git workspace, `AGENTS.md` / `CLAUDE.md` / `HANDOFF.md` contracts, and cross-project Second-Brain memory.
- **Strict role isolation by design.** Mint scoped Bearer tokens (`lead-researcher`, `reviewer`, `advisory-qa`, `data-curator`) with deny-by-default tool allowlists — independent reviewers can read artifacts and submit verdicts, but cannot edit your files or advance gates.

---

## How It Works

> **Important mental model:** Do **not** try to do everything manually inside the web browser. **Open your coding assistant** (Claude Code, Codex CLI, Cursor, Antigravity, OpenCode, Gemini CLI, or Claude Desktop) and **chat with it** — your agent executes the research inside Studio via MCP while you inspect, comment, and approve Gates 1–5 in the browser.

| What You Ask Your Coding Agent (via MCP) | What You Do in the Studio Web UI |
| --- | --- |
| Create projects, draft protocols, search literature & build gap maps | Inspect files, PDFs, figures, and Obsidian-style Knowledge Graphs |
| Run analysis scripts, register hashed figures, update citations | Pin anchored inline comments on text/plots & ask your agent to review |
| Run 6 deterministic auditors & prepare submission bundles | Handle human-only Action Inbox tasks (logins, DUAs, paywalled PDFs) |
| Save cross-project learnings to Second-Brain memory | Review evidence and sign **Gates 1–5** with HMAC approval |

```mermaid
flowchart LR
  A["1. Copy Setup Prompt<br/>into Your Coding Agent"] --> B["2. Agent Installs & Connects<br/>ors doctor + ors setup-agent"]
  B --> C["3. Open Studio in Browser<br/>http://127.0.0.1:8790"]
  C <-->|"Unified MCP Control Plane<br/>(Files · Gates · Comments · Skills)"| D["4. Talk to Your Agent<br/>& Sign Gates in Studio"]
```

1. **Copy the install prompt below** and paste it into your AI coding assistant.
2. **Let your agent handle setup** — it installs OpenResearchStudio into an isolated `uv` environment, runs `ors doctor`, starts the local server, and wires up MCP via `ors setup-agent`.
3. **Open Studio in your browser** at `http://127.0.0.1:8790`, choose your active scientific fields (12 domain packs, 1,311 audited skills), and check **Setup Wizard**.
4. **Paste your first research prompt into your coding agent** *(not into the browser)*:

```text
Create a new research project in OpenResearchStudio for [my topic]. Ask me the initial configuration questions (domain, data privacy tier, rigor/autonomy mode), then run Phase 0.
```

5. **Review & sign gates in Studio** — watch live updates stream in, pin comments on any file or plot, complete human-only Action Inbox handoffs, and approve Gates 1–5 when you are satisfied.

---

## Quick Install

### Option A — Install with Your AI Coding Agent *(Recommended)*

Click the copy button on the block below and paste it into **Claude Code, Codex CLI, Antigravity, Cursor, OpenCode, or Gemini CLI**:

```text
Read docs/AGENT_INSTALL.md from samosa-ai-com/OpenResearchStudio (or my local checkout) and install, verify (ors doctor), start, and connect OpenResearchStudio to this coding harness using ors setup-agent. Follow its safety rules: isolate Python via uv, never ask me to paste tokens or passwords into chat, preserve my existing MCP servers, and ask before installing optional system tools.
```

See [`docs/AGENT_INSTALL.md`](docs/AGENT_INSTALL.md) for the full OS-branching runbook.

### Option B — One-Line Release Installers

No Python, Node, or administrator rights required — the installer provisions what is missing for your user account and verifies the download checksum before installing.

**Linux and macOS**

```bash
curl -fsSL https://github.com/samosa-ai-com/OpenResearchStudio/releases/latest/download/install.sh | sh
```

**Windows (PowerShell)**

```powershell
irm https://github.com/samosa-ai-com/OpenResearchStudio/releases/latest/download/install.ps1 -OutFile ors-install.ps1
powershell -ExecutionPolicy Bypass -File ors-install.ps1
```

If a release has not been published yet, check [`CONTRIBUTING.md`](CONTRIBUTING.md).

Then start the app and connect your harness (`ors setup-agent --list` shows all 7 supported clients):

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

### Files Workbench & Universal SHA-256-Anchored Comments
Browse your full 12-folder project workspace, preview Markdown/KaTeX/Mermaid/CSV/JSON/PDF/HTML briefs, and pin numbered `(x%, y%)` comments directly onto figures or line ranges — synced straight back to your agent with automatic stale-anchor detection.

![Files Workbench & Universal Anchored Figure Comments](docs/images/03-files-anchored-comments.png)

### Human-in-the-Loop Action Inbox & Study Pivots
Whenever an agent hits a DUA/login portal, CAPTCHA, paywalled paper, missing secret, or methodological trade-off, it **pauses cleanly** and posts an actionable card here — zero scraping, zero fabrication, and 1-click fulfillment directly into the right folder or encrypted vault.

![Human-in-the-Loop Action Inbox & Study Pivots](docs/images/04-action-inbox.png)

### Federated Literature & Deduplicated PDF Library
Search OpenAlex, Europe PMC/PubMed, and arXiv, inspect your **Literature Landscape** (purpose breakdown + publication year histogram), deduplicate PDFs globally by SHA-256, and manage paywalled papers ethically in batches of 10.

![Federated Literature & Deduplicated PDF Library](docs/images/05-literature-library.png)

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

You can uncheck it in the first-run Terms & Privacy dialog, turn it off anytime (and inspect exact payloads) in **Settings → Privacy**, or set `DO_NOT_TRACK=1` / `ORS_TELEMETRY=0`. See [`PRIVACY.md`](PRIVACY.md).

---

## Legal & License

OpenResearchStudio is published by **Samosa AI Private Limited** and licensed under the **GNU Affero General Public License v3.0 or later** — see [`LICENSE`](LICENSE), [`NOTICE`](NOTICE), [`TERMS.md`](TERMS.md), [`DISCLAIMER.md`](DISCLAIMER.md), and [`PRIVACY.md`](PRIVACY.md).
