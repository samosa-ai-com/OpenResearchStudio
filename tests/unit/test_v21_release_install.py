"""`ors upgrade` and `ors rollback` install only checksum-verified GitHub release wheels."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import io
import subprocess
from collections.abc import Mapping, Sequence
from pathlib import Path

import httpx
import pytest

from openresearchstudio.cli.release_source import (
    ReleaseError,
    find_release,
    make_client,
    normalize_version,
)
from openresearchstudio.cli.upgrade import (
    create_sqlite_backup_with_checksum,
    run_rollback,
    run_upgrade,
)
from openresearchstudio.db.migrator import run_migrations

WHEEL = b"wheel bytes"
API = "https://api.github.com/repos/samosa-ai-com/OpenResearchStudio/releases"


class FakeGitHub:
    """Serves one release, redirecting downloads to another host as GitHub does."""

    def __init__(self, version: str = "9.9.9", *, checksum: str | None = None) -> None:
        self.version = version
        self.wheel = f"openresearchstudio-{version}-py3-none-any.whl"
        self.checksum = checksum or hashlib.sha256(WHEEL).hexdigest()
        self.auth_by_host: dict[str, set[str | None]] = {}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.auth_by_host.setdefault(request.url.host, set()).add(request.headers.get("authorization"))
        path = request.url.path
        if path.endswith(("/releases/latest", f"/releases/tags/v{self.version}")):
            assets = [{"name": n, "url": f"{API}/assets/{n}"} for n in (self.wheel, "SHA256SUMS")]
            return httpx.Response(200, json={"tag_name": f"v{self.version}", "assets": assets})
        if "/assets/" in path:
            return httpx.Response(302, headers={"location": f"https://files.example/{path.rsplit('/', 1)[1]}"})
        if request.url.host == "files.example":
            body = WHEEL if path.endswith(".whl") else f"{self.checksum}  {self.wheel}\n".encode()
            return httpx.Response(200, content=body)
        return httpx.Response(404)


class Harness:
    def __init__(self, tmp_path: Path, github: FakeGitHub) -> None:
        self.data_dir = tmp_path / "data"
        self.env = {"ORS_DATA_DIR": str(self.data_dir), "GH_TOKEN": "secret-token"}
        self.transport = httpx.MockTransport(github)
        self.commands: list[list[str]] = []
        self.out, self.err = io.StringIO(), io.StringIO()
        self.home = tmp_path / "home"

    def runner(self, cmd: Sequence[str], env: Mapping[str, str] | None = None) -> subprocess.CompletedProcess[str]:
        self.commands.append(list(cmd))
        return subprocess.CompletedProcess(args=list(cmd), returncode=0, stdout="", stderr="")

    def run(self, func: object, platform: str = "linux", **args: object) -> int:
        return func(  # type: ignore[operator]
            argparse.Namespace(**args),
            env=self.env,
            stdout=self.out,
            stderr=self.err,
            command_runner=self.runner,
            transport=self.transport,
            platform=platform,
            home=self.home,
        )


def test_upgrade_installs_the_verified_wheel_and_protects_the_token(tmp_path: Path) -> None:
    github = FakeGitHub()
    h = Harness(tmp_path, github)
    assert h.run(run_upgrade) == 0, h.err.getvalue()
    wheel = h.data_dir / "downloads" / github.wheel
    assert wheel.read_bytes() == WHEEL
    assert h.commands == [["uv", "tool", "install", "--python", "3.12", "--force", str(wheel)]]
    assert github.auth_by_host["api.github.com"] == {"Bearer secret-token"}
    assert github.auth_by_host["files.example"] == {None}


def test_upgrade_with_a_bad_checksum_installs_nothing(tmp_path: Path) -> None:
    h = Harness(tmp_path, FakeGitHub(checksum="0" * 64))
    assert h.run(run_upgrade) == 1
    assert "Checksum mismatch" in h.err.getvalue()
    assert h.commands == []
    assert not (h.data_dir / "downloads").exists()


def test_upgrade_dry_run_downloads_nothing(tmp_path: Path) -> None:
    github = FakeGitHub()
    h = Harness(tmp_path, github)
    assert h.run(run_upgrade, dry_run=True) == 0
    assert github.wheel in h.out.getvalue()
    assert h.commands == [] and "files.example" not in github.auth_by_host


def test_upgrade_on_windows_leaves_the_final_step_to_the_user(tmp_path: Path) -> None:
    h = Harness(tmp_path, FakeGitHub())
    assert h.run(run_upgrade, platform="win32") == 0
    assert not any(cmd[0] == "uv" for cmd in h.commands)
    assert "uv tool install" in h.out.getvalue()


def test_missing_release_explains_auth_hint(tmp_path: Path) -> None:
    h = Harness(tmp_path, FakeGitHub())
    assert h.run(run_upgrade, version="1.2.3") == 1
    assert "gh auth login" in h.err.getvalue()


@pytest.mark.parametrize("bad", ["", "latest", "../../etc", "1.0", "1.0.0/../x"])
def test_invalid_versions_are_rejected(bad: str) -> None:
    with pytest.raises(ReleaseError):
        normalize_version(bad)


def test_release_without_checksums_is_refused() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        name = "openresearchstudio-1.0.0-py3-none-any.whl"
        return httpx.Response(200, json={"tag_name": "v1.0.0", "assets": [{"name": name, "url": f"{API}/a"}]})

    with make_client(None, httpx.MockTransport(handler)) as client, pytest.raises(ReleaseError, match="SHA256SUMS"):
        find_release(client)


def _make_backup(data_dir: Path, version: str) -> bytes:
    db = data_dir / "state.db"
    asyncio.run(run_migrations(db))
    create_sqlite_backup_with_checksum(db, data_dir / "backups", version_label=version)
    db.write_bytes(b"newer database")
    return db.read_bytes()


def test_rollback_changes_nothing_when_the_old_version_is_unavailable(tmp_path: Path) -> None:
    h = Harness(tmp_path, FakeGitHub(version="9.9.9"))
    before = _make_backup(h.data_dir, "0.20.0")
    assert h.run(run_rollback) == 1
    assert "Nothing was changed" in h.err.getvalue()
    assert (h.data_dir / "state.db").read_bytes() == before
    assert h.commands == []


def test_rollback_restores_the_database_and_old_version(tmp_path: Path) -> None:
    github = FakeGitHub(version="0.20.0")
    h = Harness(tmp_path, github)
    before = _make_backup(h.data_dir, "0.20.0")
    assert h.run(run_rollback) == 0, h.err.getvalue()
    assert (h.data_dir / "state.db").read_bytes() != before
    assert h.commands[-1][-1].endswith(github.wheel)
