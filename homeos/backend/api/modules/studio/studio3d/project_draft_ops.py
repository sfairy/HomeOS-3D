"""仪表盘草稿事务后处理：全局弹窗引用摘除、派生引用索引、乐观锁写入与修订广播。

从 ``api/projects.py`` 下沉，路由只保留鉴权 / DTO / 调用；保持原有函数名以便路由与测试兼容。
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from fastapi import BackgroundTasks, HTTPException, Request, status
from sqlalchemy import and_, case, or_, select, update
from sqlalchemy.orm import Session

from .draft_refs import replace_draft_refs
from .projects.schema import ProjectDraft
from ...settings.ui_config.global_popups import (
    clear_popup_references,
    global_popup_state,
    hydrate_document_popups,
    popup_undo_receipt,
)
from ...settings.ui_config.models import GlobalCustomPopupState
from ....platform.http.diagnostics import log_operation

logger = logging.getLogger("homeos.studio3d.project_draft_ops")


def serialize_document(document: object) -> str:
    return json.dumps(document, ensure_ascii=False, sort_keys=True, separators=(",", ":"))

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
    database: Session, user_id: str, submitted_popups: list, expected_revision: int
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
    database: Session,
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
                "document": referenced_document,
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
    for item in pending_updates:
        replace_draft_refs(database, item["project_id"], item["document"])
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


def _replace_draft_entity_refs(database: Session, project_id: str, document: dict[str, Any]) -> None:
    """把草稿文档引用的实体 / 场景 / 素材 / 交互绑定写进派生索引（与草稿同事务）。

    ``document_json`` 仍是唯一真源：这里只是把「文档里出现了哪些引用」物化，避免
    场景清理、导图覆盖校验与使用面扫描每次解析全表 JSON。先删后插的代价是每个项目
    几十到几百行，远小于解析 30–90KB 文档。
    """
    replace_draft_refs(database, project_id, document)


def _write_draft_document(
    database: Session,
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
        logger.warning("仪表盘草稿变更广播失败：%s", project_id, exc_info=True)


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
        logger.warning("材质主题变更广播失败：%s", project_id, exc_info=True)


def _draft_update_response(
    request: Request,
    background_tasks: BackgroundTasks,
    database: Session,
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
