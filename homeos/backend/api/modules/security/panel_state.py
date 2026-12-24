"""安防面板状态持久化：布防模式 / 区域 / 布防时刻的加载与落库。"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from typing import Any

from .layout import schedule_security_event_silent
from .zones import SECURITY_ARMING_MODES, normalize_zone_type, security_mode_label
from ...platform.database.runtime_kv import load_runtime_kv, persist_runtime_kv

logger = logging.getLogger("homeos.security.panel")

PANEL_RUNTIME_KEY = "security-panel"


class SecurityPanelStateHelper:
    def __init__(self, session_factory, accessors: dict[str, Callable[..., Any]]) -> None:
        self._session_factory = session_factory
        self._state = accessors

    def _load_persisted_state_sync(self) -> Any:
        try:
            with self._session_factory() as session:
                return load_runtime_kv(session, PANEL_RUNTIME_KEY)
        except Exception as exc:
            # 读不到就沿用当前（默认）状态，但配置读坏了必须留痕，否则布防状态会莫名回到默认。
            logger.warning("加载安防面板持久化状态失败，沿用当前状态: %s", exc)
            return None

    async def load_persisted_state(self) -> None:
        data = await asyncio.to_thread(self._load_persisted_state_sync)
        if not isinstance(data, dict):
            return
        mode = data.get("mode")
        if isinstance(mode, str) and mode.strip():
            normalized = mode.strip()
            if normalized in SECURITY_ARMING_MODES:
                self._state["setMode"](normalized)
            else:
                # 非法模式会让 /status、徽标、家庭模式联动全部显示乱值，且会一直落库。
                logger.error("安防持久化模式非法，已回退为 disarmed: %r", mode)
                self._state["setMode"]("disarmed")
        zones = data.get("zones")
        if isinstance(zones, list):
            persisted_zones = [
                {
                    "id": z.get("id"),
                    "name": z.get("name"),
                    "sensors": list(z.get("sensors") or []),
                    "armed": bool(z.get("armed")),
                    "zoneType": normalize_zone_type(z.get("zoneType")),
                    "roomId": (str(z.get("roomId")).strip() if z.get("roomId") else None),
                }
                for z in zones
                if isinstance(z, dict)
            ]
            if self._state["getMode"]() == "disarmed":
                # 撤防态不允许存在 armed 区域：否则 /status 自相矛盾，且告警判定会打架。
                for zone in persisted_zones:
                    zone["armed"] = False
            self._state["setZones"](persisted_zones)
        armed_at = data.get("armedAt")
        if isinstance(armed_at, (int, float)):
            self._state["setArmedAt"](int(armed_at))
        logger.info(
            "安防面板状态已恢复：%s，%s 个区域",
            security_mode_label(self._state["getMode"]()),
            len(self._state["getZones"]()),
        )

    async def persist_panel_state_async(self) -> bool:
        """把当前模式/区域/布防时刻写进运行时 KV（线程池），返回是否写入成功。

        返回布尔值而不是静默吞掉异常：写失败时模式只存在于内存里，重启后会被
        ``load_persisted_state`` 恢复成旧模式 —— 那正是「界面显示已布防、重启后其实没布防」
        这种「虚假安全感」的来源。调用方据此把失败如实报给客户端。

        必须走线程池：同步 SQLAlchemy 的 SELECT + COMMIT 会阻塞事件循环，而布防/撤防/改
        防区都发生在持 ``_transition_lock`` 的时候，一次 SQLite 写锁等待就能让实时推送、
        传感器入口和进入延时定时器一起冻住。**这里刻意不保留同步版本**：留一个能在协程里
        直接调用的同名同步方法，下一个调用方迟早会用它。
        """
        payload = self._panel_state_payload()
        try:
            await asyncio.to_thread(persist_runtime_kv, self._session_factory, PANEL_RUNTIME_KEY, payload)
        except Exception as exc:
            logger.error(
                "安防面板状态写入失败（模式只存在于内存，重启后会回退到上一次成功落库的状态）: %s",
                exc,
            )
            return False
        return True

    def _panel_state_payload(self) -> dict[str, Any]:
        return {
            "mode": self._state["getMode"](),
            "zones": self._state["getZones"](),
            "armedAt": self._state["getArmedAt"](),
        }

    def schedule_security_event(
        self,
        event_type: str,
        detail: str,
        *,
        mode: str | None = None,
        entity_id: str | None = None,
        zones: list[str] | None = None,
        source: str | None = None,
        actor: str | None = None,
    ) -> None:
        schedule_security_event_silent(
            self._session_factory,
            event_type,
            detail,
            mode=mode,
            entity_id=entity_id,
            zones=zones,
            default_mode=self._state["getMode"](),
            source=source,
            actor=actor,
        )


__all__ = [
    "PANEL_RUNTIME_KEY",
    "SecurityPanelStateHelper",
]