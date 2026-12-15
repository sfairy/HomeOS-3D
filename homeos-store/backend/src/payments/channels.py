"""支付渠道的名字、启用集合与显示名 —— 多渠道并存时的唯一口径。

抽成独立模块是为了避免循环导入；实现留在 __init__.py 会与 provider 互相引用。
"""

from __future__ import annotations

import json

from ..config import StoreSettings
from ..core.models import StoreSetting

PROVIDER_NAMES: tuple[str, ...] = ("alipay", "wechat")

CHANNEL_LABELS: dict[str, str] = {"alipay": "支付宝", "wechat": "微信支付"}

_FOLLOW_ENV = ""


def normalize_provider_name(name: str | None) -> str:
    return (name or "").strip().lower()


def is_known_provider(name: str | None) -> bool:
    """``None`` / 空串表示「跟随环境变量」，同样算合法配置值。"""
    normalized = normalize_provider_name(name)
    return normalized == _FOLLOW_ENV or normalized in PROVIDER_NAMES


def _json_array(raw: object) -> list:
    """把库里的 JSON 数组解析成 list。解析不了就当空。

    刻意不 import core.serializers.json_list：serializers → ops → payments.credentials → payments.alipay → 本模块，反向引它是循环导入。
    """
    if not isinstance(raw, str) or not raw.strip():
        return []
    try:
        value = json.loads(raw)
    except ValueError:
        return []
    return value if isinstance(value, list) else []


SPECIAL_PROVIDER_LABELS: dict[str, str] = {"manual": "人工/线下"}


def provider_label(name: str) -> str:
    """渠道名 → 中文名（唯一口径）。认不出来的原样返回。"""
    normalized = normalize_provider_name(name)
    if not normalized:
        return ""
    return (
        CHANNEL_LABELS.get(normalized)
        or SPECIAL_PROVIDER_LABELS.get(normalized)
        or normalized
    )


def enabled_channel_names(setting: StoreSetting | None, settings: StoreSettings) -> tuple[str, ...]:
    """当前启用的渠道列表（顺序即前台展示顺序）。空 = 一个都没启用 → 拒绝建单。

    后台没勾任何渠道时回退到部署级配置（payment_provider 列 > 环境变量 STORE_PAYMENT_PROVIDER），凭证合并（payments.credentials）已是「站点优先、env 兜底」，渠道开关必须同一口径。
    彻底停用支付请用 payment_enabled=false（后台支付总开关），不要靠清空渠道。
    """
    raw = _json_array(getattr(setting, "payment_channels_json", "")) if setting else []
    names: list[str] = []
    for item in raw:
        name = normalize_provider_name(str(item))
        if name in PROVIDER_NAMES and name not in names:
            names.append(name)
    if names:
        return tuple(names)
    for candidate in (
        getattr(setting, "payment_provider", "") if setting else "",
        getattr(settings, "payment_provider", ""),
    ):
        name = normalize_provider_name(str(candidate or ""))
        if name in PROVIDER_NAMES:
            return (name,)
    return ()


def default_channel_name(
    setting: StoreSetting | None, settings: StoreSettings
) -> str:
    """默认渠道：顾客没选时用哪个。取不到启用集合时返回空串。"""
    configured = normalize_provider_name(
        (getattr(setting, "payment_provider", None) or "") if setting else ""
    )
    enabled = enabled_channel_names(setting, settings)
    if configured in enabled:
        return configured
    return enabled[0] if enabled else ""


def display_name_for(
    channel: str, setting: StoreSetting | None, settings: StoreSettings
) -> str:
    """某个渠道的显示名（顾客在二维码弹窗上看到的名字）。"""
    name = normalize_provider_name(channel)
    return CHANNEL_LABELS.get(name, name or "支付")


__all__ = [
    "CHANNEL_LABELS",
    "PROVIDER_NAMES",
    "SPECIAL_PROVIDER_LABELS",
    "default_channel_name",
    "display_name_for",
    "enabled_channel_names",
    "is_known_provider",
    "normalize_provider_name",
    "provider_label",
]
