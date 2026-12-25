"""仪表盘（项目）与其草稿的接口，编辑器的所有读写都落在这里。 路由前缀 /api/v1/projects。"""

from __future__ import annotations

import json
import logging
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response, status
from sqlalchemy import select

from shared_py.http.http_cache import (
    etag_value_matches as _etag_matches,
)
from shared_py.http.http_cache import make_etag, not_modified, set_private_revalidate

from ..panel.documents import create_blank_project
from ..panel.schema import validate_panel_document
from ..projects.project_use_cases import (
    commit_project_name,
    ensure_unique_project_name,
    project_body,
    require_available_project_scenes,
    require_current_bindings,
    require_project_write,
    restricted_project_name,
    save_project_draft,
    unique_slug,
    validate_document_assets,
)
from ...gateway.routers.go2rtc import validate_camera_source_addresses
from ...home_assistant.routers.routes import ha_catalog_status
from ...license import features as feature_codes
from ...settings.ui_config.global_popups import (
    global_popup_state,
    hydrate_document_popups,
    restore_popup_references,
    strip_document_popups,
)
from ...studio.interaction3d.access import (
    document_scene_ids,
    validate_module_component,
)
from ...studio.interaction3d.access import (
    require_access as require_interaction3d_access,
)
from ...studio.interaction3d.access import (
    require_document_changes as require_interaction3d_changes,
)
from ...studio.studio3d.cleanup import (
    repair_binding_document,
)
from ...studio.studio3d.diagram_previews import (
    PREFIX as PREVIEW_PREFIX,
)
from ...studio.studio3d.diagram_previews import (
    diagram_write_guard,
    require_history_preview,
    retain_previews,
)
from ...studio.studio3d.project_draft_ops import (
    _draft_update_response,
    _publish_project_revision,
    _replace_draft_entity_refs,
    _write_draft_document,
    add_material_theme_revision,
    serialize_document,
)
from ...studio.studio3d.projects.schema import (
    Project,
    ProjectDraft,
)
from ...studio.studio3d.scene_cleanup import prune_after_edit, retain_scene
from ....dependencies import (
    DatabaseSession,
    LicensedUser,
    LicensedViewer,
    require_license_feature,
    require_viewer_project,
)
from ....platform.contracts.api_payloads import (
    DraftPreviewLease,
    ProjectBindingCheckRequest,
    ProjectCreateRequest,
    ProjectDeleteRequest,
    ProjectDraftUpdate,
    ProjectDuplicateRequest,
)
from ....platform.database.database import begin_read_snapshot
from ....platform.database.exec import run_db
from ....platform.http.diagnostics import log_operation
from ....platform.http.ha_source import require_ha_source

router = APIRouter(prefix="/projects", tags=["projects"])

_logger = logging.getLogger("homeos.api.projects")




@router.get("")
def list_projects(database: DatabaseSession, viewer: LicensedViewer) -> dict:
    # 查看者恒为登录会话，可见全部仪表盘（与编辑器同权限）。
    begin_read_snapshot(database)
    projects = list(database.scalars(select(Project).order_by(Project.updated_at.desc())))
    drafts = (
        {
            item.project_id: item
            for item in database.scalars(
                select(ProjectDraft).where(ProjectDraft.project_id.in_([project.id for project in projects]))
            )
        }
        if projects
        else {}
    )
    return {"items": [project_body(project, drafts.get(project.id)) for project in projects]}


def _active_dashboard_id(request: Request) -> str:
    """读取「当前展示的仪表盘」偏好键；未设置 / app_config 未就绪时返回空串。"""
    app_config = getattr(request.app.state, "app_config", None)
    if app_config is None:
        return ""
    try:
        profiles = app_config.get("profiles")
    except Exception:
        return ""
    if not isinstance(profiles, dict):
        return ""
    return str(profiles.get("activeDashboardId") or "").strip()


@router.get("/active")
def get_active_project(request: Request, database: DatabaseSession, viewer: LicensedViewer) -> dict:
    require_license_feature(request, feature_codes.FEATURE_DISPLAY)
    wanted = _active_dashboard_id(request)
    project = database.get(Project, wanted) if wanted else None
    if project is None:
        project = database.scalars(select(Project).order_by(Project.updated_at.desc()).limit(1)).first()
    return {"active": project_body(project) if project is not None else None}


@router.put("/{project_id}/active", status_code=status.HTTP_200_OK)
def set_active_project(project_id: str, request: Request, database: DatabaseSession, user: LicensedUser) -> dict:
    """把某个仪表盘设为「当前展示」。"""
    project = database.get(Project, project_id)
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="仪表盘不存在。")
    app_config = getattr(request.app.state, "app_config", None)
    if app_config is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="配置服务尚未就绪。")
    app_config.update({"profiles": {"activeDashboardId": project.id}})
    return {"active": project_body(project)}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_project(body: ProjectCreateRequest, request: Request, database: DatabaseSession, user: LicensedUser) -> dict:
    require_project_write(request)
    ensure_unique_project_name(database, body.name)
    project_id = str(uuid4())
    document = create_blank_project(project_id, body.name, body.canvas_width, body.canvas_height)
    with diagram_write_guard(request):
        require_available_project_scenes(
            request.app.state.settings, document_scene_ids(document), introducing=False
        )
    project = Project(
        id=project_id,
        name=body.name,
        slug=unique_slug(database, body.name),
        description=body.description.strip(),
        created_by=user.id,
    )
    stored_document = strip_document_popups(document)
    draft = ProjectDraft(
        project_id=project_id,
        schema_version=document["schemaVersion"],
        revision=1,
        document_json=serialize_document(stored_document),
        updated_by=user.id,
    )
    database.add_all([project, draft])
    _replace_draft_entity_refs(database, project_id, stored_document)
    commit_project_name(database)
    database.refresh(project)
    log_operation(
        request,
        "success",
        "仪表盘编辑器",
        "配置",
        f"已创建仪表盘：{project.name}",
        projectId=project.id,
        projectName=project.name,
        revision=1,
        code="PROJECT_CREATED",
        eventType="操作记录",
        phase="project-create",
    )
    return project_body(project, draft)


@router.get("/{project_id}")
def get_project(project_id: str, database: DatabaseSession, viewer: LicensedViewer) -> dict:
    require_viewer_project(viewer, project_id)
    project = database.get(Project, project_id)
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="项目不存在。")
    return project_body(project, database.get(ProjectDraft, project_id))


@router.post("/{project_id}/duplicate", status_code=status.HTTP_201_CREATED)
def duplicate_project(
    project_id: str, body: ProjectDuplicateRequest, request: Request, database: DatabaseSession, user: LicensedUser
) -> dict:
    require_project_write(request)
    source = database.get(Project, project_id)
    source_draft = database.get(ProjectDraft, project_id)
    if source is None or source_draft is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="项目或草稿不存在。")
    ensure_unique_project_name(database, body.name)
    duplicate_id = str(uuid4())
    document = hydrate_document_popups(database, json.loads(source_draft.document_json))
    require_interaction3d_changes(request, document, database=database)
    validate_document_assets(request, document)
    # 复制出来的仪表盘同样要把 3D 绑定带过去：目标户型已经删掉的模型不许再绑回来。
    require_current_bindings(request, database, document)
    document["projectId"] = duplicate_id
    document["name"] = body.name
    document = validate_panel_document(document)
    duplicate = Project(
        id=duplicate_id,
        name=body.name,
        slug=unique_slug(database, body.name),
        description=source.description,
        created_by=user.id,
    )
    stored_document = strip_document_popups(document)
    duplicate_draft = ProjectDraft(
        project_id=duplicate_id,
        schema_version=document["schemaVersion"],
        revision=1,
        document_json=serialize_document(stored_document),
        updated_by=user.id,
    )
    database.add_all([duplicate, duplicate_draft])
    _replace_draft_entity_refs(database, duplicate_id, stored_document)
    commit_project_name(database)
    database.refresh(duplicate)
    prune_after_edit(request.app)
    log_operation(
        request,
        "success",
        "仪表盘编辑器",
        "配置",
        f"已复制仪表盘：{source.name} → {duplicate.name}",
        projectId=duplicate.id,
        projectName=duplicate.name,
        code="PROJECT_DUPLICATED",
        eventType="操作记录",
        phase="project-copy",
    )
    return project_body(duplicate, duplicate_draft)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_project(
    project_id: str,
    body: ProjectDeleteRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    database: DatabaseSession,
    _user: LicensedUser,
) -> None:
    require_project_write(request)
    project = database.get(Project, project_id)
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="项目不存在。")
    if body.confirmation != project.name:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="确认文字与项目名称不一致。")
    project_name = project.name
    database.delete(project)
    database.commit()
    prune_after_edit(request.app)
    log_operation(
        request,
        "warning",
        "仪表盘编辑器",
        "配置",
        f"已删除仪表盘：{project_name}",
        projectId=project_id,
        projectName=project_name,
        code="PROJECT_DELETED",
        eventType="操作记录",
        phase="project-delete",
    )
    background_tasks.add_task(request.app.state.studio_ha.refresh_persistent_entity_ids, ensure_states=False)


@router.get("/{project_id}/draft", response_model=None)
async def get_project_draft(
    project_id: str, request: Request, response: Response, viewer: LicensedViewer
) -> dict | Response:
    await request.app.state.license_service.confirm_binding()
    require_viewer_project(viewer, project_id)
    if_none_match = request.headers.get("if-none-match") if request.method in {"GET", "HEAD"} else None

    def _load_draft_payload() -> dict[str, Any] | None:
        # 线程内自建并关闭会话，只返回可序列化快照（不把 ORM 对象带出线程）。
        with request.app.state.database.session_factory() as session:
            begin_read_snapshot(session)
            draft = session.get(ProjectDraft, project_id)
            if draft is None:
                return None
            popup_revision = global_popup_state(session).revision
            # 校验器只依赖修订号等稳定字段，命中时完全不解析 30~40KB 的 document_json。
            etag = make_etag(
                "project-draft", project_id, draft.schema_version, draft.revision, popup_revision, draft.updated_at
            )
            document = None
            if not (if_none_match and _etag_matches(if_none_match, etag)):
                document = hydrate_document_popups(session, json.loads(draft.document_json))
            return {
                "schemaVersion": draft.schema_version,
                "revision": draft.revision,
                "globalPopupRevision": popup_revision,
                "updatedAt": draft.updated_at,
                "document": document,
                "etag": etag,
            }

    payload = await run_db(_load_draft_payload)
    if payload is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="项目草稿不存在。")
    draft_etag = str(payload["etag"])
    if payload["document"] is None:
        return not_modified(draft_etag)
    set_private_revalidate(response, draft_etag)
    return {
        "projectId": project_id,
        "schemaVersion": payload["schemaVersion"],
        "revision": payload["revision"],
        "globalPopupRevision": payload["globalPopupRevision"],
        "document": payload["document"],
        "updatedAt": payload["updatedAt"],
        "dayNightHint": await _day_night_hint(request, payload["document"]),
    }


async def _day_night_hint(request: Request, document: Any) -> dict[str, Any] | None:
    day_night = document.get("dayNight") if isinstance(document, dict) else None
    if (
        not isinstance(day_night, dict)
        or day_night.get("schemaVersion") != 1
        or day_night.get("enabled") is not True
    ):
        return None
    follows_sun = (day_night.get("mode") or "sun") == "sun"
    hint: dict[str, Any] = {"followsSun": follows_sun, "sunState": None}
    if not follows_sun:
        return hint
    ha = getattr(request.app.state, "studio_ha", None)
    if ha is None:
        return hint
    try:
        hub = getattr(ha, "state_hub", None)
        records = await hub.snapshot({"sun.sun"}) if hub is not None else []
        record = next((item for item in records if isinstance(item, dict) and item.get("entity_id") == "sun.sun"), None)
        state = record.get("state") if isinstance(record, dict) else None
        if state in {"above_horizon", "below_horizon"}:
            hint["sunState"] = state
    except Exception:
        return hint
    return hint


@router.get("/{project_id}/revision")
def get_project_revision(
    project_id: str,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
    display_assets: bool = False,
    display_review: bool = False,
) -> dict:
    """返回 display 客户端使用的轻量仪表盘修订版本。

    `display_assets=1` 附带 assetVersions（中控设备不加载编辑器，但要判断素材有没有换过）。
    `display_review=1` 附带 displayReview 与 haCatalog，展示端据此跳过第二次目录请求。
    """
    require_viewer_project(viewer, project_id)
    begin_read_snapshot(database)
    draft = database.get(ProjectDraft, project_id)
    if draft is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="项目草稿不存在。")
    payload: dict[str, Any] = {
        "projectId": project_id,
        "revision": draft.revision,
        "globalPopupRevision": global_popup_state(database).revision,
        "updatedAt": draft.updated_at,
    }
    add_material_theme_revision(request, draft.document_json, payload)
    if display_assets:
        versions = request.app.state.asset_catalog.versions()
        catalog = request.app.state.asset_catalog
        user_version = versions["user"]
        display_version = getattr(catalog, "display_user_version", None)
        if callable(display_version):
            # 展示端用文件指纹复核用户素材（含符号链接拒绝），不依赖进程内随机 revision。
            reviewed = display_version()
            if reviewed is not None:
                user_version = reviewed
        payload["assetVersions"] = {"builtin": versions["builtin"], "user": user_version}
    if display_review:
        payload["displayReview"] = 1
        payload["haCatalog"] = ha_catalog_status(request, database)
    return payload


@router.post("/{project_id}/binding-check")
def check_project_bindings(
    project_id: str,
    payload: ProjectBindingCheckRequest,
    request: Request,
    database: DatabaseSession,
    _user: LicensedUser,
) -> dict:
    """检查调用方**工作副本**里的失效 3D 绑定，并给出只读修复提案。

    三个「不」：不落库、不静默迁移旧数据、不动没被选中的组件。
    真正保存仍走 ``PUT /{project_id}/draft``，历史、乐观锁与资产校验都留在原处。
    """
    require_project_write(request)
    require_interaction3d_access(request, database=database)
    require_ha_source(request, payload.expected_ha_source)
    draft = database.get(ProjectDraft, project_id)
    if draft is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="项目草稿不存在。")
    document = validate_panel_document(payload.document)
    if document.get("projectId") != project_id:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="文档 projectId 与项目不匹配。")
    if not payload.diagnostics:
        require_interaction3d_changes(request, payload.document, database=database)
    problems: list[dict] | None = [] if payload.diagnostics else None
    # 与素材目录的增删共用一把锁：修复预览会按「素材是否还在」决定丢掉失效封面图，读到的必须是同一时刻的素材目录。
    with request.app.state.asset_catalog.mutation_lock:
        try:
            repaired, issues = repair_binding_document(
                document,
                request.app.state.settings,
                database,
                payload.component_ids,
                problems=problems,
                validate_component=validate_module_component,
            )
        except ValueError as error:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error
    response = {"document": repaired, "issues": issues, "revision": draft.revision}
    if problems is not None:
        response["configurationIssues"] = problems
    return response


@router.post("/{project_id}/draft-preview-lease", status_code=status.HTTP_204_NO_CONTENT)
def renew_draft_previews(
    project_id: str,
    payload: DraftPreviewLease,
    request: Request,
    database: DatabaseSession,
    user: LicensedUser,
) -> Response:
    """编辑器打开期间续期场景租约、私有自动导图预览与历史素材引用。"""
    require_project_write(request)
    if database.get(Project, project_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="仪表盘不存在。")
    settings = request.app.state.settings
    catalog = request.app.state.asset_catalog
    with catalog.mutation_lock:
        if payload.history_assets is not None:
            require_available_project_scenes(settings, set(payload.scenes), introducing=True)
            for asset_id in payload.history_assets:
                if asset_id.startswith(PREVIEW_PREFIX):
                    require_history_preview(
                        settings.studio3d_exports_dir, asset_id, project_id, user.id
                    )
                elif not catalog.asset_exists(asset_id):
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail={
                            "code": "ASSET_MISSING",
                            "message": f"历史素材已不存在：{asset_id}",
                        },
                    )
        for scene_id in set(payload.scenes):
            retain_scene(settings, scene_id)
        retain_previews(settings.studio3d_exports_dir, set(payload.exports), project_id, user.id)
        database.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{project_id}/draft/restore-popup-references")
def restore_project_popup_references(
    project_id: str,
    body: dict,
    request: Request,
    background_tasks: BackgroundTasks,
    database: DatabaseSession,
    user: LicensedUser,
) -> dict:
    """撤销一次全局弹窗被删时服务端对其他仪表盘引用的自动清空。

    只有目标草稿仍是回执签发时的修订、且签名有效时才回放；否则返回 409。
    """
    require_project_write(request)
    draft = database.get(ProjectDraft, project_id)
    if draft is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="项目草稿不存在。")
    receipt = body.get("receipt") if isinstance(body, dict) else None
    revision = body.get("revision") if isinstance(body, dict) else None
    added_ids = body.get("addedPopupIds") if isinstance(body, dict) else None
    if not isinstance(revision, int) or not isinstance(added_ids, list):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="请求参数不完整。")
    if draft.revision != revision:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "PROJECT_REVISION_CONFLICT", "message": "草稿已被其他页面更新。"},
        )
    restored = restore_popup_references(user.id, draft, receipt, {str(item) for item in added_ids})
    if restored is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "POPUP_RESTORE_CONFLICT", "message": "弹窗引用无法恢复，请刷新后重试。"},
        )
    restored = validate_panel_document(restored)
    stored = strip_document_popups(restored)
    with diagram_write_guard(request):
        _write_draft_document(database, user.id, project_id, body["revision"], serialize_document(stored), restored["schemaVersion"])
        _replace_draft_entity_refs(database, project_id, stored)
        database.commit()
    prune_after_edit(request.app)
    return _draft_update_response(
        request,
        background_tasks,
        database,
        project_id,
        body.get("projectName") or restricted_project_name(database, project_id),
    )




@router.put("/{project_id}/draft")

@router.put("/{project_id}/draft")
def update_project_draft(
    project_id: str,
    body: ProjectDraftUpdate,
    request: Request,
    background_tasks: BackgroundTasks,
    database: DatabaseSession,
    user: LicensedUser,
) -> dict:
    require_project_write(request)
    result = save_project_draft(
        request,
        database,
        project_id,
        body,
        user,
        validate_camera_addresses=validate_camera_source_addresses,
    )
    document = result["document"]
    popup_receipts = result["popup_receipts"]
    popup_undo_skipped = result["popup_undo_skipped"]
    if result["removed_scenes"]:
        background_tasks.add_task(prune_after_edit, request.app)
    log_operation(
        request,
        "success",
        "仪表盘编辑器",
        "配置",
        f"仪表盘草稿已保存：{document['name']}",
        projectId=project_id,
        projectName=document["name"],
        revision=body.revision + 1,
        eventType="操作记录",
        code="PROJECT_DRAFT_SAVED",
        phase="project-save",
    )
    # 广播「草稿变了」：墙板据 WS 事件立即重拉，不必等 10 秒轮询（见 display.ts）。放 background_tasks：保存响应不该等一次 WS 扇出完成。
    background_tasks.add_task(
        _publish_project_revision,
        getattr(request.app.state, "studio_ha", None),
        project_id,
        body.revision + 1,
    )
    extra: dict[str, Any] = {}
    if popup_receipts:
        extra["popupUndo"] = popup_receipts
    if popup_undo_skipped:
        extra["popupUndoSkipped"] = popup_undo_skipped
    return _draft_update_response(request, background_tasks, database, project_id, document["name"], extra or None)
