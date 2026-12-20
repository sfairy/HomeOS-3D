"""仪表盘（项目）与其草稿的接口，编辑器的所有读写都落在这里。 路由前缀 /api/v1/projects。"""

from __future__ import annotations

import json
import logging
import re
from contextlib import nullcontext
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response, status
from sqlalchemy import Table, and_, case, delete, or_, select, update
from sqlalchemy.exc import IntegrityError

from .ha.routes import ha_catalog_status
from .proxy.go2rtc import validate_camera_source_addresses
from ..api_payloads import (
    DraftPreviewLease,
    ProjectBindingCheckRequest,
    ProjectCreateRequest,
    ProjectDeleteRequest,
    ProjectDraftUpdate,
    ProjectDuplicateRequest,
)
from ..dependencies import (
    DatabaseSession,
    LicensedUser,
    LicensedViewer,
    require_license_feature,
    require_viewer_project,
)
from ..domains.interaction3d.access import (
    document_scene_ids,
    validate_module_component,
)
from ..domains.interaction3d.access import (
    require_access as require_interaction3d_access,
)
from ..domains.interaction3d.access import (
    require_document_changes as require_interaction3d_changes,
)
from ..domains.license import features as feature_codes
from ..domains.studio3d.cleanup import (
    new_binding_references,
    repair_binding_document,
    require_current_binding_references,
)
from ..domains.studio3d.diagram_previews import (
    PREFIX as PREVIEW_PREFIX,
)
from ..domains.studio3d.diagram_previews import (
    commit_diagram_save,
    diagram_write_guard,
    require_history_preview,
    resolve_document_previews,
    retain_previews,
)
from ..domains.studio3d.models import MODEL_UUID, RETIRED_SCENE_KEY
from ..domains.studio3d.projects.schema import (
    Project,
    ProjectDraft,
    ProjectDraftEntityRef,
)
from ..domains.studio3d.scene_cleanup import prune_after_edit, retain_scene
from ..domains.ui_config.global_popups import (
    clear_popup_references,
    global_popup_state,
    global_popups,
    hydrate_document_popups,
    popup_undo_receipt,
    restore_popup_references,
    strip_document_popups,
)
from ..domains.ui_config.models import GlobalCustomPopupState
from ..panel.asset_refs import material_theme_ids_in_document, validate_assets
from ..panel.documents import create_blank_project
from ..panel.schema import validate_panel_document
from ..platform.core.db.database import begin_read_snapshot
from ..platform.core.db.exec import run_db
from ..platform.core.entity.refs import document_entity_ids
from ..platform.core.http.diagnostics import log_operation
from ..platform.core.http.ha_source import require_ha_source
from ..platform.core.http.http_cache import (
    etag_matches as _etag_matches,
)
from ..platform.core.http.http_cache import make_etag, not_modified, set_private_revalidate
from ..platform.core.json_validation import require_finite_json_value

router = APIRouter(prefix="/projects", tags=["projects"])

_logger = logging.getLogger("homeos.api.projects")


def require_project_write(request: Request) -> None:
    if not request.app.state.license_service.allows(feature_codes.FEATURE_PROJECTS_WRITE):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="当前授权不允许修改仪表盘。")


def require_current_bindings(
    request: Request, database: DatabaseSession, document: dict, previous: dict | None = None
) -> None:
    """新增的 3D 绑定必须能在当前户型图里找到对应身份（409 守卫）。

    撤销/粘贴/复制会把已删模型重新绑回来；这里只拦新出现的绑定，历史遗留失效绑定不阻断普通保存。
    """
    references = new_binding_references(document, previous)
    if not references:
        return
    with request.app.state.asset_catalog.mutation_lock:
        require_current_binding_references(request.app.state.settings, database, references)


def validate_document_assets(request: Request, document: dict) -> set[str]:
    """校验文档引用的图片仍存在，返回可变素材 id（``user:`` / ``studio3d:``）。

    实体校验收敛到 `panel.asset_refs`，这里只保留从 request 取 catalog 的绑定层。
    """
    return validate_assets(request.app.state.asset_catalog, document)


def validate_document_material_themes(request: Request, document: dict) -> None:
    """校验文档里引用的材质主题仍然存在。

    主题独立持久化，删主题前已拦截仍被引用，但草稿可能来自另一个窗口/备份仍指向已删主题。
    这里只拒绝确实不存在的主题；格式不对由 `panel.schema` 负责。
    """
    store = getattr(request.app.state, "material_themes", None)
    if store is None:
        return
    theme_ids = material_theme_ids_in_document(document)
    missing = sorted(theme_id for theme_id in theme_ids if not store.exists(theme_id))
    if not missing:
        return
    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail={
            "code": "MATERIAL_THEME_NOT_FOUND",
            "message": "文档引用的材质主题已被删除，请重新选择。",
            "themes": missing,
        },
    )


def require_available_project_scenes(settings, scene_ids: set[str], *, introducing: bool = True) -> None:
    """与素材目录写锁同锁校验项目新引入/保留的场景快照仍然有效。"""
    directory = Path(settings.data_dir) / "modules" / "interaction3d" / "scenes"
    for scene_id in sorted(scene_ids):
        if not isinstance(scene_id, str) or MODEL_UUID.fullmatch(scene_id) is None:
            continue
        try:
            snapshot = json.loads((directory / f"{scene_id}.json").read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            snapshot = None
        if introducing and (not isinstance(snapshot, dict) or not isinstance(snapshot.get("scene"), dict)):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail={
                    "code": "SCENE_MISSING",
                    "message": f"户型快照已失效，请重新载入户型：{scene_id}",
                },
            )
        if isinstance(snapshot, dict) and snapshot.get(RETIRED_SCENE_KEY) is True:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "STUDIO3D_BINDING_CONFLICT",
                    "message": "此户型快照中的装饰已删除。请从「户型与布局」重新载入户型后再保存。",
                },
            )


def serialize_document(document: object) -> str:
    return json.dumps(document, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def project_body(project: Project, draft: ProjectDraft | None = None) -> dict:
    body = {
        "id": project.id,
        "name": project.name,
        "slug": project.slug,
        "description": project.description,
        "createdAt": project.created_at,
        "updatedAt": project.updated_at,
    }
    if draft is not None:
        body["draftRevision"] = draft.revision
        body["schemaVersion"] = draft.schema_version
    return body


def unique_slug(database: DatabaseSession, name: str) -> str:
    base = re.sub("[^a-z0-9]+", "-", name.lower()).strip("-")[:96] or "dashboard"
    candidate = base
    suffix = 2
    while database.scalar(select(Project.id).where(Project.slug == candidate)):
        candidate = f"{base}-{suffix}"
        suffix += 1
    return candidate


def ensure_unique_project_name(database: DatabaseSession, name: str, exclude_project_id: str | None = None) -> None:
    query = select(Project.id).where(Project.name == name)
    if exclude_project_id:
        query = query.where(Project.id != exclude_project_id)
    if database.scalar(query):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="仪表盘名称已存在。")


def commit_project_name(database: DatabaseSession) -> None:
    try:
        database.commit()
    except IntegrityError as error:
        database.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="仪表盘名称已存在。") from error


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
    }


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
            reviewed = display_version(None)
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


def _collect_removed_popup_ids(document_value: dict, stored_global_popups: list, popups_dirty: bool) -> set[str]:
    """本次提交相对已存全局弹窗被移除的 id 集合（未标记 dirty 时为空）。"""
    submitted_popup_ids = {
        popup_id
        for popup in (document_value.get("customPopups") or [])
        if isinstance(popup, dict) and isinstance((popup_id := popup.get("id")), str)
    }
    if not popups_dirty:
        return set()
    stored_popup_ids = {
        popup_id
        for popup in stored_global_popups
        if isinstance(popup, dict) and isinstance((popup_id := popup.get("id")), str)
    }
    # 注意方向：dirty 时 ``document.customPopups`` 是**全量新列表**，所以「被移除」= 库里有的 − 本次提交的。写反的话，**新增**的弹窗会被当成被删，于是它自己的引用被改写成 ``type: 'none'``，其它仪表盘的引用也被一起清掉。
    return stored_popup_ids - submitted_popup_ids


def _write_global_popups(
    database: DatabaseSession, user_id: str, submitted_popups: list, expected_revision: int
) -> None:
    """乐观锁写入全局弹窗表；修订号被并发改动时回滚并抛 409。"""
    popup_result = database.execute(
        update(GlobalCustomPopupState)
        .where(GlobalCustomPopupState.id == 1, GlobalCustomPopupState.revision == expected_revision)
        .values(
            popups_json=serialize_document(submitted_popups),
            revision=GlobalCustomPopupState.revision + 1,
            updated_by=user_id,
        )
        .execution_options(synchronize_session=False)
    )
    if popup_result.rowcount != 1:  # pyright: ignore[reportAttributeAccessIssue]
        database.rollback()
        current_popup_revision = database.scalar(
            select(GlobalCustomPopupState.revision).where(GlobalCustomPopupState.id == 1)
        )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "GLOBAL_POPUP_REVISION_CONFLICT",
                "message": "全局组合弹窗已在其他仪表盘中更新，请刷新后重试。",
                "currentRevision": current_popup_revision,
            },
        )


def _remove_popup_refs_from_drafts(
    database: DatabaseSession,
    user_id: str,
    removed_popup_ids: set[str],
    project_id: str,
    receipts: list[dict] | None = None,
) -> None:
    """把已删除的全局弹窗引用从其余仪表盘草稿中摘除（逐草稿乐观锁）。

    被改写的位置同步记录为撤销回执，调用方随响应下发；
    保存失败回滚时整个事务回退，回执不会泄露。
    """
    if not removed_popup_ids:
        return
    candidates = database.execute(
        select(ProjectDraft.project_id, ProjectDraft.revision, ProjectDraft.document_json)
        .where(ProjectDraft.project_id != project_id)
        .where(
            or_(
                *(
                    ProjectDraft.document_json.contains(popup_id, autoescape=True)
                    for popup_id in removed_popup_ids
                )
            )
        )
    ).all()
    pending_updates: list[dict[str, Any]] = []
    for candidate_project_id, candidate_revision, document_json in candidates:
        try:
            referenced_document = json.loads(document_json)
        except (TypeError, json.JSONDecodeError):  # fmt: skip
            continue
        cleared_changes: list = []
        if not clear_popup_references(referenced_document, removed_popup_ids, cleared_changes):
            continue
        pending_updates.append(
            {
                "project_id": candidate_project_id,
                "revision": candidate_revision,
                "next_revision": candidate_revision + 1,
                "document_json": serialize_document(referenced_document),
                "cleared_changes": cleared_changes,
            }
        )
    if not pending_updates:
        return
    conditions = [
        and_(
            ProjectDraft.project_id == item["project_id"],
            ProjectDraft.revision == item["revision"],
        )
        for item in pending_updates
    ]
    referenced_result = database.execute(
        update(ProjectDraft)
        .where(or_(*conditions))
        .values(
            document_json=case(
                *((condition, item["document_json"]) for condition, item in zip(conditions, pending_updates, strict=False)),
                else_=ProjectDraft.document_json,
            ),
            revision=case(
                *((condition, item["next_revision"]) for condition, item in zip(conditions, pending_updates, strict=False)),
                else_=ProjectDraft.revision,
            ),
            updated_by=user_id,
        )
        .execution_options(synchronize_session=False)
    )
    if referenced_result.rowcount != len(pending_updates):  # pyright: ignore[reportAttributeAccessIssue]
        database.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "PROJECT_REVISION_CONFLICT",
                "message": "其他仪表盘正在更新，组合弹窗尚未删除，请重试。",
            },
        )
    if receipts is not None:
        for item in pending_updates:
            receipts.append(
                popup_undo_receipt(
                    user_id,
                    item["project_id"],
                    item["next_revision"],
                    item["cleared_changes"],
                )
            )


def _replace_draft_entity_refs(database: DatabaseSession, project_id: str, document: dict[str, Any]) -> None:
    """把草稿文档引用的实体写进派生表（与草稿同事务）。

    ``document_json`` 仍是唯一真源：这里只是把「文档里出现了哪些实体」物化，避免
    ``_load_persistent_entity_ids`` 每次保存都解析全表 JSON。先删后插的代价是每个项目
    几十到几百行，远小于解析 30–90KB 文档。
    """
    database.execute(delete(ProjectDraftEntityRef).where(ProjectDraftEntityRef.project_id == project_id))
    entity_ids = sorted(document_entity_ids(document))
    if not entity_ids:
        return
    database.execute(
        cast(Table, ProjectDraftEntityRef.__table__).insert(),
        [{"project_id": project_id, "entity_id": entity_id} for entity_id in entity_ids],
    )


def _write_draft_document(
    database: DatabaseSession,
    user_id: str,
    project_id: str,
    draft_revision: int,
    serialized_document: str,
    schema_version: object,
) -> None:
    """乐观锁写入项目草稿文档；修订号被并发改动时回滚并抛 409/404。"""
    write_result = database.execute(
        update(ProjectDraft)
        .where(ProjectDraft.project_id == project_id, ProjectDraft.revision == draft_revision)
        .values(
            document_json=serialized_document,
            schema_version=schema_version,
            revision=ProjectDraft.revision + 1,
            updated_by=user_id,
        )
        .execution_options(synchronize_session=False)
    )
    if write_result.rowcount != 1:  # pyright: ignore[reportAttributeAccessIssue]
        database.rollback()
        current_revision = database.scalar(select(ProjectDraft.revision).where(ProjectDraft.project_id == project_id))
        if current_revision is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="项目草稿不存在。")
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "PROJECT_REVISION_CONFLICT",
                "message": "草稿已被其他页面更新。",
                "currentRevision": current_revision,
            },
        )


async def _publish_project_revision(hub: Any, project_id: str, revision: int) -> None:
    """广播「这个仪表盘草稿有新版本」，让墙板立即重拉而不是等轮询。

    ``hub`` 取 ``app.state.studio_ha``（它持有 ``state_hub``）；未装配时静默跳过 ——
    保存本身已经成功，广播失败只影响「墙板多久看到」。
    """
    state_hub = getattr(hub, "state_hub", None)
    if state_hub is None:
        return
    try:
        await state_hub.publish({"type": "project_revision_changed", "projectId": project_id, "revision": revision})
    except Exception:
        _logger.warning("仪表盘草稿变更广播失败：%s", project_id, exc_info=True)


#: 草稿 JSON 里出现的主题 id（直接字符串扫描，避免为一次 revision 轮询解析整份文档）。
_THEME_ID_IN_DOCUMENT = re.compile(r"mtheme:[0-9a-f]{32}")


def add_material_theme_revision(request: Request, document_json: str | None, payload: dict[str, Any]) -> None:
    """把「本文档引用的材质主题修订号」汇总进 revision 载荷。

    主题独立持久化，不随草稿 revision 变化；不挂这一项，改了主题的展示端要等
    下一次草稿保存才会刷新。无主题引用时不写字段（与「主题功能未启用」区分）。
    """
    store = getattr(request.app.state, "material_themes", None)
    if store is None or not document_json:
        return
    theme_ids = set(_THEME_ID_IN_DOCUMENT.findall(document_json))
    if not theme_ids:
        return
    revision = store.revision_for(theme_ids)
    if revision:
        payload["materialThemeRevision"] = revision


async def publish_material_themes_changed(request: Request, project_id: str | None) -> None:
    """广播「材质主题（或材质库）变了」，让已打开的展示端立即重拉主题。

    与 :func:`_publish_project_revision` 同一路通道（``StateHub``）。未装配时静默跳过：
    写入本身已经成功，广播只影响「墙板多久看到」。
    """
    hub = getattr(request.app.state, "studio_ha", None)
    state_hub = getattr(hub, "state_hub", None) if hub is not None else None
    if state_hub is None:
        return
    event: dict[str, Any] = {"type": "material_themes_changed"}
    if project_id:
        event["projectId"] = project_id
    try:
        await state_hub.publish(event)
    except Exception:
        _logger.warning("材质主题变更广播失败：%s", project_id, exc_info=True)


def _draft_update_response(
    request: Request,
    background_tasks: BackgroundTasks,
    database: DatabaseSession,
    project_id: str,
    project_name: object,
    extra: dict | None = None,
) -> dict:
    """写入成功后的收尾：刷新实体缓存、记录日志并返回回显载荷。"""
    background_tasks.add_task(request.app.state.studio_ha.refresh_persistent_entity_ids, ensure_states=False)
    database.expire_all()
    draft = database.get(ProjectDraft, project_id)
    if draft is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="项目草稿不存在。")
    log_operation(
        request,
        "success",
        "仪表盘编辑器",
        "配置",
        f"仪表盘已保存：{project_name}（修订 {draft.revision}）",
        projectId=project_id,
        projectName=project_name,
        revision=draft.revision,
        code="PROJECT_SAVED",
        eventType="操作记录",
        phase="project-save",
    )
    hydrated_document = hydrate_document_popups(database, json.loads(draft.document_json))
    draft_body = {
        "projectId": project_id,
        "schemaVersion": draft.schema_version,
        "revision": draft.revision,
        "globalPopupRevision": global_popup_state(database).revision,
        "document": hydrated_document,
        "updatedAt": draft.updated_at,
    }
    if extra:
        draft_body.update(extra)
    database.close()
    return draft_body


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


def restricted_project_name(database: DatabaseSession, project_id: str) -> str:
    project = database.get(Project, project_id)
    return project.name if project is not None else project_id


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
    require_ha_source(request, body.expected_ha_source)
    draft = database.get(ProjectDraft, project_id)
    if draft is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="项目草稿不存在。")
    if draft.revision != body.revision:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "PROJECT_REVISION_CONFLICT",
                "message": "草稿已被其他页面更新。",
                "currentRevision": draft.revision,
            },
        )
    popup_state = global_popup_state(database)
    document_value = dict(body.document)
    stored_global_popups = global_popups(database)
    if not body.global_popups_dirty:
        document_value["customPopups"] = stored_global_popups
    removed_popup_ids = _collect_removed_popup_ids(document_value, stored_global_popups, body.global_popups_dirty)
    clear_popup_references(document_value, removed_popup_ids)
    try:
        require_finite_json_value(document_value, location="document")
        require_finite_json_value(body.popup_undo, location="popupUndo")
        document = validate_panel_document(document_value)
        # 摄像头地址在这里把关：保存期只做字面量/格式校验（不连摄像头），已停用的地址保留下来，切回 go2rtc 时不必重填。
        validate_camera_source_addresses(document)
    except ValueError as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error
    previous_document = hydrate_document_popups(database, json.loads(draft.document_json))
    validate_document_material_themes(request, document)
    require_interaction3d_changes(
        request,
        document,
        previous_document,
        database=database,
    )
    require_current_bindings(request, database, document, previous_document)
    user_asset_ids = validate_document_assets(request, document)
    if document["projectId"] != project_id:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="文档 projectId 与项目不匹配。")
    ensure_unique_project_name(database, document["name"], exclude_project_id=project_id)
    submitted_popups = document.get("customPopups") or []
    global_popups_changed = body.global_popups_dirty and serialize_document(submitted_popups) != serialize_document(
        stored_global_popups
    )
    expected_global_popup_revision = body.global_popup_revision or popup_state.revision
    if global_popups_changed and expected_global_popup_revision != popup_state.revision:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "GLOBAL_POPUP_REVISION_CONFLICT",
                "message": "全局组合弹窗已在其他仪表盘中更新，请刷新后重试。",
                "currentRevision": popup_state.revision,
            },
        )
    stored_document = strip_document_popups(document)
    previous_scenes = document_scene_ids(previous_document)
    next_scenes = document_scene_ids(document)
    introduced_scenes = document_scene_ids(stored_document) - document_scene_ids(
        strip_document_popups(previous_document)
    )
    if global_popups_changed:
        introduced_scenes |= document_scene_ids(submitted_popups) - document_scene_ids(stored_global_popups)
    removed_scenes = previous_scenes - next_scenes
    # 自动导图私有预览：在本请求副本上解析为正式素材 id，保存时原子发布。
    pending_previews = resolve_document_previews(
        document, request.app.state.settings, project_id, user.id
    )
    serialized_document = serialize_document(stored_document)
    asset_guard = (
        diagram_write_guard(request)
        if (user_asset_ids or pending_previews)
        else nullcontext()
    )
    popup_receipts: list[dict] = []
    popup_undo_skipped: list[str] = []
    submitted_popup_ids = {
        popup_id
        for popup in submitted_popups
        if isinstance(popup, dict) and isinstance((popup_id := popup.get("id")), str)
    }
    stored_popup_ids = {
        popup_id
        for popup in stored_global_popups
        if isinstance(popup, dict) and isinstance((popup_id := popup.get("id")), str)
    }
    added_popup_ids = submitted_popup_ids - stored_popup_ids
    undo_receipts: list[dict[str, Any]] = []
    seen_receipts: set[tuple[str, int, str]] = set()
    for raw_receipt in body.popup_undo:
        receipt = raw_receipt.model_dump(by_alias=True)
        other_id = receipt.get("projectId")
        if not isinstance(other_id, str) or other_id == project_id:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="无效的弹窗撤销记录。")
        dedupe_key = (other_id, int(receipt.get("revision") or 0), str(receipt.get("signature") or ""))
        if dedupe_key in seen_receipts:
            continue
        seen_receipts.add(dedupe_key)
        undo_receipts.append(receipt)
    if undo_receipts:
        other_ids = list(dict.fromkeys(str(receipt["projectId"]) for receipt in undo_receipts))
        other_drafts = {
            draft.project_id: draft
            for draft in database.scalars(
                select(ProjectDraft)
                .where(ProjectDraft.project_id.in_(other_ids))
                .execution_options(populate_existing=True)
            ).all()
        }
        other_names = dict(
            database.execute(select(Project.id, Project.name).where(Project.id.in_(other_ids))).all()
        )
        undo_touched = False
        for receipt in undo_receipts:
            other_id = str(receipt["projectId"])
            other = other_drafts.get(other_id)
            if other is None:
                popup_undo_skipped.append(other_names.get(other_id) or other_id)
                continue
            restored = restore_popup_references(user.id, other, receipt, added_popup_ids)
            if restored is None:
                popup_undo_skipped.append(other_names.get(other_id) or other_id)
                continue
            validated_restored = validate_panel_document(restored)
            stored_restored = strip_document_popups(validated_restored)
            other.document_json = serialize_document(stored_restored)
            _replace_draft_entity_refs(database, other_id, stored_restored)
            other.updated_by = user.id
            other.revision += 1
            undo_touched = True
        if undo_touched:
            database.flush()
    require_available_project_scenes(request.app.state.settings, introduced_scenes)
    for scene_id in removed_scenes:
        retain_scene(request.app.state.settings, scene_id)
    with asset_guard:
        if user_asset_ids:
            validate_document_assets(request, document)
        if global_popups_changed:
            _write_global_popups(database, user.id, submitted_popups, expected_global_popup_revision)
            if removed_popup_ids:
                _remove_popup_refs_from_drafts(
                    database, user.id, removed_popup_ids, project_id, popup_receipts
                )
        _write_draft_document(
            database, user.id, project_id, body.revision, serialized_document, document["schemaVersion"]
        )
        _replace_draft_entity_refs(database, project_id, stored_document)
        database.execute(update(Project).where(Project.id == project_id).values(name=document["name"]))
        commit_diagram_save(
            request.app.state.settings,
            database,
            request.app.state.asset_catalog,
            pending_previews,
            project_id,
        )
        commit_project_name(database)
    if removed_scenes:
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
