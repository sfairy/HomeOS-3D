"""影音播放列表路由（``/api/v1/system/media/*``）。

保留播放列表的启动 / 切歌 / 查询接口；影音场景预设与多房间编组接口已移除。
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import Depends, Query, Request
from pydantic import BeforeValidator

from ...license import features as feature_codes
from ....dependencies import license_feature
from ....platform.contracts.http.base import StrictModel
from ....platform.http.nest_router import NestRouter
from ....platform.http.validators import any_list, string_value
from ....platform.security.auth_context import require_user

router = NestRouter(
    prefix="/system",
    tags=["system"],
    dependencies=[license_feature(feature_codes.FEATURE_MEDIA)],
)


def _scene_service(request: Request):
    return request.app.state.media_scene


PlayerField = Annotated[str, BeforeValidator(string_value("player 须为字符串"))]
PlaylistItemsField = Annotated[
    list["MediaPlaylistItemDto"], BeforeValidator(any_list("items 须为数组"))
]


class MediaPlaylistItemDto(StrictModel):
    mediaContentId: str
    mediaContentType: str
    title: str | None = None


class MediaPlaylistStartDto(StrictModel):
    player: PlayerField
    items: PlaylistItemsField


class MediaPlayerRefDto(StrictModel):
    player: PlayerField


@router.post("/media/playlist/start")
async def start_playlist(
    payload: MediaPlaylistStartDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    items = [item.model_dump(exclude_none=True) for item in payload.items]
    return await _scene_service(request).start_playlist(payload.player, items)


@router.post("/media/playlist/next")
async def next_track(
    payload: MediaPlayerRefDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    return await _scene_service(request).next_track(payload.player)


@router.get("/media/playlist")
async def get_playlist(
    request: Request,
    player: str | None = Query(default=None),
    user: dict[str, Any] = Depends(require_user),
):
    return _scene_service(request).get_playlist(player)
