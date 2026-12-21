"""组合型事件日志服务：基础日志能力 + 能耗报表/持久化扩展。

``domains.logs`` 不再反向依赖 ``domains.energy``；组合放在能耗域，
运行时由 bootstrap/lifespan 装配使用。
"""

from __future__ import annotations

from .report import EnergyReportExtraMixin
from .store import EnergyStoreMixin
from ..logs.event_log import EventLogService as _EventLogBaseService


class EventLogService(EnergyReportExtraMixin, EnergyStoreMixin, _EventLogBaseService):
    """完整事件日志服务（日志查询 + 能耗聚合/报表/费用）。"""


__all__ = ["EventLogService"]
