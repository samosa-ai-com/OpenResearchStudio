"""`ors service` and `ors start`: login items, log files, and an already running server."""

from __future__ import annotations

import argparse
import io
import os
import plistlib
import shutil
import socket
import subprocess
import sys
import time
from collections.abc import Iterator, Mapping, Sequence
from pathlib import Path
from unittest.mock import patch

import pytest

from openresearchstudio.cli.main import main
from openresearchstudio.cli.service import (
    ServiceContext,
    WindowsRunKey,
    is_ors_running,
    render_systemd_unit,
    run_service,
)
from openresearchstudio.cli.upgrade import detect_user_service


class FakeRunKey:
    def __init__(self) -> None:
        self.value: str | None = None

    def get(self) -> str | None:
        return self.value

    def set(self, command: str) -> None:
        self.value = command

    def delete(self) -> None:
        self.value = None


class Machine:
    """A pretend computer: the server counts as running once something has started it."""

    def __init__(self, tmp_path: Path, platform: str, *, fail: str = "") -> None:
        self.commands: list[list[str]] = []
        self.running = False
        self.fail = fail
        self.run_key = FakeRunKey()
        self.ctx = ServiceContext(
            platform=platform,
            home=tmp_path / "home",
            env={"ORS_DATA_DIR": str(tmp_path / "my data"), "PATH": "/opt/tex/bin:/usr/bin"},
            python="/opt/ors/bin/python",
            runner=self._run,
            spawn=self._spawn,
            run_key=self.run_key,
            is_running=lambda _url: self.running,
            start_timeout_s=0.3,
            out=io.StringIO(),
            err=io.StringIO(),
        )

    def _run(self, cmd: Sequence[str], env: Mapping[str, str] | None = None) -> subprocess.CompletedProcess[str]:
        self.commands.append(list(cmd))
        failed = bool(self.fail) and self.fail in cmd
        if not failed and ("restart" in cmd or "bootstrap" in cmd):
            self.running = True
        return subprocess.CompletedProcess(list(cmd), int(failed), stdout="", stderr="refused" if failed else "")

    def _spawn(self, cmd: Sequence[str]) -> None:
        self.commands.append(list(cmd))
        self.running = True

    def service(self, command: str, **kwargs: object) -> int:
        args = {"host": None, "port": None, "lan": False, **kwargs}
        return run_service(argparse.Namespace(service_command=command, **args), context=self.ctx)

    def installed(self) -> bool:
        info = detect_user_service(
            platform=self.ctx.platform,
            home=self.ctx.home,
            env=self.ctx.env,
            command_runner=lambda c, _e: subprocess.CompletedProcess(list(c), 1, "", ""),
            windows_run_key_reader=self.run_key.get,
        )
        return info.kind != "none"


@pytest.mark.parametrize("platform", ["linux", "darwin", "win32"])
def test_install_status_uninstall(tmp_path: Path, platform: str) -> None:
    m = Machine(tmp_path, platform)
    assert m.service("install", port=9001) == 0, m.ctx.err.getvalue()  # type: ignore[attr-defined]
    assert m.installed()
    assert m.service("status") == 0
    assert "Starts on login: yes" in m.ctx.out.getvalue()  # type: ignore[attr-defined]
    assert m.service("install", port=9001) == 0, "installing again should update, not fail"
    assert m.service("uninstall") == 0
    assert not m.installed()
    assert (tmp_path / "my data").is_dir(), "uninstall must keep the user's data"


def test_macos_agent_contents(tmp_path: Path) -> None:
    m = Machine(tmp_path, "darwin")
    assert m.service("install") == 0
    plist = plistlib.loads(m.ctx.launchd_plist_path.read_bytes())
    assert plist["ProgramArguments"][:4] == ["/opt/ors/bin/python", "-m", "openresearchstudio", "serve"]
    assert str((tmp_path / "my data").resolve()) in plist["ProgramArguments"]
    assert plist["EnvironmentVariables"]["PATH"] == "/opt/tex/bin:/usr/bin"


def test_failed_install_is_reported(tmp_path: Path) -> None:
    m = Machine(tmp_path, "linux", fail="enable")
    assert m.service("install") == 1
    assert "refused" in m.ctx.err.getvalue()  # type: ignore[attr-defined]


def test_install_refuses_to_fight_a_running_server(tmp_path: Path) -> None:
    m = Machine(tmp_path, "linux")
    m.running = True
    assert m.service("install") == 1
    assert m.commands == [] and not m.installed()


def test_install_points_to_the_log_when_the_server_does_not_answer(tmp_path: Path) -> None:
    m = Machine(tmp_path, "win32")
    m.ctx.spawn = lambda _cmd: None
    assert m.service("install", lan=True) == 1
    assert "service.log" in m.ctx.err.getvalue()  # type: ignore[attr-defined]
    assert m.run_key.value is not None and m.run_key.value.endswith("--lan")


@pytest.mark.skipif(not shutil.which("systemd-analyze"), reason="needs systemd")
def test_systemd_accepts_the_unit_with_awkward_paths(tmp_path: Path) -> None:
    unit = tmp_path / "openresearchstudio.service"
    cmd = [sys.executable, "-m", "openresearchstudio", "serve", "--data-dir", "/tmp/50% of $HOME \"x\""]
    unit.write_text(render_systemd_unit(cmd, "/usr/bin:/opt/my tools/bin"), encoding="utf-8")
    res = subprocess.run(
        ["systemd-analyze", "--user", "verify", str(unit)],
        capture_output=True, text=True, encoding="utf-8", check=False,
    )
    if "Failed to" in res.stderr and "bus" in res.stderr.lower():
        pytest.skip("no systemd user session here")
    assert "openresearchstudio.service" not in res.stderr, res.stderr


@pytest.mark.skipif(sys.platform != "win32", reason="Windows registry")
def test_windows_run_key_round_trip() -> None:
    key = WindowsRunKey(value_name="OpenResearchStudio-ci-test")
    try:
        key.set('"C:\\a b\\pythonw.exe" -m openresearchstudio serve')
        assert key.get() == '"C:\\a b\\pythonw.exe" -m openresearchstudio serve'
    finally:
        key.delete()
    assert key.get() is None
    key.delete()  # deleting twice is fine


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.fixture(scope="module")
def live_server(tmp_path_factory: pytest.TempPathFactory) -> Iterator[tuple[int, Path]]:
    """A real server started the way the login service starts it."""
    root = tmp_path_factory.mktemp("live")
    port, log = _free_port(), root / "logs" / "service.log"
    env = {**os.environ, "ORS_DISABLE_UPDATE_CHECK": "1", "ORS_VAULT_BACKEND": "encrypted_file"}
    env.pop("ORS_DATA_DIR", None)
    proc = subprocess.Popen(
        [sys.executable, "-m", "openresearchstudio", "serve", "--port", str(port)]
        + ["--data-dir", str(root / "data"), "--log-file", str(log)],
        env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.monotonic() + 45
        while not is_ors_running(f"http://127.0.0.1:{port}"):
            assert proc.poll() is None and time.monotonic() < deadline, (
                log.read_text(encoding="utf-8") if log.is_file() else "no log written"
            )
            time.sleep(0.1)
        yield port, root
    finally:
        proc.terminate()
        proc.wait(timeout=20)


def test_serve_uses_the_given_data_dir_and_log_file(live_server: tuple[int, Path]) -> None:
    _port, root = live_server
    assert (root / "data" / "state.db").is_file()
    assert "gateway.started" in (root / "logs" / "service.log").read_text(encoding="utf-8")


def test_start_opens_the_browser_when_already_running(
    live_server: tuple[int, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    port, _root = live_server
    with patch("openresearchstudio.cli.main.webbrowser.open") as opened:
        assert main(["start", "--port", str(port)]) == 0
    opened.assert_called_once_with(f"http://127.0.0.1:{port}")
    assert "already running" in capsys.readouterr().out


def test_start_explains_a_port_taken_by_another_program(capsys: pytest.CaptureFixture[str]) -> None:
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen(1)
        port = int(other.getsockname()[1])
        assert not is_ors_running(f"http://127.0.0.1:{port}", timeout_s=0.3)
        with patch("openresearchstudio.cli.main.is_ors_running", return_value=False):
            assert main(["start", "--no-browser", "--port", str(port)]) == 1
    assert "in use by another program" in capsys.readouterr().err
