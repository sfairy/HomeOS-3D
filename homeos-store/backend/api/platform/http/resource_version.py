"""商店构建期资源版本清单：转发 ``shared_py.http.resource_version`` 的薄封装。

契约与主应用 ``frontend_resources.py`` / ``ops/build/vite/resource-version.ts`` 同一份：
构建期写出 ``<frontend_dir>/resource-version.json``（全局 revision + 逐文件 16 位内容哈希），
外壳 HTML 注入 ``<meta name="homeos-asset-hashes">``。稳定 URL 带的目标文件哈希与清单一致时，
响应可以安全地下发一年期 ``immutable``；缺 ``?v=`` 或版本过期仍回源 ``no-cache`` + ETag。

清单定位 / 解析 / 16 位 hex 校验 / mtime 记忆化已收敛到共享包（商店走「宽容」模式：
缺失或损坏返回 ``None``，调用方降级回 no-cache）；本模块只保留商店侧命名与 URL 拼装策略
（未登记 URL 原样返回、不回落全局 revision）。
"""
from __future__ import annotations

from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from shared_py.http.resource_version import (
    RESOURCE_VERSION_FILE,
    ResourceVersion,
    ResourceVersionCache,
    load_resource_manifest,
)

#: ``(绝对路径, mtime_ns, size) -> ResourceVersion``；重建产物自然换键。
_cache = ResourceVersionCache(limit=8)

#: 共享包视图类型的别名，保留原导入路径（``static_cache.py`` 等按此名引用）。
StoreResourceVersion = ResourceVersion


def read_store_resource_version(frontend_dir: Path) -> StoreResourceVersion | None:
    """读取并校验清单；缺失 / 损坏时返回 ``None``（调用方降级回 no-cache）。"""
    return load_resource_manifest(frontend_dir, strict=False, cache=_cache)


def versioned_store_asset_url(frontend_dir: Path, url: str) -> str:
    """给已知稳定资源补上目标文件自己的 ``?v=<hash>``；未登记 URL 原样返回。"""
    version = read_store_resource_version(frontend_dir)
    if version is None:
        return url
    parts = urlsplit(url)
    asset_version = version.files.get(parts.path)
    if asset_version is None:
        return url
    query = [(key, value) for key, value in parse_qsl(parts.query, keep_blank_values=True) if key != 'v']
    query.append(('v', asset_version))
    return urlunsplit(parts._replace(query=urlencode(query)))


def is_store_asset_revision_pinned_version(
    version: StoreResourceVersion | None, path: str, requested_version: str | None
) -> bool:
    """基于已加载清单判定请求的 ``?v=`` 是否恰好等于该文件当前内容哈希。"""
    if version is None or not requested_version:
        return False
    current = version.files.get(path)
    return bool(current and requested_version == current)


def is_store_asset_revision_pinned(frontend_dir: Path, path: str, requested_version: str | None) -> bool:
    """请求的 ``?v=`` 是否恰好等于该文件当前内容哈希。"""
    return is_store_asset_revision_pinned_version(
        read_store_resource_version(frontend_dir), path, requested_version
    )


__all__ = [
    'RESOURCE_VERSION_FILE',
    'StoreResourceVersion',
    'is_store_asset_revision_pinned',
    'is_store_asset_revision_pinned_version',
    'read_store_resource_version',
    'versioned_store_asset_url',
]