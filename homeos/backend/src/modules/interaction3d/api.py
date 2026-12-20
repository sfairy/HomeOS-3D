"""3D 交互增量包的全部 HTTP 路由，统一挂在 /modules/interaction3d 前缀下。"""

from __future__ import annotations

import hashlib
import json
import logging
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

from . import stage_delivery as delivery
from . import studio_draft_scene as drafts
from .access import (
    access_grant,
    module_components,
    require_access,
    require_ha_source,
    require_scene_transfer,
    require_scene_viewer,
)
from .climate import require_air_conditioner_model, validate_climate_command
from .cover import require_curtain_model, validate_cover_command
from .game_console import fetch_switch_artwork, switch_artwork_url
from .media_device import MEDIA_DEVICE_PROFILES
from .momentary_switch import MomentarySwitchBlocked
from .render_cache import MAX_ENTRY_BYTES, cache_path, read_cache, write_cache
from .scene_io import current_scene_payload, decode_draft_document, load_scene_document, scene_path
from .speaker import SPEAKER_MODEL_TYPES
from .studio_additions import router as studio_additions_router
from ...api_payloads import HAServiceCallRequest
from ...config import Settings
from ...dependencies import (
    DatabaseSession,
    LicensedCachedSession,
    LicensedUser,
    LicensedViewer,
    require_viewer_project,
)
from ...domains.agent.runtime.attribution import mark_local_control_for_request as mark_local
from ...domains.ha.integration.connection_query import active_connection
from ...domains.ha.integration.cover_memory import CoverMemory, memory_axis
from ...domains.ha.integration.service_call import (
    ServiceCallRejected,
    execute_service_call,
    ha_entity_conditions,
)
from ...domains.studio3d.projects.schema import ProjectDraft
from ...platform.core.db.database import begin_read_snapshot
from ...platform.core.db.models import HAEntity
from ...platform.core.http.asset_paths import UPLOAD_CONTENT_TYPES, user_asset_file
from ...platform.core.http.frontend_resources import (
    MODIFIED_FRONTEND,
    FrontendIntegrityError,
    frontend_integrity_for,
    frontend_resource_url,
    verify_frontend_asset,
)
from ...platform.core.http.frontend_static import strip_auth_scene_assets
from ...platform.core.http.http_cache import request_etag_matches
from ...platform.core.runtime.atomic_write import restrict_private_file
from ...platform.security.request_origin import require_same_origin_write
from ...platform.security.viewer_scope import require_viewer_entity, revalidate_viewer

router = APIRouter(prefix='/modules/interaction3d', tags=['3D interaction'])
# 路由（配置诊断 / 按场景下发装饰模型）单独成文件，见 studio_additions.py。
router.include_router(studio_additions_router)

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


def _read_stage_template(index_path: Path) -> str | None:
    """读取 SPA 外壳原文；产物重建（mtime/size 变化）后自动失效。"""
    try:
        stat = index_path.stat()
    except OSError:
        return None
    fingerprint = (stat.st_mtime_ns, stat.st_size)
    cache_key = str(index_path)
    cached = _STAGE_TEMPLATE_CACHE.get(cache_key)
    if cached is not None and cached[0] == fingerprint:
        return cached[1]
    try:
        html = index_path.read_text(encoding='utf-8')
    except OSError:
        return None
    _STAGE_TEMPLATE_CACHE[cache_key] = (fingerprint, html)
    return html


def find_module_component(document: dict, component_id: str) -> dict | None:
    return next((component for _, component in module_components(document) if component.get('id') == component_id), None)


async def call_service(command: HAServiceCallRequest, request: Request, database, viewer) -> dict:
    del database  # 连接/实体读取在域内按同一 request 作用域完成，避免两次开库。
    require_ha_source(request, getattr(command, 'expected_ha_source', None))
    try:
        result = await execute_service_call(
            request,
            command,
            access_check=lambda session, entity_id: require_viewer_entity(session, viewer, entity_id),
        )
    except ServiceCallRejected as error:
        raise HTTPException(status_code=error.status_code, detail=error.detail) from error
    mark_local(request, command.entity_id)  # 归因：三条控制入口都要打
    # 控件操作单独成一条日志，并标出状态来源（本地 / 实时状态同步）。
    _global_log = getattr(request.app.state, 'global_log', None)
    if _global_log is not None:
        _global_log.append(
            'info',
            '仪表盘编辑器',
            '3D 控件',
            '控件操作已下发',
            context={
                'eventType': '控件操作',
                'phase': 'interaction3d-control',
                'code': 'INTERACTION3D_CONTROL',
                'state_source': 'local',
                'entityId': command.entity_id,
            },
        )
    return result

def component_properties(database, project_id: str | None, component_id: str | None) -> dict:
    if not project_id or not component_id:
        return {}
    draft = database.get(ProjectDraft, project_id)
    document = decode_draft_document(draft)
    if document is None:
        return {}
    component = find_module_component(document, component_id)
    return component.get('properties', {}) if component else {}


#: 场景快照 JSON 的解析缓存：键为 (路径, mtime_ns, size)，按文件变化自动失效。控制链路在线程池里解析，控制请求只读消费；会修改返回值的 GET 路由仍走load_scene_document 的独立解析，避免污染缓存。
_SCENE_DOCUMENT_CACHE_LIMIT = 8
_scene_document_cache: dict[tuple[str, int, int], dict] = {}


def _load_scene_document_cached(request: Request, scene_id: str) -> dict:
    """读场景快照并缓存解析结果；返回的 dict 只读，调用方不得修改。"""
    path = scene_path(request, scene_id)
    try:
        stat = path.stat()
    except OSError as error:
        raise HTTPException(409, detail='户型快照损坏或无法读取，请重新保存后再试。') from error
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    cached = _scene_document_cache.get(key)
    if cached is not None:
        return cached
    try:
        command = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError) as error:
        raise HTTPException(409, detail='户型快照损坏或无法读取，请重新保存后再试。') from error
    if not isinstance(command, dict):
        raise HTTPException(409, detail='户型快照损坏或无法读取，请重新保存后再试。')
    if len(_scene_document_cache) >= _SCENE_DOCUMENT_CACHE_LIMIT:
        _scene_document_cache.clear()
    _scene_document_cache[key] = command
    return command


def scene_snapshot(request: Request, database, scene_id: str) -> dict:
    snapshot = _load_scene_document_cached(request, scene_id)
    return (drafts.read_current_studio_draft_readonly(database) or snapshot)['scene']


def _read_component_properties(request: Request, project_id: str | None, component_id: str | None) -> dict:
    """线程内独立开库读取草稿属性；不把请求级 Session 带到线程池。"""
    with request.app.state.database.session_factory() as database:
        return component_properties(database, project_id, component_id)


def _read_scene_snapshot(request: Request, scene_id: str) -> dict:
    with request.app.state.database.session_factory() as database:
        return scene_snapshot(request, database, scene_id)


def _read_entity_device_id(request: Request, connection_id: str, entity_id: str, domain: str) -> str | None:
    if not entity_id:
        return None
    with request.app.state.database.session_factory() as database:
        entity = database.scalar(
            select(HAEntity).where(
                *ha_entity_conditions(connection_id, entity_id, domain=domain)
            )
        )
        return entity.device_id if entity is not None else None


def _read_connection_and_entity(request: Request, entity_id: str, domain: str):
    """一次线程内读连接 + 目标实体；ORM 对象在会话外使用前已 expunge。"""
    with request.app.state.database.session_factory() as database:
        connection = active_connection(database)
        entity = None
        if connection is not None:
            entity = database.scalar(
                select(HAEntity).where(
                    *ha_entity_conditions(connection.id, entity_id, domain=domain)
                )
            )
            if entity is not None:
                database.expunge(entity)
            database.expunge(connection)
        return connection, entity


async def component_properties_async(request: Request, project_id: str | None, component_id: str | None) -> dict:
    return await run_in_threadpool(_read_component_properties, request, project_id, component_id)


async def scene_snapshot_async(request: Request, scene_id: str) -> dict:
    return await run_in_threadpool(_read_scene_snapshot, request, scene_id)


async def active_connection_and_entity_async(request: Request, entity_id: str, domain: str):
    return await run_in_threadpool(_read_connection_and_entity, request, entity_id, domain)


async def primary_entity_device_id_async(request: Request, connection_id: str, entity_id: str, domain: str):
    return await run_in_threadpool(_read_entity_device_id, request, connection_id, entity_id, domain)

class Interaction3dControlRequest(HAServiceCallRequest):
    project_id: str = Field(default='', alias='projectId', max_length=128)
    component_id: str = Field(default='', alias='componentId', max_length=128)
    device_kind: str = Field(default='', alias='deviceKind', max_length=32)
    binding_id: str = Field(default='', alias='bindingId', max_length=128)
    binding_floor_id: str = Field(default='', alias='bindingFloorId', max_length=128)
    binding_model_id: str = Field(default='', alias='bindingModelId', max_length=128)


def _cache_principal(viewer) -> str:
    """渲染缓存的隔离维度：用户 id；拿不到时退回 ``'admin'``（单账号部署的既有行为）。"""
    user = getattr(viewer, 'user', None)
    user_id = str(getattr(user, 'id', '') or '').strip()
    return user_id or 'admin'


def light_history_scope(connection, viewer, project_id: str) -> str:
    principal = viewer.user
    if not project_id or principal is None or not principal.id or connection is None:
        return ''
    base_url = (connection.base_url or '').strip().rstrip('/')
    encrypted_token = connection.encrypted_access_token or ''
    if not (connection.is_active and connection.id and base_url and encrypted_token):
        return ''
    identity = [
        'i3d-light-history-v1',
        'user',
        principal.id,
        project_id,
        connection.id,
        base_url,
        hashlib.sha256(encrypted_token.encode('utf-8')).hexdigest(),
    ]
    return hashlib.sha256(json.dumps(identity, separators=(',', ':')).encode('utf-8')).hexdigest()


def stage_history_context(request: Request, viewer, scene_id: str, project_id: str) -> dict:
    """舞台首屏与切换来源时需要的历史作用域上下文。"""
    database = request.app.state.database.session_factory()
    with database:
        require_scene_viewer(request, database, viewer, scene_id, project_id)
        connection = active_connection(database)
        hub = getattr(request.app.state, 'state_hub', None)
        ha_source = hub.runtime_source_identity if hub is not None else ''
        context = {
            'haSource': ha_source,
            'lightHistoryScope': light_history_scope(connection, viewer, project_id),
        }
    scene_path(request, scene_id)
    return context


@router.post('/scenes', status_code=201)
def snapshot_scene(request: Request, database: DatabaseSession, _user: LicensedUser):
    require_same_origin_write(request)
    require_access(request)
    command = drafts.read_current_studio_draft(database)
    if command is None:
        raise HTTPException(409, detail='请先在 3D 户型图绘制中绘制并保存户型。')
    if not isinstance(command.get('scene'), dict):
        raise HTTPException(409, detail='户型数据为空，请先在 3D 户型图绘制中保存户型。')
    command[SCENE_SOURCE_KEY] = 'studio'
    scene_id = uuid4().hex
    folder = request.app.state.settings.data_dir / 'modules' / 'interaction3d' / 'scenes'
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f'{scene_id}.json'
    with path.open('x', encoding='utf-8') as output:
        json.dump(command, output, ensure_ascii=False)
    restrict_private_file(path)
    scene = command['scene']
    for floor in scene.get('floors', []):
        background = floor.get('scene', {}).get('background') or {}
        asset_id = str(background.get('assetId', '')).removeprefix('user:')
        asset = user_asset_file(request.app.state.settings.user_assets_dir.resolve(), asset_id)
        if not asset:
            continue
        suffix = asset.suffix.lower()
        shutil.copyfile(asset, folder / f'{scene_id}-{asset_id}{suffix}')
    prune_scene_snapshots(request, database)
    return {'sceneId': scene_id}


#: 场景快照保留份数：编辑器每次保存都会新建一份快照，并把每层户型底图整套复制过来（底图是照片级位图，单个项目几 MB 起），而在此之前没有任何清理入口 —— 长期使用会把磁盘吃满。只保留最近的若干份**且已不被任何项目引用**的快照。
SCENE_SNAPSHOT_KEEP = 5


def _collect_scene_ids(node: object, out: set[str]) -> None:
    """递归收集文档里出现的任何 ``sceneId``。

    比只认 ``模块 → 组件 → properties`` 路径更保守：宁可少删，也不能删掉一个仍在被
    引用的场景（那会让项目打不开户型）。
    """
    if isinstance(node, dict):
        for key, value in node.items():
            if key == 'sceneId' and isinstance(value, str) and value:
                out.add(value.removeprefix('user:'))
                continue
            _collect_scene_ids(value, out)
    elif isinstance(node, list):
        for item in node:
            _collect_scene_ids(item, out)


def referenced_scene_ids(request: Request, database: DatabaseSession) -> set[str] | None:
    """仍被项目草稿 / 编辑器草稿引用的场景 id；无法判定时返回 ``None``（调用方跳过清理）。"""
    try:
        documents = list(database.scalars(select(ProjectDraft.document_json)))
    except Exception:
        LOGGER.warning("读取项目草稿失败，无法判定场景引用", exc_info=True)
        return None
    referenced: set[str] = set()
    for document_json in documents:
        if not isinstance(document_json, str):
            continue
        try:
            _collect_scene_ids(json.loads(document_json), referenced)
        except ValueError:
            continue
    # 数据库里的草稿才是当前户型：漏掉它会把仍在使用的快照当垃圾清掉。
    _collect_scene_ids(drafts.read_current_studio_draft(database) or {}, referenced)
    return referenced


def prune_scene_snapshots(request: Request, database: DatabaseSession) -> None:
    """按 ``SCENE_SNAPSHOT_KEEP`` 清理旧快照及其底图副本（保留仍被引用的快照）。"""
    settings = request.app.state.settings
    folder = settings.data_dir / 'modules' / 'interaction3d' / 'scenes'
    if not folder.is_dir():
        return
    try:
        snapshots = sorted(
            (
                entry
                for entry in folder.glob('*.json')
                if entry.is_file() and re.fullmatch('[0-9a-f]{32}', entry.stem)
            ),
            key=lambda entry: entry.stat().st_mtime_ns,
            reverse=True,
        )
    except OSError:
        return
    stale = snapshots[SCENE_SNAPSHOT_KEEP:]
    if not stale:
        return
    # 项目草稿表的 document_json 是场景引用的唯一事实源。
    referenced = referenced_scene_ids(request, database)
    if referenced is None:
        LOGGER.warning("场景引用不可判定，跳过本次快照清理")
        return
    for entry in stale:
        scene_id = entry.stem
        if scene_id in referenced:
            continue
        try:
            entry.unlink()
        except OSError:
            continue
        # 底图副本形如 {scene_id}-{asset_id}.{ext}：快照没了它们就是纯占位。
        for copy in folder.glob(f'{scene_id}-*'):
            try:
                if copy.is_file():
                    copy.unlink()
            except OSError:
                continue
        LOGGER.info("已清理场景快照:%s", scene_id)


@router.get('/scenes/{scene_id}')
def get_scene(scene_id: str, request: Request, viewer: LicensedViewer, projectId: str = ''):
    require_scene_transfer(request, viewer, scene_id, projectId)
    command = load_scene_document(request, scene_id)
    delivery.inject_background_urls(command['scene'], scene_id, projectId)
    command.pop(SCENE_SOURCE_KEY, None)
    return delivery.scene_document_response(request, command, scene_id, projectId)


def _build_current_scene_entry(request: Request, database, scene_id: str, project_id: str, since: str) -> delivery.CurrentSceneEntry:
    reference = _load_scene_document_cached(request, scene_id)
    try:
        command = current_scene_payload(request, database, scene_id, reference, since=since)
        if not isinstance(command.get('scene'), dict):
            raise ValueError('missing scene')
        if command is reference:
            raise ValueError('saved source unavailable')
    except (OSError, ValueError, AttributeError) as error:
        if since:
            raise HTTPException(409, detail=delivery.SAVE_PENDING_DETAIL) from error
        command = None
    return delivery.build_current_scene_entry(command, reference, scene_id, project_id, SCENE_SOURCE_KEY)


@router.get('/scenes/{scene_id}/current')
def get_current_scene(scene_id: str, request: Request, database: DatabaseSession, viewer: LicensedViewer, projectId: str = '', since: str = ''):
    # 校验本身不读库：直接用请求级会话，不再为它单独开一个连接。
    require_scene_viewer(request, database, viewer, scene_id, projectId)
    return delivery.serve_current_scene(
        scene_path(request, scene_id),
        projectId,
        drafts.read_current_studio_draft_fingerprint(database),
        since,
        lambda: _build_current_scene_entry(request, database, scene_id, projectId, since),
    )


@router.get('/scenes/{scene_id}/background/{asset_id}')
def get_background(scene_id: str, asset_id: str, request: Request, viewer: LicensedViewer, projectId: str = ''):
    require_scene_transfer(request, viewer, scene_id, projectId)
    path = scene_path(request, scene_id)
    folder = path.parent
    if re.fullmatch('[0-9a-f]{32}', asset_id):
        for suffix, media_type in UPLOAD_CONTENT_TYPES.items():
            copy_path = folder / f'{scene_id}-{asset_id}{suffix}'
            if not copy_path.is_file():
                continue
            # 快照底图副本在建快照时一次写成、此后不再改写（文件名含场景 id 与资源 id）：可缓存，否则每次打开 3D 都要重新下载整张照片级底图。
            return FileResponse(copy_path, media_type=media_type, headers={'Cache-Control': 'private, max-age=86400'})
    settings = request.app.state.settings
    try:
        # 快照里没有底图副本时回退到用户资源，但只允许「当前草稿仍在引用」的图。
        with request.app.state.database.session_factory() as database:
            payload = drafts.read_current_studio_draft(database)
        scene = (payload or {}).get('scene') or {}
        referenced = any(
            str((floor.get('scene', {}).get('background') or {}).get('assetId', '')).removeprefix('user:') == asset_id
            for floor in scene.get('floors', [])
        )
        asset = user_asset_file(settings.user_assets_dir.resolve(), asset_id) if referenced else None
        if asset:
            return FileResponse(asset, headers={'Cache-Control': 'no-store'})
    except (OSError, ValueError, KeyError, AttributeError):
        # 回退失败最终会变成 404「底图不存在」，但那可能是一次真实的读库/读文件错误。不记日志的话，现场只能看到「图没了」，无从区分「确实没这张图」与「刚坏了」。
        LOGGER.warning('户型底图回退失败（将按不存在处理）asset=%s', asset_id, exc_info=True)
    raise HTTPException(404, detail='户型底图不存在。')


@router.get('/climate-capabilities')
@router.get('/water-heater-capabilities')
async def water_heater_capabilities(
        request: Request,
        database: DatabaseSession,
        viewer: LicensedViewer):
    """气候和热水器数值使用 HA 配置的显示单位。"""
    await run_in_threadpool(require_access, request)
    connection = active_connection(database)
    if connection is None:
        return {'temperatureUnit': None}
    import time

    now = time.monotonic()
    key = (connection.id, connection.base_url, connection.encrypted_access_token)
    cached = getattr(request.app.state, 'water_heater_units', None)
    if cached and cached[0] == key and now - cached[1] < 60:
        return {'temperatureUnit': cached[2]}

    from ...domains.ha.integration.client import HAClientError

    try:
        config = await (await request.app.state.studio_ha.client_for(connection)).test_connection(
            include_temperature_unit=True)
        unit = config.get('temperatureUnit')
    except HAClientError:
        unit = None
    unit = unit if unit in {'K', '°C', '°F'} else None
    request.app.state.water_heater_units = (key, now, unit)
    return {'temperatureUnit': unit}


@dataclass(frozen=True)
class _EnvironmentDeviceFlags:
    """环境类设备分支的布尔开关（由 device_kind / domain 派生）。"""

    is_climate_extra: bool
    is_bath_heater: bool
    is_airer: bool
    is_fan: bool
    is_exhaust: bool
    is_cover: bool
    is_water_heater: bool
    generic_device: bool
    extra_domain: bool
    is_purifier: bool
    is_window_opener: bool
    #: 环境「开门器」：绑定集合 ``doorOpeners``，实体是 ``switch.*``。
    is_door_opener: bool
    #: 取暖壁挂炉：主实体 ``climate.*``，绑定集合 ``heatingBoilers``。
    is_heating_boiler: bool


@dataclass
class _EnvironmentControlContext:
    """环境类设备控制上下文：绑定、实体状态与模型校验所需数据。"""

    name: str
    flags: _EnvironmentDeviceFlags
    bindings: list[dict]
    generic_bindings: list[tuple[dict, dict]]
    primary: dict | None
    valid_owners: list[dict]
    entity: HAEntity
    states: list[dict]


def _scene_has_model(scene: dict, bindings: list[dict], model_type: str | frozenset[str]) -> bool:
    """绑定的 modelId 是否仍能在户型对应楼层里找到指定类型的模型。

    ``model_type`` 可以是单个类型或类型集合（智能音响有音箱 / 长条 / 立式三种造型）。
    """
    allowed_types = frozenset({model_type}) if isinstance(model_type, str) else model_type
    return any(
        model.get('id') == binding.get('modelId') and model.get('type') in allowed_types
        for binding in bindings
        for floor in scene.get('floors', [])
        if floor.get('id') == binding.get('floorId')
        for model in floor.get('scene', {}).get('items', [])
    )


def _environment_device_flags(command: Interaction3dControlRequest) -> _EnvironmentDeviceFlags:
    """派生环境类设备分支的布尔开关。"""
    is_climate_extra = command.device_kind == 'climate-extra'
    is_bath_heater = command.device_kind == 'bath-heater'
    is_airer = command.device_kind in {'airer', 'airer-extra'}
    is_fan = command.device_kind in {'fan', 'fan-extra'}
    # 排气扇：主实体是 `switch.*` 或 `fan.*`，但语义与电风扇/净化器都不同。
    is_exhaust = command.device_kind in {'exhaust-fan', 'exhaust-fan-extra'}
    is_cover = command.domain == 'cover'
    # 开窗器：HA 里同样是 ``cover`` 域，但绑定集合、文案与模型校验都不同。
    is_window_opener = command.device_kind in {'window-opener', 'window-opener-extra'}
    # 开门器：宿主是户型里的门，实体是开关；与开窗器共用「开/关/停」心智但集合不同。
    is_door_opener = command.device_kind in {'door-opener', 'door-opener-extra'}
    is_heating_boiler = command.device_kind in {'heating-boiler', 'heating-boiler-extra'}
    is_water_heater = command.domain == 'water_heater' or command.device_kind == 'water-heater-extra'
    generic_device = command.device_kind == 'device-extra'
    extra_domain = command.device_kind in APPLIANCE_EXTRA_KINDS or command.device_kind in {
        'window-opener-extra',
        'door-opener-extra',
    }
    is_purifier = not (
        command.device_kind in PANEL_EXTRAS
        or is_climate_extra
        or is_bath_heater
        or is_airer
        or is_fan
        or is_exhaust
        or is_water_heater
        or generic_device
        or is_cover
        # 开门器的实体也是 switch 域，不排掉会被当成净化器兜底（文案与集合都会错）。
        or is_door_opener
        or is_heating_boiler
    ) and (command.domain == 'fan' or command.device_kind == 'purifier-extra')
    return _EnvironmentDeviceFlags(
        is_climate_extra=is_climate_extra,
        is_bath_heater=is_bath_heater,
        is_airer=is_airer,
        is_fan=is_fan,
        is_exhaust=is_exhaust,
        is_cover=is_cover,
        is_water_heater=is_water_heater,
        generic_device=generic_device,
        extra_domain=extra_domain,
        is_purifier=is_purifier,
        is_window_opener=is_window_opener,
        is_door_opener=is_door_opener,
        is_heating_boiler=is_heating_boiler,
    )


#: 设备类型 → (错误文案里的中文名, environment 集合名)；顺序即优先级。``None`` 表示该类型不独占集合，落到「空气净化器 / 空调」兜底。
_ENVIRONMENT_DEVICE_KINDS: tuple[tuple[str, str, str | None], ...] = (
    ('is_heating_boiler', '取暖壁挂炉', 'heatingBoilers'),
    ('is_climate_extra', '空调', 'airConditioners'),
    ('is_bath_heater', '浴霸', 'airConditioners'),
    ('is_airer', '晾衣架', 'airers'),
    ('is_fan', '电风扇', 'fans'),
    ('is_exhaust', '排气扇', 'exhaustFans'),
    ('is_water_heater', '热水器', 'waterHeaters'),
    ('generic_device', '设备', None),
    ('is_window_opener', '开窗器', 'windowOpeners'),
    ('is_door_opener', '开门器', 'doorOpeners'),
    ('is_cover', '窗帘', 'curtains'),
)


def _environment_device_kind(
    command: Interaction3dControlRequest, flags: _EnvironmentDeviceFlags
) -> tuple[str, str]:
    """设备中文名 + 绑定集合名；未识别类型按空气净化器/空调兜底。"""
    fallback = ('空气净化器', 'airPurifiers') if command.domain == 'fan' or flags.extra_domain else ('空调', 'airConditioners')
    for flag, label, collection in _ENVIRONMENT_DEVICE_KINDS:
        if getattr(flags, flag):
            return (label, collection or fallback[1])
    return fallback


def _environment_device_name(
    command: Interaction3dControlRequest, flags: _EnvironmentDeviceFlags
) -> str:
    """错误文案里使用的设备中文名。"""
    return _environment_device_kind(command, flags)[0]


def _environment_bindings_collection(
    command: Interaction3dControlRequest, flags: _EnvironmentDeviceFlags
) -> str:
    """按设备类型选择 environment 下的绑定集合名。"""
    return _environment_device_kind(command, flags)[1]


def _environment_declared_bindings(
    properties: dict, command: Interaction3dControlRequest, flags: _EnvironmentDeviceFlags
) -> list[dict]:
    """取控件声明的绑定列表，浴霸再按 climateType 过滤。"""
    collection = _environment_bindings_collection(command, flags)
    bindings = properties.get('environment', {}).get(collection, [])
    if flags.is_bath_heater:
        bindings = [binding for binding in bindings if binding.get('climateType') == 'bath-heater']
    return bindings


def _filter_environment_bindings(
    bindings: list[dict], command: Interaction3dControlRequest
) -> list[dict]:
    """按 binding_id / floor / model 过滤绑定；三者都未提供时原样返回。"""
    if not (command.binding_id or command.binding_floor_id or command.binding_model_id):
        return bindings
    return [
        binding
        for binding in bindings
        if (not command.binding_id or binding.get('id') == command.binding_id)
        and (not command.binding_floor_id or binding.get('floorId') == command.binding_floor_id)
        and (not command.binding_model_id or binding.get('modelId') == command.binding_model_id)
    ]


def _primary_environment_binding(
    bindings: list[dict], command: Interaction3dControlRequest, flags: _EnvironmentDeviceFlags
) -> dict | None:
    """主绑定：extra 分支没有主实体。"""
    if flags.extra_domain:
        return None
    return next((binding for binding in bindings if binding.get('entityId') == command.entity_id), None)


def _extra_environment_owners(
    bindings: list[dict], command: Interaction3dControlRequest, flags: _EnvironmentDeviceFlags
) -> list[dict]:
    """附加实体所属的绑定列表（仅 extra 分支）。"""
    if not flags.extra_domain:
        return []
    return [
        binding
        for binding in bindings
        if any(extra.get('entityId') == command.entity_id for extra in binding.get('extraControls', []))
    ]


@dataclass(frozen=True)
class _EnvironmentBindingScope:
    """模型校验所需的绑定视图：声明绑定、通用设备画像与主绑定。"""

    flags: _EnvironmentDeviceFlags
    bindings: list[dict]
    generic_bindings: list[tuple[dict, dict]]
    primary: dict | None


#: 走「空调族模型校验」的设备：`(flag 名, 允许的 model_type)`，顺序即优先级。
_ENVIRONMENT_MODEL_TYPES: tuple[tuple[str, tuple[str, ...] | str], ...] = (
    ('is_fan', ('fan', 'ceiling-fan')),
    ('is_exhaust', 'exhaust-fan'),
    ('is_purifier', 'airpurifier'),
    ('is_water_heater', ('storagewaterheater', 'gaswaterheater')),
)


def _model_check_bindings(scope: _EnvironmentBindingScope, owner: dict | None) -> list[dict]:
    """校验对象：附加实体只看 owner，否则看整组声明绑定。"""
    return [owner] if owner else scope.bindings


def _model_check_entity_id(command: Interaction3dControlRequest, owner: dict | None) -> str:
    """错误文案里指向的实体 id（与校验对象保持一致）。"""
    return owner.get('entityId', '') if owner else command.entity_id


def _require_environment_binding_model(
    command: Interaction3dControlRequest,
    scene: dict,
    scope: _EnvironmentBindingScope,
    owner: dict | None = None,
) -> None:
    """校验绑定（含附加实体 owner）对应模型是否仍存在于户型中。"""
    try:
        _require_binding_model_by_kind(command, scene, scope, owner)
    except (ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error


def _require_binding_model_by_kind(
    command: Interaction3dControlRequest,
    scene: dict,
    scope: _EnvironmentBindingScope,
    owner: dict | None,
) -> None:
    """按设备类型分派到对应的模型校验器。"""
    flags = scope.flags
    panel_owner = PANEL_EXTRAS.get(command.device_kind)
    if panel_owner:
        _, _, model_types, label = panel_owner
        target = owner or scope.primary
        if target is None:
            raise ValueError('附加实体绑定缺失。')
        models = [
            model
            for floor in scene.get('floors', [])
            if floor.get('id') == target.get('floorId')
            for model in floor.get('scene', {}).get('items', [])
            if model.get('id') == target.get('modelId')
        ]
        if len(models) != 1 or models[0].get('type') not in model_types:
            raise HTTPException(409, detail=f'{label}模型已移除，请重新选择。')
        return
    if flags.is_heating_boiler:
        binding = owner or scope.primary
        if binding is None:
            raise ValueError('取暖壁挂炉绑定缺失。')
        require_air_conditioner_model(
            [binding],
            binding.get('entityId', ''),
            scene,
            model_type='heating-boiler',
        )
        return
    if flags.generic_device:
        from .device import require_device_model

        if owner is None:
            raise ValueError('设备绑定缺失。')
        profile = next(profile for profile, binding in scope.generic_bindings if binding is owner)
        require_device_model(owner, scene, profile['model_type'])
        return
    if flags.is_window_opener:
        from .window import require_window_model

        target = owner or scope.primary
        if target is None:
            raise ValueError('开窗器绑定缺失。')
        require_window_model(target, scene)
        return
    if flags.is_airer:
        target = owner or scope.primary
        if target is None:
            raise ValueError('晾衣架绑定缺失。')
        require_curtain_model([target], target['entityId'], scene, model_type='airer')
        return
    for flag, model_type in _ENVIRONMENT_MODEL_TYPES:
        if not getattr(flags, flag):
            continue
        require_air_conditioner_model(
            _model_check_bindings(scope, owner),
            _model_check_entity_id(command, owner),
            scene,
            model_type=model_type,
        )
        return
    (require_curtain_model if flags.is_cover else require_air_conditioner_model)(
        _model_check_bindings(scope, owner),
        _model_check_entity_id(command, owner),
        scene,
    )


def _read_project_document(request: Request, project_id: str) -> dict | None:
    with request.app.state.database.session_factory() as database:
        draft = database.get(ProjectDraft, project_id)
        return decode_draft_document(draft)


def _validate_environment_command(
    command: Interaction3dControlRequest,
    name: str,
    flags: _EnvironmentDeviceFlags,
    bindings: list[dict],
    states: list[dict],
    *,
    properties: dict | None = None,
    cover_document: dict | None = None,
) -> None:
    """按设备类型分发到空调 / 窗帘 / 热水器 / 净化器的命令参数校验。"""
    state_row = states[0] if states else None
    if flags.is_water_heater:
        from .water_heater import validate_water_heater_command

        validate_water_heater_command(command.service, command.data, state_row)
    elif flags.is_cover:
        from .cover import resolve_cover_context

        dream = (
            any(
                binding.get('entityId') == command.entity_id and binding.get('coverKind') == 'dream'
                for binding in bindings
            )
            or (properties or {}).get('coverKind') == 'dream'
        )
        directions, standard_rail = resolve_cover_context(
            cover_document,
            properties,
            command.entity_id,
            command.service,
            dream_blades=dream,
        )
        motor_reversed = None if len(directions) > 1 else (True in directions)
        validate_cover_command(
            command.service,
            command.data,
            state_row,
            dream=dream,
            motor_reversed=motor_reversed,
            standard_rail=standard_rail,
            airer=flags.is_airer,
            window=flags.is_window_opener,
            door=bool(getattr(flags, 'is_door_opener', False)),
        )
    elif flags.is_exhaust:
        # 排气扇主实体：switch 只允许开关，fan 额外允许 set_percentage；其余 422。
        if command.domain == 'switch':
            allowed_services = {'turn_on', 'turn_off'}
        elif command.domain == 'fan':
            allowed_services = {'turn_on', 'turn_off', 'set_percentage'}
        else:
            raise HTTPException(422, detail=f'{name}主实体只支持 switch 或 fan。')
        if command.service not in allowed_services:
            raise HTTPException(422, detail=f'{name}只支持开关' + ('控制。' if command.domain == 'switch' else '与风速控制。'))
    elif command.domain == 'fan':
        from .purifier import validate_purifier_command

        validate_purifier_command(command.service, command.data, state_row, name=name)
    else:
        validate_climate_command(command.service, command.data, state_row)


async def _control_computer_power(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """电脑电源实体分支（`api.py`）。

    前端电源键下发 ``deviceKind='computer'``；``powerEntityId`` 是电脑的顶层
    字段、不进 ``extraControls``，因此必须单独校验“当前电脑的电源实体 + 只允许
    开关服务 + 实体仍在线”，四条错误文案与一致。
    """
    if not command.project_id or not command.component_id:
        raise HTTPException(422, detail='电脑控制缺少仪表盘或控件信息。')
    require_viewer_project(viewer, command.project_id)
    if command.domain not in {'switch', 'input_boolean'} or command.service not in {
        'turn_on',
        'turn_off',
    }:
        raise HTTPException(422, detail='电脑只支持开关电源控制。')
    properties = await component_properties_async(request, command.project_id, command.component_id)
    bindings = [
        binding
        for binding in properties.get('devices', {}).get('computers', [])
        if binding.get('powerEntityId') == command.entity_id
    ]
    # 绑定范围收窄到“当前仪表盘 + 当前控件”（等价 `scoped_control_bindings`）。
    bindings = _filter_environment_bindings(bindings, command)
    if not bindings:
        raise _binding_not_found('电脑')
    binding = bindings[0]
    scene_id = properties.get('sceneId', '')
    try:
        scene = await scene_snapshot_async(request, scene_id)
        from .device import require_device_model

        require_device_model(binding, scene, 'computer')
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error
    connection, entity = await active_connection_and_entity_async(
        request, command.entity_id, command.domain
    )
    if connection is None:
        raise HTTPException(409, detail='请先配置 Home Assistant 连接。')
    if entity is None:
        raise HTTPException(404, detail='电脑电源实体不存在、已禁用或已失联。')
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})
    state_row = states[0] if states else None
    if (
        not state_row
        or state_row.get('available') is False
        or state_row.get('state') in (None, '', 'unknown', 'unavailable')
    ):
        raise HTTPException(409, detail='电脑电源状态不可用，请稍后重试。')
    return await call_service(command, request, database, viewer)


async def _control_extra_environment_entity(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
    context: _EnvironmentControlContext,
    connection,
) -> dict:
    """附加实体分支：逐个校验归属与命令参数，首个通过的下发。"""
    from .purifier import validate_extra_command

    flags = context.flags
    entity = context.entity
    states = context.states
    failures: list[HTTPException] = []
    panel_owner = PANEL_EXTRAS.get(command.device_kind)
    for owner in context.valid_owners:
        try:
            extra = next(
                (
                    item
                    for item in owner.get('extraControls', [])
                    if item.get('entityId') == command.entity_id
                ),
                None,
            )
            if extra is not None:
                if extra.get('independent') is True:
                    if 'sourceDeviceId' in extra or not (
                        command.binding_id and command.binding_floor_id and command.binding_model_id
                    ):
                        raise HTTPException(
                            403, detail='独立实体需要明确的弹窗绑定，请刷新后重试。'
                        )
                elif extra.get('sourceDeviceId'):
                    source_id = extra['sourceDeviceId']
                    if source_id not in {
                        device.get('deviceId') for device in owner.get('extraDevices', [])
                    } or entity.device_id != source_id:
                        raise HTTPException(
                            403, detail='附加实体已不属于所选来源设备，请重新绑定。'
                        )
                elif (
                    flags.generic_device
                    or flags.is_exhaust
                    or flags.is_fan
                    or flags.is_purifier
                    or flags.is_water_heater
                    or (flags.is_climate_extra and owner.get('climateType') == 'bath-heater')
                ) and owner.get('deviceId'):
                    if not owner.get('deviceId') or entity.device_id != owner['deviceId']:
                        raise HTTPException(403, detail='此实体不属于当前绑定设备，请重新选择。')
                else:
                    primary_id = owner.get('entityId', '')
                    if panel_owner and owner.get('cameraSource') == 'go2rtc':
                        raise HTTPException(403, detail='视频地址没有主设备，请添加关联设备。')
                    primary_entity = None
                    if primary_id:
                        primary_domain = (
                            primary_id.split('.')[0]
                            if panel_owner
                            or (flags.is_climate_extra and owner.get('climateType') == 'bath-heater')
                            else 'climate'
                            if flags.is_climate_extra or flags.is_heating_boiler
                            else 'cover'
                            if flags.is_airer
                            else 'water_heater'
                            if flags.is_water_heater
                            else 'fan'
                        )
                        _primary_connection, primary_entity = await active_connection_and_entity_async(
                            request, primary_id, primary_domain
                        )
                    if (
                        primary_entity is None
                        or not primary_entity.device_id
                        or entity.device_id != primary_entity.device_id
                    ):
                        raise HTTPException(
                            403, detail=f'附加实体已不属于当前{context.name}，请重新绑定。'
                        )
            validate_extra_command(extra, command.domain, command.service, command.data, states[0] if states else None)
        except HTTPException as error:
            failures.append(error)
        else:
            return await call_service(command, request, database, viewer)
    raise failures[0]


async def _control_speaker(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """智能音响分支：校验绑定、模型与命令参数后下发。"""
    from .speaker import SPEAKER_MODEL_TYPES, validate_speaker_command

    if command.domain != 'media_player' or not command.project_id or not command.component_id:
        raise HTTPException(422, detail='智能音响控制缺少仪表盘、控件或媒体实体信息。')
    require_viewer_project(viewer, command.project_id)
    properties = await component_properties_async(request, command.project_id, command.component_id)
    matches = [
        binding
        for binding in properties.get('devices', {}).get('speakers', [])
        if binding.get('entityId') == command.entity_id
    ]
    if not matches:
        raise _binding_not_found('智能音响')
    scene_id = properties.get('sceneId', '')
    try:
        scene = await scene_snapshot_async(request, scene_id)
        valid = _scene_has_model(scene, matches, SPEAKER_MODEL_TYPES)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error
    if not valid:
        raise HTTPException(409, detail='智能音响模型已失联，请重新配置。')
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})
    validate_speaker_command(command.service, command.data, states[0] if states else None)
    return await call_service(command, request, database, viewer)


def _require_media_binding_identity(command: Interaction3dControlRequest) -> None:
    """投影仪没有屏幕，只能靠「这台模型」定位。三个绑定身份缺一就分不清是哪一台。"""
    if command.device_kind == 'projector' and not (
        command.binding_id and command.binding_floor_id and command.binding_model_id
    ):
        raise HTTPException(422, detail='投影仪控制缺少绑定身份。')


def _bare_binding_id(binding_id: str | None, device_kind: str | None) -> str:
    """剥掉舞台内部定位键前缀（``television:<id>``），兼容缓存中的旧运行时。"""
    value = str(binding_id or '')
    prefix = f'{device_kind}:' if device_kind else ''
    return value[len(prefix):] if prefix and value.startswith(prefix) else value


def _match_media_bindings(
    bindings: list[dict],
    command: Interaction3dControlRequest,
) -> list[dict]:
    """先按实体筛；命令带了任意绑定身份字段时再逐字段收窄（投影仪必须带齐三项）。"""
    power_command = command.service in {'turn_on', 'turn_off'}
    matches = [
        binding
        for binding in bindings
        if (
            (binding.get('powerEntityId') or binding.get('entityId'))
            if power_command
            else binding.get('entityId')
        )
        == command.entity_id
    ]
    requested_binding_id = _bare_binding_id(command.binding_id, command.device_kind)
    return [
        binding
        for binding in matches
        if (not requested_binding_id or binding.get('id') == requested_binding_id)
        and (not command.binding_floor_id or binding.get('floorId') == command.binding_floor_id)
        and (not command.binding_model_id or binding.get('modelId') == command.binding_model_id)
    ]


async def _control_television(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """媒体设备分支：电视与投影仪共用绑定、模型与 supported_features 校验。"""
    profile = MEDIA_DEVICE_PROFILES.get(command.device_kind) or MEDIA_DEVICE_PROFILES['television']
    label = profile['label']
    _require_media_binding_identity(command)
    if not command.project_id or not command.component_id:
        raise HTTPException(422, detail=f'{label}控制缺少仪表盘或控件信息。')
    require_viewer_project(viewer, command.project_id)
    properties = await component_properties_async(request, command.project_id, command.component_id)
    bindings = properties.get('devices', {}).get(profile['collection'], [])
    power_command = command.service in {'turn_on', 'turn_off'}
    matches = _match_media_bindings(bindings, command)
    if not matches:
        raise _binding_not_found(label)
    scene_id = properties.get('sceneId', '')
    try:
        scene = await scene_snapshot_async(request, scene_id)
        valid = _scene_has_model(scene, matches, profile['model_type'])
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error
    if not valid:
        raise HTTPException(409, detail=f'{label}模型已失联，请重新配置。')
    media_features = {
        'turn_on': 128,
        'turn_off': 256,
        'media_previous_track': 16,
        'media_next_track': 32,
        'media_play': 16384,
        'media_pause': 1,
    }
    if (
        command.domain not in {'switch', 'media_player'}
        or command.service not in media_features
        or command.data
        or (command.domain == 'switch' and not power_command)
    ):
        raise HTTPException(422, detail=f'{label}不支持此控制操作或参数。')
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})
    state = states[0] if states else {}
    if state.get('available') is False or state.get('state') in {None, '', 'unknown', 'unavailable'}:
        raise HTTPException(409, detail=f'{label}电源状态不可用，请稍后重试。')
    if command.domain == 'media_player':
        features = state.get('attributes', {}).get('supported_features', 0)
        if not isinstance(features, int) or isinstance(features, bool) or not features & media_features[command.service]:
            raise HTTPException(422, detail='此媒体实体不支持该操作。')
        if not power_command and state.get('state') in {'off', 'standby'}:
            raise HTTPException(409, detail=f'请先开启{label}。')
    return await call_service(command, request, database, viewer)


async def _control_lock(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """门锁分支：校验绑定模型、实体归属与命令参数。"""
    from .lock import require_lock_model, validate_lock_command

    if command.domain != 'lock' or not command.project_id or not command.component_id:
        raise HTTPException(422, detail='门锁控制缺少仪表盘或控件信息。')
    require_viewer_project(viewer, command.project_id)
    properties = await component_properties_async(request, command.project_id, command.component_id)
    binding = next(
        (
            entry
            for entry in properties.get('security', {}).get('locks', [])
            if entry.get('entityId') == command.entity_id
        ),
        None,
    )
    if not binding:
        raise _binding_not_found('门锁')
    scene_id = properties.get('sceneId', '')
    try:
        require_lock_model(binding, await scene_snapshot_async(request, scene_id))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取。') from error
    _connection, entity = await active_connection_and_entity_async(request, command.entity_id, 'lock')
    if not entity:
        raise HTTPException(404, detail='门锁实体不存在、已禁用或已失联。')
    if binding.get('deviceId') and entity.device_id != binding['deviceId']:
        raise HTTPException(403, detail='门锁实体已不属于所选设备，请重新绑定。')
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})
    validate_lock_command(command.service, command.data, states[0] if states else None)
    return await call_service(command, request, database, viewer)


def _generic_device_bindings(properties: dict, flags) -> tuple[list[dict], list[tuple[dict, dict]]]:
    """通用设备分支：摊平 ``devices`` 下各 collection，同时保留 ``(profile, binding)``。"""
    if not flags.generic_device:
        return [], []
    from .device import DEVICE_PROFILES

    pairs = [
        (profile, binding)
        for profile in DEVICE_PROFILES.values()
        for binding in properties.get('devices', {}).get(profile['collection'], [])
    ]
    return [binding for _, binding in pairs], pairs


def _valid_environment_owners(
    command: Interaction3dControlRequest,
    scene: dict,
    scope: _EnvironmentBindingScope,
    owners: list[dict],
) -> list[dict]:
    """附加实体逐个校验模型；一个都不合法时抛第一个错误（保留最具体的文案）。"""
    failures: list[HTTPException] = []
    valid: list[dict] = []
    for owner in owners:
        try:
            _require_environment_binding_model(command, scene, scope, owner)
        except HTTPException as error:
            failures.append(error)
        else:
            valid.append(owner)
    if not valid:
        raise failures[0]
    return valid


def _primary_entity_mismatch(primary: dict | None, flags, entity) -> bool:
    """主实体是否已不属于绑定设备（只对带 deviceId 的净化器/热水器/浴霸强制）。"""
    if primary is None or not primary.get('deviceId'):
        return False
    if not (
        flags.is_purifier
        or flags.is_water_heater
        or flags.is_heating_boiler
        or primary.get('climateType') == 'bath-heater'
    ):
        return False
    return entity.device_id != primary['deviceId']


async def _dispatch_environment_command(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
    primary: dict | None,
    flags,
) -> dict:
    """下发命令并维护窗帘行程记忆：失败不记目标位置（否则动画会朝没发生的位移跑）。"""
    # 点动开关：下发前先过防重发闸门。放在这里而不是各分支里，是因为「门机 / 点动窗帘」都走这条统一下发路径。
    momentary_press = _begin_momentary_press(request, primary, command.entity_id)
    memory, ticket = _begin_cover_memory(request, command, primary, flags)
    try:
        result = await call_service(command, request, database, viewer)
    except BaseException:
        if momentary_press is not None:
            _finish_momentary_press(request, command.entity_id)
        if memory is not None:
            memory.complete(ticket, ok=False)
        raise
    if momentary_press is not None:
        _finish_momentary_press(request, command.entity_id)
    if memory is not None:
        memory.complete(ticket, ok=True)
        await _publish_cover_memory_changed(request, command.entity_id)
    return result


def _momentary_guard(request: Request):
    """取点动开关闸门；没有状态中枢时返回 ``None``（单测 / 早期启动）。"""
    hub = getattr(request.app.state, 'studio_ha', None)
    return getattr(getattr(hub, 'state_hub', None), 'momentary_switches', None)


def _begin_momentary_press(request: Request, primary: dict | None, entity_id: str):
    """点动型绑定的下发前登记。非点动型 / 没闸门时返回 ``None``。

    拒绝时给 409 + 一句能指导用户的话：只说「操作失败」会让用户以为按钮坏了而连点，
    那正好会把门机打到反向。
    """
    if not isinstance(primary, dict) or primary.get('switchMode') != 'momentary':
        return None
    guard = _momentary_guard(request)
    if guard is None:
        return None
    try:
        guard.press(entity_id)
    except MomentarySwitchBlocked as error:
        raise HTTPException(
            409,
            detail='点动型开关尚未复位，请等待设备回报后再试。',
        ) from error
    return guard


def _finish_momentary_press(request: Request, entity_id: str) -> None:
    """下发完成（无论成败）：关闭发送窗口，等待状态回报。"""
    guard = _momentary_guard(request)
    if guard is not None:
        guard.dispatched(entity_id)


async def _control_environment_device(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """风扇 / 窗帘 / 空调 / 热水器 / 净化器 / 通用设备分支的校验与下发编排。"""
    flags = _environment_device_flags(command)
    panel_owner = PANEL_EXTRAS.get(command.device_kind)
    name = panel_owner[3] if panel_owner else _environment_device_name(command, flags)
    if not command.project_id or not command.component_id:
        raise HTTPException(422, detail=f'{name}控制缺少仪表盘或控件信息。')
    require_viewer_project(viewer, command.project_id)
    properties = await component_properties_async(request, command.project_id, command.component_id)
    bindings, generic_bindings = _generic_device_bindings(properties, flags)
    if flags.is_heating_boiler:
        if command.device_kind == 'heating-boiler' and command.domain != 'climate':
            raise HTTPException(422, detail='取暖壁挂炉必须使用 climate 主实体。')
        if not (command.binding_id and command.binding_floor_id and command.binding_model_id):
            raise HTTPException(422, detail='取暖壁挂炉控制缺少模型绑定，请重新打开 3D 交互。')
    if panel_owner:
        if not (command.binding_id and command.binding_floor_id and command.binding_model_id):
            raise HTTPException(422, detail=f'{name}附加控制缺少绑定身份。')
        group, collection = panel_owner[0], panel_owner[1]
        bindings = properties.get(group, {}).get(collection, [])
    elif not flags.generic_device:
        bindings = _environment_declared_bindings(properties, command, flags)
    bindings = _filter_environment_bindings(bindings, command)
    primary = _primary_environment_binding(bindings, command, flags)
    owners = _extra_environment_owners(bindings, command, flags)
    if not primary and not owners:
        raise _binding_not_found('浴霸' if flags.is_bath_heater else name)
    scene_id = properties.get('sceneId', '')
    try:
        scene = await scene_snapshot_async(request, scene_id)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error

    scope = _EnvironmentBindingScope(
        flags=flags, bindings=bindings, generic_bindings=generic_bindings, primary=primary
    )
    valid_owners: list[dict] = []
    if flags.extra_domain:
        valid_owners = _valid_environment_owners(command, scene, scope, owners)
    else:
        _require_environment_binding_model(command, scene, scope)
    connection, entity = await active_connection_and_entity_async(request, command.entity_id, command.domain)
    if connection is None:
        raise HTTPException(409, detail='请先配置 Home Assistant 连接。')
    if entity is None:
        raise HTTPException(404, detail=f'{name}实体不存在、已禁用或已失联。')
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})

    if flags.extra_domain:
        return await _control_extra_environment_entity(
            command,
            request,
            database,
            viewer,
            _EnvironmentControlContext(
                name=name,
                flags=flags,
                bindings=bindings,
                generic_bindings=generic_bindings,
                primary=primary,
                valid_owners=valid_owners,
                entity=entity,
                states=states,
            ),
            connection,
        )
    if _primary_entity_mismatch(primary, flags, entity):
        raise HTTPException(403, detail='主实体已不属于当前绑定设备，请重新绑定。')
    cover_document = None
    if flags.is_cover and command.project_id:
        try:
            cover_document = await run_in_threadpool(_read_project_document, request, command.project_id)
        except Exception:
            cover_document = None
    _validate_environment_command(
        command,
        name,
        flags,
        bindings,
        states,
        properties=properties,
        cover_document=cover_document,
    )
    return await _dispatch_environment_command(command, request, database, viewer, primary, flags)


#: 命令 → 目标位置（``None`` 表示「不改变行程」：停止 / 开合 / 只调叶片）。
_COVER_TARGET_SERVICES = {
    'open_cover': 100.0,
    'close_cover': 0.0,
}


def _cover_target(command: Interaction3dControlRequest) -> float | None:
    """从命令里取本次下发的目标行程（0–100），取不到就返回 ``None``。"""
    if command.service in _COVER_TARGET_SERVICES:
        return _COVER_TARGET_SERVICES[command.service]
    if command.service == 'set_cover_position':
        raw = (command.data or {}).get('position')
        # 先挡掉 ``None``：``float(None)`` 会抛 TypeError，虽被下面的 except 接住，但那是"用异常兜底"，不是"这里本来就没有值"。分开写两者语义也更清楚。
        if raw is None:
            return None
        try:
            value = float(raw)
        except (TypeError, ValueError):
            return None
        return max(0.0, min(100.0, value))
    return None


def _begin_cover_memory(request: Request, command: Interaction3dControlRequest, primary: dict | None, flags) -> tuple[CoverMemory | None, str]:
    """在下发**之前**登记这次行程（供 ``complete`` 回滚顺序）。

    只用连接器持有的那一份历史：它同时被状态流（``StateHub.observe``）写入，
    接口侧自建第二份会互相覆盖。没有连接器（单测 / 早期启动）时直接跳过。
    """
    if command.domain != 'cover' or primary is None:
        return None, ''
    memory = getattr(getattr(request.app.state, 'ha_connector', None), 'cover_memory', None)
    if memory is None:
        return None, ''
    target = _cover_target(command)
    if target is None:
        return None, ''
    token = uuid4().hex
    axis = memory_axis(primary, airer=bool(getattr(flags, 'is_airer', False)))
    memory.begin(token, command.entity_id, target=target, axis=axis)
    return memory, token


async def _publish_cover_memory_changed(request: Request, entity_id: str) -> None:
    """广播「姿态历史变了」，让墙屏不必各自轮询这份快照。"""
    hub = getattr(request.app.state, 'studio_ha', None)
    if hub is None:
        return
    try:
        await hub.state_hub.publish({'type': 'cover_memory_changed', 'entityId': entity_id})
    except Exception:
        LOGGER.warning('姿态历史变更广播失败：%s', entity_id, exc_info=True)


async def _control_game_console(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """游戏机分支：主实体 + 模型 + 能力位三重校验。

    游戏机在设备档案里是"一个模型 + 一个显式主实体"，主实体域随机型不同
    （Switch 走 nxapi 的 ``sensor.*`` presence，PlayStation 走 ``media_player.*``）。
    因此这里不按域猜，而是**按主实体反查绑定**，再用档案里的 ``model_type``
    校验模型是否仍在户型里。
    """
    if not command.project_id or not command.component_id:
        raise HTTPException(422, detail='游戏机控制缺少主实体或模型绑定信息。')
    if command.domain not in {'media_player', 'sensor', 'switch'}:
        raise HTTPException(422, detail='游戏机控制缺少主实体或模型绑定信息。')
    require_viewer_project(viewer, command.project_id)
    properties = await component_properties_async(request, command.project_id, command.component_id)
    devices = properties.get('devices', {}) if isinstance(properties.get('devices'), dict) else {}
    collections = (
        ('switchConsoles', 'switch-console'),
        ('playstations', 'playstation'),
    )
    binding = None
    model_type = ''
    for key, candidate_type in collections:
        for item in devices.get(key, []) or []:
            if isinstance(item, dict) and item.get('mainEntityId') == command.entity_id:
                binding, model_type = item, candidate_type
                break
        if binding is not None:
            break
    if binding is None:
        raise _binding_not_found('PlayStation' if command.device_kind == 'playstation' else 'Switch 游戏机')
    scene_id = properties.get('sceneId', '')
    try:
        from .device import require_device_model

        scene = await scene_snapshot_async(request, scene_id)
        require_device_model(binding, scene, model_type)
    except HTTPException:
        raise
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})
    from .game_console import validate_game_console_command

    validate_game_console_command(command.service, command.data, states[0] if states else None)
    return await call_service(command, request, database, viewer)


@router.post('/control')
async def control_light(command: Interaction3dControlRequest, request: Request, database: DatabaseSession, viewer: LicensedViewer):
    # 先核对「我以为连的那台 HA」是否仍是当前连接（换 HA 后旧页面必须失效）。
    require_ha_source(request, command.expected_ha_source)
    # 授权校验（license.allows 内部可能开库）不能占住事件循环。
    await run_in_threadpool(require_access, request)
    if command.device_kind == 'game-console':
        return await _control_game_console(command, request, database, viewer)
    if command.device_kind == 'speaker':
        return await _control_speaker(command, request, database, viewer)
    # 音响已经在上面返回。其余 media_player 里，附加功能（浴霸 / 风扇…）不算媒体设备。
    if command.device_kind in MEDIA_DEVICE_PROFILES or (
        command.domain == 'media_player'
        and command.device_kind not in APPLIANCE_EXTRA_KINDS
        and command.device_kind not in {'window-opener-extra', 'door-opener-extra'}
    ):
        return await _control_television(command, request, database, viewer)
    if command.domain == 'lock' or (
        command.device_kind == 'lock' and command.device_kind not in APPLIANCE_EXTRA_KINDS
    ):
        return await _control_lock(command, request, database, viewer)
    if command.device_kind == 'computer':
        return await _control_computer_power(command, request, database, viewer)
    if (
        command.domain in {'fan', 'cover', 'climate', 'water_heater'}
        or command.device_kind in APPLIANCE_EXTRA_KINDS
        or command.device_kind
        in {
            'exhaust-fan',
            'window-opener',
            'window-opener-extra',
            'door-opener',
            'door-opener-extra',
        }
    ):
        return await _control_environment_device(command, request, database, viewer)
    if command.domain not in {'light', 'switch'} or command.service not in {'turn_on', 'turn_off'}:
        raise HTTPException(422, detail='3D 交互控制只支持已配置的灯光、开关、空调或窗帘。')
    return await call_service(command, request, database, viewer)



@router.get('/stage-history-scope')
def get_stage_history_scope(request: Request, viewer: LicensedViewer, sceneId: str, projectId: str = ''):
    return JSONResponse(
        stage_history_context(request, viewer, sceneId, projectId),
        headers={'Cache-Control': 'no-store'},
    )


@router.get('/stage.html')
def get_stage(
    request: Request,
    viewer: LicensedViewer,
    sceneId: str,
    projectId: str = '',
    materialThemeStudio: bool = False,
):
    if materialThemeStudio:
        require_access(request)
        if not viewer.is_admin_session:
            raise HTTPException(403, detail='请在编辑器中打开材质主题工作台。')
    # 柔光范围预览使用绘制页草稿（`studio-draft`）作为虚拟场景 id，舞台首屏不从场景快照文件读取；
    # 与上游一致：只校验授权与管理员会话，历史作用域留空，由舞台自身按 `/studio3d` 草稿读取。
    if sceneId == 'studio-draft':
        require_access(request)
        if not viewer.is_admin_session:
            raise HTTPException(403, detail='请在户型图绘制中打开柔光预览。')
        context = {'lightHistoryScope': '', 'haSource': ''}
    else:
        context = stage_history_context(request, viewer, sceneId, projectId)
    scope = context['lightHistoryScope']
    ha_source = context['haSource']
    settings = request.app.state.settings
    index_path = settings.frontend_dir / 'index.html'
    if not index_path.is_file():
        # watch-build / 首次构建窗口里 dist 可能尚未就绪；回 503 而不是 ASGI 裸异常。
        raise HTTPException(503, detail='前端产物尚未就绪，请稍后重试。')
    html = _read_stage_template(index_path)
    if html is None:
        raise HTTPException(503, detail='前端产物尚未就绪，请稍后重试。')
    # 舞台必然已登录：认证场景四片在这里没有消费者，先剥掉再注入舞台样式。
    html = strip_auth_scene_assets(html)
    # 舞台样式与模块入口是 ``/api/v1/modules/interaction3d/core/`` 下的稳定 URL：走 ``frontend_resource_url`` 补上构建期 revision，升级后 URL 变化即可让浏览器直接取新产物，不必先命中旧缓存再协商（对应「升级后混用旧缓存资源」）。版本取文件自身指纹：URL 随产物变化，命中时 get_resource 可发 immutable，免去每次打开的回源协商。
    visible_stage_urls = (
        delivery.versioned_runtime_url(settings, 'core/stage.css'),
        delivery.versioned_runtime_url(settings, 'core/stage.js'),
    )
    # 完整性：先校验舞台产物没有被替换（半更新/被改），再决定是否带 `integrity=` 下发。清单缺失（开发态）时两步都是 no-op，与开发态行为一致。
    try:
        verify_frontend_asset(settings.frontend_dir, 'modules/runtime/core/stage.js')
        verify_frontend_asset(settings.frontend_dir, 'modules/runtime/core/stage.css')
    except FrontendIntegrityError as exc:
        raise HTTPException(503, detail=f'{MODIFIED_FRONTEND}：前端产物校验失败，请重新构建或重新部署。') from exc
    stage_style_integrity = frontend_integrity_for(settings.frontend_dir, 'modules/runtime/core/stage.css')
    stage_script_integrity = frontend_integrity_for(settings.frontend_dir, 'modules/runtime/core/stage.js')
    style_integrity_attr = f' integrity="{stage_style_integrity}"' if stage_style_integrity else ''
    script_integrity_attr = f' integrity="{stage_script_integrity}"' if stage_script_integrity else ''
    # stage.css 头部 ``@import`` 主应用的 controls.css（另一条构建，不能展开）：同 URL 预加载，与 stage.css 并行下载，而不是等 stage.css 解析完再串行发起。构建期会给 stage.css 的 @import 追加 ``?v=<controls.css 内容哈希>``，预载 URL 必须走同一份逐文件版本，否则浏览器把两条当成不同 URL、预载白费。
    controls_css_url = frontend_resource_url(settings.frontend_dir, delivery.STAGE_CONTROLS_CSS)
    html = html.replace(
        '</head>',
        f'<link rel="preload" as="style" href="{controls_css_url}">'
        f'<link rel="stylesheet" href="{visible_stage_urls[0]}"{style_integrity_attr}>'
        f'<link rel="modulepreload" href="{visible_stage_urls[1]}"{script_integrity_attr}>'
        '</head>',
    )
    html = html.replace(
        '<body>',
        f'<body class="interaction3d-stage" data-i3d-light-history-scope="{scope}"'
        f' data-i3d-ha-source="{ha_source}"'
        f' data-i3d-scene-cache-scope="{delivery.scene_cache_scope(scope, viewer, projectId)}">',
    )
    # 给外壳脚本（/static/boot-guard.js）一个稳定的「本页是 3D 舞台」标记：舞台的 interaction3d-stage 是页面档位、不是残留 body class，自愈逻辑必须跳过它，否则会在舞台内容尚未可见的窗口里把 class 移除，导致总览退回「3D 户型图绘制页面」。
    html = re.sub(r'<html([^>]*)>', r'<html\1 data-homeos-stage="1">', html, count=1)
    return HTMLResponse(html, headers={'Cache-Control': 'no-store'})


@router.get('/scenes/{scene_id}/render-cache/{cache_key}')
def get_render_cache(scene_id: str, cache_key: str, request: Request, viewer: LicensedViewer, projectId: str = ''):
    require_scene_transfer(request, viewer, scene_id, projectId)
    scene_path(request, scene_id)
    # principal 用当前用户而不是默认的 `'admin'`：默认值让**所有会话**共享同一目录，任何一个会话都能 PUT 一张错误的灯光图层到别人会读的键上，而前端缓存键含场景内容哈希、响应带 max-age=86400 —— 错图会持续显示。
    path = cache_path(
        request.app.state.settings.data_dir,
        scene_id,
        projectId,
        cache_key,
        principal=_cache_principal(viewer),
    )
    content = read_cache(path)
    if content is None:
        return Response(status_code=204, headers={'Cache-Control': 'no-store'})
    # 缓存键是前端按「渲染描述符（版本 + 场景 + 相机 + 光照…）」算出的 sha256，同一 URL 的内容不会变；单张瓦片可达 1 MB，每次都回源会让 3D 首屏白付一次大图传输。
    etag = f'"{cache_key}"'
    headers = {'Cache-Control': 'private, max-age=86400', 'ETag': etag}
    if request_etag_matches(request, etag):
        return Response(status_code=304, headers=headers)
    return Response(content, media_type='image/png', headers=headers)


@router.put('/scenes/{scene_id}/render-cache/{cache_key}', status_code=204)
async def put_render_cache(scene_id: str, cache_key: str, request: Request, viewer: LicensedViewer, projectId: str = ''):
    require_same_origin_write(request)
    await run_in_threadpool(require_scene_transfer, request, viewer, scene_id, projectId)
    scene_path(request, scene_id)
    path = cache_path(
        request.app.state.settings.data_dir,
        scene_id,
        projectId,
        cache_key,
        principal=_cache_principal(viewer),
    )
    if request.headers.get('content-type', '').split(';')[0].strip() != 'image/png':
        raise HTTPException(415, detail='缓存仅接受 PNG 图层。')
    content = bytearray()
    async for chunk in request.stream():
        if len(content) + len(chunk) > MAX_ENTRY_BYTES:
            raise HTTPException(413, detail='缓存图层过大。')
        content.extend(chunk)
    await run_in_threadpool(write_cache, path, bytes(content))
    from fastapi.responses import Response
    return Response(status_code=204, headers={'Cache-Control': 'no-store'})


@router.get('/access', response_model=None)
def get_access(response: Response, request: Request, _viewer: LicensedViewer) -> dict:
    # 走 FastAPI 的 dict 序列化（比手拼 JSON 快、且与其它端点同一路径）；只有这一条需要 `no-store`，用注入的 Response 设头，免得为它单独引一个序列化工具。
    response.headers['Cache-Control'] = 'no-store'
    return access_grant(request)


@router.get('/projects/{project_id}/components/{component_id}/config')
def get_config(project_id: str, component_id: str, request: Request, database: DatabaseSession, viewer: LicensedViewer) -> dict:
    require_viewer_project(viewer, project_id)
    require_access(request)
    from .control_index import control_component

    revision, projection = control_component(database, project_id, component_id)
    if projection is None:
        draft = database.get(ProjectDraft, project_id)
        if draft is None:
            raise HTTPException(404, detail='仪表盘不存在。')
        raise HTTPException(404, detail='3D 交互控件不存在。')
    return {
        'projectId': project_id,
        'componentId': component_id,
        'revision': revision,
        'phase': 'authorization-shell',
        'component': projection.as_dict(),
    }


@router.get('/cover-memory')
async def get_cover_memory(request: Request, database: DatabaseSession, viewer: LicensedViewer):
    """窗帘 / 晾衣架 / 开窗器的**展示用**姿态历史（只读，绝不回灌 HA）。

    运行期用它补间：HA 在 ``opening`` / ``closing`` 期间通常不报实时位置，
    没有这份历史，3D 帘布只能到位后"跳"过去。
    """
    await run_in_threadpool(require_access, request)
    connection = active_connection(database)
    if connection is None:
        return {'version': 1, 'scope': '', 'entries': {}}
    memory = _cover_memory_for(request, connection)
    snapshot = memory.snapshot()
    # 通知墙屏「姿态历史变了」：其它终端据此重取这份快照，才不用各自盯着同一个实体反复拉全量。事件只带实体号，按订阅集合过滤（见 StateHub 的 ENTITY_SCOPED）。
    hub = getattr(request.app.state, 'studio_ha', None)
    if hub is not None:
        for entity_id in snapshot.get('entries', {}):
            await hub.state_hub.publish({'type': 'cover_memory_changed', 'entityId': entity_id})
    return snapshot


def _cover_memory_for(request: Request, connection) -> CoverMemory:
    """取共用的 CoverMemory，并把连接凭据映射成隔离作用域。

    作用域取自 ``encrypted_access_token``：同一个 ``entity_id`` 在两个 HA 实例下是
    两台完全不同的设备，历史绝不能串。

    正常路径上用连接器持有的那一份 —— 状态流由它的 ``StateHub.observe`` 写历史，
    接口若自己再建一份，两份缓存会互相覆盖对方写下的行程。只有连接器缺席（早期
    启动阶段 / 单测）时才退回按需自建，并挂在 ``app.state`` 上复用。
    """
    connector = getattr(request.app.state, 'ha_connector', None)
    memory = getattr(connector, 'cover_memory', None)
    if memory is None:
        memory = getattr(request.app.state, 'cover_memory', None)
    if memory is None:
        settings: Settings = request.app.state.settings
        memory = CoverMemory(
            settings.data_dir / 'modules' / 'interaction3d' / 'cover-memory' / 'history.json',
            credential=lambda target: str(getattr(target, 'encrypted_access_token', '') or ''),
        )
        request.app.state.cover_memory = memory
    memory.activate(connection)
    return memory


def _game_image_source(request: Request, entity_id: str, viewer, *, expected=None):
    """读取并校验游戏封面来源（身份 + 实体），返回当前连接身份三元组。

    两次调用之间若 active 连接发生变化（或任一字段变化），``expected`` 与当前身份
    不一致时返回 409，避免把旧连接的封面写进新连接的面板。
    """
    with request.app.state.database.session_factory() as database:
        begin_read_snapshot(database)
        if viewer is None:
            viewer = revalidate_viewer(request)
        require_access(request, database=database)
        require_viewer_entity(database, viewer, entity_id)
        connection = active_connection(database)
        identity = (
            (connection.id, connection.base_url, connection.encrypted_access_token)
            if connection is not None
            else None
        )
        if expected is not None and identity != expected:
            raise HTTPException(409, detail='Home Assistant 连接已改变，请重新打开弹窗。')
        entity = None
        if connection is not None:
            entity = database.scalar(
                select(HAEntity).where(
                    *ha_entity_conditions(connection.id, entity_id, domain='sensor')
                )
            )
        if entity is None:
            raise HTTPException(404, detail='游戏机主实体不存在。')
        return identity


@router.get('/game-image/{entity_id}/{role}')
async def game_console_image(
    entity_id: str,
    role: str,
    request: Request,
    viewer: LicensedViewer,
):
    """同源代理游戏封面（nxapi 的公开封面服务）。

    为什么必须代理：封面 URL 来自第三方，直接交给浏览器等于让内网页面带着本机凭据
    去访问外部域名；而 ``switch_artwork_url`` 已把允许的 host / 路径前缀收窄到唯一值。
    封面状态从状态中枢快照读取，拉取前后都复核 HA 连接身份。
    """
    identity = await run_in_threadpool(_game_image_source, request, entity_id, viewer)
    states = await request.app.state.studio_ha.state_hub.snapshot({entity_id})
    url = switch_artwork_url(states[0] if states else None, role)
    content, media_type = await fetch_switch_artwork(url)
    await run_in_threadpool(_game_image_source, request, entity_id, viewer, expected=identity)
    return Response(
        content=content,
        media_type=media_type,
        headers={
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
        },
    )


@router.get('/{filename:path}')
def get_resource(filename: str, request: Request, _session: LicensedCachedSession) -> FileResponse:
    require_access(request)
    settings = request.app.state.settings
    media_types = _runtime_resource_media_types(settings)
    if filename not in media_types:
        raise HTTPException(404, detail='3D 交互资源不存在。')
    root = settings.runtime_dir.resolve()
    path = (root / filename).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise HTTPException(404, detail='3D 交互资源不存在。')
    return delivery.runtime_file_response(request, settings, filename, path, media_types[filename])


def _runtime_resource_media_types(settings: Settings) -> dict[str, str]:
    manifest_path = settings.runtime_manifest_path
    try:
        stamp = manifest_path.stat().st_mtime_ns
    except OSError:
        return {}
    cache_key = (str(manifest_path), stamp)
    cached = _runtime_media_type_cache.get(cache_key)
    if cached is not None:
        return cached
    try:
        command = json.loads(manifest_path.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError):
        return {}
    suffixes = command.get('mediaTypes') if isinstance(command, dict) else None
    suffixes = suffixes if isinstance(suffixes, dict) else {'.js': 'text/javascript', '.css': 'text/css'}
    entries = command.get('files') if isinstance(command, dict) else None
    table: dict[str, str] = {}
    if isinstance(entries, list):
        for entry in entries:
            if not isinstance(entry, str) or not entry:
                continue
            media_type = suffixes.get(Path(entry).suffix.lower(), 'application/octet-stream')
            table[entry] = media_type
    _runtime_media_type_cache.clear()
    _runtime_media_type_cache[cache_key] = table
    return table
