"""取消订单第一步：best-effort 关闭支付渠道。

买家自助取消（``api/store/orders.cancel_order``）与后台取消
（``api/admin/orders`` 的取消/退款流程）必须**同一口径**：少了这一步，已生成的
二维码在巡检关单前（最长 ``RECONCILE_LOOKBACK_HOURS``）仍可被支付，一笔迟到的
成功付款会把已取消单「复活」并自动发码，取消意图被静默推翻。

放在 ``api/payments`` 而不是 ``api/store``：它被前台与后台两组路由共用，且依赖
FastAPI 的 ``Request`` 与 409 语义，属 web 层而非会话助手。
"""

from __future__ import annotations

import logging

from fastapi import HTTPException, Request, status

from ..base import PaymentError
from ...settings import service as site_config

logger = logging.getLogger("api.payments.order_close")


def close_order_channel_best_effort(
    request: Request,
    session,
    order,
    *,
    log_context: str,
    already_paid_detail: str,
) -> bool:
    """取消订单第一步：best-effort 关闭支付渠道，返回「渠道是否已明确关单」。

    关单失败只记日志（留给巡检重试）并返回 False；渠道侧已付款时抛 409，文案由调用方给
    （买家看「账号中心」，管理员看「退款流程」）。
    """
    setting = site_config.get_setting(session)
    try:
        provider = request.app.state.resolve_payment_provider(
            setting, name=order.payment_provider or None
        )
    except PaymentError:
        provider = None
    if provider is None or getattr(provider, "name", "") not in {"alipay", "wechat"}:
        return False
    try:
        outcome = provider.close_payment(request.app.state.settings, order)
    except PaymentError as error:
        logger.warning(
            "%s关单失败 order=%s 错误=%s（留给巡检重试）",
            log_context,
            order.order_no,
            error,
        )
        return False
    if outcome.already_paid:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=already_paid_detail,
        )
    return bool(outcome.closed)
