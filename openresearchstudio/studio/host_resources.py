"""Live host hardware, disk, environment, and tool awareness for bare-metal safety."""

from __future__ import annotations

import shutil
import socket
import subprocess
from pathlib import Path
from typing import Any

import psutil

HOST_COMPUTE_TOOLS: tuple[str, ...] = (
    "studio__run_project_job",
    "studio__download_open_dataset",
    "studio__compile_manuscript",
    "studio__run_pilot_dry_run",
)

HOST_SCOPE_NOTICE = (
    "Reports live hardware, disk, and tools on the OpenResearchStudio HOST machine only. "
    "Applies to Studio host-executed MCP tools "
    "(studio__run_project_job, studio__download_open_dataset, "
    "studio__compile_manuscript, studio__run_pilot_dry_run). "
    "If your agent runs compute locally on a separate machine, check that machine's own "
    "CPU/RAM/GPU/disk directly."
)


def _probe_gpus() -> list[dict[str, Any]]:
    gpus: list[dict[str, Any]] = []
    if shutil.which("nvidia-smi"):
        try:
            res = subprocess.run(
                [
                    "nvidia-smi",
                    "--query-gpu=name,memory.total,memory.free,utilization.gpu",
                    "--format=csv,noheader,nounits",
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=3,
                check=False,
            )
            if res.returncode == 0:
                for line in res.stdout.strip().splitlines():
                    parts = [p.strip() for p in line.split(",")]
                    if len(parts) >= 4:
                        total_mb = float(parts[1])
                        free_mb = float(parts[2])
                        gpus.append(
                            {
                                "vendor": "nvidia",
                                "name": parts[0],
                                "vram_total_gb": round(total_mb / 1024.0, 2),
                                "vram_free_gb": round(free_mb / 1024.0, 2),
                                "utilization_pct": float(parts[3]),
                            }
                        )
        except Exception:
            pass
    return gpus


def _probe_conda_envs() -> list[str]:
    conda = shutil.which("conda")
    if not conda:
        return []
    try:
        res = subprocess.run(
            [conda, "env", "list"],  # full path: on Windows conda is a .bat file
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=4,
            check=False,
        )
        if res.returncode != 0:
            return []
        envs: list[str] = []
        for line in res.stdout.splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            name = stripped.split()[0]
            if name and name != "base" and not name.startswith("/"):
                envs.append(name)
        return envs
    except Exception:
        return []


def _probe_disk(target_paths: list[Path]) -> list[dict[str, Any]]:
    seen_devs: set[str] = set()
    disks: list[dict[str, Any]] = []
    for path in target_paths:
        try:
            existing = path
            while not existing.exists() and existing != existing.parent:
                existing = existing.parent
            usage = shutil.disk_usage(existing)
            key = f"{usage.total}"
            if key in seen_devs:
                continue
            seen_devs.add(key)
            disks.append(
                {
                    "path": str(existing),
                    "total_gb": round(usage.total / (1024**3), 1),
                    "free_gb": round(usage.free / (1024**3), 1),
                    "used_pct": round((usage.used / usage.total) * 100.0, 1)
                    if usage.total
                    else 0.0,
                }
            )
        except Exception:
            continue
    return disks


def get_host_resources(data_dir: Path | None = None) -> dict[str, Any]:
    """Return live host CPU, RAM, GPU, disk, conda envs, and scientific tools."""
    vm = psutil.virtual_memory()
    probe_paths = [Path("/")]
    if data_dir is not None:
        probe_paths.insert(0, data_dir)
    tools = [
        "python3",
        "uv",
        "conda",
        "node",
        "npm",
        "git",
        "docker",
        "latexmk",
        "pdflatex",
        "bibtex",
        "Rscript",
        "matlab",
        "ffmpeg",
        "ssh",
    ]
    installed = {tool: shutil.which(tool) for tool in tools if shutil.which(tool)}
    return {
        "studio_hostname": socket.gethostname(),
        "measured_machine": "studio_host",
        "applies_to_tools": list(HOST_COMPUTE_TOOLS),
        "scope_notice": HOST_SCOPE_NOTICE,
        "cpu_cores_logical": psutil.cpu_count(logical=True) or 1,
        "cpu_cores_physical": psutil.cpu_count(logical=False) or 1,
        "cpu_percent": psutil.cpu_percent(interval=None),
        "ram_total_gb": round(vm.total / (1024**3), 2),
        "ram_free_gb": round(vm.available / (1024**3), 2),
        "ram_used_pct": vm.percent,
        "gpus": _probe_gpus(),
        "disks": _probe_disk(probe_paths),
        "conda_envs": _probe_conda_envs(),
        "installed_tools": sorted(installed.keys()),
    }


def check_preflight_budget(
    *,
    data_dir: Path,
    required_disk_gb: float = 0.0,
    required_ram_gb: float = 0.0,
    required_vram_gb: float = 0.0,
    min_free_disk_gb: float = 20.0,
) -> dict[str, Any]:
    """Check if the host can safely accommodate a dataset download or heavy job."""
    res = get_host_resources(data_dir)
    warnings: list[str] = []
    blockers: list[str] = []

    free_disk = res["disks"][0]["free_gb"] if res["disks"] else 0.0
    if free_disk - required_disk_gb < min_free_disk_gb:
        blockers.append(
            f"Insufficient disk headroom: {free_disk:.1f} GB free, "
            f"need {required_disk_gb:.1f} GB + {min_free_disk_gb:.1f} GB safety margin."
        )
    if required_ram_gb > 0 and res["ram_free_gb"] < required_ram_gb:
        blockers.append(
            f"Insufficient RAM: {res['ram_free_gb']:.1f} GB free, need {required_ram_gb:.1f} GB."
        )
    if required_vram_gb > 0:
        if not res["gpus"]:
            blockers.append(
                f"No GPU detected (requested {required_vram_gb:.1f} GB VRAM)."
            )
        else:
            max_free_vram = max(g["vram_free_gb"] for g in res["gpus"])
            if max_free_vram < required_vram_gb:
                blockers.append(
                    f"Insufficient GPU VRAM: {max_free_vram:.1f} GB free, "
                    f"need {required_vram_gb:.1f} GB."
                )

    suggestions: list[str] = []
    if blockers:
        suggestions.extend(
            [
                "Run a bounded/downsampled pilot subset first.",
                "Select an alternate disk mount with more free space.",
                "Ask the user if they want to run this workload on a remote SSH GPU host.",
            ]
        )
    return {
        "ok": len(blockers) == 0,
        "studio_hostname": res["studio_hostname"],
        "measured_machine": res["measured_machine"],
        "applies_to_tools": res["applies_to_tools"],
        "scope_notice": res["scope_notice"],
        "blockers": blockers,
        "warnings": warnings,
        "suggestions": suggestions,
        "snapshot": res,
    }
