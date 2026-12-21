from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger("homeos.monitor")


class MonitorEmitMixin:
    """依赖宿主提供 ``_cooldown`` 与 ``_bus``。"""

    _cooldown: Any = None
    _bus: Any = None

    def in_cooldown(self, namespace: str, key: str, minutes: float) -> bool:
        """是否处于冷却；否则写入冷却并返回 ``False``（调用方据此决定是否发布）。"""
        if self._cooldown is None:
            return False
        if self._cooldown.is_in_cooldown(namespace, key):
            return True
        self._cooldown.set_cooldown(namespace, key, minutes)
        return False

    def publish(self, event: str, payload: dict[str, Any]) -> None:
        if self._bus is not None:
            self._bus.emit_soon(event, payload)


__all__ = ["MonitorEmitMixin"]
