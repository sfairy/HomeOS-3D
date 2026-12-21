"""实体反向引用查询与解绑（对齐 ``state-store/entity-references*.ts``）。"""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import logging
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Sequence
from typing import TYPE_CHECKING, Any

from .alert_watch_index import SessionFactory

if TYPE_CHECKING:
    from ...home_assistant.ha.config.ha_filters import AlertRuleWatchIndex

logger = logging.getLogger("homeos.state_store.entity_references")


from .entity_reference_common import (
    ENTITY_REFERENCE_KINDS,
    ENTITY_REFERENCE_ROLES,
    AppConfigPort,
    EntityReference,
    EntityReferencesDeps,
    UiConfigPort,
    UnlinkResult,
    build_entity_references_inverted_index,
    collect_entity_paths,
    path_looks_like_action,
    path_looks_like_trigger,
    remove_entity_from_json_value,
    safe_parse_json,
    text_contains_entity_id,
)
from .entity_reference_scan import (
    scan_layout_and_system,
)
from .entity_reference_unlink import (
    unlink_entity_reference,
)


class EntityReferencesService:
    """实体反向引用服务（倒排索引 + 60s TTL 缓存）。"""

    REF_CACHE_TTL_MS = 60_000
    INDEX_TTL_MS = 60_000
    #: 引用结果缓存条目上限。缓存按实体 id 无界增长，实体多/扫描页面多时是常驻泄漏；超限按 LRU 淘汰最久未用的条目（60s TTL 内语义不变）。
    REF_CACHE_MAX_ENTRIES = 1024

    def __init__(
        self,
        session_factory: SessionFactory,
        app_config: AppConfigPort,
        ui_config: UiConfigPort,
        alert_rule_watch_index: AlertRuleWatchIndex | None = None,
        *,
        update_home_mode: Callable[[str, dict[str, Any]], object] | None = None,
        delete_alert_rule: Callable[[str], dict[str, Any] | None] | None = None,
        reload_home_mode_triggers: Callable[[], Awaitable[None]] | None = None,
        refresh_alert_rules: Callable[[], None] | None = None,
    ) -> None:
        if update_home_mode is not None and inspect.iscoroutinefunction(update_home_mode):
            # 提前炸掉，而不是让每条解绑都静默丢掉一次写库（协程没人 await）。
            raise TypeError(
                "update_home_mode 必须是同步回调（EntityReferencesService 在 executor 线程调用），"
                "请注入 HomeModeService.update_sync"
            )
        self._session_factory = session_factory
        self._app_config = app_config
        self._ui_config = ui_config
        self._watch_index = alert_rule_watch_index
        self._update_home_mode = update_home_mode
        self._delete_alert_rule = delete_alert_rule
        # 解绑在 executor 线程里写库，触发器绑定必须在事件循环里刷新。
        self._reload_home_mode_triggers = reload_home_mode_triggers
        #: 删规则后同步刷新**求值侧**的缓存与索引。只刷新本地这个 watch_index 不够：真正决定「要不要处理这条实体」的是通知服务持有的那一份（见 P0-3）。
        self._refresh_alert_rules = refresh_alert_rules
        self._ref_cache: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._inverted_index: dict[str, list[EntityReference]] | None = None
        self._inverted_index_at = 0.0

    def _deps(self) -> EntityReferencesDeps:
        return {
            "session_factory": self._session_factory,
            "app_config": self._app_config,
            "ui_config": self._ui_config,
            "alert_rule_watch_index": self._watch_index,
            "update_home_mode": self._update_home_mode,
            "delete_alert_rule": self._delete_alert_rule,
            "refresh_alert_rules": self._refresh_alert_rules,
            "load_layout": self._load_layout,
            "save_layout": self._save_layout,
        }

    def _load_layout(self) -> dict[str, Any]:
        from ....platform.database.models import ProjectConfig

        with self._session_factory() as session:
            project_config_row = (
                session.query(ProjectConfig).filter(ProjectConfig.project_id == "default").one_or_none()
            )
            layout_raw = project_config_row.layout if project_config_row is not None else None
        layout_parsed = safe_parse_json(layout_raw)
        return layout_parsed if isinstance(layout_parsed, dict) else {}

    def _save_layout(self, layout: dict[str, Any]) -> None:
        self._ui_config.save_config("default", layout)

    async def _ensure_inverted_index(self) -> None:
        if self._inverted_index is not None and (time.monotonic() * 1000 - self._inverted_index_at < self.INDEX_TTL_MS):
            return
        loop = asyncio.get_running_loop()
        try:
            self._inverted_index = await loop.run_in_executor(
                None, build_entity_references_inverted_index, self._session_factory
            )
        except Exception as exc:
            logger.warning("实体引用倒排索引构建失败: %s", exc)
            self._inverted_index = self._inverted_index or {}
        self._inverted_index_at = time.monotonic() * 1000

    @staticmethod
    def _to_response(entity_id: str, references: Sequence[EntityReference]) -> dict[str, Any]:
        ordered = sorted(
            references,
            key=lambda reference: (str(reference.get("kind") or ""), str(reference.get("name") or "")),
        )
        counts: dict[str, int] = {}
        for reference in ordered:
            kind_key = reference["kind"]
            counts[kind_key] = counts.get(kind_key, 0) + 1
        return {"entityId": entity_id, "total": len(ordered), "counts": counts, "items": ordered}

    async def find_references(self, entity_id: str) -> dict[str, Any]:
        ident = str(entity_id or "").strip()
        if not ident or "." not in ident:
            return {"entityId": ident, "total": 0, "counts": {}, "items": []}

        cached = self._ref_cache.get(ident)
        if cached and time.monotonic() * 1000 - cached["at"] < self.REF_CACHE_TTL_MS:
            self._ref_cache.move_to_end(ident)
            return cached["data"]

        await self._ensure_inverted_index()
        references = list((self._inverted_index or {}).get(ident, []))
        await asyncio.get_running_loop().run_in_executor(None, scan_layout_and_system, self._deps(), ident, references)

        references_response = self._to_response(ident, references)
        self._ref_cache[ident] = {"at": time.monotonic() * 1000, "data": references_response}
        self._ref_cache.move_to_end(ident)
        while len(self._ref_cache) > self.REF_CACHE_MAX_ENTRIES:
            self._ref_cache.popitem(last=False)
        return references_response

    def _invalidate_reference_index(self) -> None:
        self._ref_cache.clear()
        self._inverted_index = None
        self._inverted_index_at = 0.0

    async def remove_reference(self, entity_id: str, req: dict[str, Any]) -> dict[str, Any]:
        ident = str(entity_id or "").strip()
        loop = asyncio.get_running_loop()
        outcome = await loop.run_in_executor(None, unlink_entity_reference, self._deps(), ident, req)
        self._invalidate_reference_index()
        if outcome.get("action") == "filtered" and req.get("kind") == "home_mode":
            # 解绑只改了 config/triggers，触发器绑定缓存必须重建，否则旧绑定继续生效。
            if self._reload_home_mode_triggers is not None:
                with contextlib.suppress(Exception):
                    await self._reload_home_mode_triggers()
        remaining = await self.find_references(ident)
        return {
            "entityId": ident,
            "ok": bool(outcome.get("ok")),
            "action": outcome.get("action"),
            "message": outcome.get("message"),
            "remaining": remaining,
        }


__all__ = [
    "ENTITY_REFERENCE_KINDS",
    "ENTITY_REFERENCE_ROLES",
    "EntityReference",
    "EntityReferencesService",
    "UnlinkResult",
    "build_entity_references_inverted_index",
    "collect_entity_paths",
    "path_looks_like_action",
    "path_looks_like_trigger",
    "remove_entity_from_json_value",
    "safe_parse_json",
    "scan_layout_and_system",
    "text_contains_entity_id",
    "unlink_entity_reference",
]
