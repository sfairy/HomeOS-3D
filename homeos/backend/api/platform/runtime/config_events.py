from __future__ import annotations

from typing import Any

#: 权威事件名：任何「用户改了系统配置」都发这个。
CONFIG_UPDATED = "app.config.updated"


def subscribe(bus: Any, handler: Any) -> None:
    """在总线上订阅配置变更。"""
    bus.on(CONFIG_UPDATED, handler)


__all__ = ["CONFIG_UPDATED", "subscribe"]
