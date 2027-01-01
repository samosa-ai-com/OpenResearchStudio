"""Safe filesystem path, identifier, and symlink validation against explicit root directories."""

from __future__ import annotations

import os
import re
import time
import uuid
from collections.abc import Sequence
from pathlib import Path, PurePosixPath
from typing import Any


class PathAccessError(PermissionError):
    """Raised when a requested filesystem path escapes configured roots."""


_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_SAFE_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")


def validate_safe_id(val: Any, label: str = "id") -> str:
    """Validate that an identifier uses only safe filename characters."""
    if not isinstance(val, str) or not _SAFE_ID_RE.fullmatch(val):
        raise ValueError(
            f"Invalid {label}: expected 1-128 characters matching [A-Za-z0-9][A-Za-z0-9._-]*."
        )
    return val


def validate_slug(val: Any, label: str = "slug") -> str:
    """Validate a lowercase URL/directory slug."""
    if not isinstance(val, str) or not _SAFE_SLUG_RE.fullmatch(val):
        raise ValueError(
            f"Invalid {label}: expected 1-64 lowercase chars [a-z0-9][a-z0-9-]*."
        )
    return val


def slugify(text: str, *, fallback: str = "project", max_len: int = 48) -> str:
    """Turn arbitrary text into a safe lowercase hyphenated slug."""
    cleaned = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    if not cleaned:
        return fallback
    return cleaned[:max_len].strip("-") or fallback


def atomic_replace(tmp_path: str | Path, target_path: str | Path, *, retries: int = 5) -> None:
    """Atomically replace `target_path` with `tmp_path`."""
    src = Path(tmp_path)
    dst = Path(target_path)
    last_exc: BaseException | None = None
    for attempt in range(retries + 1):
        try:
            os.replace(str(src), str(dst))
            return
        except PermissionError as exc:
            last_exc = exc
            if attempt >= retries:
                raise
            time.sleep(0.02 + 0.0075 * attempt)
    if last_exc is not None:
        raise last_exc


def atomic_write_text(target_path: Path, content: str, *, encoding: str = "utf-8") -> Path:
    """Write text atomically to `target_path` via a sibling temp file."""
    target_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target_path.with_name(f".{target_path.name}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        tmp_path.write_text(content, encoding=encoding)
        atomic_replace(tmp_path, target_path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
    return target_path


def atomic_write_bytes(target_path: Path, data: bytes) -> Path:
    """Write bytes atomically to `target_path` via a sibling temp file."""
    target_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target_path.with_name(f".{target_path.name}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        tmp_path.write_bytes(data)
        atomic_replace(tmp_path, target_path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
    return target_path


def resolve_within_root(root: Path, rel_path: str, *, allow_root: bool = False) -> Path:
    """Resolve `rel_path` strictly inside `root`, rejecting traversal and escaping symlinks."""
    resolved_root = root.expanduser().resolve()
    raw = str(rel_path).replace("\\", "/").strip()
    if not raw or raw == ".":
        if allow_root:
            return resolved_root
        raise PathAccessError("Relative path must not be empty.")
    if raw.startswith("/") or re.match(r"^[A-Za-z]:", raw) or "\x00" in raw:
        raise PathAccessError(f"Absolute or null-byte path rejected: {rel_path!r}")
    parts = PurePosixPath(raw).parts
    if ".." in parts:
        raise PathAccessError(f"Path traversal rejected: {rel_path!r}")
    candidate = (resolved_root / raw).resolve()
    if candidate == resolved_root:
        if allow_root:
            return candidate
        raise PathAccessError(f"Path resolves to root, expected subpath: {rel_path!r}")
    if not candidate.is_relative_to(resolved_root):
        raise PathAccessError(f"Path escapes configured root: {rel_path!r}")
    return candidate


def resolve_within_any_root(path_input: str | Path, allowed_roots: Sequence[Path]) -> Path:
    """Resolve an absolute or relative path ensuring it lies inside at least one allowed root."""
    if not allowed_roots:
        raise PathAccessError("No allowed roots configured.")
    raw = str(path_input).strip()
    if "\x00" in raw:
        raise PathAccessError("Null byte in path rejected.")
    resolved = Path(raw).expanduser().resolve()
    for root in allowed_roots:
        rr = root.expanduser().resolve()
        if resolved == rr or resolved.is_relative_to(rr):
            return resolved
    raise PathAccessError(f"Path is outside all allowed roots: {path_input!r}")
