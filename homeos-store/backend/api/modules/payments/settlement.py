"""支付到账后的统一入账逻辑。"""

from __future__ import annotations

import logging

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..coupons import service as coupons
from ..operations import incidents
from ..orders import fulfill
from ..orders.order_status import (
    FAILURE_MARKABLE_STATUSES,
    RESERVING_STATUSES,
    order_status_label,
)
from ...platform.database.models import Order, Product, StoreSetting
from ...platform.runtime.clock import utcnow

logger = logging.getLogger("api.payments.settlement")

_SETTLEABLE_STATUSES = (
    "pending",
    "paid",
    "expired",
    "cancelled",
    "payment_failed",
    "fulfillment_failed",
)


def settle_paid_order(
    session: Session,
    *,
    order: Order,
    setting: StoreSetting,
    trade_no: str = "",
    source: str = "alipay",
) -> dict:
    """把订单标记为已支付并履约。幂等：重复/并发调用都不会重复发码。"""
    original_status = order.status
    moment = utcnow()

    values: dict[str, object] = {
        "status": "paid",
        "paid_at": order.paid_at or moment,
        "manual_settlement": False,
    }
    if trade_no:
        values["payment_trade_no"] = trade_no

    result = session.execute(
        update(Order)
        .where(Order.id == order.id)
        .where(Order.status.in_(_SETTLEABLE_STATUSES))
        .values(**values)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
        session.refresh(order)
        if order.status in {"refunded", "partially_refunded"}:
            # 已退款订单又收到支付成功：不是幂等重放，而是可能多收一笔钱，必须留痕待人工退款。
            logger.error(
                "收到支付成功但订单已退款（%s），已标记待复核 order=%s trade_no=%s source=%s",
                order.status,
                order.order_no,
                trade_no,
                source,
            )
            _flag_payment_conflict(
                session,
                order=order,
                source=source,
                trade_no=trade_no,
                reason=f"订单{order_status_label(order.status)}后又收到支付",
            )
            return {
                "changed": False,
                "duplicatePayment": True,
                "conflict": True,
                "skipped": order.status,
                "licenseId": order.license_id,
            }
        if _same_payment(order, source=source, trade_no=trade_no):
            logger.info(
                "同一笔支付重复回调，幂等跳过 order=%s source=%s trade_no=%s",
                order.order_no,
                source,
                trade_no or "-",
            )
            return {"changed": False, "alreadyFulfilled": True, "licenseId": order.license_id}
        # 不同流水 / 人工入账后又收到渠道通知：第二笔钱不能静默丢掉，标记复核并上报事件。
        logger.error(
            "订单已入账又收到另一笔支付（order=%s status=%s stored=(%s, %s, manual=%s) incoming=(%s, %s)）",
            order.order_no,
            order.status,
            order.payment_provider,
            order.payment_trade_no or "-",
            order.manual_settlement,
            source,
            trade_no or "-",
        )
        _flag_payment_conflict(
            session,
            order=order,
            source=source,
            trade_no=trade_no,
            reason=f"已入账后又收到另一笔支付（来源 {source}，流水 {trade_no or '-'}）",
        )
        return {
            "changed": False,
            "alreadyFulfilled": True,
            "duplicatePayment": True,
            "conflict": True,
            "licenseId": order.license_id,
        }

    session.refresh(order)
    revived = order.stock_reservation_released_at is not None or (original_status not in RESERVING_STATUSES)
    if revived:
        product = session.get(Product, order.product_id) if order.product_id else None
        restock_ok = True
        if order.stock_reservation_released_at is not None:
            restock_ok = bool(product is not None and fulfill.reserve_stock(session, product, 1))
            if restock_ok:
                order.stock_reservation_released_at = None
        coupon_ok = True
        if order.coupon_code:
            coupon_ok = coupons.reoccupy_coupon(session, order)
            if not coupon_ok:
                logger.warning(
                    "复活单未能重新占用优惠码名额 order=%s code=%s",
                    order.order_no,
                    order.coupon_code,
                )
        if not restock_ok or not coupon_ok:
            order.needs_review = True
            order.review_note = (
                f"订单{order_status_label(original_status)}后才收到支付（{source}），"
                "库存或优惠码未能重新占用，未自动发货，请补货、改价或退款。"
            )
            session.flush()
            logger.warning(
                "订单 %s 迟到支付后未能重新占用库存/优惠码，已标记待复核且不自动发货",
                order.order_no,
            )
            return {"changed": True, "alreadyFulfilled": False, "licenseId": None, "needsReview": True}
        order.needs_review = True
        order.review_note = (
            f"订单{order_status_label(original_status)}后才收到支付（{source}），"
            "已重新占用库存与优惠码，请核对后确认。"
        )
        session.flush()
        logger.warning(
            "订单 %s 已关闭（原状态 %s）但确认收到支付，已重新占库存并按已支付处理，已标记待人工复核",
            order.order_no,
            original_status,
        )

    if order.fulfillment_mode != "manual":
        try:
            with session.begin_nested():
                fulfill.fulfill_order(
                    session,
                    order=order,
                    setting=setting,
                )
        except Exception as error:
            _mark_fulfillment_failed(session, order_id=order.id, error=error)
            incidents.note("fulfillment", order_no=order.order_no, error=error)
            logger.exception("订单入账后履约失败 order=%s source=%s", order.order_no, source)
            return {"changed": True, "alreadyFulfilled": False, "licenseId": None}

    session.refresh(order)
    logger.info(
        "订单入账 order=%s source=%s trade_no=%s status=%s",
        order.order_no,
        source,
        trade_no or "-",
        order.status,
    )
    return {"changed": True, "alreadyFulfilled": False, "licenseId": order.license_id}


def _payment_channel(source: str) -> str:
    """把结算来源（``alipay.notify`` / ``wechat.sweep`` / ``manual`` 等）归一成渠道名。"""
    return (source or "").strip().lower().split(".", 1)[0]


def _same_payment(order: Order, *, source: str, trade_no: str) -> bool:
    """传入的到账通知是否就是订单已经入账的那一笔。"""
    incoming_channel = _payment_channel(source)
    stored_channel = (order.payment_provider or "").strip().lower()
    if incoming_channel == "manual" and not order.manual_settlement:
        return False
    if order.manual_settlement and incoming_channel != "manual":
        return False
    if stored_channel and incoming_channel != stored_channel:
        return False
    stored_trade = (order.payment_trade_no or "").strip()
    incoming_trade = (trade_no or "").strip()
    if stored_trade and incoming_trade:
        return stored_trade == incoming_trade
    # 任一侧没有流水号时只能按渠道一致判同一笔（人工入账天然没有渠道流水）。
    return True


def _flag_payment_conflict(
    session: Session, *, order: Order, source: str, trade_no: str, reason: str
) -> None:
    """把疑似二次支付写入待复核备注并上报巡检事件（不改订单状态、不重发授权）。"""
    incident_detail = f"{reason}；来源 {source}，流水 {trade_no or '-'}"
    incidents.note("payment_duplicate", order_no=order.order_no, error=incident_detail)
    previous = (order.review_note or "").strip()
    if order.needs_review and previous and reason[:40] in previous:
        return
    note = reason
    if previous and note not in previous:
        keep = max(0, 255 - len(note) - 1)
        note = f"{previous[:keep]}｜{note}" if keep else note
    session.execute(
        update(Order)
        .where(Order.id == order.id)
        .values(needs_review=True, review_note=note[:255])
        .execution_options(synchronize_session=False)
    )
    session.flush()


def _mark_fulfillment_failed(session: Session, *, order_id: str, error: Exception) -> None:
    previous = session.execute(select(Order.review_note).where(Order.id == order_id)).scalar_one_or_none() or ""
    note = f"履约失败：{_short_error(error)}"
    if previous and note not in previous:
        keep = max(0, 255 - len(note) - 1)
        note = f"{previous[:keep]}｜{note}"
    session.execute(
        update(Order)
        .where(Order.id == order_id)
        .where(Order.status.in_(FAILURE_MARKABLE_STATUSES))
        .values(
            status="fulfillment_failed",
            fulfilled_at=None,
            needs_review=True,
            review_note=note[:255],
        )
        .execution_options(synchronize_session=False)
    )
    session.flush()


def _short_error(error: Exception) -> str:
    text = str(error).strip() or error.__class__.__name__
    return text[:230]
