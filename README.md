# OpenResearchStudio

A **local-first, zero-chatbot, headless-agent AI Research Studio** — a web workspace for organizing projects, drag-and-drop datasets, files, anchored comments, skills, tool configurations, and human approval gates, exposed to *any* external AI coding harness (Claude Code, Codex, Cursor, OpenCode, Antigravity) through a single **Model Context Protocol (MCP)** control plane.

> **Version:** `v0.23.0` · **License:** **AGPL-3.0** (`LICENSE`, third-party notices in `NOTICE`).
>
> Optional paid **Samosa AI AIR** (ZDR & HIPAA-BAA) endpoints plug in separately with zero lock-in.

---

## Install

### Install with an AI Coding Agent (Easiest)

Paste this into Claude Code, Codex CLI, Antigravity, Cursor, OpenCode, or Gemini CLI:

> Read `docs/AGENT_INSTALL.md` from `samosa-ai-com/OpenResearchStudio` (or my local checkout) and install, verify (`ors doctor`), start, and connect OpenResearchStudio to this coding harness using `ors setup-agent`. Follow its safety rules: isolate Python via `uv`, never ask me to paste tokens or passwords into chat, preserve my existing MCP servers, and ask before installing optional system tools.

See [`docs/AGENT_INSTALL.md`](docs/AGENT_INSTALL.md) for the complete OS-branching runbook.

### Install from Release Scripts

You do not need Python, Node, or administrator rights: the installer sets up what is missing for your user account and verifies the download checksum before installing.

**Linux and macOS**

```bash
curl -fsSL https://github.com/samosa-ai-com/OpenResearchStudio/releases/latest/download/install.sh | sh
```

**Windows (PowerShell)**

```powershell
irm https://github.com/samosa-ai-com/OpenResearchStudio/releases/latest/download/install.ps1 -OutFile ors-install.ps1
powershell -ExecutionPolicy Bypass -File ors-install.ps1
```

If a release has not been published yet, [run from source](#run-from-source).

Open a new terminal and run `ors start`. The app opens in your browser at `http://127.0.0.1:8790`.

| Command | What it does |
| --- | --- |
| `ors start` | Start the app and open it in your browser |
| `ors service install` | Start it now and whenever you log in (`ors service uninstall` turns this off) |
| `ors doctor` | Check the installation and show how to install optional tools |
| `ors setup-agent <client>` | Safely merge OpenResearchStudio into your AI harness config and verify MCP |
| `ors upgrade` | Back up your database and update to the latest release |
| `ors rollback` | Return to the previous version and database backup |
| `ors set-password` | Set the admin password, required for access from other devices |

`pdftotext`, `pandoc`, and LaTeX are optional. Without them, PDF reading and patient-data checks of PDFs, Word export, and manuscript PDFs are unavailable. `ors doctor` shows the install command for each.

To uninstall, run `ors service uninstall` and then `uv tool uninstall openresearchstudio`. Your projects and settings are kept.

### Docker

From a copy of this repository:

```bash
docker compose run --rm studio ors set-password   # once, before the first start
docker compose up -d
```

The app is then at `http://localhost:8790`, reachable from this computer only. The image includes `pandoc` and `pdftotext`, but not LaTeX.

### Connect an AI agent

Run the automatic configurator for your harness (`ors setup-agent --list` shows all 7 supported clients and paths):

```bash
ors setup-agent claude-code --verify
```

Or open the **Setup Wizard** (`/setup`) or **Connect Agent** (`/snippets`) in the app to copy a self-setup prompt or manual configuration. For agents that only support stdio, create a token under **Access & Roles** (`/clients`) and use:

```bash
ors connect --url http://127.0.0.1:8790/mcp --token "<YOUR_ROLE_TOKEN>"
```

## Run from source

Requires [uv](https://docs.astral.sh/uv/) and Node **20+**.

```bash
uv sync --dev
cd web && npm ci && npm run build && cd ..
uv run ors start
```

### Make a release

1. Set the new version in `openresearchstudio/__init__.py` and merge it.
2. Push a matching tag, for example `git tag v0.23.0 && git push origin v0.23.0`.
3. GitHub Actions builds the wheel, tests it on Linux, macOS, and Windows, and creates a **draft** release.
4. Review the draft and publish it. Publishing also builds the Docker image.

To build a wheel locally: `uv run python scripts/build_release_wheel.py`.

### Verification Commands

```bash
uv run pytest
uv run ruff check openresearchstudio tests scripts
uv run pyright openresearchstudio/studio openresearchstudio/mcp_server openresearchstudio/api/routers/studio_projects.py openresearchstudio/api/routers/studio_research.py
cd web && npm run typecheck && npm run build && cd ..
uv run python scripts/check_public_sanitization.py
```

---

## Documentation

| Document | Summary |
| --- | --- |
| [`docs/AGENT_INSTALL.md`](docs/AGENT_INSTALL.md) | **AI Agent Self-Install Runbook** — OS-branching instructions for coding agents to install, verify, start, and wire up MCP |
| [`docs/BEHAVIORAL_AND_MCP_SPEC.md`](docs/BEHAVIORAL_AND_MCP_SPEC.md) | **Behavioral, Skills & MCP Specification** — Stage 0–9 instructions, approval gates, privacy firewall, and failure playbook |
| [`skill_index/SECURITY_AUDIT_SUMMARY.md`](skill_index/SECURITY_AUDIT_SUMMARY.md) | **Skill Security Audit Summary** — 1,311 canonical indexed skills (61 curated domain-pack + 1,250 bundled MIT) |

---

## Workspace Layout

```text
OpenResearchStudio/
├── README.md                  # Project overview & quickstart
├── LICENSE / NOTICE           # AGPL-3.0 license and third-party notices
├── pyproject.toml             # Python package config & `ors` / `openresearchstudio` entrypoints
├── openresearchstudio/        # Backend FastAPI + FastMCP control plane & studio core
│   ├── app.py                 # Server bootstrap, Studio provider mount, role agents
│   ├── db/migrations/         # SQLite + FTS5 schema
│   ├── engine/                # Auth middleware & role-scoped tool allowlists
│   ├── mcp_server/            # Unified `studio__*` MCP provider & STUDIO_INSTRUCTIONS
│   ├── api/routers/           # REST API routers for projects, datasets, files, research, hub
│   └── studio/                # Core modules + deterministic non-LLM auditors
├── web/                       # React/TypeScript SPA (Vite + Tailwind + Vitest + Playwright E2E)
│   ├── src/features/studio/   # Projects, Action Inbox, Data, Files/Comments, Pipeline, Literature, Submission, Hub
│   └── e2e/                   # Playwright E2E suite
├── domain_packs/              # 12 domain packs (69 journals, 33 checklists, 61 curated skills)
├── bundled_skills/            # 1,250 audited canonical MIT SKILL.md files + LICENSE notices
├── skill_index/               # Audited canonical skill catalog (1,311 skills) & audit reports
├── scripts/                   # Skill indexer, release wheel builder, installers, and hygiene scanner
├── tests/                     # Unit tests & MCP role-isolation contract tests
└── docs/                      # Agent install runbook & behavioral/MCP specification
```

---

## License

OpenResearchStudio is licensed under the **GNU Affero General Public License v3.0 or later** — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
