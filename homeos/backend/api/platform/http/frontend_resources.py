"""用构建期的资源版本给「后端拼出来的 URL」补 ``?v=``。
背景：前端产物里，只有 Vite 打包出来的 chunk 自带内容哈希（``static/assets/<name>-<hash>.js``），
URL 变了内容才变，缓存天然安全。但还有一批**稳定 URL** —— 3D 舞台的 ``core/stage.css``、
各路由首屏样式表、交互运行时等 —— 它们的 URL 不随内容变化，后端每次把它们拼进 HTML 时，
浏览器都得靠 ``ETag``/``Last-Modified`` 回源协商。协商本身没错，问题是：升级之后，如果某个中间
层（Service Worker、共享缓存、代理）拿旧响应顶了回来，页面就会「新外壳 + 旧资源」混着跑。

做法：构建期写一份 ``resource-version.json``（全局 revision + 逐文件内容哈希，16 位小写
十六进制），后端在拼 URL 时把**目标文件自己的哈希**作为 ``?v=`` 参数补上。只改一个 CSS/JSON
只会换它自己的 URL，不再整站 cache busting；升级后 URL 变了 → 旧缓存条目自然不会被命中。

与上游 ``app/frontend_resources.py`` 的差异只有一处：按 ``(路径, mtime_ns, size)`` 记忆化，
避免每个请求都读一次盘。本项目的 ``get_stage`` 是同步 ``def``（跑在线程池）且每个 3D iframe
都会请求一次，不缓存就是每个 iframe 一次磁盘读。

清单定位 / 解析 / 16 位 hex 校验 / mtime 记忆化已收敛到 ``shared_py.http.resource_version``
（本模块走「严格」模式：清单缺失抛 ``FileNotFoundError``、内容损坏让异常抛出）；
完整性（SRI）校验是主后端特有职责，仍保留在本地。
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
import threading
import time
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from shared_py.http.resource_version import (
    ResourceVersion,
    ResourceVersionCache,
    load_resource_manifest,
)

from .revision_cache import RevisionCache

logger = logging.getLogger(__name__)

#: 共享包视图类型的别名，保留主后端原有公开名。
FrontendResourceVersion = ResourceVersion

#: ``(绝对路径, mtime_ns, size) -> FrontendResourceVersion``。重建产物会换 mtime 与 size，键自然失效；不需要额外的失效信号。
_revision_cache: ResourceVersionCache = ResourceVersionCache(limit=512)


def read_resource_version(frontend_dir: Path) -> FrontendResourceVersion:
    """读 ``<frontend_dir>/resource-version.json`` 并校验格式。

    异常取舍（照上游，不要在这里「顺手容错」）：

    - 清单不存在 → ``FileNotFoundError``，由调用方决定降级（见 :func:`frontend_resource_url`）；
    - 清单存在但内容坏了 → 让 ``JSONDecodeError`` / ``KeyError`` / ``ValueError`` 抛出去。
      静默降级成「没有 revision」会让缓存混用重新出现，而且没人会发现。

    清单定位 / 解析 / 16 位 hex 校验 / mtime 记忆化统一由 ``shared_py.http.resource_version``
    提供（严格模式）。
    """
    return cast(
        "FrontendResourceVersion",
        load_resource_manifest(frontend_dir, strict=True, cache=_revision_cache),
    )


def read_resource_revision(frontend_dir: Path) -> str:
    """只返回全局 revision（兼容既有调用方，如全局日志导出头）。"""
    return read_resource_version(frontend_dir).revision


def read_resource_asset_versions(frontend_dir: Path) -> Mapping[str, str]:
    """返回逐文件内容哈希映射（``公开 URL 路径 -> 16 位哈希``）。"""
    return read_resource_version(frontend_dir).files


def frontend_resource_url(frontend_dir: Path, url: str) -> str:
    """给 ``url`` 补上目标文件的构建期内容哈希，并去掉它原有的所有 ``v`` 参数。

    优先用 ``files[path]``（逐文件内容哈希）；未登记 / 旧清单退回全局 ``revision``。
    为什么是「去掉」而不是「覆盖」：同一条 URL 上叠着多个 ``v`` 时，浏览器会把每一种组合
    当成不同 URL。把旧 tag 链留着、再追加一个新 ``v``，等于**制造**缓存碎片。整条链丢掉、
    只留当前版本才是收敛。
    """
    try:
        resource_version = read_resource_version(frontend_dir)
    except FileNotFoundError as exc:
        # 没走构建的开发形态（或产物尚未就绪）：原样返回，不报错也不加参数。仍然留一条 debug：线上看到「URL 少了 ?v=」时，能一眼分辨是「没构建」而不是「构建了但读取路径不对」——后者才是真故障。
        logger.debug("未找到资源版本清单，URL 原样返回：%s", exc)
        return url
    parts = urlsplit(url)
    version = resource_version.files.get(parts.path, resource_version.revision)
    query = [
        (key, value)
        for key, value in parse_qsl(parts.query, keep_blank_values=True)
        if key != "v"
    ]
    query.append(("v", version))
    return urlunsplit(parts._replace(query=urlencode(query)))


# 前端完整性（SRI）：对应上游 `FrontendIntegrity` / `verify_frontend`。清单存在但损坏 → 让异常抛出去（静默降级会重新打开混用口子）。

#: 构建期写出的完整性清单（与 `ops/scripts/build/frontend-integrity.mjs` 互为契约）。
FRONTEND_INTEGRITY_FILE = "frontend-integrity.json"
#: 完整性校验失败时给前端的错误码（上游同名）。
MODIFIED_FRONTEND = "MODIFIED_FRONTEND"

#: `sha256(hex)` 与 `sha384-<base64>`。
_SHA256_PATTERN = re.compile(r"[0-9a-f]{64}")
_SRI_PATTERN = re.compile(r"sha(?:256|384|512)-[A-Za-z0-9+/]+=*")


class FrontendIntegrityError(RuntimeError):
    """产物字节与构建期清单不一致（被替换 / 半更新 / 磁盘损坏）。"""


@dataclass(frozen=True)
class FrontendIntegrity:
    """`frontend-integrity.json` 的只读视图。"""

    files: Mapping[str, str]
    sri: Mapping[str, str]


#: `(清单路径, mtime_ns, size) -> FrontendIntegrity | None`。`None` 是「清单不存在」，也要缓存：开发态每个请求都 stat 一次清单没必要。
_integrity_cache: RevisionCache[Any, Any] = RevisionCache(limit=8)
#: `(绝对路径, mtime_ns, size) -> sha384-base64`：给任意静态资源现算 SRI 用。
_sha384_cache: RevisionCache[Any, str] = RevisionCache(limit=64)
#: 运行期内存缓存 TTL（秒）：异步路由/外壳请求在窗口内只读内存，不再逐请求 stat/读盘。
_RESOURCE_LOOKUP_TTL_SECONDS = 5.0
_integrity_memo: dict[str, tuple[float, FrontendIntegrity | None]] = {}
_sri_memo: dict[tuple[str, str], tuple[float, str | None]] = {}
_memo_lock = threading.Lock()


def _sha384_base64(path: Path, identity: tuple[int, int]) -> str:
    cache_key = (str(path), identity[0], identity[1])
    cached = _sha384_cache.get(cache_key)
    if cached is not None:
        return cached
    digest = hashlib.sha384(path.read_bytes()).digest()
    return _sha384_cache.put(cache_key, f"sha384-{base64.b64encode(digest).decode('ascii')}")


def read_frontend_integrity(frontend_dir: Path) -> FrontendIntegrity | None:
    """读并校验完整性清单；清单不存在时返回 ``None``（开发态降级）。

    运行期优先命中 TTL 内存缓存，避免异步外壳/舞台路由每个请求都 stat 清单文件。
    """
    manifest_path = Path(frontend_dir) / FRONTEND_INTEGRITY_FILE
    memo_key = str(manifest_path)
    now = time.monotonic()
    with _memo_lock:
        memo = _integrity_memo.get(memo_key)
    if memo is not None and now - memo[0] < _RESOURCE_LOOKUP_TTL_SECONDS:
        return memo[1]
    try:
        stat = manifest_path.stat()
    except FileNotFoundError:
        with _memo_lock:
            _integrity_memo[memo_key] = (now, None)
        return None
    cache_key = (memo_key, stat.st_mtime_ns, stat.st_size)
    cached = _integrity_cache.get(cache_key)
    if cached is not None:
        # `False` 是「清单存在过但读不到」的负缓存；正常值是 `FrontendIntegrity`。
        result = cached or None
        with _memo_lock:
            _integrity_memo[memo_key] = (now, result)
        return result
    payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    files = payload.get("files")
    if not isinstance(files, dict):
        raise ValueError("Invalid frontend integrity manifest: files")
    normalized_files: dict[str, str] = {}
    for relative, digest in files.items():
        if not isinstance(relative, str) or not isinstance(digest, str):
            raise ValueError("Invalid frontend integrity manifest: entry")
        if not _SHA256_PATTERN.fullmatch(digest):
            raise ValueError("Invalid frontend integrity manifest: digest")
        normalized_files[relative] = digest
    raw_sri = payload.get("sri") or {}
    normalized_sri: dict[str, str] = {}
    if isinstance(raw_sri, dict):
        for name, value in raw_sri.items():
            if isinstance(name, str) and isinstance(value, str) and _SRI_PATTERN.fullmatch(value):
                normalized_sri[name] = value
    integrity = FrontendIntegrity(files=normalized_files, sri=normalized_sri)
    result = _integrity_cache.put(cache_key, integrity)
    with _memo_lock:
        _integrity_memo[memo_key] = (now, result)
    return result


def frontend_integrity_for(frontend_dir: Path, url_path: str) -> str | None:
    """给一条（可能带 `?v=` 的）静态 URL 返回 `integrity` 值；不可用时返回 ``None``。

    优先用清单里的 `sri` 命名项（`stage` / `stageStyle`）；其余 `static/**` 资源按需现算
    sha384 —— 外壳 HTML 里 render-blocking 的资源只有几片，一次构建只算一次。
    """
    try:
        integrity = read_frontend_integrity(frontend_dir)
    except (ValueError, OSError):
        return None
    if integrity is None:
        return None
    parts = urlsplit(url_path)
    relative = parts.path.lstrip("/")
    if not relative:
        return None
    # 命名项优先（清单只登记了几个入口，避免为全部资源算 sha384）。
    if relative.endswith("/core/stage.js"):
        return integrity.sri.get("stage")
    if relative.endswith("/core/stage.css"):
        return integrity.sri.get("stageStyle")
    if relative not in integrity.files:
        return None
    absolute = Path(frontend_dir) / relative
    memo_key = (str(frontend_dir), relative)
    now = time.monotonic()
    with _memo_lock:
        memo = _sri_memo.get(memo_key)
    if memo is not None and now - memo[0] < _RESOURCE_LOOKUP_TTL_SECONDS:
        return memo[1]
    result: str | None
    try:
        stat = absolute.stat()
    except OSError:
        result = None
    else:
        try:
            result = _sha384_base64(absolute, (stat.st_mtime_ns, stat.st_size))
        except OSError:
            result = None
    with _memo_lock:
        _sri_memo[memo_key] = (now, result)
    return result


#: 外壳 HTML 里带 `src` / `href` 且指向 `/static/**` 的标签。
_HTML_ASSET_ATTR = re.compile(
    r"(<(?:script|link)\b[^>]*?\b(?:src|href)=)([\"'])(/static/[^\"']+)\2",
    re.IGNORECASE,
)


def stamp_frontend_integrity(html: str, frontend_dir: Path) -> str:
    """给外壳 HTML 里能查到的 `/static/**` 资源补 `integrity=`（已有则不动）。"""
    try:
        integrity = read_frontend_integrity(frontend_dir)
    except (ValueError, OSError):
        return html
    if integrity is None:
        return html

    def replace(match: re.Match[str]) -> str:
        prefix, quote, url = match.group(1), match.group(2), match.group(3)
        whole = match.group(0)
        if "integrity=" in whole:
            return whole
        value = frontend_integrity_for(frontend_dir, url)
        if not value:
            return whole
        return f'{prefix}{quote}{url}{quote} integrity="{value}"'

    return _HTML_ASSET_ATTR.sub(replace, html)


def verify_frontend_asset(frontend_dir: Path, relative_path: str) -> None:
    """校验一份产物的 sha256 是否与清单一致；不一致抛 :class:`FrontendIntegrityError`。

    只在「注入运行时资源」这类关键路径调用（每个舞台一次），不做逐请求全量校验。
    """
    try:
        integrity = read_frontend_integrity(frontend_dir)
    except (ValueError, OSError) as exc:
        raise FrontendIntegrityError(str(exc)) from exc
    if integrity is None:
        return
    expected = integrity.files.get(relative_path)
    if expected is None:
        return
    absolute = Path(frontend_dir) / relative_path
    try:
        actual = hashlib.sha256(absolute.read_bytes()).hexdigest()
    except OSError as exc:
        raise FrontendIntegrityError(f"前端产物缺失：{relative_path}") from exc
    if actual != expected:
        logger.error("%s：前端产物与完整性清单不一致（%s）", MODIFIED_FRONTEND, relative_path)
        raise FrontendIntegrityError(MODIFIED_FRONTEND)


