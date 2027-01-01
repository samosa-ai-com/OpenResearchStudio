"""The "can delete things" hint reaches the pages, whichever version saved the catalog."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from mcp.types import ToolAnnotations

from openresearchstudio.app import create_gateway_app
from openresearchstudio.config import EnvConfig
from openresearchstudio.db.repositories import (
    CatalogRepository,
    MachineRepository,
    UpstreamServerRepository,
    UpstreamTransport,
)
from openresearchstudio.engine.tool_hints import dump_hints, load_hints


def test_hints_are_saved_as_the_protocol_spells_them() -> None:
    raw = dump_hints(ToolAnnotations(destructive_hint=True, title="Delete it"))
    assert raw is not None
    assert json.loads(raw) == {"destructiveHint": True, "title": "Delete it"}
    assert dump_hints(None) is None


def test_hints_saved_in_either_spelling_read_the_same() -> None:
    expected = {"destructiveHint": True, "readOnlyHint": False}
    assert load_hints('{"destructive_hint": true, "read_only_hint": false}') == expected
    assert load_hints('{"destructiveHint": true, "readOnlyHint": false}') == expected
    for empty in (None, "", "not json", "[1]"):
        assert load_hints(empty) is None


@pytest.mark.asyncio
async def test_catalog_and_rules_warn_about_a_destructive_tool(tmp_path: Path) -> None:
    app = create_gateway_app(
        config=EnvConfig(
            data_dir=tmp_path,
            master_key_file=tmp_path / "master.key",
            env_file=tmp_path / ".env",
            host="127.0.0.1",
            port=8790,
            no_auth=True,
        )
    )
    async with app.router.lifespan_context(app):
        conn = app.state.db_conn
        server = await UpstreamServerRepository(conn).create(
            slug="files",
            display_name="Files",
            transport=UpstreamTransport.STDIO,
            command="true",
        )
        await CatalogRepository(conn).upsert_tools(
            server.id,
            [
                {
                    "original_name": "wipe",
                    "exposed_name": "files__wipe",
                    "annotations_json": '{"destructive_hint": true}',
                }
            ],
        )
        machine = await MachineRepository(conn).create(slug="laptop", display_name="Laptop")
        transport = httpx.ASGITransport(app=app, client=("127.0.0.1", 12345))
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            tools = (await client.get("/api/v1/tools")).json()["items"]
            assert tools[0]["annotations"] == {"destructiveHint": True}
            matrix = (
                await client.get(
                    f"/api/v1/rules/matrix?scope_type=machine&scope_id={machine.id}"
                )
            ).json()
            files = next(s for s in matrix["servers"] if s["server_slug"] == "files")
            assert files["tools"][0]["destructive_hint"] is True
