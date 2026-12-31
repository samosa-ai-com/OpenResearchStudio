# OpenResearchStudio — AI Agent Installation & Setup Runbook

> **Audience:** AI coding agents (Claude Code, Codex CLI, Antigravity/`agy`, Cursor, OpenCode, Gemini CLI, Claude Desktop) installing or connecting **OpenResearchStudio** on behalf of a human user.
>
> **Goal:** Install OpenResearchStudio cleanly for the current user, verify system readiness, start the local server (or login service), connect this coding harness via MCP, and confirm a live MCP handshake — with minimal friction and zero destructive side effects.

---

## 0. Mandatory Safety & Hygiene Rules

1. **Isolate Python environments.** NEVER install OpenResearchStudio into system Python or into an existing project/shared Conda environment. Use `uv tool install` (via the official installer) or the project's own `.venv` via `uv sync`.
2. **Never collect secrets in chat.**
   - Do **not** ask the user to paste GitHub PATs, admin passwords, API keys, or bearer tokens into chat.
   - For private mirrors or high API rate limits, ask the user to run `gh auth login` in their own terminal.
   - For LAN access, ask the user to run `ors set-password` interactively in their own terminal.
   - For MCP auth, use `ors setup-agent <client> --verify`, which mints and writes the scoped token directly to the harness config file with `0600` permissions on POSIX without printing the secret.
3. **Preserve existing harness configs.** Always merge OpenResearchStudio into the harness MCP config file without overwriting unrelated servers. `ors setup-agent` creates a timestamped `.bak.*` backup automatically before writing.
4. **Ask before installing optional system packages.** Do **not** run `apt`, `brew`, or `winget` for `pdftotext`, `pandoc`, or LaTeX without user confirmation.
5. **Protect existing data.** Never delete or overwrite `state.db`, `backups/`, or existing project folders during install, update, or reconfiguration.

---

## 1. Read-Only Environment Probe

Run a quick non-destructive probe first to detect OS, architecture, installed tools, and whether OpenResearchStudio is already running.

**Linux / macOS:**

```sh
uname -s -m
for cmd in ors uv gh git node npm docker pdftotext pandoc latexmk pdflatex; do
  command -v "$cmd" >/dev/null 2>&1 && printf "  [found] %s\n" "$cmd" || printf "  [miss ] %s\n" "$cmd"
done
gh auth status >/dev/null 2>&1 && echo "  [ok   ] gh authenticated" || echo "  [info ] gh not authenticated"
curl -fsS --max-time 2 http://127.0.0.1:8790/healthz 2>/dev/null && echo "" || echo "  [info ] no server on 127.0.0.1:8790"
```

**Windows (PowerShell):**

```powershell
"$env:OS $env:PROCESSOR_ARCHITECTURE"
foreach ($cmd in @("ors","uv","gh","git","node","npm","docker","pdftotext","pandoc","latexmk","pdflatex")) {
  if (Get-Command $cmd -ErrorAction SilentlyContinue) { "  [found] $cmd" } else { "  [miss ] $cmd" }
}
try {
  Invoke-RestMethod -Uri "http://127.0.0.1:8790/healthz" -TimeoutSec 2 | ConvertTo-Json -Compress
} catch {
  "  [info ] no server on 127.0.0.1:8790"
}
```

If `http://127.0.0.1:8790/healthz` already responds `{"status":"ok",...}` and `ors` is found, **skip Section 3** and jump straight to **Section 4** (optional doctor check) and **Section 6** (connect harness).

---

## 2. Ask At Most 3 Short Questions Before Acting

If not already answered in the user's prompt, ask concisely in one message:

1. **Install method:**
   - **Release installer (recommended)** — single script, SHA-256 verified, no Node/Python required.
   - **Official Docker image** — `ghcr.io/samosa-ai-com/openresearchstudio:latest` (includes `pdftotext` + `pandoc`, excludes LaTeX).
   - **From source (contributor fallback only)** — use only when explicitly requested or when no release is available.
2. **Access & startup:**
   - **Local only (`127.0.0.1:8790`, default)** — zero password needed, fastest setup.
   - **LAN / Tailscale (`0.0.0.0:8790`)** — reachable from other devices; requires `ors set-password` interactively.
   - **Auto-start on login?** Yes (`ors service install`) or manual (`ors start`).
3. **Which AI coding harness(es) should I connect?**
   `claude-code`, `codex`, `antigravity`, `cursor`, `opencode`, `gemini`, `claude-desktop`.

---

## 3. Install OpenResearchStudio

### Path A — Release Installer (Recommended)

**Linux / macOS (`scripts/install.sh`):**

```sh
curl -fsSL https://github.com/samosa-ai-com/OpenResearchStudio/releases/latest/download/install.sh | sh
```

Supported flags: `--version X.Y.Z`, `--wheel /path/to/openresearchstudio-*.whl`, `--no-modify-path`.

**Windows PowerShell (`scripts/install.ps1`):**

```powershell
irm https://github.com/samosa-ai-com/OpenResearchStudio/releases/latest/download/install.ps1 -OutFile ors-install.ps1
powershell -ExecutionPolicy Bypass -File ors-install.ps1
```

Supported flags: `-Version X.Y.Z`, `-Wheel C:\path\to\openresearchstudio-*.whl`, `-NoModifyPath`.

> Note: If you hit GitHub API rate limits, authenticate with `gh auth login` and use `gh release download --repo samosa-ai-com/OpenResearchStudio`. For the official container image instead, pull `ghcr.io/samosa-ai-com/openresearchstudio:latest`.

### Path B — From Source (Contributor Fallback Only)

Requires `git`, [`uv`](https://docs.astral.sh/uv/), and Node **20+**.

```sh
git clone https://github.com/samosa-ai-com/OpenResearchStudio.git
cd OpenResearchStudio
uv sync --dev
cd web && npm ci && npm run build && cd ..
```

To also install the `ors` command globally for the current user (optional):

```sh
# Linux / macOS
uv run python scripts/build_release_wheel.py
sh scripts/install.sh --wheel dist/openresearchstudio-*.whl
```

```powershell
# Windows (PowerShell)
uv run python scripts/build_release_wheel.py
$whl = (Get-ChildItem dist\openresearchstudio-*.whl | Select-Object -First 1).FullName
powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Wheel $whl
```

If using the checkout directly without global install, prefix every `ors` command below with `uv run `.

### Path C — Docker

From a repository checkout:

```sh
docker compose run --rm studio ors set-password   # interactive; once before first start
docker compose up -d
```

The app runs at `http://localhost:8790` (localhost-bound by default).

---

## 4. Check Readiness with `ors doctor --json`

```sh
ors doctor --json
```

How to interpret each check:
- **`python`, `uv`, `bundled_assets`, `vault`, `database`** — required runtime checks (`ok` or `warn` on uninitialized DB before first start is normal). Fix any `fail` before continuing.
- **`node_npx`, `git`** — recommended optional checks (`git` powers workspace versioning; `node`/`npx` is only needed for npm-based upstream MCP servers).
- **`research_tools`** — optional tools (`pdftotext`, `pandoc`, `LaTeX`). If any are missing, **list what each enables and its OS install command from the JSON output, then ask the user** before installing:

| Tool | Needed for | Linux (Debian/Ubuntu) | macOS (Homebrew) | Windows (winget) |
| --- | --- | --- | --- | --- |
| `pdftotext` | Reading PDFs & PHI-scanning PDFs | `sudo apt install poppler-utils` | `brew install poppler` | `winget install oschwartz10612.Poppler` |
| `pandoc` | Exporting manuscripts to Word (`.docx`) | `sudo apt install pandoc` | `brew install pandoc` | `winget install JohnMacFarlane.Pandoc` |
| `LaTeX` | Compiling manuscript PDFs | `sudo apt install latexmk texlive-latex-extra` | `brew install --cask mactex-no-gui` | `winget install MiKTeX.MiKTeX` |

---

## 5. Start the Server (or Login Service) & Verify `/healthz`

**If the user wants LAN / Tailscale access:**
Ask the user to run `ors set-password` interactively in their terminal first. Do **not** ask them to type the password into chat.

**Option 1 — Auto-start on login (no admin rights needed):**

```sh
# Local only (default)
ors service install

# Or LAN / Tailscale (requires admin password set first)
ors service install --lan

# Verify service status
ors service status
```

Uses `systemd --user` on Linux, LaunchAgent on macOS, and `HKCU\...\Run\OpenResearchStudio` on Windows.

**Option 2 — Run manually in foreground/background:**

```sh
ors start --no-browser
# (or: ors start --lan --no-browser)
```

**Verify health:**

```sh
curl -fsS http://127.0.0.1:8790/healthz
```

Expect HTTP `200` with `{"status":"ok",...}`.

---

## 6. Connect This AI Coding Harness

### Preferred: One-Command Automatic Setup (`ors setup-agent`)

First list supported targets and default OS paths:

```sh
ors setup-agent --list
```

Preview without touching any files or minting tokens:

```sh
ors setup-agent <client> --dry-run
```

Apply safely (mints a scoped `lead-researcher` token via the live loopback API, backs up existing config, merges without removing other MCP servers, sets `0600` permissions on POSIX, and verifies `/healthz` + MCP `initialize`):

```sh
ors setup-agent <client> --verify
```

Supported `<client>` values:
- `claude-code`
- `codex`
- `antigravity`
- `cursor`
- `opencode`
- `gemini`
- `claude-desktop`

Useful flags:
- `--role lead-researcher|reviewer|advisory-qa|data-curator` (default: `lead-researcher`)
- `--machine <slug>` (default: `local`)
- `--url <url>` (default: `http://127.0.0.1:8790/mcp`)
- `--token <TOKEN>` or `--use-env-token` (reads `ORS_TOKEN`)
- `--config-path <path>` (override default harness config path)
- `--print-only` (print snippet with `<YOUR_ORS_TOKEN>` placeholder; no file changes)
- `--json` (machine-readable summary; **never** prints the raw bearer token)

### Connecting From a Remote Machine (Tailscale / LAN)

On the remote machine, the user generates a scoped role token in the Studio UI at `http://<studio-host>:8790/snippets` and exports it locally as `ORS_TOKEN` (never pasted into public logs or committed to git), then runs:

```sh
ors setup-agent <client> --url http://<studio-host>:8790/mcp --use-env-token --verify
```

### Manual Reference Table (Fallback Only)

| Client | Default Config File | Key Schema |
| --- | --- | --- |
| `claude-code` | `~/.claude.json` | `mcpServers.openresearchstudio = {"type": "http", "url": "<URL>", "headers": {"Authorization": "Bearer <TOKEN>"}}` |
| `codex` | `~/.codex/config.toml` | `[mcp_servers.openresearchstudio]` (`url = "<URL>"`) + `[mcp_servers.openresearchstudio.http_headers]` (`Authorization = "Bearer <TOKEN>"`) |
| `antigravity` | `~/.gemini/antigravity/mcp_config.json` | `mcpServers.openresearchstudio = {"serverUrl": "<URL>", "headers": {"Authorization": "Bearer <TOKEN>"}}` |
| `cursor` | `~/.cursor/mcp.json` | `mcpServers.openresearchstudio = {"url": "<URL>", "headers": {"Authorization": "Bearer <TOKEN>"}}` |
| `opencode` | `~/.config/opencode/opencode.json` | `mcp.openresearchstudio = {"type": "remote", "url": "<URL>", "headers": {"Authorization": "Bearer <TOKEN>"}, "enabled": true}` |
| `gemini` | `~/.gemini/settings.json` | `mcpServers.openresearchstudio = {"httpUrl": "<URL>", "headers": {"Authorization": "Bearer <TOKEN>"}}` |
| `claude-desktop` | OS-native `claude_desktop_config.json` (`~/Library/Application Support/Claude/`, `%APPDATA%\Claude\`, or `~/.config/Claude/`) | `mcpServers.openresearchstudio = {"url": "<URL>", "headers": {"Authorization": "Bearer <TOKEN>"}}` |

For agents that only support **stdio**, configure `ors connect --url http://127.0.0.1:8790/mcp` with `ORS_TOKEN` in `env` (never pass `--token` on the command line where `ps` can see it).

---

## 7. Verify Live MCP Tools & Hand Off

1. Reload MCP servers in this harness (or tell the user to restart/open a new session if the harness loads MCP config only at startup).
2. Call `studio__list_projects` and `studio__get_host_resources` to confirm live end-to-end access.
3. Share a concise summary with the user:
   - Install method & version (`ors --version`)
   - Service/server URL: `http://127.0.0.1:8790/setup` (recommended first visit: choose research fields, check tool readiness, review optional network/MCP settings)
   - Which harness config file was updated and where its `.bak.*` backup sits
   - Any optional tools still missing (`pdftotext`, `pandoc`, `LaTeX`) with their copyable install commands

---

## 8. Troubleshooting, Upgrade & Uninstall

- **404 / cannot download release:** Check network access or whether the requested release tag exists (or run `gh auth login` if rate-limited), or use **Path B (From Source)**.
- **Port 8790 already in use:** Check if OpenResearchStudio is already running (`curl http://127.0.0.1:8790/healthz`), or pick another port (`ors start --port 8791`).
- **Headless keyring / Keychain unavailable (Linux servers, CI, SSH):** Set `ORS_VAULT_BACKEND=encrypted_file` before starting the server or running `ors doctor`.
- **Upgrading after installation:** `ors upgrade` (backs up `state.db` with SHA-256 checksum, tests migrations on a copy, installs verified GitHub Release wheel).
- **Rolling back:** `ors rollback` (verifies backup checksum and restores previous state).
- **Uninstalling:** `ors service uninstall` then `uv tool uninstall openresearchstudio` (projects and `state.db` are preserved).
