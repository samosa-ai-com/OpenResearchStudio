"""`ors set-password`: set the admin password without the web UI.

Needed where the UI cannot be opened first, such as a container or a remote server: access
from other devices is refused until a password exists.
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import os
import sys

from openresearchstudio.auth.admin import AdminAuthService
from openresearchstudio.cli.connect import EXIT_CONFIG_ERROR, EXIT_ERROR, EXIT_OK
from openresearchstudio.config import EnvConfig, ensure_data_dir
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.db.repositories import (
    AdminAuthRepository,
    AdminSessionRepository,
    AdminSessionType,
)

# Same limits as the password form in the web UI.
MIN_LENGTH = 8
MAX_LENGTH = 256


def _read_password() -> str | None:
    """Prompt twice on a terminal; otherwise read one line from standard input."""
    if not sys.stdin.isatty():
        return sys.stdin.readline().rstrip("\r\n")
    first = getpass.getpass("New admin password: ")
    if getpass.getpass("Repeat password: ") != first:
        return None
    return first


async def _save_password(cfg: EnvConfig, password: str) -> None:
    ensure_data_dir(cfg.data_dir)
    await run_migrations(cfg.db_path)
    conn = await open_connection(cfg.db_path)
    try:
        sessions = AdminSessionRepository(conn)
        service = AdminAuthService(AdminAuthRepository(conn), sessions)
        await service.set_password(password)
        # As in the web UI: browsers sign in again, while personal access tokens keep working.
        for session in await service.list_active_sessions(session_type=AdminSessionType.COOKIE):
            await service.revoke_session(session.id)
        await conn.commit()
    finally:
        await conn.close()


def run_set_password(args: argparse.Namespace) -> int:
    if args.data_dir:
        os.environ["ORS_DATA_DIR"] = args.data_dir
    try:
        cfg = EnvConfig.from_env()
    except ValueError as exc:
        print(f"ors set-password: configuration error: {exc}", file=sys.stderr)
        return EXIT_CONFIG_ERROR
    try:
        password = _read_password()
    except (EOFError, KeyboardInterrupt):
        print("\nNo password was set.", file=sys.stderr)
        return EXIT_ERROR
    if password is None:
        print("The passwords do not match. No password was set.", file=sys.stderr)
        return EXIT_ERROR
    if not password.strip() or not MIN_LENGTH <= len(password) <= MAX_LENGTH:
        print(
            f"The password must have {MIN_LENGTH} to {MAX_LENGTH} characters. No password was set.",
            file=sys.stderr,
        )
        return EXIT_ERROR
    asyncio.run(_save_password(cfg, password))
    print("Admin password set. Browsers that were signed in have to sign in again.")
    return EXIT_OK


__all__ = ["run_set_password"]
