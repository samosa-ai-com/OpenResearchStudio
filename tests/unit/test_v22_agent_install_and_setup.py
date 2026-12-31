"""Unit tests for `ors setup-agent`, `GET /api/v1/studio/doctor`, and `docs/AGENT_INSTALL.md`."""

from __future__ import annotations

import io
import json
import os
import stat
import sys
import tomllib
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from httpx import ASGITransport, AsyncClient

from openresearchstudio.app import create_gateway_app
from openresearchstudio.cli.connect import EXIT_CONFIG_ERROR, EXIT_ERROR, EXIT_OK
from openresearchstudio.cli.doctor import run_live_host_doctor
from openresearchstudio.cli.main import main as cli_main
from openresearchstudio.cli.setup_agent import (
    SUPPORTED_CLIENTS,
    merge_codex_toml,
    merge_json_config,
    normalize_urls,
    resolve_default_config_path,
    run_setup_agent,
)
from openresearchstudio.config import EnvConfig

REPO_ROOT = Path(__file__).resolve().parents[2]


def _make_args(**overrides: object) -> SimpleNamespace:
    defaults: dict[str, object] = {
        "client": "cursor",
        "list_clients": False,
        "url": "http://127.0.0.1:8790",
        "role": "lead-researcher",
        "machine": "local",
        "server_name": "openresearchstudio",
        "token": None,
        "use_env_token": False,
        "label": None,
        "config_path": None,
        "data_dir": None,
        "dry_run": False,
        "print_only": False,
        "no_backup": False,
        "verify": False,
        "json_output": False,
    }
    defaults.update(overrides)
    return SimpleNamespace(**defaults)


def test_setup_agent_list_shows_all_clients() -> None:
    out = io.StringIO()
    err = io.StringIO()
    rc = run_setup_agent(_make_args(list_clients=True, json_output=True), stdout=out, stderr=err)
    assert rc == EXIT_OK
    payload = json.loads(out.getvalue())
    ids = [item["client"] for item in payload["clients"]]
    assert ids == list(SUPPORTED_CLIENTS)
    assert len(ids) == 7


def test_setup_agent_dry_run_does_not_write_or_touch_db(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    cfg_path = tmp_path / "cursor" / "mcp.json"
    out = io.StringIO()
    rc = run_setup_agent(
        _make_args(
            client="cursor",
            config_path=str(cfg_path),
            data_dir=str(data_dir),
            dry_run=True,
        ),
        stdout=out,
        stderr=io.StringIO(),
    )
    assert rc == EXIT_OK
    assert "<REDACTED_ORS_TOKEN>" in out.getvalue()
    assert not cfg_path.exists()
    assert not (data_dir / "state.db").exists()


@pytest.mark.parametrize(
    ("client", "section", "url_key"),
    [
        ("claude-code", "mcpServers", "url"),
        ("cursor", "mcpServers", "url"),
        ("antigravity", "mcpServers", "serverUrl"),
        ("gemini", "mcpServers", "httpUrl"),
        ("opencode", "mcp", "url"),
        ("claude-desktop", "mcpServers", "url"),
    ],
)
def test_setup_agent_json_clients_merge_backup_and_secure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    client: str,
    section: str,
    url_key: str,
) -> None:
    monkeypatch.setenv("ORS_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("ORS_VAULT_BACKEND", "encrypted_file")

    cfg_path = tmp_path / f"{client}.json"
    existing = {
        "unrelated": True,
        section: {
            "other-server": {"command": "echo", "args": ["hello"]},
        },
    }
    cfg_path.write_text(json.dumps(existing, indent=2), encoding="utf-8")

    # Simulate stopped loopback server so offline DB minting path runs cleanly.
    with patch("openresearchstudio.cli.setup_agent._try_mint_via_live_api", return_value=(None, None, "unreachable")):
        out = io.StringIO()
        rc = run_setup_agent(
            _make_args(
                client=client,
                config_path=str(cfg_path),
                data_dir=str(tmp_path / "data"),
                json_output=True,
            ),
            stdout=out,
            stderr=io.StringIO(),
        )

    assert rc == EXIT_OK
    summary = json.loads(out.getvalue())
    assert summary["token_source"] == "local_db"
    assert summary["token_prefix"]
    # Raw bearer token must NEVER appear in JSON summary output.
    written = json.loads(cfg_path.read_text(encoding="utf-8"))
    assert written["unrelated"] is True
    assert "other-server" in written[section]
    entry = written[section]["openresearchstudio"]
    assert entry[url_key] == "http://127.0.0.1:8790/mcp"
    auth = entry["headers"]["Authorization"]
    assert auth.startswith("Bearer ")
    raw_token = auth.removeprefix("Bearer ")
    assert raw_token not in out.getvalue()

    if client == "opencode":
        assert entry["type"] == "remote"
        assert entry["enabled"] is True
        assert written["$schema"] == "https://opencode.ai/config.json"

    assert summary["backup_path"] is not None
    assert Path(summary["backup_path"]).is_file()

    if os.name == "posix":
        mode = stat.S_IMODE(cfg_path.stat().st_mode)
        assert mode == 0o600


def test_setup_agent_codex_toml_idempotent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ORS_DATA_DIR", str(tmp_path / "data"))
    cfg_path = tmp_path / "config.toml"
    cfg_path.write_text(
        '# Top comment\nmodel = "o4-mini"\n\n[mcp_servers.other]\nurl = "https://example.com/mcp"\n',
        encoding="utf-8",
    )

    first = merge_codex_toml(
        cfg_path.read_text(encoding="utf-8"),
        server_name="openresearchstudio",
        mcp_url="http://127.0.0.1:8790/mcp",
        token="tok_one",
    )
    second = merge_codex_toml(
        first,
        server_name="openresearchstudio",
        mcp_url="http://127.0.0.1:8790/mcp",
        token="tok_two",
    )
    parsed = tomllib.loads(second)
    assert parsed["model"] == "o4-mini"
    assert parsed["mcp_servers"]["other"]["url"] == "https://example.com/mcp"
    assert parsed["mcp_servers"]["openresearchstudio"]["url"] == "http://127.0.0.1:8790/mcp"
    assert parsed["mcp_servers"]["openresearchstudio"]["http_headers"]["Authorization"] == "Bearer tok_two"
    assert second.count("[mcp_servers.openresearchstudio]") == 1


def test_setup_agent_rejects_corrupt_json_without_clobbering(tmp_path: Path) -> None:
    cfg_path = tmp_path / "broken.json"
    cfg_path.write_text("{not valid json", encoding="utf-8")
    err = io.StringIO()
    rc = run_setup_agent(
        _make_args(
            client="cursor",
            config_path=str(cfg_path),
            data_dir=str(tmp_path / "data"),
            token="tok_explicit",
        ),
        stdout=io.StringIO(),
        stderr=err,
    )
    assert rc == EXIT_ERROR
    assert cfg_path.read_text(encoding="utf-8") == "{not valid json"


def test_setup_agent_non_loopback_requires_token(tmp_path: Path) -> None:
    err = io.StringIO()
    rc = run_setup_agent(
        _make_args(
            client="cursor",
            url="http://100.64.0.10:8790",
            config_path=str(tmp_path / "mcp.json"),
        ),
        stdout=io.StringIO(),
        stderr=err,
    )
    assert rc == EXIT_CONFIG_ERROR
    assert "token is required" in err.getvalue().lower()


def test_setup_agent_live_api_and_verify(tmp_path: Path) -> None:
    cfg_path = tmp_path / "claude.json"
    calls: list[tuple[str, str]] = []

    def fake_http(url: str, *, method: str = "GET", body=None, headers=None, timeout_s=5.0):
        calls.append((method, url))
        if url.endswith("/api/v1/agents"):
            return 200, json.dumps(
                {
                    "items": [
                        {
                            "id": "ag-1",
                            "machine_slug": "local",
                            "slug": "lead-researcher",
                        }
                    ]
                }
            )
        if url.endswith("/api/v1/agents/ag-1/tokens") and method == "POST":
            return 201, json.dumps(
                {
                    "token": "ors_live_secret_token",
                    "token_record": {"token_prefix": "ors_live_sec"},
                }
            )
        if url.endswith("/healthz"):
            return 200, json.dumps({"status": "ok"})
        if url.endswith("/mcp") and method == "POST":
            assert headers and headers["Authorization"] == "Bearer ors_live_secret_token"
            return 200, json.dumps({"jsonrpc": "2.0", "id": 1, "result": {"serverInfo": {}}})
        return 404, "{}"

    with patch("openresearchstudio.cli.setup_agent._http_json", side_effect=fake_http):
        out = io.StringIO()
        rc = run_setup_agent(
            _make_args(
                client="claude-code",
                config_path=str(cfg_path),
                verify=True,
                json_output=True,
            ),
            stdout=out,
            stderr=io.StringIO(),
        )

    assert rc == EXIT_OK
    payload = json.loads(out.getvalue())
    assert payload["token_source"] == "live_api"
    assert payload["verified"] is True
    assert "ors_live_secret_token" not in out.getvalue()
    assert any(u.endswith("/mcp") for _, u in calls)


def test_normalize_urls_and_default_paths() -> None:
    cfg = EnvConfig.from_env({"ORS_HOST": "0.0.0.0", "ORS_PORT": "9001"})
    base, mcp = normalize_urls(None, cfg)
    assert base == "http://127.0.0.1:9001"
    assert mcp == "http://127.0.0.1:9001/mcp"

    home = Path("/fakehome")
    assert (
        resolve_default_config_path("claude-desktop", home=home, platform="darwin")
        .as_posix()
        .endswith("Library/Application Support/Claude/claude_desktop_config.json")
    )
    assert "AppData" in str(
        resolve_default_config_path("claude-desktop", home=home, platform="win32", env={})
    )


def test_cli_main_exposes_setup_agent_list() -> None:
    assert cli_main(["setup-agent", "--list"]) == EXIT_OK


def test_merge_json_config_preserves_existing_keys() -> None:
    rendered = merge_json_config(
        json.dumps({"theme": "dark", "mcpServers": {"keep": {"url": "http://x"}}}),
        client="cursor",
        server_name="openresearchstudio",
        mcp_url="http://127.0.0.1:8790/mcp",
        token="tok",
    )
    data = json.loads(rendered)
    assert data["theme"] == "dark"
    assert data["mcpServers"]["keep"]["url"] == "http://x"
    assert data["mcpServers"]["openresearchstudio"]["url"] == "http://127.0.0.1:8790/mcp"


def test_live_host_doctor_omits_port_bind_and_secrets(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ORS_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("ORS_VAULT_BACKEND", "encrypted_file")

    env_cfg = EnvConfig.from_env()
    report = run_live_host_doctor(env_cfg, platform=sys.platform)
    names = [c["name"] for c in report["checks"]]
    assert "port_bind" not in names
    assert "python" in names
    assert "git" in names
    assert "bundled_assets" in names
    assert "research_tools" in names

    vault_check = next(c for c in report["checks"] if c["name"] == "vault")
    store_details = vault_check.get("details", {}).get("secret_store", {})
    assert "secret_names" not in store_details

    tools = {t["label"]: t for t in report["research_tools"]}
    assert {"pdftotext", "pandoc", "LaTeX"} <= set(tools.keys())
    for tool in tools.values():
        assert isinstance(tool["install_command"], str) and tool["install_command"]


async def test_studio_doctor_http_endpoint_uses_app_data_dir(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data_dir = tmp_path / "app_data"
    monkeypatch.setenv("ORS_DATA_DIR", str(data_dir))
    monkeypatch.setenv("ORS_VAULT_BACKEND", "encrypted_file")

    app = create_gateway_app(config=EnvConfig.from_env())
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:8790") as client:
            resp = await client.get("/api/v1/studio/doctor")
            assert resp.status_code == 200
            body = resp.json()
            assert "checks" in body
            assert "research_tools" in body
            assert not any(c["name"] == "port_bind" for c in body["checks"])
            db_check = next(c for c in body["checks"] if c["name"] == "database")
            assert str(data_dir) in db_check["details"]["db_path"]


def test_agent_install_doc_and_readme_integrity() -> None:
    agent_doc = (REPO_ROOT / "docs" / "AGENT_INSTALL.md").read_text(encoding="utf-8")
    for token in (
        "ors setup-agent",
        "ors doctor",
        "ors start",
        "ors service install",
        "scripts/install.sh",
        "scripts/install.ps1",
        *SUPPORTED_CLIENTS,
    ):
        assert token in agent_doc, f"docs/AGENT_INSTALL.md missing {token!r}"

    readme = (REPO_ROOT / "README.md").read_text(encoding="utf-8")
    assert "docs/AGENT_INSTALL.md" in readme
    assert "ors setup-agent" in readme
