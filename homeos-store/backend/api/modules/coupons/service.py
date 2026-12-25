"""优惠码核销的记账口径。
"""

from __future__ import annotations

import logging

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from ...platform.database.models import Account, Coupon, CouponRedemption, Order
from ...platform.runtime.clock import utcnow

logger = logging.getLogger("api.commerce.coupons")

DISCOUNT_TYPES = frozenset({"percent", "fixed"})

RELEASED_STATUSES = frozenset(
    {"cancelled", "expired", "payment_failed", "refunded"}
)


class CouponUnavailable(RuntimeError):
    """名额在「校验」与「占用」之间被别的请求抢光了。"""


def holds_slot_conditions() -> tuple:
    """「此刻仍占着名额」的 SQL 判据 —— 所有判定点的**唯一来源**。
    """
    return (
        CouponRedemption.voided_at.is_(None),
        CouponRedemption.order_id.is_not(None),
        Order.status.notin_(RELEASED_STATUSES),
    )


def holds_slot(record: CouponRedemption, order: Order | None) -> bool:
    """:func:`holds_slot_conditions` 的 Python 版（后台列表逐行渲染用）。
    """
    if record.voided_at is not None:
        return False
    if record.order_id is None:
        return False
    return order is not None and order.status not in RELEASED_STATUSES


def active_redemption_count(session: Session, *, coupon_id: str, account_id: str) -> int:
    """该账号在这个码上**仍占着名额**的核销记录数。
    """
    return int(
        session.execute(
            select(func.count(CouponRedemption.id))
            .select_from(CouponRedemption)
            .outerjoin(Order, Order.id == CouponRedemption.order_id)
            .where(CouponRedemption.coupon_id == coupon_id)
            .where(CouponRedemption.account_id == account_id)
            .where(*holds_slot_conditions())
        ).scalar_one()
        or 0
    )


def redeem_coupon(
    session: Session, order: Order, coupon: Coupon, account: Account, discount: int
) -> None:
    """下单成功创建订单时占用一个名额：计数 +1 并写入核销记录。
    """
    statement = (
        update(Coupon)
        .where(Coupon.id == coupon.id)
        .values(redeemed_count=func.coalesce(Coupon.redeemed_count, 0) + 1)
        .execution_options(synchronize_session=False)
    )
    if coupon.max_redemptions is not None:
        statement = statement.where(
            func.coalesce(Coupon.redeemed_count, 0) < int(coupon.max_redemptions)
        )
    if coupon.per_account_limit:
        used_subquery = (
            select(func.count(CouponRedemption.id))
            .select_from(CouponRedemption)
            .outerjoin(Order, Order.id == CouponRedemption.order_id)
            .where(CouponRedemption.coupon_id == Coupon.id)
            .where(CouponRedemption.account_id == account.id)
            .where(*holds_slot_conditions())
            .scalar_subquery()
        )
        statement = statement.where(used_subquery < int(coupon.per_account_limit))
    result = session.execute(statement)
    if result.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
        if coupon.per_account_limit and (
            active_redemption_count(session, coupon_id=coupon.id, account_id=account.id)
            >= int(coupon.per_account_limit)
        ):
            raise CouponUnavailable("你已使用过该优惠码。")
        raise CouponUnavailable("优惠码已被领完。")
    session.expire(coupon, ["redeemed_count"])
    session.add(
        CouponRedemption(
            coupon_id=coupon.id,
            account_id=account.id,
            order_id=order.id,
            discount_cents=discount,
        )
    )
    session.flush()


def recount_coupon_slots(session: Session, coupon_id: str) -> int:
    """按核销表重算 redeemed_count，返回重算后的占用名额数。

    计数列是反规范化快照，真相在 coupon_redemptions（判据见 holds_slot_conditions）。
    """
    coupon = session.get(Coupon, coupon_id)
    if coupon is None:
        return 0
    used = int(
        session.execute(
            select(func.count(CouponRedemption.id))
            .select_from(CouponRedemption)
            .outerjoin(Order, Order.id == CouponRedemption.order_id)
            .where(CouponRedemption.coupon_id == coupon_id)
            .where(*holds_slot_conditions())
        ).scalar_one()
        or 0
    )
    coupon.redeemed_count = used
    session.flush()
    return used


def recompute_coupon_slots(session: Session) -> dict[str, int]:
    """按核销表重算所有优惠码的 redeemed_count，返回码 id → 修正量。

    计数是反规范化快照，真相在 coupon_redemptions；常规路径调 recount_coupon_slots，这里是兜底入口。
    """
    changes: dict[str, int] = {}
    # 一次分组聚合拿到全部码的真实占用，再和反规范化计数列比对（逐码 count 是 1 + N 次查询）。
    counted = {
        str(coupon_id): int(total or 0)
        for coupon_id, total in session.execute(
            select(CouponRedemption.coupon_id, func.count(CouponRedemption.id))
            .select_from(CouponRedemption)
            .outerjoin(Order, Order.id == CouponRedemption.order_id)
            .where(*holds_slot_conditions())
            .group_by(CouponRedemption.coupon_id)
        ).all()
    }
    for coupon in session.scalars(select(Coupon)):
        before = int(coupon.redeemed_count or 0)
        expected = counted.get(str(coupon.id), 0)
        if before != expected:
            coupon.redeemed_count = expected
            changes[coupon.id] = expected - before
    session.flush()
    return changes


def release_coupon(
    session: Session, order: Order, *, reason: str = "订单未成交，自动归还名额"
) -> bool:
    """订单未成交或全额退款时归还名额。返回本次是否真的归还过。

    **幂等**：重复调用只归还一次，不会把计数越减越少。
    """
    if not order.coupon_code:
        return False
    record = session.scalars(
        select(CouponRedemption)
        .where(CouponRedemption.order_id == order.id)
        .where(CouponRedemption.voided_at.is_(None))
    ).first()
    if record is None:
        return False
    record.voided_at = utcnow()
    record.void_reason = reason[:255]
    session.flush()
    recount_coupon_slots(session, record.coupon_id)
    return True


def reoccupy_coupon(session: Session, order: Order) -> bool:
    """订单复活成交时把名额重新占回来，返回是否真的占回。

    守卫必须与 redeem_coupon 一致：只重查 max_redemptions 会让超时关闭期间运营停用码或账号已用满 per_account_limit 的情况被绕过。
    """
    if not order.coupon_code:
        return True
    # 优惠码落库时已统一大写，等值查询命中 ix_coupons_code（func.lower 会让索引失效）。
    coupon = session.scalars(
        select(Coupon).where(Coupon.code == order.coupon_code.strip().upper())
    ).first()
    if coupon is None:
        return True

    record = session.scalars(
        select(CouponRedemption).where(CouponRedemption.order_id == order.id)
    ).first()
    if record is not None and record.voided_at is None:
        return True

    statement = (
        update(Coupon)
        .where(Coupon.id == coupon.id)
        .where(Coupon.active.is_(True))
        .values(redeemed_count=func.coalesce(Coupon.redeemed_count, 0) + 1)
        .execution_options(synchronize_session=False)
    )
    if coupon.max_redemptions is not None:
        statement = statement.where(
            func.coalesce(Coupon.redeemed_count, 0) < int(coupon.max_redemptions)
        )
    if order.account_id and coupon.per_account_limit:
        used_subquery = (
            select(func.count(CouponRedemption.id))
            .select_from(CouponRedemption)
            .outerjoin(Order, Order.id == CouponRedemption.order_id)
            .where(CouponRedemption.coupon_id == Coupon.id)
            .where(CouponRedemption.account_id == order.account_id)
            .where(*holds_slot_conditions())
            .scalar_subquery()
        )
        statement = statement.where(used_subquery < int(coupon.per_account_limit))
    result = session.execute(statement)
    if result.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]
        return False
    session.expire(coupon, ["redeemed_count"])

    if record is None:
        if not order.account_id:
            return False
        session.add(
            CouponRedemption(
                coupon_id=coupon.id,
                account_id=order.account_id,
                order_id=order.id,
                discount_cents=int(order.discount_cents or 0),
            )
        )
        session.flush()
        return True

    record.voided_at = None
    record.void_reason = ""
    session.flush()
    recount_coupon_slots(session, coupon.id)
    return True
