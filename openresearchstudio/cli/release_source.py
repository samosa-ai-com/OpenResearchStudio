"""Find, download, and verify OpenResearchStudio wheels from GitHub Releases.

Releases are the only install source. The project is not published on PyPI, so installing
``openresearchstudio==X`` by name could fetch an unrelated package from someone else.
"""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

from openresearchstudio import __version__

RELEASES_API_URL = "https://api.github.com/repos/samosa-ai-com/OpenResearchStudio/releases"
CHECKSUMS_ASSET = "SHA256SUMS"
TOKEN_ENV_VARS = ("ORS_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN")

_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+(?:[A-Za-z0-9.]*)$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

CommandRunner = Callable[
    [Sequence[str], Mapping[str, str] | None], subprocess.CompletedProcess[str]
]


class ReleaseError(RuntimeError):
    """A release could not be found, downloaded, or verified."""


@dataclass(frozen=True, slots=True)
class Release:
    """The files of one GitHub release needed to install it."""

    version: str
    wheel_name: str
    wheel_url: str
    checksums_url: str


def normalize_version(raw: str) -> str:
    version = raw.strip().removeprefix("v")
    if not _VERSION_RE.match(version):
        raise ReleaseError(f"Not a valid version: {raw!r} (expected something like 0.23.0)")
    return version


def token_from_env(env: Mapping[str, str] | None = None) -> str | None:
    environ = os.environ if env is None else env
    for name in TOKEN_ENV_VARS:
        value = environ.get(name, "").strip()
        if value:
            return value
    return None


def find_token(env: Mapping[str, str] | None, runner: CommandRunner) -> str | None:
    """Use a token from the environment, or the GitHub CLI's if the user is signed in."""
    token = token_from_env(env)
    if token:
        return token
    try:
        proc = runner(["gh", "auth", "token"], env)
    except (OSError, subprocess.SubprocessError):
        return None
    return proc.stdout.strip() or None if proc.returncode == 0 else None


def make_client(token: str | None, transport: httpx.BaseTransport | None = None) -> httpx.Client:
    # httpx drops the Authorization header when GitHub redirects a download to its file host.
    headers = {"User-Agent": f"openresearchstudio/{__version__}"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return httpx.Client(headers=headers, timeout=60.0, follow_redirects=True, transport=transport)


def _get(client: httpx.Client, url: str, accept: str) -> httpx.Response:
    try:
        response = client.get(url, headers={"Accept": accept})
    except httpx.HTTPError as exc:
        raise ReleaseError(f"Could not reach GitHub: {type(exc).__name__}") from exc
    if response.status_code in {401, 403, 404}:
        raise ReleaseError(
            f"GitHub returned {response.status_code}: the release does not exist or you do not have "
            "access or hit a rate limit. If needed, run `gh auth login` or set GH_TOKEN, then try again."
        )
    if response.status_code != 200:
        raise ReleaseError(f"GitHub returned an unexpected status: {response.status_code}")
    return response


def find_release(client: httpx.Client, version: str | None = None) -> Release:
    """Look up ``version``, or the latest published release when it is ``None``."""
    suffix = "latest" if version is None else f"tags/v{normalize_version(version)}"
    payload: Any = _get(client, f"{RELEASES_API_URL}/{suffix}", "application/vnd.github+json").json()
    found = normalize_version(str(payload.get("tag_name") or ""))
    assets = {str(a.get("name")): str(a.get("url")) for a in payload.get("assets") or []}
    wheel_name = f"openresearchstudio-{found}-py3-none-any.whl"
    missing = [name for name in (wheel_name, CHECKSUMS_ASSET) if name not in assets]
    if missing:
        raise ReleaseError(f"Release v{found} is missing: {', '.join(missing)}")
    return Release(
        version=found,
        wheel_name=wheel_name,
        wheel_url=assets[wheel_name],
        checksums_url=assets[CHECKSUMS_ASSET],
    )


def _expected_sha256(checksums: str, file_name: str) -> str:
    for line in checksums.splitlines():
        digest, _, name = line.strip().partition(" ")
        if name.strip().lstrip("*") == file_name and _SHA256_RE.match(digest.lower()):
            return digest.lower()
    raise ReleaseError(f"{CHECKSUMS_ASSET} has no valid entry for {file_name}")


def download_wheel(client: httpx.Client, release: Release, dest_dir: Path) -> Path:
    """Download the wheel into ``dest_dir``. It is only written once its checksum matches."""
    checksums = _get(client, release.checksums_url, "application/octet-stream").text
    expected = _expected_sha256(checksums, release.wheel_name)
    data = _get(client, release.wheel_url, "application/octet-stream").content
    actual = hashlib.sha256(data).hexdigest()
    if actual != expected:
        raise ReleaseError(
            f"Checksum mismatch for {release.wheel_name}: expected {expected}, got {actual}. Nothing was installed."
        )
    dest_dir.mkdir(parents=True, exist_ok=True)
    wheel_path = dest_dir / release.wheel_name
    tmp_path = wheel_path.with_suffix(".tmp")
    tmp_path.write_bytes(data)
    os.replace(tmp_path, wheel_path)
    return wheel_path


__all__ = [
    "CHECKSUMS_ASSET",
    "RELEASES_API_URL",
    "TOKEN_ENV_VARS",
    "Release",
    "ReleaseError",
    "download_wheel",
    "find_release",
    "find_token",
    "make_client",
    "normalize_version",
    "token_from_env",
]
