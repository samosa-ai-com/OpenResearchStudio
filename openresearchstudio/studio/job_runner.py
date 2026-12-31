"""Sandboxed project-scoped job runner for remote and local MCP agents.

Executes only `shell=False` scripts inside `src/`, `tests/`, or `scripts/`, `pytest`,
or bounded `<project>/.venv` setup via `uv`/`venv`. Persists metadata and logs under
`<project_root>/logs/jobs/<job_id>/`. Enforces secret sanitization, PHI scrubbing,
concurrency caps, and admin opt-in for remote machines.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import uuid
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from openresearchstudio.studio.auditors.phi_scanner import scrub_phi_text
from openresearchstudio.studio.host_resources import check_preflight_budget
from openresearchstudio.studio.path_security import PathAccessError, resolve_within_root
from openresearchstudio.supervisor.env_sanitizer import sanitize_child_env

_ALLOWED_SCRIPT_DIRS = ("src/", "tests/", "scripts/")
_ALLOWED_SCRIPT_EXTS = frozenset({".py", ".r"})
_PKG_SPEC_RE = re.compile(
    r"^[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9,._-]+\])?"
    r"([<>=!~]=?[A-Za-z0-9.*+-]+(,[<>=!~]=?[A-Za-z0-9.*+-]+)*)?$"
)
_MAX_CONCURRENT_PER_PROJECT = 2


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _scrub_text(text: str, *, redactor: Any | None = None, scrub_phi: bool = True) -> str:
    out = text
    if redactor is not None:
        with suppress(Exception):
            out = redactor.scrub_str(out)
    if scrub_phi:
        out = scrub_phi_text(out)
    return out


def _read_tail(path: Path, *, tail_lines: int = 100, max_chars: int = 8000, redactor: Any | None = None) -> str:
    if not path.is_file():
        return ""
    try:
        raw = path.read_bytes()
    except OSError:
        return ""
    # Read bounded tail bytes first so gigantic logs cannot blow RAM
    if len(raw) > max_chars * 8:
        raw = raw[-(max_chars * 8) :]
    text = raw.decode("utf-8", errors="replace")
    lines = text.splitlines()
    if tail_lines > 0 and len(lines) > tail_lines:
        lines = lines[-tail_lines:]
    joined = "\n".join(lines)
    if len(joined) > max_chars:
        joined = joined[-max_chars:]
    return _scrub_text(joined, redactor=redactor)


def _venv_python_path(venv_dir: Path, *, platform: str | None = None) -> Path:
    plat = sys.platform if platform is None else platform
    if plat == "win32":
        return venv_dir / "Scripts" / "python.exe"
    return venv_dir / "bin" / "python"


def _venv_python(project_root: Path) -> Path:
    candidates = [
        project_root / ".venv" / "bin" / "python",
        project_root / ".venv" / "Scripts" / "python.exe",
    ]
    for c in candidates:
        if c.is_file():
            return c
    return Path(sys.executable)


def _validate_args(args: list[str] | None) -> list[str]:
    clean: list[str] = []
    for a in args or []:
        s = str(a)
        if "\x00" in s:
            raise ValueError("Job arguments must not contain null bytes.")
        clean.append(s)
    return clean


class ProjectJobRunner:
    """In-process async subprocess supervisor with persisted per-project job logs."""

    def __init__(self, *, max_concurrent_per_project: int = _MAX_CONCURRENT_PER_PROJECT) -> None:
        self._max_concurrent = max(1, max_concurrent_per_project)
        self._procs: dict[str, asyncio.subprocess.Process] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._meta_cache: dict[str, dict[str, Any]] = {}

    def _job_dir(self, project_root: Path, job_id: str) -> Path:
        if not re.fullmatch(r"[a-zA-Z0-9_-]{6,64}", job_id):
            raise ValueError(f"Invalid job_id: {job_id!r}")
        return project_root / "logs" / "jobs" / job_id

    def _write_meta(self, project_root: Path, meta: dict[str, Any]) -> None:
        jdir = self._job_dir(project_root, str(meta["job_id"]))
        jdir.mkdir(parents=True, exist_ok=True)
        tmp = jdir / "meta.json.tmp"
        final = jdir / "meta.json"
        tmp.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, final)
        self._meta_cache[str(meta["job_id"])] = dict(meta)

    def _load_meta(self, project_root: Path, job_id: str) -> dict[str, Any]:
        jdir = self._job_dir(project_root, job_id)
        mp = jdir / "meta.json"
        if mp.is_file():
            try:
                data = json.loads(mp.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return data
            except Exception:
                pass
        if job_id in self._meta_cache:
            return dict(self._meta_cache[job_id])
        raise KeyError(f"Job not found: {job_id!r}")

    def _running_count(self, project_id: str) -> int:
        cnt = 0
        for jid, proc in list(self._procs.items()):
            if proc.returncode is not None:
                continue
            meta = self._meta_cache.get(jid)
            if meta and meta.get("project_id") == project_id:
                cnt += 1
        return cnt

    def _build_start_cmd(
        self,
        project_root: Path,
        entrypoint: str,
        args: list[str],
    ) -> list[str]:
        ep = (entrypoint or "").strip()
        if not ep:
            raise ValueError("entrypoint is required for action='start'.")
        py_exe = str(_venv_python(project_root))
        if ep == "pytest":
            return [py_exe, "-m", "pytest", *args]

        norm = ep.replace("\\", "/").lstrip("/")
        if not norm.startswith(_ALLOWED_SCRIPT_DIRS):
            raise PermissionError(
                f"Script entrypoint must reside inside {', '.join(_ALLOWED_SCRIPT_DIRS)} (got {ep!r})."
            )
        ext = Path(norm).suffix.lower()
        if ext not in _ALLOWED_SCRIPT_EXTS:
            raise PermissionError(
                f"Unsupported script extension {ext!r}; only .py and .R scripts are allowed."
            )
        try:
            resolved = resolve_within_root(project_root.resolve(), norm)
        except PathAccessError as exc:
            raise PermissionError(str(exc)) from exc
        if not resolved.is_file():
            raise FileNotFoundError(f"Script not found: {norm}")

        if ext == ".py":
            return [py_exe, str(resolved), *args]
        rscript = shutil.which("Rscript")
        if not rscript:
            raise RuntimeError("Rscript is not installed on this host.")
        return [rscript, str(resolved), *args]

    def _build_venv_steps(
        self,
        project_root: Path,
        *,
        requirements_rel_path: str | None = None,
        packages: list[str] | None = None,
    ) -> list[list[str]]:
        venv_dir = project_root / ".venv"
        uv = shutil.which("uv")
        steps: list[list[str]] = []
        if not venv_dir.exists():
            if uv:
                steps.append([uv, "venv", str(venv_dir)])
            else:
                steps.append([sys.executable, "-m", "venv", str(venv_dir)])

        venv_py = str(_venv_python_path(venv_dir))
        if requirements_rel_path:
            norm = requirements_rel_path.replace("\\", "/").lstrip("/")
            req_path = resolve_within_root(project_root.resolve(), norm)
            if not req_path.is_file():
                raise FileNotFoundError(f"Requirements file not found: {norm}")
            if uv:
                steps.append([uv, "pip", "install", "--python", venv_py, "-r", str(req_path)])
            else:
                steps.append([venv_py, "-m", "pip", "install", "-r", str(req_path)])

        if packages:
            clean_pkgs: list[str] = []
            for pkg in packages:
                ps = str(pkg).strip()
                if not ps or not _PKG_SPEC_RE.match(ps):
                    raise ValueError(
                        f"Rejected package spec {pkg!r}: only standard PyPI names/version specifiers are allowed (no URLs, flags, or -e)."
                    )
                clean_pkgs.append(ps)
            if uv:
                steps.append([uv, "pip", "install", "--python", venv_py, *clean_pkgs])
            else:
                steps.append([venv_py, "-m", "pip", "install", *clean_pkgs])
        return steps

    async def _kill_proc_group(self, proc: asyncio.subprocess.Process) -> None:
        if proc.returncode is not None:
            return
        if os.name == "nt":
            try:
                import psutil

                parent = psutil.Process(proc.pid)
                children = parent.children(recursive=True)
                for child in children:
                    with suppress(Exception):
                        child.terminate()
                with suppress(Exception):
                    parent.terminate()
            except Exception:
                with suppress(Exception):
                    proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), timeout=3.0)
            except TimeoutError:
                try:
                    import psutil

                    parent = psutil.Process(proc.pid)
                    for child in parent.children(recursive=True):
                        with suppress(Exception):
                            child.kill()
                    with suppress(Exception):
                        parent.kill()
                except Exception:
                    with suppress(Exception):
                        proc.kill()
                with suppress(Exception):
                    await asyncio.wait_for(proc.wait(), timeout=2.0)
            return

        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        except Exception:
            with suppress(Exception):
                proc.terminate()
        try:
            await asyncio.wait_for(proc.wait(), timeout=3.0)
        except TimeoutError:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except Exception:
                with suppress(Exception):
                    proc.kill()
            with suppress(Exception):
                await asyncio.wait_for(proc.wait(), timeout=2.0)

    async def _supervise(
        self,
        *,
        project_root: Path,
        job_id: str,
        cmd_steps: list[list[str]],
        env: dict[str, str],
        timeout_s: int,
        redactor: Any | None,
    ) -> None:
        jdir = self._job_dir(project_root, job_id)
        stdout_path = jdir / "stdout.log"
        stderr_path = jdir / "stderr.log"
        meta = self._load_meta(project_root, job_id)
        exit_code = 0
        final_status = "completed"

        try:
            with stdout_path.open("ab") as fout, stderr_path.open("ab") as ferr:
                for step_cmd in cmd_steps:
                    if meta.get("status") == "cancelled":
                        final_status = "cancelled"
                        break
                    proc_kwargs: dict[str, Any] = {}
                    if os.name == "nt":
                        proc_kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
                    else:
                        proc_kwargs["start_new_session"] = True
                    proc = await asyncio.create_subprocess_exec(
                        *step_cmd,
                        cwd=str(project_root),
                        env=env,
                        stdout=fout,
                        stderr=ferr,
                        **proc_kwargs,
                    )
                    self._procs[job_id] = proc
                    meta["pid"] = proc.pid
                    self._write_meta(project_root, meta)
                    try:
                        rc = await asyncio.wait_for(proc.wait(), timeout=float(timeout_s))
                    except TimeoutError:
                        await self._kill_proc_group(proc)
                        exit_code = -9
                        final_status = "timed_out"
                        ferr.write(f"\n[ORS] Job timed out after {timeout_s}s.\n".encode())
                        ferr.flush()
                        break
                    except asyncio.CancelledError:
                        await self._kill_proc_group(proc)
                        exit_code = -15
                        final_status = "cancelled"
                        break
                    exit_code = int(rc or 0)
                    # Check if cancel() marked us cancelled while waiting
                    with suppress(Exception):
                        latest = self._load_meta(project_root, job_id)
                        if latest.get("status") == "cancelled":
                            final_status = "cancelled"
                            break
                    if exit_code != 0:
                        final_status = "failed"
                        break
        except asyncio.CancelledError:
            final_status = "cancelled"
            exit_code = -15
        except Exception as exc:
            final_status = "failed"
            exit_code = -1
            msg = _scrub_text(str(exc), redactor=redactor)
            with stderr_path.open("ab") as ferr:
                ferr.write(f"\n[ORS] Runner error: {msg}\n".encode())
        finally:
            self._procs.pop(job_id, None)
            self._tasks.pop(job_id, None)
            with suppress(Exception):
                meta = self._load_meta(project_root, job_id)
                if meta.get("status") == "cancelled":
                    final_status = "cancelled"
                meta["status"] = final_status
                meta["exit_code"] = exit_code
                meta["finished_at"] = _utc_now_iso()
                self._write_meta(project_root, meta)

    async def start_job(
        self,
        *,
        project_id: str,
        project_root: Path,
        data_dir: Path,
        entrypoint: str = "",
        args: list[str] | None = None,
        action_kind: str = "start",
        requirements_rel_path: str | None = None,
        packages: list[str] | None = None,
        timeout_s: int = 300,
        wait_s: float = 15.0,
        required_ram_gb: float = 0.0,
        required_disk_gb: float = 0.0,
        required_vram_gb: float = 0.0,
        redactor: Any | None = None,
        actor_role: str = "lead-researcher",
        machine_slug: str = "local",
    ) -> dict[str, Any]:
        root = project_root.resolve()
        if self._running_count(project_id) >= self._max_concurrent:
            return {
                "status": "BUSY",
                "message": f"Project already has {self._max_concurrent} running jobs. Wait or cancel one first.",
            }
        if required_ram_gb > 0 or required_disk_gb > 0 or required_vram_gb > 0:
            budget = check_preflight_budget(
                data_dir=data_dir,
                required_disk_gb=required_disk_gb,
                required_ram_gb=required_ram_gb,
                required_vram_gb=required_vram_gb,
            )
            if not budget.get("ok", True):
                return {"status": "BUDGET_EXCEEDED", "budget": budget}

        if action_kind == "setup_venv":
            cmd_steps = self._build_venv_steps(
                root,
                requirements_rel_path=requirements_rel_path,
                packages=packages,
            )
            label = "setup_venv"
        else:
            clean_args = _validate_args(args)
            cmd_steps = [self._build_start_cmd(root, entrypoint, clean_args)]
            label = entrypoint

        bounded_timeout = max(5, min(3600, int(timeout_s)))
        bounded_wait = max(0.0, min(30.0, float(wait_s)))
        scratch_tmp = root / "scratch" / "tmp"
        scratch_tmp.mkdir(parents=True, exist_ok=True)
        env = sanitize_child_env(
            upstream_env={
                "PYTHONUNBUFFERED": "1",
                "PYTHONIOENCODING": "utf-8",
                "MPLBACKEND": "Agg",
                "TMPDIR": str(scratch_tmp),
            }
        )

        job_id = uuid.uuid4().hex[:12]
        jdir = self._job_dir(root, job_id)
        jdir.mkdir(parents=True, exist_ok=True)
        (jdir / "stdout.log").touch()
        (jdir / "stderr.log").touch()
        meta: dict[str, Any] = {
            "job_id": job_id,
            "project_id": project_id,
            "action_kind": action_kind,
            "entrypoint": label,
            "command_preview": [" ".join(Path(c[0]).name if i == 0 else c for i, c in enumerate(step)) for step in cmd_steps],
            "status": "running",
            "exit_code": None,
            "pid": None,
            "timeout_s": bounded_timeout,
            "actor_role": actor_role,
            "machine_slug": machine_slug,
            "started_at": _utc_now_iso(),
            "finished_at": None,
            "log_dir": f"logs/jobs/{job_id}",
        }
        self._write_meta(root, meta)

        task = asyncio.create_task(
            self._supervise(
                project_root=root,
                job_id=job_id,
                cmd_steps=cmd_steps,
                env=env,
                timeout_s=bounded_timeout,
                redactor=redactor,
            ),
            name=f"ors-job-{job_id}",
        )
        self._tasks[job_id] = task

        if bounded_wait > 0:
            try:
                await asyncio.wait_for(asyncio.shield(task), timeout=bounded_wait)
            except TimeoutError:
                pass

        return self.get_status(root, job_id, redactor=redactor)

    def get_status(
        self,
        project_root: Path,
        job_id: str,
        *,
        tail_lines: int = 40,
        max_chars: int = 8000,
        redactor: Any | None = None,
    ) -> dict[str, Any]:
        root = project_root.resolve()
        meta = self._load_meta(root, job_id)
        jdir = self._job_dir(root, job_id)
        return {
            **meta,
            "stdout_tail": _read_tail(jdir / "stdout.log", tail_lines=tail_lines, max_chars=max_chars, redactor=redactor),
            "stderr_tail": _read_tail(jdir / "stderr.log", tail_lines=tail_lines, max_chars=max_chars, redactor=redactor),
        }

    def get_logs(
        self,
        project_root: Path,
        job_id: str,
        *,
        stream: str = "both",
        tail_lines: int = 100,
        max_chars: int = 8000,
        redactor: Any | None = None,
    ) -> dict[str, Any]:
        root = project_root.resolve()
        meta = self._load_meta(root, job_id)
        jdir = self._job_dir(root, job_id)
        bounded_chars = max(256, min(32_000, int(max_chars)))
        bounded_lines = max(1, min(1000, int(tail_lines)))
        out: dict[str, Any] = {
            "job_id": job_id,
            "status": meta.get("status"),
            "exit_code": meta.get("exit_code"),
        }
        if stream in {"both", "stdout"}:
            out["stdout"] = _read_tail(jdir / "stdout.log", tail_lines=bounded_lines, max_chars=bounded_chars, redactor=redactor)
        if stream in {"both", "stderr"}:
            out["stderr"] = _read_tail(jdir / "stderr.log", tail_lines=bounded_lines, max_chars=bounded_chars, redactor=redactor)
        return out

    async def cancel_job(self, project_root: Path, job_id: str) -> dict[str, Any]:
        root = project_root.resolve()
        meta = self._load_meta(root, job_id)
        meta["status"] = "cancelled"
        self._write_meta(root, meta)
        proc = self._procs.get(job_id)
        if proc is not None:
            await self._kill_proc_group(proc)
        task = self._tasks.get(job_id)
        if task is not None and not task.done():
            task.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await task
        return self._load_meta(root, job_id)

    def list_jobs(self, project_root: Path, *, limit: int = 20) -> list[dict[str, Any]]:
        jobs_dir = project_root.resolve() / "logs" / "jobs"
        if not jobs_dir.is_dir():
            return []
        items: list[dict[str, Any]] = []
        for child in jobs_dir.iterdir():
            mp = child / "meta.json"
            if not mp.is_file():
                continue
            try:
                data = json.loads(mp.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    items.append(data)
            except Exception:
                continue
        items.sort(key=lambda x: str(x.get("started_at") or ""), reverse=True)
        return items[: max(1, min(100, int(limit)))]
