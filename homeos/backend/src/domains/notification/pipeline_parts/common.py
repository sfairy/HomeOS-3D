"""通知管线共享常量、格式化与文本助手。"""
from __future__ import annotations

import logging
import random
import time
from datetime import UTC, datetime
from typing import Any

logger = logging.getLogger("homeos.notification.pipeline")

#: 通知派发侧「整份 app_config」读取的短缓存时长（秒）。一次事件风暴会让每条通知读 2–5 次配置（DB + 全量 json.loads），2s 窗口足以把 100 条突发压到 1–2 次读取，而配置变更的最迟生效延迟仍可接受。
NOTIFY_CFG_CACHE_TTL_S = 2.0

#: 外部通道（邮件 / 企微 / webpush）最大投递尝试次数（含首次）
_EXTERNAL_MAX_ATTEMPTS = 3
#: 需要**外部投递**的通道（站内 / socket 不算）：只有它们才能决定 delivered_at。
_EXTERNAL_CHANNELS = ("email", "webpush", "wecom")

#: 长度上限（对齐参考实现）：标题 120、渠道正文 1500、推送正文 600。
MAX_TITLE_CHARS = 120
MAX_TEXT_CHARS = 1500
MAX_PUSH_CHARS = 600
_TRUNCATED_SUFFIX = "…(内容过长，已截断)"

#: 通道 id → 中文名（日志里给人看）
_CHANNEL_LABELS: dict[str, str] = {
    "email": "邮件",
    "webpush": "WebPush",
    "wecom": "企业微信",
}

_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz"


def _fmt(value: Any) -> str:
    return value.strftime("%Y-%m-%dT%H:%M:%S.") + f"{value.microsecond // 1000:03d}Z"


def _iso_now() -> str:
    return _fmt(datetime.now(UTC))


def _is_muted_source(cfg: dict[str, Any], source: str) -> bool:
    """``notification.mutedSources`` 是否覆盖该来源（支持前缀匹配，如 ``earthquake``）。"""
    raw = cfg.get("mutedSources")
    if not isinstance(raw, list):
        return False
    text = str(source or "").strip()
    if not text:
        return False
    for item in raw:
        value = str(item or "").strip()
        if not value:
            continue
        # 精确或「同族前缀」命中：``earthquake`` 会静音 ``earthquake-eew`` / ``earthquake-catalog``；但不匹配 ``earthquakeX``（必须带分隔符），避免将来新增一个名字相近的无关来源被意外静音。
        if text == value or text.startswith(f"{value}-"):
            return True
    return False


def _truncate(text: Any, limit: int) -> str:
    """按字符数截断并追加统一后缀；``None`` → 空串。"""
    value = "" if text is None else str(text)
    if len(value) <= limit:
        return value
    keep = max(0, limit - len(_TRUNCATED_SUFFIX))
    return value[:keep] + _TRUNCATED_SUFFIX


def _fallback_id() -> str:
    suffix = "".join(random.choice(_ID_ALPHABET) for _ in range(6))
    return f"{int(time.time() * 1000)}_{suffix}"


def _single_target_user(value: Any) -> str | None:
    """``targetUserIds`` 只有一个用户时返回它；多用户/空值时返回 ``None``（全屋可见）。

    多用户通知没有「一个人一条」的语义 —— 站内条目是共享的，落单用户会让另一个收件人
    看不到这条提醒。多用户仍按 WebPush 各自推送。
    """
    if isinstance(value, str):
        text = value.strip()
        return text or None
    if isinstance(value, (list, tuple)):
        items = [str(item).strip() for item in value if str(item or "").strip()]
        return items[0] if len(items) == 1 else None
    return None

