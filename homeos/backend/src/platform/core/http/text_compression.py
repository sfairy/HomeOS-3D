"""对「有限大小的文本响应」协商 gzip（对齐上游 0.9.4 ``text_compression.py``）。

## 为什么不用 Starlette 的 ``GZipMiddleware``

Starlette 的实现按 ``Content-Type`` 的粗粒度排除表判断，且对**已鉴权/已改写**的响应一视同仁。
本仓库的静态文本（HTML / JS / CSS / JSON / SVG）有两条额外约束：

1. **只压缩「校验过」的文本前缀**。``/bridge-static/``、``/assets/builtin/``、
   ``/api/v1/modules/``、``/api/v1/ui-packs/`` 都经过完整性/授权校验，压缩后仍可安全下发；
   其余路径即使 ``Content-Type`` 像文本，也可能承载流式或媒体内容，一律不碰。
2. **必须补 ``Vary: Accept-Encoding`` 并把 ETag 降为弱校验**。同一 URL 会因为客户端是否
   支持 gzip 返回两种字节，缓存键必须带上 ``Accept-Encoding``；强 ETag 在压缩后不再成立，
   降为 ``W/`` 后浏览器才愿意复用（并且下一次条件请求要能被正确判成 304）。

## 压缩策略

- ``GET`` / ``HEAD``、非 ``Range`` 请求；
- 已知 ``Content-Length`` 且 ``>= 1024``：缓冲整个 body，在线程里一次性 ``gzip.compress``
  （``mtime=0`` 保证同内容产出一致），压缩后更大则退回原始字节；
- 未知长度（chunked）：``zlib.compressobj(level, DEFLATED, 16 + MAX_WBITS)`` 流式压缩，
  每个 chunk 立即下发，不缓冲；
- 已带 ``Content-Encoding`` / ``Content-Range`` / ``Content-Disposition``、
  ``Cache-Control: no-transform``、非 2xx 一律透传。
"""

from __future__ import annotations

import asyncio
import gzip
import zlib
from typing import Any

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

#: 可压缩的 ``Content-Type``（去参数后比对）。
_TEXT_TYPES = frozenset(
    {
        "text/css",
        "text/html",
        "image/svg+xml",
        "text/javascript",
        "application/json",
        "application/javascript",
    }
)

#: 仅在这些**已校验前缀**下，才用后缀补判文本类型（避免任意路径都走压缩）。
_VALIDATED_TEXT_PREFIXES = (
    "/bridge-static/",
    "/assets/builtin/",
    "/api/v1/modules/",
    "/api/v1/ui-packs/",
)
_TEXT_SUFFIXES = (".html", ".css", ".js", ".json", ".svg")

#: 低于该字节数不压缩（压缩头 + 协商成本大于收益）。
_MINIMUM_SIZE = 1024

#: gzip 压缩级别。6 是 zlib 默认值，对 JS/CSS/JSON 已接近最优。
_LEVEL = 6


def _accepts_gzip(values: list[str]) -> bool:
    """解析 ``Accept-Encoding``，按 q 值判断是否接受 gzip。

    与 ``gzip`` 声明同时出现 ``q=0`` 表示明确拒绝；缺省 ``q`` 视为 1。
    """
    for value in values:
        for encoding in value.split(","):
            name, *parameters = encoding.split(";")
            if name.strip().lower() != "gzip":
                continue
            quality = "1"
            for parameter in parameters:
                key, separator, token = parameter.partition("=")
                if not separator:
                    continue
                if key.strip().lower() != "q":
                    continue
                quality = token.strip()
            try:
                if 0 < float(quality) <= 1:
                    return True
            except ValueError:
                continue
    return False


def _vary_encoding(headers: MutableHeaders) -> None:
    """补 ``Vary: Accept-Encoding``（已存在或为 ``*`` 时不重复、不覆盖）。"""
    values = {item.strip().lower() for field in headers.getlist("vary") for item in field.split(",")}
    if "accept-encoding" not in values and "*" not in values:
        headers["vary"] = ", ".join([*headers.getlist("vary"), "Accept-Encoding"])


def _weak_validator(headers: MutableHeaders) -> None:
    """压缩后原始强 ETag 不再成立，降为弱校验（已弱则保持）。"""
    etag = headers.get("etag")
    if etag and not etag.startswith("W/"):
        headers["etag"] = "W/" + etag


def _gzip_headers(headers: MutableHeaders, length: int | None) -> None:
    _weak_validator(headers)
    headers["content-encoding"] = "gzip"
    if "content-length" in headers:
        del headers["content-length"]
    if length is not None:
        headers["content-length"] = str(length)


def _content_length(headers: Headers) -> int | None:
    raw = headers.get("content-length")
    if not raw:
        return None
    try:
        value = int(raw)
    except ValueError:
        return None
    return value if value >= 0 else None


class TextGZipMiddleware:
    """在授权与改写之后，对有限文本响应协商 gzip。

    ``excluded_prefixes`` 是长连接媒体前缀（MJPEG / HLS / 摄像头代理）：
    这些响应是流式的，压缩会缓冲首帧，表现为 ``<img>`` 的 ``naturalWidth`` 长期为 0。
    """

    def __init__(self, app: ASGIApp, *, excluded_prefixes: tuple[str, ...] = ()) -> None:
        self.app = app
        self.excluded_prefixes = excluded_prefixes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("method") not in ("GET", "HEAD"):
            await self.app(scope, receive, send)
            return
        request_headers = Headers(scope=scope)
        if request_headers.get("range") or not _accepts_gzip(request_headers.getlist("accept-encoding")):
            await self.app(scope, receive, send)
            return

        # 状态在 send_response 的各阶段之间传递：
        # - ``start_message``：已受理、但 body 还没决定怎么发的响应头；
        # - ``streaming``：未知长度，走流式压缩；
        # - ``buffered``：已知长度且够大，等 body 收完再一次性压；
        # - ``short_circuited``：条件请求命中，本层已直接写出 304。内层（例如
        #   ``FileResponse``）并不知道响应已经结束，仍会继续读文件并推 body；这些帧
        #   必须丢弃，否则 304 没有 Content-Length，uvicorn 会在第一个 body 块上抛
        #   ``Response content longer than Content-Length``（GET /sw.js 的现场）。
        start_message: Message | None = None
        compressor: Any = None
        streaming = False
        short_circuited = False
        buffered = bytearray()

        async def send_response(message: Message) -> None:
            nonlocal start_message, compressor, streaming, short_circuited
            if message["type"] == "http.response.start":
                path = scope.get("path") or ""
                headers = MutableHeaders(scope=message)
                directives = {part.strip().lower() for part in (headers.get("cache-control") or "").split(",")}
                status = message["status"]
                media_type = (headers.get("content-type") or "").partition(";")[0].strip().lower()
                if (
                    status < 200
                    or status >= 300
                    or "no-transform" in directives
                    or headers.get("content-encoding")
                    or headers.get("content-range")
                    or headers.get("content-disposition")
                    or any(path.startswith(prefix) for prefix in self.excluded_prefixes)
                    or not (
                        media_type in _TEXT_TYPES
                        or (
                            path.endswith(_TEXT_SUFFIXES)
                            and any(path.startswith(prefix) for prefix in _VALIDATED_TEXT_PREFIXES)
                        )
                    )
                ):
                    await send(message)
                    return

                etag = headers.get("etag")
                if status == 200 and etag:
                    conditional = [
                        part.strip()
                        for field in request_headers.getlist("if-none-match")
                        for part in field.split(",")
                    ]
                    # 上一轮 gzip 响应给的是 W/<etag>；命中即 304，不必重新压一遍。
                    if any(part in ("W/" + etag, etag) for part in conditional):
                        not_modified = {**message, "status": 304}
                        expired = MutableHeaders(scope=not_modified)
                        for name in ("content-type", "content-length", "content-encoding"):
                            if name in expired:
                                del expired[name]
                        _vary_encoding(expired)
                        short_circuited = True
                        await send(not_modified)
                        # 304 也必须用一帧空 body 收尾：uvicorn 只有在收到
                        # ``http.response.body`` 且 ``more_body=False`` 时才认为响应完成，
                        # 否则会记 "ASGI callable returned without completing response"。
                        await send({"type": "http.response.body", "body": b"", "more_body": False})
                        return

                _vary_encoding(headers)
                if scope.get("method") == "HEAD":
                    await send(message)
                    return
                length = _content_length(Headers(raw=headers.raw))
                if length is not None and length < _MINIMUM_SIZE:
                    await send(message)
                    return
                start_message = message
                if length is None:
                    streaming = True
                    compressor = zlib.compressobj(_LEVEL, zlib.DEFLATED, 16 + zlib.MAX_WBITS)
                    _gzip_headers(headers, None)
                    await send(message)
                return

            if short_circuited:
                # 304 已经完整写出；内层后续的 body 帧一律丢弃（见 short_circuited 说明）。
                return

            if message["type"] != "http.response.body" or start_message is None:
                await send(message)
                return

            body = message.get("body", b"") or b""
            more = bool(message.get("more_body", False))
            if streaming:
                encoded = compressor.compress(body)
                if not more:
                    encoded += compressor.flush()
                await send({**message, "body": encoded, "more_body": more})
                return

            buffered.extend(body)
            if more:
                return

            headers = MutableHeaders(scope=start_message)
            payload = bytes(buffered)
            zipped = await asyncio.to_thread(gzip.compress, payload, compresslevel=_LEVEL, mtime=0)
            if len(zipped) < len(payload):
                _gzip_headers(headers, len(zipped))
                await send(start_message)
                await send({"type": "http.response.body", "body": zipped, "more_body": False})
            else:
                headers["content-length"] = str(len(payload))
                await send(start_message)
                await send({"type": "http.response.body", "body": payload, "more_body": False})

        await self.app(scope, receive, send_response)
