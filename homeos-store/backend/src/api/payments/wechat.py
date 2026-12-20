"""微信支付回调路由：Native 扫码支付的异步通知。

与支付宝那条（api/alipay.py）的结构对齐，但有三处**必须**不同的地方：

1. 微信要求应答体是 JSON：成功回 ``{"code":"SUCCESS"}`` 且 HTTP 200，
   失败回非 200（微信据此重推）。支付宝要的是纯文本 ``success``。
2. 回调体是**加密**的：验签只证明「这条消息来自微信」，还要用 APIv3 密钥解密
   才能读到交易状态与金额 —— 两步都成功才算可信。
3. 金额原生就是**分**，与订单同口径直接比（支付宝要元→分换算）。

事务边界是刻意摆出来的（见 ``_handle``）：``SUCCESS`` 只在**确实提交之后**才回给
微信。回了 SUCCESS 却没落库，这笔钱就再也不会被重推了。
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, BackgroundTasks, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from sqlalchemy import select

from ...commerce import delivery, fulfill
from ...commerce import site_settings as site_config
from ...core.models import Order
from ...infra import incidents
from ...payments import normalize_provider_name
from ...payments.base import PaymentError
from ...payments.notification_dedup import claim_notification, is_processed_notification
from ...payments.settlement import settle_paid_order
from ...payments.wechat import provider as wechat_module

logger = logging.getLogger("src.api.wechat")

router = APIRouter(tags=["wechat"])

NOTIFY_PATH = "/store/v1/payments/wechat/notify"


def _ok() -> JSONResponse:
    """微信约定的成功应答。回错格式等于没收到 —— 它会一直重推。"""
    return JSONResponse({"code": "SUCCESS", "message": "成功"}, status_code=200)


def _fail(message: str, *, status_code: int = 400, quiet: bool = False) -> JSONResponse:
    """失败应答：**必须非 200**，否则微信不会重推。"""
    if not quiet:
        logger.error("微信支付回调处理失败：%s", message)
    return JSONResponse({"code": "FAIL", "message": message[:120]}, status_code=status_code)


@router.post(NOTIFY_PATH, include_in_schema=False)
async def wechat_notify(request: Request, background: BackgroundTasks) -> JSONResponse:
    """微信支付异步通知。

    这里必须是 ``async def``：要 ``await request.body()`` 拿**原始报文**（验签覆盖的
    就是它，任何重新序列化都会让签名对不上）。随后的同步数据库工作交给线程池，
    免得阻塞事件循环。
    """
    raw = await request.body()
    return await run_in_threadpool(_handle, request, background, raw)


def _handle(request: Request, background: BackgroundTasks, raw: bytes) -> JSONResponse:
    """同步处理主体。用 ``with database.session()`` 把事务边界摆明：

    ``return`` 会让上下文先提交、再把应答交给调用方 —— 也就是「先落库、后回 SUCCESS」；
    中途抛异常则回滚并变成 500，微信会重推。
    """
    settings = request.app.state.settings
    try:
        body = raw.decode("utf-8")
    except UnicodeDecodeError:
        return _fail("回调体不是 UTF-8")
    if not body.strip():
        return _fail("回调体为空")

    database = request.app.state.database
    with database.session() as session:
        setting = site_config.get_setting(session)
        try:
            provider = request.app.state.resolve_payment_provider(setting, name="wechat")
        except PaymentError as error:
            logger.warning("按渠道名解析微信支付失败，按「非微信通知」处理：%s", error)
            return _fail("当前支付渠道不是微信支付，已忽略", status_code=200, quiet=True)

        if not provider.is_configured(settings):
            incidents.note("wechat.config", error="回调到达时微信支付凭据未配置完整")
            # 必须非 200：这是「我方暂时无法处理」，不是「已签收」。回 200 会让微信停止重推 —— 凭据缺失/填错的窗口期内到达的真实支付通知就永久丢了，订单随后被 expire_stale_orders 置为 expired 并释放库存与优惠码。
            return _fail("微信支付凭据未配置完整，无法验签", status_code=503)

        nonce = str(request.headers.get("wechatpay-nonce") or "").strip()
        if nonce and is_processed_notification(session, provider="wechat", identifier=nonce):
            return _ok()
        notification = provider.verify_notification(settings, headers=dict(request.headers), body=body)
        if not notification.ok:
            return _fail(f"回调不可信：{notification.reason}", quiet=True)

        effective = provider.resolve_settings(settings)
        if effective.wechat_mch_id and notification.mch_id != effective.wechat_mch_id:
            return _fail(f"商户号不匹配：收到 {notification.mch_id or '（空）'}")
        if effective.wechat_app_id and notification.app_id != effective.wechat_app_id:
            return _fail(f"appid 不匹配：收到 {notification.app_id or '（空）'}")

        order = session.scalars(select(Order).where(Order.order_no == notification.out_trade_no)).first()
        if order is None:
            return _fail(f"找不到订单 out_trade_no={notification.out_trade_no}")

        if normalize_provider_name(order.payment_provider) != "wechat":
            incidents.note(
                "wechat.foreign_order",
                order_no=order.order_no,
                error=f"order.payment_provider={order.payment_provider!r}",
            )
            return _fail("该订单不是微信支付订单，拒绝入账")

        trade_no = notification.transaction_id or notification.out_trade_no
        if not notification.is_success:
            if not claim_notification(session, provider="wechat", identifier=nonce, trade_no=trade_no):
                return _ok()
            if notification.trade_state in wechat_module.CLOSED_TRADE_STATES:
                fulfill.close_pending_after_channel_close(session, order=order)
            logger.info(
                "微信支付回调交易未成功 order=%s trade_state=%s",
                order.order_no,
                notification.trade_state or "（空）",
            )
            return _ok()

        expected = int(order.amount_cents or 0)
        if notification.total_cents is None or notification.total_cents != expected:
            incidents.note(
                "wechat.amount_mismatch",
                order_no=order.order_no,
                error=f"期望 {expected} 分，收到 {notification.total_cents} 分",
            )
            return _fail("金额与订单不符，拒绝入账")

        if not claim_notification(session, provider="wechat", identifier=nonce, trade_no=trade_no):
            return _ok()
        outcome = settle_paid_order(
            session,
            order=order,
            setting=setting,
            trade_no=notification.transaction_id,
            source="wechat.notify",
        )
        # 幂等重放 / 二次支付冲突都不再调度发码任务，避免重复消耗发信重试预算。
        if outcome.get("changed") and not outcome.get("alreadyFulfilled"):
            background.add_task(
                delivery.notify_license_issued,
                database,
                order_id=order.id,
            )
        return _ok()


__all__ = ["NOTIFY_PATH", "router"]
