"""支付回调幂等去重：回调验签成功后登记 ``(provider, identifier, trade_no)`` 并设置 TTL。"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta
from uuid import uuid4

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ...platform.database.models import PaymentNotification
from ...platform.runtime.clock import utcnow

logger = logging.getLogger(__name__)

#: 去重记录保留时长：覆盖支付渠道的常规重试窗口。
NOTIFICATION_DEDUP_TTL = timedelta(hours=24)


def _normalize(value: str | None) -> str:
    return str(value or "").strip()[:255]


def claim_notification(
    session: Session,
    *,
    provider: str,
    identifier: str,
    trade_no: str,
    now: datetime | None = None,
) -> bool:
    """登记一次已验签回调；已存在未过期记录时返回 ``False``（重放）。"""
    provider = _normalize(provider).lower()
    identifier = _normalize(identifier)
    trade_no = _normalize(trade_no)
    moment = now or utcnow()
    if not provider or not identifier:
        return True
    # 过期记录清理放在保存点内：删除失败只回滚清理本身，避免污染外层支付回调事务，
    # 后续查询与去重占位（唯一索引幂等）仍可继续执行。
    try:
        with session.begin_nested():
            session.execute(
                delete(PaymentNotification).where(
                    PaymentNotification.expires_at <= moment,
                    PaymentNotification.provider == provider,
                    PaymentNotification.identifier == identifier,
                )
            )
    except Exception:
        logger.warning(
            "清理过期支付回调去重记录失败，已回滚保存点 provider=%s identifier=%s",
            provider,
            identifier,
            exc_info=True,
        )
    existing = session.scalar(
        select(PaymentNotification).where(
            PaymentNotification.provider == provider,
            PaymentNotification.identifier == identifier,
            PaymentNotification.trade_no == trade_no,
        )
    )
    if existing is not None:
        if existing.expires_at > moment:
            return False
        existing.expires_at = moment + NOTIFICATION_DEDUP_TTL
        existing.created_at = moment
        return True
    try:
        with session.begin_nested():
            session.add(
                PaymentNotification(
                    id=uuid4().hex,
                    provider=provider,
                    identifier=identifier,
                    trade_no=trade_no,
                    expires_at=moment + NOTIFICATION_DEDUP_TTL,
                    created_at=moment,
                )
            )
            session.flush()
    except IntegrityError:
        return False
    return True
