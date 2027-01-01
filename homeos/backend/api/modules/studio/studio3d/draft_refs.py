"""项目草稿派生引用索引：场景快照 / 素材 / 交互绑定目标身份。

``project_drafts.document_json`` 始终是唯一真源，这几张派生表只物化「文档里出现了
哪些引用」，让场景清理、导图覆盖校验与文件夹使用面扫描不必每次解析全表 JSON。

索引未建立或未回填（例如旧库升级被中断、或草稿损坏）时调用方会安全回退到全表
扫描；能安全解析时一次性回填并写入 ``project_draft_ref_index_state`` 标记。
"""

from __future__ import annotations

import json
import logging
from typing import Any, cast

from sqlalchemy import Table, and_, delete, or_, select, text
from sqlalchemy.exc import SQLAlchemyError

from .cleanup import COLLECTIONS, binding_key, collection
from .projects.schema import (
    ProjectDraft,
    ProjectDraftAssetRef,
    ProjectDraftBindingRef,
    ProjectDraftEntityRef,
    ProjectDraftSceneRef,
)
from ...dashboard.panel.asset_refs import document_asset_ids
from ....platform.contracts.scene_components import (
    USER_DECORATION_TYPE,
    module_components,
    strip_decoration_asset_prefix,
)
from ....platform.database.models import RuntimeKv
from ....platform.entity.refs import document_entity_ids

logger = logging.getLogger("homeos.studio3d.draft_refs")

_INDEX_TABLES = (
    "project_draft_entity_refs",
    "project_draft_scene_refs",
    "project_draft_asset_refs",
    "project_draft_binding_refs",
    "project_draft_ref_index_state",
)


def collect_scene_ids(value: Any) -> set[str]:
    """递归收集文档里出现的 ``sceneId``（与场景清理口径一致，去掉 ``user:`` 前缀）。"""
    result: set[str] = set()

    def visit(node: Any, depth: int = 0) -> None:
        if depth > 64:
            return
        if isinstance(node, dict):
            for key, item in node.items():
                if key == "sceneId" and isinstance(item, str) and item:
                    result.add(item.removeprefix("user:"))
                    continue
                visit(item, depth + 1)
        elif isinstance(node, list):
            for item in node:
                visit(item, depth + 1)

    visit(value)
    return result


#: 装饰模型引用索引（``model:<hex>`` 行）的回填标记，存放在既有 ``runtime_kv`` 表中，
#: 避免为派生索引新增表或列。
_MODEL_INDEX_MARKER_KEY = "studio_draft_ref_index_models_v1"


def collect_model_refs(value: Any) -> set[str]:
    """递归收集文档里 ``user-decoration`` 物件引用的装饰模型 id（已剥 ``model:`` 前缀）。"""
    result: set[str] = set()
    if not isinstance(value, (dict, list)):
        return result

    def visit(node: Any, depth: int = 0) -> None:
        if depth > 64:
            return
        if isinstance(node, dict):
            if node.get("type") == USER_DECORATION_TYPE:
                model_id = strip_decoration_asset_prefix(node.get("assetId") or node.get("modelAssetId"))
                if model_id:
                    result.add(model_id)
            for item in node.values():
                if isinstance(item, (dict, list)):
                    visit(item, depth + 1)
        elif isinstance(node, list):
            for item in node:
                if isinstance(item, (dict, list)):
                    visit(item, depth + 1)

    visit(value)
    return result


def collect_asset_refs(value: Any) -> set[str]:
    """收集文档引用的全部素材 id（含 ``studio3d:`` / ``user:`` / 字体 / 装饰模型）。"""
    if not isinstance(value, (dict, list)):
        return set()
    refs = document_asset_ids(value)
    refs.update(f"model:{model_id}" for model_id in collect_model_refs(value))
    return refs


def collect_binding_refs(document: Any) -> set[tuple[str, str, str, str]]:
    """收集交互控件绑定的目标身份 ``(sceneId, floorId, kind, id)``。"""
    result: set[tuple[str, str, str, str]] = set()
    if not isinstance(document, dict):
        return result
    for _, component in module_components(document):
        properties = component.get("properties") or {}
        if not isinstance(properties, dict):
            continue
        scene_id = properties.get("sceneId") or ""
        scene = scene_id if isinstance(scene_id, str) else ""
        for parts in COLLECTIONS:
            _, items = collection(properties, parts)
            for item in items:
                if not isinstance(item, dict):
                    continue
                key = binding_key(item, parts)
                floor = key[0] if isinstance(key[0], str) else ""
                kind = key[1] if isinstance(key[1], str) else ""
                ref_id = key[2] if isinstance(key[2], str) else ""
                if not floor and not ref_id:
                    continue
                result.add((scene, floor, kind, ref_id))
        # 窗帘组只按楼层归档（没有单一绑定身份）：索引一条合成行，楼层删除时才能命中所在项目。
        _, groups = collection(properties, ("environment", "curtainGroups"))
        for group in groups:
            if not isinstance(group, dict):
                continue
            floor = group.get("floorId")
            if isinstance(floor, str) and floor:
                result.add((scene, floor, "curtain", ""))
    return result


def extract_draft_refs(document: dict[str, Any]) -> tuple[set[str], set[str], set[tuple[str, str, str, str]]]:
    """迁移回填用的纯提取入口（场景 / 素材 / 绑定引用）。"""
    return collect_scene_ids(document), collect_asset_refs(document), collect_binding_refs(document)


def register_draft_ref_extractor() -> None:
    """把本模块维护的提取规则注册给 platform 迁移（组合根在 prepare_schema 前调用）。"""
    from ....platform.database.draft_ref_hooks import register_draft_ref_extractor as register

    register(extract_draft_refs)


def _replace_rows(database, model, project_id: str, rows: list[dict[str, str]]) -> None:
    database.execute(delete(model).where(model.project_id == project_id))
    if rows:
        database.execute(cast(Table, model.__table__).insert(), rows)


def replace_draft_refs(database, project_id: str, document: dict[str, Any]) -> None:
    """在同一事务内刷新项目草稿的全部派生引用（实体 / 场景 / 素材 / 绑定）。"""
    _replace_rows(
        database,
        ProjectDraftEntityRef,
        project_id,
        [{"project_id": project_id, "entity_id": entity_id} for entity_id in sorted(document_entity_ids(document))],
    )
    _replace_rows(
        database,
        ProjectDraftSceneRef,
        project_id,
        [{"project_id": project_id, "scene_id": scene_id} for scene_id in sorted(collect_scene_ids(document))],
    )
    _replace_rows(
        database,
        ProjectDraftAssetRef,
        project_id,
        [{"project_id": project_id, "asset_id": asset_id} for asset_id in sorted(collect_asset_refs(document))],
    )
    _replace_rows(
        database,
        ProjectDraftBindingRef,
        project_id,
        [
            {
                "project_id": project_id,
                "scene_id": scene_id,
                "floor_id": floor_id,
                "kind": kind,
                "ref_id": ref_id,
            }
            for scene_id, floor_id, kind, ref_id in sorted(collect_binding_refs(document))
        ],
    )


def _existing_tables(database, names: tuple[str, ...]) -> bool:
    try:
        placeholders = ", ".join(f":name{index}" for index in range(len(names)))
        params = {f"name{index}": name for index, name in enumerate(names)}
        rows = database.execute(
            text(f"SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ({placeholders})"),  # noqa: S608
            params,
        ).all()
        found = {str(row[0]) for row in rows}
        return set(names) <= found
    except SQLAlchemyError:
        return False


def _state_ready(database) -> bool:
    try:
        row = database.execute(
            text("SELECT 1 FROM project_draft_ref_index_state WHERE id = 1")
        ).first()
        return row is not None
    except SQLAlchemyError:
        return False


def _backfill_reference_indexes(database) -> bool:
    rows = database.execute(select(ProjectDraft.project_id, ProjectDraft.document_json)).all()
    decoded: list[tuple[str, dict[str, Any]]] = []
    for project_id, document_json in rows:
        try:
            document = json.loads(document_json)
            if not isinstance(document, dict):
                raise ValueError("dashboard document must be an object")
        except (TypeError, ValueError) as error:  # fmt: skip
            # 解析失败时不能把索引标成已回填：调用方需要 fail-closed 回退全表扫描。
            logger.warning("项目草稿 JSON 无法解析，跳过引用索引回填：project=%s（%s）", project_id, error)
            return False
        decoded.append((str(project_id), document))
    for project_id, document in decoded:
        replace_draft_refs(database, project_id, document)
    database.execute(text("INSERT OR IGNORE INTO project_draft_ref_index_state (id) VALUES (1)"))
    return True


def ensure_reference_index(database) -> bool:
    """确保派生引用索引表存在且已回填；失败时返回 ``False`` 交给调用方回退。"""
    if database is None:
        return False
    if not _existing_tables(database, _INDEX_TABLES):
        return False
    if _state_ready(database):
        return True
    try:
        if _backfill_reference_indexes(database):
            return True
    except SQLAlchemyError as error:
        logger.warning("项目草稿引用索引回填失败，回退全表扫描：%s", error)
    return False


def referenced_scene_ids_from_index(database) -> set[str] | None:
    """从派生索引读取全部被引用场景 id；索引不可用时返回 ``None``。"""
    if not ensure_reference_index(database):
        return None
    try:
        return {
            str(scene_id)
            for scene_id in database.scalars(select(ProjectDraftSceneRef.scene_id).distinct()).all()
        }
    except SQLAlchemyError as error:
        logger.warning("读取场景引用索引失败：%s", error)
        return None


def project_ids_with_asset_prefix(database, prefix: str) -> list[str] | None:
    """返回引用了指定素材前缀的项目 id；索引不可用时返回 ``None``。"""
    if not ensure_reference_index(database):
        return None
    try:
        statement = (
            select(ProjectDraftAssetRef.project_id)
            .where(ProjectDraftAssetRef.asset_id.startswith(prefix, autoescape=True))
            .distinct()
            .order_by(ProjectDraftAssetRef.project_id)
        )
        return [str(project_id) for project_id in database.scalars(statement).all()]
    except SQLAlchemyError as error:
        logger.warning("读取素材引用索引失败：%s", error)
        return None


def project_ids_referencing_assets(database, asset_ids: set[str]) -> set[str] | None:
    """返回引用了任一素材 id 的项目 id 集合；索引不可用时返回 ``None``。"""
    if not asset_ids:
        return set()
    if not ensure_reference_index(database):
        return None
    try:
        statement = (
            select(ProjectDraftAssetRef.project_id)
            .where(ProjectDraftAssetRef.asset_id.in_(sorted(asset_ids)))
            .distinct()
        )
        return {str(project_id) for project_id in database.scalars(statement).all()}
    except SQLAlchemyError as error:
        logger.warning("读取素材引用索引失败：%s", error)
        return None


def project_ids_referencing_model(database, asset_id: str) -> list[str] | None:
    """返回引用了指定装饰模型的项目 id；索引不可用/无法回填时返回 ``None``。"""
    model_id = strip_decoration_asset_prefix(asset_id)
    if not model_id:
        return []
    if not _ensure_model_reference_index(database):
        return None
    try:
        statement = (
            select(ProjectDraftAssetRef.project_id)
            .where(ProjectDraftAssetRef.asset_id == f"model:{model_id}")
            .distinct()
            .order_by(ProjectDraftAssetRef.project_id)
        )
        return [str(project_id) for project_id in database.scalars(statement).all()]
    except SQLAlchemyError as error:
        logger.warning("读取装饰模型引用索引失败，回退全表扫描：%s", error)
        return None


def _ensure_model_reference_index(database) -> bool:
    """确保既有索引包含装饰模型引用行；老库通过 ``runtime_kv`` 标记做一次增量回填。"""
    if database is None:
        return False
    try:
        if database.get(RuntimeKv, _MODEL_INDEX_MARKER_KEY) is not None:
            return True
    except SQLAlchemyError:
        return False
    if not ensure_reference_index(database):
        return False
    try:
        rows = database.execute(select(ProjectDraft.project_id, ProjectDraft.document_json)).all()
        payload: list[dict[str, str]] = []
        for project_id, document_json in rows:
            try:
                document = json.loads(document_json)
                if not isinstance(document, dict):
                    raise ValueError("dashboard document must be an object")
            except (TypeError, ValueError) as error:  # fmt: skip
                # 草稿损坏时不写标记，调用方回退原全表检查（保持 fail-closed 语义）。
                logger.warning("项目草稿 JSON 无法解析，跳过装饰模型引用回填：project=%s（%s）", project_id, error)
                return False
            pid = str(project_id)
            payload.extend(
                {"project_id": pid, "asset_id": f"model:{model_id}"}
                for model_id in sorted(collect_model_refs(document))
            )
        database.execute(
            delete(ProjectDraftAssetRef).where(ProjectDraftAssetRef.asset_id.startswith("model:", autoescape=True))
        )
        if payload:
            database.execute(cast(Table, ProjectDraftAssetRef.__table__).insert(), payload)
        database.add(RuntimeKv(id=_MODEL_INDEX_MARKER_KEY, data="true"))
        database.commit()
        return True
    except SQLAlchemyError as error:
        logger.warning("回填装饰模型引用索引失败，回退全表扫描：%s", error)
        try:
            database.rollback()
        except SQLAlchemyError:
            pass
        return False


def project_ids_for_binding_changes(
    database,
    removed: set[tuple[str, str, str]],
    added: set[tuple[str, str, str]],
    archive: list,
) -> set[str] | None:
    """清理计划只需要载入「引用了被删身份」或「归档里有可恢复条目」的草稿。"""
    if not ensure_reference_index(database):
        return None
    candidates: set[str] = set()
    try:
        conditions = []
        removed_floors = {key[0] for key in removed if key[1] == "floor" and isinstance(key[0], str) and key[0]}
        if removed_floors:
            conditions.append(ProjectDraftBindingRef.floor_id.in_(sorted(removed_floors)))
        for floor, kind, ref_id in removed:
            if kind == "floor" or not isinstance(floor, str) or not isinstance(kind, str) or not isinstance(ref_id, str):
                continue
            conditions.append(
                and_(
                    ProjectDraftBindingRef.floor_id == floor,
                    ProjectDraftBindingRef.kind == kind,
                    ProjectDraftBindingRef.ref_id == ref_id,
                )
            )
        if conditions:
            rows = database.scalars(
                select(ProjectDraftBindingRef.project_id).where(or_(*conditions)).distinct()
            ).all()
            candidates.update(str(project_id) for project_id in rows)
    except SQLAlchemyError as error:
        logger.warning("读取交互绑定引用索引失败，回退全表扫描：%s", error)
        return None
    added_floors = {key[0] for key in added if key[1] == "floor" and isinstance(key[0], str) and key[0]}
    for entry in archive:
        if not isinstance(entry, dict):
            continue
        key = entry.get("key")
        restore_floor = entry.get("restoreFloorId")
        path = entry.get("path")
        matches = (
            (key is None
            and tuple(path or ()) != ("lightCombinations",))
            or (isinstance(key, list) and tuple(key) in added)
            or (isinstance(restore_floor, str) and restore_floor in added_floors)
        )
        scope = entry.get("scope")
        if matches and isinstance(scope, list) and scope and isinstance(scope[0], str):
            candidates.add(scope[0])
    return candidates


__all__ = [
    "collect_asset_refs",
    "collect_binding_refs",
    "collect_model_refs",
    "collect_scene_ids",
    "ensure_reference_index",
    "extract_draft_refs",
    "project_ids_for_binding_changes",
    "project_ids_referencing_assets",
    "project_ids_referencing_model",
    "project_ids_with_asset_prefix",
    "referenced_scene_ids_from_index",
    "register_draft_ref_extractor",
    "replace_draft_refs",
]
