"""门面 re-export：实现已下沉 ``platform/contracts/order_status.py``（叶子层）。

保留本模块路径是为了让既有调用方零改动；新代码请直接用 contracts 层的真源。
"""

from __future__ import annotations

from ...platform.contracts.order_status import (
    FAILURE_MARKABLE_STATUSES,
    FULFILLABLE_STATUSES,
    LIVE_GRANT_STATUSES,
    ORDER_ATTENTION_STATUSES,
    ORDER_STATUS_CHOICES,
    ORDER_STATUS_LABELS,
    REFUNDABLE_STATUSES,
    RESERVING_STATUSES,
    order_status_label,
    refundable_cents,
)

__all__ = [
    "FAILURE_MARKABLE_STATUSES",
    "FULFILLABLE_STATUSES",
    "LIVE_GRANT_STATUSES",
    "ORDER_ATTENTION_STATUSES",
    "ORDER_STATUS_CHOICES",
    "ORDER_STATUS_LABELS",
    "REFUNDABLE_STATUSES",
    "RESERVING_STATUSES",
    "order_status_label",
    "refundable_cents",
]