"""Automatic global + per-project forensic diagnostics & behavioral incident logging.

Writes secret-redacted, PHI-safe structured JSONL traces and concise Markdown digests
so any user or AI coding assistant can inspect failures, gate/policy blocks, slow calls,
auditor failures, and behavioral retry loops across Studio runs.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
import uuid
from collections import Counter, deque
from collections.abc import Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from openresearchstudio.studio.auditors.phi_scanner import scrub_phi_text
from openresearchstudio.vault.redactor import SecretRedactor, global_redactor

MAX_LOG_BYTES = 5 * 1024 * 1024
MAX_ROTATED_FILES = 3
SLOW_CALL_THRESHOLD_MS = 10_000
MAX_TAIL_LINES = 2000

VALID_SEVERITIES = frozenset({"info", "warning", "error", "critical"})
VALID_CATEGORIES = frozenset(
    {
        "mcp_error",
        "access_denied",
        "policy_or_gate_block",
        "auditor_failure",
        "upstream_warning",
        "slow_tool_call",
        "behavioral_loop",
        "behavioral_gate_retry",
        "http_error",
        "behavioral_issue",
        "bug_report",
        "missing_feature",
        "reproducibility_blocker",
    }
)

_SOFT_BLOCK_STATUSES = frozenset(
    {
        "BLOCKED",
        "GATE_REQUIRED",
        "GATE_ARTIFACT_LOCKED",
        "HUMAN_SIGN_OFF_REQUIRED",
        "HUMAN_TASK_PROTECTED",
        "ROLE_FORBIDDEN",
        "PHI_EGRESS_BLOCKED",
        "PHI_EXPORT_BLOCKED",
        "PHI_SCAN_INCOMPLETE",
        "RETRACTED_CITATION_BLOCKED",
        "INTEGRITY_BLOCKED",
        "REMOTE_EXEC_DISABLED",
        "BUDGET_EXCEEDED",
        "BUSY",
        "USER_EDITING_LOCK",
        "DATA_WRITE_LOCK",
        "WORKSPACE_LINK_READ_ONLY",
        "error",
    }
)


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _args_digest(redacted_args: str | None) -> str:
    if not redacted_args:
        return "none"
    return hashlib.sha256(redacted_args.encode("utf-8", errors="ignore")).hexdigest()[:12]


def _rotate_if_needed(path: Path, *, max_bytes: int = MAX_LOG_BYTES, backups: int = MAX_ROTATED_FILES) -> None:
    try:
        if not path.exists() or path.stat().st_size < max_bytes:
            return
    except OSError:
        return
    stem = path.stem
    suffix = path.suffix
    parent = path.parent
    oldest = parent / f"{stem}.{backups}{suffix}"
    if oldest.exists():
        try:
            oldest.unlink()
        except OSError:
            pass
    for idx in range(backups - 1, 0, -1):
        src = parent / f"{stem}.{idx}{suffix}"
        dst = parent / f"{stem}.{idx + 1}{suffix}"
        if src.exists():
            try:
                src.replace(dst)
            except OSError:
                pass
    try:
        path.replace(parent / f"{stem}.1{suffix}")
    except OSError:
        pass


def _append_jsonl(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    _rotate_if_needed(path)
    line = json.dumps(payload, default=str, ensure_ascii=False, separators=(",", ":")) + "\n"
    with path.open("a", encoding="utf-8") as fh:
        fh.write(line)


def _read_tail_jsonl(path: Path, *, max_lines: int = MAX_TAIL_LINES) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    buf: deque[str] = deque(maxlen=max_lines)
    try:
        with path.open("r", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                stripped = line.strip()
                if stripped:
                    buf.append(stripped)
    except OSError:
        return []
    out: list[dict[str, Any]] = []
    for raw in buf:
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict):
            out.append(obj)
    return out


def _extract_result_dict(result: Any) -> dict[str, Any] | None:
    """Safely extract a JSON dict payload from a FastMCP ToolResult without throwing."""
    if result is None:
        return None
    if isinstance(result, dict):
        return result
    structured = getattr(result, "structured_content", None) or getattr(result, "structuredContent", None)
    if isinstance(structured, dict):
        if "result" in structured and isinstance(structured["result"], dict) and len(structured) == 1:
            return structured["result"]
        return structured
    content = getattr(result, "content", None)
    if isinstance(content, (list, tuple)):
        for block in content:
            text = getattr(block, "text", None)
            if isinstance(text, str) and text.strip().startswith("{"):
                try:
                    parsed = json.loads(text)
                except json.JSONDecodeError:
                    continue
                if isinstance(parsed, dict):
                    return parsed
    return None


def inspect_mcp_tool_result(result: Any) -> list[dict[str, Any]]:
    """Inspect a tool return payload for soft blocks, auditor failures, or runtime warnings."""
    findings: list[dict[str, Any]] = []
    data = _extract_result_dict(result)
    if not data:
        return findings

    status_val = data.get("status")
    if isinstance(status_val, str) and status_val in _SOFT_BLOCK_STATUSES:
        sev = "error" if status_val == "error" else "warning"
        msg = str(data.get("message") or data.get("detail") or f"Tool returned status={status_val}")
        gate_key = (
            data.get("gate")
            or data.get("gate_key")
            or data.get("required_gate")
            or data.get("target_stage")
        )
        findings.append(
            {
                "category": "policy_or_gate_block",
                "severity": sev,
                "error_code": status_val,
                "message": msg[:400],
                "gate_ref": str(gate_key) if gate_key else None,
            }
        )

    all_passed = data.get("all_passed")
    auditors = data.get("auditors")
    if all_passed is False and isinstance(auditors, dict):
        failed_parts: list[str] = []
        for aud_name, aud_res in auditors.items():
            if isinstance(aud_res, dict) and not aud_res.get("passed", True):
                raw_findings = aud_res.get("findings") or aud_res.get("errors") or []
                cnt = len(raw_findings) if isinstance(raw_findings, list) else 1
                failed_parts.append(f"{aud_name} ({cnt} finding(s))")
        if failed_parts:
            findings.append(
                {
                    "category": "auditor_failure",
                    "severity": "warning",
                    "error_code": "AUDITOR_FAILED",
                    "message": f"Deterministic auditors failed: {', '.join(failed_parts)}",
                }
            )

    runtime_warning = data.get("runtime_warning")
    if isinstance(runtime_warning, str) and runtime_warning.strip():
        findings.append(
            {
                "category": "upstream_warning",
                "severity": "warning",
                "error_code": "UPSTREAM_WARNING",
                "message": runtime_warning.strip()[:400],
            }
        )

    return findings


def _sanitize_for_markdown(text: Any, *, max_len: int = 240) -> str:
    clean = str(text or "").replace("\r", " ").replace("\n", " ").strip()
    clean = clean.replace("|", "\\|")
    if len(clean) > max_len:
        return f"{clean[: max_len - 3]}..."
    return clean


class DiagnosticsLogger:
    """Thread-safe persistent diagnostics & behavioral incident logger."""

    def __init__(
        self,
        *,
        data_dir: Path,
        redactor: SecretRedactor | None = None,
        slow_call_threshold_ms: int = SLOW_CALL_THRESHOLD_MS,
    ) -> None:
        self._data_dir = Path(data_dir)
        self._redactor = redactor or global_redactor
        self._slow_call_threshold_ms = slow_call_threshold_ms
        self._lock = threading.RLock()

        # Project lookup maps (id -> (slug, root_path), slug -> (slug, root_path))
        self._projects: dict[str, tuple[str, Path]] = {}

        # Sliding behavioral anomaly windows
        self._recent_exact_calls: deque[tuple[float, str]] = deque(maxlen=500)
        self._consecutive_failures: dict[str, list[float]] = {}
        self._gate_retries: deque[tuple[float, str]] = deque(maxlen=200)

        self._last_summary_write_mono = 0.0

    @property
    def diagnostics_dir(self) -> Path:
        return self._data_dir / "diagnostics"

    @property
    def global_events_path(self) -> Path:
        return self.diagnostics_dir / "events.jsonl"

    @property
    def global_incidents_path(self) -> Path:
        return self.diagnostics_dir / "incidents.jsonl"

    @property
    def summary_markdown_path(self) -> Path:
        return self.diagnostics_dir / "LATEST_SUMMARY.md"

    def ensure_dirs(self) -> None:
        self.diagnostics_dir.mkdir(parents=True, exist_ok=True)
        if not self.summary_markdown_path.exists():
            self._write_global_summary_unlocked()

    def register_project(self, project_id: str, project_slug: str, root_path: Path | str) -> None:
        rp = Path(root_path).resolve()
        entry = (str(project_slug), rp)
        with self._lock:
            if project_id:
                self._projects[str(project_id)] = entry
            if project_slug:
                self._projects[str(project_slug)] = entry

    def _resolve_project(self, project_ref: str | None) -> tuple[str | None, Path | None]:
        if not project_ref:
            return (None, None)
        ref = project_ref.strip()
        if not ref:
            return (None, None)
        with self._lock:
            found = self._projects.get(ref)
            if found is not None:
                return found
        candidate = (self._data_dir / "projects" / ref).resolve()
        projects_root = (self._data_dir / "projects").resolve()
        if candidate.is_relative_to(projects_root) and candidate.exists() and candidate.is_dir():
            self.register_project(ref, ref, candidate)
            return (ref, candidate)
        return (ref, None)

    def _scrub(self, value: str | None, *, max_len: int = 800) -> str:
        if not value:
            return ""
        text = scrub_phi_text(self._redactor.scrub_str(str(value)))
        return text if len(text) <= max_len else f"{text[: max_len - 3]}..."

    def _append_incident_unlocked(
        self,
        *,
        severity: str,
        category: str,
        message: str,
        title: str | None = None,
        project_slug: str | None = None,
        project_root: Path | None = None,
        actor: str | None = None,
        tool_name: str | None = None,
        server_slug: str | None = None,
        error_code: str | None = None,
        duration_ms: int | None = None,
        redacted_args: str | None = None,
        suggested_fix: str = "",
        source: str = "gateway",
    ) -> dict[str, Any]:
        sev = severity if severity in VALID_SEVERITIES else "warning"
        cat = category if category in VALID_CATEGORIES else "behavioral_issue"
        inc: dict[str, Any] = {
            "id": uuid.uuid4().hex[:12],
            "ts": _utc_now_iso(),
            "severity": sev,
            "category": cat,
            "title": self._scrub(title or message[:80], max_len=160),
            "message": self._scrub(message, max_len=800),
            "project_slug": project_slug,
            "actor": self._scrub(actor, max_len=80) if actor else None,
            "server_slug": server_slug,
            "tool_name": tool_name,
            "error_code": error_code,
            "duration_ms": duration_ms,
            "redacted_args": self._scrub(redacted_args, max_len=600) if redacted_args else None,
            "suggested_fix": self._scrub(suggested_fix, max_len=500) if suggested_fix else "",
            "source": source,
        }
        _append_jsonl(self.global_incidents_path, inc)
        if project_root is not None and project_root.exists():
            proj_logs = project_root / "logs"
            _append_jsonl(proj_logs / "diagnostics.jsonl", {"record_type": "incident", **inc})
            self._write_project_incidents_md_unlocked(project_slug or project_root.name, proj_logs)

        self._write_global_summary_unlocked()
        return inc

    def _write_project_incidents_md_unlocked(self, project_slug: str, proj_logs: Path) -> None:
        jsonl_path = proj_logs / "diagnostics.jsonl"
        records = _read_tail_jsonl(jsonl_path, max_lines=500)
        incidents = [r for r in records if r.get("record_type") == "incident"]
        incidents.reverse()
        lines = [
            f"# Project Forensic Incidents — `{project_slug}`",
            "",
            f"Updated: `{_utc_now_iso()}` | Total incidents (tail): **{len(incidents)}**",
            "Raw JSONL trace: `logs/diagnostics.jsonl`",
            "",
        ]
        if not incidents:
            lines.append("No incidents recorded yet.")
        else:
            lines.append("| Time | Severity | Category | Tool / Code | Summary |")
            lines.append("| --- | --- | --- | --- | --- |")
            for inc in incidents[:40]:
                tool_code = " / ".join(p for p in (inc.get("tool_name"), inc.get("error_code")) if p) or "—"
                lines.append(
                    f"| `{inc.get('ts', '')}` | `{inc.get('severity', '')}` | `{inc.get('category', '')}` "
                    f"| `{_sanitize_for_markdown(tool_code, max_len=60)}` "
                    f"| {_sanitize_for_markdown(inc.get('message', ''))} |"
                )
        try:
            proj_logs.mkdir(parents=True, exist_ok=True)
            (proj_logs / "INCIDENTS.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
        except OSError:
            pass

    def _write_global_summary_unlocked(self, *, force: bool = False) -> None:
        now_m = time.monotonic()
        if not force and self._last_summary_write_mono > 0 and (now_m - self._last_summary_write_mono) < 2.0:
            return
        incidents = _read_tail_jsonl(self.global_incidents_path, max_lines=MAX_TAIL_LINES)
        sev_counts = Counter(str(i.get("severity") or "warning") for i in incidents)
        cat_counts = Counter(str(i.get("category") or "unknown") for i in incidents)
        code_counts = Counter(str(i["error_code"]) for i in incidents if i.get("error_code"))
        proj_counts = Counter(str(i["project_slug"]) for i in incidents if i.get("project_slug"))

        lines = [
            "# OpenResearchStudio Forensic Diagnostics Summary",
            "",
            f"Updated: `{_utc_now_iso()}`",
            f"- Diagnostics Directory: `{self.diagnostics_dir}`",
            f"- Incidents JSONL: `{self.global_incidents_path}`",
            f"- Events JSONL: `{self.global_events_path}`",
            "",
            "## Counts (latest tail)",
            f"- Total incidents: **{len(incidents)}**",
            f"- Critical: **{sev_counts.get('critical', 0)}** | Error: **{sev_counts.get('error', 0)}** "
            f"| Warning: **{sev_counts.get('warning', 0)}** | Info: **{sev_counts.get('info', 0)}**",
            "",
        ]
        if cat_counts:
            lines.append("### By Category")
            for cat, cnt in cat_counts.most_common(12):
                lines.append(f"- `{cat}`: {cnt}")
            lines.append("")
        if code_counts:
            lines.append("### Top Error / Block Codes")
            for code, cnt in code_counts.most_common(10):
                lines.append(f"- `{code}`: {cnt}")
            lines.append("")
        if proj_counts:
            lines.append("### Affected Projects")
            for pslug, cnt in proj_counts.most_common(10):
                lines.append(f"- `{pslug}`: {cnt}")
            lines.append("")

        lines.append("## Most Recent Incidents")
        if not incidents:
            lines.append("_No incidents recorded._")
        else:
            lines.append("| Time | Severity | Category | Project | Tool / Code | Message |")
            lines.append("| --- | --- | --- | --- | --- | --- |")
            for inc in reversed(incidents[-25:]):
                tool_code = " / ".join(p for p in (inc.get("tool_name"), inc.get("error_code")) if p) or "—"
                lines.append(
                    f"| `{inc.get('ts', '')}` | `{inc.get('severity', '')}` | `{inc.get('category', '')}` "
                    f"| `{inc.get('project_slug') or 'global'}` "
                    f"| `{_sanitize_for_markdown(tool_code, max_len=60)}` "
                    f"| {_sanitize_for_markdown(inc.get('message', ''))} |"
                )
        try:
            self.diagnostics_dir.mkdir(parents=True, exist_ok=True)
            self.summary_markdown_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            self._last_summary_write_mono = time.monotonic()
        except OSError:
            pass

    def record_mcp_call(
        self,
        *,
        mcp_method: str,
        status: str,
        duration_ms: int,
        server_slug: str | None = None,
        tool_name: str | None = None,
        project_ref: str | None = None,
        agent_slug: str | None = None,
        machine_slug: str | None = None,
        error_code: str | None = None,
        error_message: str | None = None,
        redacted_args: str | None = None,
        result_obj: Any = None,
    ) -> None:
        """Record an MCP call trace and emit any error, soft-block, slow, or behavioral incident."""
        now_mono = time.monotonic()
        actor = "/".join(p for p in (machine_slug, agent_slug) if p) or agent_slug or "anonymous"
        proj_slug, proj_root = self._resolve_project(project_ref)
        scrubbed_err = self._scrub(error_message, max_len=500) if error_message else None
        scrubbed_args = self._scrub(redacted_args, max_len=600) if redacted_args else None

        event_rec: dict[str, Any] = {
            "record_type": "event",
            "ts": _utc_now_iso(),
            "source": "mcp",
            "mcp_method": mcp_method,
            "status": status,
            "duration_ms": max(0, int(duration_ms)),
            "server_slug": server_slug,
            "tool_name": tool_name,
            "project_slug": proj_slug,
            "actor": actor,
            "error_code": error_code,
            "error_message": scrubbed_err,
            "redacted_args": scrubbed_args,
        }

        soft_findings = inspect_mcp_tool_result(result_obj) if status == "ok" else []

        with self._lock:
            _append_jsonl(self.global_events_path, event_rec)
            if proj_root is not None and proj_root.exists():
                _append_jsonl(proj_root / "logs" / "diagnostics.jsonl", event_rec)

            # 1. Hard error or denial
            if status == "denied":
                self._append_incident_unlocked(
                    severity="warning",
                    category="access_denied",
                    title=f"Access denied: {tool_name or mcp_method}",
                    message=scrubbed_err or f"Principal {actor} denied {mcp_method} {tool_name or ''}".strip(),
                    project_slug=proj_slug,
                    project_root=proj_root,
                    actor=actor,
                    server_slug=server_slug,
                    tool_name=tool_name,
                    error_code=error_code or "ACCESS_DENIED",
                    duration_ms=duration_ms,
                    redacted_args=scrubbed_args,
                    suggested_fix="Verify role allowlist on Access & Roles or use an authorized role token.",
                    source="mcp",
                )
            elif status == "error":
                err_l = (scrubbed_err or "").lower()
                is_access_wall = any(
                    tok in err_l
                    for tok in (
                        "403",
                        "401",
                        "captcha",
                        "cloudflare",
                        "anti-bot",
                        "bot check",
                        "paywall",
                        "forbidden",
                        "login required",
                        "unauthorized",
                    )
                )
                wall_fix = (
                    "Access/anti-bot wall detected — do not attempt to bypass. Call "
                    "studio__request_human_action with the target_url and clear instructions "
                    "so the human can fetch/upload it in Studio."
                    if is_access_wall
                    else ""
                )
                self._append_incident_unlocked(
                    severity="error",
                    category="mcp_error",
                    title=f"MCP error in {tool_name or mcp_method}",
                    message=scrubbed_err or f"Call failed with code {error_code or 'ERROR'}",
                    project_slug=proj_slug,
                    project_root=proj_root,
                    actor=actor,
                    server_slug=server_slug,
                    tool_name=tool_name,
                    error_code=error_code or "MCP_ERROR",
                    duration_ms=duration_ms,
                    redacted_args=scrubbed_args,
                    suggested_fix=wall_fix,
                    source="mcp",
                )

            # 2. Soft failures inside HTTP-200 tool payloads
            for sf in soft_findings:
                self._append_incident_unlocked(
                    severity=sf["severity"],
                    category=sf["category"],
                    title=f"{sf['error_code']}: {tool_name or mcp_method}",
                    message=sf["message"],
                    project_slug=proj_slug,
                    project_root=proj_root,
                    actor=actor,
                    server_slug=server_slug,
                    tool_name=tool_name,
                    error_code=sf["error_code"],
                    duration_ms=duration_ms,
                    redacted_args=scrubbed_args,
                    source="mcp",
                )
                if sf.get("error_code") == "GATE_REQUIRED":
                    gate_key = f"{actor}|{proj_slug or 'global'}|{sf.get('gate_ref') or tool_name or 'gate'}"
                    self._gate_retries.append((now_mono, gate_key))
                    while self._gate_retries and (now_mono - self._gate_retries[0][0]) > 600.0:
                        self._gate_retries.popleft()
                    g_hits = sum(1 for _, k in self._gate_retries if k == gate_key)
                    if g_hits >= 2 and g_hits % 2 == 0:
                        self._append_incident_unlocked(
                            severity="warning",
                            category="behavioral_gate_retry",
                            title=f"Repeated GATE_REQUIRED hit on {proj_slug or 'project'}",
                            message=(
                                f"Agent {actor} hit GATE_REQUIRED {g_hits} times within 10m "
                                f"for {sf.get('gate_ref') or tool_name}. Wait for human sign-off."
                            ),
                            project_slug=proj_slug,
                            project_root=proj_root,
                            actor=actor,
                            server_slug=server_slug,
                            tool_name=tool_name,
                            error_code="BEHAVIORAL_GATE_RETRY",
                            suggested_fix="Stop retrying gated transitions; summarize artifacts and share the review_url.",
                            source="detector",
                        )

            # 3. Slow call detection
            if duration_ms >= self._slow_call_threshold_ms:
                self._append_incident_unlocked(
                    severity="warning",
                    category="slow_tool_call",
                    title=f"Slow MCP call: {tool_name or mcp_method} ({duration_ms}ms)",
                    message=f"{tool_name or mcp_method} took {duration_ms} ms (threshold: {self._slow_call_threshold_ms} ms).",
                    project_slug=proj_slug,
                    project_root=proj_root,
                    actor=actor,
                    server_slug=server_slug,
                    tool_name=tool_name,
                    error_code="SLOW_CALL",
                    duration_ms=duration_ms,
                    source="detector",
                )

            # 4. Retry-loop detection (exact identical call >= 3x in 60s)
            if mcp_method == "tools/call" and tool_name:
                sig = f"{actor}|{server_slug or ''}|{tool_name}|{proj_slug or ''}|{_args_digest(scrubbed_args)}"
                self._recent_exact_calls.append((now_mono, sig))
                while self._recent_exact_calls and (now_mono - self._recent_exact_calls[0][0]) > 60.0:
                    self._recent_exact_calls.popleft()
                exact_hits = sum(1 for _, s in self._recent_exact_calls if s == sig)
                if exact_hits >= 3 and exact_hits % 3 == 0:
                    self._append_incident_unlocked(
                        severity="warning",
                        category="behavioral_loop",
                        title=f"Repeated identical tool call: {tool_name}",
                        message=(
                            f"Agent {actor} invoked {tool_name} with identical arguments {exact_hits} times "
                            "within 60s. Possible retry loop or unclear tool feedback."
                        ),
                        project_slug=proj_slug,
                        project_root=proj_root,
                        actor=actor,
                        server_slug=server_slug,
                        tool_name=tool_name,
                        error_code="RETRY_LOOP",
                        redacted_args=scrubbed_args,
                        suggested_fix="Check tool return payload clarity and whether agent instructions specify a stop condition.",
                        source="detector",
                    )

                # Consecutive failures >= 2 within 120s
                fail_key = f"{actor}|{server_slug or ''}|{tool_name}|{proj_slug or ''}"
                if status in {"error", "denied"}:
                    hist = [t for t in self._consecutive_failures.get(fail_key, []) if (now_mono - t) <= 120.0]
                    hist.append(now_mono)
                    self._consecutive_failures[fail_key] = hist
                    if len(hist) == 2:
                        self._append_incident_unlocked(
                            severity="warning",
                            category="behavioral_loop",
                            title=f"Repeated failure on {tool_name}",
                            message=(
                                f"Agent {actor} hit {len(hist)} consecutive failures calling {tool_name} "
                                "within 120s."
                            ),
                            project_slug=proj_slug,
                            project_root=proj_root,
                            actor=actor,
                            server_slug=server_slug,
                            tool_name=tool_name,
                            error_code="CONSECUTIVE_FAILURE",
                            source="detector",
                        )
                else:
                    self._consecutive_failures.pop(fail_key, None)

    def record_http_error(
        self,
        *,
        method: str,
        path: str,
        status_code: int,
        error_code: str,
        message: str,
    ) -> None:
        """Record 5xx errors and 4xx errors on Studio/Servers REST routes."""
        if status_code < 400:
            return
        if status_code == 401:
            return
        is_5xx = status_code >= 500
        is_tracked_4xx = path.startswith(("/api/v1/studio/", "/api/v1/servers"))
        if not is_5xx and not is_tracked_4xx:
            return
        # Avoid noisy recursion if diagnostics endpoint itself returns 4xx
        if path.startswith("/api/v1/studio/diagnostics"):
            return

        proj_ref: str | None = None
        if "/projects/" in path:
            after = path.split("/projects/", 1)[1]
            candidate = after.split("/", 1)[0].strip()
            if candidate:
                proj_ref = candidate
        proj_slug, proj_root = self._resolve_project(proj_ref)
        event_rec = {
            "record_type": "event",
            "ts": _utc_now_iso(),
            "source": "http",
            "method": method,
            "path": path,
            "status_code": status_code,
            "error_code": error_code,
            "message": self._scrub(message, max_len=400),
            "project_slug": proj_slug,
        }
        with self._lock:
            _append_jsonl(self.global_events_path, event_rec)
            if proj_root is not None and proj_root.exists():
                _append_jsonl(proj_root / "logs" / "diagnostics.jsonl", event_rec)
            self._append_incident_unlocked(
                severity="error" if is_5xx else "warning",
                category="http_error",
                title=f"HTTP {status_code} {method} {path}",
                message=self._scrub(message, max_len=400),
                project_slug=proj_slug,
                project_root=proj_root,
                actor="ui-or-client",
                tool_name=f"{method} {path}",
                error_code=error_code,
                source="http",
            )

    def record_issue(
        self,
        *,
        title: str,
        description: str,
        category: str = "behavioral_issue",
        severity: str = "warning",
        project_ref: str | None = None,
        tool_name: str | None = None,
        actor: str = "agent",
        suggested_fix: str = "",
    ) -> dict[str, Any]:
        """Record an explicit agent- or user-reported bug, friction, or behavioral issue."""
        proj_slug, proj_root = self._resolve_project(project_ref)
        with self._lock:
            return self._append_incident_unlocked(
                severity=severity,
                category=category,
                title=title,
                message=description,
                project_slug=proj_slug,
                project_root=proj_root,
                actor=actor,
                tool_name=tool_name,
                error_code=category.upper(),
                suggested_fix=suggested_fix,
                source="reported",
            )

    def get_summary(
        self,
        *,
        project_ref: str | None = None,
        severity: str | None = None,
        category: str | None = None,
        limit: int = 100,
    ) -> dict[str, Any]:
        self.ensure_dirs()
        proj_slug, proj_root = self._resolve_project(project_ref)
        incidents = _read_tail_jsonl(self.global_incidents_path, max_lines=MAX_TAIL_LINES)
        if proj_slug:
            incidents = [i for i in incidents if i.get("project_slug") == proj_slug]
        if severity:
            incidents = [i for i in incidents if i.get("severity") == severity]
        if category:
            incidents = [i for i in incidents if i.get("category") == category]

        sev_counts = Counter(str(i.get("severity") or "warning") for i in incidents)
        cat_counts = Counter(str(i.get("category") or "unknown") for i in incidents)
        code_counts = Counter(str(i["error_code"]) for i in incidents if i.get("error_code"))
        behavioral_count = sum(
            v
            for k, v in cat_counts.items()
            if k in {"behavioral_loop", "behavioral_gate_retry", "behavioral_issue", "bug_report"}
        )

        recent = list(reversed(incidents[-max(1, min(limit, 500)) :]))
        proj_log_path = str(proj_root / "logs" / "diagnostics.jsonl") if proj_root is not None else None

        prompt_lines = [
            "Inspect my OpenResearchStudio diagnostic logs to diagnose recent failures, tool bugs, or behavioral issues:",
            f"- Preferred (works locally & remotely): call `studio__get_diagnostics_summary` (project_id={proj_slug!r}, include_markdown_digest=True)"
            if proj_slug
            else "- Preferred (works locally & remotely): call `studio__get_diagnostics_summary(include_markdown_digest=True)`",
            f"- Optional local-host fallback digest: `{self.summary_markdown_path}`",
            f"- Optional local-host incidents JSONL: `{self.global_incidents_path}`",
            f"- Optional local-host raw events JSONL: `{self.global_events_path}`",
        ]
        if proj_log_path:
            prompt_lines.append(f"- Optional local-host project forensic log: `{proj_log_path}`")
        prompt_lines.extend(
            [
                "",
                f"Current snapshot: {len(incidents)} incident(s) "
                f"({sev_counts.get('error', 0) + sev_counts.get('critical', 0)} error/critical, "
                f"{sev_counts.get('warning', 0)} warning, {behavioral_count} behavioral flag(s)).",
                "1. Call `studio__get_diagnostics_summary` (or read `LATEST_SUMMARY.md` on the host machine; never modify project scientific data).",
                "2. Group root causes (backend/MCP bug, missing capability, gate/policy friction, slow/looping tool).",
                "3. Propose minimal, tested fixes and log follow-up notes concisely.",
            ]
        )

        return {
            "total_incidents": len(incidents),
            "counts_by_severity": {
                "critical": sev_counts.get("critical", 0),
                "error": sev_counts.get("error", 0),
                "warning": sev_counts.get("warning", 0),
                "info": sev_counts.get("info", 0),
            },
            "behavioral_flags": behavioral_count,
            "counts_by_category": dict(cat_counts.most_common(20)),
            "top_error_codes": [{"code": k, "count": v} for k, v in code_counts.most_common(12)],
            "recent_incidents": recent,
            "diagnostics_dir": str(self.diagnostics_dir),
            "global_incidents_path": str(self.global_incidents_path),
            "global_events_path": str(self.global_events_path),
            "summary_markdown_path": str(self.summary_markdown_path),
            "project_slug": proj_slug,
            "project_log_path": proj_log_path,
            "debug_prompt": "\n".join(prompt_lines),
        }

    def build_forensic_markdown(self, *, project_ref: str | None = None, limit: int = 100) -> str:
        summary = self.get_summary(project_ref=project_ref, limit=limit)
        proj_slug, proj_root = self._resolve_project(project_ref)
        ev_source = (proj_root / "logs" / "diagnostics.jsonl") if (proj_root and (proj_root / "logs" / "diagnostics.jsonl").exists()) else self.global_events_path
        events = _read_tail_jsonl(ev_source, max_lines=60)

        lines = [
            "# OpenResearchStudio Forensic Diagnostics Report",
            "",
            f"- Generated: `{_utc_now_iso()}`",
            f"- Scope: `{proj_slug or 'all projects (global)'}`",
            f"- Diagnostics Directory: `{summary['diagnostics_dir']}`",
            f"- Total Incidents: **{summary['total_incidents']}**",
            f"- Severity Breakdown: critical={summary['counts_by_severity']['critical']}, "
            f"error={summary['counts_by_severity']['error']}, "
            f"warning={summary['counts_by_severity']['warning']}, "
            f"info={summary['counts_by_severity']['info']}",
            f"- Behavioral Flags: **{summary['behavioral_flags']}**",
            "",
            "## Recent Incidents",
        ]
        incidents = summary["recent_incidents"]
        if not incidents:
            lines.append("_No incidents recorded for this scope._")
        else:
            for inc in incidents:
                lines.append(
                    f"- **[{inc.get('severity', '').upper()}] `{inc.get('category', '')}`** "
                    f"(`{inc.get('ts', '')}`) — {inc.get('title', '')}"
                )
                lines.append(f"  - Message: {inc.get('message', '')}")
                if inc.get("project_slug") or inc.get("tool_name") or inc.get("error_code"):
                    lines.append(
                        f"  - Project: `{inc.get('project_slug') or 'global'}` | "
                        f"Tool: `{inc.get('tool_name') or '—'}` | Code: `{inc.get('error_code') or '—'}`"
                    )
                if inc.get("suggested_fix"):
                    lines.append(f"  - Suggested fix: {inc['suggested_fix']}")
        lines.extend(["", "## Trailing Redacted Events (last 60)"])
        if not events:
            lines.append("_No events recorded._")
        else:
            lines.append("```jsonl")
            for ev in events[-60:]:
                lines.append(json.dumps(ev, default=str, ensure_ascii=False))
            lines.append("```")
        return "\n".join(lines) + "\n"
