"""电费账户实体纯函数判定的模块内转发入口。

实现位于 ``platform/contracts/energy_accounts.py``，避免 ``platform`` 反向依赖业务模块。
"""

from ...platform.contracts.energy_accounts import (
    BALANCE_SUFFIX,
    DAILY_SUFFIX,
    ENTITY_PREFIX,
    LIST_SPECS,
    MONTHLY_SUFFIX,
    is_sgcc_daily,
    is_sgcc_list,
    is_sgcc_monthly,
    is_utility_account_entity,
    list_values,
    text,
)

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
