"""仪表盘（项目）保存与校验用例：从路由层下沉到 ``modules/dashboard/projects``。

路由层只负责 HTTP 参数 / 响应与背景任务；这里的用例函数保持行为与错误语义不变。
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from contextlib import nullcontext
from pathlib import Path
from typing import Any

from fastapi import HTTPException, Request, status
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from ..panel.asset_refs import material_theme_ids_in_document, validate_assets
from ..panel.schema import validate_panel_document
from ...license import features as feature_codes
from ...settings.ui_config.global_popups import (
    clear_popup_references,
    global_popup_state,
    global_popups,
    hydrate_document_popups,
    restore_popup_references,
    strip_document_popups,
)
from ...studio.interaction3d.access import document_scene_ids
from ...studio.interaction3d.access import require_document_changes as require_interaction3d_changes
from ...studio.studio3d.cleanup import (
    new_binding_references,
    require_current_binding_references,
)
from ...studio.studio3d.diagram_previews import (
    commit_diagram_save,
    diagram_write_guard,
    resolve_document_previews,
)
from ...studio.studio3d.models import MODEL_UUID, RETIRED_SCENE_KEY
from ...studio.studio3d.project_draft_ops import (
    _collect_removed_popup_ids,
    _remove_popup_refs_from_drafts,
    _replace_draft_entity_refs,
    _write_draft_document,
    _write_global_popups,
    serialize_document,
)
from ...studio.studio3d.projects.schema import Project, ProjectDraft
from ...studio.studio3d.scene_cleanup import retain_scene
from ....platform.config.json_validation import require_finite_json_value
from ....platform.http.ha_source import require_ha_source


def require_project_write(request: Request) -> None:
    if not request.app.state.license_service.allows(feature_codes.FEATURE_PROJECTS_WRITE):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="当前授权不允许修改仪表盘。")


def require_current_bindings(
    request: Request, database: Any, document: dict, previous: dict | None = None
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


def unique_slug(database: Any, name: str) -> str:
    base = re.sub("[^a-z0-9]+", "-", name.lower()).strip("-")[:96] or "dashboard"
    candidate = base
    suffix = 2
    while database.scalar(select(Project.id).where(Project.slug == candidate)):
        candidate = f"{base}-{suffix}"
        suffix += 1
    return candidate


def ensure_unique_project_name(database: Any, name: str, exclude_project_id: str | None = None) -> None:
    query = select(Project.id).where(Project.name == name)
    if exclude_project_id:
        query = query.where(Project.id != exclude_project_id)
    if database.scalar(query):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="仪表盘名称已存在。")


def commit_project_name(database: Any) -> None:
    try:
        database.commit()
    except IntegrityError as error:
        database.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="仪表盘名称已存在。") from error


def restricted_project_name(database: Any, project_id: str) -> str:
    project = database.get(Project, project_id)
    return project.name if project is not None else project_id


def save_project_draft(
    request: Request,
    database: Any,
    project_id: str,
    body: Any,
    user: Any,
    *,
    validate_camera_addresses: Callable[[Any], None],
) -> dict[str, Any]:
    """保存仪表盘草稿：校验、全局弹窗/引用同步、场景租约与事务提交。"""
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
        validate_camera_addresses(document)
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
    if global_popups_changed and not body.popup_pages_supported:
        by_id = {
            popup["id"]: popup
            for popup in submitted_popups
            if isinstance(popup, dict) and isinstance(popup.get("id"), str)
        }
        if any(
            isinstance(popup, dict)
            and popup.get("pages")
            and isinstance(popup.get("id"), str)
            and by_id.get(popup["id"]) != popup
            for popup in stored_global_popups
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "POPUP_PAGES_UNSUPPORTED",
                    "message": "当前编辑器不支持组合弹窗分页，请刷新后重试。",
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
    connector = getattr(request.app.state, "ha_connector", None)
    if connector is not None:
        try:
            configure_covers = getattr(connector, "configure_covers_from_projects", None)
            if callable(configure_covers):
                configure_covers()
            refresh_cover_times = getattr(connector, "_refresh_cover_times", None)
            if callable(refresh_cover_times):
                refresh_cover_times()
        except Exception:
            pass
    return {
        "document": document,
        "popup_receipts": popup_receipts,
        "popup_undo_skipped": popup_undo_skipped,
        "removed_scenes": removed_scenes,
    }
