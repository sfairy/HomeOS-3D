"""能源实体角色判定的模块内转发入口。

纯函数与常量位于 ``platform/contracts/energy_roles.py``，避免 ``platform`` 反向依赖业务模块。
"""

from ...platform.contracts.energy_roles import (
    KIND_ENERGY,
    KIND_OTHER,
    KIND_POWER,
    METER_SCOPES,
    SCOPE_DAY,
    SCOPE_MONTH,
    SCOPE_TOTAL,
    SCOPE_YEAR,
    classify_energy_entity,
    is_cumulative_energy_meter,
    is_power_sensor,
    normalize_unit,
)

__all__ = [
    "KIND_ENERGY",
    "KIND_OTHER",
    "KIND_POWER",
    "METER_SCOPES",
    "SCOPE_DAY",
    "SCOPE_MONTH",
    "SCOPE_TOTAL",
    "SCOPE_YEAR",
    "classify_energy_entity",
    "is_cumulative_energy_meter",
    "is_power_sensor",
    "normalize_unit",
]
