"""embed 规则生成物 —— 不要手改。

真源：``ops/contracts/embed-rules.json``
生成：``node ops/scripts/sync/sync-embed-rules.mjs``（``--check`` 用于门禁）

TS 侧同一份生成物见 ``packages/shared/src/domain/embed/rules.ts``。
"""

from __future__ import annotations

HOMEOS_FRONTEND_RESOURCE_PREFIXES: tuple[str, ...] = (
    "/static/assets/",
    "/assets/",
    "/backgrounds/",
    "/sounds/",
    "/logo/",
)

HOMEOS_FRONTEND_ROOT_FILES: frozenset[str] = frozenset(
    {
        "/manifest.json",
        "/sw.js",
    }
)

STATIC_MIME: dict[str, str] = {
    ".js": "application/javascript",
    ".mjs": "application/javascript",
    ".cjs": "application/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".wasm": "application/wasm",
    ".map": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".mp3": "audio/mpeg",
}

STATIC_RESOURCE_EXTENSIONS: frozenset[str] = frozenset(STATIC_MIME)

EMBED_PROXY_STRIP_RESPONSE_HEADERS: frozenset[str] = frozenset(
    {
        "x-frame-options",
        "content-security-policy",
        "content-security-policy-report-only",
        "referrer-policy",
        "transfer-encoding",
        "connection",
        "content-encoding",
        "content-length",
    }
)

EMBED_PROXY_SKIP_REQUEST_HEADERS: frozenset[str] = frozenset(
    {
        "host",
        "connection",
        "content-length",
        "content-encoding",
        "transfer-encoding",
        "accept-encoding",
        "x-forwarded-for",
        "x-forwarded-proto",
        "x-forwarded-host",
        "x-forwarded-port",
        "x-forwarded-server",
        "forwarded",
        "x-real-ip",
    }
)

EMBED_STATIC_ASSET_EXT = "js|mjs|cjs|css|json|wasm|map|woff2?|ttf|otf|eot|png|jpe?g|svg|gif|webp|avif|ico|mp3|mp4|webm|ogg"

__all__ = [
    "EMBED_PROXY_SKIP_REQUEST_HEADERS",
    "EMBED_PROXY_STRIP_RESPONSE_HEADERS",
    "EMBED_STATIC_ASSET_EXT",
    "HOMEOS_FRONTEND_RESOURCE_PREFIXES",
    "HOMEOS_FRONTEND_ROOT_FILES",
    "STATIC_MIME",
    "STATIC_RESOURCE_EXTENSIONS",
]
