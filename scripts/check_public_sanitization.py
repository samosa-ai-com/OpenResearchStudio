#!/usr/bin/env python3
"""Generic public-repository hygiene check for leaked local paths, IPs, and secret patterns.

Optionally loads extra local regexes (one per line, `#` comments ignored) from
`ORS_SANITIZATION_BLOCKLIST` or a gitignored `.ors-private-blocklist.txt` at repo root.
"""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCAN_DIRS = (
    "openresearchstudio",
    "web/src",
    "web/e2e",
    "domain_packs",
    "bundled_skills",
    "tests",
    "scripts",
    "docs",
    ".github",
)
SCAN_FILES = ("README.md", "PRIVACY.md", "CONTRIBUTING.md", "NOTICE", "pyproject.toml", "Dockerfile", "compose.yaml")

GENERIC_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "workstation_home_path",
        re.compile(
            r"(?<![A-Za-z0-9_])(?:/home/(?!alice\b|user\b|ors\b|runner\b|ubuntu\b|seed\b)[A-Za-z0-9._-]+/"
            r"|/Users/(?!dev\b|runner\b|user\b|xxx\b|<username>)[A-Za-z0-9._-]+/)",
            re.I,
        ),
    ),
    (
        "private_key_block",
        re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----"),
    ),
    (
        "aws_access_key",
        re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    ),
    (
        "github_pat_live",
        re.compile(r"\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b"),
    ),
    (
        "slack_token",
        re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{20,}\b"),
    ),
)

SKIP_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".pdf", ".woff", ".woff2", ".ico", ".zip", ".db", ".lock"}
SKIP_PATHS = {"openresearchstudio/ui_dist", "web/node_modules", "__pycache__", ".pytest_cache"}


def _load_extra_patterns() -> list[tuple[str, re.Pattern[str]]]:
    extras: list[tuple[str, re.Pattern[str]]] = []
    env_path = os.environ.get("ORS_SANITIZATION_BLOCKLIST", "").strip()
    candidates = [Path(env_path)] if env_path else [ROOT / ".ors-private-blocklist.txt"]
    for cp in candidates:
        if not cp.is_file():
            continue
        for idx, raw in enumerate(cp.read_text(encoding="utf-8", errors="ignore").splitlines(), start=1):
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            extras.append((f"local_blocklist:{idx}", re.compile(line, re.I)))
    return extras


def main() -> int:
    patterns = list(GENERIC_PATTERNS) + _load_extra_patterns()
    hits: list[str] = []
    targets: list[Path] = []

    for d in SCAN_DIRS:
        dp = ROOT / d
        if not dp.exists():
            continue
        for p in sorted(dp.rglob("*")):
            if not p.is_file() or p.suffix.lower() in SKIP_SUFFIXES:
                continue
            rel = p.relative_to(ROOT).as_posix()
            if any(part in rel for part in SKIP_PATHS):
                continue
            targets.append(p)
    for f in SCAN_FILES:
        fp = ROOT / f
        if fp.is_file():
            targets.append(fp)

    self_path = Path(__file__).resolve()
    for fp in targets:
        if fp.resolve() == self_path:
            continue
        try:
            text = fp.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        for lineno, line in enumerate(text.splitlines(), start=1):
            for label, pat in patterns:
                if pat.search(line):
                    hits.append(f"{fp.relative_to(ROOT)}:{lineno} [{label}]: {line.strip()[:120]}")

    # Ensure committed telemetry build defaults remain blank (injected only at release build time).
    build_cfg = ROOT / "openresearchstudio" / "telemetry" / "_build_config.py"
    if build_cfg.is_file():
        cfg_text = build_cfg.read_text(encoding="utf-8", errors="ignore")
        for const_name in ("BUILD_TELEMETRY_URL", "BUILD_TELEMETRY_KEY"):
            m = re.search(rf'^{const_name}\s*(?::\s*str)?\s*=\s*(["\'])(.*?)\1', cfg_text, re.M)
            if m is None:
                hits.append(f"openresearchstudio/telemetry/_build_config.py [telemetry_config_missing]: missing {const_name}")
            elif m.group(2).strip():
                hits.append(f"openresearchstudio/telemetry/_build_config.py [telemetry_config_populated]: {const_name} must remain blank in git")

    if hits:
        print("SANITIZATION FAILED — potential leaks detected:", file=sys.stderr)
        for h in hits:
            print(f"  - {h}", file=sys.stderr)
        return 1

    print(f"SANITIZATION OK: scanned {len(targets)} files, 0 issues.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
