"""静态 / 素材响应的缓存头（商店侧，与主应用同一套 URL 内容寻址口径）。

- 带内容哈希的构建产物（``/store-static/assets/**/*-<hash>.*``）→ 一年 ``immutable``；
- 稳定 URL 带 ``?v=<resource-version.json 中该文件的当前哈希>`` → 同样一年 ``immutable``；
- 稳定 URL 缺 ``?v=`` / 版本过期 → ``no-cache`` + ETag 回源校验（命中条件请求即 304）。

``/store-static/**``、``/fonts/**`` 与 ``/store/v1/product-images/**`` 都走这套协商。
``StaticFiles`` 自己协商 ``If-None-Match`` / ``If-Modified-Since`` 并回 304；
``FileResponse``（商品图）走普通路由，缺这一步协商，由本中间件补齐。
"""
from __future__ import annotations

import re
from pathlib import Path

from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from shared_py.http.http_cache import response_etag_matches

from .resource_version import (
    StoreResourceVersion,
    is_store_asset_revision_pinned_version,
    read_store_resource_version,
)

#: 走「no-cache + ETag 回源校验」的稳定 URL 前缀。
STATIC_ASSET_PREFIXES = ('/store-static/', '/fonts/', '/store/v1/product-images/')

#: 构建产物里的内容哈希文件名：`index-a1b2c3d4.js` / `theme-1a2b3c4d.css`。哈希是 base64url（可含 `-` / `_`，如 `SettingsView--SbKJ3Xb.js`），必须按 8 位全字符集匹配。
_HASHED_BUILD_ASSET = re.compile(r'-[0-9a-zA-Z_-]{8}\.(?:js|css|woff2?|ttf|svg|webp|avif|png|jpg|jpeg)$')


def is_hashed_build_asset(path: str) -> bool:
    """是否为带内容哈希的构建产物（可用 immutable 长缓存）。"""
    return bool(_HASHED_BUILD_ASSET.search(path))


def is_static_asset_path(path: str) -> bool:
    """是否为「no-cache + 回源校验」的稳定静态 / 素材 URL。"""
    return path.startswith(STATIC_ASSET_PREFIXES)


class StaticAssetCacheMiddleware:
    """给静态 / 素材响应按「URL 是否内容寻址」选择缓存头，并补齐 ETag → 304。"""

    def __init__(self, app: ASGIApp, *, shell_dir: str | Path | None = None) -> None:
        self.app = app
        self.shell_dir = Path(shell_dir) if shell_dir is not None else None
        # 构建期清单在启动时加载一次；请求路径不再做同步文件 stat/读取。
        self._resource_versions: dict[Path, StoreResourceVersion | None] = {}
        if self.shell_dir is not None:
            self._resource_versions[self.shell_dir] = read_store_resource_version(self.shell_dir)

    def _frontend_dir(self, scope: Scope) -> Path | None:
        if self.shell_dir is not None:
            return self.shell_dir
        app = scope.get('app')
        settings = getattr(getattr(app, 'state', None), 'settings', None)
        shell_dir = getattr(settings, 'shell_dir', None)
        return Path(shell_dir) if shell_dir is not None else None

    def _resource_version(self, frontend_dir: Path) -> StoreResourceVersion | None:
        if frontend_dir in self._resource_versions:
            return self._resource_versions[frontend_dir]
        version = read_store_resource_version(frontend_dir)
        self._resource_versions[frontend_dir] = version
        return version

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope['type'] != 'http':
            await self.app(scope, receive, send)
            return
        request = Request(scope, receive)
        if not is_static_asset_path(request.url.path):
            await self.app(scope, receive, send)
            return

        suppress_body = False
        frontend_dir = self._frontend_dir(scope)
        # 哈希构建产物 / 带正确 `?v=` 的稳定资源 → 一年 immutable；其余稳定 URL → no-cache + ETag 回源。
        is_immutable_asset = is_hashed_build_asset(request.url.path) or (
            frontend_dir is not None
            and is_store_asset_revision_pinned_version(
                self._resource_version(frontend_dir),
                request.url.path,
                request.query_params.get('v'),
            )
        )

        async def send_wrapper(message: Message) -> None:
            nonlocal suppress_body
            if message['type'] == 'http.response.start':
                response = Response(status_code=int(message['status']))
                response.raw_headers = list(message.get('headers') or [])
                if response.status_code in {200, 304} and is_immutable_asset:
                    response.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
                elif response.status_code in {200, 304}:
                    response.headers.setdefault('Cache-Control', 'no-cache')
                if (
                    not is_immutable_asset
                    and response_etag_matches(request, response)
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
    'STATIC_ASSET_PREFIXES',
    'StaticAssetCacheMiddleware',
    'is_static_asset_path',
]
