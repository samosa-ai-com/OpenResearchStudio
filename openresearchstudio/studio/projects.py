"""Project scaffolding, git-per-agent-edit versioning, and continuity file sync."""

from __future__ import annotations

import asyncio
import json
import mimetypes
import os
import re
import shutil
import stat
import subprocess
import time
import uuid
import zipfile
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite
import yaml

from openresearchstudio.studio.alerts import list_alert_acknowledgements
from openresearchstudio.studio.collision_guard import CollisionGuard
from openresearchstudio.studio.concurrency import get_git_lock
from openresearchstudio.studio.domain_inference import (
    infer_project_domains,
    parse_secondary_domain_packs,
)
from openresearchstudio.studio.path_security import (
    PathAccessError,
    atomic_write_bytes,
    atomic_write_text,
    resolve_within_root,
    slugify,
    validate_slug,
)
from openresearchstudio.studio.preferences import get_studio_preferences
from openresearchstudio.studio.state_machine import (
    GATES,
    VALID_RIGOR_MODES,
    build_next_hint,
    compute_project_phase_drift,
    ensure_project_gates,
    parse_delegated_gates,
)

PROJECT_SUBDIRS: tuple[str, ...] = (
    "notes",
    "briefs",
    "literature/pdfs",
    "data",
    "protocol",
    "src",
    "results",
    "figures",
    "manuscript/template",
    "reviews",
    "submission",
    "scratch",
    "skills",
    "logs",
)


def _handle_remove_readonly(func: Any, path: str, _exc: BaseException) -> None:
    os.chmod(path, stat.S_IWRITE | stat.S_IREAD)
    func(path)


def rmtree_force(path: Path) -> None:
    """Remove a directory tree including read-only files (e.g. ``.git/objects/*`` on Windows)."""
    shutil.rmtree(path, onexc=_handle_remove_readonly)


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _hydrate_project_row(row: dict[str, Any]) -> dict[str, Any]:
    primary = str(row.get("domain_pack") or "biomedical-engineering")
    row["secondary_domain_packs"] = parse_secondary_domain_packs(
        row.get("secondary_domain_packs_json"),
        primary=primary,
    )
    autonomy_mode = str(row.get("autonomy_mode") or "supervised")
    row["autonomy_mode"] = autonomy_mode
    row["delegated_gates"] = parse_delegated_gates(
        row.get("delegated_gates_json"),
        autonomy_mode,
    )
    row["pinned"] = bool(row.get("pinned") or 0)
    row["pinned_at"] = row.get("pinned_at") or None
    return row


async def touch_project_updated_at(
    conn: aiosqlite.Connection,
    project_id: str,
    *,
    commit: bool = False,
) -> str:
    """Bump a project's `updated_at` timestamp to reflect real workspace activity."""
    now = _utc_now_iso()
    await conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now, project_id))
    if commit:
        await conn.commit()
    return now


async def set_project_pinned(
    conn: aiosqlite.Connection,
    id_or_slug: str,
    pinned: bool,
) -> dict[str, Any]:
    """Pin or unpin a project without changing its `updated_at` activity timestamp."""
    proj = await get_project(conn, id_or_slug)
    await conn.execute(
        "UPDATE projects SET pinned = ?, pinned_at = ? WHERE id = ?",
        (1 if pinned else 0, _utc_now_iso() if pinned else None, proj["id"]),
    )
    await conn.commit()
    return await get_project(conn, proj["id"])


def _run_git(project_root: Path, args: list[str], *, check: bool = False) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-C", str(project_root), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=15,
        check=check,
    )


def init_project_git(project_root: Path) -> None:
    """Initialize a local git repo per project."""
    if (project_root / ".git").exists():
        return
    _run_git(project_root, ["init", "-b", "main"])
    _run_git(project_root, ["config", "user.name", "OpenResearchStudio"])
    _run_git(project_root, ["config", "user.email", "ors@localhost"])


def get_head_commit(project_root: Path) -> str | None:
    res = _run_git(project_root, ["rev-parse", "HEAD"])
    return res.stdout.strip() if res.returncode == 0 and res.stdout.strip() else None


def _is_git_lock_error(res: subprocess.CompletedProcess[str]) -> bool:
    err = (res.stderr or "").lower()
    return "index.lock" in err or ("unable to create" in err and ".lock" in err)


def _run_git_with_lock_retry(
    project_root: Path,
    args: list[str],
) -> subprocess.CompletedProcess[str]:
    res = _run_git(project_root, args)
    if res.returncode != 0 and _is_git_lock_error(res):
        time.sleep(0.15)
        res = _run_git(project_root, args)
    return res


def commit_project_change(
    project_root: Path,
    rel_paths: list[str],
    *,
    message: str,
    agent_role: str = "lead-researcher",
    phase: str = "init",
    tool_name: str = "write_project_file",
) -> str | None:
    """Stage specific files and create a revertible git commit with ORS trailers (thread-safe)."""
    with get_git_lock(project_root):
        if not (project_root / ".git").exists():
            init_project_git(project_root)
        if rel_paths:
            _run_git_with_lock_retry(project_root, ["add", "--", *rel_paths])
        else:
            _run_git_with_lock_retry(project_root, ["add", "-A"])
        diff = _run_git(project_root, ["diff", "--cached", "--quiet"])
        if diff.returncode == 0:
            return get_head_commit(project_root)
        full_msg = (
            f"{message}\n\n"
            f"ORS-Agent-Role: {agent_role}\n"
            f"ORS-Phase: {phase}\n"
            f"ORS-Tool: {tool_name}"
        )
        res = _run_git_with_lock_retry(project_root, ["commit", "-m", full_msg])
        if res.returncode != 0:
            return get_head_commit(project_root)
        return get_head_commit(project_root)


async def commit_project_change_async(
    project_root: Path,
    rel_paths: list[str],
    *,
    message: str,
    agent_role: str = "lead-researcher",
    phase: str = "init",
    tool_name: str = "write_project_file",
) -> str | None:
    """Run `commit_project_change` on a worker thread so git subprocesses never block the loop."""
    return await asyncio.to_thread(
        commit_project_change,
        project_root,
        rel_paths,
        message=message,
        agent_role=agent_role,
        phase=phase,
        tool_name=tool_name,
    )


def get_git_status(project_root: Path) -> dict[str, Any]:
    """Return structured git branch, HEAD SHA, and working-tree changes."""
    if not (project_root / ".git").exists():
        return {"initialized": False, "branch": None, "head": None, "clean": True, "changes": []}
    head = get_head_commit(project_root)
    br = _run_git(project_root, ["rev-parse", "--abbrev-ref", "HEAD"])
    branch = br.stdout.strip() if br.returncode == 0 and br.stdout.strip() else None
    st = _run_git(project_root, ["status", "--porcelain=v1"])
    changes = [ln for ln in (st.stdout.splitlines() if st.returncode == 0 else []) if ln.strip()]
    return {
        "initialized": True,
        "branch": branch,
        "head": head,
        "clean": len(changes) == 0,
        "changes": changes[:100],
        "changes_count": len(changes),
    }


def get_commit_author_info(project_root: Path, commit_sha: str) -> dict[str, str] | None:
    """Return author name/email/subject/trailers for an arbitrary commit SHA."""
    if not (project_root / ".git").exists() or not _HEX_SHA_RE.match(commit_sha):
        return None
    fmt = "%H%x1f%an%x1f%ae%x1f%s%x1f%(trailers:key=ORS-Agent-Role,valueonly,separator=%x20)"
    res = _run_git(project_root, ["show", "-s", f"--format={fmt}", commit_sha])
    if res.returncode != 0 or not res.stdout.strip():
        return None
    # rstrip("\r\n") only — do NOT call .strip(), because \x1f (unit separator)
    # is treated as Unicode whitespace in Python and would be stripped when the
    # trailing ORS-Agent-Role trailer is empty (as on normal human CLI commits).
    parts = res.stdout.rstrip("\r\n").split("\x1f")
    if len(parts) < 5:
        return None
    return {
        "sha": parts[0],
        "author_name": parts[1],
        "author_email": parts[2],
        "subject": parts[3],
        "agent_role": parts[4].strip(),
    }


def list_git_commits(project_root: Path, *, limit: int = 30) -> list[dict[str, str]]:
    """Return recent git commits for one-click inspection/revert in Studio UI."""
    if not (project_root / ".git").exists():
        return []
    fmt = (
        "%H%x1f%h%x1f%s%x1f%ai%x1f"
        "%(trailers:key=ORS-Agent-Role,valueonly,separator=%x20)%x1f"
        "%(trailers:key=ORS-Phase,valueonly,separator=%x20)%x1e"
    )
    res = _run_git(project_root, ["log", f"-n{limit}", f"--format={fmt}"])
    if res.returncode != 0:
        return []
    commits: list[dict[str, str]] = []
    for raw_record in res.stdout.split("\x1e"):
        record = raw_record.strip()
        if not record:
            continue
        parts = record.split("\x1f")
        if len(parts) < 6:
            continue
        commits.append(
            {
                "sha": parts[0].strip(),
                "short_sha": parts[1].strip(),
                "subject": parts[2].strip(),
                "date": parts[3].strip(),
                "agent_role": parts[4].strip() or "system",
                "phase": parts[5].strip(),
            }
        )
    return commits


_HEX_SHA_RE = re.compile(r"^[0-9a-fA-F]{4,64}$")
VALID_WORKFLOW_STATUSES = frozenset({"active", "paused", "archived", "completed"})


def inspect_git_commit(
    project_root: Path,
    commit_sha: str,
    *,
    include_patch: bool = False,
) -> dict[str, str]:
    """Inspect a single git commit safely using `git show --stat` (and optional patch)."""
    if not (project_root / ".git").exists():
        raise ValueError("Project git repository is not initialized.")
    if not _HEX_SHA_RE.match(commit_sha):
        raise ValueError(f"Invalid commit SHA: {commit_sha!r}")
    args = ["show", "--patch" if include_patch else "--stat", "--format=fuller", commit_sha]
    res = _run_git(project_root, args)
    if res.returncode != 0:
        raise ValueError(f"Commit not found: {commit_sha!r}")
    text = res.stdout.strip()
    summary = ""
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith(("commit ", "Author:", "AuthorDate:", "Commit:", "CommitDate:")):
            continue
        summary = stripped
        break
    out: dict[str, str] = {"sha": commit_sha, "summary": summary, "stat": text}
    if include_patch:
        out["diff"] = text
    return out


def revert_git_commit(project_root: Path, commit_sha: str) -> dict[str, Any]:
    """Revert a single agent commit cleanly without destroying history."""
    if not (project_root / ".git").exists():
        raise ValueError("Project git repository is not initialized.")
    if not commit_sha or not all(c in "0123456789abcdefABCDEF" for c in commit_sha):
        raise ValueError(f"Invalid commit SHA: {commit_sha!r}")
    with get_git_lock(project_root):
        res = _run_git_with_lock_retry(project_root, ["revert", "--no-edit", commit_sha])
        if res.returncode != 0:
            _run_git(project_root, ["revert", "--abort"])
            raise RuntimeError(f"Git revert failed: {res.stderr.strip() or res.stdout.strip()}")
        return {"reverted": commit_sha, "new_head": get_head_commit(project_root)}


def render_execution_boundary(project_root: Path) -> str:
    boundary = {
        "version": "1.0",
        "scope": "project",
        "approval_model": "hmac_signed_gates",
        "allowed_write_roots": [str(project_root)],
        "allowed_delete_roots": [str(project_root / "scratch")],
        "host_budgets": {
            "max_ram_pct": 75,
            "max_vram_pct": 85,
            "min_free_disk_gb": 20,
            "default_run_timeout_s": 3600,
        },
        "prohibitions": [
            "delete_outside_scratch",
            "write_raw_datasets_directly_to_data_dir",
            "modify_global_or_shared_conda_env",
            "alter_os_or_driver_config",
            "fabricate_pass_or_verified_status",
            "overwrite_historical_run_artifacts",
            "bypass_human_gate_approval",
            "egress_raw_restricted_phi_via_mcp",
        ],
    }
    return yaml.safe_dump(boundary, sort_keys=False)


async def sync_project_contracts(
    conn: aiosqlite.Connection,
    *,
    project_id: str,
    data_dir: Path,
    activity_tracker: Any | None = None,
) -> None:
    """Regenerate `project.yaml` (preserving user keys), `AGENTS.md`, `CLAUDE.md`, `HANDOFF.md` & `.ors/` cleanly."""
    cur = await conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,))
    proj = await cur.fetchone()
    await cur.close()
    if proj is None:
        return

    proj_dict = _hydrate_project_row(dict(proj))
    secondary_packs = proj_dict["secondary_domain_packs"]
    root = Path(proj_dict["root_path"])
    root.mkdir(parents=True, exist_ok=True)
    hint = await build_next_hint(conn, project_id)

    cur = await conn.execute(
        """
        SELECT d.privacy_tier, COUNT(*) AS cnt
        FROM project_datasets pd
        JOIN datasets d ON d.id = pd.dataset_id
        WHERE pd.project_id = ?
        GROUP BY d.privacy_tier
        """,
        (project_id,),
    )
    tier_rows = await cur.fetchall()
    await cur.close()
    tiers_summary = (
        ", ".join(f"{r['privacy_tier']}={r['cnt']}" for r in tier_rows) or "none attached"
    )

    cur = await conn.execute(
        "SELECT owner, title, status FROM human_ai_tasks WHERE project_id = ? AND owner IN ('human', 'joint') AND status != 'done' ORDER BY CASE owner WHEN 'human' THEN 0 ELSE 1 END, updated_at DESC LIMIT 8",
        (project_id,),
    )
    human_tasks = [
        f"[{r['owner']}/{r['status']}] {r['title']}"
        for r in await cur.fetchall()
    ]
    await cur.close()

    open_requests: list[str] = []
    try:
        cur_req = await conn.execute(
            """
            SELECT title, kind FROM human_requests
            WHERE status = 'open' AND (project_id = ? OR project_id IS NULL)
            ORDER BY CASE priority WHEN 'blocking' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, created_at DESC
            LIMIT 5
            """,
            (project_id,),
        )
        open_requests = [f"[{r['kind']}] {r['title']}" for r in await cur_req.fetchall()]
        await cur_req.close()
    except Exception:
        pass

    def _write_if_changed(path: Path, text: str) -> None:
        if path.is_file():
            try:
                if path.read_text(encoding="utf-8", errors="ignore") == text:
                    return
            except OSError:
                pass
        atomic_write_text(path, text)

    # Preserve custom human metadata keys (authors, orcid, license, keywords, repository_url) in project.yaml
    existing_yaml: dict[str, Any] = {}
    py_path = root / "project.yaml"
    if py_path.is_file():
        try:
            loaded = yaml.safe_load(py_path.read_text(encoding="utf-8", errors="ignore"))
            if isinstance(loaded, dict):
                existing_yaml = loaded
        except Exception:
            pass
    project_meta = {
        **existing_yaml,
        "id": proj_dict["id"],
        "slug": proj_dict["slug"],
        "name": proj_dict["name"],
        "domain_pack": proj_dict["domain_pack"],
        "secondary_domain_packs": secondary_packs,
        "deliverable_type": proj_dict["deliverable_type"],
        "rigor_mode": proj_dict.get("rigor_mode") or "standard",
        "current_phase": proj_dict["current_phase"],
        "workflow_status": proj_dict["workflow_status"],
        "target_journal_id": proj_dict["target_journal_id"],
        "reporting_standard": proj_dict["reporting_standard"],
    }
    _write_if_changed(py_path, yaml.safe_dump(project_meta, sort_keys=False))

    lessons_md = "\n".join(
        f"  - {item['title']}" for item in hint.get("active_memory_lessons", [])
    ) or "  - (none yet)"

    secondary_summary = (
        f" | **Secondary Subjects:** {', '.join(f'`{s}`' for s in secondary_packs)}"
        if secondary_packs
        else ""
    )
    agents_md = (
        f"# OpenResearchStudio Project Contract — {proj_dict['name']}\n"
        f"<!-- AUTO-GENERATED by OpenResearchStudio. Put human notes in notes/, not here. -->\n\n"
        f"## Instant Resume Protocol (Any Coding Harness)\n"
        f"1. Read `.ors/manifest.json` (`<1,700 tokens`) OR call `studio__project_overview(\"{proj_dict['slug']}\")`.\n"
        f"2. Call `studio__memory_search` at session start and `studio__memory_record` proactively for reusable pitfalls/decisions.\n"
        f"3. Follow `.ors/claims_index.json` & `.ors/repro_recipe.json` instead of scanning raw prose/logs.\n"
        f"4. Respect `rigor_mode={proj_dict.get('rigor_mode') or 'standard'}` and active dataset PHI tiers.\n"
        f"5. Lit review: screen >=50-100+ unique papers (`ors:comprehensive-literature-review`), read full-text PDFs via `studio__query_literature_cache(..., include_fulltext=True)`, and clear queues with `studio__resolve_paywalled_papers`.\n"
        f"6. Data: verify raw bytes independently into `protocol/dataset_verification.md` (`ors:dataset-independent-verification`); pause on material discrepancies.\n"
        f"7. Parallelize independent read-only searches/screening across sub-agents when supported (serialize writes; respect PHI).\n"
        f"8. **Never bypass Studio MCP or approval gates:** route project edits, paper saves, and milestone transitions through Studio MCP (`studio__write_project_file`, `studio__advance_phase`, `studio__request_gate_review`) instead of writing directly to `protocol/`, `results/`, or `manuscript/` on disk while earlier gates are locked.\n"
        f"9. **Workspace Output & Tracked Symlink Discipline:** Write canonical study outputs directly into this Studio workspace via `studio__write_project_file` (or remote upload via Action Inbox). **Never create raw `ln -s` symlinks.** Register external datasets strictly via `studio__link_local_dataset` (under `data/`), and link external non-dataset outputs (`results/`, `figures/`, `src/`, `notes/`, `briefs/`, `scratch/`) read-only via `studio__link_workspace_artifact` so they are PHI-scanned, `.gitignore`-tracked, and visible in Studio.\n\n"
        f"- **Project ID:** `{proj_dict['id']}` | **Slug:** `{proj_dict['slug']}`\n"
        f"- **Domain Pack:** `{proj_dict['domain_pack']}`{secondary_summary}\n"
        f"- **Deliverable:** `{proj_dict['deliverable_type']}` | **Phase:** `{proj_dict['current_phase']}` "
        f"| **Rigor:** `{proj_dict.get('rigor_mode') or 'standard'}` "
        f"| **Status:** `{proj_dict['workflow_status']}` | **Pending Gate:** `{hint.get('pending_human_gate') or 'none'}`\n"
        f"- **Data Tiers Active:** {tiers_summary} *(NEVER expose raw rows of `restricted-phi`!)*\n"
        f"- **Saved Papers:** {hint.get('papers_count', 0)} "
        f"| **Open Paywall Queue:** {hint.get('open_paywall_count', 0)} "
        f"| **Open Templates:** {hint.get('open_templates_count', 0)} "
        f"| **Active Memory Entries:** {hint.get('memory_entries_count', 0)}\n"
        f"- **Open Human Comments:** {hint.get('open_comments_count', 0)} "
        f"*(call `studio__list_comments(project_id=\"{proj_dict['slug']}\", status=\"open\")`)*\n"
        f"- **Open Human Action Requests:** {len(open_requests)} "
        f"({', '.join(open_requests) if open_requests else 'none'})\n"
        f"- **Target Venue:** `{proj_dict['target_journal_id'] or 'unselected'}` "
        f"| **Checklist:** `{proj_dict['reporting_standard'] or 'none'}`\n"
        f"- **Allowed Write/Delete Roots:** `{root}/` and `{root}/scratch/` "
        f"*(NEVER overwrite raw data/ files; derived outputs may go under data/derived/ or results/)*\n"
        f"- **Human-Owned Tasks Pending:** {', '.join(human_tasks) if human_tasks else 'none'}\n"
        f"- **Recommended Skills Right Now:** {', '.join(hint.get('recommended_skills', []))}\n"
        f"- **Allowed Next Actions:** {', '.join(hint.get('allowed_next_actions', []))}\n"
        f"- **Active Lab Lessons Learned:**\n{lessons_md}\n"
    )
    _write_if_changed(root / "AGENTS.md", agents_md)
    _write_if_changed(root / "CLAUDE.md", agents_md)

    nudges_md = "\n".join(f"- {n}" for n in hint.get("nudges", [])) or "- None"
    handoff_md = (
        f"# Session Handoff — {proj_dict['name']}\n\n"
        f"## Current State\n"
        f"- Project ID: `{proj_dict['id']}` | Slug: `{proj_dict['slug']}`\n"
        f"- Domain Pack: `{proj_dict['domain_pack']}`{secondary_summary}\n"
        f"- Machine State Graph: `.ors/manifest.json` (deterministic, `<1,700 tokens`)\n"
        f"- Phase: `{proj_dict['current_phase']}` ({proj_dict['workflow_status']}, rigor=`{proj_dict.get('rigor_mode') or 'standard'}`)\n"
        f"- Pending Gate: `{hint.get('pending_human_gate') or 'none'}` ({hint.get('pending_human_gate_status') or 'none'})\n"
        f"- Saved Papers: `{hint.get('papers_count', 0)}` | Open Paywall Queue: `{hint.get('open_paywall_count', 0)}` | Open Templates: `{hint.get('open_templates_count', 0)}`\n"
        f"- Active Memory Entries: `{hint.get('memory_entries_count', 0)}`\n"
        f"- Open Anchored Comments: `{hint.get('open_comments_count', 0)}`\n"
        f"- Open Human Action Requests: `{hint.get('open_human_requests_count', 0)}`\n"
        f"- Next Actions: {', '.join(hint.get('allowed_next_actions', []))}\n\n"
        f"## Active Quality Nudges\n{nudges_md}\n\n"
        f"## Session Checklist\n"
        f"- Call `studio__memory_search` on resume & `studio__memory_record` for reusable lessons.\n"
        f"- Read full-text PDFs (`studio__query_literature_cache(..., include_fulltext=True)`) instead of abstract-only guessing; screen >=50-100+ papers before Gate 1.\n"
        f"- Verify datasets independently into `protocol/dataset_verification.md` before Gate 2 / modeling; delegate parallel read-only work to sub-agents when supported.\n\n"
        f"## Open Human Action Requests (Action Inbox)\n"
        + ("\n".join(f"- [ ] {r}" for r in open_requests) if open_requests else "- None")
        + "\n\n## Pending Human-Owned Tasks\n"
        + ("\n".join(f"- [ ] {t}" for t in human_tasks) if human_tasks else "- None")
        + "\n"
    )
    _write_if_changed(root / "HANDOFF.md", handoff_md)

    # Refresh lightweight gitignored .ors/ state graph
    try:
        from openresearchstudio.studio.dual_pub import compile_live_ors

        await compile_live_ors(conn, proj_dict, data_dir=data_dir, activity_tracker=activity_tracker)
    except Exception:
        pass


async def append_decision_log(project_root: Path, entry: str) -> None:
    path = project_root / "DECISIONS.md"
    existing = path.read_text(encoding="utf-8") if path.exists() else "# Decisions Log\n\n"
    atomic_write_text(path, f"{existing}- `{_utc_now_iso()}` — {entry}\n")


async def append_revision_log(project_root: Path, entry: str) -> None:
    path = project_root / "REVISION_LOG.md"
    existing = path.read_text(encoding="utf-8") if path.exists() else "# Revision Log\n\n"
    atomic_write_text(path, f"{existing}- `{_utc_now_iso()}` — {entry}\n")


async def create_project(
    conn: aiosqlite.Connection,
    *,
    data_dir: Path,
    name: str,
    description: str = "",
    slug: str | None = None,
    domain_pack: str | None = None,
    secondary_domain_packs: list[str] | None = None,
    domain_packs_dir: Path | None = None,
    deliverable_type: str = "paper",
    rigor_mode: str = "standard",
) -> dict[str, Any]:
    """Create a project DB record, canonical 12-folder tree, git repo, and initial gates."""
    final_slug = validate_slug(slug) if slug else slugify(name)
    clean_rigor = (rigor_mode or "standard").strip().lower()
    if clean_rigor not in VALID_RIGOR_MODES:
        raise ValueError(
            f"Invalid rigor_mode {rigor_mode!r}; expected one of {sorted(VALID_RIGOR_MODES)}."
        )
    cur = await conn.execute("SELECT id FROM projects WHERE slug = ?", (final_slug,))
    if await cur.fetchone() is not None:
        await cur.close()
        raise ValueError(f"Project with slug {final_slug!r} already exists.")
    await cur.close()

    prefs = await get_studio_preferences(conn)
    fallback_pack = str(prefs.get("default_domain_pack") or "biomedical-engineering").strip() or "biomedical-engineering"
    dp_dir = domain_packs_dir
    if dp_dir is None:
        from openresearchstudio.paths import resolve_domain_packs_dir

        candidate = resolve_domain_packs_dir()
        if candidate.is_dir():
            dp_dir = candidate
    enabled_packs = list(prefs.get("enabled_domain_packs") or [])
    inferred = infer_project_domains(
        name,
        description,
        domain_packs_dir=dp_dir,
        fallback_pack=fallback_pack,
        allowed_packs=enabled_packs if enabled_packs else None,
    )
    raw_dp = (domain_pack or "").strip()
    if not raw_dp or raw_dp.lower() == "auto":
        resolved_primary = str(inferred["primary"])
        resolved_secondary_raw: Any = (
            inferred["secondary"] if secondary_domain_packs is None else secondary_domain_packs
        )
    else:
        resolved_primary = raw_dp
        resolved_secondary_raw = [] if secondary_domain_packs is None else secondary_domain_packs
    resolved_secondary = parse_secondary_domain_packs(resolved_secondary_raw, primary=resolved_primary)

    project_id = str(uuid.uuid4())
    root = (data_dir / "projects" / final_slug).resolve()
    for sub in PROJECT_SUBDIRS:
        (root / sub).mkdir(parents=True, exist_ok=True)

    atomic_write_text(root / "execution_boundary.yaml", render_execution_boundary(root))
    atomic_write_text(root / "notes" / "00_brief.md", f"# {name}\n\n{description}\n")
    atomic_write_text(root / "DECISIONS.md", f"# Decisions Log — {name}\n\n")
    atomic_write_text(root / "REVISION_LOG.md", f"# Revision Log — {name}\n\n")
    atomic_write_text(
        root / ".gitignore",
        ".ors/\nscratch/\nlogs/\n*.tmp\n__pycache__/\n.venv/\nvenv/\ndata/*\n!data/.gitkeep\n",
    )
    atomic_write_text(
        root / ".cursor" / "rules" / "openresearchstudio.mdc",
        "---\ndescription: OpenResearchStudio project continuity\nalwaysApply: true\n---\n"
        "Read `AGENTS.md` and `.ors/manifest.json` (or call `studio__project_overview`) before taking action.\n",
    )
    atomic_write_text(root / "data" / ".gitkeep", "")

    now = _utc_now_iso()
    await conn.execute(
        """
        INSERT INTO projects (
            id, slug, name, description, domain_pack, secondary_domain_packs_json, deliverable_type,
            rigor_mode, current_phase, workflow_status, root_path, git_branch, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'init', 'active', ?, 'main', ?, ?)
        """,
        (
            project_id,
            final_slug,
            name,
            description,
            resolved_primary,
            json.dumps(resolved_secondary),
            deliverable_type,
            clean_rigor,
            str(root),
            now,
            now,
        ),
    )
    await conn.commit()
    await ensure_project_gates(conn, project_id)
    await sync_project_contracts(conn, project_id=project_id, data_dir=data_dir)
    init_project_git(root)
    commit_project_change(
        root,
        [],
        message=f"init: scaffold OpenResearchStudio project {final_slug}",
        agent_role="system",
        phase="init",
        tool_name="create_project",
    )
    return await get_project(conn, project_id)


async def get_project(conn: aiosqlite.Connection, id_or_slug: str) -> dict[str, Any]:
    cur = await conn.execute(
        "SELECT * FROM projects WHERE id = ? OR slug = ?",
        (id_or_slug, id_or_slug),
    )
    row = await cur.fetchone()
    await cur.close()
    if row is None:
        raise KeyError(f"Project not found: {id_or_slug!r}")
    return _hydrate_project_row(dict(row))


async def update_project(
    conn: aiosqlite.Connection,
    *,
    id_or_slug: str,
    data_dir: Path,
    name: str | None = None,
    description: str | None = None,
    workflow_status: str | None = None,
    domain_pack: str | None = None,
    secondary_domain_packs: list[str] | None = None,
    deliverable_type: str | None = None,
    rigor_mode: str | None = None,
    domain_packs_dir: Path | None = None,
) -> dict[str, Any]:
    """Update mutable project metadata and re-sync AGENTS.md / project.yaml."""
    proj = await get_project(conn, id_or_slug)
    new_name = proj["name"]
    new_desc = proj["description"]
    new_status = proj["workflow_status"]
    new_domain_pack = str(proj["domain_pack"])
    new_secondary = list(proj.get("secondary_domain_packs") or [])
    new_deliverable = str(proj.get("deliverable_type") or "paper")
    new_rigor = str(proj.get("rigor_mode") or "standard")

    if name is not None:
        cleaned = name.strip()
        if not cleaned or len(cleaned) > 120:
            raise ValueError("Project name must be between 1 and 120 characters.")
        new_name = cleaned
    if description is not None:
        new_desc = description.strip()
    if workflow_status is not None:
        ws = workflow_status.strip().lower()
        if ws not in VALID_WORKFLOW_STATUSES:
            raise ValueError(
                f"Invalid workflow_status: {workflow_status!r}. Must be one of {sorted(VALID_WORKFLOW_STATUSES)}."
            )
        new_status = ws
    if deliverable_type is not None:
        dt = deliverable_type.strip()
        if not dt or len(dt) > 60:
            raise ValueError("deliverable_type must be between 1 and 60 characters.")
        new_deliverable = dt
    if rigor_mode is not None:
        rm = rigor_mode.strip().lower()
        if rm not in VALID_RIGOR_MODES:
            raise ValueError(
                f"Invalid rigor_mode {rigor_mode!r}; expected one of {sorted(VALID_RIGOR_MODES)}."
            )
        new_rigor = rm

    if domain_pack is not None or secondary_domain_packs is not None:
        from openresearchstudio.studio.journals import list_domain_packs

        dp_dir = domain_packs_dir
        if dp_dir is None:
            from openresearchstudio.paths import resolve_domain_packs_dir

            cand = resolve_domain_packs_dir()
            if cand.is_dir():
                dp_dir = cand
        installed_packs = {p["id"] for p in list_domain_packs(dp_dir)} if dp_dir is not None else set()

        if domain_pack is not None:
            dp = domain_pack.strip()
            valid_packs = installed_packs | {"general"} if installed_packs else {dp}
            if dp not in valid_packs:
                raise ValueError(
                    f"Invalid domain_pack {domain_pack!r}; expected one of {sorted(valid_packs)}."
                )
            new_domain_pack = dp
            if secondary_domain_packs is None:
                new_secondary = parse_secondary_domain_packs(
                    new_secondary,
                    primary=new_domain_pack,
                )
        if secondary_domain_packs is not None:
            cleaned_sec = parse_secondary_domain_packs(
                secondary_domain_packs,
                primary=new_domain_pack,
            )
            if installed_packs:
                bad_sec = [s for s in cleaned_sec if s not in installed_packs]
                if bad_sec:
                    raise ValueError(
                        f"Invalid secondary_domain_packs {bad_sec!r}; expected subset of {sorted(installed_packs)}."
                    )
            new_secondary = cleaned_sec

    now = _utc_now_iso()
    await conn.execute(
        """
        UPDATE projects
        SET name = ?, description = ?, workflow_status = ?,
            domain_pack = ?, secondary_domain_packs_json = ?,
            deliverable_type = ?, rigor_mode = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            new_name,
            new_desc,
            new_status,
            new_domain_pack,
            json.dumps(new_secondary),
            new_deliverable,
            new_rigor,
            now,
            proj["id"],
        ),
    )
    await conn.commit()
    await sync_project_contracts(conn, project_id=proj["id"], data_dir=data_dir)
    return await get_project(conn, proj["id"])


async def delete_project(
    conn: aiosqlite.Connection,
    *,
    id_or_slug: str,
    delete_files: bool = False,
    data_dir: Path | None = None,
) -> dict[str, Any]:
    """Delete project metadata from DB; only remove disk files if explicitly requested and inside data_dir/projects."""
    proj = await get_project(conn, id_or_slug)
    await conn.execute("DELETE FROM projects WHERE id = ?", (proj["id"],))
    await conn.commit()

    files_deleted = False
    if delete_files:
        if data_dir is None:
            raise ValueError("data_dir is required to safely delete project files on disk.")
        projects_root = (data_dir / "projects").resolve()
        target = Path(proj["root_path"]).resolve()
        if not target.is_relative_to(projects_root) or target == projects_root:
            raise PathAccessError(
                f"Refusing to delete path outside managed projects root: {target}"
            )
        if target.exists():
            rmtree_force(target)
            files_deleted = True

    return {
        "deleted": proj["id"],
        "slug": proj["slug"],
        "files_deleted": files_deleted,
    }


async def list_projects(
    conn: aiosqlite.Connection,
    *,
    light: bool = False,
) -> list[dict[str, Any]]:
    """List all projects with constant O(1) batched SQL aggregation (no N+1)."""
    cur = await conn.execute(
        "SELECT * FROM projects ORDER BY pinned DESC, pinned_at DESC, updated_at DESC"
    )
    rows = await cur.fetchall()
    await cur.close()
    if not rows:
        return []

    # Q2: Open comments count per project
    comments_by_pid: dict[str, int] = {}
    c1 = await conn.execute(
        "SELECT project_id, COUNT(*) AS cnt FROM comments WHERE status = 'open' GROUP BY project_id"
    )
    for r in await c1.fetchall():
        comments_by_pid[str(r["project_id"])] = int(r["cnt"])
    await c1.close()

    # Q3: Gates grouped per project + highest-priority pending gate
    gate_meta_by_key = {g["gate_key"]: g for g in GATES}
    gates_by_pid: dict[str, list[dict[str, Any]]] = {}
    c2 = await conn.execute("SELECT * FROM gates ORDER BY project_id, gate_key ASC")
    for r in await c2.fetchall():
        item_g = dict(r)
        gk = str(item_g["gate_key"])
        meta = gate_meta_by_key.get(gk, {})
        item_g["title"] = meta.get("title", gk)
        item_g["unlocks_stage"] = meta.get("unlocks_stage")
        item_g["required_artifacts"] = json.loads(item_g["required_artifacts"] or "[]")
        item_g["missing_checks"] = json.loads(item_g["missing_checks_json"] or "[]")
        item_g["brief_path"] = item_g.get("brief_path") or ""
        gates_by_pid.setdefault(str(item_g["project_id"]), []).append(item_g)
    await c2.close()

    # Q4: Proposed protocol revisions (pivots) per project
    pivots_by_pid: dict[str, int] = {}
    cpv = await conn.execute(
        "SELECT project_id, COUNT(*) AS cnt FROM protocol_revisions WHERE status = 'proposed' GROUP BY project_id"
    )
    for r in await cpv.fetchall():
        pivots_by_pid[str(r["project_id"])] = int(r["cnt"])
    await cpv.close()

    # Q5: Data privacy tiers per project
    tiers_by_pid: dict[str, set[str]] = {}
    c3 = await conn.execute(
        """
        SELECT pd.project_id, d.privacy_tier FROM project_datasets pd
        JOIN datasets d ON d.id = pd.dataset_id
        """
    )
    for r in await c3.fetchall():
        tiers_by_pid.setdefault(str(r["project_id"]), set()).add(str(r["privacy_tier"]))
    await c3.close()

    # Q6: Incomplete task counts per project, owner & status
    tasks_by_pid: dict[str, dict[str, int]] = {}
    c4 = await conn.execute(
        """
        SELECT project_id, owner, status, COUNT(*) AS cnt
        FROM human_ai_tasks
        WHERE status != 'done'
        GROUP BY project_id, owner, status
        """
    )
    for r in await c4.fetchall():
        pid_k = str(r["project_id"])
        owner_k = str(r["owner"])
        status_k = str(r["status"])
        cnt_v = int(r["cnt"])
        bucket = tasks_by_pid.setdefault(
            pid_k, {"human": 0, "joint": 0, "ai": 0, "blocked": 0}
        )
        if owner_k in {"human", "joint", "ai"}:
            bucket[owner_k] += cnt_v
        if status_k == "blocked":
            bucket["blocked"] += cnt_v
    await c4.close()

    # Q7: Paper counts per project
    papers_by_pid: dict[str, int] = {}
    try:
        cp = await conn.execute(
            "SELECT project_id, COUNT(*) AS cnt FROM project_papers GROUP BY project_id"
        )
        for r in await cp.fetchall():
            papers_by_pid[str(r["project_id"])] = int(r["cnt"])
        await cp.close()
    except Exception:
        papers_by_pid = {}

    drift_acks = {} if light else await list_alert_acknowledgements(conn, "phase_drift")
    gate_priority = {"revision_requested": 0, "rejected": 1, "pending": 2}

    results: list[dict[str, Any]] = []
    for row in rows:
        item = _hydrate_project_row(dict(row))
        pid = str(item["id"])
        item["open_comments_count"] = comments_by_pid.get(pid, 0)

        p_gates = gates_by_pid.get(pid, [])
        actionable_gates = [g for g in p_gates if g.get("status") in gate_priority]
        actionable_gates.sort(
            key=lambda g: (gate_priority[str(g["status"])], str(g["gate_key"]))
        )
        if actionable_gates:
            item["pending_gate"] = actionable_gates[0]["gate_key"]
            item["pending_gate_status"] = actionable_gates[0]["status"]
        else:
            item["pending_gate"] = None
            item["pending_gate_status"] = None

        item["pending_pivots_count"] = pivots_by_pid.get(pid, 0)
        item["data_tiers"] = sorted(tiers_by_pid.get(pid, set()))

        tcounts = tasks_by_pid.get(pid, {})
        item["pending_human_tasks"] = tcounts.get("human", 0)
        item["pending_joint_tasks"] = tcounts.get("joint", 0)
        item["pending_ai_tasks"] = tcounts.get("ai", 0)
        item["blocked_tasks_count"] = tcounts.get("blocked", 0)

        papers_count = papers_by_pid.get(pid, 0)
        item["papers_count"] = papers_count
        if light:
            item["phase_drift"] = None
        else:
            item["phase_drift"] = await compute_project_phase_drift(
                conn,
                item,
                ack_row=drift_acks.get(("phase_drift", pid)),
                ack_loaded=True,
                gates=p_gates,
                papers_count=papers_count,
            )
        results.append(item)
    return results


def write_project_file_guarded(
    *,
    project: dict[str, Any],
    rel_path: str,
    content: str,
    collision_guard: CollisionGuard,
    actor_role: str = "lead-researcher",
    commit_message: str | None = None,
    bypass_typing_guard: bool = False,
    read_only_symlink_roots: set[str] | None = None,
) -> dict[str, Any]:
    """Write a project text file obeying Data Write-Lock, read-only link guard, path safety, typing guard, and git."""
    norm = rel_path.replace("\\", "/").lstrip("/")
    root = Path(project["root_path"]).resolve()

    if read_only_symlink_roots:
        for lp in read_only_symlink_roots:
            clean_lp = lp.replace("\\", "/").strip("/")
            if norm == clean_lp or norm.startswith(f"{clean_lp}/"):
                raise PermissionError(
                    f"WORKSPACE_LINK_READ_ONLY: '{norm}' is inside read-only external workspace link '{clean_lp}'. "
                    "Edit the source externally or unlink via studio__link_workspace_artifact(action='unlink')."
                )
    if _has_symlink_component(root, norm):
        raise PermissionError(
            f"WORKSPACE_LINK_READ_ONLY: Cannot write through symlinked path '{norm}'."
        )

    # Data Write-Lock: agents cannot write/fabricate raw files inside data/ (derived outputs allowed in data/derived/)
    is_derived = norm.startswith("data/derived/")
    if actor_role != "human" and (norm == "data" or (norm.startswith("data/") and not is_derived)):
        raise PermissionError(
            "DATA_WRITE_LOCK: Agents cannot write raw dataset files into data/. "
            "Datasets must enter via verified external download or HMAC-signed human upload "
            "(write reproducible derived outputs under data/derived/ or results/)."
        )

    target = resolve_within_root(root, norm)

    if actor_role != "human" and not bypass_typing_guard:
        check = collision_guard.check_agent_write(project["id"], norm)
        if not check.allowed:
            return {
                "status": "USER_EDITING_LOCK",
                "rel_path": norm,
                "retry_after_ms": check.retry_after_ms,
                "message": (
                    f"Human edited '{norm}' recently; retry after {check.retry_after_ms} ms "
                    "to avoid overwriting their work."
                ),
            }

    atomic_write_text(target, content)
    commit_sha = commit_project_change(
        root,
        [norm],
        message=commit_message or f"update {norm}",
        agent_role=actor_role,
        phase=str(project["current_phase"]),
        tool_name="write_project_file",
    )
    return {
        "status": "ok",
        "rel_path": norm,
        "bytes": len(content.encode("utf-8")),
        "git_commit_sha": commit_sha,
    }


_SKIP_WORKSPACE_DIRS: frozenset[str] = frozenset(
    {
        ".git",
        ".venv",
        "venv",
        "node_modules",
        "__pycache__",
        ".pytest_cache",
        ".ruff_cache",
        ".mypy_cache",
        ".ipynb_checkpoints",
    }
)

_BINARY_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".zip",
        ".gz",
        ".tar",
        ".tgz",
        ".bz2",
        ".xz",
        ".7z",
        ".pdf",
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
        ".gif",
        ".bmp",
        ".ico",
        ".mp4",
        ".mov",
        ".avi",
        ".mkv",
        ".wav",
        ".mp3",
        ".flac",
        ".ogg",
        ".edf",
        ".bdf",
        ".fif",
        ".h5",
        ".hdf5",
        ".pt",
        ".pth",
        ".ckpt",
        ".onnx",
        ".pkl",
        ".pickle",
        ".npy",
        ".npz",
        ".parquet",
        ".feather",
        ".xlsx",
        ".xls",
        ".docx",
        ".doc",
        ".pptx",
        ".ppt",
        ".pyc",
        ".so",
        ".dylib",
        ".dll",
    }
)


def _format_mtime_iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _assert_not_git_or_root(project_root: Path, rel_path: str) -> tuple[str, Path]:
    norm = rel_path.replace("\\", "/").strip().lstrip("/").rstrip("/")
    if not norm or norm == ".":
        raise PathAccessError("Operation on project root is not allowed.")
    parts = norm.split("/")
    if ".git" in parts:
        raise PathAccessError("Access to .git internals is not allowed.")
    target = resolve_within_root(project_root, norm)
    if target == project_root.resolve():
        raise PathAccessError("Operation on project root is not allowed.")
    return norm, target


def list_project_directories(project_root: Path) -> list[dict[str, str]]:
    """List workspace subdirectories (including empty canonical folders) excluding `.git`, virtualenvs, and caches."""
    dirs: list[dict[str, str]] = []
    if not project_root.exists():
        return dirs
    for dirpath, dirnames, _filenames in os.walk(project_root):
        parent = Path(dirpath)
        kept: list[str] = []
        for d in sorted(dirnames):
            if d in _SKIP_WORKSPACE_DIRS:
                continue
            dp = parent / d
            rel = dp.relative_to(project_root).as_posix()
            dirs.append({"path": rel})
            if not _is_link_or_junction(dp):
                kept.append(d)
        dirnames[:] = kept
    dirs.sort(key=lambda e: e["path"])
    return dirs


def list_project_files(
    project_root: Path,
    *,
    prefix: str | None = None,
    glob: str | None = None,
    include_dirs: bool = False,
    expand_symlink_roots: dict[str, Path] | None = None,
    workspace_link_rels: set[str] | None = None,
    exclude_paths: set[str] | None = None,
    max_per_symlink_root: int = 300,
    limit: int | None = None,
    offset: int = 0,
) -> list[dict[str, Any]]:
    """List workspace files safely excluding `.git`, `.ors`, virtualenvs, and caches."""
    import fnmatch

    entries: list[dict[str, Any]] = []
    if not project_root.exists():
        return entries
    norm_prefix = (prefix or "").replace("\\", "/").lstrip("/")
    norm_glob = (glob or "").strip()
    expand_map = {
        k.replace("\\", "/").strip("/"): v.resolve()
        for k, v in (expand_symlink_roots or {}).items()
    }
    ws_rels = {r.replace("\\", "/").strip("/") for r in (workspace_link_rels or set())}
    excl = {r.replace("\\", "/").strip("/") for r in (exclude_paths or set()) if r.strip("/")}

    def _is_excluded(rel_path: str) -> bool:
        return bool(excl) and any(rel_path == e or rel_path.startswith(f"{e}/") for e in excl)

    def _matches(rel_path: str) -> bool:
        if _is_excluded(rel_path):
            return False
        if norm_prefix and not rel_path.startswith(norm_prefix):
            return False
        if norm_glob and not (
            fnmatch.fnmatch(rel_path, norm_glob)
            or fnmatch.fnmatch(Path(rel_path).name, norm_glob)
        ):
            return False
        return True

    for dirpath, dirnames, filenames in os.walk(project_root):
        parent = Path(dirpath)
        kept_dirs: list[str] = []
        for d in sorted(dirnames):
            if d in _SKIP_WORKSPACE_DIRS or d == ".ors":
                continue
            dp = parent / d
            rel = dp.relative_to(project_root).as_posix()
            if _is_link_or_junction(dp):
                is_ws_link = rel in ws_rels
                if _matches(rel) and (include_dirs or rel not in expand_map):
                    try:
                        st = dp.stat() if dp.exists() else None
                        size = st.st_size if st else 0
                        mtime = _format_mtime_iso(st.st_mtime) if st else ""
                    except OSError:
                        size = 0
                        mtime = ""
                    dir_entry: dict[str, Any] = {
                        "path": rel,
                        "size": size,
                        "mtime": mtime,
                        "is_symlink": True,
                        "is_dir": dp.is_dir(),
                        "ext": dp.suffix.lower(),
                    }
                    if is_ws_link:
                        dir_entry["is_linked_external"] = True
                        dir_entry["via_workspace_link"] = rel
                    entries.append(dir_entry)
                if rel in expand_map and expand_map[rel].is_dir():
                    real_root = expand_map[rel]
                    added = 0
                    for sdir, sdirs, sfiles in os.walk(real_root, followlinks=False):
                        sdirs[:] = [sd for sd in sorted(sdirs) if sd not in _SKIP_WORKSPACE_DIRS]
                        sparent = Path(sdir)
                        for sf in sorted(sfiles):
                            if added >= max_per_symlink_root:
                                break
                            sp = sparent / sf
                            try:
                                sp_res = sp.resolve()
                                if not (sp_res == real_root or sp_res.is_relative_to(real_root)):
                                    continue
                                if not sp_res.is_file():
                                    continue
                                sst = sp_res.stat()
                                sz = sst.st_size
                                mt = _format_mtime_iso(sst.st_mtime)
                            except OSError:
                                continue
                            child_rel = sp.relative_to(real_root).as_posix()
                            full_rel = f"{rel}/{child_rel}"
                            if not _matches(full_rel):
                                continue
                            child_entry: dict[str, Any] = {
                                "path": full_rel,
                                "size": sz,
                                "mtime": mt,
                                "is_symlink": True,
                                "ext": sp.suffix.lower(),
                            }
                            if is_ws_link:
                                child_entry["is_linked_external"] = True
                                child_entry["via_workspace_link"] = rel
                            else:
                                child_entry["via_dataset_symlink"] = rel
                            entries.append(child_entry)
                            added += 1
                        if added >= max_per_symlink_root:
                            break
                continue
            if include_dirs and _matches(rel):
                entries.append(
                    {
                        "path": rel,
                        "size": 0,
                        "mtime": "",
                        "is_symlink": False,
                        "is_dir": True,
                        "ext": "",
                    }
                )
            kept_dirs.append(d)
        dirnames[:] = kept_dirs
        for fname in sorted(filenames):
            p = parent / fname
            if p.is_file() or _is_link_or_junction(p):
                rel = p.relative_to(project_root).as_posix()
                if not _matches(rel):
                    continue
                is_ln = _is_link_or_junction(p)
                try:
                    st = p.stat() if p.exists() else None
                    size = st.st_size if st else 0
                    mtime = _format_mtime_iso(st.st_mtime) if st else ""
                except OSError:
                    size = 0
                    mtime = ""
                f_entry: dict[str, Any] = {
                    "path": rel,
                    "size": size,
                    "mtime": mtime,
                    "is_symlink": is_ln,
                    "ext": p.suffix.lower(),
                }
                if is_ln and rel in ws_rels:
                    f_entry["is_linked_external"] = True
                    f_entry["via_workspace_link"] = rel
                entries.append(f_entry)
    entries.sort(key=lambda e: str(e["path"]))
    if limit is not None:
        return entries[max(0, int(offset)) : max(0, int(offset)) + max(1, int(limit))]
    return entries


def _is_link_or_junction(path: Path) -> bool:
    if path.is_symlink():
        return True
    if hasattr(path, "is_junction"):
        try:
            return bool(path.is_junction())
        except OSError:
            return False
    return False


def _has_symlink_component(root: Path, norm: str) -> bool:
    cur = root
    for part in norm.split("/"):
        if not part:
            continue
        cur = cur / part
        if _is_link_or_junction(cur):
            return True
    return False


def safe_read_project_file(
    project_root: Path,
    rel_path: str,
    *,
    max_bytes: int = 512_000,
    start_line: int | None = None,
    end_line: int | None = None,
    allow_registered_symlink: bool = False,
    allowed_symlink_roots: list[Path] | tuple[Path, ...] | None = None,
) -> dict[str, Any]:
    norm = rel_path.replace("\\", "/").lstrip("/")
    if allow_registered_symlink:
        parts = norm.split("/")
        if ".." in parts:
            raise PathAccessError(f"Path traversal blocked: {rel_path!r}")
        candidate = project_root / norm
        if _has_symlink_component(project_root, norm):
            target = candidate.resolve()
            if allowed_symlink_roots is not None:
                roots = [r.resolve() for r in allowed_symlink_roots]
                if not any(target == r or target.is_relative_to(r) for r in roots):
                    raise PathAccessError(
                        f"Symlink target outside allowed dataset/library roots: {rel_path!r}"
                    )
        else:
            target = resolve_within_root(project_root, norm)
    else:
        target = resolve_within_root(project_root, norm)
    if not target.exists() or not target.is_file():
        raise FileNotFoundError(f"File not found: {rel_path!r}")
    st = target.stat()
    mtime = _format_mtime_iso(st.st_mtime)
    ext = target.suffix.lower()
    mime_hint = mimetypes.guess_type(target.name)[0] or "application/octet-stream"

    with target.open("rb") as fh:
        head = fh.read(8192)
    is_binary = ext in _BINARY_EXTENSIONS or b"\x00" in head

    result: dict[str, Any] = {
        "path": norm,
        "size": st.st_size,
        "mtime": mtime,
        "is_binary": is_binary,
        "mime_hint": mime_hint,
        "truncated": False,
        "content": "",
    }
    if is_binary:
        if ext == ".zip":
            entries: list[dict[str, Any]] = []
            try:
                with zipfile.ZipFile(target, "r") as zf:
                    for info in zf.infolist()[:500]:
                        entries.append(
                            {
                                "name": info.filename,
                                "size": info.file_size,
                                "compressed_size": info.compress_size,
                            }
                        )
            except zipfile.BadZipFile:
                entries = []
            result["zip_entries"] = entries
        return result

    if start_line is not None or end_line is not None:
        lo = max(1, int(start_line)) if start_line else 1
        hi = int(end_line) if end_line else None
        selected_chunks: list[bytes] = []
        selected_bytes = 0
        total_lines = 0
        truncated = False
        with target.open("rb") as fh:
            for line_bytes in fh:
                total_lines += 1
                if total_lines < lo:
                    continue
                if hi is not None and total_lines > hi:
                    truncated = True
                    continue
                if selected_bytes < max_bytes:
                    rem = max_bytes - selected_bytes
                    selected_chunks.append(line_bytes[:rem])
                    selected_bytes += min(len(line_bytes), rem)
                    if len(line_bytes) > rem:
                        truncated = True
                else:
                    truncated = True
        result["total_lines"] = total_lines
        result["start_line"] = lo
        result["end_line"] = min(hi, total_lines) if hi is not None else total_lines
        result["truncated"] = truncated
        result["content"] = b"".join(selected_chunks).decode("utf-8", errors="replace")
        return result

    with target.open("rb") as fh:
        data = fh.read(max_bytes + 1)
    result["truncated"] = len(data) > max_bytes or st.st_size > max_bytes
    result["content"] = data[:max_bytes].decode("utf-8", errors="replace")
    return result


def create_project_folder(project_root: Path, rel_path: str) -> dict[str, Any]:
    """Create a folder inside the project workspace (rejecting `.git` and root traversal)."""
    norm, target = _assert_not_git_or_root(project_root, rel_path)
    target.mkdir(parents=True, exist_ok=True)
    return {"status": "ok", "path": norm}


def move_project_path(
    project_root: Path,
    from_path: str,
    to_path: str,
    *,
    actor_role: str = "human",
    phase: str = "active",
) -> dict[str, Any]:
    """Move or rename a file/directory safely inside the project workspace."""
    norm_from, src = _assert_not_git_or_root(project_root, from_path)
    norm_to, dst = _assert_not_git_or_root(project_root, to_path)
    if not src.exists() and not src.is_symlink():
        raise FileNotFoundError(f"Source not found: {norm_from!r}")
    if dst.exists() or dst.is_symlink():
        raise FileExistsError(f"Destination already exists: {norm_to!r}")
    if src.is_dir() and not src.is_symlink():
        if dst.resolve().is_relative_to(src.resolve()):
            raise ValueError("Cannot move a directory into itself.")
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(src), str(dst))
    commit_sha = commit_project_change(
        project_root,
        [],
        message=f"human move: {norm_from} -> {norm_to}",
        agent_role=actor_role,
        phase=phase,
        tool_name="move_project_path",
    )
    return {
        "status": "ok",
        "from_path": norm_from,
        "to_path": norm_to,
        "git_commit_sha": commit_sha,
    }


def delete_project_path(
    project_root: Path,
    rel_path: str,
    *,
    recursive: bool = False,
    actor_role: str = "human",
    phase: str = "active",
) -> dict[str, Any]:
    """Delete a file, symlink, or directory safely inside the project workspace."""
    norm, target = _assert_not_git_or_root(project_root, rel_path)
    if not target.exists() and not _is_link_or_junction(target):
        raise FileNotFoundError(f"Path not found: {norm!r}")
    if _is_link_or_junction(target) or target.is_file():
        if hasattr(target, "is_junction") and target.is_junction() and not target.is_symlink():
            os.rmdir(target)
        else:
            target.unlink()
    elif target.is_dir():
        if any(target.iterdir()):
            if not recursive:
                raise ValueError(f"Directory is not empty: {norm!r} (pass recursive=true to delete).")
            rmtree_force(target)
        else:
            target.rmdir()
    commit_sha = commit_project_change(
        project_root,
        [],
        message=f"human delete: {norm}",
        agent_role=actor_role,
        phase=phase,
        tool_name="delete_project_path",
    )
    return {"status": "ok", "deleted": norm, "git_commit_sha": commit_sha}


def save_uploaded_project_file(
    project_root: Path,
    dir_path: str,
    filename: str,
    raw_bytes: bytes,
    *,
    phase: str = "active",
) -> dict[str, Any]:
    """Save a browser-uploaded file inside a project directory safely."""
    safe_name = Path(filename).name.strip()
    if not safe_name or safe_name in {".", ".."}:
        raise ValueError("Invalid filename.")
    clean_dir = dir_path.replace("\\", "/").strip().strip("/")
    rel = f"{clean_dir}/{safe_name}" if clean_dir else safe_name
    norm, target = _assert_not_git_or_root(project_root, rel)
    target.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_bytes(target, raw_bytes)
    commit_sha: str | None = None
    if not (norm == "data" or norm.startswith("data/")) and len(raw_bytes) <= 5 * 1024 * 1024:
        commit_sha = commit_project_change(
            project_root,
            [norm],
            message=f"human upload: {norm}",
            agent_role="human",
            phase=phase,
            tool_name="upload_project_file",
        )
    return {
        "status": "ok",
        "rel_path": norm,
        "bytes": len(raw_bytes),
        "git_commit_sha": commit_sha,
    }


def ensure_data_root_structure(data_dir: Path) -> None:
    for sub in ("projects", "datasets", "library/papers", "memory/lab_context", "memory/lessons_learned", "memory/preferences", "memory/study_summaries", "custom_skills", "diagnostics"):
        (data_dir / sub).mkdir(parents=True, exist_ok=True)


def check_safe_delete(project_root: Path, rel_path: str) -> Path:
    """Only allow deletes inside `<project>/scratch/`."""
    target = resolve_within_root(project_root, rel_path)
    scratch = (project_root / "scratch").resolve()
    if not target.is_relative_to(scratch):
        raise PathAccessError(
            "EXECUTION_BOUNDARY: Deletes are restricted to `<project>/scratch/` only."
        )
    return target


def search_project_workspace(
    project_root: Path,
    query: str,
    *,
    prefix: str | None = None,
    glob: str | None = None,
    regex: bool = False,
    case_sensitive: bool = False,
    include_data: bool = False,
    expand_symlink_roots: dict[str, Path] | None = None,
    allowed_file_links: dict[str, Path] | None = None,
    workspace_link_rels: set[str] | None = None,
    exclude_paths: set[str] | None = None,
    max_matches: int = 100,
    context_lines: int = 0,
    max_file_bytes: int = 2 * 1024 * 1024,
    redactor: Any | None = None,
    scrub_phi: bool = True,
) -> dict[str, Any]:
    """Search text files across a project workspace safely with secret & PHI scrubbing."""
    import re as _re

    from openresearchstudio.studio.auditors.phi_scanner import scrub_phi_text

    needle = query or ""
    if not needle:
        raise ValueError("query must not be empty.")
    flags = 0 if case_sensitive else _re.IGNORECASE
    try:
        pattern = _re.compile(needle if regex else _re.escape(needle), flags)
    except _re.error as exc:
        raise ValueError(f"Invalid regex pattern: {exc}") from exc

    bounded_max = max(1, min(500, int(max_matches)))
    ctx_n = max(0, min(5, int(context_lines)))
    root = project_root.resolve()
    eff_expand: dict[str, Path] = {}
    for k, v in (expand_symlink_roots or {}).items():
        clean_k = k.replace("\\", "/").strip("/")
        if include_data or not (clean_k == "data" or clean_k.startswith("data/")):
            eff_expand[clean_k] = v.resolve()
    eff_file_links = {
        k.replace("\\", "/").strip("/"): v.resolve()
        for k, v in (allowed_file_links or {}).items()
    }
    files = list_project_files(
        root,
        prefix=prefix,
        glob=glob,
        expand_symlink_roots=(eff_expand or None),
        workspace_link_rels=workspace_link_rels,
        exclude_paths=exclude_paths,
    )

    matches: list[dict[str, Any]] = []
    files_searched = 0
    truncated = False

    def _scrub(line: str) -> str:
        out = line
        if redactor is not None:
            with suppress(Exception):
                out = redactor.scrub_str(out)
        if scrub_phi:
            out = scrub_phi_text(out)
        return out[:400]

    for entry in files:
        rel = str(entry["path"])
        if not include_data and (rel == "data" or rel.startswith("data/")):
            continue
        if int(entry.get("size") or 0) > max_file_bytes:
            continue
        ext = str(entry.get("ext") or "").lower()
        if ext in _BINARY_EXTENSIONS:
            continue
        try:
            fp = root / rel
            if _has_symlink_component(root, rel):
                target = fp.resolve()
                if rel in eff_file_links and target == eff_file_links[rel]:
                    pass
                elif eff_expand and any(
                    (rel == k or rel.startswith(f"{k}/"))
                    and (target == r or target.is_relative_to(r))
                    for k, r in eff_expand.items()
                ):
                    pass
                else:
                    continue
            else:
                target = resolve_within_root(root, rel)
            if not target.is_file():
                continue
            with target.open("rb") as fh:
                head = fh.read(4096)
            if b"\x00" in head:
                continue
            text = target.read_text(encoding="utf-8", errors="replace")
        except Exception:
            continue

        files_searched += 1
        lines = text.splitlines()
        for idx, line in enumerate(lines):
            if pattern.search(line):
                m_item: dict[str, Any] = {
                    "path": rel,
                    "line_number": idx + 1,
                    "line": _scrub(line),
                }
                if ctx_n > 0:
                    lo = max(0, idx - ctx_n)
                    hi = min(len(lines), idx + ctx_n + 1)
                    m_item["context"] = [
                        {"line_number": j + 1, "line": _scrub(lines[j])}
                        for j in range(lo, hi)
                    ]
                matches.append(m_item)
                if len(matches) >= bounded_max:
                    truncated = True
                    break
        if truncated:
            break

    return {
        "query": needle,
        "regex": regex,
        "files_searched": files_searched,
        "matches": matches,
        "total_matches_returned": len(matches),
        "truncated": truncated,
    }


def extract_project_zip(
    project_root: Path,
    zip_rel_path: str,
    dest_rel_path: str | None = None,
    *,
    max_files: int = 500,
    max_total_bytes: int = 100 * 1024 * 1024,
    actor_role: str = "lead-researcher",
    phase: str = "active",
) -> dict[str, Any]:
    """Safely extract a workspace `.zip` archive into `dest_rel_path` (blocks zip-slip & bombs)."""
    root = project_root.resolve()
    norm_zip = zip_rel_path.replace("\\", "/").lstrip("/")
    src_zip = resolve_within_root(root, norm_zip)
    if not src_zip.is_file():
        raise FileNotFoundError(f"ZIP file not found: {norm_zip!r}")

    if dest_rel_path and dest_rel_path.strip():
        clean_dest = dest_rel_path.replace("\\", "/").strip().strip("/")
    elif norm_zip.startswith("manuscript/template/"):
        clean_dest = f"manuscript/template/{src_zip.stem}"
    else:
        clean_dest = f"scratch/extracted/{src_zip.stem}"
    norm_dest, dest_dir = _assert_not_git_or_root(root, clean_dest)

    extracted: list[str] = []
    total_bytes = 0
    with zipfile.ZipFile(src_zip, "r") as zf:
        infos = [i for i in zf.infolist() if not i.is_dir()]
        if len(infos) > max_files:
            raise ValueError(f"ZIP exceeds max file count ({len(infos)} > {max_files}).")
        for info in infos:
            member = info.filename.replace("\\", "/")
            if member.startswith("/") or ".." in member.split("/"):
                raise PermissionError(f"Unsafe zip member path blocked: {info.filename!r}")
            total_bytes += int(info.file_size or 0)
            if total_bytes > max_total_bytes:
                raise ValueError(f"ZIP uncompressed content exceeds {max_total_bytes} byte limit.")
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest_resolved = dest_dir.resolve()
        for info in infos:
            out_path = (dest_resolved / info.filename).resolve()
            if not out_path.is_relative_to(dest_resolved):
                raise PermissionError(f"Unsafe zip member path blocked: {info.filename!r}")
            out_path.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info, "r") as sf, out_path.open("wb") as df:
                shutil.copyfileobj(sf, df)
            extracted.append(out_path.relative_to(root).as_posix())

    commit_sha = commit_project_change(
        root,
        extracted,
        message=f"extract zip: {norm_zip} -> {norm_dest}",
        agent_role=actor_role,
        phase=phase,
        tool_name="extract_project_zip",
    )
    return {
        "status": "ok",
        "dest_path": norm_dest,
        "extracted_count": len(extracted),
        "extracted_files": extracted[:100],
        "git_commit_sha": commit_sha,
    }


def dump_json(obj: Any) -> str:
    return json.dumps(obj, indent=2)
