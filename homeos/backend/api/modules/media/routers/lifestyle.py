"""影音场景路由（``/api/v1/system/media/*``）。

对齐 Nest ``SystemLifestyleController`` 的 media 部分（voice 路由属感知域，
Phase 6 接入 ``AwarenessModule`` 后挂载到同一 router）。

守卫语义与 Nest 一致：
- ``GET media/scene/presets`` / ``GET media/playlist`` 仅需 JWT；
- 其余写操作叠加 ``RolesGuard`` + ``@Roles('admin','adult')``。
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import Depends, Query, Request
from pydantic import BeforeValidator

from ...license import features as feature_codes
from ....dependencies import license_feature
from ....platform.contracts.http.base import StrictModel
from ....platform.http.nest_router import NestRouter
from ....platform.http.validators import any_list, string_list, string_value
from ....platform.security.auth_context import require_user

router = NestRouter(
    prefix="/system",
    tags=["system"],
    dependencies=[license_feature(feature_codes.FEATURE_MEDIA)],
)

#: 媒体场景预设白名单：须覆盖 ``MediaSceneService.list_presets()`` 全部 id（含 ``off``），否则列表能返回却 apply 报「preset 无效」。
_MEDIA_SCENE_PRESETS = ("movie", "music", "gaming", "party", "sleep", "morning", "off")

def _scene_service(request: Request):
    return request.app.state.media_scene

def _validate_preset(value: Any) -> Any:
    if value is not None and value not in _MEDIA_SCENE_PRESETS:
        raise ValueError("preset 无效")
    return value

PresetField = Annotated[str, BeforeValidator(_validate_preset)]
MediaPlayersField = Annotated[
    list[str], BeforeValidator(string_list("mediaPlayers 须为数组", "mediaPlayers 每项须为字符串"))
]
LightsField = Annotated[
    list[str], BeforeValidator(string_list("lights 须为数组", "lights 每项须为字符串"))
]
PlayerField = Annotated[str, BeforeValidator(string_value("player 须为字符串"))]
PlaylistItemsField = Annotated[
    list["MediaPlaylistItemDto"], BeforeValidator(any_list("items 须为数组"))
]

class MediaSceneApplyDto(StrictModel):
    preset: PresetField
    mediaPlayers: MediaPlayersField | None = None
    lights: LightsField | None = None

class MediaPlaylistItemDto(StrictModel):
    mediaContentId: str
    mediaContentType: str
    title: str | None = None

class MediaPlaylistStartDto(StrictModel):
    player: PlayerField
    items: PlaylistItemsField

class MediaPlayerRefDto(StrictModel):
    player: PlayerField

class MediaGroupPlayersDto(StrictModel):
    players: Annotated[
        list[str], BeforeValidator(string_list("players 须为数组", "players 每项须为字符串"))
    ]

@router.get("/media/scene/presets")
async def list_media_scene_presets(
    request: Request, user: dict[str, Any] = Depends(require_user)
):
    return {"presets": _scene_service(request).list_presets()}

@router.post("/media/scene")
async def apply_media_scene(
    payload: MediaSceneApplyDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    return await _scene_service(request).apply_scene(
        payload.preset,
        {"mediaPlayers": payload.mediaPlayers, "lights": payload.lights},
    )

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

@router.post("/media/group/sync")
async def media_group_sync(
    payload: MediaGroupPlayersDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    return await _scene_service(request).group_sync(payload.players)

@router.post("/media/group/unjoin")
async def media_group_unjoin(
    payload: MediaGroupPlayersDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    return await _scene_service(request).unjoin(payload.players)
