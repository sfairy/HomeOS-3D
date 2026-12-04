#!/usr/bin/env python3
"""`TextGZipMiddleware` 的边界自检（上游 0.9.4 `text_compression.py`）。

覆盖点：q=0 拒绝、Range 跳过、低于阈值、非文本类型、已校验前缀判定、
`Vary` 去重、弱 ETag、流式分块、HEAD、条件请求 304、排除的媒体前缀。
"""

from __future__ import annotations

import asyncio
import gzip
import sys
import zlib
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from starlette.datastructures import Headers, MutableHeaders

from homeos.backend.src.platform.core.http.text_compression import (
    TextGZipMiddleware,
    _accepts_gzip,
    _content_length,
    _vary_encoding,
    _weak_validator,
)

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


def _scope(path: str, *, method: str = "GET", accept: str | None = "gzip", extra: list[tuple[bytes, bytes]] | None = None) -> dict[str, Any]:
    headers: list[tuple[bytes, bytes]] = []
    if accept is not None:
        headers.append((b"accept-encoding", accept.encode()))
    headers.extend(extra or [])
    return {"type": "http", "method": method, "path": path, "headers": headers}


def _app(
    body: bytes,
    *,
    content_type: str = "text/html; charset=utf-8",
    status: int = 200,
    content_length: bool = True,
    streaming: bool = False,
    extra_headers: list[tuple[bytes, bytes]] | None = None,
):
    async def app(scope: dict[str, Any], receive: Any, send: Any) -> None:
        headers = [(b"content-type", content_type.encode())]
        if content_length:
            headers.append((b"content-length", str(len(body)).encode()))
        headers.append((b"etag", b'"abc123"'))
        headers.extend(extra_headers or [])
        await send({"type": "http.response.start", "status": status, "headers": headers})
        if streaming:
            middle = len(body) // 2
            await send({"type": "http.response.body", "body": body[:middle], "more_body": True})
            await send({"type": "http.response.body", "body": body[middle:], "more_body": False})
        else:
            await send({"type": "http.response.body", "body": body})

    return app


async def _run_with_app(scope: dict[str, Any], app: Any, *, excluded: tuple[str, ...] = ()) -> list[dict[str, Any]]:
    middleware = TextGZipMiddleware(app, excluded_prefixes=excluded)
    sent: list[dict[str, Any]] = []

    async def send(message: dict[str, Any]) -> None:
        sent.append(message)

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": b"", "more_body": False}

    await middleware(scope, receive, send)
    return sent


def _headers(sent: list[dict[str, Any]]) -> dict[str, str]:
    start = next(item for item in sent if item["type"] == "http.response.start")
    return {key.decode().lower(): value.decode() for key, value in start["headers"]}


def _body(sent: list[dict[str, Any]]) -> bytes:
    return b"".join(item.get("body", b"") for item in sent if item["type"] == "http.response.body")


def main() -> None:
    big = ("const value = 1;\n" * 400).encode()

    # 1. 正常路径：压缩、Vary、弱 ETag、content-length 重算。
    scope = _scope("/bridge-static/app.js")
    sent = asyncio.run(_run_with_app(scope, _app(big)))
    headers = _headers(sent)
    check("gzip 压缩生效", headers.get("content-encoding") == "gzip")
    check("解压后字节一致", gzip.decompress(_body(sent)) == big)
    check("补 Vary", "accept-encoding" in headers.get("vary", "").lower())
    check("ETag 降弱", headers.get("etag") == 'W/"abc123"')
    check("content-length 为压缩后长度", int(headers.get("content-length", "0")) == len(_body(sent)))

    # 2. q=0 明确拒绝。
    check("q=0 不压缩", not _accepts_gzip(["gzip;q=0"]))
    sent = asyncio.run(_run_with_app(_scope("/bridge-static/app.js", accept="gzip;q=0"), _app(big)))
    check("q=0 透传", "content-encoding" not in _headers(sent))

    # 3. 多种编码 + q 值。
    check("q=0.5 接受", _accepts_gzip(["deflate, gzip;q=0.5"]))
    check("无 gzip 不接受", not _accepts_gzip(["br, deflate"]))

    # 4. Range 请求跳过。
    sent = asyncio.run(
        _run_with_app(_scope("/bridge-static/app.js", extra=[(b"range", b"bytes=0-10")]), _app(big))
    )
    check("Range 跳过压缩", "content-encoding" not in _headers(sent))

    # 5. 低于阈值。
    small = b"<html>ok</html>"
    sent = asyncio.run(_run_with_app(_scope("/bridge-static/small.html"), _app(small)))
    check("低于阈值不压缩", "content-encoding" not in _headers(sent))

    # 6. 非文本类型。
    sent = asyncio.run(
        _run_with_app(_scope("/bridge-static/model.glb"), _app(big, content_type="model/gltf-binary"))
    )
    check("二进制不压缩", "content-encoding" not in _headers(sent))

    # 7. 未校验前缀且类型不可判（octet-stream）不压。
    sent = asyncio.run(
        _run_with_app(_scope("/api/v1/other/data"), _app(big, content_type="application/octet-stream"))
    )
    check("未校验前缀不压缩", "content-encoding" not in _headers(sent))

    # 8. 已校验前缀 + 后缀补判（content-type 为二进制也能压）。
    sent = asyncio.run(
        _run_with_app(
            _scope("/bridge-static/chunk.js"),
            _app(big, content_type="application/octet-stream"),
        )
    )
    check("已校验前缀按后缀压缩", _headers(sent).get("content-encoding") == "gzip")

    # 9. 排除的媒体前缀。
    sent = asyncio.run(
        _run_with_app(_scope("/api/camera_proxy_stream/camera.x"), _app(big), excluded=("/api/camera_proxy_stream/",))
    )
    check("媒体前缀不压缩", "content-encoding" not in _headers(sent))

    # 10. 流式压缩（无 content-length）。
    sent = asyncio.run(
        _run_with_app(_scope("/bridge-static/stream.js"), _app(big, content_length=False, streaming=True))
    )
    check("流式 gzip 压缩", _headers(sent).get("content-encoding") == "gzip")
    check("流式解压一致", zlib.decompress(_body(sent), 16 + zlib.MAX_WBITS) == big)

    # 11. HEAD 不发 body、不改编码。
    sent = asyncio.run(_run_with_app(_scope("/bridge-static/app.js", method="HEAD"), _app(big)))
    check("HEAD 不压缩", "content-encoding" not in _headers(sent))

    # 12. 条件请求命中弱 ETag → 304，且内层继续推的 body 必须被丢弃。
    #     回归点：304 没有 Content-Length，若把 FileResponse 后续的 body 块转发出去，
    #     uvicorn 会抛 "Response content longer than Content-Length"（GET /sw.js）。
    sent = asyncio.run(
        _run_with_app(
            _scope("/bridge-static/app.js", extra=[(b"if-none-match", b'W/"abc123"')]),
            _app(big, streaming=True),
        )
    )
    start = next(item for item in sent if item["type"] == "http.response.start")
    check("条件命中 304", start["status"] == 304)
    bodies = [item for item in sent if item["type"] == "http.response.body"]
    check("304 不转发内层 body", all(not item.get("body") for item in bodies), repr(_body(sent)[:40]))
    check("304 以空 body 收尾", bool(bodies) and bodies[-1].get("more_body") is False)

    # 13. Vary 去重。
    headers_obj = MutableHeaders(raw=[(b"vary", b"Accept-Encoding")])
    _vary_encoding(headers_obj)
    check("Vary 不重复", headers_obj.getlist("vary") == ["Accept-Encoding"])

    # 14. 弱 ETag 幂等。
    headers_obj = MutableHeaders(raw=[(b"etag", b'W/"x"')])
    _weak_validator(headers_obj)
    check("弱 ETag 幂等", headers_obj["etag"] == 'W/"x"')

    # 15. content-length 解析。
    check("content-length 非法为 None", _content_length(Headers(raw=[(b"content-length", b"x")])) is None)
    check("content-length 负数为 None", _content_length(Headers(raw=[(b"content-length", b"-1")])) is None)

    # 16. no-transform 跳过。
    sent = asyncio.run(
        _run_with_app(_scope("/bridge-static/app.js"), _app(big, extra_headers=[(b"cache-control", b"no-transform")]))
    )
    check("no-transform 跳过", "content-encoding" not in _headers(sent))

    print(f"文本 gzip 自检通过：{len(CHECKS)} 项")


if __name__ == "__main__":
    main()
