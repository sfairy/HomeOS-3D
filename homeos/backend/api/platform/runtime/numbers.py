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


def reading_float(raw_value: Any) -> float | None:
    """把传感器读数转成 ``float``；``bool`` / ``None`` / 不可解析一律返回 ``None``。

    与 :func:`is_real_number` 的分工：那个只判类型（用于校验），这个做**解析**（用于读数），
    所以它接受数字字符串并拒绝 ``bool``（``True`` 不是「读数 1」）。

    刻意与 :func:`clamp_int` 分开：那个把非法值夹到 ``minimum``，这个返回 ``None`` ——
    读数缺失不能伪装成 0，否则「无传感器」会被当成「读数为零」触发告警。

    本函数此前在 ``domains/water/monitor`` 与 ``domains/environment/iaq/monitor`` 各一份，
    差异只有前者多一个 ``isinstance(raw, (int, float))`` 快路径与日志措辞。
    """
    if isinstance(raw_value, bool) or raw_value is None:
        return None
    if isinstance(raw_value, (int, float)):
        return float(raw_value)
    try:
        return float(str(raw_value).strip())
    except (TypeError, ValueError):
        return None


def reading_float_or(raw_value: Any, fallback: float) -> float:
    """读数的「缺失即回退」变体：解析失败返回 ``fallback``。

    用于「默认值 + 区间夹取」的配置读取（``_bounded`` 那类）。``0`` 是用户明确填的值，
    不会被当成缺失 —— 只有真正解析不出数才回退。
    """
    parsed = reading_float(raw_value)
    return fallback if parsed is None else parsed


def as_aware_utc(value: datetime) -> datetime:
    """把 naive ``datetime`` 视为 UTC 并补上时区；已带时区的原样返回。

    DB 里存的是 naive UTC，比较/序列化前必须先补 ``tzinfo``，否则与 aware 值相减会抛
    ``TypeError``。本函数此前在 ``platform/security/auth_context`` 与 ``session_store``
    各有一份，实现逐字相同。
    """
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def number_or_none(raw_value: Any) -> float | None:
    """把「真数」转成 ``float``；``bool`` / 非数值返回 ``None``。

    与 :func:`reading_float` 的差别：本函数**不接受**数字字符串。它服务的是「这个字段在
    JSON 里必须是数字」的场合（时间戳、经纬度），字符串 ``"12.5"`` 在那里属于格式错误，
    静默解析会掩盖上游类型漂移。

    本函数此前在 ``agent/runtime/env_context``（``_num``）、``agent/policy/cooldown``
    （``_as_timestamp``）、``logs/global_log``（``_as_number``）各一份，逐字相同。
    """
    if isinstance(raw_value, bool) or not isinstance(raw_value, (int, float)):
        return None
    return float(raw_value)


def js_number_text(raw_value: Any) -> str:
    """按 JS 的数字转字符串规则格式化：整数值不带小数点，其余用 ``repr``。

    用于 Prometheus 指标行与诊断文案 —— 这些输出会被外部比对或人工读取，
    ``1.0`` 与 ``1`` 的差异会让人误以为类型变了。

    本函数此前在 ``platform/core/runtime/observability``（``_metric_number``）、
    ``platform/core/runtime/client_metrics``（``_format_number``）、
    ``api/system/core``（``_js_number``）各一份，逐字相同。
    """
    value = float(raw_value)
    if value.is_integer():
        return str(int(value))
    return repr(value)


def number_or_zero(raw_value: Any) -> float:
    """``float(value)``，不可解析回退 ``0.0``。

    与 :func:`reading_float` 的分工：那个回退 ``None``（读数缺失），这个回退 ``0.0``
    （求和/计费场景，缺失当作 0 才不会让整条统计消失）。

    本函数此前在 ``app_config/pricing``（``_num``）、``earthquake/eew_eval``（``_sort_num``）、
    ``api/system/ops``（``_number_or_zero``）各一份，逐字相同。
    """
    try:
        return float(raw_value)
    except (TypeError, ValueError):
        return 0.0


def number_or_nan(raw_value: Any) -> float:
    """``float(value)``，不可解析回退 ``NaN``。

    地震量级/烈度这类计算用 ``NaN`` 表示「未知」：``NaN`` 参与比较恒为假，天然把
    「缺测」排除在阈值判定之外，而 ``0.0`` 会被当成「震级 0」参与筛选。

    本函数此前在 ``earthquake/feeds``（``_num``）、``earthquake/threshold``（``_to_float``）、
    ``earthquake/state``（``_num``）各一份，逐字相同。
    """
    try:
        return float(raw_value)
    except (TypeError, ValueError):
        return float("nan")


def bounded_reading(raw_value: Any, default: float, low: float, high: float) -> float:
    """读数缺失用 ``default``；给了数值就夹到 ``[low, high]``。

    刻意**不**写成 ``value or default``：``0`` 是用户明确填的值（哪怕不合理），静默回退到
    默认值会让人以为配置生效了。夹到下限至少是可见、可解释的行为。

    本函数此前在 ``domains/water/monitor`` 与 ``domains/environment/iaq/monitor`` 各一份，
    差别只是各自调用本地的 ``_num``（那两个 ``_num`` 现已统一为 :func:`reading_float`）。
    """
    value = reading_float(raw_value)
    if value is None:
        return default
    return max(low, min(high, value))


def iso_seconds_or_none(value: datetime | None) -> str | None:
    """``datetime`` → ISO8601，naive 视为 UTC；``None`` 保持 ``None``。

    精度由 ``isoformat()`` 决定（毫秒为 0 时不带小数位）。注意它与
    ``clock.iso_ms_or_none`` **不是**同一格式：那个固定输出毫秒 3 位 + ``Z``。

    本函数此前在 ``automation/spec``（``iso``）与 ``media/service``（``_iso``）各一份。
    """
    if value is None:
        return None
    return value.replace(tzinfo=UTC).isoformat()


__all__ = [
    "DEFAULT_NOTIFICATION_STORAGE_CAP",
    "DEFAULT_REMOTE_NOTIFICATION_LIMIT",
    "as_aware_utc",
    "bounded_reading",
    "clamp_int",
    "coalesce",
    "is_real_number",
    "iso_seconds_or_none",
    "js_number_text",
    "number_or_nan",
    "number_or_none",
    "number_or_zero",
    "positive_int",
    "positive_number",
    "reading_float",
    "reading_float_or",
    "resolve_notification_fetch_limit",
]
