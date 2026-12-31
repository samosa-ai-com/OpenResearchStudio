"""Run real child processes, so each CI operating system checks its own process handling."""

from __future__ import annotations

import ast
import asyncio
import time
from pathlib import Path
from typing import Any

import psutil
import pytest

import openresearchstudio
from openresearchstudio.studio.job_runner import ProjectJobRunner
from openresearchstudio.studio.projects import _run_git, init_project_git

PACKAGE_ROOT = Path(openresearchstudio.__file__).resolve().parent


async def _start(runner: ProjectJobRunner, root: Path, script: str, **kwargs: Any) -> dict[str, Any]:
    (root / "scripts").mkdir(parents=True, exist_ok=True)
    (root / "scripts" / "job.py").write_text(script, encoding="utf-8")
    return await runner.start_job(
        project_id="p1", project_root=root, data_dir=root, entrypoint="scripts/job.py", **kwargs
    )


async def _wait_until(predicate: Any, timeout_s: float = 15.0) -> bool:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if predicate():
            return True
        await asyncio.sleep(0.05)
    return False


@pytest.mark.asyncio
async def test_job_output_keeps_scientific_symbols(tmp_path: Path) -> None:
    text = "p ≤ 0.05, 5 µm, “quoted”, Müller, 統計"
    res = await _start(ProjectJobRunner(), tmp_path, f"print({text!r})\n", wait_s=30)
    assert res["status"] == "completed", res
    assert text in res["stdout_tail"]


@pytest.mark.asyncio
async def test_cancelling_a_job_stops_its_child_processes(tmp_path: Path) -> None:
    pid_file = tmp_path / "child.pid"
    script = (
        "import pathlib, subprocess, sys, time\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(120)'])\n"
        f"pathlib.Path({str(pid_file)!r}).write_text(str(child.pid))\n"
        "time.sleep(120)\n"
    )
    runner = ProjectJobRunner()
    job = await _start(runner, tmp_path, script, wait_s=0)
    assert await _wait_until(lambda: pid_file.is_file() and pid_file.read_text().strip())
    child = psutil.Process(int(pid_file.read_text()))
    assert child.is_running()

    res = await runner.cancel_job(tmp_path, job["job_id"])
    assert res["status"] == "cancelled"

    def _gone() -> bool:
        return not child.is_running() or child.status() == psutil.STATUS_ZOMBIE

    assert await _wait_until(_gone), "child process survived cancellation"


@pytest.mark.asyncio
async def test_project_environment_is_created_and_used(tmp_path: Path) -> None:
    runner = ProjectJobRunner()
    made = await runner.start_job(
        project_id="p1", project_root=tmp_path, data_dir=tmp_path, action_kind="setup_venv", wait_s=30, timeout_s=120
    )
    assert made["status"] == "completed", made
    res = await _start(runner, tmp_path, "import sys\nprint(sys.prefix)\n", wait_s=30)
    assert res["status"] == "completed", res
    assert Path(res["stdout_tail"].strip()).resolve() == (tmp_path / ".venv").resolve()


def test_git_output_with_non_ascii_text(tmp_path: Path) -> None:
    init_project_git(tmp_path)
    (tmp_path / "notes.md").write_text("5 µm\n", encoding="utf-8")
    _run_git(tmp_path, ["add", "-A"], check=True)
    _run_git(tmp_path, ["commit", "-m", "Résumé of “β-cell” data"], check=True)
    assert _run_git(tmp_path, ["log", "-1", "--format=%s"]).stdout.strip() == "Résumé of “β-cell” data"


def test_every_text_subprocess_call_sets_an_encoding() -> None:
    """Without one, Windows decodes with a legacy code page and can fail on ordinary text."""
    offenders: list[str] = []
    for path in PACKAGE_ROOT.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)):
                continue
            if node.func.attr not in {"run", "Popen", "check_output"}:
                continue
            keywords = {k.arg for k in node.keywords}
            if "text" in keywords and "encoding" not in keywords:
                offenders.append(f"{path.relative_to(PACKAGE_ROOT)}:{node.lineno}")
    assert offenders == []
