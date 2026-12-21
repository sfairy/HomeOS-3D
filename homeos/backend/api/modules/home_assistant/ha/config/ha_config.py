"""HA 连接凭据解析（单源：``ha_connections`` 表）。

1. 活跃 ``ha_connections`` 记录（``PUT /ha/connection`` 写入）；
2. 无记录时回落环境变量 ``HA_URL`` / ``HA_URL_FALLBACK`` / ``HA_TOKEN``（首次引导）。

:func:`load_ha_endpoints` 返回静态内网优先配置；:func:`load_active_ha_endpoints`
反映连接器当前端点。旁路消费者统一用后者。
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..integration.crypto import CredentialCipher, CredentialCipherError
from ..integration.endpoints import ENDPOINT_EXTERNAL
from .....platform.database.models import HAConnection


@dataclass(frozen=True)
class HaEndpoints:
    ha_url_primary: str
    ha_url_fallback: str
    token: str


#: HA 配置/故障转移日志器（中文展示名「HA配置」）
logger = logging.getLogger("homeos.ha_config")


def normalize_ha_url(raw: str) -> str:
    ha_url = (raw or "").rstrip("/")
    host_ip = os.getenv("HOST_IP", "").strip()
    if host_ip and host_ip != "host.docker.internal" and "host.docker.internal" in ha_url:
        ha_url = ha_url.replace("host.docker.internal", host_ip)
    return ha_url


def _decrypted_connection_token(session: Session, cipher: CredentialCipher) -> str | None:
    """活跃连接记录里的**加密**令牌；无记录 / 解不开返回 ``None``。

    解不开时返回 ``None`` 而不是抛异常：启动期不能因为一个坏令牌就整个起不来，
    调用方会退回环境变量的引导值。
    """
    try:
        encrypted = session.scalars(
            select(HAConnection.encrypted_access_token)
            .where(HAConnection.is_active.is_(True))
            .limit(1)
        ).first()
    except Exception:
        logger.debug("_decrypted_connection_token 忽略异常", exc_info=True)
        return None
    if not encrypted:
        return None
    try:
        return cipher.decrypt(encrypted)
    except CredentialCipherError:
        logger.warning("HA 连接记录的加密令牌无法解密，回退到环境变量中的令牌")
        return None


def load_ha_endpoints(session: Session, *, cipher: CredentialCipher | None = None) -> HaEndpoints:
    """解析当前生效的 HA 地址与令牌。

    唯一配置源是 ``ha_connections`` 的活跃记录；环境变量只在「还没有任何连接记录」时
    充当部署期引导。这样设置页保存一次之后，后端各处读到的一定是同一份地址。
    """
    ha_url_primary = os.getenv("HA_URL", "").strip()
    ha_url_fallback = os.getenv("HA_URL_FALLBACK", "").strip()
    token = os.getenv("HA_TOKEN", "").strip()
    try:
        connection = session.scalars(
            select(HAConnection).where(HAConnection.is_active.is_(True)).limit(1)
        ).first()
    except Exception:
        logger.debug("load_ha_endpoints 忽略异常", exc_info=True)
        connection = None
    if connection is not None:
        ha_url_primary = connection.base_url or ""
        ha_url_fallback = connection.external_base_url or ""
    # keep_crypto：连接记录里的 Fernet 加密令牌优先于环境变量明文 token。
    if cipher is not None:
        decrypted = _decrypted_connection_token(session, cipher)
        if decrypted:
            token = decrypted
    primary = normalize_ha_url(ha_url_primary)
    fallback = normalize_ha_url(ha_url_fallback)
    if fallback and fallback == primary:
        fallback = ""
    return HaEndpoints(ha_url_primary=primary, ha_url_fallback=fallback, token=token)


def load_active_ha_endpoints(session: Session, *, cipher: CredentialCipher | None = None) -> HaEndpoints:
    endpoints = load_ha_endpoints(session, cipher=cipher)
    try:
        connection = session.scalars(
            select(HAConnection).where(HAConnection.is_active.is_(True)).limit(1)
        ).first()
    except Exception:
        logger.debug("load_active_ha_endpoints 忽略异常", exc_info=True)
        return endpoints
    if connection is None:
        return endpoints
    internal = normalize_ha_url(connection.base_url or '')
    external = normalize_ha_url(connection.external_base_url or '')
    use_external = str(connection.active_endpoint or '') == ENDPOINT_EXTERNAL and bool(external)
    primary = external if use_external else (internal or external)
    if not primary:
        return endpoints
    fallback = internal if primary == external else external
    if fallback == primary:
        fallback = ''
    return HaEndpoints(ha_url_primary=primary, ha_url_fallback=fallback, token=endpoints.token)


def ha_connection_configured(session: Session) -> bool:
    """是否**配过** HA 连接：活跃连接记录（地址 + 令牌齐备），或引导环境变量 ``HA_URL``/``HA_TOKEN``。

    与 :func:`load_ha_endpoints` 的 ``bool(ha_url_primary and token)`` 同口径，但**不要求
    令牌能解密**：令牌解不开本身就是「配好了却连不上」，同样该让用户知道，不能被判成
    「未配置」而永远静默。

    用途：区分「中枢本来连着、现在断了」（要告警）与「压根没配 HA 的环境」（连不上是
    预期状态，反复告警只会变成噪音）。
    """
    try:
        record = session.scalars(
            select(HAConnection).where(HAConnection.is_active.is_(True)).limit(1)
        ).first()
    except Exception:
        logger.debug("ha_connection_configured 忽略异常", exc_info=True)
        record = None
    if record is not None:
        has_url = bool(
            normalize_ha_url(record.base_url or '') or normalize_ha_url(record.external_base_url or '')
        )
        if has_url and (record.encrypted_access_token or os.getenv("HA_TOKEN", "").strip()):
            return True
    return bool(os.getenv("HA_URL", "").strip() and os.getenv("HA_TOKEN", "").strip())
