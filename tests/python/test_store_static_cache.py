from __future__ import annotations

import asyncio
import json
from pathlib import Path

from src.security.resource_version import read_store_resource_version
from src.security.static_cache import StaticAssetCacheMiddleware, is_hashed_build_asset

from homeos_shared.http_cache import etag_value_matches


def test_hashed_build_asset_detection() -> None:
    assert is_hashed_build_asset("/store-static/assets/index-a1b2c3d4.js")
    assert is_hashed_build_asset("/store-static/assets/SettingsView--SbKJ3Xb.css")
    assert not is_hashed_build_asset("/store-static/store.css")


def test_middleware_preloads_manifest_and_serves_immutable(tmp_path: Path) -> None:
    manifest = tmp_path / "resource-version.json"
    manifest.write_text(
        json.dumps(
            {"revision": "0123456789abcdef", "files": {"/store-static/store.css": "abcdef0123456789"}}
        ),
        encoding="utf-8",
    )
    version = read_store_resource_version(tmp_path)
    assert version is not None
    assert etag_value_matches('"etag"', '"etag"')

    async def app(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"text/css")]})
        await send({"type": "http.response.body", "body": b"body"})

    middleware = StaticAssetCacheMiddleware(app, shell_dir=tmp_path)
    manifest.unlink()

    sent: list[dict] = []

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "method": "GET",
        "path": "/store-static/store.css",
        "raw_path": b"/store-static/store.css",
        "query_string": b"v=abcdef0123456789",
        "headers": [],
        "scheme": "http",
        "server": ("test", 80),
    }
    asyncio.run(middleware(scope, receive, send))
    start = next(message for message in sent if message["type"] == "http.response.start")
    headers = {key.decode().lower(): value.decode() for key, value in start["headers"]}
    assert "immutable" in headers["cache-control"]
