"""CLI package for `openresearchstudio` / `ors` (`docs/SCHEMA.md` §5.3, ADR-014)."""

from openresearchstudio.cli.connect import (
    DEFAULT_GATEWAY_URL,
    EXIT_CONFIG_ERROR,
    EXIT_ERROR,
    EXIT_OK,
    resolve_token,
    run_stdio_bridge,
)
from openresearchstudio.cli.main import app, main

__all__ = [
    "DEFAULT_GATEWAY_URL",
    "EXIT_CONFIG_ERROR",
    "EXIT_ERROR",
    "EXIT_OK",
    "app",
    "main",
    "resolve_token",
    "run_stdio_bridge",
]
