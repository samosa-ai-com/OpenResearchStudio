"""Embedded React SPA static file & fallback server (`docs/API_SPEC.md` §1.1)."""

from __future__ import annotations

import gzip
from functools import lru_cache
from pathlib import Path

from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import FileResponse, HTMLResponse, JSONResponse, Response
from starlette.routing import Route

from openresearchstudio.paths import resolve_ui_dist_dir

DEFAULT_UI_DIST_DIR = resolve_ui_dist_dir()

_COMPRESSIBLE_MEDIA_TYPES: dict[str, str] = {
    ".css": "text/css",
    ".html": "text/html",
    ".js": "text/javascript",
    ".json": "application/json",
    ".map": "application/json",
    ".mjs": "text/javascript",
    ".svg": "image/svg+xml",
    ".txt": "text/plain",
}
_COMPRESSIBLE_SUFFIXES = frozenset(_COMPRESSIBLE_MEDIA_TYPES)
_COMPRESS_MIN_BYTES = 1024
_COMPRESS_MAX_BYTES = 10 * 1024 * 1024  # 10 MiB

_RESERVED_FIRST_SEGMENTS = frozenset(
    {
        "api",
        "docs",
        "healthz",
        "mcp",
        "messages",
        "openapi.json",
        "p",
        "readyz",
        "redoc",
        "sse",
    }
)

_MISSING_DIST_HTML = """<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>OpenResearchStudio — UI Not Built</title>
    <style>
      body {
        font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
        background: #0b0d11;
        color: #e5e7eb;
        display: grid;
        place-items: center;
        min-height: 100vh;
        margin: 0;
      }
      main {
        max-width: 34rem;
        padding: 2rem;
        border: 1px solid #1f242d;
        border-radius: 0.75rem;
        background: #11141b;
      }
      code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        background: #1b202b;
        padding: 0.15rem 0.4rem;
        border-radius: 0.25rem;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>OpenResearchStudio UI Not Built</h1>
      <p>
        The embedded React SPA bundle was not found in <code>openresearchstudio/ui_dist/</code>.
        Build it with <code>cd web &amp;&amp; npm ci &amp;&amp; npm run build</code>.
      </p>
    </main>
  </body>
</html>
"""


def _not_found_response(path: str) -> JSONResponse:
    return JSONResponse(
        {
            "error": {
                "code": "NOT_FOUND",
                "message": f"Not found: {path}",
                "details": {},
            }
        },
        status_code=404,
        headers={"Cache-Control": "no-store"},
    )


@lru_cache(maxsize=512)
def _gzipped(path: Path, mtime_ns: int, size: int) -> bytes:
    """Compress a UI file once; a rebuilt file has another time or size and is compressed anew."""
    return gzip.compress(path.read_bytes(), compresslevel=6, mtime=0)


def _accepts_gzip(request: Request) -> bool:
    raw_values = request.headers.getlist("accept-encoding")
    if not raw_values:
        return False
    for raw in raw_values:
        for offer in raw.split(","):
            parts = offer.split(";")
            coding = parts[0].strip().lower()
            if coding != "gzip":
                continue
            q = 1.0
            for param in parts[1:]:
                key, sep, val = param.partition("=")
                if sep and key.strip().lower() == "q":
                    try:
                        q = float(val.strip())
                    except ValueError:
                        q = 0.0
            return q > 0.0
    return False


async def _file_response(
    request: Request,
    path: Path,
    cache_control: str,
    *,
    is_index: bool = False,
) -> Response:
    """Send a built UI file, compressed where that helps. Never used for API or project data."""
    headers = {"Cache-Control": cache_control}
    suffix = path.suffix.lower()
    if suffix not in _COMPRESSIBLE_SUFFIXES:
        return FileResponse(path, headers=headers)
    media_type = _COMPRESSIBLE_MEDIA_TYPES[suffix]
    headers["Vary"] = "Accept-Encoding"
    try:
        stat = await run_in_threadpool(path.stat)
    except FileNotFoundError:
        if is_index:
            return HTMLResponse(
                _MISSING_DIST_HTML,
                status_code=503,
                headers={"Cache-Control": "no-store"},
            )
        return _not_found_response(request.url.path)
    if (
        stat.st_size < _COMPRESS_MIN_BYTES
        or stat.st_size > _COMPRESS_MAX_BYTES
        or "range" in request.headers
        or not _accepts_gzip(request)
    ):
        return FileResponse(path, headers=headers, media_type=media_type, stat_result=stat)
    try:
        body = await run_in_threadpool(_gzipped, path, stat.st_mtime_ns, stat.st_size)
    except FileNotFoundError:
        if is_index:
            return HTMLResponse(
                _MISSING_DIST_HTML,
                status_code=503,
                headers={"Cache-Control": "no-store"},
            )
        return _not_found_response(request.url.path)
    return Response(
        body,
        media_type=media_type,
        headers={
            **headers,
            "Content-Encoding": "gzip",
            "ETag": f'W/"{stat.st_mtime_ns}-{stat.st_size}-gzip"',
        },
    )


def create_spa_app(dist_dir: Path | None = None) -> Starlette:
    """Create a Starlette ASGI app serving the built SPA with history fallback."""
    dist_root = (dist_dir or DEFAULT_UI_DIST_DIR).resolve()

    async def serve_spa(request: Request) -> Response:
        if request.method not in ("GET", "HEAD"):
            return JSONResponse(
                {
                    "error": {
                        "code": "METHOD_NOT_ALLOWED",
                        "message": f"Method {request.method} not allowed",
                        "details": {},
                    }
                },
                status_code=405,
            )

        raw_path = request.url.path
        rel_path = raw_path.lstrip("/")
        first_seg = rel_path.split("/", 1)[0] if rel_path else ""

        if first_seg in _RESERVED_FIRST_SEGMENTS:
            return _not_found_response(raw_path)

        index_file = dist_root / "index.html"
        has_dist = dist_root.is_dir() and index_file.is_file()

        if not has_dist:
            if rel_path and Path(rel_path).suffix:
                return _not_found_response(raw_path)
            return HTMLResponse(
                _MISSING_DIST_HTML,
                status_code=503,
                headers={"Cache-Control": "no-store"},
            )

        if rel_path:
            try:
                candidate = (dist_root / rel_path).resolve()
            except OSError:
                return _not_found_response(raw_path)

            if not candidate.is_relative_to(dist_root):
                return _not_found_response(raw_path)

            if candidate.is_file():
                if rel_path.startswith("assets/"):
                    cache_control = "public, max-age=31536000, immutable"
                elif rel_path == "index.html":
                    cache_control = "no-cache, no-store, must-revalidate"
                else:
                    cache_control = "public, max-age=3600"
                return await _file_response(request, candidate, cache_control)

            if Path(rel_path).suffix:
                return _not_found_response(raw_path)

        return await _file_response(
            request,
            index_file,
            "no-cache, no-store, must-revalidate",
            is_index=True,
        )

    return Starlette(
        routes=[
            Route("/", endpoint=serve_spa, methods=["GET", "HEAD"]),
            Route("/{path:path}", endpoint=serve_spa, methods=["GET", "HEAD"]),
        ]
    )


__all__ = ["DEFAULT_UI_DIST_DIR", "create_spa_app"]
