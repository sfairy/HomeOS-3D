# ruff: noqa: F401
"""3D 交互增量包的全部 HTTP 路由，统一挂在 /modules/interaction3d 前缀下。"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shutil
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from pydantic import Field
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool

from .ha.service_call_http import dispatch_service_call_http
from .interaction3d_studio import router as studio_additions_router
from ..config import Settings
from ..dependencies import (
    DatabaseSession,
    LicensedCachedSession,
    LicensedUser,
    LicensedViewer,
    require_viewer_project,
)
from ..domains.agent.runtime.attribution import mark_local_control_for_request as mark_local
from ..domains.contracts.momentary_switch import MomentarySwitchBlocked
from ..domains.ha.integration.connection_query import active_connection
from ..domains.ha.integration.cover_memory import CoverMemory, memory_axis
from ..domains.ha.integration.schema import HAServiceCallRequest
from ..domains.ha.integration.service_call import ha_entity_conditions
from ..domains.interaction3d import stage_delivery as delivery
from ..domains.interaction3d import studio_draft_scene as drafts
from ..domains.interaction3d.access import (
    access_grant,
    module_components,
    require_access,
    require_scene_transfer,
    require_scene_viewer,
)
from ..domains.interaction3d.climate import require_air_conditioner_model, validate_climate_command
from ..domains.interaction3d.cover import require_curtain_model, validate_cover_command
from ..domains.interaction3d.game_console import fetch_switch_artwork, switch_artwork_url
from ..domains.interaction3d.media_device import MEDIA_DEVICE_PROFILES
from ..domains.interaction3d.render_cache import MAX_ENTRY_BYTES, cache_path, read_cache, write_cache
from ..domains.interaction3d.scene_io import (
    current_scene_payload,
    decode_draft_document,
    load_scene_document,
    scene_path,
)
from ..domains.interaction3d.speaker import SPEAKER_MODEL_TYPES
from ..platform.core.db.database import begin_read_snapshot
from ..platform.core.db.models import HAEntity, ProjectDraft
from ..platform.core.http.asset_paths import UPLOAD_CONTENT_TYPES, user_asset_file
from ..platform.core.http.frontend_resources import (
    MODIFIED_FRONTEND,
    FrontendIntegrityError,
    frontend_integrity_for,
    frontend_resource_url,
    verify_frontend_asset,
)
from ..platform.core.http.frontend_static import strip_auth_scene_assets
from ..platform.core.http.ha_source import require_ha_source
from ..platform.core.http.http_cache import request_etag_matches
from ..platform.core.runtime.atomic_write import restrict_private_file
from ..platform.security.request_origin import require_same_origin_write

LOGGER = logging.getLogger("homeos.interaction3d")

SCENE_SOURCE_KEY = 'interaction3dSource'


def _binding_not_found(label: str) -> HTTPException:
    """统一「已保存的 3D 交互配置里找不到绑定」：带错误码供前端提示先保存。"""
    return HTTPException(
        403,
        detail={
            'code': 'INTERACTION3D_BINDING_NOT_FOUND',
            'message': f'此{label}在已保存的 3D 交互配置中不存在或已变更，请刷新页面后重试。',
            'deviceLabel': label,
        },
    )

#: 面板类控件的附加控制 dispatch 映射：设备类型 → (分区, 集合, 模型类型, 名称)。
PANEL_EXTRAS: dict[str, tuple[str, str, tuple[str, ...], str]] = {
    **{
        f'{kind}-extra': ('devices', profile['collection'], (profile['model_type'],), profile['label'])
        for kind, profile in MEDIA_DEVICE_PROFILES.items()
    },
    'speaker-extra': ('devices', 'speakers', tuple(SPEAKER_MODEL_TYPES), '智能音响'),
    'vacuum-extra': ('devices', 'vacuums', ('robotvacuum',), '扫地机'),
    'camera-extra': ('security', 'cameras', ('camera', 'outdoor-camera'), '摄像头'),
}
#: 全部设备附加控制类型集合。
APPLIANCE_EXTRA_KINDS = frozenset({
    'climate-extra',
    'airer-extra',
    'fan-extra',
    'exhaust-fan-extra',
    'purifier-extra',
    'water-heater-extra',
    'heating-boiler-extra',
    'device-extra',
    *PANEL_EXTRAS,
})

_runtime_media_type_cache: dict[tuple[str, int], dict[str, str]] = {}

_STAGE_TEMPLATE_CACHE: dict[str, tuple[tuple[int, int], str]] = {}
