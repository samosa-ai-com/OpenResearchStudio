"""Deterministic path-aware SHA-256 directory hashing and provenance snapshots."""

from __future__ import annotations

import hashlib
import json
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def sha256_bytes(data: bytes) -> str:
    """Compute SHA-256 hex digest of raw bytes."""
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path, chunk_size: int = 64 * 1024) -> tuple[str, int]:
    """Compute `(hex_digest, byte_count)` using 64 KB chunked reads."""
    digest = hashlib.sha256()
    total_bytes = 0
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(chunk_size)
            if not chunk:
                break
            total_bytes += len(chunk)
            digest.update(chunk)
    return digest.hexdigest(), total_bytes


DEFAULT_EXCLUDE_DIRS = frozenset(
    {
        ".git",
        ".ors",
        ".venv",
        "venv",
        "node_modules",
        "logs",
        "__pycache__",
        ".pytest_cache",
        ".ruff_cache",
        ".mypy_cache",
        ".ipynb_checkpoints",
        "scratch",
    }
)


def hash_directory(
    directory: str | Path,
    *,
    chunk_size: int = 64 * 1024,
    exclude_dirs: frozenset[str] = DEFAULT_EXCLUDE_DIRS,
    follow_symlinks: bool = False,
) -> dict[str, Any]:
    """Hash a directory tree deterministically (path-aware, sorted entries)."""
    root = Path(directory).expanduser().resolve()
    if not root.exists():
        raise ValueError(f"Path does not exist: {directory}")
    if not root.is_dir():
        raise ValueError(f"Path is not a directory: {directory}")

    manifest: list[dict[str, Any]] = []
    bytes_hashed = 0
    file_count = 0
    dir_count = 0

    for current_root, dirnames, filenames in os.walk(root, followlinks=follow_symlinks):
        dirnames[:] = sorted(d for d in dirnames if d not in exclude_dirs)
        filenames.sort()
        current_path = Path(current_root)

        for dirname in dirnames:
            relative_dir = (current_path / dirname).relative_to(root).as_posix()
            manifest.append({"type": "dir", "path": relative_dir})
            dir_count += 1

        for filename in filenames:
            file_path = current_path / filename
            relative_file = file_path.relative_to(root).as_posix()
            if file_path.is_symlink() and not file_path.exists():
                manifest.append({"type": "broken_symlink", "path": relative_file})
                continue
            if file_path.is_symlink() and not follow_symlinks:
                manifest.append(
                    {
                        "type": "symlink",
                        "path": relative_file,
                        "target": os.readlink(file_path),
                    }
                )
                file_count += 1
                continue
            content_hash, file_bytes = sha256_file(file_path, chunk_size)
            manifest.append(
                {
                    "type": "file",
                    "path": relative_file,
                    "size": file_bytes,
                    "sha256": content_hash,
                }
            )
            bytes_hashed += file_bytes
            file_count += 1

    leaf_hashes: list[str] = []
    for entry in manifest:
        etype = entry["type"]
        if etype == "dir":
            payload = f"D\0{entry['path']}".encode()
        elif etype == "symlink":
            payload = f"L\0{entry['path']}\0{entry['target']}".encode()
        elif etype == "broken_symlink":
            payload = f"B\0{entry['path']}".encode()
        else:
            payload = f"F\0{entry['path']}\0{entry['size']}\0{entry['sha256']}".encode()
        leaf_hashes.append(hashlib.sha256(payload).hexdigest())

    root_hasher = hashlib.sha256()
    root_hasher.update(b"ORSv1\0")
    if leaf_hashes:
        for leaf_hash in sorted(leaf_hashes):
            root_hasher.update(leaf_hash.encode("ascii"))
    else:
        root_hasher.update(b"EMPTY")

    return {
        "root_hash": root_hasher.hexdigest(),
        "manifest": manifest,
        "file_count": file_count,
        "dir_count": dir_count,
        "bytes_hashed": bytes_hashed,
    }


def compare_manifests(
    expected_manifest: list[dict[str, Any]],
    live_manifest: list[dict[str, Any]],
) -> dict[str, Any]:
    """Return added, removed, and changed manifest keys."""
    def key_for(entry: dict[str, Any]) -> str:
        return f"{entry['type']}:{entry['path']}"

    expected = {key_for(entry): entry for entry in expected_manifest}
    live = {key_for(entry): entry for entry in live_manifest}

    added = sorted(key for key in live if key not in expected)
    removed = sorted(key for key in expected if key not in live)
    changed = sorted(
        key for key in set(expected).intersection(live) if expected[key] != live[key]
    )
    return {"added": added, "removed": removed, "changed": changed}


async def record_provenance_snapshot(
    conn: aiosqlite.Connection,
    *,
    snapshot_id: str,
    project_id: str,
    project_root: Path,
    trigger: str,
    git_commit_sha: str | None = None,
    note: str = "",
) -> dict[str, Any]:
    """Hash `project_root` and insert an immutable row into `provenance_snapshots`."""
    import asyncio

    hashed = await asyncio.to_thread(hash_directory, project_root)
    now = _utc_now_iso()
    await conn.execute(
        """
        INSERT INTO provenance_snapshots (
            id, project_id, trigger, root_hash, git_commit_sha,
            file_count, dir_count, bytes_hashed, manifest_json, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            snapshot_id,
            project_id,
            trigger,
            hashed["root_hash"],
            git_commit_sha,
            hashed["file_count"],
            hashed["dir_count"],
            hashed["bytes_hashed"],
            json.dumps(hashed["manifest"]),
            note,
            now,
        ),
    )
    await conn.commit()
    return {
        "id": snapshot_id,
        "project_id": project_id,
        "trigger": trigger,
        "root_hash": hashed["root_hash"],
        "git_commit_sha": git_commit_sha,
        "file_count": hashed["file_count"],
        "dir_count": hashed["dir_count"],
        "bytes_hashed": hashed["bytes_hashed"],
        "note": note,
        "created_at": now,
    }
