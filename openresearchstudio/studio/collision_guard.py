"""Human-edit collision grace lock (`typing_grace_ms`)."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass

DEFAULT_TYPING_GRACE_MS = 8000


@dataclass(frozen=True, slots=True)
class CollisionCheck:
    """Result of checking whether an agent may write to a project file."""

    allowed: bool
    retry_after_ms: int = 0
    editor_id: str | None = None


class CollisionGuard:
    """Tracks recent human keystrokes per `(project_id, rel_path)`."""

    def __init__(self, grace_ms: int = DEFAULT_TYPING_GRACE_MS) -> None:
        self._grace_ms = max(0, grace_ms)
        self._lock = threading.Lock()
        self._last_edit: dict[tuple[str, str], tuple[float, str]] = {}

    @property
    def grace_ms(self) -> int:
        return self._grace_ms

    def set_grace_ms(self, grace_ms: int) -> None:
        with self._lock:
            self._grace_ms = max(0, grace_ms)

    def record_human_edit(
        self,
        project_id: str,
        rel_path: str,
        *,
        editor_id: str = "human",
        now_monotonic: float | None = None,
    ) -> None:
        """Record a human typing/editing heartbeat on a file."""
        norm = rel_path.replace("\\", "/").lstrip("/")
        ts = time.monotonic() if now_monotonic is None else now_monotonic
        with self._lock:
            self._last_edit[(project_id, norm)] = (ts, editor_id)

    def release(self, project_id: str, rel_path: str) -> None:
        """Explicitly clear the edit lock when a human saves/closes the editor."""
        norm = rel_path.replace("\\", "/").lstrip("/")
        with self._lock:
            self._last_edit.pop((project_id, norm), None)

    def check_agent_write(
        self,
        project_id: str,
        rel_path: str,
        *,
        now_monotonic: float | None = None,
    ) -> CollisionCheck:
        """Return whether an agent write is allowed or must wait for human typing grace."""
        if self._grace_ms <= 0:
            return CollisionCheck(allowed=True)
        norm = rel_path.replace("\\", "/").lstrip("/")
        ts = time.monotonic() if now_monotonic is None else now_monotonic
        with self._lock:
            entry = self._last_edit.get((project_id, norm))
            if entry is None:
                return CollisionCheck(allowed=True)
            last_ts, editor_id = entry
            elapsed_ms = (ts - last_ts) * 1000.0
            remaining_ms = self._grace_ms - elapsed_ms
            if remaining_ms > 0:
                return CollisionCheck(
                    allowed=False,
                    retry_after_ms=int(remaining_ms) + 1,
                    editor_id=editor_id,
                )
            self._last_edit.pop((project_id, norm), None)
            return CollisionCheck(allowed=True)
