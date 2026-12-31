#!/usr/bin/env python3
"""Download the built wheel and SHA256SUMS from a GitHub draft release.

Avoids GitHub Actions artifact storage quota by staging release assets directly
on the draft release and fetching them across self-hosted OS runners.
Uses Python stdlib only and never forwards the GitHub token to redirect hosts.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import urllib.error
import urllib.request
from pathlib import Path

USER_AGENT = "openresearchstudio-release-verify"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        return None


def _require_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        print(f"[download] ERROR: missing required env var {name}", file=sys.stderr)
        raise SystemExit(2)
    return value


def _fetch_json(url: str, token: str) -> list[dict]:
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": USER_AGENT,
        },
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _download_asset(asset_url: str, token: str, dest: Path) -> None:
    opener = urllib.request.build_opener(_NoRedirect)
    req = urllib.request.Request(
        asset_url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/octet-stream",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": USER_AGENT,
        },
    )
    try:
        with opener.open(req, timeout=120) as resp:
            with dest.open("wb") as fh:
                shutil.copyfileobj(resp, fh)
    except urllib.error.HTTPError as err:
        if err.code not in (301, 302, 303, 307, 308):
            raise
        location = err.headers.get("Location")
        if not location:
            raise RuntimeError(f"Redirect {err.code} missing Location header for {dest.name}") from err
        with urllib.request.urlopen(location, timeout=120) as resp:
            with dest.open("wb") as fh:
                shutil.copyfileobj(resp, fh)


def _verify_sha256(wheel_path: Path, sums_path: Path) -> str:
    expected: str | None = None
    for raw_line in sums_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        parts = line.split()
        if len(parts) >= 2 and parts[-1].lstrip("*") == wheel_path.name:
            expected = parts[0].lower()
            break
    if not expected:
        raise RuntimeError(f"No SHA256SUMS entry found for {wheel_path.name}")

    actual = hashlib.sha256(wheel_path.read_bytes()).hexdigest().lower()
    if actual != expected:
        raise RuntimeError(f"SHA-256 mismatch for {wheel_path.name}: expected {expected}, got {actual}")
    return actual


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--out-dir",
        default="release",
        help="Destination directory for downloaded release assets (default: release).",
    )
    args = parser.parse_args()

    token = _require_env("GH_TOKEN")
    repo = _require_env("GH_REPO")
    release_id = _require_env("RELEASE_ID")

    out_dir = Path(args.out_dir).resolve()
    shutil.rmtree(out_dir, ignore_errors=True)
    out_dir.mkdir(parents=True, exist_ok=True)

    assets = _fetch_json(
        f"https://api.github.com/repos/{repo}/releases/{release_id}/assets?per_page=50",
        token,
    )
    wheels = [a for a in assets if str(a.get("name", "")).endswith(".whl")]
    sums_assets = [a for a in assets if a.get("name") == "SHA256SUMS"]
    if len(wheels) != 1:
        print(
            f"[download] ERROR: expected exactly 1 .whl asset on release {release_id}, found {len(wheels)}",
            file=sys.stderr,
        )
        return 1
    if len(sums_assets) != 1:
        print(
            f"[download] ERROR: expected SHA256SUMS asset on release {release_id}, found {len(sums_assets)}",
            file=sys.stderr,
        )
        return 1

    wheel_asset = wheels[0]
    sums_asset = sums_assets[0]
    wheel_path = out_dir / str(wheel_asset["name"])
    sums_path = out_dir / "SHA256SUMS"

    _download_asset(str(sums_asset["url"]), token, sums_path)
    _download_asset(str(wheel_asset["url"]), token, wheel_path)
    digest = _verify_sha256(wheel_path, sums_path)

    size_mb = wheel_path.stat().st_size / (1024 * 1024)
    print(f"[download] OK: {wheel_path.name} ({size_mb:.2f} MB), sha256={digest[:12]}... verified.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
