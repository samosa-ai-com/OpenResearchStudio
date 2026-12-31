"""SSRF-safe outbound HTTP helpers and URL/IP validators for OpenResearchStudio."""

from __future__ import annotations

import hashlib
import ipaddress
import os
import socket
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx

_TAILSCALE_IPV4_NET = ipaddress.ip_network("100.64.0.0/10")
_REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})
_BLOCKED_HOSTNAMES = frozenset({"localhost", "localhost.localdomain", "metadata.google.internal"})
_BLOCKED_SUFFIXES = (".localhost", ".local", ".internal")

DEFAULT_OPEN_DATASET_HOSTS: frozenset[str] = frozenset(
    {
        "zenodo.org",
        "huggingface.co",
        "cdn-lfs.hf.co",
        "cdn-lfs-us-1.hf.co",
        "openml.org",
        "www.openml.org",
        "physionet.org",
        "archive.ics.uci.edu",
        "openneuro.org",
        "osf.io",
        "files.osf.io",
        "datadryad.org",
        "figshare.com",
        "ndownloader.figshare.com",
        "dataverse.harvard.edu",
        "github.com",
        "raw.githubusercontent.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
        "data.mendeley.com",
    }
)


class UnsafeUrlError(ValueError):
    """Raised when a URL targets a forbidden scheme, host, or non-public IP address."""


def is_public_ip(ip_str: str) -> bool:
    """Return True iff `ip_str` is a globally routable public IP (excluding Tailscale/RFC1918/loopback)."""
    cleaned = ip_str.strip().split("%", 1)[0]
    try:
        addr = ipaddress.ip_address(cleaned)
    except ValueError:
        return False
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    if isinstance(addr, ipaddress.IPv4Address) and addr in _TAILSCALE_IPV4_NET:
        return False
    if (
        addr.is_loopback
        or addr.is_private
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
        or addr.is_unspecified
    ):
        return False
    return bool(addr.is_global)


def _host_matches_allowlist(hostname: str, allowed_hosts: frozenset[str]) -> bool:
    low = hostname.lower().rstrip(".")
    for allowed in allowed_hosts:
        norm = allowed.lower().rstrip(".")
        if low == norm or low.endswith(f".{norm}"):
            return True
    return False


def validate_public_url(
    url: str,
    *,
    allowed_hosts: frozenset[str] | None = None,
    allow_unresolvable: bool = False,
) -> str:
    """Validate that `url` is HTTP(S), credential-free, allowlisted (if set), and resolves to public IPs only."""
    raw = (url or "").strip()
    if not raw:
        raise UnsafeUrlError("URL must not be empty.")
    parsed = urlsplit(raw)
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"}:
        raise UnsafeUrlError(f"Unsupported URL scheme {scheme!r}; only http/https allowed.")
    if parsed.username is not None or parsed.password is not None:
        raise UnsafeUrlError("URLs containing embedded credentials are not allowed.")
    hostname = (parsed.hostname or "").lower().rstrip(".")
    if not hostname:
        raise UnsafeUrlError("URL must include a hostname.")
    if hostname in _BLOCKED_HOSTNAMES or hostname.endswith(_BLOCKED_SUFFIXES):
        raise UnsafeUrlError(f"Blocked internal/local hostname: {hostname!r}")
    if allowed_hosts is not None and not _host_matches_allowlist(hostname, allowed_hosts):
        raise UnsafeUrlError(
            f"Host {hostname!r} is not in the permitted open dataset allowlist."
        )

    port = parsed.port or (443 if scheme == "https" else 80)

    # Direct IP literal check (IPv4 or IPv6)
    try:
        ipaddress.ip_address(hostname)
    except ValueError:
        pass
    else:
        if not is_public_ip(hostname):
            raise UnsafeUrlError(f"Blocked non-public IP address: {hostname!r}")
        return raw

    try:
        infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        if allow_unresolvable:
            return raw
        raise UnsafeUrlError(f"Could not resolve hostname {hostname!r}: {exc}") from exc

    if not infos:
        if allow_unresolvable:
            return raw
        raise UnsafeUrlError(f"Hostname {hostname!r} returned no DNS records.")

    for info in infos:
        sockaddr = info[4]
        if not sockaddr:
            continue
        ip_str = str(sockaddr[0])
        if not is_public_ip(ip_str):
            raise UnsafeUrlError(
                f"Hostname {hostname!r} resolved to non-public IP {ip_str!r}."
            )
    return raw


async def safe_http_get_bytes(
    url: str,
    *,
    max_bytes: int,
    timeout_s: float = 30.0,
    max_redirects: int = 5,
    allowed_hosts: frozenset[str] | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[bytes, str, str]:
    """Fetch URL bytes with hop-by-hop SSRF validation and strict streaming size limit."""
    cur_url = url.strip()
    req_headers = dict(headers or {})
    async with httpx.AsyncClient(follow_redirects=False, timeout=timeout_s) as client:
        for _ in range(max_redirects + 1):
            validate_public_url(cur_url, allowed_hosts=allowed_hosts)
            async with client.stream("GET", cur_url, headers=req_headers) as resp:
                if resp.status_code in _REDIRECT_STATUSES:
                    loc = resp.headers.get("location")
                    if not loc:
                        raise UnsafeUrlError(f"Redirect ({resp.status_code}) missing Location header.")
                    cur_url = urljoin(cur_url, loc.strip())
                    continue
                resp.raise_for_status()
                cl_raw = resp.headers.get("content-length")
                if cl_raw and cl_raw.isdigit() and int(cl_raw) > max_bytes:
                    raise ValueError(f"Remote content exceeds size limit ({max_bytes} bytes).")
                buf = bytearray()
                async for chunk in resp.aiter_bytes():
                    if len(buf) + len(chunk) > max_bytes:
                        raise ValueError(f"Downloaded content exceeds size limit ({max_bytes} bytes).")
                    buf.extend(chunk)
                ctype = str(resp.headers.get("content-type") or "")
                return bytes(buf), cur_url, ctype
    raise UnsafeUrlError(f"Exceeded maximum redirects ({max_redirects}).")


async def safe_http_stream_to_file(
    url: str,
    dest_path: Path,
    *,
    max_bytes: int,
    timeout_s: float = 120.0,
    max_redirects: int = 5,
    allowed_hosts: frozenset[str] | None = None,
    headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Stream a public URL to `dest_path` atomically with hop-by-hop SSRF checks and SHA-256."""
    cur_url = url.strip()
    req_headers = dict(headers or {})
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".ors_dl_", dir=str(dest_path.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        async with httpx.AsyncClient(follow_redirects=False, timeout=timeout_s) as client:
            for _ in range(max_redirects + 1):
                validate_public_url(cur_url, allowed_hosts=allowed_hosts)
                async with client.stream("GET", cur_url, headers=req_headers) as resp:
                    if resp.status_code in _REDIRECT_STATUSES:
                        loc = resp.headers.get("location")
                        if not loc:
                            raise UnsafeUrlError(f"Redirect ({resp.status_code}) missing Location header.")
                        cur_url = urljoin(cur_url, loc.strip())
                        continue
                    resp.raise_for_status()
                    cl_raw = resp.headers.get("content-length")
                    if cl_raw and cl_raw.isdigit() and int(cl_raw) > max_bytes:
                        raise ValueError(f"Remote content exceeds size limit ({max_bytes} bytes).")
                    hasher = hashlib.sha256()
                    total = 0
                    with tmp_path.open("wb") as fh:
                        async for chunk in resp.aiter_bytes():
                            total += len(chunk)
                            if total > max_bytes:
                                raise ValueError(f"Downloaded file exceeds size limit ({max_bytes} bytes).")
                            hasher.update(chunk)
                            fh.write(chunk)
                    os.replace(tmp_path, dest_path)
                    return {
                        "final_url": cur_url,
                        "content_type": str(resp.headers.get("content-type") or ""),
                        "content_disposition": str(resp.headers.get("content-disposition") or ""),
                        "size_bytes": total,
                        "sha256": hasher.hexdigest(),
                    }
        raise UnsafeUrlError(f"Exceeded maximum redirects ({max_redirects}).")
    except Exception:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass
        raise
