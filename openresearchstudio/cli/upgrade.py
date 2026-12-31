"""Explicit CLI upgrade and rollback commands (``openresearchstudio upgrade`` / ``rollback``).

Never performs silent background updates. Installs only from GitHub Releases (or a local
``--wheel``) after verifying the wheel's checksum. Always creates a verified SQLite
online backup with a SHA-256 checksum file before mutating the database or
running ``uv tool install``.

Exit codes:
    0: Upgrade or rollback succeeded (or ``--dry-run`` completed).
    1: Checksum verification, migration, backup, or ``uv tool install`` failure.
    2: Invalid configuration or CLI arguments.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal, TextIO

import httpx

from openresearchstudio import __version__
from openresearchstudio.cli.connect import EXIT_CONFIG_ERROR, EXIT_ERROR, EXIT_OK
from openresearchstudio.cli.release_source import (
    CommandRunner,
    ReleaseError,
    download_wheel,
    find_release,
    find_token,
    make_client,
)
from openresearchstudio.cli.service import LAUNCHD_LABEL, SYSTEMD_UNIT_NAME, WindowsRunKey
from openresearchstudio.config import EnvConfig, enforce_private_dir_mode, enforce_private_file_mode
from openresearchstudio.db.migrator import run_migrations

DOWNLOADS_DIR_NAME = "downloads"

ServiceKind = Literal["systemd", "launchd", "schtasks", "login", "none"]

_SHA256_LINE_RE = re.compile(r"^([0-9a-fA-F]{64})(?:\s+\*?(.+))?$")
_BACKUP_VER_RE = re.compile(r"^state\.db\.pre-([A-Za-z0-9._-]+?)(?:-\d{8}T\d{6}Z)?\.bak$")


@dataclass(frozen=True, slots=True)
class BackupArtifact:
    """SQLite online backup file and its companion SHA-256 checksum file."""

    backup_path: Path
    checksum_path: Path
    sha256_hex: str


@dataclass(frozen=True, slots=True)
class ServiceInfo:
    """Detected OS user-service manager and restart command."""

    kind: ServiceKind
    restart_command: tuple[str, ...]
    instruction: str


def _default_command_runner(
    cmd: Sequence[str], env: Mapping[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    merged_env = dict(os.environ) if env is None else dict(env)
    return subprocess.run(
        list(cmd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
        env=merged_env,
        timeout=600,
    )


def compute_sha256(path: Path) -> str:
    """Compute lowercase SHA-256 hex digest for ``path``."""
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(65536):
            h.update(chunk)
    return h.hexdigest()


def parse_checksum_file(checksum_path: Path) -> str:
    """Parse and validate a ``.sha256`` file, raising ``ValueError`` if malformed."""
    if not checksum_path.is_file():
        raise ValueError(f"Checksum file does not exist: {checksum_path}")
    raw = checksum_path.read_text(encoding="utf-8").strip()
    if not raw:
        raise ValueError(f"Checksum file is empty: {checksum_path}")
    first_line = raw.splitlines()[0].strip()
    match = _SHA256_LINE_RE.match(first_line)
    if match is None:
        raise ValueError(f"Malformed SHA-256 checksum in {checksum_path}: {first_line!r}")
    return match.group(1).lower()


def verify_backup_checksum(backup_path: Path, checksum_path: Path) -> str:
    """Verify ``backup_path`` against ``checksum_path``; return digest or raise ``ValueError``."""
    if not backup_path.is_file():
        raise ValueError(f"Backup file does not exist: {backup_path}")
    expected = parse_checksum_file(checksum_path)
    actual = compute_sha256(backup_path)
    if actual != expected:
        raise ValueError(
            f"Checksum mismatch for {backup_path.name}: expected {expected}, got {actual}"
        )
    return actual


def create_sqlite_backup_with_checksum(
    db_path: Path,
    backups_dir: Path,
    *,
    version_label: str,
    now_utc: datetime | None = None,
) -> BackupArtifact:
    """Create ``state.db.pre-<version>-<ts>.bak`` via SQLite online backup + ``.sha256``."""
    if not db_path.is_file():
        raise FileNotFoundError(f"Database file does not exist: {db_path}")

    backups_dir.mkdir(parents=True, exist_ok=True)
    enforce_private_dir_mode(backups_dir)

    ts = (datetime.now(UTC) if now_utc is None else now_utc).strftime("%Y%m%dT%H%M%SZ")
    safe_ver = re.sub(r"[^A-Za-z0-9._-]", "_", version_label.lstrip("v") or "unknown")
    backup_path = backups_dir / f"{db_path.name}.pre-{safe_ver}-{ts}.bak"
    checksum_path = backups_dir / f"{backup_path.name}.sha256"

    src = sqlite3.connect(db_path)
    try:
        dst = sqlite3.connect(backup_path)
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()

    enforce_private_file_mode(backup_path)
    digest = compute_sha256(backup_path)
    checksum_path.write_text(f"{digest}  {backup_path.name}\n", encoding="utf-8")
    enforce_private_file_mode(checksum_path)
    verify_backup_checksum(backup_path, checksum_path)

    return BackupArtifact(
        backup_path=backup_path,
        checksum_path=checksum_path,
        sha256_hex=digest,
    )


def restore_sqlite_backup(backup_path: Path, db_path: Path) -> None:
    """Restore ``backup_path`` to ``db_path`` using SQLite online backup."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    enforce_private_dir_mode(db_path.parent)

    tmp_restore = db_path.with_suffix(".restore.tmp")
    src = sqlite3.connect(backup_path)
    try:
        dst = sqlite3.connect(tmp_restore)
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()

    os.replace(tmp_restore, db_path)
    enforce_private_file_mode(db_path)


def _windows_login_entry() -> str | None:
    try:
        return WindowsRunKey().get()
    except (ImportError, OSError):
        return None


def detect_user_service(
    *,
    platform: str | None = None,
    home: Path | None = None,
    env: Mapping[str, str] | None = None,
    command_runner: CommandRunner | None = None,
    windows_run_key_reader: Callable[[], str | None] | None = None,
) -> ServiceInfo:
    """Detect whether a user-level gateway service unit is installed."""
    plat = sys.platform if platform is None else platform
    home_dir = Path.home() if home is None else home
    environ = os.environ if env is None else env

    if plat.startswith("linux"):
        xdg_cfg = environ.get("XDG_CONFIG_HOME", "").strip()
        cfg_root = Path(os.path.expanduser(xdg_cfg)) if xdg_cfg else (home_dir / ".config")
        unit_path = cfg_root / "systemd" / "user" / SYSTEMD_UNIT_NAME
        if unit_path.is_file():
            cmd = ("systemctl", "--user", "restart", SYSTEMD_UNIT_NAME)
            return ServiceInfo(
                kind="systemd",
                restart_command=cmd,
                instruction=f"Restart service with: {' '.join(cmd)}",
            )
    elif plat == "darwin":
        plist_path = home_dir / "Library" / "LaunchAgents" / f"{LAUNCHD_LABEL}.plist"
        if plist_path.is_file():
            # Guard with sys.platform != "win32" so pyright on Windows narrows typeshed os.getuid.
            uid = os.getuid() if sys.platform != "win32" else 501
            cmd = ("launchctl", "kickstart", "-k", f"gui/{uid}/{LAUNCHD_LABEL}")
            return ServiceInfo(
                kind="launchd",
                restart_command=cmd,
                instruction=f"Restart service with: {' '.join(cmd)}",
            )
    elif plat == "win32":
        runner = _default_command_runner if command_runner is None else command_runner
        try:
            probe = runner(("schtasks", "/Query", "/TN", "OpenResearchStudio"), env)
            if probe.returncode == 0:
                cmd = ("schtasks", "/Run", "/TN", "OpenResearchStudio")
                return ServiceInfo(
                    kind="schtasks",
                    restart_command=cmd,
                    instruction=(
                        "Restart Windows Scheduled Task 'OpenResearchStudio' "
                        "(or restart openresearchstudio serve)."
                    ),
                )
        except Exception:
            pass
        if (windows_run_key_reader or _windows_login_entry)():
            return ServiceInfo(
                kind="login",
                restart_command=(),
                instruction="OpenResearchStudio starts at your next login. To start it now, run: ors start",
            )

    return ServiceInfo(
        kind="none",
        restart_command=(),
        instruction="No user service detected; restart 'openresearchstudio serve' manually if running.",
    )


def _uv_install_command(wheel: str) -> list[str]:
    return ["uv", "tool", "install", "--python", "3.12", "--force", wheel]


def _print_windows_final_step(install_cmd: Sequence[str], out: TextIO) -> None:
    """Windows locks a running program's files, so the user runs the last step after it exits."""
    out.write(
        "Windows cannot replace OpenResearchStudio while it is running. To finish:\n"
        "  1. Stop OpenResearchStudio if it is running.\n"
        f"  2. Run: {subprocess.list2cmdline(install_cmd)}\n"
        "  3. Run: ors start\n"
    )
    out.flush()


def _find_latest_backup(backups_dir: Path) -> Path | None:
    if not backups_dir.is_dir():
        return None
    candidates = sorted(
        backups_dir.glob("state.db.pre-*.bak"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    return candidates[0] if candidates else None


def _infer_version_from_backup(backup_path: Path) -> str | None:
    match = _BACKUP_VER_RE.match(backup_path.name)
    if match is None:
        return None
    return match.group(1)


def _test_migrations_on_backup_copy(backup_path: Path) -> None:
    """Run migrations on a temporary copy of ``backup_path`` to verify safety."""
    with tempfile.TemporaryDirectory(prefix="ors-mig-check-") as tmp_dir:
        copy_path = Path(tmp_dir) / "state.db"
        shutil.copy2(backup_path, copy_path)
        asyncio.run(run_migrations(copy_path))


def run_upgrade(
    args: argparse.Namespace,
    *,
    env: Mapping[str, str] | None = None,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
    command_runner: CommandRunner | None = None,
    transport: httpx.BaseTransport | None = None,
    platform: str | None = None,
    home: Path | None = None,
) -> int:
    """CLI handler for ``openresearchstudio upgrade`` (and ``--rollback``)."""
    if getattr(args, "rollback", False):
        return run_rollback(
            args,
            env=env,
            stdout=stdout,
            stderr=stderr,
            command_runner=command_runner,
            transport=transport,
            platform=platform,
            home=home,
        )

    out = sys.stdout if stdout is None else stdout
    err = sys.stderr if stderr is None else stderr
    runner = _default_command_runner if command_runner is None else command_runner

    try:
        env_cfg = EnvConfig.from_env(env)
    except ValueError as exc:
        print(f"openresearchstudio upgrade: configuration error: {exc}", file=err)
        return EXIT_CONFIG_ERROR

    wheel_raw = getattr(args, "wheel", None)
    wheel_path = Path(wheel_raw) if wheel_raw else None
    if wheel_path is not None and not wheel_path.is_file():
        print(f"openresearchstudio upgrade: wheel file not found: {wheel_path}", file=err)
        return EXIT_CONFIG_ERROR

    dry_run = bool(getattr(args, "dry_run", False))
    restart_service = bool(getattr(args, "restart_service", False))
    service_info = detect_user_service(platform=platform, home=home, env=env)
    downloads_dir = env_cfg.data_dir / DOWNLOADS_DIR_NAME

    resolved_ver: str | None = None
    if wheel_path is None:
        try:
            with make_client(find_token(env, runner), transport) as client:
                release = find_release(client, getattr(args, "version", None))
                resolved_ver = release.version
                wheel_path = (
                    downloads_dir / release.wheel_name
                    if dry_run
                    else download_wheel(client, release, downloads_dir)
                )
        except ReleaseError as exc:
            print(f"openresearchstudio upgrade: {exc}", file=err)
            return EXIT_ERROR
        if not dry_run:
            out.write(f"Downloaded and verified {wheel_path.name}.\n")
    install_cmd = _uv_install_command(str(wheel_path))

    if dry_run:
        out.write(
            f"[dry-run] Would back up {env_cfg.db_path} to {env_cfg.backups_dir} "
            f"(pre-{__version__}) with SHA-256 checksum\n"
        )
        out.write("[dry-run] Would test migrations on backup copy\n")
        out.write(f"[dry-run] Would run: {' '.join(install_cmd)}\n")
        if resolved_ver:
            out.write(f"[dry-run] Target version: {resolved_ver}\n")
        out.write(f"[dry-run] {service_info.instruction}\n")
        out.flush()
        return EXIT_OK

    artifact: BackupArtifact | None = None
    if env_cfg.db_path.is_file():
        try:
            artifact = create_sqlite_backup_with_checksum(
                env_cfg.db_path,
                env_cfg.backups_dir,
                version_label=__version__,
            )
            out.write(
                f"Backup created & verified: {artifact.backup_path} "
                f"(sha256: {artifact.sha256_hex[:12]}...)\n"
            )
            _test_migrations_on_backup_copy(artifact.backup_path)
            out.write("Pre-upgrade migration check on backup copy passed.\n")
        except Exception as exc:
            print(f"openresearchstudio upgrade: backup/migration check failed: {exc}", file=err)
            return EXIT_ERROR
    else:
        out.write(f"No existing database at {env_cfg.db_path}; skipping DB backup.\n")

    if (sys.platform if platform is None else platform) == "win32":
        _print_windows_final_step(install_cmd, out)
        return EXIT_OK

    try:
        proc = runner(install_cmd, env)
    except Exception as exc:
        print(f"openresearchstudio upgrade: failed invoking uv: {exc}", file=err)
        return EXIT_ERROR

    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout).strip()
        print(
            f"openresearchstudio upgrade: uv tool install failed (exit {proc.returncode}): {detail}",
            file=err,
        )
        if artifact is not None:
            print(
                f"Database was not modified. Backup preserved at {artifact.backup_path}",
                file=err,
            )
        return EXIT_ERROR

    if env_cfg.db_path.is_file():
        try:
            asyncio.run(run_migrations(env_cfg.db_path))
        except Exception as exc:
            print(
                f"openresearchstudio upgrade: live DB migration failed: {exc}. "
                f"Run 'openresearchstudio rollback' to restore.",
                file=err,
            )
            return EXIT_ERROR

    out.write(f"Upgraded via: {' '.join(install_cmd)}\n")
    if restart_service and service_info.restart_command:
        try:
            svc_proc = runner(list(service_info.restart_command), env)
            if svc_proc.returncode != 0:
                print(
                    f"openresearchstudio upgrade: service restart failed (exit {svc_proc.returncode}): "
                    f"{(svc_proc.stderr or svc_proc.stdout).strip()}",
                    file=err,
                )
                return EXIT_ERROR
            out.write(f"Service restarted: {' '.join(service_info.restart_command)}\n")
        except Exception as exc:
            print(f"openresearchstudio upgrade: service restart failed: {exc}", file=err)
            return EXIT_ERROR
    else:
        out.write(f"{service_info.instruction}\n")

    out.flush()
    return EXIT_OK


def run_rollback(
    args: argparse.Namespace,
    *,
    env: Mapping[str, str] | None = None,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
    command_runner: CommandRunner | None = None,
    transport: httpx.BaseTransport | None = None,
    platform: str | None = None,
    home: Path | None = None,
) -> int:
    """CLI handler for ``openresearchstudio rollback`` / ``openresearchstudio upgrade --rollback``."""
    out = sys.stdout if stdout is None else stdout
    err = sys.stderr if stderr is None else stderr
    runner = _default_command_runner if command_runner is None else command_runner

    try:
        env_cfg = EnvConfig.from_env(env)
    except ValueError as exc:
        print(f"openresearchstudio rollback: configuration error: {exc}", file=err)
        return EXIT_CONFIG_ERROR

    backup_raw = getattr(args, "backup", None)
    backup_path = Path(backup_raw) if backup_raw else _find_latest_backup(env_cfg.backups_dir)
    if backup_path is None or not backup_path.is_file():
        print(
            f"openresearchstudio rollback: no backup found in {env_cfg.backups_dir}",
            file=err,
        )
        return EXIT_ERROR

    checksum_path = backup_path.parent / f"{backup_path.name}.sha256"
    try:
        digest = verify_backup_checksum(backup_path, checksum_path)
    except ValueError as exc:
        print(f"openresearchstudio rollback: checksum verification failed: {exc}", file=err)
        return EXIT_ERROR

    wheel_raw = getattr(args, "wheel", None)
    wheel_path = Path(wheel_raw) if wheel_raw else None
    if wheel_path is not None and not wheel_path.is_file():
        print(f"openresearchstudio rollback: wheel file not found: {wheel_path}", file=err)
        return EXIT_CONFIG_ERROR

    dry_run = bool(getattr(args, "dry_run", False))
    restart_service = bool(getattr(args, "restart_service", False))
    inferred_ver = _infer_version_from_backup(backup_path)
    service_info = detect_user_service(platform=platform, home=home, env=env)

    skip_reinstall = bool(getattr(args, "skip_reinstall", False))
    downloads_dir = env_cfg.data_dir / DOWNLOADS_DIR_NAME
    if wheel_path is None and inferred_ver and not skip_reinstall:
        # Get the old version before touching the database, so a failed download changes nothing.
        try:
            with make_client(find_token(env, runner), transport) as client:
                release = find_release(client, inferred_ver)
                wheel_path = (
                    downloads_dir / release.wheel_name
                    if dry_run
                    else download_wheel(client, release, downloads_dir)
                )
        except ReleaseError as exc:
            print(
                f"openresearchstudio rollback: {exc}\nNothing was changed. Use --wheel <file> to supply "
                "the previous version, or --skip-reinstall to restore only the database.",
                file=err,
            )
            return EXIT_ERROR
    install_cmd = _uv_install_command(str(wheel_path)) if wheel_path and not skip_reinstall else None

    if dry_run:
        out.write(
            f"[dry-run] Verified backup {backup_path} (sha256: {digest[:12]}...)\n"
        )
        out.write(f"[dry-run] Would restore {backup_path} -> {env_cfg.db_path}\n")
        if install_cmd is not None:
            out.write(f"[dry-run] Would run: {' '.join(install_cmd)}\n")
        out.write(f"[dry-run] {service_info.instruction}\n")
        out.flush()
        return EXIT_OK

    try:
        restore_sqlite_backup(backup_path, env_cfg.db_path)
        out.write(f"Restored database from {backup_path} (sha256 verified).\n")
    except Exception as exc:
        print(f"openresearchstudio rollback: failed restoring database: {exc}", file=err)
        return EXIT_ERROR

    if install_cmd is not None:
        if (sys.platform if platform is None else platform) == "win32":
            _print_windows_final_step(install_cmd, out)
            return EXIT_OK
        try:
            proc = runner(install_cmd, env)
        except Exception as exc:
            print(f"openresearchstudio rollback: failed invoking uv: {exc}", file=err)
            return EXIT_ERROR
        if proc.returncode != 0:
            detail = (proc.stderr or proc.stdout).strip()
            print(
                f"openresearchstudio rollback: uv tool install failed (exit {proc.returncode}): {detail}",
                file=err,
            )
            return EXIT_ERROR
        out.write(f"Reinstalled previous package via: {' '.join(install_cmd)}\n")

    if restart_service and service_info.restart_command:
        try:
            svc_proc = runner(list(service_info.restart_command), env)
            if svc_proc.returncode != 0:
                print(
                    f"openresearchstudio rollback: service restart failed (exit {svc_proc.returncode})",
                    file=err,
                )
                return EXIT_ERROR
            out.write(f"Service restarted: {' '.join(service_info.restart_command)}\n")
        except Exception as exc:
            print(f"openresearchstudio rollback: service restart failed: {exc}", file=err)
            return EXIT_ERROR
    else:
        out.write(f"{service_info.instruction}\n")

    out.flush()
    return EXIT_OK


__all__ = [
    "BackupArtifact",
    "CommandRunner",
    "ServiceInfo",
    "ServiceKind",
    "compute_sha256",
    "create_sqlite_backup_with_checksum",
    "detect_user_service",
    "parse_checksum_file",
    "restore_sqlite_backup",
    "run_rollback",
    "run_upgrade",
    "verify_backup_checksum",
]
