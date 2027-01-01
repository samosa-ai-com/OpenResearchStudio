"""Real-time in-memory tracker for active MCP agent sessions and ongoing tool calls."""

from __future__ import annotations

import threading
import time
import uuid
from collections import deque
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def extract_project_ref(raw_args: Mapping[str, Any] | None) -> str | None:
    """Best-effort extraction of a project ID or slug from MCP call arguments."""
    if not raw_args:
        return None
    for key in ("project_id", "project_slug", "project", "id_or_slug", "project_ref"):
        val = raw_args.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return None


def _short_arg_hint(raw_args: Mapping[str, Any] | None, *keys: str) -> str:
    if not raw_args:
        return ""
    for k in keys:
        val = raw_args.get(k)
        if isinstance(val, str) and val.strip():
            text = val.strip()
            return text if len(text) <= 44 else f"{text[:41]}..."
    return ""


def describe_mcp_action(
    tool_name: str | None,
    server_slug: str | None,
    raw_args: Mapping[str, Any] | None = None,
) -> tuple[str, str]:
    """Return `(human_action_label, suggested_tab)` for an MCP tool/resource/prompt call."""
    name = (tool_name or "").strip()
    server = (server_slug or "").strip()

    if server == "studio" or name.startswith("studio__"):
        short = name.removeprefix("studio__")
        rel = _short_arg_hint(raw_args, "rel_path", "artifact_path", "path")
        query = _short_arg_hint(raw_args, "query")
        gate = _short_arg_hint(raw_args, "gate_key")
        stage = _short_arg_hint(raw_args, "target_phase", "target_stage", "next_phase")
        ds_name = _short_arg_hint(raw_args, "name", "dataset_id")
        skill_id = _short_arg_hint(raw_args, "skill_id")
        title = _short_arg_hint(raw_args, "title", "name")

        mapping: dict[str, tuple[str, str]] = {
            "write_project_file": (f"Writing {rel}" if rel else "Writing project file", "files"),
            "read_artifact": (f"Reading {rel}" if rel else "Reading artifact", "files"),
            "list_artifacts": ("Browsing workspace files", "files"),
            "register_figure": (f"Registering figure {rel}" if rel else "Registering figure", "files"),
            "add_comment": (f"Commenting on {rel}" if rel else "Pinning anchored comment", "files"),
            "reply_to_comment": ("Replying to comment thread", "files"),
            "resolve_comment": ("Resolving comment thread", "files"),
            "list_comments": ("Checking open comments", "files"),
            "get_comment_thread": ("Reading comment thread", "files"),
            "search_literature": (f"Searching literature: {query}" if query else "Searching literature", "literature"),
            "save_paper": (f"Saving paper: {title}" if title else "Saving paper to library", "literature"),
            "queue_paywalled_papers": ("Queueing paywalled papers", "literature"),
            "get_paywall_batch": ("Checking paywall queue", "literature"),
            "resolve_paywalled_papers": ("Updating paywall queue", "literature"),
            "query_literature_cache": ("Querying literature cache", "literature"),
            "link_local_dataset": (f"Linking dataset {ds_name}" if ds_name else "Linking local dataset", "data"),
            "discover_datasets": (f"Discovering datasets: {query}" if query else "Discovering open datasets", "data"),
            "run_pilot_dry_run": ("Running pilot feasibility check", "data"),
            "scan_phi": ("Scanning for PHI/PII", "data"),
            "get_dataset_info": ("Inspecting dataset metadata", "data"),
            "list_datasets_metadata": ("Listing datasets", "data"),
            "log_collection_batch_qc": ("Logging batch QC metrics", "data"),
            "advance_phase": (f"Advancing to {stage}" if stage else "Advancing project phase", "pipeline"),
            "request_gate_review": (f"Requesting review for {gate}" if gate else "Requesting gate review", "pipeline"),
            "get_gate_status": ("Checking gate status", "pipeline"),
            "propose_study_pivot": (f"Proposing pivot: {title}" if title else "Proposing study pivot", "pipeline"),
            "commit_analysis_run": ("Committing analysis run", "pipeline"),
            "update_human_ai_task": (f"Updating task: {title}" if title else "Updating work plan task", "pipeline"),
            "get_human_ai_plan": ("Reading Human-AI work plan", "pipeline"),
            "check_preflight_budget": ("Checking host compute budget", "pipeline"),
            "get_host_resources": ("Inspecting host resources", "pipeline"),
            "run_deterministic_auditors": ("Running 6 deterministic auditors", "submission"),
            "match_journals": ("Matching target journals", "submission"),
            "select_journal": ("Selecting target journal", "submission"),
            "queue_journal_template": ("Queueing journal template", "submission"),
            "prepare_review_packet": ("Preparing peer-review packet", "submission"),
            "submit_review_report": ("Submitting peer-review report", "submission"),
            "export_submission_bundle": ("Exporting submission bundle", "submission"),
            "skills_search": (f"Searching skills: {query}" if query else "Searching skill catalog", "hub"),
            "skills_recommend": ("Recommending phase skills", "hub"),
            "skills_load": (f"Loading skill {skill_id}" if skill_id else "Loading skill instructions", "hub"),
            "create_custom_skill": (f"Creating skill {title}" if title else "Creating custom lab skill", "hub"),
            "bulk_toggle_skills": ("Updating active skills", "hub"),
            "memory_record": (f"Recording memory: {title}" if title else "Recording lab memory", "hub"),
            "memory_search": (f"Searching memory: {query}" if query else "Searching lab memory", "hub"),
            "memory_forget": ("Removing memory entry", "hub"),
            "create_project": (f"Creating project {title}" if title else "Creating new project", "files"),
            "update_project": (f"Updating project {title}" if title else "Updating project settings", "pipeline"),
            "list_projects": ("Listing research projects", "pipeline"),
            "project_overview": ("Loading project overview", "pipeline"),
            "get_studio_config": ("Reading Studio config", "hub"),
            "update_studio_config": ("Updating Studio config", "hub"),
            "list_upstream_servers": ("Listing upstream MCP servers", "logs"),
            "add_upstream_server": ("Adding upstream MCP server", "logs"),
            "list_recommended_mcps": ("Listing recommended data MCPs", "logs"),
            "install_mcp_preset": (f"Installing MCP preset {title or _short_arg_hint(raw_args, 'preset_id')}".strip(), "logs"),
            "mine_literature_datasets": (f"Mining benchmark datasets: {query or _short_arg_hint(raw_args, 'topic')}".strip(": "), "data"),
            "report_diagnostic_issue": (f"Logging diagnostic issue: {title}" if title else "Logging diagnostic issue", "logs"),
            "get_diagnostics_summary": ("Reading diagnostic summary", "logs"),
            "list_human_requests": ("Checking Action Inbox", "inbox"),
            "request_human_action": (f"Requesting human action: {title}" if title else "Requesting human action", "inbox"),
            "resolve_human_request": ("Updating Action Inbox item", "inbox"),
            "link_workspace_artifact": (f"Linking workspace artifact: {_short_arg_hint(raw_args, 'rel_path', 'action')}".strip(": "), "files"),
            "run_project_job": (f"Running job: {_short_arg_hint(raw_args, 'entrypoint', 'action')}" if _short_arg_hint(raw_args, "entrypoint", "action") else "Managing project job", "pipeline"),
            "download_open_dataset": (f"Downloading dataset {ds_name}" if ds_name else "Downloading open dataset", "data"),
            "compile_manuscript": ("Compiling manuscript PDF/DOCX", "submission"),
            "list_reviews": ("Reading peer-review reports", "submission"),
            "manage_papers": ("Managing project paper library", "literature"),
            "search_workspace": (f"Searching workspace: {query}" if query else "Searching workspace", "files"),
            "manage_checklists": ("Updating reporting checklists", "submission"),
            "workspace_git_ops": (f"Workspace op: {_short_arg_hint(raw_args, 'action')}" if _short_arg_hint(raw_args, "action") else "Running workspace git op", "files"),
        }
        if short in mapping:
            return mapping[short]
        pretty = short.replace("_", " ").capitalize() or "Using Studio MCP"
        return pretty, "files"

    if server and name:
        return f"Running {server}/{name}", "logs"
    if name:
        return f"Running {name}", "logs"
    return "Calling MCP gateway", "logs"


class AgentActivityTracker:
    """Thread-safe tracker of currently executing and recent MCP calls per agent."""

    def __init__(self, *, recent_maxlen: int = 40) -> None:
        self._lock = threading.RLock()
        self._in_flight: dict[str, dict[str, Any]] = {}
        self._recent: deque[dict[str, Any]] = deque(maxlen=recent_maxlen)
        self._agent_stats: dict[str, dict[str, Any]] = {}
        self._last_project_ref: str | None = None

    def start_call(
        self,
        *,
        mcp_method: str,
        server_slug: str | None,
        tool_name: str | None,
        raw_args: Mapping[str, Any] | None = None,
        machine_id: str | None = None,
        machine_slug: str | None = None,
        agent_id: str | None = None,
        agent_slug: str | None = None,
        token_prefix: str | None = None,
    ) -> dict[str, Any]:
        call_id = uuid.uuid4().hex[:12]
        now_mono = time.monotonic()
        now_iso = _utc_now_iso()
        action_label, target_tab = describe_mcp_action(tool_name, server_slug, raw_args)
        project_ref = extract_project_ref(raw_args)

        record: dict[str, Any] = {
            "call_id": call_id,
            "mcp_method": mcp_method,
            "server_slug": server_slug,
            "tool_name": tool_name,
            "action_label": action_label,
            "target_tab": target_tab,
            "project_ref": project_ref,
            "machine_id": machine_id,
            "machine_slug": machine_slug,
            "agent_id": agent_id,
            "agent_slug": agent_slug,
            "token_prefix": token_prefix,
            "started_at": now_iso,
            "_started_mono": now_mono,
        }

        agent_key = agent_id or agent_slug or token_prefix or "unknown"
        with self._lock:
            self._in_flight[call_id] = record
            if project_ref:
                self._last_project_ref = project_ref
            stats = self._agent_stats.get(agent_key)
            if stats is None:
                stats = {
                    "agent_id": agent_id,
                    "agent_slug": agent_slug,
                    "machine_id": machine_id,
                    "machine_slug": machine_slug,
                    "token_prefix": token_prefix,
                    "last_seen_at": now_iso,
                    "last_seen_mono": now_mono,
                    "last_action": action_label,
                    "last_tool": tool_name,
                    "last_project_ref": project_ref,
                    "call_timestamps": deque(maxlen=200),
                }
                self._agent_stats[agent_key] = stats
            else:
                stats["last_seen_at"] = now_iso
                stats["last_seen_mono"] = now_mono
                stats["last_action"] = action_label
                stats["last_tool"] = tool_name
                if project_ref:
                    stats["last_project_ref"] = project_ref
                if agent_slug:
                    stats["agent_slug"] = agent_slug
                if machine_slug:
                    stats["machine_slug"] = machine_slug
                if token_prefix:
                    stats["token_prefix"] = token_prefix
            stats["call_timestamps"].append(now_mono)
            return {k: v for k, v in record.items() if not k.startswith("_")}

    def finish_call(
        self,
        call_id: str,
        *,
        status: str,
        duration_ms: int,
        error_code: str | None = None,
    ) -> dict[str, Any] | None:
        now_mono = time.monotonic()
        now_iso = _utc_now_iso()
        with self._lock:
            rec = self._in_flight.pop(call_id, None)
            if rec is None:
                return None
            done: dict[str, Any] = {
                k: v for k, v in rec.items() if not k.startswith("_")
            }
            done["status"] = status
            done["duration_ms"] = max(0, int(duration_ms))
            done["error_code"] = error_code
            done["ts"] = now_iso
            self._recent.appendleft(done)

            agent_key = (
                done.get("agent_id")
                or done.get("agent_slug")
                or done.get("token_prefix")
                or "unknown"
            )
            stats = self._agent_stats.get(agent_key)
            if stats is not None:
                stats["last_seen_at"] = now_iso
                stats["last_seen_mono"] = now_mono
            return done

    def snapshot(self, *, active_window_s: float = 180.0, stats_window_s: float = 300.0) -> dict[str, Any]:
        now_mono = time.monotonic()
        with self._lock:
            in_flight_out: list[dict[str, Any]] = []
            for rec in self._in_flight.values():
                item = {k: v for k, v in rec.items() if not k.startswith("_")}
                item["elapsed_ms"] = max(0, int((now_mono - float(rec["_started_mono"])) * 1000))
                in_flight_out.append(item)
            in_flight_out.sort(key=lambda x: x["elapsed_ms"], reverse=True)

            active_agents: list[dict[str, Any]] = []
            in_flight_agents = {
                r.get("agent_id") or r.get("agent_slug") or r.get("token_prefix")
                for r in in_flight_out
            }
            for agent_key, stats in self._agent_stats.items():
                age_s = max(0.0, now_mono - float(stats["last_seen_mono"]))
                is_running = agent_key in in_flight_agents
                if not is_running and age_s > active_window_s:
                    continue
                recent_5m = sum(
                    1 for ts in stats["call_timestamps"] if (now_mono - ts) <= stats_window_s
                )
                active_agents.append(
                    {
                        "agent_id": stats["agent_id"],
                        "agent_slug": stats["agent_slug"],
                        "machine_id": stats["machine_id"],
                        "machine_slug": stats["machine_slug"],
                        "token_prefix": stats["token_prefix"],
                        "status": "running" if is_running else "active",
                        "last_seen_at": stats["last_seen_at"],
                        "last_action": stats["last_action"],
                        "last_tool": stats["last_tool"],
                        "last_project_ref": stats["last_project_ref"],
                        "project_ref": stats["last_project_ref"],
                        "calls_last_5m": recent_5m,
                    }
                )
            active_agents.sort(
                key=lambda a: (0 if a["status"] == "running" else 1, -(datetime.fromisoformat(str(a["last_seen_at"]).replace("Z", "+00:00")).timestamp() if a.get("last_seen_at") else 0.0)),
            )

            return {
                "in_flight": in_flight_out,
                "recent_activity": list(self._recent),
                "active_agents": active_agents,
                "last_project_ref": self._last_project_ref,
            }
