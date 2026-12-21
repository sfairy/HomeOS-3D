"""支付宝回调路由：异步通知 + 同步跳转页。
"""

from __future__ import annotations

import html
import logging
from urllib.parse import parse_qsl

from fastapi import APIRouter, BackgroundTasks, Body, Request
from fastapi.responses import HTMLResponse, PlainTextResponse
from sqlalchemy import select

from ..base import PaymentError
from ..notification_dedup import claim_notification
from ..providers.alipay.provider import cents_from_yuan, public_key_error
from ..reconcile import reconcile_channel_order
from ..settlement import settle_paid_order
from ...operations import incidents
from ...orders import delivery, fulfill
from ...settings import service as site_config
from ....bootstrap.deps import DbSession
from ....bootstrap.page_shell import store_asset_url
from ....platform.database.models import Order
from ....platform.runtime.ids import token_matches
from ....platform.security.limiter import SlidingWindowLimiter
from ....platform.security.request_security import resolve_client_ip

logger = logging.getLogger("api.payments.alipay")

_RETURN_QUERY_LIMITER = SlidingWindowLimiter(limit=20, window_seconds=60.0)

router = APIRouter(tags=["alipay"])

NOTIFY_PATH = "/store/v1/payments/alipay/notify"


def _alipay_provider_for_callback(request: Request, session=None):
    """按**渠道名**解析支付宝渠道，而不是看「当前在收款的是哪个渠道」。

    回调与查单服务的是**已经存在的订单**：运营把站点渠道临时清空（或换成别的
    留空）时，在途的那批订单还必须能被对账。按当前渠道判断会让这些通知一律回 failure，
    支付宝于是重推数小时，钱到了却没人入账。巡检早就是这么做的（见 reconcile.py 的
    name_override），这里与它对齐。
    """
    setting = site_config.get_setting(session) if session is not None else None
    try:
        return request.app.state.resolve_payment_provider(setting, name="alipay")
    except PaymentError as error:
        logger.warning("按渠道名解析支付宝失败，按「非支付宝通知」处理：%s", error)
        return None


def _parse_alipay_notify_form(request: Request, body: bytes) -> dict[str, str] | None:
    content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if content_type != "application/x-www-form-urlencoded":
        logger.error("支付宝异步通知的 Content-Type 不是表单：%s", content_type or "(空)")
        return None
    try:
        pairs = parse_qsl(body.decode("utf-8"), keep_blank_values=True)
    except (UnicodeDecodeError, ValueError):
        logger.error("支付宝异步通知解析失败")
        return None
    return {str(key): str(field_value) for key, field_value in pairs}


def _verify_alipay_notification(provider, settings, form_fields: dict[str, str]):
    if not provider.is_configured(settings):
        logger.error("收到支付宝异步通知，但收款凭据未配置，无法验签")
        return None
    key_problem = public_key_error(provider.resolve_settings(settings).alipay_public_key_text)
    if key_problem:
        logger.error("支付宝公钥无法解析，通知与查单都会失败：%s", key_problem)
        incidents.note("alipay.config", error=key_problem)
        return None
    notification = provider.verify_notification(settings, form_fields)
    if not notification.ok:
        logger.error("支付宝异步通知验签未通过：%s", notification.reason)
        return None
    effective = provider.resolve_settings(settings)
    if effective.alipay_app_id and notification.app_id != effective.alipay_app_id:
        logger.error(
            "支付宝异步通知 app_id 不匹配：收到 %r，期望 %s",
            notification.app_id,
            effective.alipay_app_id,
        )
        return None
    if effective.alipay_seller_id and notification.seller_id != effective.alipay_seller_id:
        logger.error(
            "支付宝异步通知 seller_id 不匹配：收到 %r，期望 %s",
            notification.seller_id,
            effective.alipay_seller_id,
        )
        return None
    return notification


def _settle_alipay_notification(
    session: DbSession,
    request: Request,
    background: BackgroundTasks,
    notification,
) -> PlainTextResponse:
    order = session.scalars(
        select(Order).where(Order.order_no == notification.out_trade_no)
    ).first()
    if order is None:
        logger.error("支付宝异步通知找不到订单 out_trade_no=%s", notification.out_trade_no)
        session.rollback()
        return PlainTextResponse("failure")
    if (order.payment_provider or "").lower() != "alipay":
        logger.error(
            "支付宝异步通知指向非支付宝订单，拒绝入账 order=%s provider=%r",
            order.order_no,
            order.payment_provider,
        )
        incidents.note(
            "alipay.foreign_order",
            order_no=order.order_no,
            error=f"order.payment_provider={order.payment_provider!r}",
        )
        session.rollback()
        return PlainTextResponse("failure")
    trade_no = notification.trade_no or notification.out_trade_no
    if not notification.is_success:
        if notification.trade_status == "TRADE_CLOSED":
            fulfill.close_pending_after_channel_close(session, order=order)
        logger.info(
            "支付宝异步通知交易未成功 order=%s trade_status=%s",
            order.order_no,
            notification.trade_status,
        )
        # 先落库、后回 success：依赖注入的 session 在 FastAPI ≥0.106 是在**响应发出之后**才提交，先 ack 后提交会给进程崩溃留一个「支付宝认为已通知、本地仍 pending」的窗口。
        session.commit()
        return PlainTextResponse("success")
    expected = int(order.amount_cents or 0)
    actual = cents_from_yuan(notification.total_amount)
    if actual is None or actual != expected:
        logger.error(
            "支付宝异步通知金额不符，拒绝入账 order=%s 期望=%s 实际=%s",
            order.order_no,
            expected,
            notification.total_amount,
        )
        # 金额不符不占去重位：显式回滚，确保同一条通知修正金额（或重投）后仍能正常入账。
        session.rollback()
        return PlainTextResponse("failure")
    # 去重占位必须放在全部校验通过之后：否则金额不符时 dedup 行会随提交落库，支付宝重试同一 notify_id 会被误判为已处理而跳过真实入账。
    identifier = notification.notify_id or f"{notification.out_trade_no}:{trade_no}:{notification.trade_status}"
    if not claim_notification(
        session, provider="alipay", identifier=identifier, trade_no=trade_no
    ):
        return PlainTextResponse("success")
    setting = site_config.get_setting(session)
    outcome = settle_paid_order(
        session,
        order=order,
        setting=setting,
        trade_no=notification.trade_no,
        source="alipay.notify",
    )
    # 幂等重放 / 二次支付冲突都不再调度发码任务，避免重复消耗发信重试预算。
    if outcome.get("changed") and not outcome.get("alreadyFulfilled"):
        background.add_task(
            delivery.notify_license_issued,
            request.app.state.database,
            order_id=order.id,
        )
    # 同上：先提交入账与发码，再给支付宝回 success。微信回调已经是这个顺序（``with database.session()`` + 注释「先落库、后回 SUCCESS」），这里对齐。
    session.commit()
    return PlainTextResponse("success")


@router.post(NOTIFY_PATH, include_in_schema=False)
def alipay_notify(
    request: Request,
    session: DbSession,
    background: BackgroundTasks,
    body: bytes = Body(b""),
) -> PlainTextResponse:
    """支付宝异步通知（同步端点，跑在线程池里）。
    """
    settings = request.app.state.settings
    provider = _alipay_provider_for_callback(request, session)
    if provider is None:
        logger.warning("收到支付宝异步通知，但当前支付渠道不是支付宝，已忽略")
        return PlainTextResponse("failure")
    form_fields = _parse_alipay_notify_form(request, body)
    if form_fields is None:
        return PlainTextResponse("failure")
    notification = _verify_alipay_notification(provider, settings, form_fields)
    if notification is None:
        return PlainTextResponse("failure")
    return _settle_alipay_notification(session, request, background, notification)


_RETURN_PAGE = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<!-- 与商店其它页面（store.html / admin.html / setup.html / 收银台）同一个取值：
     这一屏是整屏深色卡片，缺了 theme-color，移动端地址栏会留在默认的浅色，
     付完款跳回来时顶部白一条 —— 与页面本身比手写的 #050912 更扎眼。
     取的是 --hb-bg 的值，不跟随后台配色（与其它页面的处理一致）。 -->
<meta name="theme-color" content="#050912">
<title>{title} - HomeOS 授权中心</title>
<link rel="stylesheet" href="{theme_url}">
<style>
  /* 与商店/后台同一套暗色 + 琥珀设计语言（令牌来自 theme.css） */
  body {{ margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         background: var(--hb-bg); color: var(--hb-ink); font-family: var(--hb-font); }}
  .card {{ background: var(--hb-surface); border:1px solid var(--hb-line); border-radius:9px;
           padding:40px 36px; max-width:440px; width:calc(100% - 48px);
           box-shadow: var(--hb-shadow-lg); text-align:center; }}
  .icon {{ font-size:44px; line-height:1; margin-bottom:16px; }}
  h1 {{ font-size:20px; margin:0 0 10px; color: var(--hb-ink); }}
  p {{ color: var(--hb-muted); font-size:14px; line-height:1.7; margin:0 0 8px; }}
  .order {{ font-family: var(--hb-font-mono); font-size:13px; color: var(--hb-accent-bright);
            background: var(--hb-surface-raised); border:1px solid var(--hb-line);
            border-radius:6px; padding:8px 10px; margin:16px 0; word-break:break-all; }}
  /* 按钮直接复用设计系统里的组件，不再抄一份琥珀渐变字面量 */
  a.hb-button {{ margin-top:18px; }}
</style>
</head>
<body>
  <div class="card">
    <div class="icon">{icon}</div>
    <h1>{title}</h1>
    <p>{message}</p>
    {order_block}
    <a class="hb-button hb-button--primary" href="{next_url}">{next_label}</a>
  </div>
</body>
</html>
"""


def _render_return_page(request: Request, **fields: object) -> HTMLResponse:
    theme_url = store_asset_url(request, "/store-static/theme.css")
    markup = _RETURN_PAGE.format(
        theme_url=theme_url,
        **fields,
    )
    return HTMLResponse(
        markup,
        headers={"Cache-Control": "no-store"},
    )


@router.get("/store/payment/return", include_in_schema=False)
def alipay_return(
    request: Request,
    session: DbSession,
    out_trade_no: str = "",
) -> HTMLResponse:
    """同步跳转页。
    """
    settings = request.app.state.settings
    provider = _alipay_provider_for_callback(request, session)

    order = None
    if out_trade_no:
        order = session.scalars(select(Order).where(Order.order_no == out_trade_no)).first()

    if order is None:
        return _render_return_page(
            request,
            title="未找到订单",
            icon="&#128533;",
            message="没有找到对应的订单。如果已经付款，请到账号中心查看授权状态。",
            order_block="",
            next_url="/user/dashboard/index",
            next_label="前往账号中心",
        )

    if provider is not None and provider.is_configured(settings):
        setting = site_config.get_setting(session)
        token = (request.query_params.get("token") or "").strip()
        owns_order = token_matches(token, order.lookup_token)
        source_ip = resolve_client_ip(request).ip or "unknown"
        if _RETURN_QUERY_LIMITER.allow(f"payment-return:{source_ip}"):
            try:
                reconcile_channel_order(
                    session,
                    order=order,
                    settings=settings,
                    setting=setting,
                    force=owns_order,
                )
            except Exception as error:
                incidents.note("reconcile.return", order_no=order.order_no, error=error)
                logger.exception("同步跳转页对账失败 order=%s", order.order_no)
        else:
            logger.info(
                "同步跳转页查单超出按来源预算，跳过本次对账 order=%s ip=%s"
                "（异步通知与巡检仍会入账）",
                order.order_no,
                source_ip,
            )

    if order.status in {"paid", "fulfilled"}:
        title = "支付成功"
        icon = "&#127881;"
        message = (
            "授权已开通，请到账号中心查看激活码。"
            if order.status == "fulfilled"
            else "支付已确认，系统正在发放激活码。"
        )
    else:
        title = "已收到支付结果"
        icon = "&#8987;"
        message = (
            "支付宝尚未确认到账。如果已经付款，稍等片刻后到账号中心刷新即可，"
            "系统会持续核对到账状态。"
        )

    order_block = (
        f'<div class="order">订单号 {html.escape(order.order_no)}</div>'
    )
    return _render_return_page(
        request,
        title=title,
        icon=icon,
        message=message,
        order_block=order_block,
        next_url="/user/dashboard/index",
        next_label="前往账号中心",
    )
