"""静态 / 素材响应的缓存头（商店侧）。

商店侧不再使用 ``?v=`` 版本戳：``/store-static/**``、``/fonts/**``、``/store-appearance.css``
与 ``/store/v1/product-images/**`` 这类**稳定 URL** 统一下发 ``Cache-Control: no-cache``，
由响应上的 ETag / Last-Modified 回源校验，命中条件请求即 304。

``StaticFiles`` 自己协商 ``If-None-Match`` / ``If-Modified-Since`` 并回 304；``FileResponse``
（商品图）与 ``/store-appearance.css`` 走普通路由，缺这一步协商，由本中间件补齐。
"""
from __future__ import annotations

import re

from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from homeos_shared.http_cache import etag_matches

#: 走「no-cache + ETag 回源校验」的稳定 URL 前缀。
STATIC_ASSET_PREFIXES = ('/store-static/', '/fonts/', '/store/v1/product-images/')

#: 精确路径（无前缀语义）的稳定 URL。
STATIC_ASSET_PATHS = frozenset({'/store-appearance.css'})

#: 构建产物里的内容哈希文件名：`index-a1b2c3d4.js` / `theme-1a2b3c4d.css`。
#: 这类 URL 变内容必变名字，可以下发 immutable 长缓存；对它们用 `no-cache`
#: 会让每次导航都重发十几个 304（WAN 下累计 60–200ms 的串行往返）。
_HASHED_BUILD_ASSET = re.compile(r'-[0-9a-zA-Z_]{8,}\.(?:js|css|woff2?|svg|webp|avif|png|jpg|jpeg)$')


def is_hashed_build_asset(path: str) -> bool:
    """是否为带内容哈希的构建产物（可用 immutable 长缓存）。"""
    return bool(_HASHED_BUILD_ASSET.search(path))


def is_static_asset_path(path: str) -> bool:
    """是否为「no-cache + 回源校验」的稳定静态 / 素材 URL。"""
    return path in STATIC_ASSET_PATHS or path.startswith(STATIC_ASSET_PREFIXES)


def _etag_matches(request: Request, response: Response) -> bool:
    """GET/HEAD 条件请求的校验器是否命中此可缓存响应（实现见 ``homeos_shared.http_cache``）。"""
    return etag_matches(request, response)

class StaticAssetCacheMiddleware:
    """给稳定 URL 的静态 / 素材响应补 ``no-cache``，并把命中的条件请求转成 304。"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope['type'] != 'http':
            await self.app(scope, receive, send)
            return
        request = Request(scope, receive)
        if not is_static_asset_path(request.url.path):
            await self.app(scope, receive, send)
            return

        suppress_body = False
        # 内容哈希产物 → 一年 immutable；稳定 URL → no-cache + ETag 回源。
        is_immutable_asset = is_hashed_build_asset(request.url.path)

        async def send_wrapper(message: Message) -> None:
            nonlocal suppress_body
            if message['type'] == 'http.response.start':
                response = Response(status_code=int(message['status']))
                response.raw_headers = list(message.get('headers') or [])
                if response.status_code == 200 and is_immutable_asset:
                    response.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
                elif response.status_code in {200, 304}:
                    response.headers.setdefault('Cache-Control', 'no-cache')
                if (
                    not is_immutable_asset
                    and _etag_matches(request, response)
                    and response.headers.get('cache-control', '').startswith('no-cache')
                ):
                    headers = {
                        key: value
                        for key, value in response.headers.items()
                        if key.lower() not in {'content-length', 'content-type', 'content-encoding'}
                    }
                    not_modified = Response(status_code=304, headers=headers)
                    await send(
                        {
                            'type': 'http.response.start',
                            'status': 304,
                            'headers': not_modified.raw_headers,
                        }
                    )
                    await send({'type': 'http.response.body', 'body': b'', 'more_body': False})
                    suppress_body = True
                    return
                await send(
                    {
                        'type': 'http.response.start',
                        'status': response.status_code,
                        'headers': response.raw_headers,
                    }
                )
                return
            if suppress_body:
                return
            await send(message)

        await self.app(scope, receive, send_wrapper)


__all__ = [
    'STATIC_ASSET_PATHS',
    'STATIC_ASSET_PREFIXES',
    'StaticAssetCacheMiddleware',
    'is_static_asset_path',
]
