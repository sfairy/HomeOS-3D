"""时间戳的唯一实现（两个后端与实时层共用）。

此前 ``_iso_now`` / ``_now_iso`` 在 20 多个模块里各写一份，其中一批是逐字相同的
「毫秒 3 位 + Z」实现，另有一处用 ``datetime.isoformat()`` 产出微秒 6 位 —— 同一字段
在不同写入方之间格式不一致，前端按字符串比较时会静默错序。

约定：
- 对外一律 **毫秒精度 + ``Z``**（``2026-12-11T10:05:00.123Z``）；
- ``utc_now()`` 返回带时区的 ``datetime``，避免各处再写 ``datetime.now(UTC)``；
- ``parse_iso_ms`` 接受带/不带毫秒、带 ``Z`` 或 ``+00:00`` 的形式，解析失败返回 ``None``
  （调用方自行决定回退，不在这里抛错）。
"""
from __future__ import annotations

import time
from datetime import UTC, datetime

__all__ = ["iso_ms_or_none", "iso_now_ms", "now_ms", "now_ms_float", "parse_iso_ms", "utc_now"]


def utc_now() -> datetime:
    """当前 UTC 时间（带时区）。"""
    return datetime.now(UTC)


def iso_now_ms() -> str:
    """当前 UTC 时间的毫秒精度 ISO8601 字符串（带 ``Z``）。"""
    now = utc_now()
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"


def iso_ms_or_none(value: datetime | None) -> str | None:
    """``datetime`` → 毫秒精度 ISO（naive 视为 UTC；``None`` 保持 ``None``）。

    与 ``iso_now_ms()`` 同一格式（毫秒 3 位 + ``Z``）。只给「库里存 naive UTC、对外要 Z」
    的序列化点用：其余 ``_iso`` 有的按秒、有的保留微秒，**不能**替换成本函数。
    """
    if value is None:
        return None
    moment = value if value.tzinfo is not None else value.replace(tzinfo=UTC)
    moment = moment.astimezone(UTC)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


def now_ms() -> int:
    """当前 epoch 毫秒（用于倒计时 / 冷却窗口这类整数比较）。"""
    return int(time.time() * 1000)


def now_ms_float() -> float:
    """当前 epoch 毫秒（浮点）。

    地震预警与外部 API 的探测时间戳按小数毫秒比较与打印；整数版会截掉小数部分，
    所以这两类调用方必须用浮点版。
    """
    return time.time() * 1000.0


def parse_iso_ms(value: object) -> int | None:
    """把 ISO8601 时间串解析为 epoch 毫秒；无法解析时返回 ``None``。"""
    text = str(value or "").strip()
    if not text:
        return None
    normalized = text.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return int(parsed.timestamp() * 1000)
