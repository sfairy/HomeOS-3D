"""``resource-version.json`` 清单的单一实现：定位/解析/16 位 hex 校验/mtime 记忆化。

构建期前端写出 ``<frontend_dir>/resource-version.json``（全局 revision + 逐文件
16 位内容哈希，与 ``vite.config.ts`` 的 ``writeResourceVersion`` 互为契约），后端
拼 URL / 判定缓存头时需要读它。历史上主后端与商店后端各维护一份逐字重复的实现
（``platform/http/frontend_resources.py`` 与 ``platform/http/resource_version.py``），
按「跨端纯契约集中到 ``packages/shared_py``」的模块边界约定收敛到本模块。

两侧的**错误处理策略是有意不同**的，本模块用 ``strict`` 开关原样保留：

- ``strict=True``（主后端）：清单缺失抛 ``FileNotFoundError``、内容损坏抛
  ``JSONDecodeError`` / ``KeyError`` / ``ValueError`` —— 静默降级会让「新外壳 +
  旧资源」的缓存混用重新出现，而且没人会发现；
- ``strict=False``（商店）：缺失 / 损坏一律返回 ``None``，调用方降级回 no-cache。

记忆化：按 ``(绝对路径, mtime_ns, size)`` 缓存解析结果；重建产物会换 mtime 与
size，键自然失效，不需要额外的失效信号。
"""
from __future__ import annotations

import json
import os
import re
import threading
from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

#: 构建期写出的资源版本清单文件名。
RESOURCE_VERSION_FILE = "resource-version.json"

#: 16 位小写十六进制。双端同一格式，不要放宽 —— 它是「构建期一定写得出来」的断言。
REVISION_PATTERN = re.compile(r"[0-9a-f]{16}")


@dataclass(frozen=True)
class ResourceVersion:
    """``resource-version.json`` 的只读视图：全局 revision + 逐文件内容哈希。"""

    revision: str
    files: Mapping[str, str]


class ResourceVersionCache:
    """``(绝对路径, mtime_ns, size) -> ResourceVersion`` 的有界记忆化缓存（LRU）。

    容量满时淘汰最旧一条，读也算一次使用；线程安全（两个后端都会在同步路由的
    线程池里访问）。
    """

    __slots__ = ("_entries", "_limit", "_lock")

    def __init__(self, *, limit: int = 8) -> None:
        self._entries: OrderedDict[tuple[str, int, int], ResourceVersion] = OrderedDict()
        self._limit = max(1, int(limit))
        self._lock = threading.Lock()

    def get(self, key: tuple[str, int, int]) -> ResourceVersion | None:
        with self._lock:
            value = self._entries.get(key)
            if value is None:
                return None
            # 读也算一次使用：否则热点键会被后来的冷键按插入顺序挤掉。
            self._entries.move_to_end(key)
            return value

    def put(self, key: tuple[str, int, int], value: ResourceVersion) -> ResourceVersion:
        with self._lock:
            self._entries[key] = value
            self._entries.move_to_end(key)
            while len(self._entries) > self._limit:
                self._entries.popitem(last=False)
        return value


def manifest_cache_key(manifest_path: Path, stat_result: os.stat_result) -> tuple[str, int, int]:
    """缓存键：绝对路径 + ``mtime_ns`` + ``size``。重建产物自然换键。"""
    return (str(manifest_path), stat_result.st_mtime_ns, stat_result.st_size)


def parse_resource_version(payload: Any, *, strict: bool) -> ResourceVersion | None:
    """校验 ``json.loads`` 之后的清单内容。

    ``strict=True`` 按主后端原契约抛错（revision 非法 → ``ValueError``；``files``
    结构非法 → ``ValueError``；缺 ``revision`` 键 → ``KeyError``；payload 非 dict →
    下标访问自然抛 ``TypeError``）；``strict=False`` 按商店原行为：整体非法返回
    ``None``，``files`` 里的非法条目逐条跳过。
    """
    if strict:
        revision = payload["revision"]
        if not isinstance(revision, str) or not REVISION_PATTERN.fullmatch(revision):
            raise ValueError("Invalid frontend resource revision")
        raw_files = payload.get("files", {})
        if raw_files is None:
            raw_files = {}
        if not isinstance(raw_files, dict):
            raise ValueError("Invalid frontend resource version files")
        files: dict[str, str] = {}
        for key, value in raw_files.items():
            if not isinstance(key, str) or not key.startswith("/") or not isinstance(value, str):
                raise ValueError("Invalid frontend resource version entry")
            if not REVISION_PATTERN.fullmatch(value):
                raise ValueError("Invalid frontend resource version entry")
            files[key] = value
        return ResourceVersion(revision=revision, files=files)
    if not isinstance(payload, dict):
        return None
    revision = payload.get("revision")
    if not isinstance(revision, str) or not REVISION_PATTERN.fullmatch(revision):
        return None
    raw_files = payload.get("files", {})
    if not isinstance(raw_files, dict):
        return None
    lenient_files: dict[str, str] = {}
    for url_path, value in raw_files.items():
        if not isinstance(url_path, str) or not url_path.startswith("/"):
            continue
        if not isinstance(value, str) or not REVISION_PATTERN.fullmatch(value):
            continue
        lenient_files[url_path] = value
    return ResourceVersion(revision=revision, files=lenient_files)


def load_resource_manifest(
    frontend_dir: Path,
    *,
    strict: bool,
    cache: ResourceVersionCache,
) -> ResourceVersion | None:
    """定位、读取、校验 ``<frontend_dir>/resource-version.json`` 并记忆化。

    ``strict=True``：清单缺失抛 ``FileNotFoundError``，内容损坏让异常抛出
    （由调用方决定降级，见主后端 ``frontend_resource_url``）；
    ``strict=False``：缺失 / 损坏一律返回 ``None``。
    """
    manifest_path = Path(frontend_dir) / RESOURCE_VERSION_FILE
    if strict:
        stat_result = manifest_path.stat()
        cache_key = manifest_cache_key(manifest_path, stat_result)
        cached = cache.get(cache_key)
        if cached is not None:
            return cached
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
        version = parse_resource_version(payload, strict=True)
        if version is None:  # strict=True 只会抛错或返回对象；这里收窄类型兼防实现漂移
            raise ValueError("Invalid frontend resource version manifest")
        return cache.put(cache_key, version)
    try:
        stat_result = manifest_path.stat()
    except OSError:
        return None
    cache_key = manifest_cache_key(manifest_path, stat_result)
    cached = cache.get(cache_key)
    if cached is not None:
        return cached
    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, ValueError):
        return None
    version = parse_resource_version(payload, strict=False)
    if version is None:
        return None
    return cache.put(cache_key, version)


__all__ = [
    "RESOURCE_VERSION_FILE",
    "REVISION_PATTERN",
    "ResourceVersion",
    "ResourceVersionCache",
    "load_resource_manifest",
    "manifest_cache_key",
    "parse_resource_version",
]