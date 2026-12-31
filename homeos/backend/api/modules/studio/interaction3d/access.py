"""3D 交互增量包的授权门禁与控件配置校验。

同一个功能有两条能力码：``editor``（编辑器整包）与 ``module.3d_interaction``（本增量包
自己），任一有效即放行 —— 既能随整包售卖，也能只给 3D 交互单独授权。这个蕴含关系登记在
``modules/license/features.py`` 的 ``IMPLIED_BY`` 里，所以 ``allows(<增量包>)`` 已经包含
了「有 editor 就算有」这一条，这里不再各写一次 ``or``。
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import HTTPException, Request

from .config_ctx import CONFIG_INVALID
from .config_diagnostics import ConfigurationCheck, configured_validate_config
from ...license import features as feature_codes
from ...license.crypto import LicenseCryptoError
from ....platform.contracts.scene_components import (
    configuration_location,
    module_components,
)
from ....platform.http.errors import BusinessException, ErrorCode, api_error

FEATURE = feature_codes.FEATURE_INTERACTION_3D
MAX_GRANT_SECONDS = 60

def allowed(request: Request, *, database=None) -> bool:
    service = request.app.state.license_service
    return service.allows(FEATURE, database=database)


def require_access(request: Request, *, database=None) -> None:
    if not allowed(request, database=database):
        raise HTTPException(403, detail={
            'code': 'INTERACTION3D_RESTRICTED',
            'message': '当前授权未开通 3D 交互功能增量包，或该权益已失效。',
        })


def access_grant(request: Request) -> dict:
    """一个短暂的 UI 有效期，绝不是任何后端路由都会接受的凭证。"""
    require_access(request)
    service = request.app.state.license_service
    lifetime = float(MAX_GRANT_SECONDS)
    if service.settings.license_required:
        try:
            deadline = service.earliest_entitlement_expiry({feature_codes.FEATURE_EDITOR, FEATURE})
        except (LicenseCryptoError, KeyError, TypeError, ValueError) as error:
            raise HTTPException(403, detail='3D 交互授权校验失败。') from error
        lifetime = min(lifetime, (deadline - datetime.now(UTC)).total_seconds())
        if lifetime <= 0:
            raise HTTPException(403, detail='3D 交互授权已到期。')
    return {
        'allowed': True,
        'feature': FEATURE,
        'phase': 'authorization-shell',
        'validForSeconds': lifetime,
        # HA 连接身份。前端把它写进后续写请求的 `X-HABridge-HA-Source`，换 HA 后旧页面里的操作会被 409（而不是打到新机器的同名实体上）。
        **ha_connection_facts(request),
    }


def ha_connection_facts(request: Request) -> dict:
    """当前 HA 连接的可公开事实（身份 / epoch / 在线）。

    `haSource` 是派生哈希（不含 base_url 与凭据原文），可以安全地出现在响应与日志里；
    `haEpoch` 每次换连接自增，前端据此整体丢弃缓存。
    """
    hub = getattr(request.app.state, 'state_hub', None)
    if hub is None:
        return {'haSource': '', 'haEpoch': 0, 'haOnline': False}
    return {
        'haSource': hub.runtime_source_identity,
        'haEpoch': hub.runtime_epoch,
        'haOnline': hub.runtime_online,
    }



def opening_page_has_interaction3d(document) -> bool:
    """开场页（默认页/首页）或其引用的共享组件中是否存在可见的 3D 交互控件。

    与前端 `openingPageHasInteraction3d` 同一口径：递归检查 `children`，
    `style.visible === false` 的控件及其子树视为不可见。
    """
    if not isinstance(document, dict):
        return False
    pages = document.get("pages") or []
    if not isinstance(pages, list) or not pages:
        return False
    default_path = document.get("defaultPagePath")
    page = next(
        (item for item in pages if isinstance(item, dict) and item.get("path") == default_path),
        None,
    ) or (pages[0] if isinstance(pages[0], dict) else None)
    if not isinstance(page, dict):
        return False

    def visible(component) -> bool:
        if not isinstance(component, dict):
            return False
        style = component.get("style")
        if isinstance(style, dict) and style.get("visible") is False:
            return False
        if component.get("type") == "interaction3d":
            return True
        children = component.get("children")
        return isinstance(children, list) and any(visible(child) for child in children)

    if any(visible(item) for item in (page.get("components") or [])):
        return True
    shared_ids = page.get("sharedComponentIds") or []
    if not isinstance(shared_ids, list) or not shared_ids:
        return False
    wanted = {str(value) for value in shared_ids if isinstance(value, (str, int))}
    shared = document.get("sharedComponents") or []
    return any(
        isinstance(item, dict) and str(item.get("id")) in wanted and visible(item)
        for item in shared
    )


def _object_field(component: dict, key: str) -> dict:
    value = component.get(key, {})
    if not isinstance(value, dict):
        raise HTTPException(
            422,
            detail={
                'code': 'INTERACTION3D_CONFIG_INVALID',
                'message': f'3D 交互控件的 {key} 必须为对象。',
            },
        )
    return value


def document_scene_ids(value) -> set[str]:
    """遍历普通/嵌套/共享组件，读取已保存的 sceneId 集合。"""
    result: set[str] = set()
    for _, component in module_components(value):
        scene_id = _object_field(component, 'properties').get('sceneId')
        if isinstance(scene_id, str) and scene_id:
            result.add(scene_id)
    return result


def _attach_configuration_location(error: Exception, component: dict) -> None:
    detail = getattr(error, 'detail', None)
    if isinstance(detail, dict) and detail.get('code') == CONFIG_INVALID and isinstance(detail.get('configuration'), dict):
        detail['configuration'].update(configuration_location(component))


def validate_module_component(component: dict, findings: list[dict] | None = None) -> None:
    check = ConfigurationCheck(findings)
    if component.get('componentVersion', 1) != 1:
        with check.scope('componentVersion'):
            check.fail(reason='此 3D 控件版本不受支持。请使用创建它的版本或更新前后端后重新检查。')
    if component.get('bindings') or component.get('actions') or component.get('children'):
        for field in ('bindings', 'actions', 'children'):
            if not component.get(field):
                continue
            with check.scope(field):
                check.fail(reason='3D 交互控件使用自己的设备配置，此处不支持普通控件绑定、交互动作或子控件。')
    try:
        configured_validate_config(component.get('properties', {}) or {}, findings=findings)
    except HTTPException as error:
        _attach_configuration_location(error, component)
        raise
    except BusinessException as error:
        _attach_configuration_location(error, component)
        raise


def require_document_changes(request: Request, document: dict, previous: dict | None = None, *, database=None) -> None:
    incoming = list(module_components(document))
    old = dict(module_components(previous or {}))
    if not incoming:
        return
    if allowed(request, database=database):
        for _, component in incoming:
            validate_module_component(component)
        return
    for path, component in incoming:
        if protected_config(old.get(path)) != protected_config(component):
            require_access(request, database=database)
    ids = {item.get('id') for item in document.get('sharedComponents', []) if any(module_components(item))}
    old_pages = {page.get('id'): page for page in (previous or {}).get('pages', [])}
    for page in document.get('pages', []):
        prior = old_pages.get(page.get('id'), {})
        if (set(page.get('sharedComponentIds', [])) & ids) - set(prior.get('sharedComponentIds', [])):
            require_access(request, database=database)
    return


def protected_config(component):
    if component is None:
        return None
    return {
        **component,
        'position': {key: value for key, value in component.get('position', {}).items() if key != 'zIndex'},
    }



def _project_scene_ids(database, project_id: str) -> set[str] | None:
    """该项目草稿引用的 **sceneId**；无法判定时返回 ``None``（调用方放行）。

    ``sceneId`` 只出现在文档里的 ``properties.sceneId``，递归收集比只认单一路径更保守：
    宁可少拦一条，也不能把仍在使用的场景判成"不属于本项目"。
    """
    # 延迟导入：access 被 api.py 与若干校验路径引用，模块级导入 ProjectDraft 会拉长冷启动。
    import json

    from ....platform.database.models import ProjectDraft

    draft = database.get(ProjectDraft, project_id)
    if draft is None:
        return None
    try:
        document = json.loads(draft.document_json)
    except (TypeError, ValueError):
        return None
    if not isinstance(document, dict):
        return None
    try:
        return {scene_id.removeprefix('user:') for scene_id in document_scene_ids(document)}
    except HTTPException:
        return None


def require_scene_viewer(request, database, viewer, scene_id, project_id):
    """场景查看权：登录 + 授权 + **场景必须被该项目引用**。

    没有第三项时，任何会话只要拿到一个 32-hex ``sceneId`` 就能读别的项目的户型快照、
    底图与装饰模型 —— sceneId 会出现在项目文档与导出包里，不算秘密。

    兼容口径：``project_id`` 为空时**放行**（旧前端产物可能不带这个参数，强拦会让升级后
    的墙屏整片空白）；带了值就必须匹配。待确认全部前端都带参数后再收紧为强制。
    """
    require_access(request)
    if not project_id:
        return
    referenced = _project_scene_ids(database, project_id)
    if referenced is not None and scene_id not in referenced:
        raise BusinessException(ErrorCode.NOT_FOUND, api_error('STUDIO3D_SCENE_NOT_FOUND'), 404)


def require_scene_transfer(request, viewer, scene_id, project_id):
    """场景传输权（读取快照 / 背景 / 装饰模型）：与查看权同一口径，但自开会话。"""
    database = request.app.state.database.session_factory()
    with database:
        require_scene_viewer(request, database, viewer, scene_id, project_id)
