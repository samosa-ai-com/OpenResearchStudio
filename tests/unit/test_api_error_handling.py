"""Tests for global API exception handlers, validation humanization, and error helpers."""

from __future__ import annotations

import sqlite3

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel, Field

from openresearchstudio.api.errors import (
    clean_key_error,
    register_api_exception_handlers,
    safe_json_loads,
)
from openresearchstudio.studio.path_security import PathAccessError
from openresearchstudio.studio.workspace_links import PhiLinkBlockedError
from openresearchstudio.vault.base import VaultError


class _SamplePayload(BaseModel):
    name: str = Field(min_length=2)
    port: int = Field(ge=1, le=65535)


def _make_app() -> FastAPI:
    app = FastAPI()
    register_api_exception_handlers(app)

    @app.post("/sample")
    async def _sample(payload: _SamplePayload) -> dict[str, object]:
        return payload.model_dump()

    @app.get("/db-locked")
    async def _db_locked() -> None:
        raise sqlite3.OperationalError("database is locked")

    @app.get("/db-unique")
    async def _db_unique() -> None:
        raise sqlite3.IntegrityError("UNIQUE constraint failed: machines.slug")

    @app.get("/db-fk")
    async def _db_fk() -> None:
        raise sqlite3.IntegrityError("FOREIGN KEY constraint failed")

    @app.get("/path-denied")
    async def _path_denied() -> None:
        raise PathAccessError("/secret/internal/path")

    @app.get("/phi-blocked")
    async def _phi_blocked() -> None:
        raise PhiLinkBlockedError("Cannot link restricted PHI folder.")

    @app.get("/vault-internal")
    async def _vault_internal() -> None:
        raise VaultError("secret raw keyring traceback detail")

    return app


def test_clean_key_error_strips_repr_quotes() -> None:
    assert clean_key_error(KeyError("Project not found: 'demo'")) == "Project not found: 'demo'"
    assert clean_key_error(KeyError()) == "Resource not found"
    assert clean_key_error(KeyError(""), fallback="Missing") == "Missing"


def test_safe_json_loads_handles_corrupt_values() -> None:
    assert safe_json_loads('{"a": 1}', {}) == {"a": 1}
    assert safe_json_loads("{bad json", []) == []
    assert safe_json_loads(None, {"default": True}) == {"default": True}
    assert safe_json_loads("", []) == []
    assert safe_json_loads(123, {}) == {}


def test_validation_error_is_humanized_with_field_map() -> None:
    client = TestClient(_make_app())
    r_single = client.post("/sample", json={"name": "a", "port": 8080})
    assert r_single.status_code == 422
    err = r_single.json()["error"]
    assert err["code"] == "UNPROCESSABLE_ENTITY"
    assert err["message"] == "Invalid 'name': must be at least 2 characters"
    assert err["details"]["field_map"]["name"] == "must be at least 2 characters"
    assert err["details"]["fields"][0]["field"] == "name"

    r_multi = client.post("/sample", json={"port": "nope"})
    assert r_multi.status_code == 422
    err2 = r_multi.json()["error"]
    assert "2 fields need attention:" in err2["message"]
    assert err2["details"]["field_map"]["name"] == "is required"
    assert err2["details"]["field_map"]["port"] == "must be a whole number"


def test_global_sqlite_path_phi_and_vault_handlers() -> None:
    client = TestClient(_make_app(), raise_server_exceptions=False)

    r_locked = client.get("/db-locked")
    assert r_locked.status_code == 503
    assert r_locked.headers["retry-after"] == "1"
    assert r_locked.json()["error"]["code"] == "DATABASE_BUSY"

    r_uniq = client.get("/db-unique")
    assert r_uniq.status_code == 409
    assert r_uniq.json()["error"]["code"] == "CONFLICT"
    assert "machines.slug" not in r_uniq.json()["error"]["message"]

    r_fk = client.get("/db-fk")
    assert r_fk.status_code == 409
    assert "referenced record" in r_fk.json()["error"]["message"].lower()

    r_path = client.get("/path-denied")
    assert r_path.status_code == 403
    assert "/secret/internal/path" not in r_path.json()["error"]["message"]

    r_phi = client.get("/phi-blocked")
    assert r_phi.status_code == 403
    assert r_phi.json()["error"]["code"] == "PHI_BLOCKED"

    r_vault = client.get("/vault-internal")
    assert r_vault.status_code == 500
    assert "keyring traceback" not in r_vault.json()["error"]["message"]
