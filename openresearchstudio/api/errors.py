"""Canonical `/api/v1/*` error envelope and FastAPI exception handlers (`docs/API_SPEC.md` §3.1)."""

from __future__ import annotations

import json
import sqlite3
from contextlib import suppress
from typing import Any

import aiosqlite
import structlog
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from openresearchstudio.auth.admin import AdminAuthError
from openresearchstudio.http.security import LanPasswordRequiredError
from openresearchstudio.studio.path_security import PathAccessError
from openresearchstudio.studio.workspace_links import PhiLinkBlockedError
from openresearchstudio.vault.base import (
    InvalidSecretNameError,
    InvalidSecretRefError,
    SecretNotFoundError,
    VaultError,
    VaultTamperError,
    VaultUnavailableError,
)
from openresearchstudio.vault.redactor import SecretRedactor, global_redactor

logger = structlog.get_logger("openresearchstudio.api.errors")

_HTTP_STATUS_CODES: dict[int, str] = {
    400: "BAD_REQUEST",
    401: "UNAUTHENTICATED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    405: "METHOD_NOT_ALLOWED",
    409: "CONFLICT",
    413: "PAYLOAD_TOO_LARGE",
    415: "UNSUPPORTED_MEDIA_TYPE",
    422: "UNPROCESSABLE_ENTITY",
    429: "RATE_LIMITED",
    500: "INTERNAL_ERROR",
    502: "BAD_GATEWAY",
    503: "SERVICE_UNAVAILABLE",
    504: "GATEWAY_TIMEOUT",
}


def clean_key_error(exc: KeyError, fallback: str = "Resource not found") -> str:
    """Return a clean human-readable message from a KeyError without repr() wrapping."""
    if exc.args:
        raw = exc.args[0]
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
    return fallback


def safe_json_loads(raw: Any, default: Any) -> Any:
    """Parse JSON strings safely, returning `default` for None, empty, non-string, or corrupt values."""
    if raw is None or raw == "":
        return default
    if not isinstance(raw, (str, bytes, bytearray)):
        return default
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return default


def _humanize_validation_error(err: dict[str, Any], redactor: SecretRedactor) -> tuple[str, str]:
    """Convert a single Pydantic validation error dict into `(field_name, human_message)`."""
    loc = [str(part) for part in err.get("loc", ()) if str(part) not in ("body", "query", "path", "header")]
    field_name = ".".join(loc) if loc else "request"
    err_type = str(err.get("type", "value_error"))
    ctx = err.get("ctx") if isinstance(err.get("ctx"), dict) else {}
    raw_msg = redactor.scrub_str(str(err.get("msg", "Invalid value")))

    if err_type == "missing":
        msg = "is required"
    elif err_type == "string_too_short":
        min_len = ctx.get("min_length")
        msg = f"must be at least {min_len} character{'s' if min_len != 1 else ''}" if min_len is not None else "is too short"
    elif err_type == "string_too_long":
        max_len = ctx.get("max_length")
        msg = f"must be at most {max_len} characters" if max_len is not None else "is too long"
    elif err_type == "string_pattern_mismatch":
        msg = "contains invalid characters or format"
    elif err_type == "greater_than_equal":
        msg = f"must be at least {ctx.get('ge')}" if "ge" in ctx else "value is too small"
    elif err_type == "less_than_equal":
        msg = f"must be at most {ctx.get('le')}" if "le" in ctx else "value is too large"
    elif err_type == "greater_than":
        msg = f"must be greater than {ctx.get('gt')}" if "gt" in ctx else "value is too small"
    elif err_type == "less_than":
        msg = f"must be less than {ctx.get('lt')}" if "lt" in ctx else "value is too large"
    elif err_type == "literal_error":
        expected = ctx.get("expected")
        msg = f"must be one of {expected}" if expected is not None else "is not an allowed option"
    elif err_type == "int_parsing":
        msg = "must be a whole number"
    elif err_type == "float_parsing":
        msg = "must be a valid number"
    elif err_type == "bool_parsing":
        msg = "must be true or false"
    elif err_type == "json_invalid":
        msg = "contains invalid JSON"
    elif err_type == "extra_forbidden":
        msg = "is not an allowed field"
    elif err_type == "url_parsing":
        msg = "must be a valid URL"
    elif raw_msg.startswith("Value error, "):
        msg = raw_msg[len("Value error, "):]
    else:
        msg = raw_msg

    return field_name, msg


class ApiError(Exception):
    """Typed control-plane error serialized into the canonical `{"error": ...}` envelope."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details if details is not None else {}
        self.headers = headers


def _get_redactor(request: Request) -> SecretRedactor:
    redactor = getattr(request.app.state, "redactor", None)
    if isinstance(redactor, SecretRedactor):
        return redactor
    return global_redactor


def error_envelope(
    code: str,
    message: str,
    details: dict[str, Any] | None = None,
    *,
    redactor: SecretRedactor | None = None,
) -> dict[str, Any]:
    """Build a redacted canonical error envelope (`docs/SCHEMA.md` §8.1)."""
    active_redactor = redactor or global_redactor
    clean_message = active_redactor.scrub_str(message)
    clean_details = active_redactor.scrub_value(details or {})
    return {
        "error": {
            "code": code,
            "message": clean_message,
            "details": clean_details,
        }
    }


def _json_error_response(
    request: Request,
    *,
    status_code: int,
    code: str,
    message: str,
    details: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    payload = error_envelope(
        code=code,
        message=message,
        details=details,
        redactor=_get_redactor(request),
    )
    if status_code >= 400:
        diag = getattr(request.app.state, "diagnostics_logger", None)
        if diag is not None and hasattr(diag, "record_http_error"):
            try:
                diag.record_http_error(
                    method=request.method,
                    path=request.url.path,
                    status_code=status_code,
                    error_code=code,
                    message=str(payload["error"]["message"]),
                )
            except Exception:
                pass
    return JSONResponse(status_code=status_code, content=payload, headers=headers)


def _classify_error_telemetry(request: Request, exc: Exception | None) -> tuple[str, str]:
    """Map an error response to closed-vocabulary `(component, error_kind)` enums."""
    path = request.url.path or ""
    if exc is not None and isinstance(exc, (aiosqlite.Error, sqlite3.Error)):
        component = "db"
    elif path.startswith(("/mcp", "/p/", "/sse")):
        component = "mcp"
    elif path.startswith("/api/v1/studio"):
        component = "studio"
    else:
        component = "api"

    if exc is None:
        error_kind = "unexpected"
    elif isinstance(exc, TimeoutError):
        error_kind = "timeout"
    elif isinstance(exc, PermissionError):
        error_kind = "permission"
    elif isinstance(exc, ConnectionError):
        error_kind = "network"
    elif isinstance(exc, OSError):
        error_kind = "io"
    elif isinstance(exc, ValueError):
        error_kind = "validation"
    else:
        error_kind = "unexpected"
    return component, error_kind


async def _record_error_telemetry(
    request: Request,
    *,
    status_code: int,
    exc: Exception | None = None,
) -> None:
    if status_code < 500:
        return
    tel = getattr(request.app.state, "telemetry", None)
    if tel is None:
        return
    with suppress(Exception):
        component, error_kind = _classify_error_telemetry(request, exc)
        await tel.record_event("app_error", {"component": component, "error_kind": error_kind})


def register_api_exception_handlers(app: FastAPI) -> None:
    """Register canonical `/api/v1/*` exception handlers on the FastAPI app."""

    @app.exception_handler(ApiError)
    async def _handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
        await _record_error_telemetry(request, status_code=exc.status_code, exc=exc)
        return _json_error_response(
            request,
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message,
            details=exc.details,
            headers=exc.headers,
        )

    @app.exception_handler(AdminAuthError)
    async def _handle_admin_auth_error(
        request: Request, exc: AdminAuthError
    ) -> JSONResponse:
        return _json_error_response(
            request,
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message,
        )

    @app.exception_handler(LanPasswordRequiredError)
    async def _handle_lan_password_required(
        request: Request, exc: LanPasswordRequiredError
    ) -> JSONResponse:
        return _json_error_response(
            request,
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message,
        )

    @app.exception_handler(VaultError)
    async def _handle_vault_error(request: Request, exc: VaultError) -> JSONResponse:
        if isinstance(exc, (InvalidSecretNameError, InvalidSecretRefError)):
            status_code, code = 400, "INVALID_SECRET_REF"
            message = str(exc)
        elif isinstance(exc, SecretNotFoundError):
            status_code, code = 404, "NOT_FOUND"
            message = str(exc)
        elif isinstance(exc, (VaultTamperError, VaultUnavailableError)):
            status_code, code = 503, "VAULT_UNAVAILABLE"
            message = str(exc)
        else:
            status_code, code = 500, "INTERNAL_ERROR"
            logger.exception("api.vault_internal_error", path=request.url.path, method=request.method)
            message = "The secret vault encountered an internal error."
        await _record_error_telemetry(request, status_code=status_code, exc=exc)
        return _json_error_response(
            request,
            status_code=status_code,
            code=code,
            message=message,
        )

    @app.exception_handler(PathAccessError)
    async def _handle_path_access_error(
        request: Request, exc: PathAccessError
    ) -> JSONResponse:
        logger.warning(
            "api.path_access_denied",
            path=request.url.path,
            method=request.method,
            error=str(exc),
        )
        return _json_error_response(
            request,
            status_code=403,
            code="FORBIDDEN",
            message="Access to this path is not allowed.",
        )

    @app.exception_handler(PhiLinkBlockedError)
    async def _handle_phi_link_blocked(
        request: Request, exc: PhiLinkBlockedError
    ) -> JSONResponse:
        return _json_error_response(
            request,
            status_code=403,
            code="PHI_BLOCKED",
            message=str(exc) or "This action is blocked because the target contains protected data.",
        )

    @app.exception_handler(sqlite3.OperationalError)
    async def _handle_sqlite_operational_error(
        request: Request, exc: sqlite3.OperationalError
    ) -> JSONResponse:
        low = str(exc).lower()
        if "locked" in low or "busy" in low:
            logger.warning(
                "api.database_busy",
                path=request.url.path,
                method=request.method,
                error=str(exc),
            )
            await _record_error_telemetry(request, status_code=503, exc=exc)
            return _json_error_response(
                request,
                status_code=503,
                code="DATABASE_BUSY",
                message="The database is temporarily busy. Please try again in a moment.",
                headers={"Retry-After": "1"},
            )
        logger.exception(
            "api.sqlite_operational_error",
            path=request.url.path,
            method=request.method,
            error=repr(exc),
        )
        await _record_error_telemetry(request, status_code=500, exc=exc)
        return _json_error_response(
            request,
            status_code=500,
            code="INTERNAL_ERROR",
            message="A database error occurred. Please try again.",
        )

    @app.exception_handler(sqlite3.IntegrityError)
    async def _handle_sqlite_integrity_error(
        request: Request, exc: sqlite3.IntegrityError
    ) -> JSONResponse:
        low = str(exc).lower()
        if "unique" in low:
            message = "A record with these details already exists."
        elif "foreign key" in low:
            message = "A referenced record no longer exists."
        else:
            message = "This change conflicts with existing data."
        logger.warning(
            "api.sqlite_integrity_error",
            path=request.url.path,
            method=request.method,
            error=str(exc),
        )
        return _json_error_response(
            request,
            status_code=409,
            code="CONFLICT",
            message=message,
        )

    @app.exception_handler(RequestValidationError)
    async def _handle_validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        redactor = _get_redactor(request)
        fields: list[dict[str, Any]] = []
        field_map: dict[str, str] = {}
        for err in exc.errors():
            field_name, human_msg = _humanize_validation_error(err, redactor)
            fields.append(
                {
                    "field": field_name,
                    "loc": [str(part) for part in err.get("loc", ())],
                    "msg": human_msg,
                    "type": str(err.get("type", "value_error")),
                }
            )
            if field_name not in field_map:
                field_map[field_name] = human_msg
        if len(fields) == 1:
            summary = f"Invalid '{fields[0]['field']}': {fields[0]['msg']}"
        elif len(fields) > 1:
            names = ", ".join(list(field_map.keys())[:3])
            suffix = ", ..." if len(field_map) > 3 else ""
            summary = f"{len(field_map)} fields need attention: {names}{suffix}"
        else:
            summary = "Please check the submitted fields and try again."
        return _json_error_response(
            request,
            status_code=422,
            code="UNPROCESSABLE_ENTITY",
            message=summary,
            details={"fields": fields, "field_map": field_map},
        )

    @app.exception_handler(StarletteHTTPException)
    async def _handle_http_exception(
        request: Request, exc: StarletteHTTPException
    ) -> JSONResponse:
        code = _HTTP_STATUS_CODES.get(exc.status_code, "HTTP_ERROR")
        detail = exc.detail if isinstance(exc.detail, str) else code
        return _json_error_response(
            request,
            status_code=exc.status_code,
            code=code,
            message=detail,
            headers=dict(exc.headers) if exc.headers else None,
        )

    @app.exception_handler(Exception)
    async def _handle_unhandled_exception(
        request: Request, exc: Exception
    ) -> JSONResponse:
        redactor = _get_redactor(request)
        logger.exception(
            "api.unhandled_exception",
            path=request.url.path,
            method=request.method,
            error=redactor.scrub_str(repr(exc)),
        )
        await _record_error_telemetry(request, status_code=500, exc=exc)
        return _json_error_response(
            request,
            status_code=500,
            code="INTERNAL_ERROR",
            message="An internal server error occurred",
            details={},
        )


__all__ = [
    "ApiError",
    "clean_key_error",
    "error_envelope",
    "register_api_exception_handlers",
    "safe_json_loads",
]
