"""3D 交互资源与缓存服务：场景/模板读取、快照、资源类型与媒体匹配。"""
from __future__ import annotations

from .interaction3d_common import (
    _STAGE_TEMPLATE_CACHE,
    SCENE_SOURCE_KEY,
    CoverMemory,
    Field,
    HAEntity,
    HAServiceCallRequest,
    HTTPException,
    Path,
    ProjectDraft,
    Request,
    Settings,
    _runtime_media_type_cache,
    active_connection,
    begin_read_snapshot,
    current_scene_payload,
    dataclass,
    decode_draft_document,
    delivery,
    dispatch_service_call_http,
    drafts,
    ha_entity_conditions,
    hashlib,
    json,
    mark_local,
    module_components,
    require_access,
    require_scene_viewer,
    run_in_threadpool,
    scene_path,
    select,
)
from ..domains.studio3d.cleanup import is_template_scene
from ..platform.security.viewer_scope import require_viewer_entity, revalidate_viewer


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

    def _after_success() -> None:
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

    return await dispatch_service_call_http(
        request,
        command,
        viewer=viewer,
        on_success=_after_success,
    )

def component_properties(database, project_id: str | None, component_id: str | None) -> dict:
    if not project_id or not component_id:
        return {}
    draft = database.get(ProjectDraft, project_id)
    document = decode_draft_document(draft)
    if document is None:
        return {}
    component = find_module_component(document, component_id)
    return component.get('properties', {}) if component else {}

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
    return delivery.build_current_scene_entry(
        command,
        reference,
        scene_id,
        project_id,
        SCENE_SOURCE_KEY,
        allow_shared_light_ranges=not is_template_scene(reference),
    )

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
