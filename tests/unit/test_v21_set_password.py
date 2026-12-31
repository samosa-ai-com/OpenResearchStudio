"""`ors set-password` makes network access possible without opening the web UI first."""

from __future__ import annotations

import asyncio
import io
from pathlib import Path

import pytest

from openresearchstudio.auth.admin import AdminAuthService
from openresearchstudio.cli.main import main
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.repositories import AdminAuthRepository, AdminSessionRepository


@pytest.fixture(autouse=True)
def _data_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ORS_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("ORS_VAULT_BACKEND", "encrypted_file")
    monkeypatch.setenv("ORS_DISABLE_UPDATE_CHECK", "1")
    monkeypatch.delenv("ORS_NO_AUTH", raising=False)


def _with_auth(tmp_path: Path, action: str, value: str = "") -> object:
    async def run() -> object:
        conn = await open_connection(tmp_path / "state.db")
        try:
            service = AdminAuthService(AdminAuthRepository(conn), AdminSessionRepository(conn))
            if action == "verify":
                return await service.verify_password(value)
            if action == "issue":
                await service.issue_session_cookie()
                await conn.commit()
            return len(await service.list_active_sessions())
        finally:
            await conn.close()

    return asyncio.run(run())


def test_piped_password_is_saved_and_signs_everyone_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr("sys.stdin", io.StringIO("first pass\n"))
    assert main(["set-password"]) == 0
    assert _with_auth(tmp_path, "verify", "first pass") is True
    assert _with_auth(tmp_path, "issue") == 1

    monkeypatch.setattr("sys.stdin", io.StringIO("second pass\r\n"))
    assert main(["set-password"]) == 0
    assert _with_auth(tmp_path, "verify", "second pass") is True
    assert _with_auth(tmp_path, "count") == 0
    assert "second pass" not in capsys.readouterr().out


@pytest.mark.parametrize("bad", ["", " " * 10, "short", "x" * 257])
def test_passwords_the_web_ui_would_refuse_are_refused(monkeypatch: pytest.MonkeyPatch, bad: str) -> None:
    monkeypatch.setattr("sys.stdin", io.StringIO(f"{bad}\n"))
    assert main(["set-password"]) == 1


def test_network_access_without_a_password_explains_what_to_do(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["serve", "--host", "0.0.0.0", "--port", "18799"]) == 2
    err = capsys.readouterr().err
    assert "ors set-password" in err and "Traceback" not in err
