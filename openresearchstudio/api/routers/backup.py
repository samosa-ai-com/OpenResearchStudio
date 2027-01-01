"""Declarative export/import and online SQLite backup API (`/api/v1/backup/*`, API_SPEC §16)."""

from __future__ import annotations

import asyncio
import os
import secrets
import shutil
import sqlite3
import tempfile
import time
import zipfile
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

import structlog
from fastapi import APIRouter, File, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from openresearchstudio.api.deps import (
    AdminAuthDep,
    get_db_conn,
    get_discovery_middleware,
    get_env_config,
    get_event_bus,
    get_policy_engine,
    get_pool_health_adapter,
    get_redactor,
    get_registry,
    get_security_policy_ref,
    get_supervisor,
    get_vault_resolver,
)
from openresearchstudio.api.errors import ApiError
from openresearchstudio.config import enforce_private_dir_mode
from openresearchstudio.db.migrator import MigrationError, run_migrations
from openresearchstudio.db.repositories import (
    AccessRuleRepository,
    AgentRepository,
    AppSettingsRepository,
    ClientTokenRepository,
    MachineRepository,
    UpstreamServerRepository,
)
from openresearchstudio.export_import import (
    ExportImportConflictError,
    ExportImportValidationError,
    create_sqlite_backup,
    export_config,
    import_config,
)
from openresearchstudio.http.security import SecurityPolicy, is_loopback_host

logger = structlog.get_logger("openresearchstudio.api.backup")
router = APIRouter(prefix="/backup", tags=["backup"])

MAX_SQLITE_RESTORE_BYTES = 512 * 1024 * 1024  # 512 MiB
_RESTORE_BUSY_DEADLINE_S = 5.0
_SQLITE_BUSY = int(getattr(sqlite3, "SQLITE_BUSY", 5))
_SQLITE_LOCKED = int(getattr(sqlite3, "SQLITE_LOCKED", 6))


class _DatabaseBusyError(RuntimeError):
    """Raised when restoring into a locked live SQLite database exceeds the deadline."""


class BackupImportRequest(BaseModel):
    """Request payload for `POST /api/v1/backup/import`."""

    format: Literal["yaml", "json"] = "yaml"
    content: str = Field(min_length=1)
    mode: Literal["merge", "replace"] = "merge"
    collision_policy: Literal["replace", "skip", "rename"] = "replace"
    dry_run: bool = False


class BackupImportResponse(BaseModel):
    """Response payload for `POST /api/v1/backup/import`."""

    dry_run: bool
    mode: str
    servers_added: int
    servers_updated: int
    machines_added: int
    machines_updated: int
    agents_added: int
    agents_updated: int
    rules_applied: int
    missing_secrets: list[str]


def _timestamp_slug() -> str:
    return datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")


def _unlink_quietly(path: Path) -> None:
    with suppress(OSError):
        path.unlink(missing_ok=True)


@router.get(
    "/export",
    operation_id="export_backup_config",
    responses={
        200: {
            "description": "Secret-free declarative configuration export",
            "content": {
                "application/yaml": {"schema": {"type": "string"}},
                "application/json": {"schema": {"type": "string"}},
            },
        }
    },
)
async def export_backup(
    request: Request,
    _principal: AdminAuthDep,
    format: Literal["yaml", "json"] = Query(default="yaml"),
) -> Response:
    """Export secret-free declarative gateway configuration as YAML or JSON."""
    conn = get_db_conn(request)
    try:
        rendered = await export_config(conn, format=format)
    except ExportImportValidationError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc), details=exc.details) from exc

    ts = _timestamp_slug()
    if format == "json":
        media_type = "application/json"
        filename = f"openresearchstudio-config-{ts}.json"
    else:
        media_type = "application/yaml; charset=utf-8"
        filename = f"openresearchstudio-config-{ts}.yaml"

    return Response(
        content=rendered,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post(
    "/import",
    operation_id="import_backup_config",
    response_model=BackupImportResponse,
)
async def import_backup(
    request: Request,
    body: BackupImportRequest,
    _principal: AdminAuthDep,
) -> BackupImportResponse:
    """Validate and atomically import a declarative YAML or JSON configuration."""
    conn = get_db_conn(request)

    vault_resolver = None
    with suppress(ApiError):
        vault_resolver = get_vault_resolver(request)

    policy_engine = None
    with suppress(ApiError):
        policy_engine = get_policy_engine(request)

    registry = None
    with suppress(ApiError):
        registry = get_registry(request)

    try:
        result = await import_config(
            conn,
            content=body.content,
            format=body.format,
            mode=body.mode,
            collision_policy=body.collision_policy,
            dry_run=body.dry_run,
            vault_resolver=vault_resolver,
            policy_engine=policy_engine,
            registry=registry,
            pool_health_adapter=get_pool_health_adapter(request),
            supervisor=get_supervisor(request),
            redactor=get_redactor(request),
            discovery_middleware=get_discovery_middleware(request),
            event_bus=get_event_bus(request),
        )
    except ExportImportValidationError as exc:
        raise ApiError(400, "VALIDATION_ERROR", str(exc), details=exc.details) from exc
    except ExportImportConflictError as exc:
        raise ApiError(409, "CONFLICT", str(exc), details=exc.details) from exc

    if not body.dry_run:
        sec_ref = get_security_policy_ref(request)
        if sec_ref is not None:
            env_config = get_env_config(request)
            if env_config.no_auth:
                sec_ref.policy = SecurityPolicy(
                    allowed_hosts=frozenset({"*"}),
                    allowed_origins=(),
                )
            else:
                updated_settings = await AppSettingsRepository(conn).get()
                live_bind_host = str(getattr(request.app.state, "bind_host", "127.0.0.1"))
                sec_ref.policy = SecurityPolicy.from_settings(
                    updated_settings,
                    lan_mode_override=not is_loopback_host(live_bind_host),
                )

    return BackupImportResponse(
        dry_run=result.dry_run,
        mode=result.mode,
        servers_added=result.servers_added,
        servers_updated=result.servers_updated,
        machines_added=result.machines_added,
        machines_updated=result.machines_updated,
        agents_added=result.agents_added,
        agents_updated=result.agents_updated,
        rules_applied=result.rules_applied,
        missing_secrets=result.missing_secrets,
    )


@router.get(
    "/sqlite",
    operation_id="download_sqlite_backup",
    responses={
        200: {
            "description": "Consistent online SQLite database backup",
            "content": {
                "application/x-sqlite3": {
                    "schema": {"type": "string", "format": "binary"}
                }
            },
        }
    },
)
async def download_sqlite_backup(
    request: Request,
    _principal: AdminAuthDep,
) -> FileResponse:
    """Create and stream a consistent online SQLite backup (`sqlite3.Connection.backup()`)."""
    env_config = get_env_config(request)
    backups_dir = env_config.data_dir / "backups"
    backups_dir.mkdir(parents=True, exist_ok=True)
    enforce_private_dir_mode(backups_dir)

    fd, raw_path = tempfile.mkstemp(prefix="backup-", suffix=".db", dir=str(backups_dir))
    os.close(fd)
    temp_path = Path(raw_path)
    os.chmod(temp_path, 0o600)

    try:
        await asyncio.to_thread(create_sqlite_backup, env_config.db_path, temp_path)
    except Exception as exc:
        _unlink_quietly(temp_path)
        raise ApiError(500, "INTERNAL_ERROR", "Failed to create SQLite backup") from exc

    filename = f"openresearchstudio-state-{_timestamp_slug()}.db"
    return FileResponse(
        path=temp_path,
        media_type="application/x-sqlite3",
        filename=filename,
        background=BackgroundTask(_unlink_quietly, temp_path),
    )


def _build_full_archive(data_dir: Path, db_path: Path, out_zip: Path) -> dict[str, int]:
    """Create a complete backup ZIP: online SQLite snapshot + projects + skills + journals + voice + keys."""
    skip_dirs = {".venv", "venv", "node_modules", "__pycache__", ".pytest_cache", ".ruff_cache"}
    with tempfile.NamedTemporaryFile(prefix="ors-state-", suffix=".db", delete=False, dir=str(out_zip.parent)) as tmp_db:
        tmp_db_path = Path(tmp_db.name)
    try:
        create_sqlite_backup(db_path, tmp_db_path)
        file_count = 0
        with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.write(tmp_db_path, arcname="state.db")
            file_count += 1
            for sub in ("projects", "custom_skills", "custom_journals", "voice_profile", "memory"):
                sdir = data_dir / sub
                if not sdir.exists():
                    continue
                for cur_root, dirnames, filenames in os.walk(sdir, followlinks=False):
                    dirnames[:] = sorted(d for d in dirnames if d not in skip_dirs)
                    for fn in sorted(filenames):
                        fp = Path(cur_root) / fn
                        if fp.is_symlink() or not fp.is_file():
                            continue
                        arc = fp.relative_to(data_dir).as_posix()
                        zf.write(fp, arcname=arc)
                        file_count += 1
            for key_name in ("attestation.key", "release_signing.key", "release_signing.pub", "secrets.enc", "master.key"):
                kp = data_dir / key_name
                if kp.is_file() and not kp.is_symlink():
                    zf.write(kp, arcname=key_name)
                    file_count += 1
        return {"files_archived": file_count, "bytes": out_zip.stat().st_size}
    finally:
        _unlink_quietly(tmp_db_path)


def _check_backup_file(path: Path) -> str | None:
    """Return why ``path`` cannot be restored, or None when it is an intact studio database."""
    try:
        conn = sqlite3.connect(f"{path.as_uri()}?mode=ro&immutable=1", uri=True)
        try:
            row = conn.execute("PRAGMA integrity_check").fetchone()
            if not row or str(row[0]).lower() != "ok":
                return "This database file is damaged."
            names = {str(r[0]) for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        finally:
            conn.close()
    except sqlite3.Error:
        return "This is not a database file."
    # An empty file is a valid SQLite database too, and restoring it would erase everything.
    if not {"projects", "app_settings", "schema_migrations"} <= names:
        return "This database does not come from OpenResearchStudio."
    return None


def _match_page_size(source: Path, db_path: Path) -> None:
    """Ensure ``source`` uses the same SQLite page_size as a WAL-mode ``db_path``."""
    dst = sqlite3.connect(f"{db_path.as_uri()}?mode=ro", uri=True)
    try:
        dst_ps = int(dst.execute("PRAGMA page_size").fetchone()[0])
    finally:
        dst.close()
    src = sqlite3.connect(str(source))
    try:
        src_ps = int(src.execute("PRAGMA page_size").fetchone()[0])
        if src_ps != dst_ps:
            src.execute("PRAGMA journal_mode=DELETE")
            src.execute(f"PRAGMA page_size={dst_ps}")
            src.execute("VACUUM")
    finally:
        src.close()


def _overwrite_live_database(source: Path, db_path: Path) -> None:
    """Replace the content of the open database page by page, through SQLite itself.

    Copying the file over it does nothing: SQLite puts the newer pages from the ``-wal`` file back.
    """
    _match_page_size(source, db_path)
    src = sqlite3.connect(str(source))
    dst = sqlite3.connect(str(db_path), timeout=0.25)
    deadline = time.monotonic() + _RESTORE_BUSY_DEADLINE_S

    def _progress(status: int, _remaining: int, _total: int) -> None:
        if status in (_SQLITE_BUSY, _SQLITE_LOCKED) and time.monotonic() >= deadline:
            raise _DatabaseBusyError("database is busy")

    try:
        src.backup(dst, pages=64, progress=_progress, sleep=0.05)
    except sqlite3.OperationalError as exc:
        msg = str(exc).lower()
        if "locked" in msg or "busy" in msg:
            raise _DatabaseBusyError("database is busy") from exc
        raise
    finally:
        dst.close()
        src.close()


def _write_bytes(path: Path, data: bytes, append: bool) -> None:
    mode = "ab" if append else "wb"
    with path.open(mode) as out:
        out.write(data)


@router.get("/full-archive", operation_id="download_full_archive_backup")
async def download_full_archive_backup(
    request: Request,
    _principal: AdminAuthDep,
) -> FileResponse:
    """Download a full Studio backup archive (SQLite + projects + custom skills/journals + voice + keys)."""
    env_config = get_env_config(request)
    backups_dir = env_config.data_dir / "backups"
    backups_dir.mkdir(parents=True, exist_ok=True)
    enforce_private_dir_mode(backups_dir)

    fd, raw_path = tempfile.mkstemp(prefix="ors-full-", suffix=".zip", dir=str(backups_dir))
    os.close(fd)
    temp_zip = Path(raw_path)
    os.chmod(temp_zip, 0o600)
    try:
        await asyncio.to_thread(_build_full_archive, env_config.data_dir, env_config.db_path, temp_zip)
    except Exception as exc:
        _unlink_quietly(temp_zip)
        logger.exception("backup.full_archive_failed", error=repr(exc))
        raise ApiError(
            500,
            "INTERNAL_ERROR",
            "Could not create the backup archive. Check disk space and permissions.",
        ) from exc

    filename = f"openresearchstudio-full-{_timestamp_slug()}.zip"
    return FileResponse(
        path=temp_zip,
        media_type="application/zip",
        filename=filename,
        background=BackgroundTask(_unlink_quietly, temp_zip),
    )


@router.post("/restore-sqlite", operation_id="restore_sqlite_backup")
async def restore_sqlite_backup(
    request: Request,
    _principal: AdminAuthDep,
    file: UploadFile = File(...),
) -> dict[str, object]:
    """Integrity-checked SQLite restore with timestamped `.bak` rollback copy."""
    env_config = get_env_config(request)
    backups_dir = env_config.data_dir / "backups"
    backups_dir.mkdir(parents=True, exist_ok=True)
    enforce_private_dir_mode(backups_dir)

    stage_dir = Path(tempfile.mkdtemp(prefix="ors-restore-", dir=str(backups_dir)))
    enforce_private_dir_mode(stage_dir)
    temp_db = stage_dir / "upload.db"
    try:
        total_bytes = 0
        append = False
        while True:
            chunk = await file.read(1024 * 1024)
            if not chunk:
                break
            total_bytes += len(chunk)
            if total_bytes > MAX_SQLITE_RESTORE_BYTES:
                raise ApiError(
                    413,
                    "PAYLOAD_TOO_LARGE",
                    f"Backup file exceeds maximum allowed size ({MAX_SQLITE_RESTORE_BYTES // (1024 * 1024)} MiB).",
                )
            await asyncio.to_thread(_write_bytes, temp_db, chunk, append)
            append = True
        if not append:
            await asyncio.to_thread(temp_db.touch)
        os.chmod(temp_db, 0o600)

        problem = await asyncio.to_thread(_check_backup_file, temp_db)
        if problem:
            raise ApiError(400, "INVALID_BACKUP", problem)

        try:
            await run_migrations(temp_db)
        except MigrationError as exc:
            logger.warning("backup.restore_migration_failed", error=repr(exc))
            raise ApiError(
                400,
                "INVALID_BACKUP",
                "Incompatible database schema in the uploaded backup.",
            ) from exc

        bak_path = backups_dir / f"pre-restore-{_timestamp_slug()}-{secrets.token_hex(3)}.db.bak"
        await asyncio.to_thread(create_sqlite_backup, env_config.db_path, bak_path)
        try:
            await asyncio.to_thread(_overwrite_live_database, temp_db, env_config.db_path)
        except _DatabaseBusyError as exc:
            raise ApiError(
                503,
                "DATABASE_BUSY",
                "The database is busy. Nothing was changed. Try again.",
            ) from exc
        except sqlite3.Error as exc:
            logger.exception("backup.restore_sqlite_failed", error=repr(exc))
            raise ApiError(
                500,
                "RESTORE_FAILED",
                "Could not restore the database backup. Ensure the file is a valid OpenResearchStudio backup.",
            ) from exc

        conn = get_db_conn(request)
        policy_engine = get_policy_engine(request)
        await policy_engine.reload(
            server_repo=UpstreamServerRepository(conn),
            machine_repo=MachineRepository(conn),
            agent_repo=AgentRepository(conn),
            token_repo=ClientTokenRepository(conn),
            rule_repo=AccessRuleRepository(conn),
        )
        sec_ref = get_security_policy_ref(request)
        if sec_ref is not None:
            if env_config.no_auth:
                sec_ref.policy = SecurityPolicy(
                    allowed_hosts=frozenset({"*"}),
                    allowed_origins=(),
                )
            else:
                updated_settings = await AppSettingsRepository(conn).get()
                live_bind_host = str(getattr(request.app.state, "bind_host", "127.0.0.1"))
                sec_ref.policy = SecurityPolicy.from_settings(
                    updated_settings,
                    lan_mode_override=not is_loopback_host(live_bind_host),
                )
        discovery_middleware = get_discovery_middleware(request)
        if discovery_middleware is not None and hasattr(discovery_middleware, "manager"):
            invalidate_all = getattr(discovery_middleware.manager, "invalidate_all", None)
            if callable(invalidate_all):
                invalidate_all()

        return {
            "restored": True,
            "rollback_backup": str(bak_path),
            "note": "Restart OpenResearchStudio server to reload restored DB connections cleanly.",
        }
    finally:
        shutil.rmtree(stage_dir, ignore_errors=True)


__all__ = ["BackupImportRequest", "BackupImportResponse", "router"]
