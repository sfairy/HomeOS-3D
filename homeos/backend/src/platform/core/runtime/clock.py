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

__all__ = ["iso_now_ms", "now_ms", "parse_iso_ms", "utc_now"]


def utc_now() -> datetime:
    """当前 UTC 时间（带时区）。"""
    return datetime.now(UTC)


def iso_now_ms() -> str:
    """当前 UTC 时间的毫秒精度 ISO8601 字符串（带 ``Z``）。"""
    now = utc_now()
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"


def now_ms() -> int:
    """当前 epoch 毫秒（用于倒计时 / 冷却窗口这类整数比较）。"""
    return int(time.time() * 1000)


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
