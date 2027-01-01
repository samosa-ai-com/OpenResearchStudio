"""Loop-safe per-project, per-repo git, and per-DB-connection concurrency guards."""

from __future__ import annotations

import asyncio
import threading
import weakref
from pathlib import Path
from typing import Any

_MODULE_LOCK = threading.Lock()
_GIT_LOCKS: dict[str, threading.Lock] = {}
_LOOP_PROJECT_LOCKS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[str, asyncio.Lock]
] = weakref.WeakKeyDictionary()
_LOOP_FALLBACK_DB_LOCKS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[int, asyncio.Lock]
] = weakref.WeakKeyDictionary()
_CONN_DB_LOCKS: weakref.WeakKeyDictionary[
    Any, weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock]
] = weakref.WeakKeyDictionary()


def get_git_lock(project_root: Path) -> threading.Lock:
    """Return a process-wide threading.Lock scoped to one resolved project git repo."""
    key = str(Path(project_root).resolve())
    with _MODULE_LOCK:
        lock = _GIT_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _GIT_LOCKS[key] = lock
        return lock


def get_project_lock(project_id: str) -> asyncio.Lock:
    """Return an asyncio.Lock scoped to `(running_loop, project_id)`."""
    loop = asyncio.get_running_loop()
    with _MODULE_LOCK:
        per_loop = _LOOP_PROJECT_LOCKS.get(loop)
        if per_loop is None:
            per_loop = {}
            _LOOP_PROJECT_LOCKS[loop] = per_loop
        lock = per_loop.get(project_id)
        if lock is None:
            lock = asyncio.Lock()
            per_loop[project_id] = lock
        return lock


def get_db_write_lock(conn: Any) -> asyncio.Lock:
    """Return an asyncio.Lock scoped to `(conn, running_loop)` to serialize multi-statement writes."""
    loop = asyncio.get_running_loop()
    with _MODULE_LOCK:
        try:
            per_conn = _CONN_DB_LOCKS.get(conn)
            if per_conn is None:
                per_conn = weakref.WeakKeyDictionary()
                _CONN_DB_LOCKS[conn] = per_conn
            lock = per_conn.get(loop)
            if lock is None:
                lock = asyncio.Lock()
                per_conn[loop] = lock
            return lock
        except TypeError:
            # Fallback if a mock connection object is not weak-referenceable.
            per_loop = _LOOP_FALLBACK_DB_LOCKS.get(loop)
            if per_loop is None:
                per_loop = {}
                _LOOP_FALLBACK_DB_LOCKS[loop] = per_loop
            fb_key = id(conn)
            lock = per_loop.get(fb_key)
            if lock is None:
                lock = asyncio.Lock()
                per_loop[fb_key] = lock
            return lock


__all__ = [
    "get_db_write_lock",
    "get_git_lock",
    "get_project_lock",
]
