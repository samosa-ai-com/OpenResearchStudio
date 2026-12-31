# Contributing to OpenResearchStudio

Thank you for contributing! OpenResearchStudio is licensed under **AGPL-3.0-or-later**.

## Running from Source

Requires [uv](https://docs.astral.sh/uv/) and **Node 20+**:

```bash
uv sync --dev
cd web && npm ci && npm run build && cd ..
uv run ors start
```

Source checkouts leave `openresearchstudio/telemetry/_build_config.py` blank so
development runs, forks, and tests never send telemetry.

## Verification Commands

```bash
uv run pytest
uv run ruff check openresearchstudio tests scripts
uv run pyright openresearchstudio/studio openresearchstudio/mcp_server openresearchstudio/telemetry openresearchstudio/api/routers/studio_projects.py openresearchstudio/api/routers/studio_research.py
cd web && npm run typecheck && npm run test && npm run build && cd ..
uv run python scripts/check_public_sanitization.py
```

## Making a Release

1. Update `__version__` in `openresearchstudio/__init__.py` and merge it.
2. Push a matching tag, e.g. `git tag v0.24.0 && git push origin v0.24.0`.
3. GitHub Actions builds the wheel, tests it on Linux, macOS, and Windows, and
   creates a **draft** release.
4. Review and publish the draft (publishing also builds the Docker image).

Local wheel build: `uv run python scripts/build_release_wheel.py`.

## Workspace Layout

```text
OpenResearchStudio/
├── README.md                  # Overview, quickstart & product tour
├── PRIVACY.md                 # Closed-vocabulary telemetry disclosure & opt-out
├── CONTRIBUTING.md            # Source setup, verification & release guide
├── LICENSE / NOTICE           # AGPL-3.0 license and third-party notices
├── pyproject.toml             # Python package config & `ors` / `openresearchstudio` entrypoints
├── openresearchstudio/        # FastAPI + FastMCP control plane, studio core & telemetry schema
├── web/                       # React/TypeScript SPA (Vite + Tailwind + Vitest + Playwright E2E)
├── domain_packs/              # 12 domain packs (69 journals, 33 checklists, 61 curated skills)
├── bundled_skills/            # 1,250 audited canonical MIT SKILL.md files + LICENSE notices
├── skill_index/               # Audited canonical skill catalog (1,311 skills) & audit reports
├── scripts/                   # Skill indexer, wheel builder, installers & hygiene scanner
├── tests/                     # Unit tests & MCP role-isolation contract tests
└── docs/                      # Agent install runbook, MCP spec & synthetic demo screenshots
```
