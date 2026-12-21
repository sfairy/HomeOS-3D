"""后台巡检服务的通知通道绑定。"""

from __future__ import annotations

from typing import Any


class NotificationBindingMixin:
    _notification: Any = None

    def bind_notification(self, notification: Any) -> None:
        self._notification = notification


__all__ = ["NotificationBindingMixin"]
