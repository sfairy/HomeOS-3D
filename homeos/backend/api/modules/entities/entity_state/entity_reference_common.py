"""实体反向引用查询与解绑（对齐 ``state-store/entity-references*.ts``）。"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable
from contextlib import AbstractContextManager
from functools import lru_cache
from typing import TYPE_CHECKING, Any, NotRequired, Protocol, TypedDict

from .alert_watch_index import AlertWatchIndexDeps

if TYPE_CHECKING:
    pass

logger = logging.getLogger("homeos.state_store.entity_references")


class AppConfigPort(Protocol):
    """``AppConfigService`` 中本模块用到的两件事（读整份配置 / 打补丁保存）。"""

    def get_all_raw(self) -> dict[str, Any]: ...

    def update(self, partial: dict[str, Any]) -> None: ...


class UiConfigPort(Protocol):
    """``UiConfigService`` 中本模块用到的一件事（保存布局）。"""

    def save_config(self, project_id: str, layout: Any) -> dict[str, Any]: ...


class EntityReference(TypedDict):
    """单条实体反向引用（对齐前端 EntityReference 形状）。"""

    kind: str
    id: str
    role: str
    name: NotRequired[str]
    detail: NotRequired[str]
    path: NotRequired[str]
    jumpTo: NotRequired[str]
    enabled: NotRequired[bool]


class UnlinkResult(TypedDict, total=False):
    """解绑结果：失败仅 ``ok/message``；成功带 ``action`` 等。"""

    ok: bool
    message: str
    action: str
    layoutTouched: bool


class EntityReferencesDeps(AlertWatchIndexDeps):
    """解绑/扫描依赖注入（session / 配置仓库 / layout 读写）。

    ``session_factory`` 及三个告警规则相关回调来自基类 ``AlertWatchIndexDeps``
    （``alert_watch_index`` 里的删规则/刷新逻辑也要用同一份声明）。
    ``load_layout`` / ``save_layout`` / ``app_config`` / ``ui_config`` 是必备依赖
    （唯一构造点 ``_deps`` 总是提供）；其余为可选能力，调用方通过 ``deps.get(...)`` 探测。
    """

    app_config: AppConfigPort
    ui_config: UiConfigPort
    #: 同步写库回调（``HomeModeService.update_sync``）。
    update_home_mode: NotRequired[Callable[[str, dict[str, Any]], object] | None]
    load_layout: Callable[[], dict[str, Any]]
    save_layout: Callable[[dict[str, Any]], None]


#: JSON 树节点（倒排扫描 / 解绑递归用；容器值仍放宽为 Any 以免递归 TypedDict 过深）
JsonValue = dict[str, Any] | list[Any] | str | int | float | bool | None

#: 路径语义判定：出现 ``trigger`` 视为触发侧，出现 ``action`` / ``service`` / ``call`` 视为动作侧。这两条在倒排扫描里对每条命中路径都要跑一次，预编译避免每次调用重新编译（``re`` 的隐式缓存也要走一次查表 + 参数拼装）。
_TRIGGER_PATH_PATTERN = re.compile(r"trigger", re.IGNORECASE)
_ACTION_PATH_PATTERN = re.compile(r"action|service|call", re.IGNORECASE)

#: 引用类型（kind）全集 —— 对齐 ``@homeos/shared`` ``EntityReferenceKind``。
ENTITY_REFERENCE_KINDS = (
    "automation",
    "scene",
    "script",
    "template",
    "home_mode",
    "alert_rule",
    "favorite",
    "widget",
    "binding",
    "security_mode",
    "security_zone",
    "env_sensor",
    "system_config",
    "footer",
    "whole_home_off",
    "media",
    "other",
)

#: 引用角色 —— 对齐 ``EntityReferenceRole``。
ENTITY_REFERENCE_ROLES = (
    "trigger",
    "condition",
    "action",
    "member",
    "watch",
    "binding",
    "display",
    "favorite",
    "config",
    "reference",
)


# 工具函数（对齐 entity-references.util.ts）
@lru_cache(maxsize=256)
def _entity_id_boundary_pattern(entity_id: str) -> re.Pattern[str]:
    """实体 ID 的"整词"匹配式，按 ID 缓存。

    倒排扫描会对同一实体 ID 反复调用（每条字符串一次），原本每调一次就 ``re.compile``
    一次。正则由 ID 动态拼出，**无法**提到模块级，因此保留这里的 ``compile`` 并用
    **有界** LRU 缓存（256 个 ID 足够覆盖单次扫描，且不会无界增长）。
    """
    return re.compile(r"(?:^|[^A-Za-z0-9_])" + re.escape(entity_id) + r"(?:[^A-Za-z0-9_]|$)")


def text_contains_entity_id(text: str, entity_id: str) -> bool:
    """文本是否包含完整 entity_id（避免 light.a 命中 light.abc）。"""
    if not text or not entity_id:
        return False
    if text == entity_id:
        return True
    return bool(_entity_id_boundary_pattern(entity_id).search(text))


def safe_parse_json(raw: Any) -> JsonValue:
    """安全解析 JSON（对象 / 数组直通；字符串尝试解析；其余 → None）。"""
    if raw is None:
        return None
    if isinstance(raw, (dict, list)):
        return raw
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except (ValueError, TypeError):  # fmt: skip
            return None
    return None


def collect_entity_paths(
    node: Any,
    entity_id: str,
    path: str = "",
    paths: list[str] | None = None,
    mode: str = "exact",
) -> list[str]:
    """在任意 JSON 值中收集命中路径（mode=exact|contains）。"""
    if paths is None:
        paths = []
    if node is None:
        return paths

    if isinstance(node, str):
        hit = node == entity_id or (mode == "contains" and text_contains_entity_id(node, entity_id))
        if hit:
            paths.append(path or "value")
        return paths

    if isinstance(node, list):
        for index, element in enumerate(node):
            child_path = f"{path}[{index}]" if path else f"[{index}]"
            collect_entity_paths(element, entity_id, child_path, paths, mode)
        return paths

    if isinstance(node, dict):
        for field_key, child_node in node.items():
            next_path = f"{path}.{field_key}" if path else str(field_key)
            collect_entity_paths(child_node, entity_id, next_path, paths, mode)
    return paths


def path_looks_like_trigger(path: str) -> bool:
    return _TRIGGER_PATH_PATTERN.search(path) is not None


def path_looks_like_action(path: str) -> bool:
    return _ACTION_PATH_PATTERN.search(path) is not None


#: 实体承载字段名集合：对象中出现这些 key 且值匹配 entityId 时，视为以实体为主键。
_ENTITY_FIELD_KEYS = ("entity_id", "entityId", "entityIds", "entity_ids", "id", "target")

#: 摘引用时整条删除的「主键字段」。**绝不写空串**：空串在下游会被当成通配符，会让「删掉前门锁之后，任意一把锁解锁都激活回家模式」。
_ENTITY_PRIMARY_KEY_FIELDS = ("entity_id", "entityId", "id")


def _is_entity_bearing_object(node: JsonValue, entity_id: str) -> bool:
    if not isinstance(node, dict):
        return False
    for field_key in _ENTITY_FIELD_KEYS:
        field_value = node.get(field_key)
        if isinstance(field_value, str) and field_value == entity_id:
            return True
        if isinstance(field_value, list) and any(str(element) == entity_id for element in field_value):
            return True
    return False


def remove_entity_from_json_value(node: JsonValue, entity_id: str) -> tuple[JsonValue, bool]:
    """从 JSON 值中移除实体引用，返回 ``(新值, 是否变更)``。"""
    if node is None:
        return node, False

    if isinstance(node, str):
        if node == entity_id:
            return "", True
        return node, False

    if isinstance(node, list):
        changed = False
        kept: list[Any] = []
        for element in node:
            if isinstance(element, str):
                if element == entity_id:
                    changed = True
                    continue
                kept.append(element)
                continue
            if _is_entity_bearing_object(element, entity_id):
                changed = True
                continue
            cleaned_element, element_changed = remove_entity_from_json_value(element, entity_id)
            if element_changed:
                changed = True
            kept.append(cleaned_element)
        return kept, changed

    if isinstance(node, dict):
        cleaned_object: dict[str, Any] = {}
        changed = False
        for field_key, child_node in node.items():
            if field_key in _ENTITY_PRIMARY_KEY_FIELDS and isinstance(child_node, str) and child_node == entity_id:
                # 删 key 而不是写 ""：空串会被下游当成「任意实体」。
                changed = True
                continue
            if field_key in ("entityIds", "entity_ids") and isinstance(child_node, list):
                cleaned_ids = [element for element in child_node if str(element) != entity_id]
                if len(cleaned_ids) != len(child_node):
                    changed = True
                cleaned_object[field_key] = cleaned_ids
                continue
            cleaned_child, child_changed = remove_entity_from_json_value(child_node, entity_id)
            if child_changed:
                changed = True
            cleaned_object[field_key] = cleaned_child
        return cleaned_object, changed

    return node, False


def _as_json_list(value: Any) -> list[Any]:
    """把 JSON 列解析结果收敛成列表（脏数据 / 非数组一律当空列表）。"""
    return value if isinstance(value, list) else []


def _primary_entity_of(entry: dict[str, Any]) -> str:
    """取条目上的主键实体（``entity_id`` / ``entityId``），没有则返回空串。"""
    for field_key in ("entity_id", "entityId"):
        value = entry.get(field_key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _prune_home_mode_entries(entries: list[Any], entity_id: str) -> tuple[list[Any], bool]:
    """从家庭模式 ``config`` / ``triggers`` 里摘掉实体：**整条删除**，而不是把 entityId 置空。

    - 条目以该实体为主键（``entity_id`` / ``entityId``）→ 整条删除：动作没有实体无从执行，
      触发器没有实体会退化成通配符。
    - 实体只出现在 ``entityIds`` / ``entity_ids`` 列表里 → 过滤该 id，保留条目。
    - 其它嵌套引用（``data`` 里的模板等）→ 交给 :func:`remove_entity_from_json_value`。

    返回 ``(清理后的条目, 是否变更)``。
    """
    kept: list[Any] = []
    changed = False
    for entry in entries:
        if not isinstance(entry, dict):
            kept.append(entry)
            continue
        primary_entity = _primary_entity_of(entry)
        if primary_entity and primary_entity == entity_id:
            changed = True
            continue
        cleaned, entry_changed = remove_entity_from_json_value(entry, entity_id)
        if not entry_changed:
            kept.append(entry)
            continue
        changed = True
        kept.append(cleaned if isinstance(cleaned, dict) else {})
    return kept, changed


def prune_home_mode_config(entries: list[Any], entity_id: str) -> tuple[list[Any], bool]:
    """家庭模式动作列表的实体摘除。"""
    return _prune_home_mode_entries(entries, entity_id)


def prune_home_mode_triggers(entries: list[Any], entity_id: str) -> tuple[list[Any], bool]:
    """家庭模式触发器列表的实体摘除。"""
    return _prune_home_mode_entries(entries, entity_id)


# 倒排索引（对齐 entity-references-index.ts）


def _reference_key(reference: EntityReference) -> str:
    """引用去重键：同 ``kind:id:role:detail`` 视为同一条引用。

    拼 key 的逻辑只有这一处：此前它在"插入"与"查重"里各写了一遍（`_push_reference`），
    两份一旦漂移（比如一处加字段、另一处没加）就会**静默插入重复项**。
    """
    return f"{reference['kind']}:{reference['id']}:{reference['role']}:{reference.get('detail') or ''}"


def _push_reference(
    mapping: dict[str, list[EntityReference]],
    seen_keys: set[str],
    entity_id: str,
    reference: EntityReference,
) -> None:
    key = f"{entity_id}\x00{_reference_key(reference)}"
    if key in seen_keys:
        return
    seen_keys.add(key)
    mapping.setdefault(entity_id, []).append(reference)


def _collect_first_paths(node: Any, first_paths: dict[str, str], path: str = "") -> None:
    if node is None:
        return
    if isinstance(node, str):
        if "." in node and node not in first_paths:
            first_paths[node] = path or "value"
        return
    if isinstance(node, list):
        for index, element in enumerate(node):
            child_path = f"{path}[{index}]" if path else f"[{index}]"
            _collect_first_paths(element, first_paths, child_path)
        return
    if isinstance(node, dict):
        for field_key, child_node in node.items():
            next_path = f"{path}.{field_key}" if path else str(field_key)
            _collect_first_paths(child_node, first_paths, next_path)


def _home_mode_reference_role_from_paths(config_path: str | None, trigger_path: str | None) -> str:
    """按「首次命中路径」判定角色（与逐实体遍历的判定顺序逐条等价）。"""
    if trigger_path:
        return "trigger"
    if config_path and path_looks_like_action(config_path):
        return "action"
    if config_path:
        return "config"
    return "reference"


def _index_alert_rules(
    mapping: dict[str, list[EntityReference]],
    seen_keys: set[str],
    alert_rows: list[dict[str, Any]],
) -> None:
    for alert_row in alert_rows:
        watched_entity_id = str(alert_row.get("entityId") or "").strip()
        if "." not in watched_entity_id:
            continue
        _push_reference(
            mapping,
            seen_keys,
            watched_entity_id,
            {
                "kind": "alert_rule",
                "id": alert_row["id"],
                "name": alert_row.get("name") or "未命名告警",
                "role": "watch",
                "enabled": bool(alert_row.get("enabled")),
                "path": "/settings?tab=alerts",
            },
        )


def _index_home_modes(
    mapping: dict[str, list[EntityReference]],
    seen_keys: set[str],
    home_mode_rows: list[dict[str, Any]],
) -> None:
    for home_mode_row in home_mode_rows:
        config_obj = safe_parse_json(home_mode_row.get("config"))
        trigger_obj = safe_parse_json(home_mode_row.get("triggers"))
        config_paths: dict[str, str] = {}
        trigger_paths: dict[str, str] = {}
        _collect_first_paths(config_obj, config_paths)
        _collect_first_paths(trigger_obj, trigger_paths)
        for referenced_entity_id in set(config_paths) | set(trigger_paths):
            if "." not in referenced_entity_id:
                continue
            _push_reference(
                mapping,
                seen_keys,
                referenced_entity_id,
                {
                    "kind": "home_mode",
                    "id": home_mode_row["id"],
                    "name": home_mode_row.get("name") or "家庭模式",
                    "role": _home_mode_reference_role_from_paths(
                        config_paths.get(referenced_entity_id),
                        trigger_paths.get(referenced_entity_id),
                    ),
                    "path": f"/settings?tab=home-mode&id={home_mode_row['id']}",
                },
            )


def build_entity_references_inverted_index(
    session_factory: Callable[[], AbstractContextManager[Any]],
) -> dict[str, list[EntityReference]]:
    """一次扫描本地资源（告警规则 / 家庭模式），构建 entityId → references 倒排索引。

    这两张表**不能**加 ``limit``：倒排索引是「删除实体前清引用」的唯一依据，截断意味着
    超出的告警规则 / 家庭模式里的引用根本不会被发现 —— 删除实体后留下悬挂引用，而且
    没有任何提示。配置表规模由用户配置决定（几十~几百行），全量扫描的代价可以忽略。
    """
    from ....platform.database.models import AlertRule, HomeMode

    with session_factory() as session:
        alerts = session.query(AlertRule).all()
        home_modes = session.query(HomeMode).all()

    logger.debug(
        "实体引用倒排索引：告警规则 %d 条、家庭模式 %d 条（全量，不截断）",
        len(alerts),
        len(home_modes),
    )

    alert_rows = [
        {
            "id": alert_rule.id,
            "name": alert_rule.name,
            "entityId": alert_rule.entity_id,
            "enabled": alert_rule.enabled,
        }
        for alert_rule in alerts
    ]
    home_mode_rows = [
        {
            "id": home_mode.id,
            "name": home_mode.name,
            "config": home_mode.config,
            "triggers": home_mode.triggers,
        }
        for home_mode in home_modes
    ]

    mapping: dict[str, list[EntityReference]] = {}
    seen_keys: set[str] = set()
    _index_alert_rules(mapping, seen_keys, alert_rows)
    _index_home_modes(mapping, seen_keys, home_mode_rows)
    return mapping




__all__ = ['ENTITY_REFERENCE_KINDS', 'ENTITY_REFERENCE_ROLES', '_ACTION_PATH_PATTERN', '_ENTITY_FIELD_KEYS', '_ENTITY_PRIMARY_KEY_FIELDS', '_TRIGGER_PATH_PATTERN', 'AppConfigPort', 'EntityReference', 'EntityReferencesDeps', 'UiConfigPort', 'UnlinkResult', '_as_json_list', '_collect_first_paths', '_entity_id_boundary_pattern', '_home_mode_reference_role_from_paths', '_index_alert_rules', '_index_home_modes', '_is_entity_bearing_object', '_primary_entity_of', '_prune_home_mode_entries', '_push_reference', '_reference_key', 'build_entity_references_inverted_index', 'collect_entity_paths', 'path_looks_like_action', 'path_looks_like_trigger', 'prune_home_mode_config', 'prune_home_mode_triggers', 'remove_entity_from_json_value', 'safe_parse_json', 'text_contains_entity_id']
