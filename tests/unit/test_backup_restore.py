"""Restoring a database backup must really bring the old state back, also while the studio runs."""

from __future__ import annotations

import sqlite3
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, closing
from pathlib import Path
from typing import Any

import httpx
import pytest

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig

RESTORE = "/api/v1/backup/restore-sqlite"


@asynccontextmanager
async def _studio(tmp_path: Path) -> AsyncIterator[tuple[Any, httpx.AsyncClient]]:
    data = tmp_path / "data"
    app = create_gateway_app(
        config=EnvConfig(
            data_dir=data,
            master_key_file=data / "master.key",
            env_file=data / ".env",
            host="127.0.0.1",
            port=8790,
            no_auth=True,
        )
    )
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8790") as c:
            yield app, c


async def _add_project(client: httpx.AsyncClient, name: str) -> None:
    res = await client.post("/api/v1/studio/projects", json={"name": name, "idea": "made up"})
    assert res.status_code == 201, res.text


def _names(db: Path) -> set[str]:
    with closing(sqlite3.connect(db)) as conn:
        return {str(r[0]) for r in conn.execute("SELECT name FROM projects")}


@pytest.mark.asyncio
async def test_restore_brings_back_the_state_of_the_backup(tmp_path: Path) -> None:
    async with _studio(tmp_path) as (_app, client):
        await _add_project(client, "Before the backup")
        backup = (await client.get("/api/v1/backup/sqlite")).content
        await _add_project(client, "After the backup")

        res = await client.post(RESTORE, files={"file": ("backup.db", backup)})

        assert res.status_code == 200, res.text
        assert _names(tmp_path / "data" / "state.db") == {"Before the backup"}
        # The state that was replaced is kept, so a wrong choice can be undone.
        assert _names(Path(res.json()["rollback_backup"])) == {"Before the backup", "After the backup"}
        # Live queries against the open connection see the restored state immediately.
        live = await client.get("/api/v1/studio/projects")
        assert live.status_code == 200
        assert {p["name"] for p in live.json()["projects"]} == {"Before the backup"}


@pytest.mark.asyncio
async def test_restore_reloads_policy_engine_in_memory(tmp_path: Path) -> None:
    async with _studio(tmp_path) as (app, client):
        m1 = await client.post("/api/v1/machines", json={"slug": "before-m", "display_name": "Before"})
        assert m1.status_code == 201, m1.text
        backup = (await client.get("/api/v1/backup/sqlite")).content
        m2 = await client.post("/api/v1/machines", json={"slug": "after-m", "display_name": "After"})
        assert m2.status_code == 201, m2.text

        assert "after-m" in {m.slug for m in app.state.policy_engine.snapshot.machines.values()}
        res = await client.post(RESTORE, files={"file": ("backup.db", backup)})
        assert res.status_code == 200, res.text
        slugs = {m.slug for m in app.state.policy_engine.snapshot.machines.values()}
        assert "before-m" in slugs
        assert "after-m" not in slugs


@pytest.mark.asyncio
async def test_restore_rejects_missing_or_future_schema_migrations(tmp_path: Path) -> None:
    async with _studio(tmp_path) as (_app, client):
        await _add_project(client, "Stay put")
        # Valid studio backup tables, but missing schema_migrations
        no_mig = tmp_path / "no_mig.db"
        with closing(sqlite3.connect(no_mig)) as conn:
            conn.execute("CREATE TABLE projects (id TEXT)")
            conn.execute("CREATE TABLE app_settings (id INTEGER)")
            conn.commit()
        res = await client.post(RESTORE, files={"file": ("no_mig.db", no_mig.read_bytes())})
        assert res.status_code == 400
        assert "does not come from OpenResearchStudio" in res.json()["error"]["message"]

        # Valid backup with an unknown future migration version
        backup = (await client.get("/api/v1/backup/sqlite")).content
        future = tmp_path / "future.db"
        future.write_bytes(backup)
        with closing(sqlite3.connect(future)) as conn:
            conn.execute(
                "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (999, '999_future.sql', 'abc', '2027-01-01T00:00:00Z')"
            )
            conn.commit()
        res2 = await client.post(RESTORE, files={"file": ("future.db", future.read_bytes())})
        assert res2.status_code == 400
        assert "Incompatible database schema" in res2.json()["error"]["message"]
        assert _names(tmp_path / "data" / "state.db") == {"Stay put"}


@pytest.mark.asyncio
async def test_restore_returns_503_when_database_is_locked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from openresearchstudio.api.routers import backup as backup_router

    monkeypatch.setattr(backup_router, "_RESTORE_BUSY_DEADLINE_S", 0.15)
    async with _studio(tmp_path) as (_app, client):
        await _add_project(client, "Locked")
        backup = (await client.get("/api/v1/backup/sqlite")).content
        db_path = tmp_path / "data" / "state.db"
        with closing(sqlite3.connect(db_path, isolation_level=None)) as locker:
            locker.execute("BEGIN IMMEDIATE")
            try:
                res = await client.post(RESTORE, files={"file": ("backup.db", backup)})
            finally:
                locker.execute("ROLLBACK")
        assert res.status_code == 503, res.text
        assert res.json()["error"]["code"] == "DATABASE_BUSY"


@pytest.mark.asyncio
async def test_files_that_are_not_a_studio_backup_change_nothing(tmp_path: Path) -> None:
    async with _studio(tmp_path) as (_app, client):
        await _add_project(client, "Still here")
        foreign = tmp_path / "foreign.db"
        with closing(sqlite3.connect(foreign)) as conn:
            conn.execute("CREATE TABLE recipes (name TEXT)")
            conn.commit()
        for content, message in (
            (b"", "does not come from OpenResearchStudio"),
            (foreign.read_bytes(), "does not come from OpenResearchStudio"),
            (b"no database at all" * 100, "not a database file"),
        ):
            res = await client.post(RESTORE, files={"file": ("backup.db", content)})
            assert res.status_code == 400
            assert message in res.json()["error"]["message"]
        assert _names(tmp_path / "data" / "state.db") == {"Still here"}
