from __future__ import annotations

from typing import Any

from .home_tools_base import HomeToolsHost
from .home_tools_primitives import _error_message, _or, _s, logger
from ..memory.memory_store import MAX_PREFERENCES

# ===== home_tools_lists.py =====
#: 清单条目文本上限（HA 侧没有硬限制，但列表展示会撑破，先收敛）
MAX_ITEM_CHARS = 200
#: 单次返回条目上限
MAX_ITEMS = 100

#: 动作 → HA 服务
_ACTION_SERVICE: dict[str, str] = {
    "add": "add_item",
    "remove": "remove_item",
    "complete": "update_item",
}


def _todo_entities(state_store: Any) -> list[dict[str, Any]]:
    """从状态快照里取全部 todo.* 实体（保持 HA 顺序）。"""
    try:
        entities = state_store.get_all() or []
    except Exception as exc:  # pragma: no cover - 状态库自身防御
        logger.warning("读取待办实体失败: %s", exc)
        return []
    return [
        entity
        for entity in entities
        if isinstance(entity, dict) and str(entity.get("entity_id") or "").startswith("todo.")
    ]


def _friendly_name(entity: dict[str, Any]) -> str:
    attributes = entity.get("attributes")
    if isinstance(attributes, dict):
        return str(_or(attributes.get("friendly_name"), entity.get("entity_id")))
    return str(entity.get("entity_id") or "")


def _todo_request(args: dict[str, Any]) -> tuple[str, str, str, dict[str, Any] | None]:
    """解析 action/item/due；返回 (action, item, due, 错误结果)。"""
    action = _s(args.get("action")).strip().lower() or "list"
    if action not in ("list", "add", "remove", "complete", "clear_completed"):
        return "", "", "", {"error": "action 须为 list/add/complete/remove/clear_completed"}
    item = _s(args.get("item")).strip()
    if action in ("add", "remove", "complete") and not item:
        return "", "", "", {"error": f"{action} 需要 item（条目内容）"}
    if len(item) > MAX_ITEM_CHARS:
        return "", "", "", {"error": f"条目内容过长（最多 {MAX_ITEM_CHARS} 字）"}
    due = _s(args.get("due")).strip()
    if due and action != "add":
        # 只有新增条目能带截止时间；完成 / 删除时传 due 会被 HA 忽略，
        # 与其静默丢弃不如明确告诉模型参数用错了位置。
        return "", "", "", {"error": "due 只用于 add（新增条目）"}
    return action, item, due, None


def _todo_service_data(action: str, item: str, due: str) -> dict[str, Any] | None:
    """拼 HA 服务参数；空字典回 None，避免把空 service_data 传下去。"""
    service_data: dict[str, Any] = {}
    if item:
        service_data["item"] = item
    if action == "complete":
        service_data["status"] = "completed"
    if action == "add" and due:
        # HA 用两个字段区分全天 / 定时：带冒号或 T 的按时间点，其余按日期
        key = "due_datetime" if (":" in due or "T" in due) else "due_date"
        service_data[key] = due
    return service_data or None


class HomeToolsListsMixin(HomeToolsHost):
    """待办 / 购物清单工具族。"""

    async def _manage_todo(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        """列出 / 添加 / 完成 / 删除待办条目。"""
        action, item, due, invalid = _todo_request(args)
        if invalid:
            return invalid

        resolved = self._resolve_todo_entity(args, actor)
        if resolved.get("error"):
            return resolved

        entity_id = str(resolved["entity_id"])
        if action == "list":
            return await self._list_todo_items(entity_id, actor)

        result = await self._control_device(
            {
                "domain": "todo",
                "service": _ACTION_SERVICE.get(action, "remove_completed_items"),
                "entity_id": entity_id,
                "service_data": _todo_service_data(action, item, due),
            },
            actor,
        )
        if isinstance(result, dict):
            result.setdefault("entity_id", entity_id)
            result.setdefault("name", resolved.get("name"))
            result.setdefault("action", action)
            result.setdefault("item", item or None)
        return result

    def _resolve_todo_entity(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        """解析目标清单：显式 entity_id 优先，否则要求唯一可读清单。"""
        explicit = _s(args.get("entity_id")).strip()
        if explicit:
            if not explicit.startswith("todo."):
                return {"error": "entity_id 须为 todo.*"}
            if not self._may_read(explicit, actor):
                return {"error": f"当前账号无权查看清单 {explicit}"}
            entity = self._state_store.get(explicit)
            if entity is None:
                return {"error": f"未找到清单 {explicit}"}
            return {"entity_id": explicit, "name": _friendly_name(entity)}
        candidates = [
            entity
            for entity in _todo_entities(self._state_store)
            if self._may_read(str(entity.get("entity_id") or ""), actor)
        ]
        if not candidates:
            return {"error": "家里没有可用的待办 / 购物清单（HA 未配置 todo 实体）"}
        if len(candidates) > 1:
            return {
                "error": "有多个待办清单，请先确认要操作哪一个",
                "candidates": [
                    {"entity_id": entity.get("entity_id"), "name": _friendly_name(entity)} for entity in candidates[:10]
                ],
            }
        entity = candidates[0]
        return {"entity_id": str(entity.get("entity_id")), "name": _friendly_name(entity)}

    async def _list_todo_items(self, entity_id: str, actor: Any = None) -> dict[str, Any]:
        """读取清单条目（HA 的 ``todo.get_items`` 需要 ``return_response``）。"""
        try:
            result = await self._command_proxy.call_service(
                {
                    "domain": "todo",
                    "service": "get_items",
                    "entity_id": entity_id,
                    "return_response": True,
                }
            )
        except Exception as exc:
            logger.warning("读取待办清单失败: %s", _error_message(exc))
            return {"error": f"读取清单失败: {_error_message(exc, '未知错误')}"}
        if not isinstance(result, dict) or result.get("success") is not True:
            message = ""
            if isinstance(result, dict):
                message = _s(result.get("error") or result.get("message"))
            return {"error": message or "读取清单失败"}
        items = _extract_todo_items(result.get("data"))
        return {
            "entity_id": entity_id,
            "count": len(items),
            "items": items[:MAX_ITEMS],
        }


def _extract_todo_items(data: Any) -> list[dict[str, Any]]:
    """兼容 ``{"items": [...]}`` 与 ``{"todo.xxx": {"items": [...]}}`` 两种响应形状。"""
    if not isinstance(data, dict):
        return []
    raw = data.get("items")
    if not isinstance(raw, list):
        # HA 服务响应按实体 ID 分组：取第一个带 items 的实体
        for value in data.values():
            if isinstance(value, dict) and isinstance(value.get("items"), list):
                raw = value["items"]
                break
    if not isinstance(raw, list):
        return []
    items: list[dict[str, Any]] = []
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        items.append(
            {
                "uid": entry.get("uid"),
                "summary": _s(entry.get("summary") or entry.get("item")),
                "status": _s(entry.get("status") or "needs_action"),
                "due": entry.get("due"),
                "description": entry.get("description"),
            }
        )
    return items


# ===== home_tools_memory.py =====
#: 单条偏好内容长度上限（系统提示里会逐条拼接，太长会挤占工具 schema）
MAX_CONTENT_CHARS = 200


def _memory_scope(actor: Any) -> str | None:
    """与 ``AgentService._memory_scope`` 对齐：登录用户优先，无身份返回 None。"""
    if actor is None:
        return None
    user_id = str(getattr(actor, "user_id", "") or "").strip()
    username = str(getattr(actor, "username", "") or "").strip()
    if user_id or username:
        return f"user:{user_id or username}"
    return None


def _preference_key(content: str) -> str:
    """偏好 key：内容归一化后的前 40 字，重复内容覆盖而不是累计。"""
    return f"pref:{content.strip().lower()[:40]}"


class HomeToolsMemoryMixin(HomeToolsHost):
    """长期记忆工具族。"""

    async def _manage_memory(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        """记住 / 遗忘一条长期偏好。"""
        memory = self._memory
        if memory is None:
            return {"error": "长期记忆未启用"}
        scope = _memory_scope(actor)
        if scope is None:
            return {
                "success": False,
                "blocked": True,
                "message": "未绑定执行身份，无法写入长期记忆。请在通道配置中绑定 HomeOS 用户。",
            }
        action = _s(args.get("action")).strip().lower()
        if action not in ("remember", "forget"):
            return {"error": "action 须为 remember 或 forget"}
        content = _s(args.get("content")).strip()
        if not content:
            return {"error": "content 不能为空"}
        if len(content) > MAX_CONTENT_CHARS:
            return {"error": f"内容过长（最多 {MAX_CONTENT_CHARS} 字）"}
        key = _preference_key(content)

        if action == "forget":
            removed = memory.forget(scope, key, kind="preference")
            return {
                "success": True,
                "removed": removed,
                "message": "已忘记这条偏好。" if removed else "没有找到这条偏好。",
            }

        existing = [item for item in memory.list_memories(scope) if item.get("kind") == "preference"]
        if len(existing) >= MAX_PREFERENCES and all(item.get("key") != key for item in existing):
            return {
                "success": False,
                "blocked": True,
                "message": f"偏好记忆已满（最多 {MAX_PREFERENCES} 条），请先删除一些再记新的。",
            }
        if not memory.remember(scope, key, content, kind="preference"):
            return {"success": False, "message": "这条偏好太短或内容为空，没有记住。"}
        logger.info("写入用户偏好: scope=%s key=%s", scope, key)
        return {
            "success": True,
            "content": content,
            "count": min(len(existing) + 1, MAX_PREFERENCES),
            "message": "好的，我记住了您的偏好。",
        }

    async def _manage_learning(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        """学习体系工具族：别名 / 房间默认 / 回滚 / 习惯候选 / 负经验。

        所有写操作都需要登录身份（匿名会话之间会把设备名串味）。
        """
        store = self._learning
        if store is None:
            return {"error": "学习体系未启用"}
        scope = _memory_scope(actor)
        if scope is None:
            return {
                "success": False,
                "blocked": True,
                "message": "未绑定执行身份，无法写入学习配置。",
            }
        action = _s(args.get("action")).strip().lower()
        actor_label = str(getattr(actor, "user_id", "") or getattr(actor, "username", "") or "")
        if action.startswith("habit_"):
            return self._learning_habit_action(action, args)
        config_reply = await self._learning_config_action(store, action, args, actor_label)
        if config_reply is not None:
            return config_reply
        return {
            "error": (
                "action 须为 teach_alias / teach_area_default / list / revert / "
                "pause / resume / delete / habit_list / habit_dismiss / habit_accept / habit_reset"
            )
        }

    async def _learning_config_action(
        self, store: Any, action: str, args: dict[str, Any], actor_label: str
    ) -> dict[str, Any] | None:
        """学习配置的写操作；``None`` 表示 action 不匹配（交给调用方报错）。"""
        # 学习配置按 household 共享：scope 只用于偏好记忆，避免每个用户各学一套设备名。
        household = "household"
        if action == "teach_alias":
            return store.teach_alias(
                _s(args.get("alias")), _s(args.get("entity_id")), scope=household, actor=actor_label
            )
        if action == "teach_area_default":
            return await self._teach_area_default(store, args, actor_label)
        if action == "list":
            return {"success": True, "items": store.list_configs(_s(args.get("scope")) or None)}
        if action == "revert":
            revision = args.get("revision")
            return store.revert(
                _s(args.get("config_id")),
                int(revision) if isinstance(revision, (int, float)) else None,
                actor=actor_label,
            )
        if action in ("pause", "resume"):
            return store.set_active(_s(args.get("config_id")), action == "resume", actor=actor_label)
        if action == "delete":
            return store.delete(_s(args.get("config_id")), actor=actor_label)
        return None

    def _learning_habit_action(self, action: str, args: dict[str, Any]) -> dict[str, Any]:
        """习惯候选分支（独立成方法，压掉 ``_manage_learning`` 的分支数）。"""
        habits = self._habits
        if habits is None:
            return {"error": "习惯候选未启用"}
        if action == "habit_list":
            return {"success": True, "items": habits.list(_s(args.get("status")) or None)}
        candidate_id = _s(args.get("candidate_id"))
        if action == "habit_dismiss":
            return habits.dismiss(candidate_id)
        if action == "habit_reset":
            return habits.reset(candidate_id)
        return habits.graduate(candidate_id)

    async def _teach_area_default(self, store: Any, args: dict[str, Any], actor_label: str) -> dict[str, Any]:
        entity_id = _s(args.get("entity_id")).strip()
        area_raw = _s(args.get("area_id")).strip()
        if not entity_id or not area_raw:
            return {"success": False, "message": "房间与实体都不能为空。"}
        profiles = self._device_profiles
        area_id = await self._resolve_area_id(area_raw)
        if not area_id:
            return {"success": False, "message": f"未找到房间「{area_raw}」。"}
        kind = self._profile_kind(entity_id)
        if self._device_profiles is None:
            # 画像未启用（裁剪部署）：退回学习表，至少不丢用户教的内容。
            return await self._teach_generic_area_default(store, area_id, args, entity_id, actor_label)
        if entity_id.startswith("media_player.") and kind in ("apple_tv", "tv"):
            result = profiles.set_default(area_id, kind, entity_id=entity_id)
            if result.get("success"):
                label = "Apple TV" if kind == "apple_tv" else "电视"
                result["message"] = f"记住了：{area_raw}的默认{label}是这台设备。"
            return result
        if entity_id.startswith("media_player."):
            return {
                "success": False,
                "message": "音箱类默认设备要在「设备画像 → 房间默认播放设备」里选 Music Assistant 播放器，"
                "这样说出来的名字才和点歌链路一致。",
            }
        # 其它域（灯 / 窗帘 / 场景）目前没有「房间默认设备」的消费方：明确拒绝，避免死配置。
        return await self._teach_generic_area_default(store, area_id, args, entity_id, actor_label)

    async def _teach_generic_area_default(
        self, store: Any, area_id: str, args: dict[str, Any], entity_id: str, actor_label: str
    ) -> dict[str, Any]:
        domain = _s(args.get("domain")).lower() or entity_id.split(".", 1)[0]
        result = store.teach_area_default(area_id, domain, entity_id, scope="household", actor=actor_label)
        if result.get("success"):
            result["message"] = (
                f"记住了{domain}的默认设备。注意：目前只有媒体设备会用它选目标，灯的默认设备仍以房间内唯一匹配为准。"
            )
        return result

    async def _resolve_area_id(self, raw: str) -> str:
        """房间名 / id → area id（识别不到返回空串）。"""
        service = self._area_service
        if service is None:
            return ""
        try:
            area = await service.find_one(raw)
        except Exception as exc:
            logger.debug("按 id 解析房间失败: %s", exc)
            area = None
        if area is not None:
            return str(getattr(area, "id", "") or "")
        lowered = raw.lower()
        try:
            areas = await service.find_all()
        except Exception as exc:
            logger.warning("读取房间列表失败: %s", exc)
            return ""
        for item in areas or []:
            name = str(getattr(item, "name", "") or "")
            if name and (name.lower() == lowered or lowered in name.lower() or name.lower() in lowered):
                return str(getattr(item, "id", "") or "")
        return ""
