"""材质主题的 HTTP 接口（上游 `api/material_themes.py`）。

路由（前缀 ``/material-themes``，挂在 ``/api/v1`` 下）：

- ``GET    /material-themes``                清单；
- ``POST   /material-themes``                新建（201）；
- ``GET    /material-themes/{theme_id}``     读取完整主题（展示端与工作台共用）；
- ``PUT    /material-themes/{theme_id}``     更新（必须携带 `revision`，CAS）；
- ``DELETE /material-themes/{theme_id}``     删除（仍被仪表盘引用时 409）。

写操作成功后向项目修订通道广播一次，让已打开的展示端立即刷新，不必等下一次轮询。
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import Response

from ..dependencies import DatabaseSession, LicensedUser, LicensedViewer, viewer_asset_ids
from ..domains.backup.business_backup import restore_generation
from ..domains.studio3d.material_themes import (
    MaterialThemeConflict,
    MaterialThemeStore,
    theme_not_found,
)
from ..domains.studio3d.project_draft_ops import publish_material_themes_changed
from ..panel.asset_refs import projects_using_material_theme
from ..platform.core.http.diagnostics import ResourceHTTPError
from ..platform.core.http.errors import api_error

router = APIRouter(prefix="/material-themes", tags=["material-themes"])

#: 路径里的 id 允许省略 `mtheme:` 前缀（上游 `_theme_id`）。
_THEME_ID_PREFIX = "mtheme:"


def _store(request: Request) -> MaterialThemeStore:
    store = getattr(request.app.state, "material_themes", None)
    if store is None:  # pragma: no cover
        raise HTTPException(status_code=503, detail="材质主题库尚未就绪，请稍后重试。")
    return store


def _theme_id(path_id: str) -> str:
    """把路径里的 id 归一化成带前缀的完整 id（对齐上游 `_theme_id`）。

    前端**故意**把 `mtheme:` 去掉再请求（`material-theme-source` / 工作台都用
    `id.slice(7)`，上游同口径），因为冒号在路径段里虽然合法但容易在各类网关/日志
    处理中被二次编码。缺了这一步，`/{theme_id}` 会拿裸 hex 去匹配 `^mtheme:[0-9a-f]{32}$`，
    结果是**每次读取都 404**，而前端把 404 当「主题已删」静默降级 —— 表现为
    「材质主题选了不生效」，控制台只有一行 404，很难定位。
    """
    return path_id if path_id.startswith(_THEME_ID_PREFIX) else _THEME_ID_PREFIX + path_id


@router.get("")
def list_themes(
    request: Request,
    database: DatabaseSession,
    _viewer: LicensedViewer,
    for_deletion: bool = Query(default=False, alias="forDeletion"),
) -> dict:
    store = _store(request)
    try:
        items = [theme.as_summary() for theme in store.list_themes()]
        # 上游字段名为 `items`；保留 `themes` 别名兼容旧读取方。
        payload: dict = {"items": items, "themes": items}
        if for_deletion:
            # 删除确认页需要知道主题库是否刚被备份恢复过（revision 可能回退）。
            payload["restoreGeneration"] = restore_generation(database)
        return payload
    except ResourceHTTPError:
        raise
    except OSError as error:
        raise ResourceHTTPError(
            500, "theme-list", "材质主题列表读取失败，请检查存储状态后重试。", error
        ) from error


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_theme(request: Request, _user: LicensedUser) -> dict:
    store = _store(request)
    payload = await request.json()
    theme = await asyncio.to_thread(store.create, payload)
    await publish_material_themes_changed(request, None)
    return theme.as_document()


@router.get("/{theme_id}")
def read_theme(
    request: Request,
    theme_id: str,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    asset_id = _theme_id(theme_id)
    # 上游同口径：查看者白名单命中才放行（`None` = 不限制，登录会话走这一支）。
    allowed = viewer_asset_ids(database, viewer)
    if allowed is not None and asset_id not in allowed:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="该材质主题不属于当前中控仪表盘。")
    try:
        theme = _store(request).get(asset_id)
    except ResourceHTTPError:
        raise
    except OSError as error:
        raise ResourceHTTPError(
            500, "theme-read", "材质主题读取失败，请检查存储状态后重试。", error
        ) from error
    if theme is None:
        raise ResourceHTTPError(404, "theme-read", api_error("MATERIAL_THEME_NOT_FOUND"), missing=True)
    return theme.as_document()


@router.put("/{theme_id}")
async def update_theme(request: Request, theme_id: str, _user: LicensedUser) -> dict:
    store = _store(request)
    payload = await request.json()
    if isinstance(payload, dict) and "expectedRevision" in payload and "revision" not in payload:
        # 上游 0.9.6 契约使用 expectedRevision；存储层内部统一叫 revision。
        payload = {**payload, "revision": payload.get("expectedRevision")}
    try:
        theme = await asyncio.to_thread(store.update, _theme_id(theme_id), payload)
    except MaterialThemeConflict as error:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "MATERIAL_THEME_REVISION_CONFLICT",
                "message": "此主题已在其他窗口更新，请重新获取最新版本。",
                "revision": error.current,
            },
        ) from error
    await publish_material_themes_changed(request, None)
    return theme.as_document()


@router.delete("/{theme_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_theme(
    request: Request,
    theme_id: str,
    database: DatabaseSession,
    _user: LicensedUser,
    expected_revision: int | None = Query(default=None, alias="expectedRevision"),
    restore_generation_param: str | None = Query(default=None, alias="restoreGeneration"),
) -> Response:
    store = _store(request)
    asset_id = _theme_id(theme_id)
    current = store.get(asset_id)
    if current is None:
        raise theme_not_found()
    if expected_revision is None or not restore_generation_param:
        raise HTTPException(
            status_code=status.HTTP_428_PRECONDITION_REQUIRED,
            detail="缺少主题删除确认信息，未删除。请保留本地修改，刷新页面后重新确认。",
        )
    if current.revision != expected_revision or restore_generation_param != restore_generation(database):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "MATERIAL_THEME_REVISION_CONFLICT",
                "message": f"主题「{current.name}」已更新，未删除。请重新载入后再确认。",
                "currentRevision": current.revision,
            },
        )
    projects = await asyncio.to_thread(projects_using_material_theme, database, asset_id)
    if projects:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "MATERIAL_THEME_IN_USE",
                "message": "该主题仍被仪表盘引用，无法删除。",
                "projects": projects,
            },
        )
    await asyncio.to_thread(store.delete, asset_id)
    await publish_material_themes_changed(request, None)
    return Response(status_code=204)


__all__ = ["router"]
