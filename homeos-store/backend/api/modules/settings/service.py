"""站点级运行时配置：门面 + 支付渠道相关的序列化。

分工
----
* 站点单例读写、设备解绑冷却、站点/邀请配置序列化 → 本模块；
* 纯数据 / 默认值与无副作用序列化 → :mod:`core.site_settings`（叶子层）；
* 支付渠道的启用集合、凭据合并与「已配置/可用」判定 → 本模块。
"""

from __future__ import annotations

import threading
from typing import Any

from sqlalchemy import event
from sqlalchemy.orm import Session

from .site_settings import (
    DEFAULT_LOGO_URL,
    DEPLOY_SCRIPTS,
    referral_settings_payload,
    resolve_device_release_cooldown,
    store_configuration_payload,
)
from ..payments.channels import (
    default_channel_name,
    display_name_for,
    enabled_channel_names,
)
from ..payments.credentials import merge_alipay_settings, merge_wechat_settings
from ..payments.providers.wechat.provider import WeChatPayProvider
from ...config import StoreSettings
from ...platform.database.models import StoreSetting
from ...platform.runtime.clock import iso, utcnow

__all__ = [
    "DEFAULT_LOGO_URL",
    "DEPLOY_SCRIPTS",
    "effective_device_release_cooldown",
    "get_setting",
    "payment_channels_payload",
    "payment_configuration_payload",
    "referral_settings_payload",
    "resolve_device_release_cooldown",
    "site_configuration_payload",
    "store_configuration_payload",
    "update_setting",
]


#: 在 Session.info 里标记「本次事务改过站点配置」，提交后统一失效（与 catalog/products_cache.py 同一模式）。
_DIRTY_KEY = "store_site_setting_dirty"

_lock = threading.Lock()
#: 进程级缓存：只存**纯值快照**（列名 → 值），不缓存 ORM 实例 —— 端点是同步 def + 线程池，
#: detached 实例跨线程使用有风险；命中时用快照组装一个独立的临时实例返回（调用方各自持有，互不共享）。
_snapshot: dict[str, Any] | None = None


def invalidate_setting_cache() -> None:
    """立即让缓存失效；下一次读会重新查库。"""
    global _snapshot
    with _lock:
        _snapshot = None


def _snapshot_from(setting: StoreSetting) -> dict[str, Any]:
    return {column.key: getattr(setting, column.key) for column in StoreSetting.__table__.columns}


def get_setting(session: Session) -> StoreSetting:
    """读取单例配置，不存在时创建默认值。

    热点读（全后端约 36 处调用）走进程级纯值缓存：命中时不产生 SQL 查询，
    返回按快照组装的临时 ``StoreSetting`` 实例（只读语义，与库内值一致）；
    未命中时查库并回填缓存。写入方（``update_setting`` 等）在提交后触发失效。
    """
    global _snapshot
    with _lock:
        snapshot = _snapshot
    if snapshot is not None:
        return StoreSetting(**snapshot)
    setting = session.get(StoreSetting, 1)
    if setting is None:
        setting = StoreSetting(id=1)
        session.add(setting)
        session.flush()
        session.info[_DIRTY_KEY] = True
    snapshot = _snapshot_from(setting)
    with _lock:
        # 只在缓存仍为空时回填：期间若发生写入失效，本次结果不写回（同 products_cache 的世代语义）。
        if _snapshot is None:
            _snapshot = snapshot
    return setting


def update_setting(session: Session, **fields) -> StoreSetting:
    """写入单例配置：直接走会话内 ORM 实例（**绕开缓存读**，保证拿到已提交值），提交后失效缓存。"""
    setting = session.get(StoreSetting, 1)
    if setting is None:
        setting = StoreSetting(id=1)
        session.add(setting)
        session.flush()
    for key, value in fields.items():
        if value is None or not hasattr(setting, key):
            continue
        setattr(setting, key, value)
    setting.updated_at = utcnow()
    session.flush()
    session.info[_DIRTY_KEY] = True
    return setting


@event.listens_for(Session, "after_commit")
def _invalidate_after_commit(session: Session) -> None:  # pyright: ignore[reportUnusedFunction]
    if session.info.pop(_DIRTY_KEY, False):
        invalidate_setting_cache()


@event.listens_for(Session, "after_rollback")
def _invalidate_after_rollback(session: Session) -> None:  # pyright: ignore[reportUnusedFunction]
    # 回滚时缓存可能已被未提交数据填充（如首次建行的极端路径），一并失效最稳妥。
    if session.info.pop(_DIRTY_KEY, False):
        invalidate_setting_cache()


def effective_device_release_cooldown(session: Session, settings: StoreSettings) -> int:
    """按会话内的站点配置解析冷却秒数（供没有现成 setting 对象的调用方使用）。"""
    return resolve_device_release_cooldown(get_setting(session), settings)


def _mask_secret(configured: bool) -> bool:
    return bool(configured)


def _channel_credentials(name: str, setting: StoreSetting, settings: StoreSettings) -> StoreSettings:
    """某个渠道**合并站点配置后**的凭据集合（与 ``resolve_provider`` 注入的是同一份）。

    只读启动时的环境变量合并进来，否则自检会报「未配置」而实际能收款。
    """
    if name == "wechat":
        return merge_wechat_settings(settings, setting)
    return merge_alipay_settings(settings, setting)


def _channel_ready(name: str, merged: StoreSettings) -> bool:
    """这个渠道的凭据是否齐全（齐全 = 能真的收到钱）。"""
    if name == "wechat":
        return not WeChatPayProvider.missing_credentials(merged)
    return bool(merged.alipay_app_id) and bool(merged.alipay_private_key_text) and bool(merged.alipay_public_key_text)


def _channel_note(name: str) -> str:
    """付款页给顾客的一句话。措辞必须与渠道一致 —— 让用户拿微信扫支付宝的码是
    最常见的收银台事故。"""
    if name == "wechat":
        return "请用微信扫一扫支付，付款后本页会自动确认。"
    return "打开支付宝「扫一扫」完成付款，付款后本页会自动确认。"


def payment_channels_payload(setting: StoreSetting, settings: StoreSettings) -> list[dict]:
    """**已启用**的渠道清单（含各自的可用性）。前台据此决定「直接出码」还是「先让顾客选」。

    每个渠道各报各的 ``available``：一个渠道凭据不齐不该把另一个也藏起来。
    """
    enabled = enabled_channel_names(setting, settings)
    default_name = default_channel_name(setting, settings)
    channels: list[dict] = []
    for name in enabled:
        merged = _channel_credentials(name, setting, settings)
        ready = _channel_ready(name, merged)
        channels.append(
            {
                "provider": name,
                "displayName": display_name_for(name, setting, settings),
                "icon": name,
                "note": _channel_note(name),
                "configured": ready,
                "available": bool(setting.payment_enabled) and ready,
                "isDefault": name == default_name,
            }
        )
    return channels


def payment_configuration_payload(setting: StoreSetting, settings: StoreSettings, *, include_credentials: bool) -> dict:
    """支付配置的序列化。

    顶层字段（provider / displayName / available / configured）取**默认渠道**的值；
    新增的 ``channels`` 数组才是多渠道的信息来源。
    """
    channels = payment_channels_payload(setting, settings)
    default_name = default_channel_name(setting, settings)
    chosen = next(
        (item for item in channels if item["provider"] == default_name),
        channels[0] if channels else None,
    )

    if chosen is None:
        provider = ""
        display_name = "未配置支付渠道"
        icon = "alipay"
        available = False
        configured = False
    else:
        provider = chosen["provider"]
        display_name = chosen["displayName"]
        icon = chosen["icon"]
        available = chosen["available"]
        configured = bool(setting.payment_enabled) and chosen["configured"]

    transaction_description = (
        setting.payment_transaction_description
        or settings.alipay_transaction_description
        or settings.wechat_transaction_description
    )
    payload = {
        "provider": provider,
        "enabled": bool(setting.payment_enabled),
        "displayName": display_name,
        "icon": icon,
        "transactionDescription": transaction_description,
        "configured": configured,
        "available": available,
        "channels": channels,
        "updatedAt": iso(setting.updated_at),
    }
    if include_credentials:
        alipay_merged = merge_alipay_settings(settings, setting)
        payload |= {
            "appId": alipay_merged.alipay_app_id,
            "applicationPrivateKeyConfigured": _mask_secret(bool(alipay_merged.alipay_private_key_text)),
            "alipayPublicKeyConfigured": _mask_secret(bool(alipay_merged.alipay_public_key_text)),
            "gatewayUrl": alipay_merged.alipay_gateway_url,
            "transactionDescriptionFromDatabase": bool((setting.payment_transaction_description or "").strip()),
        }
    return payload


def site_configuration_payload(setting: StoreSetting, settings: StoreSettings, *, include_credentials: bool) -> dict:
    return {
        "store": store_configuration_payload(setting),
        "payment": payment_configuration_payload(setting, settings, include_credentials=include_credentials),
    }
