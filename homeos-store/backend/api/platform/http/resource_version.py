"""商店构建期资源版本清单：给后端拼出的稳定 URL 补 ``?v=...`` 并判定缓存钉子。

契约与主应用 ``frontend_resources.py`` / ``ops/build/vite/resource-version.ts`` 同一份：
构建期写出 ``<frontend_dir>/resource-version.json``（全局 revision + 逐文件 16 位内容哈希），
外壳 HTML 注入 ``<meta name="homeos-asset-hashes">``。稳定 URL 带的目标文件哈希与清单一致时，
响应可以安全地下发一年期 ``immutable``；缺 ``?v=`` 或版本过期仍回源 ``no-cache`` + ETag。
"""
from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

RESOURCE_VERSION_FILE = 'resource-version.json'
_REVISION_PATTERN = re.compile(r'[0-9a-f]{16}')
_CACHE_LIMIT = 8


@dataclass(frozen=True)
class StoreResourceVersion:
    """``resource-version.json`` 的只读视图。"""

    revision: str
    files: Mapping[str, str]


#: ``(绝对路径, mtime_ns, size) -> StoreResourceVersion``；重建产物自然换键。
_cache: dict[tuple[str, int, int], StoreResourceVersion] = {}


def read_store_resource_version(frontend_dir: Path) -> StoreResourceVersion | None:
    """读取并校验清单；缺失 / 损坏时返回 ``None``（调用方降级回 no-cache）。"""
    manifest_path = Path(frontend_dir) / RESOURCE_VERSION_FILE
    try:
        stat = manifest_path.stat()
    except OSError:
        return None
    key = (str(manifest_path), stat.st_mtime_ns, stat.st_size)
    cached = _cache.get(key)
    if cached is not None:
        return cached
    try:
        payload = json.loads(manifest_path.read_text(encoding='utf-8'))
    except (OSError, UnicodeError, ValueError):
        return None
    if not isinstance(payload, dict):
        return None
    revision = payload.get('revision')
    if not isinstance(revision, str) or not _REVISION_PATTERN.fullmatch(revision):
        return None
    raw_files = payload.get('files', {})
    if not isinstance(raw_files, dict):
        return None
    files: dict[str, str] = {}
    for url_path, value in raw_files.items():
        if not isinstance(url_path, str) or not url_path.startswith('/'):
            continue
        if not isinstance(value, str) or not _REVISION_PATTERN.fullmatch(value):
            continue
        files[url_path] = value
    version = StoreResourceVersion(revision=revision, files=files)
    if len(_cache) >= _CACHE_LIMIT:
        _cache.clear()
    _cache[key] = version
    return version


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
