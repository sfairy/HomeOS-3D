"""HA 媒体音箱广播管理路由（``/agent/ha-broadcast-speakers``）。

对齐 ``ha-broadcast-speakers.controller.js``：OwnerOnlyUser + agent feature 门禁；
GET 与试听前先观测请求来源地址（私网 IPv4 且 http 时作为 LAN 音频直链候选）。
"""

from __future__ import annotations

import logging
from typing import Any, NoReturn

from fastapi import Body, Depends, Request

from .config_store import BroadcastConfigError
from ...license import features as feature_codes
from ....dependencies import license_feature, owner_only_user
from ....platform.http.errors import BusinessException, ErrorCode
from ....platform.http.nest_router import NestRouter

logger = logging.getLogger("homeos.voice.ha_broadcast")

router = NestRouter(
    prefix="/agent/ha-broadcast-speakers",
    tags=["agent"],
    dependencies=[license_feature(feature_codes.FEATURE_AGENT)],
)

_SPEAKER_PATCH_KEYS = (
    "enabled",
    "areaId",
    "roomLabel",
    "dayVolume",
    "nightVolume",
    "quietHoursMuted",
    "restoreAfterPlay",
)


def _service(request: Request) -> Any:
    service = getattr(request.app.state, "ha_media_announce", None)
    if service is None:
        service = getattr(request.app.state, "ha_broadcast_speakers", None)
    if service is None:
        raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, "HA 音箱广播服务未启用")
    return service


def _raise(error: Exception) -> NoReturn:
    message = str(getattr(error, "message", None) or error)
    raise BusinessException(ErrorCode.VALIDATION_FAILED, message, 400)


@router.get("")
async def list_ha_broadcast_speakers(request: Request, _owner: Any = Depends(owner_only_user)):
    service = _service(request)
    service.observe_request_origin(request)
    return await service.list_config()


@router.put("/settings")
async def update_ha_broadcast_settings(
    request: Request,
    body: dict[str, Any] = Body(...),
    _owner: Any = Depends(owner_only_user),
):
    service = _service(request)
    try:
        return service.update_settings(body)
    except BroadcastConfigError as error:
        _raise(error)


@router.put("/{entity_id}")
async def upsert_ha_broadcast_speaker(
    entity_id: str,
    request: Request,
    body: dict[str, Any] | None = Body(default=None),
    _owner: Any = Depends(owner_only_user),
):
    service = _service(request)
    raw = body if isinstance(body, dict) else {}
    patch = {key: raw[key] for key in _SPEAKER_PATCH_KEYS if key in raw}
    try:
        return await service.upsert_speaker(entity_id, patch)
    except BroadcastConfigError as error:
        _raise(error)


@router.post("/{entity_id}/test")
async def test_ha_broadcast_speaker(
    entity_id: str,
    request: Request,
    body: dict[str, Any] | None = Body(default=None),
    _owner: Any = Depends(owner_only_user),
):
    service = _service(request)
    service.observe_request_origin(request)
    text = body.get("text") if isinstance(body, dict) and "text" in body else None
    try:
        return await service.test_speaker(entity_id, text)
    except BroadcastConfigError as error:
        _raise(error)


__all__ = ["router"]
