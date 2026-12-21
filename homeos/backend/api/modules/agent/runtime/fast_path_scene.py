"""场景意图快路径。"""
from __future__ import annotations

from .fast_path_shared import (
    Any,
    SceneVoiceControlGate,
    _first_by,
    _name_of,
    _stem_of,
    get_entity_domain,
    is_scene_voice_allowed,
    logger,
    looks_like_scene_intent,
)


class SceneFastPathMixin:
    """场景 / 脚本快路径（宿主需提供 ``_state_store`` / ``_agent_config``）。"""

    _state_store: Any = None
    _agent_config: Any = None

    async def _match_scene_fast_path(self, text: str) -> dict[str, Any] | None:
        """场景 / 脚本快路径：把「执行回家模式」这类指令直接解析为 activate_scene 调用。

        安全约束（fail-closed）：候选实体必须同时满足总开关启用且实体 ID 在允许清单内。
        """
        if not looks_like_scene_intent(text):
            return None
        candidates = [
            e for e in self._state_store.get_all() if str(e.get("entity_id") or "").startswith(("scene.", "script."))
        ]
        if not candidates:
            return None

        cfg = None
        if self._agent_config is not None:
            try:
                cfg = await self._agent_config.get_scene_voice_control()
            except Exception as exc:  # 配置读取失败按全禁处理（fail-closed）
                logger.debug("读取场景语音控制配置失败，按全禁处理: %s", exc)
                cfg = None
        if cfg is None or not cfg.enabled or not cfg.allow:
            return None
        gate = SceneVoiceControlGate(
            enabled=True,
            allow=frozenset(ident for ident in (id_.strip().lower() for id_ in cfg.allow) if ident),
        )

        allowed = [
            e
            for e in candidates
            if is_scene_voice_allowed(
                get_entity_domain(str(e.get("entity_id") or "")), str(e.get("entity_id") or ""), gate
            )
        ]
        if not allowed:
            return None

        hit = self._match_scene_by_text(allowed, text)
        if hit is None:
            return None
        entity_id = str(hit.get("entity_id") or "")
        domain = get_entity_domain(entity_id) or "scene"
        if not is_scene_voice_allowed(domain, entity_id, gate):
            return None
        logger.info('快路径命中(场景): "%s" → %s', text, entity_id)
        attributes = hit.get("attributes")
        friendly = (attributes or {}).get("friendly_name") if isinstance(attributes, dict) else None
        return {
            "kind": "scene",
            "entityId": entity_id,
            "sceneName": str(friendly if friendly is not None else entity_id),
            "domain": domain,
        }

    @staticmethod
    def _match_scene_by_text(allowed: list[dict[str, Any]], text: str) -> dict[str, Any] | None:
        """在允许清单内的场景 / 脚本中按名称匹配用户意图。

        逐级放宽：整句精确 → 词干精确 → friendly_name 后缀 → friendly_name 包含。
        每一级抽成独立小函数，便于单独读与单独改。
        """
        lower = text.lower()
        exact = _first_by(allowed, lambda entity: _name_of(entity) == lower)
        if exact is not None:
            return exact

        stem = _stem_of(lower)
        if stem is None:
            return None
        for probe in (
            lambda entity: _name_of(entity) == stem,
            lambda entity: str(entity.get("entity_id") or "").lower() == stem,
            lambda entity: _name_of(entity).endswith(stem),
            lambda entity: stem.endswith(_name_of(entity)) and len(_name_of(entity)) >= 2,
            lambda entity: stem in _name_of(entity),
        ):
            hit = _first_by(allowed, probe)
            if hit is not None:
                return hit
        return None
