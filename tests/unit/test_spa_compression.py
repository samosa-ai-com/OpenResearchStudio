"""Built UI files are compressed for clients that accept it (`openresearchstudio/http/spa.py`)."""

from __future__ import annotations

from pathlib import Path

import pytest
from starlette.testclient import TestClient

from openresearchstudio.http.spa import create_spa_app

SCRIPT = "export const greeting = 'hello';\n" * 200


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    assets = tmp_path / "assets"
    assets.mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>Studio</title>" + " " * 2000)
    (assets / "app.js").write_bytes(SCRIPT.encode())
    (assets / "tiny.js").write_text("1;")
    (assets / "logo.png").write_bytes(b"\x89PNG" + b"\0" * 4000)
    return TestClient(create_spa_app(tmp_path))


def test_script_is_compressed_and_unchanged(client: TestClient) -> None:
    response = client.get("/assets/app.js", headers={"Accept-Encoding": "gzip, br"})
    assert response.headers["content-encoding"] == "gzip"
    assert int(response.headers["content-length"]) < len(SCRIPT) / 5
    assert response.headers["content-type"].startswith("text/javascript")
    assert response.headers["etag"].endswith('-gzip"')
    assert response.headers["vary"] == "Accept-Encoding"
    assert "immutable" in response.headers["cache-control"]
    assert response.text == SCRIPT


@pytest.mark.parametrize("accept", ["identity", "gzip;q=0", "gzip;q=0.0000", "gzip;\tq=0", "gzip;level=1;q=0", "br"])
def test_plain_for_clients_that_do_not_accept_gzip(client: TestClient, accept: str) -> None:
    response = client.get("/assets/app.js", headers={"Accept-Encoding": accept})
    assert "content-encoding" not in response.headers
    assert response.text == SCRIPT


@pytest.mark.parametrize("path", ["/assets/tiny.js", "/assets/logo.png"])
def test_small_files_and_images_stay_as_they_are(client: TestClient, path: str) -> None:
    response = client.get(path, headers={"Accept-Encoding": "gzip"})
    assert response.status_code == 200
    assert "content-encoding" not in response.headers


def test_a_range_is_served_from_the_plain_file(client: TestClient) -> None:
    response = client.get(
        "/assets/app.js", headers={"Accept-Encoding": "gzip", "Range": "bytes=0-5"}
    )
    assert response.status_code == 206
    assert response.text == SCRIPT[:6]


def test_page_addresses_get_the_compressed_start_page(client: TestClient) -> None:
    response = client.get("/projects/demo/files", headers={"Accept-Encoding": "gzip"})
    assert response.headers["content-encoding"] == "gzip"
    assert response.headers["content-type"].startswith("text/html")
    assert "no-store" in response.headers["cache-control"]
    assert "<title>Studio</title>" in response.text


def test_a_rebuilt_file_is_not_served_from_memory(client: TestClient, tmp_path: Path) -> None:
    client.get("/assets/app.js", headers={"Accept-Encoding": "gzip"})
    (tmp_path / "assets" / "app.js").write_bytes((SCRIPT + "// rebuilt").encode())
    response = client.get("/assets/app.js", headers={"Accept-Encoding": "gzip"})
    assert response.text.endswith("// rebuilt")


def test_head_has_no_body(client: TestClient) -> None:
    response = client.head("/assets/app.js", headers={"Accept-Encoding": "gzip"})
    assert response.status_code == 200
    assert response.content == b""


def test_missing_asset_returns_404_with_no_store(client: TestClient) -> None:
    response = client.get("/assets/old-chunk.js")
    assert response.status_code == 404
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["error"]["code"] == "NOT_FOUND"


def test_mjs_asset_served_as_javascript(client: TestClient, tmp_path: Path) -> None:
    (tmp_path / "assets" / "worker.mjs").write_bytes(SCRIPT.encode())
    response = client.get("/assets/worker.mjs", headers={"Accept-Encoding": "gzip"})
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/javascript")
    assert response.headers["content-encoding"] == "gzip"
    assert response.text == SCRIPT


def test_pwa_manifest_and_icons_served_with_correct_mime(client: TestClient, tmp_path: Path) -> None:
    (tmp_path / "manifest.webmanifest").write_text('{"name":"OpenResearchStudio"}')
    png_bytes = b"\x89PNG\r\n\x1a\n" + b"\0" * 64
    (tmp_path / "icon-192.png").write_bytes(png_bytes)

    manifest_resp = client.get("/manifest.webmanifest")
    assert manifest_resp.status_code == 200
    assert "json" in manifest_resp.headers["content-type"]
    assert manifest_resp.json()["name"] == "OpenResearchStudio"

    icon_resp = client.get("/icon-192.png")
    assert icon_resp.status_code == 200
    assert icon_resp.headers["content-type"] == "image/png"
    assert icon_resp.content == png_bytes
