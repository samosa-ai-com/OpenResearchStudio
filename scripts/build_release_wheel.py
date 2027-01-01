#!/usr/bin/env python3
"""Build a self-contained OpenResearchStudio release wheel and verify bundled assets."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUILD_CONFIG_PATH = ROOT / "openresearchstudio" / "telemetry" / "_build_config.py"


def _run(cmd: list[str], *, cwd: Path) -> None:
    print(f"[build] $ {' '.join(cmd)} (cwd={cwd})")
    proc = subprocess.run(cmd, cwd=cwd, check=False)
    if proc.returncode != 0:
        raise SystemExit(proc.returncode)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--skip-ui",
        action="store_true",
        help="Skip building web/ UI bundle (assumes openresearchstudio/ui_dist/ is already built).",
    )
    parser.add_argument(
        "--out-dir",
        default="dist",
        help="Output directory for the built wheel (default: dist).",
    )
    args = parser.parse_args()

    out_dir = (ROOT / args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    if not args.skip_ui:
        npm = shutil.which("npm")
        if not npm:
            print("[build] ERROR: npm is required to build the web UI (or pass --skip-ui).", file=sys.stderr)
            return 2
        web_dir = ROOT / "web"
        _run([npm, "ci"], cwd=web_dir)
        _run([npm, "run", "build"], cwd=web_dir)

    ui_index = ROOT / "openresearchstudio" / "ui_dist" / "index.html"
    if not ui_index.is_file():
        print(f"[build] ERROR: missing built UI at {ui_index}", file=sys.stderr)
        return 1

    packs = sorted((ROOT / "domain_packs").glob("*/pack.yaml"))
    if len(packs) < 12:
        print(f"[build] ERROR: expected 12 domain packs, found {len(packs)}", file=sys.stderr)
        return 1

    catalog_path = ROOT / "skill_index" / "catalog.json"
    if not catalog_path.is_file():
        print(f"[build] ERROR: missing {catalog_path}", file=sys.stderr)
        return 1
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    abs_paths = [
        s["id"]
        for s in catalog.get("skills", [])
        if str(s.get("file_path", "")).startswith("/") or (len(str(s.get("file_path", ""))) > 2 and str(s.get("file_path", ""))[1] == ":")
    ]
    if abs_paths:
        print(f"[build] ERROR: catalog.json contains {len(abs_paths)} absolute paths (e.g. {abs_paths[:3]})", file=sys.stderr)
        return 1

    bundled_dir = ROOT / "bundled_skills"
    if not bundled_dir.is_dir():
        print(f"[build] ERROR: missing {bundled_dir}", file=sys.stderr)
        return 1

    uv = shutil.which("uv")
    if not uv:
        print("[build] ERROR: uv is required to run `uv build --wheel`.", file=sys.stderr)
        return 2

    # Clean stale wheels in out_dir before building so verification inspects the new wheel
    for old_whl in out_dir.glob("openresearchstudio-*.whl"):
        old_whl.unlink()

    tel_url = os.environ.get("ORS_BUILD_TELEMETRY_URL", "").strip()
    tel_key = os.environ.get("ORS_BUILD_TELEMETRY_KEY", "").strip()
    original_build_cfg: str | None = None
    try:
        if tel_url and tel_key:
            original_build_cfg = BUILD_CONFIG_PATH.read_text(encoding="utf-8")
            injected = (
                '"""Build-time telemetry configuration injected during official release build."""\n\n'
                "from __future__ import annotations\n\n"
                f"BUILD_TELEMETRY_URL: str = {tel_url!r}\n"
                f"BUILD_TELEMETRY_KEY: str = {tel_key!r}\n"
            )
            BUILD_CONFIG_PATH.write_text(injected, encoding="utf-8")
            print("[build] Injected release telemetry build config (values hidden).")
        elif tel_url or tel_key:
            print(
                "[build] WARNING: only one of ORS_BUILD_TELEMETRY_URL / ORS_BUILD_TELEMETRY_KEY is set; leaving telemetry blank.",
                file=sys.stderr,
            )
        _run([uv, "build", "--wheel", "--out-dir", str(out_dir)], cwd=ROOT)
    finally:
        if original_build_cfg is not None:
            BUILD_CONFIG_PATH.write_text(original_build_cfg, encoding="utf-8")
            print("[build] Restored blank _build_config.py in working tree.")

    wheels = sorted(out_dir.glob("openresearchstudio-*.whl"))
    if not wheels:
        print(f"[build] ERROR: no wheel produced in {out_dir}", file=sys.stderr)
        return 1
    wheel_path = wheels[-1]

    with zipfile.ZipFile(wheel_path, "r") as zf:
        names = set(zf.namelist())
        if "openresearchstudio/ui_dist/index.html" not in names:
            print("[build] ERROR: wheel missing openresearchstudio/ui_dist/index.html", file=sys.stderr)
            return 1
        whl_packs = [n for n in names if n.startswith("openresearchstudio/_data/domain_packs/") and n.endswith("/pack.yaml")]
        if len(whl_packs) < 12:
            print(f"[build] ERROR: wheel has only {len(whl_packs)} domain pack manifests (expected >= 12)", file=sys.stderr)
            return 1
        if "openresearchstudio/_data/skill_index/catalog.json" not in names:
            print("[build] ERROR: wheel missing openresearchstudio/_data/skill_index/catalog.json", file=sys.stderr)
            return 1
        if "openresearchstudio/telemetry/schema-1/vocab.v2.json" not in names:
            print("[build] ERROR: wheel missing openresearchstudio/telemetry/schema-1/vocab.v2.json", file=sys.stderr)
            return 1
        for legal_name in (
            "terms.md",
            "disclaimer.md",
            "privacy-data-retention.md",
            "notices.md",
        ):
            legal_path = f"openresearchstudio/legal/{legal_name}"
            if legal_path not in names:
                print(f"[build] ERROR: wheel missing {legal_path}", file=sys.stderr)
                return 1
        whl_bundled = [n for n in names if n.startswith("openresearchstudio/_data/bundled_skills/") and n.endswith("/SKILL.md")]
        if len(whl_bundled) < 1250:
            print(f"[build] ERROR: wheel has only {len(whl_bundled)} bundled SKILL.md files (expected >= 1250)", file=sys.stderr)
            return 1

    # `ors upgrade` and the install scripts refuse a release without this file.
    digest = hashlib.sha256(wheel_path.read_bytes()).hexdigest()
    (out_dir / "SHA256SUMS").write_bytes(f"{digest}  {wheel_path.name}\n".encode())

    size_mb = wheel_path.stat().st_size / (1024 * 1024)
    print(
        f"[build] OK: {wheel_path.name} ({size_mb:.2f} MB) — "
        f"{len(whl_packs)} domain packs, {len(whl_bundled)} bundled skills, UI bundled."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
