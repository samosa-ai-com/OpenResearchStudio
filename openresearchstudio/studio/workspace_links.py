"""Tracked read-only external workspace artifact symlinks with PHI, containment & TOCTOU guards.

External datasets stay strictly under ``data/`` via ``studio__link_local_dataset``.
External non-dataset outputs (code, results, figures, notes, briefs, scratch) may be
registered read-only via ``project_workspace_links`` so both Studio MCP tools and the
Files UI surface them cleanly with ``is_linked_external=True`` while blocking writes,
deletes of external children, sensitive/internal paths, nested-symlink escapes, and
unapproved PHI egress.
"""

from __future__ import annotations

import asyncio
import json
import os
import posixpath
import subprocess
import sys
import uuid
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite

from openresearchstudio.studio.auditors.phi_scanner import scan_path
from openresearchstudio.studio.datasets import _check_safe_local_path, list_datasets
from openresearchstudio.studio.path_security import PathAccessError, atomic_write_text
from openresearchstudio.studio.provenance import hash_directory, sha256_file

ALLOWED_WORKSPACE_LINK_SUBTREES: tuple[str, ...] = (
    "results",
    "figures",
    "src",
    "notes",
    "briefs",
    "scratch",
)
_ALLOWED_SUBTREE_SET = frozenset(ALLOWED_WORKSPACE_LINK_SUBTREES)

_GOVERNANCE_FILES = frozenset(
    {
        "DECISIONS.md",
        "REVISION_LOG.md",
        "execution_boundary.yaml",
        "project.yaml",
        "AGENTS.md",
        "CLAUDE.md",
        "HANDOFF.md",
    }
)

_CLEARANCES_LOCAL = frozenset({"local-only", "hipaa-baa-verified"})


class PhiLinkBlockedError(PermissionError):
    """Raised when a cloud-cleared principal attempts to read a PHI-flagged external link."""


class WorkspaceLinkReadOnlyError(PermissionError):
    """Raised when code tries to mutate/delete inside a tracked read-only external link."""


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _is_link_or_junction(path: Path) -> bool:
    if path.is_symlink():
        return True
    if hasattr(path, "is_junction"):
        try:
            return bool(path.is_junction())
        except OSError:
            return False
    return False


def normalize_link_rel_path(rel_path: str) -> str:
    """Normalize a workspace link relative path without stripping leading validation checks."""
    raw = str(rel_path or "").replace("\\", "/").strip()
    if "\x00" in raw:
        raise PathAccessError(f"Null byte rejected in link path: {rel_path!r}")
    if raw.startswith("/"):
        raise PathAccessError(f"Link destination must be project-relative, not absolute: {rel_path!r}")
    parts = [p for p in raw.split("/") if p]
    return "/".join(parts)


def normalize_workspace_rel_path(rel_path: str) -> str:
    """Canonicalize a project-relative path (collapses `//` and `./`, blocks `..`, leading `/`, NUL)."""
    raw = str(rel_path or "").replace("\\", "/").strip()
    if "\x00" in raw:
        raise PathAccessError(f"Null byte rejected in path: {rel_path!r}")
    if raw.startswith("/"):
        raise PathAccessError(f"Absolute path rejected: {rel_path!r}")
    if not raw:
        return ""
    norm = posixpath.normpath(raw)
    if norm == ".":
        return ""
    if norm == ".." or norm.startswith("../") or "/../" in norm:
        raise PathAccessError(f"Path traversal rejected: {rel_path!r}")
    return norm.strip("/")


def workspace_link_overlaps(link_rel: str, candidate_rel: str) -> bool:
    """True if `candidate_rel` equals, lies inside, or is a parent directory of `link_rel`."""
    lp = link_rel.replace("\\", "/").strip("/")
    cp = candidate_rel.replace("\\", "/").strip("/")
    if not lp or not cp:
        return False
    return cp == lp or cp.startswith(f"{lp}/") or lp.startswith(f"{cp}/")


def redact_workspace_link_for_caller(
    link: dict[str, Any],
    *,
    is_local: bool,
    is_remote: bool,
) -> dict[str, Any]:
    """Redact host paths for all remote callers and strip finding details on PHI-blocked cloud views."""
    entry = dict(link)
    phi_blocked = (not is_local) and int(entry.get("phi_high_count") or 0) > 0
    if phi_blocked:
        entry["target_path"] = "<redacted:phi>"
        entry["phi_blocked"] = True
        raw_findings = entry.get("phi_findings") or []
        summary: list[dict[str, str]] = []
        for f in raw_findings:
            if isinstance(f, dict):
                summary.append(
                    {
                        "kind": str(f.get("kind") or "unknown"),
                        "severity": str(f.get("severity") or "high"),
                        "category": str(f.get("category") or "phi"),
                    }
                )
        entry["phi_findings"] = summary
    elif is_remote:
        entry["target_path"] = "<host-linked>"
    return entry


def validate_workspace_link_dest(project_root: Path, rel_path: str) -> tuple[str, Path]:
    """Validate destination path inside ``project_root`` under allowed subtrees only."""
    norm = normalize_link_rel_path(rel_path)
    if not norm:
        raise ValueError(
            "rel_path is required (e.g. 'results/external_run' under one of: "
            + ", ".join(ALLOWED_WORKSPACE_LINK_SUBTREES)
            + ")."
        )
    parts = norm.split("/")
    if any(p in {".", ".."} for p in parts):
        raise PathAccessError(f"Path traversal rejected in rel_path: {rel_path!r}")
    if any(p.startswith(".") for p in parts):
        raise PathAccessError(
            f"Dot-prefixed segments (.git, .ors, .env, etc.) are not allowed in workspace links: {rel_path!r}"
        )
    if norm in _GOVERNANCE_FILES or parts[0] in _GOVERNANCE_FILES:
        raise PermissionError(
            f"Cannot create workspace link over governance file {norm!r}."
        )
    if parts[0] == "data":
        raise PermissionError(
            "External datasets under data/ must use studio__link_local_dataset, "
            "not studio__link_workspace_artifact."
        )
    if parts[0] not in _ALLOWED_SUBTREE_SET:
        raise PermissionError(
            f"Workspace link subtree {parts[0]!r} is not allowed. "
            f"Allowed subtrees: {', '.join(ALLOWED_WORKSPACE_LINK_SUBTREES)}."
        )
    if len(parts) < 2:
        raise ValueError(
            f"Workspace link must be a child path inside {parts[0]}/ (e.g. '{parts[0]}/external_name'), "
            f"not the top-level folder itself."
        )

    root_res = project_root.resolve()
    cur = root_res
    for seg in parts[:-1]:
        cur = cur / seg
        if _is_link_or_junction(cur):
            raise PermissionError(
                f"Cannot nest a workspace link inside an existing symlinked directory ({cur.relative_to(root_res).as_posix()!r})."
            )
    dest = root_res / norm
    if dest.exists() or _is_link_or_junction(dest):
        raise FileExistsError(
            f"Destination {norm!r} already exists in workspace; choose a new rel_path or unlink first."
        )
    return norm, dest


def validate_workspace_link_source(
    external_path: str,
    *,
    project_root: Path,
    data_dir: Path | None = None,
    caller_is_remote: bool = False,
    allowed_data_roots: list[str] | None = None,
) -> Path:
    """Validate external source path for safe, non-recursive, policy-compliant linking."""
    raw = str(external_path or "").strip()
    if not raw or "\x00" in raw:
        raise ValueError("Valid non-empty external_path is required.")
    cand = Path(raw).expanduser()
    resolved = cand.resolve(strict=False)
    _check_safe_local_path(resolved, data_dir=data_dir)
    if not resolved.exists():
        raise FileNotFoundError(f"External path not found: {resolved}")
    if not (resolved.is_file() or resolved.is_dir()):
        raise ValueError(f"External path must be a regular file or directory: {resolved}")

    # Block linking anything inside Studio's data_dir or an ancestor of data_dir
    if data_dir is not None:
        dd_res = data_dir.resolve()
        if resolved == dd_res or resolved.is_relative_to(dd_res) or dd_res.is_relative_to(resolved):
            raise PermissionError(
                f"Linking paths inside or enclosing Studio's internal data directory ({dd_res}) is blocked."
            )

    # Block self-referential or ancestor loops into project_root
    proj_res = project_root.resolve()
    if resolved == proj_res or proj_res.is_relative_to(resolved) or resolved.is_relative_to(proj_res):
        raise PermissionError(
            "Cannot link a project directory to itself, its ancestor, or one of its own subpaths."
        )

    if caller_is_remote:
        roots = [
            Path(p).expanduser().resolve()
            for p in (allowed_data_roots or [])
            if isinstance(p, str) and p.strip()
        ]
        if not roots or not any(resolved == r or resolved.is_relative_to(r) for r in roots):
            raise PermissionError(
                "Remote machines can only link host paths inside admin-approved allowed_data_roots "
                "(Settings -> Studio Defaults). Otherwise upload content via studio__write_project_file "
                "or request human upload via studio__request_human_action(kind='file_upload')."
            )
    return resolved


def check_no_escaping_nested_symlinks(
    target_root: Path,
    *,
    data_dir: Path | None = None,
    max_entries: int = 10_000,
) -> None:
    """Fail closed if a directory contains nested symlinks escaping ``target_root`` or sensitive paths."""
    root_res = target_root.resolve()
    if root_res.is_file():
        return
    seen = 0
    try:
        for dirpath, dirnames, filenames in os.walk(root_res, followlinks=False):
            parent = Path(dirpath)
            kept_dirs: list[str] = []
            for d in sorted(dirnames):
                seen += 1
                if seen > max_entries:
                    raise PermissionError(
                        f"Directory exceeds {max_entries} entries during symlink safety check; "
                        "link a narrower subfolder (e.g. 'results/run_01')."
                    )
                dp = parent / d
                if _is_link_or_junction(dp):
                    nd_res = dp.resolve()
                    _check_safe_local_path(nd_res, data_dir=data_dir)
                    if not (nd_res == root_res or nd_res.is_relative_to(root_res)):
                        raise PermissionError(
                            f"Nested directory symlink escapes target root: {dp.relative_to(root_res).as_posix()!r}"
                        )
                    continue
                kept_dirs.append(d)
            dirnames[:] = kept_dirs
            for f in sorted(filenames):
                seen += 1
                if seen > max_entries:
                    raise PermissionError(
                        f"Directory exceeds {max_entries} entries during symlink safety check; "
                        "link a narrower subfolder (e.g. 'results/run_01')."
                    )
                fp = parent / f
                if _is_link_or_junction(fp):
                    nf_res = fp.resolve()
                    _check_safe_local_path(nf_res, data_dir=data_dir)
                    if not (nf_res == root_res or nf_res.is_relative_to(root_res)):
                        raise PermissionError(
                            f"Nested file symlink escapes target root: {fp.relative_to(root_res).as_posix()!r}"
                        )
    except RuntimeError as exc:
        raise PermissionError(f"Symlink loop detected while inspecting external path: {exc}") from exc


def _update_gitignore_entry(project_root: Path, rel_path: str, *, add: bool) -> bool:
    """Add or remove an exact ``rel_path`` entry (no trailing slash) from ``.gitignore``."""
    gi_path = project_root / ".gitignore"
    existing_text = gi_path.read_text(encoding="utf-8", errors="replace") if gi_path.exists() else ""
    lines = existing_text.splitlines()
    target = rel_path.strip("/")
    changed = False
    if add:
        if target not in {ln.strip() for ln in lines}:
            lines.append(target)
            changed = True
    else:
        filtered = [ln for ln in lines if ln.strip() != target]
        if len(filtered) != len(lines):
            lines = filtered
            changed = True
    if changed:
        body = "\n".join(lines).rstrip("\n") + "\n" if lines else ""
        atomic_write_text(gi_path, body)
    return changed


def _hydrate_link_row(row: aiosqlite.Row | dict[str, Any]) -> dict[str, Any]:
    item = dict(row)
    raw_findings = item.pop("phi_findings_json", "[]")
    try:
        item["phi_findings"] = json.loads(raw_findings or "[]")
    except json.JSONDecodeError:
        item["phi_findings"] = []
    item["phi_high_count"] = int(item.get("phi_high_count") or 0)
    item["size_bytes"] = int(item.get("size_bytes") or 0)
    item["file_count"] = int(item.get("file_count") or 0)
    return item


def _hash_and_scan_sync(resolved: Path) -> tuple[str, int, int, dict[str, Any]]:
    if resolved.is_dir():
        hashed = hash_directory(resolved)
        sha_root = str(hashed["root_hash"])
        size_bytes = int(hashed["bytes_hashed"])
        file_count = int(hashed["file_count"])
    else:
        sha_root, size_bytes = sha256_file(resolved)
        file_count = 1
    phi_res = scan_path(resolved, max_files=200, check_secrets_and_paths=True)
    return sha_root, size_bytes, file_count, phi_res


async def list_workspace_links(
    conn: aiosqlite.Connection,
    project_id: str,
) -> list[dict[str, Any]]:
    """Return tracked external workspace artifact links for a project."""
    cur = await conn.execute(
        "SELECT * FROM project_workspace_links WHERE project_id = ? ORDER BY rel_path ASC",
        (project_id,),
    )
    rows = await cur.fetchall()
    await cur.close()
    return [_hydrate_link_row(r) for r in rows]


def _create_symlink_safe(target: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.symlink(target, dest, target_is_directory=target.is_dir())
        return
    except OSError:
        if target.is_dir() and sys.platform == "win32":
            for p_str in (str(dest), str(target)):
                if any(ch in p_str for ch in ('&', '|', '^', '%', '!', '"', '\r', '\n')):
                    raise PermissionError(
                        "Cannot create Windows directory junction for path containing cmd.exe metacharacters."
                    )
            proc = subprocess.run(
                ["cmd", "/c", "mklink", "/J", str(dest), str(target)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
            )
            if proc.returncode == 0 and (dest.exists() or _is_link_or_junction(dest)):
                return
        raise


def _remove_symlink_only(dest: Path) -> bool:
    """Remove only the symlink/junction itself — NEVER touch the external target."""
    if dest.is_symlink():
        dest.unlink(missing_ok=True)
        return True
    if hasattr(dest, "is_junction"):
        try:
            if dest.is_junction():
                os.rmdir(dest)
                return True
        except OSError:
            return False
    return False


async def link_workspace_artifact(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    project_root: Path,
    external_path: str,
    rel_path: str,
    data_dir: Path | None = None,
    description: str = "",
    created_by: str = "lead-researcher",
    clearance: str = "local-only",
    caller_is_remote: bool = False,
    allowed_data_roots: list[str] | None = None,
    phase: str = "active",
) -> dict[str, Any]:
    """Validate, PHI-scan, symlink, `.gitignore`-commit, and register an external artifact."""
    norm_rel, dest = validate_workspace_link_dest(project_root, rel_path)
    resolved = validate_workspace_link_source(
        external_path,
        project_root=project_root,
        data_dir=data_dir,
        caller_is_remote=caller_is_remote,
        allowed_data_roots=allowed_data_roots,
    )
    await asyncio.to_thread(check_no_escaping_nested_symlinks, resolved, data_dir=data_dir)
    sha_root, size_bytes, file_count, phi_res = await asyncio.to_thread(_hash_and_scan_sync, resolved)
    high_phi = int(phi_res.get("high_severity_count") or 0)
    truncated_scan = bool(phi_res.get("truncated_scan"))
    unscanned_count = int(phi_res.get("unscanned_count") or 0)
    phi_scan_complete = (not truncated_scan) and unscanned_count == 0
    is_local = clearance in _CLEARANCES_LOCAL
    if high_phi > 0 and not is_local:
        return {
            "status": "PHI_EGRESS_BLOCKED",
            "rel_path": norm_rel,
            "high_severity_count": high_phi,
            "findings": [
                {
                    "kind": str(f.get("kind") or "unknown"),
                    "severity": str(f.get("severity") or "high"),
                    "category": str(f.get("category") or "phi"),
                }
                for f in list(phi_res.get("findings") or [])[:25]
                if isinstance(f, dict)
            ],
            "message": (
                f"External path contains {high_phi} high-severity PHI/secret finding(s). "
                "Cannot link under cloud clearance; remediate identifiers or use a local-only/BAA machine."
            ),
        }
    if (not phi_scan_complete) and (not is_local):
        return {
            "status": "PHI_SCAN_INCOMPLETE",
            "rel_path": norm_rel,
            "truncated_scan": truncated_scan,
            "unscanned_count": unscanned_count,
            "message": (
                "PHI scan was incomplete for this external path "
                f"(truncated_scan={truncated_scan}, unscanned_count={unscanned_count}). "
                "Under cloud clearance, link a narrower subfolder containing only scannable files "
                "or link from a local-only/BAA machine."
            ),
        }

    # Create symlink and update .gitignore + git commit; clean up symlink on DB failure.
    _create_symlink_safe(resolved, dest)
    gi_changed = _update_gitignore_entry(project_root, norm_rel, add=True)
    link_id = str(uuid.uuid4())
    now = _utc_now_iso()
    target_kind = "dir" if resolved.is_dir() else "file"
    try:
        await conn.execute(
            """
            INSERT INTO project_workspace_links (
                id, project_id, rel_path, target_path, target_kind,
                sha256_root, size_bytes, file_count,
                phi_high_count, phi_findings_json,
                description, created_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                link_id,
                project_id,
                norm_rel,
                str(resolved),
                target_kind,
                sha_root,
                size_bytes,
                file_count,
                high_phi,
                json.dumps(list(phi_res.get("findings") or [])[:50]),
                description.strip()[:500],
                created_by.strip() or "lead-researcher",
                now,
                now,
            ),
        )
        await conn.commit()
    except Exception:
        _remove_symlink_only(dest)
        if gi_changed:
            _update_gitignore_entry(project_root, norm_rel, add=False)
        raise

    if gi_changed:
        from openresearchstudio.studio.projects import commit_project_change

        commit_project_change(
            project_root,
            [".gitignore"],
            message=f"gitignore: track external workspace link {norm_rel}",
            agent_role=created_by,
            phase=phase,
            tool_name="link_workspace_artifact",
        )

    cur = await conn.execute("SELECT * FROM project_workspace_links WHERE id = ?", (link_id,))
    row = await cur.fetchone()
    await cur.close()
    link_dict = _hydrate_link_row(row) if row is not None else {"id": link_id, "rel_path": norm_rel}
    return {
        "status": "ok",
        "link": link_dict,
        "phi_high_count": high_phi,
        "phi_scan_complete": phi_scan_complete,
        "phi_scan_note": "PHI scan is a link-time snapshot; re-verify externally before adding new files.",
        "gitignore_updated": gi_changed,
    }


async def unlink_workspace_artifact(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    project_root: Path,
    rel_path: str,
    actor_role: str = "lead-researcher",
    phase: str = "active",
    commit_gitignore: bool = True,
) -> dict[str, Any]:
    """Unlink a tracked workspace symlink (leaving external source intact) and remove DB/.gitignore entries."""
    norm_rel = normalize_link_rel_path(rel_path)
    cur = await conn.execute(
        "SELECT * FROM project_workspace_links WHERE project_id = ? AND rel_path = ?",
        (project_id, norm_rel),
    )
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise KeyError(f"Workspace link not found for rel_path {norm_rel!r}.")

    dest = project_root.resolve() / norm_rel
    symlink_removed = _remove_symlink_only(dest)
    await conn.execute(
        "DELETE FROM project_workspace_links WHERE project_id = ? AND rel_path = ?",
        (project_id, norm_rel),
    )
    await conn.commit()
    gi_changed = _update_gitignore_entry(project_root, norm_rel, add=False)
    if gi_changed and commit_gitignore:
        from openresearchstudio.studio.projects import commit_project_change

        commit_project_change(
            project_root,
            [".gitignore"],
            message=f"gitignore: remove unlinked external workspace link {norm_rel}",
            agent_role=actor_role,
            phase=phase,
            tool_name="link_workspace_artifact",
        )
    return {
        "status": "ok",
        "unlinked": norm_rel,
        "symlink_removed": symlink_removed,
        "gitignore_updated": gi_changed,
    }


async def find_workspace_link_covering(
    conn: aiosqlite.Connection,
    project_id: str,
    rel_path: str,
) -> dict[str, Any] | None:
    """Return the tracked workspace link row if ``rel_path`` equals or lies inside it (any clearance)."""
    try:
        norm = normalize_link_rel_path(rel_path)
    except PathAccessError:
        return None
    if not norm:
        return None
    links = await list_workspace_links(conn, project_id)
    for lk in links:
        lp = str(lk["rel_path"]).strip("/")
        if norm == lp or norm.startswith(f"{lp}/"):
            return lk
    return None


@dataclass
class RegisteredSymlinkMap:
    """Clearance-filtered view of registered dataset & workspace-artifact symlinks."""

    dir_expand_map: dict[str, Path] = field(default_factory=dict)
    file_link_map: dict[str, Path] = field(default_factory=dict)
    workspace_link_rels: set[str] = field(default_factory=set)
    all_workspace_link_rels: set[str] = field(default_factory=set)
    phi_blocked_workspace_rels: dict[str, dict[str, Any]] = field(default_factory=dict)
    datasets: list[dict[str, Any]] = field(default_factory=list)

    def match_workspace_link(self, norm_rel: str) -> str | None:
        clean = norm_rel.replace("\\", "/").strip("/")
        for lp in sorted(self.all_workspace_link_rels, key=len, reverse=True):
            if clean == lp or clean.startswith(f"{lp}/"):
                return lp
        return None

    def match_blocked_workspace_link(self, norm_rel: str) -> dict[str, Any] | None:
        clean = norm_rel.replace("\\", "/").strip("/")
        for lp, meta in self.phi_blocked_workspace_rels.items():
            if clean == lp or clean.startswith(f"{lp}/"):
                return meta
        return None

    def is_path_under_workspace_link(self, norm_rel: str) -> str | None:
        """Check across ALL tracked workspace links regardless of clearance (for write/delete guards)."""
        return self.match_workspace_link(norm_rel)

    def resolve_read_target(
        self,
        project_root: Path,
        norm_rel: str,
        *,
        data_dir: Path | None = None,
    ) -> tuple[Path, str] | None:
        """Resolve a path inside a registered symlink with TOCTOU containment & safe-path checks.

        Returns ``(resolved_target, link_kind)`` where ``link_kind`` is ``'workspace_link'`` or
        ``'dataset'``, or ``None`` if ``norm_rel`` does not match any registered symlink.
        Raises ``PhiLinkBlockedError`` on cloud-blocked PHI workspace links and
        ``PathAccessError``/``PermissionError`` on escaping nested symlinks.
        """
        clean = norm_rel.replace("\\", "/").strip("/")
        blocked = self.match_blocked_workspace_link(clean)
        if blocked is not None:
            raise PhiLinkBlockedError(
                f"Workspace link '{blocked['rel_path']}' has {blocked.get('phi_high_count', 0)} "
                "high-severity PHI/secret finding(s) and cannot be read under cloud clearance."
            )

        # Single-file workspace link exact match
        if clean in self.file_link_map:
            allowed_file = self.file_link_map[clean].resolve()
            cand = project_root / clean
            target = cand.resolve()
            if target != allowed_file:
                raise PathAccessError(
                    f"Workspace link target drifted outside registered file for {clean!r}."
                )
            _check_safe_local_path(target, data_dir=data_dir)
            if data_dir is not None and target.is_relative_to(data_dir.resolve()):
                raise PathAccessError(f"Workspace link target enters Studio data_dir: {clean!r}")
            return target, "workspace_link"

        # Directory symlink prefix match (longest first)
        for prefix, allowed_root in sorted(self.dir_expand_map.items(), key=lambda kv: len(kv[0]), reverse=True):
            if clean == prefix or clean.startswith(f"{prefix}/"):
                root_res = allowed_root.resolve()
                cand = project_root / clean
                target = cand.resolve()
                if not (target == root_res or target.is_relative_to(root_res)):
                    raise PathAccessError(
                        f"Nested symlink escapes registered target root for {clean!r}."
                    )
                if prefix in self.workspace_link_rels:
                    _check_safe_local_path(target, data_dir=data_dir)
                    if data_dir is not None and target.is_relative_to(data_dir.resolve()):
                        raise PathAccessError(f"Workspace link target enters Studio data_dir: {clean!r}")
                    return target, "workspace_link"
                return target, "dataset"
        return None


async def build_registered_symlink_map(
    conn: aiosqlite.Connection,
    project_root: Path,
    project_id: str,
    *,
    clearance: str = "cloud",
    include_datasets: bool = True,
    include_workspace_links: bool = True,
    data_dir: Path | None = None,
) -> RegisteredSymlinkMap:
    """Build clearance-filtered symlink map for registered datasets and workspace artifacts."""
    is_local = clearance in _CLEARANCES_LOCAL
    reg = RegisteredSymlinkMap()

    if include_datasets:
        ds_list = await list_datasets(
            conn,
            project_id=project_id,
            allow_raw_rows=True,
            token_clearance=clearance,
        )
        reg.datasets = ds_list
        data_sub = project_root / "data"
        if data_sub.is_dir():
            for child in sorted(data_sub.iterdir()):
                if not _is_link_or_junction(child):
                    continue
                seg = child.name
                matched_ds = next(
                    (d for d in ds_list if seg.endswith(f"-{str(d['id'])[:8]}")),
                    None,
                )
                if matched_ds is None:
                    continue
                blocked = (
                    matched_ds["privacy_tier"] == "restricted-phi"
                    or int(matched_ds.get("unreviewed_high_phi_count") or 0) > 0
                )
                if not is_local and blocked:
                    continue
                lp = str(matched_ds.get("local_path") or "").strip()
                if lp:
                    reg.dir_expand_map[f"data/{seg}"] = Path(lp).resolve()

    if include_workspace_links:
        ws_links = await list_workspace_links(conn, project_id)
        for lk in ws_links:
            rel = str(lk["rel_path"]).strip("/")
            reg.all_workspace_link_rels.add(rel)
            if not is_local and int(lk.get("phi_high_count") or 0) > 0:
                reg.phi_blocked_workspace_rels[rel] = lk
                continue
            target_p = Path(str(lk["target_path"])).resolve()
            with suppress(PermissionError):
                _check_safe_local_path(target_p, data_dir=data_dir)
                if data_dir is not None and target_p.is_relative_to(data_dir.resolve()):
                    continue
                reg.workspace_link_rels.add(rel)
                if lk.get("target_kind") == "file":
                    reg.file_link_map[rel] = target_p
                else:
                    reg.dir_expand_map[rel] = target_p

    return reg
