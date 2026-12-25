"""3D 舞台打开路径上的响应交付：``/current`` 响应缓存、运行时资源版本与 sidecar 直出。

每个 3D iframe 打开都会走这几条路由，这里只关心「同样的内容别重复算、别重复下载」；
权限校验、草稿/快照解析仍留在 ``api.py``。
"""

from __future__ import annotations

import copy
import hashlib
import json
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlencode

import orjson
from fastapi import HTTPException, Request, Response
from fastapi.responses import FileResponse

from shared_py.http.http_cache import make_etag, not_modified, request_etag_matches, set_private_revalidate

from . import scene_cache as _scene_cache
from ....config import Settings
from ....platform.http.cache_policy import IMMUTABLE_PRIVATE_CACHE
from ....platform.http.frontend_resources import frontend_resource_url
from ....platform.http.precompressed_static import fresh_sidecar
from ....platform.http.revision_cache import RevisionCache

LOGGER = logging.getLogger(__name__)


#: ``core/stage.css`` 第一行 ``@import`` 的目标，必须与 CSS 里的字面 URL 一致，预加载才会被复用。
STAGE_CONTROLS_CSS = "/static/modules/interaction3d/controls.css"

SAVE_PENDING_DETAIL = "户型保存尚未完成，稍后自动重试。"

#: ``(绝对路径, mtime_ns, size) -> 文件内容哈希``；重建产物换身份自然失效。
_runtime_file_version_cache: RevisionCache[tuple[str, int, int], str] = RevisionCache(limit=64)


def scene_cache_scope(light_scope: str, viewer, project_id: str) -> str:
    """浏览器侧场景/几何准备缓存的作用域（实现在 `scene_cache`，这里保留入口名）。

    之所以留下这个转发而不是直接改调用方：`api.py` 与模板场景模块都按
    ``stage_delivery.scene_cache_scope`` 引用，改签名会让它们一起红。
    """
    return _scene_cache.scene_cache_scope(light_scope, viewer, project_id)


def inject_background_urls(scene: dict, scene_id: str, project_id: str) -> None:
    for floor in scene.get("floors", []):
        background = floor.get("scene", {}).get("background") or {}
        asset_id = str(background.get("assetId", "")).removeprefix("user:")
        if not re.fullmatch("[0-9a-f]{32}", asset_id):
            continue
        background["url"] = (
            f"/api/v1/modules/interaction3d/scenes/{scene_id}/background/{asset_id}?{urlencode({'projectId': project_id})}"
        )


@dataclass(frozen=True)
class CurrentSceneEntry:
    sync_key: str
    body: bytes
    #: 草稿缺失/损坏时退回快照的结果：带 ``since`` 的同步请求必须继续得到 409。
    fallback: bool


_CURRENT_SCENE_CACHE_LIMIT = 8
_current_scene_cache: dict[tuple, CurrentSceneEntry] = {}


def build_current_scene_entry(
    command: dict | None,
    reference: dict,
    scene_id: str,
    project_id: str,
    source_key: str,
    *,
    allow_shared_light_ranges: bool = False,
) -> CurrentSceneEntry:
    """``command`` 为 None 表示草稿不可用、退回快照。"""
    fallback = command is None
    if fallback:
        # 缓存里的快照只读：退回路径会就地注入底图 URL，先深拷贝（referenceScene 与 scene同一对象，与原行为一致）。``copy.deepcopy`` 而不是 ``json.loads(json.dumps())``：后者对 160KB 的场景要真实编码 + 解析一遍，纯 C 的 deepcopy 快一个数量级，且不会把 int 键 / 元组这类结构悄悄变成 str / list。
        command = copy.deepcopy(reference)
        reference_scene = command["scene"]
    else:
        reference_scene = reference["scene"]
        # 草稿来自共享指纹缓存（只读契约）：底图注入会就地改 scene 里的嵌套 dict，
        # 必须先深拷贝再动手，别把带 scene_id 的 URL 写回缓存。纯 C 的 deepcopy
        # 比重读 + json.loads 快一个数量级。
        command = copy.deepcopy(command)
    # 规范哈希必须继续用标准库 ``sort_keys``：它是 ``syncKey`` 的稳定口径，orjson 没有这个选项（改口径 = 所有客户端的缓存同时失效）。
    key = hashlib.sha256(json.dumps(command["scene"], sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    command["syncKey"] = key
    command["referenceScene"] = reference_scene
    if not fallback and allow_shared_light_ranges and (command.get("scene") or {}).get("floors"):
        command["sharedLightRanges"] = True
    inject_background_urls(command["scene"], scene_id, project_id)
    command.pop(source_key, None)
    return CurrentSceneEntry(sync_key=key, body=orjson.dumps(command), fallback=fallback)


def scene_document_response(request: Request, command: dict, scene_id: str, project_id: str) -> Response:
    body = orjson.dumps(command)
    etag = make_etag("i3d-scene-v1", scene_id, project_id, hashlib.sha256(body).hexdigest())
    if request_etag_matches(request, etag):
        return not_modified(etag)
    response = Response(body, media_type="application/json")
    set_private_revalidate(response, etag)
    return response


def serve_current_scene(
    scene_file: Path,
    project_id: str,
    draft_fingerprint: tuple | None,
    since: str,
    build: Callable[[], CurrentSceneEntry],
) -> Response:
    try:
        stat = scene_file.stat()
    except OSError as error:
        raise HTTPException(409, detail="户型快照损坏或无法读取，请重新保存后再试。") from error
    if since and draft_fingerprint is None:
        raise HTTPException(409, detail=SAVE_PENDING_DETAIL)
    cache_key = (str(scene_file), stat.st_mtime_ns, stat.st_size, project_id, draft_fingerprint)
    entry = _current_scene_cache.get(cache_key)
    if entry is None:
        entry = build()
        if len(_current_scene_cache) >= _CURRENT_SCENE_CACHE_LIMIT:
            _current_scene_cache.clear()
        _current_scene_cache[cache_key] = entry
    elif since and entry.fallback:
        raise HTTPException(409, detail=SAVE_PENDING_DETAIL)
    if entry.sync_key == since:
        return Response(status_code=204, headers={"Cache-Control": "no-store"})
    return Response(entry.body, media_type="application/json", headers={"Cache-Control": "no-store"})


def runtime_file_version(settings: Settings, filename: str) -> str:
    """运行时稳定 URL 文件（``core/stage.js`` 等）自身的**内容哈希**（16 位 hex）：重建即变。

    与构建期 ``ops/build/vite/resource-version.ts`` 的逐文件哈希同算法（sha256 前 16 位），
    前端 meta 表、外壳 HTML、stage.css 的 ``@import`` 与后端拼出的 URL 才能逐字一致。
    不能用全局 revision：那会因无关文件改动导致 URL 抖动，也让缓存无法精准复用。
    """
    path = settings.runtime_dir / filename
    try:
        stat = path.stat()
    except OSError:
        LOGGER.debug("3D 运行时文件不可读，退回构建版本：%s", filename, exc_info=True)
        return ""
    cache_key = (str(path), stat.st_mtime_ns, stat.st_size)
    cached = _runtime_file_version_cache.get(cache_key)
    if cached is not None:
        return cached
    try:
        version = hashlib.sha256(path.read_bytes()).hexdigest()[:16]
    except OSError:
        LOGGER.debug("3D 运行时文件读取失败，退回构建版本：%s", filename, exc_info=True)
        return ""
    return _runtime_file_version_cache.put(cache_key, version)


def versioned_runtime_url(settings: Settings, filename: str) -> str:
    url = f"/api/v1/modules/interaction3d/{filename}"
    version = runtime_file_version(settings, filename)
    return f"{url}?v={version}" if version else frontend_resource_url(settings.frontend_dir, url)


def runtime_file_response(
    request: Request, settings: Settings, filename: str, path: Path, media_type: str
) -> FileResponse:
    requested_version = request.query_params.get("v", "")
    cache_control = (
        IMMUTABLE_PRIVATE_CACHE
        if requested_version and requested_version == runtime_file_version(settings, filename)
        else "private, no-cache"
    )
    sidecar = None if request.headers.get("range") else fresh_sidecar(path, request.headers.get("accept-encoding", ""))
    if sidecar is not None:
        encoding, sidecar_path = sidecar
        return FileResponse(
            sidecar_path,
            media_type=media_type,
            headers={"Cache-Control": cache_control, "Content-Encoding": encoding, "Vary": "Accept-Encoding"},
        )
    return FileResponse(path, media_type=media_type, headers={"Cache-Control": cache_control})
