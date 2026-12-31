"""Restoring a database backup must really bring the old state back, also while the studio runs."""

from __future__ import annotations

import sqlite3
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import pytest

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig

RESTORE = "/api/v1/backup/restore-sqlite"


@asynccontextmanager
async def _studio(tmp_path: Path) -> AsyncIterator[httpx.AsyncClient]:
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
            yield c


async def _add_project(client: httpx.AsyncClient, name: str) -> None:
    res = await client.post("/api/v1/studio/projects", json={"name": name, "idea": "made up"})
    assert res.status_code == 201, res.text


def _names(db: Path) -> set[str]:
    with sqlite3.connect(db) as conn:
        return {str(r[0]) for r in conn.execute("SELECT name FROM projects")}


@pytest.mark.asyncio
async def test_restore_brings_back_the_state_of_the_backup(tmp_path: Path) -> None:
    async with _studio(tmp_path) as client:
        await _add_project(client, "Before the backup")
        backup = (await client.get("/api/v1/backup/sqlite")).content
        await _add_project(client, "After the backup")

        res = await client.post(RESTORE, files={"file": ("backup.db", backup)})

        assert res.status_code == 200, res.text
        assert _names(tmp_path / "data" / "state.db") == {"Before the backup"}
        # The state that was replaced is kept, so a wrong choice can be undone.
        assert _names(Path(res.json()["rollback_backup"])) == {"Before the backup", "After the backup"}


@pytest.mark.asyncio
async def test_files_that_are_not_a_studio_backup_change_nothing(tmp_path: Path) -> None:
    async with _studio(tmp_path) as client:
        await _add_project(client, "Still here")
        foreign = tmp_path / "foreign.db"
        with sqlite3.connect(foreign) as conn:
            conn.execute("CREATE TABLE recipes (name TEXT)")
        for content, message in (
            (b"", "does not come from OpenResearchStudio"),
            (foreign.read_bytes(), "does not come from OpenResearchStudio"),
            (b"no database at all" * 100, "not a database file"),
        ):
            res = await client.post(RESTORE, files={"file": ("backup.db", content)})
            assert res.status_code == 400
            assert message in res.json()["error"]["message"]
        assert _names(tmp_path / "data" / "state.db") == {"Still here"}
