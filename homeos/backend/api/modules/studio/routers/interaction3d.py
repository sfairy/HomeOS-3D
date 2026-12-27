"""3D 交互 API 路由：场景、控制、舞台、渲染缓存与资源下发。"""

from __future__ import annotations

import json
import os
import re
import shutil
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from shared_py.http.http_cache import request_etag_matches

from .interaction3d_common import (
    APPLIANCE_EXTRA_KINDS,
    LOGGER,
    SCENE_SOURCE_KEY,
)
from .interaction3d_control import (
    _bare_binding_id,
    _control_computer_power,
    _control_environment_device,
    _control_game_console,
    _control_lock,
    _control_speaker,
    _control_television,
    _match_media_bindings,
)
from .interaction3d_resources import (
    Interaction3dControlRequest,
    _build_current_scene_entry,
    _cache_principal,
    _cover_memory_for,
    _game_image_source,
    _read_stage_template,
    _runtime_resource_media_types,
    call_service,
    stage_history_context,
)
from .interaction3d_studio import router as studio_additions_router
from ..interaction3d import stage_delivery as delivery
from ..interaction3d import studio_draft_scene as drafts
from ..interaction3d.access import (
    access_grant,
    require_access,
    require_scene_transfer,
    require_scene_viewer,
)
from ..interaction3d.game_console import fetch_switch_artwork, switch_artwork_url
from ..interaction3d.media_device import MEDIA_DEVICE_PROFILES
from ..interaction3d.render_cache import MAX_ENTRY_BYTES, cache_path, read_cache, write_cache
from ..interaction3d.scene_io import (
    load_scene_document,
    scene_path,
)
from ...home_assistant.ha.integration.connection_query import active_connection
from ....dependencies import (
    DatabaseSession,
    LicensedCachedSession,
    LicensedUser,
    LicensedViewer,
    require_viewer_project,
)
from ....platform.database.models import ProjectDraft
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
from ....platform.runtime.atomic_write import restrict_private_file
from ....platform.security.request_origin import require_same_origin_write

__all__ = [
    "Interaction3dControlRequest",
    "_bare_binding_id",
    "_match_media_bindings",
    "router",
]

router = APIRouter(prefix='/modules/interaction3d', tags=['3D interaction'])
# 路由（配置诊断 / 按场景下发装饰模型）单独成文件，见 studio_additions.py。
router.include_router(studio_additions_router)


@router.post('/scenes', status_code=201)
def snapshot_scene(request: Request, database: DatabaseSession, _user: LicensedUser):
    require_same_origin_write(request)
    require_access(request)
    command = drafts.read_current_studio_draft(database)
    if command is None:
        raise HTTPException(409, detail='请先在 3D 户型图绘制中绘制并保存户型。')
    if not isinstance(command.get('scene'), dict):
        raise HTTPException(409, detail='户型数据为空，请先在 3D 户型图绘制中保存户型。')
    # 草稿读的是共享缓存，顶层字段必须写在副本上，别污染其他调用方拿到的同一对象。
    command = {**command, SCENE_SOURCE_KEY: 'studio'}
    scene_id = uuid4().hex
    folder = request.app.state.settings.data_dir / 'modules' / 'interaction3d' / 'scenes'
    folder.mkdir(parents=True, exist_ok=True)
    scene = command['scene']
    backgrounds: list[tuple[Path, str]] = []
    for floor in scene.get('floors', []):
        background = floor.get('scene', {}).get('background') or {}
        asset_id = str(background.get('assetId', '')).removeprefix('user:')
        asset = user_asset_file(request.app.state.settings.user_assets_dir.resolve(), asset_id)
        if not asset:
            continue
        backgrounds.append((asset, f'{scene_id}-{asset_id}{asset.suffix.lower()}'))
    # 先完整写入本地临时目录并 fsync，再原子发布到最终文件名，避免中途失败留下半成品快照。
    staging = folder / f'.staging-{scene_id}'
    staging.mkdir(parents=True, exist_ok=False)
    published: list[Path] = []
    try:
        staged_json = staging / f'{scene_id}.json'
        with staged_json.open('x', encoding='utf-8') as output:
            json.dump(command, output, ensure_ascii=False)
            output.flush()
            os.fsync(output.fileno())
        staged_backgrounds: list[tuple[Path, Path]] = []
        for asset, target_name in backgrounds:
            target = staging / target_name
            shutil.copyfile(asset, target)
            with target.open('rb') as copied:
                os.fsync(copied.fileno())
            staged_backgrounds.append((target, folder / target_name))
        for staged, target in staged_backgrounds:
            os.replace(staged, target)
            published.append(target)
        final_json = folder / f'{scene_id}.json'
        os.replace(staged_json, final_json)
        restrict_private_file(final_json)
    except BaseException:
        for target in published:
            target.unlink(missing_ok=True)
        raise
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    from ..studio3d.scene_cleanup import prune_after_edit

    prune_after_edit(request.app)
    return {'sceneId': scene_id}

@router.get('/scenes/{scene_id}')
def get_scene(scene_id: str, request: Request, viewer: LicensedViewer, projectId: str = ''):
    require_scene_transfer(request, viewer, scene_id, projectId)
    command = load_scene_document(request, scene_id)
    delivery.inject_background_urls(command['scene'], scene_id, projectId)
    command.pop(SCENE_SOURCE_KEY, None)
    return delivery.scene_document_response(request, command, scene_id, projectId)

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

    from ...home_assistant.ha.integration.client import HAClientError

    try:
        config = await (await request.app.state.studio_ha.client_for(connection)).test_connection(
            include_temperature_unit=True)
        unit = config.get('temperatureUnit')
    except HAClientError:
        unit = None
    unit = unit if unit in {'K', '°C', '°F'} else None
    request.app.state.water_heater_units = (key, now, unit)
    return {'temperatureUnit': unit}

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
    # 附加功能卡片（如管线机/通用设备的童锁）同样属于 lock 域：先按 device_kind
    # 识别出「这是某个设备的附加控制」，不能因为它 domain == 'lock' 就误送进门锁分支
    # （门锁分支只查 properties.security.locks，会 403 INTERACTION3D_BINDING_NOT_FOUND）。
    extra_control_kind = command.device_kind in APPLIANCE_EXTRA_KINDS or command.device_kind in {
        'window-opener-extra',
        'door-opener-extra',
    }
    if (command.domain == 'lock' or command.device_kind == 'lock') and not extra_control_kind:
        return await _control_lock(command, request, database, viewer)
    if command.device_kind == 'computer':
        return await _control_computer_power(command, request, database, viewer)
    if (
        command.domain in {'fan', 'cover', 'climate', 'water_heater'}
        or command.device_kind in APPLIANCE_EXTRA_KINDS
        or (
            command.domain == 'select'
            and command.service == 'select_option'
            and command.fan_speed_select
        )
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
    from ..interaction3d.control_index import control_component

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
    connection = await run_in_threadpool(active_connection, database)
    if connection is None:
        return {'version': 1, 'scope': '', 'entries': {}}
    # 同步 DB/凭据读取、首次加载历史文件与快照构造全部移到线程池，避免阻塞事件循环；
    # GET 是只读语义，不再产生按实体的广播副作用（变更由控制/状态路径推送单条事件）。
    memory = await run_in_threadpool(_cover_memory_for, request, connection)
    return await run_in_threadpool(memory.snapshot)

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
