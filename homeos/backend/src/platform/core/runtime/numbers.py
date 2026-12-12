"""通用标量工具：数值解析/判定、空值合并、时间补时区。

这些函数原本散在多个模块里各写一份，语义相同但实现细节容易漂移（比如「非有限数回退哪个
默认值」「``-1.5`` 向下取整还是向零截断」）。收在一处后同一语义只有一种口径：

- 数值：:func:`positive_int` / :func:`positive_number` / :func:`is_real_number` / :func:`clamp_int`
- 空值：:func:`coalesce`（复刻 JS ``??``，**不**跳过 falsy）
- 时间：:func:`as_aware_utc`

「配置数值收口」这个原始定位仍然成立（通知拉取条数的 clamp 就在这里），但它已不再只服务配置。
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any, TypeGuard

#: 通知列表默认拉取条数（前端未配置时）。
DEFAULT_REMOTE_NOTIFICATION_LIMIT = 100
#: 通知存储默认上限（本地未配置时）。
DEFAULT_NOTIFICATION_STORAGE_CAP = 500


def positive_int(raw_value: Any) -> int | None:
    """可解析为有限数值且 > 0 时返回其整数部分，否则返回 ``None``。

    拒绝 ``None`` / 空串 / 非数字串 / 非正数 / ``NaN`` / ``±inf``：这些值若直接交给
    ``int()`` 会抛 ``ValueError`` / ``OverflowError``，进而在请求路径上变成 500。
    """
    candidate = raw_value.strip() if isinstance(raw_value, str) else raw_value
    try:
        parsed = float(candidate)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(parsed) or parsed <= 0:
        return None
    return int(parsed)


def positive_number(raw_value: Any) -> int | float | None:
    """有限且 > 0 时返回原值（``int`` 仍是 ``int``），否则返回 ``None``。

    保留原类型的理由：这些值会被写回配置并序列化，``2000`` 被顺手转成 ``2000.0``
    会改变前端的取值形状。``bool`` 是 ``int`` 的子类，需显式排除。
    """
    if isinstance(raw_value, bool) or not isinstance(raw_value, (int, float)):
        return None
    if not math.isfinite(raw_value) or raw_value <= 0:
        return None
    return raw_value


def resolve_notification_fetch_limit(
    limit: Any,
    frontend: Mapping[str, Any] | None,
    notification: Mapping[str, Any] | None,
) -> int:
    """通知列表 API 的安全拉取条数。

    ``limit`` 来自请求参数，另外两个是 ``frontend`` / ``notification`` 配置分区（可为 None，
    用于「配置尚未加载」的调用点）。口径：请求值非法则回落到配置默认拉取条数，最后统一夹到
    ``[1, maxNotifications]``，避免调用方用超大 limit 把上游拉空。
    """
    frontend_config = frontend or {}
    notification_config = notification or {}
    default_fetch = (
        positive_int(frontend_config.get("maxRemoteNotifications"))
        or DEFAULT_REMOTE_NOTIFICATION_LIMIT
    )
    storage_cap = (
        positive_int(notification_config.get("maxNotifications"))
        or DEFAULT_NOTIFICATION_STORAGE_CAP
    )
    parsed_limit = positive_int(limit) or default_fetch
    return min(max(parsed_limit, 1), storage_cap)


def is_real_number(raw_value: Any) -> TypeGuard[int | float]:
    """是否为「真数」：``int`` / ``float`` 且不是 ``bool``。

    对齐 JS ``typeof value === 'number'`` —— 只判类型，不判范围、也不拒绝 ``NaN`` / ``±inf``
    （区间校验由调用方另做，那些地方自己会用 ``math.isfinite``）。

    返回 :class:`TypeGuard` 而不是 ``bool``：``agent/runtime/turn_budget`` 原来用自己的
    ``_is_number`` 并声明了 ``TypeGuard``，调用点靠它把 ``Any`` 收窄后才能 ``int(count)``。
    合并成共享实现时必须保留这一层，否则 pyright 立刻在那些 ``int()`` 上报 3 处 None 不可分配。

    ``bool`` 必须显式排除：``True`` 是 ``int`` 的子类，``isinstance(True, int)`` 为真，
    不排除就会让「写了 ``"enabled": true`` 的字段」通过数值校验。

    本函数此前在 5 个模块里各写一份（``studio3d/lighting`` 叫 ``_valid_number``、
    ``studio3d/geometry_rules`` / ``agent/runtime/audit`` / ``agent/runtime/turn_budget`` /
    ``api/client_power`` 叫 ``_is_number``），实现逐字相同。
    """
    return isinstance(raw_value, (int, float)) and not isinstance(raw_value, bool)


def clamp_int(value: Any, minimum: int, maximum: int) -> int:
    """把数值夹到 ``[minimum, maximum]``。

    非数值 / ``NaN`` / ``±inf`` 一律回退 ``minimum``（与分页默认值一致的既有口径）。
    用 ``// 1`` 而不是 ``int()``：负数时 ``int(-1.5)`` 是 ``-1``（向零截断），
    ``-1.5 // 1`` 是 ``-2.0``（向下取整）—— 原实现刻意选后者，这里保持一致。

    本函数此前在 ``platform/core/db/pagination`` 与 ``domains/home_mode/runtime`` 各有一份，
    实现逐字相同（其中一份缺 docstring）。
    """
    try:
        number = float(value)
    except (TypeError, ValueError):
        return minimum
    if not math.isfinite(number):
        return minimum
    return min(max(int(number // 1), minimum), maximum)


def coalesce(*values: Any) -> Any:
    """复刻 JS ``??``：返回第一个非 ``None`` 值，全为 ``None`` 时返回 ``None``。

    注意它**不**跳过 falsy（``0`` / ``""`` / ``False`` 都会被返回）—— 与 ``or`` 的语义
    不同，这也是当初各写一份而不是用 ``or`` 的原因。
    """
    for value in values:
        if value is not None:
            return value
    return None


def as_aware_utc(value: datetime) -> datetime:
    """把 naive ``datetime`` 视为 UTC 并补上时区；已带时区的原样返回。

    DB 里存的是 naive UTC，比较/序列化前必须先补 ``tzinfo``，否则与 aware 值相减会抛
    ``TypeError``。本函数此前在 ``platform/security/auth_context`` 与 ``session_store``
    各有一份，实现逐字相同。
    """
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


__all__ = [
    "DEFAULT_NOTIFICATION_STORAGE_CAP",
    "DEFAULT_REMOTE_NOTIFICATION_LIMIT",
    "as_aware_utc",
    "clamp_int",
    "coalesce",
    "is_real_number",
    "positive_int",
    "positive_number",
    "resolve_notification_fetch_limit",
]
