"""材质纹理库的 HTTP 接口（上游 `api/materials.py`）。

路由（前缀 ``/materials``，挂在 ``/api/v1`` 下）：

- ``GET    /materials``                       内置 + 用户材质清单；
- ``POST   /materials/user``                  上传一张贴图（201）；
- ``GET    /materials/user/{hex}``            贴图本体（WebP）；
- ``GET    /materials/user/{hex}/thumb``      缩略图；
- ``DELETE /materials/user/{hex}``            删除（被主题引用时 409 ``MATERIAL_IN_USE``）。

鉴权口径与素材一致：读走 ``LicensedViewer``（配对后的展示端也能读），写走 ``LicensedUser``。
"""

from __future__ import annotations

import asyncio
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import FileResponse, Response

from ..studio3d.materials import (
    MATERIAL_CONTENT_TYPE,
    MATERIAL_HEX_ID,
    MAX_UPLOAD_BYTES,
    TEXTURE_NAME,
    THUMB_NAME,
    MaterialStore,
    material_response,
)
from ...license import features as feature_codes
from ....dependencies import LicensedUser, LicensedViewer, require_license_feature
from ....platform.contracts.material_contract import texture_ids
from ....platform.http.upload_stream import spool_upload

router = APIRouter(prefix="/materials", tags=["materials"])


def _store(request: Request) -> MaterialStore:
    store = getattr(request.app.state, "material_store", None)
    if store is None:  # pragma: no cover - 装配缺失时给出可诊断错误而不是 500
        raise HTTPException(status_code=503, detail="材质库尚未就绪，请稍后重试。")
    return store


@router.get("")
def list_materials(request: Request, _viewer: LicensedViewer) -> dict:
    store = _store(request)
    return {
        "builtin": [material_response(item) for item in store.builtin_materials()],
        "uploaded": [material_response(item) for item in store.list_uploaded()],
        "limits": {"maxUploadBytes": MAX_UPLOAD_BYTES},
    }


@router.post("/user", status_code=status.HTTP_201_CREATED)
async def upload_material(request: Request, _user: LicensedUser) -> dict:
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    store = _store(request)
    from urllib.parse import unquote

    header_name = unquote(request.headers.get("x-file-name", "") or "").strip()
    name = request.query_params.get("name", "") or header_name
    category = request.query_params.get("category", "")
    target = request.query_params.get("target", "standard")
    hex_id = uuid4().hex
    staging_dir = store.root / f".upload-{hex_id}"
    await asyncio.to_thread(staging_dir.mkdir, parents=True, exist_ok=True)
    staging = staging_dir / "source"
    try:
        await spool_upload(
            request,
            staging,
            limit=MAX_UPLOAD_BYTES,
            empty_detail="请选择需要上传的材质图片。",
        )
        record = await asyncio.to_thread(store.store, hex_id, name, category, target, staging)
    finally:
        def _cleanup_staging() -> None:
            for leftover in staging_dir.glob("*"):
                leftover.unlink(missing_ok=True)
            staging_dir.rmdir()

        await asyncio.to_thread(_cleanup_staging)

    await _notify(request)
    return material_response(record)


def _material_file(request: Request, hex_id: str, filename: str) -> FileResponse:
    if not MATERIAL_HEX_ID.fullmatch(hex_id):
        raise HTTPException(status_code=404, detail="材质不存在。")
    store = _store(request)
    path = store.item_dir(hex_id) / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="材质不存在。")
    return FileResponse(
        path,
        media_type=MATERIAL_CONTENT_TYPE,
        headers={"Cache-Control": "private, max-age=31536000, immutable"},
    )


@router.get("/user/{hex_id}")
def read_material(request: Request, hex_id: str, _viewer: LicensedViewer) -> Response:
    return _material_file(request, hex_id, TEXTURE_NAME)


@router.get("/user/{hex_id}/thumb")
def read_material_thumb(request: Request, hex_id: str, _viewer: LicensedViewer) -> Response:
    return _material_file(request, hex_id, THUMB_NAME)


@router.delete("/user/{hex_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_material(request: Request, hex_id: str, _user: LicensedUser) -> Response:
    if not MATERIAL_HEX_ID.fullmatch(hex_id):
        raise HTTPException(status_code=404, detail="材质不存在。")
    store = _store(request)
    material_id = f"mat:{hex_id}"
    themes = await asyncio.to_thread(_themes_using, request, material_id)
    if themes:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "MATERIAL_IN_USE",
                "message": "该材质仍被材质主题引用，无法删除。",
                "themes": themes,
            },
        )
    if not await asyncio.to_thread(store.remove, material_id):
        raise HTTPException(status_code=404, detail="材质不存在。")
    await _notify(request)
    return Response(status_code=204)


def _themes_using(request: Request, material_id: str) -> list[str]:
    """哪些主题引用了这条材质（删除前拦截，避免悬空引用）。"""
    themes_store = getattr(request.app.state, "material_themes", None)
    if themes_store is None:
        return []
    return [
        theme.name or theme.theme_id
        for theme in themes_store.list_themes()
        if material_id in texture_ids(theme.as_summary())
    ]


async def _notify(request: Request) -> None:
    """广播「材质库变了」。

    ``publish_material_themes_changed`` 是协程：不 ``await`` 就只会造出一个永远不会被
    调度的 coroutine —— 广播静默失效，同时留一条 "coroutine was never awaited" 警告。
    """
    from ..studio3d.project_draft_ops import publish_material_themes_changed

    await publish_material_themes_changed(request, None)

__all__ = ["router"]
