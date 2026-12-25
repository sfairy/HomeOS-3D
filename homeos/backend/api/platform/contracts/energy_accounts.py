"""电费账户实体的命名与属性判定（纯函数，无域依赖）。

为什么放在 ``platform``：``modules/logs/event_log_tier.py`` 需要判断「这个实体是账户列表
而不是累计表」，但它 import ``modules/energy`` 会让
``logs → energy → logs`` 成环。这里只放纯函数与常量，不依赖任何域；
``modules/energy/sgcc.py`` 原样 re-export，既有 import 点与 ``__all__`` 都不用改。

与本文件同层的 ``roles.py`` 是同一处理方式的另一个实例（为断
``app_config → client_power → …`` 的环）。
"""

from __future__ import annotations

import json
from typing import Any

#: 集成原始的账户实体前缀（实测装机未必带，故只用于剥前缀）。
ENTITY_PREFIX = "sensor.state_grid_"
#: 日 / 月列表实体的固定后缀（也是「成品数据」的判据）。
DAILY_SUFFIX = "_recent_30_daily_ele_list"
MONTHLY_SUFFIX = "_recent_12_monthly_ele_list"
BALANCE_SUFFIX = "_balance"

#: 列表属性 → (标签字段, 用量字段)，顺序即优先级。
LIST_SPECS: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    "daylist": (("day", "date", "readingTime"), ("dayEleNum", "ele", "usage", "cycleTotalVolume")),
    "monthlist": (("month", "date", "readingTime"), ("monthEleNum", "ele", "usage", "cycleTotalVolume")),
    "yearlist": (("year", "date", "readingTime"), ("yearEleNum", "ele", "usage", "cycleTotalVolume")),
}


def text(value: Any) -> str:
    """实体 id / 属性值的统一取文本方式（去空白、非字符串转字符串）。"""
    return str(value or "").strip()


def is_sgcc_daily(entity_id: str | None) -> bool:
    return text(entity_id).endswith(DAILY_SUFFIX)


def is_sgcc_monthly(entity_id: str | None) -> bool:
    return text(entity_id).endswith(MONTHLY_SUFFIX)


def is_sgcc_list(entity_id: str | None) -> bool:
    """是否为国网日/月列表（成品数据），用于把累计表的发现逻辑排除在外。"""
    return is_sgcc_daily(entity_id) or is_sgcc_monthly(entity_id)


def list_values(attributes: Any) -> dict[str, list[dict[str, Any]]]:
    """取出非空的 ``daylist`` / ``monthlist`` / ``yearlist``（兼容 JSON 字符串）。"""
    if not isinstance(attributes, dict):
        return {}
    found: dict[str, list[dict[str, Any]]] = {}
    for key in LIST_SPECS:
        raw = attributes.get(key)
        if isinstance(raw, str):
            try:
                raw = json.loads(raw)
            except (TypeError, ValueError):  # fmt: skip
                continue
        if isinstance(raw, list) and raw:
            items = [item for item in raw if isinstance(item, dict)]
            if items:
                found[key] = items
    return found


def is_utility_account_entity(entity_id: str | None, attributes: Any = None) -> bool:
    """是否为「带成品列表的电费账户实体」（任一列表属性非空即算）。"""
    if is_sgcc_list(entity_id):
        return True
    return bool(list_values(attributes))


__all__ = [
    "BALANCE_SUFFIX",
    "DAILY_SUFFIX",
    "ENTITY_PREFIX",
    "LIST_SPECS",
    "MONTHLY_SUFFIX",
    "is_sgcc_daily",
    "is_sgcc_list",
    "is_sgcc_monthly",
    "is_utility_account_entity",
    "list_values",
    "text",
]
