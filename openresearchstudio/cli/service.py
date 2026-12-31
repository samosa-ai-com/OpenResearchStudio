"""`ors service`: start OpenResearchStudio automatically when the user logs in.

Uses each system's per-user mechanism, so no administrator rights are needed:
a systemd user unit on Linux, a LaunchAgent on macOS, and the per-user Run key on Windows.
"""

from __future__ import annotations

import argparse
import json
import os
import plistlib
import subprocess
import sys
import time
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol, TextIO

from openresearchstudio.cli.connect import EXIT_CONFIG_ERROR, EXIT_ERROR, EXIT_OK
from openresearchstudio.cli.release_source import CommandRunner
from openresearchstudio.config import EnvConfig, ensure_data_dir

SYSTEMD_UNIT_NAME = "openresearchstudio.service"
LAUNCHD_LABEL = "dev.openresearchstudio"
WINDOWS_RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
WINDOWS_RUN_VALUE = "OpenResearchStudio"
SERVICE_LOG_NAME = "service.log"


class RunKey(Protocol):
    """The per-user Windows Run key, or a stand-in for tests."""

    def get(self) -> str | None: ...
    def set(self, command: str) -> None: ...
    def delete(self) -> None: ...


class WindowsRunKey:
    """Reads and writes ``HKCU\\...\\Run\\OpenResearchStudio``."""

    def __init__(self, value_name: str = WINDOWS_RUN_VALUE) -> None:
        import winreg

        self._winreg: Any = winreg
        self._value_name = value_name

    def _open(self, access: int) -> Any:
        return self._winreg.CreateKeyEx(self._winreg.HKEY_CURRENT_USER, WINDOWS_RUN_KEY, 0, access)

    def get(self) -> str | None:
        with self._open(self._winreg.KEY_READ) as key:
            try:
                return str(self._winreg.QueryValueEx(key, self._value_name)[0])
            except FileNotFoundError:
                return None

    def set(self, command: str) -> None:
        with self._open(self._winreg.KEY_SET_VALUE) as key:
            self._winreg.SetValueEx(key, self._value_name, 0, self._winreg.REG_SZ, command)

    def delete(self) -> None:
        with self._open(self._winreg.KEY_SET_VALUE) as key:
            try:
                self._winreg.DeleteValue(key, self._value_name)
            except FileNotFoundError:
                pass


def _run(cmd: Sequence[str], env: Mapping[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        list(cmd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
        env=None if env is None else dict(env),
        timeout=60,
    )


def _spawn_detached(cmd: Sequence[str]) -> None:
    flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    subprocess.Popen(
        list(cmd),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        close_fds=True,
        creationflags=flags,
    )


def is_ors_running(url: str, *, timeout_s: float = 1.0) -> bool:
    """True when an OpenResearchStudio server, and not some other program, answers at ``url``."""
    try:
        with urllib.request.urlopen(f"{url}/healthz", timeout=timeout_s) as resp:  # noqa: S310
            payload = json.loads(resp.read(4096))
    except (OSError, ValueError):
        return False
    return isinstance(payload, dict) and {"status", "version", "uptime_s"} <= payload.keys()


@dataclass(slots=True)
class ServiceContext:
    """Everything the service commands touch outside this process, so tests can replace it."""

    platform: str = field(default_factory=lambda: sys.platform)
    home: Path = field(default_factory=Path.home)
    env: Mapping[str, str] = field(default_factory=lambda: dict(os.environ))
    python: str = field(default_factory=lambda: sys.executable)
    runner: CommandRunner = _run
    spawn: Callable[[Sequence[str]], None] = _spawn_detached
    run_key: RunKey | None = None
    is_running: Callable[[str], bool] = is_ors_running
    start_timeout_s: float = 30.0
    out: TextIO = field(default_factory=lambda: sys.stdout)
    err: TextIO = field(default_factory=lambda: sys.stderr)

    def windows_run_key(self) -> RunKey:
        return WindowsRunKey() if self.run_key is None else self.run_key

    @property
    def systemd_unit_path(self) -> Path:
        xdg = self.env.get("XDG_CONFIG_HOME", "").strip()
        root = Path(os.path.expanduser(xdg)) if xdg else self.home / ".config"
        return root / "systemd" / "user" / SYSTEMD_UNIT_NAME

    @property
    def launchd_plist_path(self) -> Path:
        return self.home / "Library" / "LaunchAgents" / f"{LAUNCHD_LABEL}.plist"


def _serve_command(ctx: ServiceContext, cfg: EnvConfig, args: argparse.Namespace) -> list[str]:
    python = ctx.python
    if ctx.platform == "win32":
        # pythonw.exe runs without opening a console window at every login.
        windowless = Path(python).with_name("pythonw.exe")
        python = str(windowless) if windowless.is_file() else python
    cmd = [python, "-m", "openresearchstudio", "serve", "--data-dir", str(cfg.data_dir.resolve())]
    cmd += ["--log-file", str((cfg.data_dir / "logs" / SERVICE_LOG_NAME).resolve())]
    if args.host:
        cmd += ["--host", args.host]
    if args.port:
        cmd += ["--port", str(args.port)]
    if args.lan:
        cmd.append("--lan")
    return cmd


def _systemd_quote(value: str, *, in_command: bool = True) -> str:
    escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%")
    if in_command:  # systemd expands $VAR in ExecStart= but not in Environment=
        escaped = escaped.replace("$", "$$")
    return f'"{escaped}"'


def render_systemd_unit(cmd: Sequence[str], path_env: str) -> str:
    # PATH is copied because user services do not read shell profiles, where tools such as
    # pandoc, LaTeX, and npx are often added.
    path_line = _systemd_quote(f"PATH={path_env}", in_command=False)
    return (
        "[Unit]\n"
        "Description=OpenResearchStudio\n"
        "After=network.target\n"
        "StartLimitIntervalSec=60\n"
        "StartLimitBurst=5\n\n"
        "[Service]\n"
        f"ExecStart={' '.join(_systemd_quote(part) for part in cmd)}\n"
        f"Environment={path_line}\n"
        "Restart=on-failure\n"
        "RestartSec=3\n\n"
        "[Install]\n"
        "WantedBy=default.target\n"
    )


def render_launchd_plist(cmd: Sequence[str], path_env: str) -> bytes:
    return plistlib.dumps(
        {
            "Label": LAUNCHD_LABEL,
            "ProgramArguments": list(cmd),
            "EnvironmentVariables": {"PATH": path_env},
            "RunAtLoad": True,
            "KeepAlive": {"SuccessfulExit": False},
            "ThrottleInterval": 10,
        }
    )


def _launchd_domain() -> str:
    return f"gui/{os.getuid() if sys.platform != 'win32' else 501}"


def _must_run(ctx: ServiceContext, cmd: Sequence[str]) -> None:
    proc = ctx.runner(cmd, ctx.env)
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout).strip()
        raise RuntimeError(f"`{' '.join(cmd)}` failed (exit {proc.returncode}): {detail}")


def _is_installed(ctx: ServiceContext) -> bool:
    if ctx.platform == "win32":
        return ctx.windows_run_key().get() is not None
    path = ctx.launchd_plist_path if ctx.platform == "darwin" else ctx.systemd_unit_path
    return path.is_file()


def _install(ctx: ServiceContext, cmd: list[str]) -> None:
    path_env = ctx.env.get("PATH", os.defpath)
    if ctx.platform == "win32":
        ctx.windows_run_key().set(subprocess.list2cmdline(cmd))
        ctx.spawn(cmd)
    elif ctx.platform == "darwin":
        plist = ctx.launchd_plist_path
        plist.parent.mkdir(parents=True, exist_ok=True)
        plist.write_bytes(render_launchd_plist(cmd, path_env))
        ctx.runner(["launchctl", "bootout", f"{_launchd_domain()}/{LAUNCHD_LABEL}"], ctx.env)
        _must_run(ctx, ["launchctl", "bootstrap", _launchd_domain(), str(plist)])
    else:
        unit = ctx.systemd_unit_path
        unit.parent.mkdir(parents=True, exist_ok=True)
        unit.write_text(render_systemd_unit(cmd, path_env), encoding="utf-8")
        _must_run(ctx, ["systemctl", "--user", "daemon-reload"])
        _must_run(ctx, ["systemctl", "--user", "enable", SYSTEMD_UNIT_NAME])
        _must_run(ctx, ["systemctl", "--user", "restart", SYSTEMD_UNIT_NAME])


def _uninstall(ctx: ServiceContext) -> None:
    if ctx.platform == "win32":
        ctx.windows_run_key().delete()
    elif ctx.platform == "darwin":
        ctx.runner(["launchctl", "bootout", f"{_launchd_domain()}/{LAUNCHD_LABEL}"], ctx.env)
        ctx.launchd_plist_path.unlink(missing_ok=True)
    else:
        ctx.runner(["systemctl", "--user", "disable", "--now", SYSTEMD_UNIT_NAME], ctx.env)
        ctx.systemd_unit_path.unlink(missing_ok=True)
        ctx.runner(["systemctl", "--user", "daemon-reload"], ctx.env)


def _wait_until_running(ctx: ServiceContext, url: str) -> bool:
    deadline = time.monotonic() + ctx.start_timeout_s
    while time.monotonic() < deadline:
        if ctx.is_running(url):
            return True
        time.sleep(0.25)
    return False


def run_service(args: argparse.Namespace, *, context: ServiceContext | None = None) -> int:
    """CLI handler for ``ors service install|uninstall|status``."""
    ctx = context or ServiceContext()
    if not (ctx.platform.startswith("linux") or ctx.platform in {"darwin", "win32"}):
        print(f"ors service: not supported on {ctx.platform}", file=ctx.err)
        return EXIT_CONFIG_ERROR
    try:
        cfg = EnvConfig.from_env(ctx.env)
    except ValueError as exc:
        print(f"ors service: configuration error: {exc}", file=ctx.err)
        return EXIT_CONFIG_ERROR

    host = getattr(args, "host", None) or cfg.host or "127.0.0.1"
    port = getattr(args, "port", None) or cfg.port or 8790
    url = f"http://{'127.0.0.1' if host in {'0.0.0.0', '::'} else host}:{port}"
    log_path = cfg.data_dir / "logs" / SERVICE_LOG_NAME

    if args.service_command == "status":
        installed = _is_installed(ctx)
        print(f"Starts on login: {'yes' if installed else 'no'}", file=ctx.out)
        print(f"Running at {url}: {'yes' if ctx.is_running(url) else 'no'}", file=ctx.out)
        return EXIT_OK

    try:
        if args.service_command == "uninstall":
            if not _is_installed(ctx):
                print("OpenResearchStudio is not set to start on login.", file=ctx.out)
                return EXIT_OK
            _uninstall(ctx)
            print("OpenResearchStudio will no longer start on login. Your data was not changed.", file=ctx.out)
            if ctx.platform == "win32":
                print("If it is running now, it keeps running until you sign out.", file=ctx.out)
            return EXIT_OK

        if not _is_installed(ctx) and ctx.is_running(url):
            print(f"OpenResearchStudio is already running at {url}. Stop it, then try again.", file=ctx.err)
            return EXIT_ERROR
        args.host, args.port = getattr(args, "host", None) or cfg.host, port
        ensure_data_dir(cfg.data_dir)
        log_path.parent.mkdir(parents=True, exist_ok=True)
        _install(ctx, _serve_command(ctx, cfg, args))
    except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
        print(f"ors service: {exc}", file=ctx.err)
        return EXIT_ERROR

    if not _wait_until_running(ctx, url):
        print(
            f"OpenResearchStudio is set to start on login but is not answering at {url} yet. "
            f"Check the log: {log_path}",
            file=ctx.err,
        )
        return EXIT_ERROR
    print(f"OpenResearchStudio is running at {url} and will start when you log in.", file=ctx.out)
    print(f"Log: {log_path}\nTo turn this off: ors service uninstall", file=ctx.out)
    return EXIT_OK


__all__ = [
    "ServiceContext",
    "is_ors_running",
    "render_launchd_plist",
    "render_systemd_unit",
    "run_service",
]
