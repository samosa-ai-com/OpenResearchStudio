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

```mermaid
flowchart LR
  A["1. Copy Setup Prompt<br/>into Your Coding Agent"] --> B["2. Agent Installs & Connects<br/>ors doctor + ors setup-agent"]
  B --> C["3. Open Studio in Browser<br/>http://127.0.0.1:8790"]
  C <-->|"Unified MCP Control Plane<br/>(Files · Gates · Comments · Skills)"| D["4. Talk to Your Agent<br/>& Sign Gates in Studio"]
```

1. **Copy the install prompt below** and paste it into your AI coding assistant.
2. **Let your agent handle setup** — it installs OpenResearchStudio into an isolated `uv` environment, runs `ors doctor`, starts the local server, and wires up MCP via `ors setup-agent`.
3. **Open Studio in your browser** at `http://127.0.0.1:8790`, choose your active scientific fields (12 domain packs, 1,311 audited skills), and create or inspect a project.
4. **Research together** — talk to your agent in your IDE/terminal to execute work, while using Studio to inspect results, pin comments on figures/text, fulfill human-only handoffs (logins, DUAs, paywalled PDFs, secrets), and approve Gates 1–5.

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

If a release has not been published yet, use [Option D — Run from Source](#option-d--run-from-source).

Then start the app and connect your harness (`ors setup-agent --list` shows all 7 supported clients):

```bash
ors start
ors setup-agent claude-code --verify
```

### Option C — Docker

From a checkout of this repository (binds to `127.0.0.1:8790` only; includes `pdftotext` and `pandoc`, excludes LaTeX):

```bash
docker compose run --rm studio ors set-password   # once, before the first start
docker compose up -d
```

### Option D — Run from Source

Requires [uv](https://docs.astral.sh/uv/) and **Node 20+**:

```bash
uv sync --dev
cd web && npm ci && npm run build && cd ..
uv run ors start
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

<details>
<summary><strong>Development, Verification & Release Commands</strong></summary>

### Verification Commands

```bash
uv run pytest
uv run ruff check openresearchstudio tests scripts
uv run pyright openresearchstudio/studio openresearchstudio/mcp_server openresearchstudio/api/routers/studio_projects.py openresearchstudio/api/routers/studio_research.py
cd web && npm run typecheck && npm run test && npm run build && cd ..
uv run python scripts/check_public_sanitization.py
```

### Make a Release

1. Update `__version__` in `openresearchstudio/__init__.py` and merge it.
2. Push a matching tag, e.g. `git tag v0.23.0 && git push origin v0.23.0`.
3. GitHub Actions builds the wheel, tests it on Linux, macOS, and Windows, and creates a **draft** release.
4. Review and publish the draft (publishing also builds the Docker image).

Local wheel build: `uv run python scripts/build_release_wheel.py`.

### Workspace Layout

```text
OpenResearchStudio/
├── README.md                  # Overview, quickstart & product tour
├── LICENSE / NOTICE           # AGPL-3.0 license and third-party notices
├── pyproject.toml             # Python package config & `ors` / `openresearchstudio` entrypoints
├── openresearchstudio/        # FastAPI + FastMCP control plane & studio core
├── web/                       # React/TypeScript SPA (Vite + Tailwind + Vitest + Playwright E2E)
├── domain_packs/              # 12 domain packs (69 journals, 33 checklists, 61 curated skills)
├── bundled_skills/            # 1,250 audited canonical MIT SKILL.md files + LICENSE notices
├── skill_index/               # Audited canonical skill catalog (1,311 skills) & audit reports
├── scripts/                   # Skill indexer, wheel builder, installers & hygiene scanner
├── tests/                     # Unit tests & MCP role-isolation contract tests
└── docs/                      # Agent install runbook, MCP spec & synthetic demo screenshots
```

</details>

---

## License

OpenResearchStudio is licensed under the **GNU Affero General Public License v3.0 or later** — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
