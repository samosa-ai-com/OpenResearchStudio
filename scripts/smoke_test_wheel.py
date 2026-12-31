#!/usr/bin/env python3
"""Cross-platform smoke test: install built wheel into a clean temp venv outside the repo."""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SMOKE_SNIPPET = r"""
import asyncio
import os
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient

import openresearchstudio
from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.connection import open_connection
from openresearchstudio.db.migrator import run_migrations
from openresearchstudio.paths import (
    default_skill_allowed_roots,
    resolve_asset_root,
    resolve_domain_packs_dir,
    resolve_skill_catalog_path,
)
from openresearchstudio.studio.journals import list_domain_packs
from openresearchstudio.studio.skill_librarian import skills_load, sync_skill_catalog

print("Installed openresearchstudio.__file__:", openresearchstudio.__file__)
print("Resolved asset_root:", resolve_asset_root())
expected_version = os.environ["ORS_SMOKE_VERSION"]
assert openresearchstudio.__version__ == expected_version, openresearchstudio.__version__
assert "_data" in str(resolve_asset_root()), f"Not using wheel _data: {resolve_asset_root()}"
packs = list_domain_packs(resolve_domain_packs_dir())
assert len(packs) == 12, f"Expected 12 packs, got {len(packs)}"


async def check() -> None:
    with tempfile.TemporaryDirectory() as td:
        tdp = Path(td)
        await run_migrations(tdp / "state.db")
        conn = await open_connection(tdp / "state.db")
        try:
            stats = await sync_skill_catalog(conn, catalog_path=resolve_skill_catalog_path())
            assert stats["total_rows"] == 1311, stats
            roots = default_skill_allowed_roots(tdp)
            s1 = await skills_load(
                conn,
                skill_id="ors:math-proof-strategy-and-rigor",
                allowed_roots=roots,
            )
            s2 = await skills_load(
                conn,
                skill_id="scientific-agent-skills:sympy",
                allowed_roots=roots,
            )
            assert len(s1["content"]) > 100 and len(s2["content"]) > 100
        finally:
            await conn.close()
        cfg = EnvConfig(
            data_dir=tdp,
            master_key_file=tdp / "master.key",
            env_file=tdp / ".env",
            host="127.0.0.1",
            port=8790,
            no_auth=True,
        )
        app = create_gateway_app(config=cfg)
        with TestClient(app) as client:
            r_h = client.get("/healthz")
            assert r_h.status_code == 200 and r_h.json()["version"] == expected_version, r_h.text
            r_root = client.get("/")
            assert r_root.status_code == 200 and "<html" in r_root.text.lower()


asyncio.run(check())
print(f"CLEAN WHEEL SMOKE TEST PASSED (12 packs, 1311 skills, UI + healthz {expected_version})")
"""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--wheel-dir",
        default="dist",
        help="Directory containing openresearchstudio-*.whl (default: dist).",
    )
    args = parser.parse_args()

    wheel_dir = Path(args.wheel_dir).resolve()
    wheels = sorted(wheel_dir.glob("openresearchstudio-*.whl"))
    if not wheels:
        print(f"[smoke] ERROR: no wheel found in {wheel_dir}", file=sys.stderr)
        return 1
    wheel_path = wheels[-1]

    uv = shutil.which("uv")
    if not uv:
        print("[smoke] ERROR: uv is required for wheel smoke test.", file=sys.stderr)
        return 2

    smoke_dir = Path(tempfile.mkdtemp(prefix="ors-wheel-smoke-"))
    try:
        subprocess.run([uv, "venv", "--python", "3.12", str(smoke_dir)], check=True)
        subprocess.run([uv, "pip", "install", "--python", str(smoke_dir), str(wheel_path)], check=True)
        py_bin = smoke_dir / ("Scripts" if sys.platform == "win32" else "bin") / (
            "python.exe" if sys.platform == "win32" else "python"
        )
        env = {**os.environ, "ORS_SMOKE_VERSION": wheel_path.name.split("-")[1]}
        subprocess.run([str(py_bin), "-c", SMOKE_SNIPPET], cwd=tempfile.gettempdir(), env=env, check=True)
    finally:
        shutil.rmtree(smoke_dir, ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
