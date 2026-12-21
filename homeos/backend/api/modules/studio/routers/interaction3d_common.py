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

from .interaction3d_studio import router as studio_additions_router
from ..interaction3d import stage_delivery as delivery
from ..interaction3d import studio_draft_scene as drafts
from ..interaction3d.access import (
    access_grant,
    module_components,
    require_access,
    require_scene_transfer,
    require_scene_viewer,
)
from ..interaction3d.climate import require_air_conditioner_model, validate_climate_command
from ..interaction3d.cover import require_curtain_model, validate_cover_command
from ..interaction3d.environment_command import APPLIANCE_EXTRA_KINDS, PANEL_EXTRAS
from ..interaction3d.game_console import fetch_switch_artwork, switch_artwork_url
from ..interaction3d.media_device import MEDIA_DEVICE_PROFILES
from ..interaction3d.render_cache import MAX_ENTRY_BYTES, cache_path, read_cache, write_cache
from ..interaction3d.scene_io import (
    current_scene_payload,
    decode_draft_document,
    load_scene_document,
    scene_path,
)
from ..interaction3d.speaker import SPEAKER_MODEL_TYPES
from ...agent.runtime.attribution import mark_local_control_for_request as mark_local
from ...home_assistant.ha.integration.connection_query import active_connection
from ...home_assistant.ha.integration.cover_memory import CoverMemory, memory_axis
from ...home_assistant.ha.integration.schema import HAServiceCallRequest
from ...home_assistant.ha.integration.service_call import ha_entity_conditions
from ...home_assistant.routers.service_call_http import dispatch_service_call_http
from ....config import Settings
from ....dependencies import (
    DatabaseSession,
    LicensedCachedSession,
    LicensedUser,
    LicensedViewer,
    require_viewer_project,
)
from ....platform.contracts.momentary_switch import MomentarySwitchBlocked
from ....platform.database.database import begin_read_snapshot
from ....platform.database.models import HAEntity, ProjectDraft
from ....platform.http.asset_paths import UPLOAD_CONTENT_TYPES, user_asset_file
from ....platform.http.frontend_resources import (
    MODIFIED_FRONTEND,
    FrontendIntegrityError,
    frontend_integrity_for,
    frontend_resource_url,
    verify_frontend_asset,
)
from ....platform.http.frontend_static import strip_auth_scene_assets
from ....platform.http.ha_source import require_ha_source
from ....platform.http.http_cache import request_etag_matches
from ....platform.runtime.atomic_write import restrict_private_file
from ....platform.security.request_origin import require_same_origin_write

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

_runtime_media_type_cache: dict[tuple[str, int], dict[str, str]] = {}

_STAGE_TEMPLATE_CACHE: dict[str, tuple[tuple[int, int], str]] = {}
