"""仪表盘字体目录与用户字体上传（对齐 ``api/fonts.py``）。

- ``GET /fonts``：``{builtin, uploaded}``——内置字体（``assets-default/fonts/catalog.json``）
  与查看者可见的上传字体；
- ``POST /fonts/user``：原始字节上传，文件名走 ``X-File-Name``（URL 编码）；
- ``GET /fonts/user/{id}``：字体文件，内容寻址（URL 带 ``?v=``）故可长缓存；
- ``DELETE /fonts/user/{id}``：仍被任一仪表盘草稿引用时 409。
"""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from fastapi import APIRouter, HTTPException, Request, Response, status

from ..dependencies import (
    DatabaseSession,
    LicensedUser,
    LicensedViewer,
    require_license_feature,
    viewer_asset_ids,
)
from ..domains.license import features as feature_codes
from ..panel.asset_refs import document_asset_ids, saved_project_documents
from ..platform.core.fonts import FONT_TYPES, MAX_FONT_BYTES
from ..platform.core.http.asset_paths import get_fonts_dir
from ..platform.core.http.diagnostics import ResourceHTTPError
from ..platform.core.http.frontend_static import FONTS_MOUNT_PREFIX
from ..platform.core.http.upload_stream import spool_upload
from ..platform.core.runtime.async_work import durable_work

logger = logging.getLogger("homeos.api.fonts")

router = APIRouter(prefix="/fonts")

_IMMUTABLE_CACHE = "private, max-age=31536000, immutable"


def _font_staging_path(_filename: str) -> Path:
    """上传暂存路径：放字体目录下的临时区，``FontStore.save`` 之前就会被删掉。

    不用 ``tempfile``（会落到 ``/tmp``，可能与数据卷不在同一分区：跨设备 rename
    会退化成拷贝，32 MB 字体多一次全量 IO）。
    """
    staging_dir = get_fonts_dir() / ".staging"
    return staging_dir / f"upload-{Path(_filename).suffix.lower() or '.bin'}"


def _builtin_fonts() -> list[dict[str, Any]]:
    """内置字体条目；目录缺失或损坏时退化为空列表（仪表盘回退设备字体）。"""
    try:
        catalog = json.loads((get_fonts_dir() / "catalog.json").read_text(encoding="utf-8"))
        items = catalog["fonts"]
    except (OSError, ValueError, KeyError, TypeError) as error:
        logger.warning("内置字体目录读取失败：%s", error)
        return []
    fonts = []
    for item in items:
        if not isinstance(item, dict) or not item.get("id") or not item.get("file"):
            continue
        version = str(item.get("sha256") or "")[:16]
        body = {
            "id": str(item["id"]),
            "name": str(item.get("name") or item["id"]),
            "role": str(item.get("role") or "both"),
            "source": "builtin",
            "weight": str(item.get("weight") or "400"),
            "size": int(item.get("size") or 0),
            "url": f"{FONTS_MOUNT_PREFIX}/{item['file']}?v={version}",
        }
        if item.get("license"):
            body["licenseUrl"] = f"{FONTS_MOUNT_PREFIX}/{item['license']}"
        fonts.append(body)
    return fonts


def _valid_upload_name(filename: str) -> bool:
    return bool(
        filename
        and not filename.startswith(".")
        and Path(filename).name == filename
        and "/" not in filename
        and "\\" not in filename
        and not any(ord(character) < 32 or ord(character) == 127 for character in filename)
        and len(filename.encode("utf-8")) <= 240
    )


@router.get("")
def list_fonts(request: Request, database: DatabaseSession, viewer: LicensedViewer) -> dict:
    allowed = viewer_asset_ids(database, viewer)
    uploaded = [
        item for item in request.app.state.asset_catalog.fonts.entries() if allowed is None or item["id"] in allowed
    ]
    return {"builtin": _builtin_fonts(), "uploaded": uploaded}


@router.post("/user", status_code=status.HTTP_201_CREATED)
async def upload_font(request: Request, _user: LicensedUser) -> dict:
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    try:
        filename = unquote(request.headers.get("x-file-name", ""))
    except (UnicodeError, ValueError) as error:
        raise HTTPException(status_code=422, detail="字体文件名无效。") from error
    if not _valid_upload_name(filename) or Path(filename).suffix.lower() not in FONT_TYPES:
        raise HTTPException(status_code=422, detail="字体文件名无效。")
    # 32 MB 字体不再整个读进内存：流式落到临时名，超限/断流自动清理。
    # `FontStore.save` 仍然收 bytes（它要做字形校验），所以这里读回落盘结果 ——
    # 差别是「先落盘再读」把峰值内存从「并发数 × 32 MB」压回单份文件。
    # 读文件本身也要离线程跑：32 MB 的同步读在事件循环上会卡住所有并发请求。
    spooled = await spool_upload(
        request,
        _font_staging_path(filename),
        limit=MAX_FONT_BYTES,
        empty_detail="请选择需要上传的字体文件。",
    )
    data = await asyncio.to_thread(spooled.path.read_bytes)
    spooled.path.unlink(missing_ok=True)
    catalog = request.app.state.asset_catalog

    def save() -> dict:
        with catalog.mutation_lock:
            return catalog.fonts.save(bytes(data), filename)

    try:
        return await durable_work(save)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@router.get("/user/{font_id}")
def read_font(font_id: str, request: Request, database: DatabaseSession, viewer: LicensedViewer) -> Response:
    full_id = f"font:{font_id}"
    allowed = viewer_asset_ids(database, viewer)
    if allowed is not None and full_id not in allowed:
        raise HTTPException(status_code=403, detail="该字体不属于当前中控仪表盘。")
    found = request.app.state.asset_catalog.fonts.entry(full_id, strict=True)
    if found is None:
        raise ResourceHTTPError(404, "font-read", "字体不存在。", missing=True)
    _body, path = found
    from ..domains.studio3d.open_file_response import open_file_response

    try:
        return open_file_response(
            path,
            FONT_TYPES[path.suffix.lower()],
            "private, no-store",
            root=request.app.state.asset_catalog.fonts.root,
        )
    except FileNotFoundError as error:
        raise ResourceHTTPError(404, "font-read", "字体不存在。", error, missing=True) from error
    except OSError as error:
        raise ResourceHTTPError(500, "font-read", "字体文件读取失败，请检查存储状态后重试。", error) from error


@router.delete("/user/{font_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_font(font_id: str, request: Request, database: DatabaseSession, _user: LicensedUser) -> Response:
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    catalog = request.app.state.asset_catalog
    full_id = f"font:{font_id}"
    with catalog.mutation_lock:
        if catalog.fonts.entry(full_id) is None:
            raise HTTPException(status_code=404, detail="字体不存在。")
        for _project_id, document in saved_project_documents(database):
            if full_id in document_asset_ids(document):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="字体仍被仪表盘使用，请先替换并保存后再删除。",
                )
        catalog.fonts.delete(full_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
