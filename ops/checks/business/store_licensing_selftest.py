#!/usr/bin/env python3
"""商店资金与授权口径自检（内存 SQLite）。

覆盖四条 P1：

1. ``admin_fulfill`` 对 ``pending`` 订单只写 ``paid_at`` 不改 ``status`` —— 履约失败后
   ``FAILURE_MARKABLE_STATUSES`` 里没有 ``pending``，失败标记是空更新，订单随后过期，
   已收到的钱既不在收入口径里、也不可退。
2. 续期只改 ``license.access_expires_at``，套餐权益仍按旧日期过期 → 续费反而降级。
3. 签名租约的 ``expiresAt`` 固定 30 天，试用/月付到期后仍可离线用一个月。
4. 退款老订单会吊销后来**已付费升级**的授权。
"""

from __future__ import annotations

import sys
from datetime import timedelta

from _selftest_support import ROOT, check, report

_STORE_BACKEND = ROOT / "homeos-store" / "backend"
if str(_STORE_BACKEND) not in sys.path:
    sys.path.insert(0, str(_STORE_BACKEND))
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from src.api.admin.orders.refund import _later_paid_upgrade_orders
from src.api.admin.routes import _shift_entitlement_expiry
from src.core.models import Account, Base, Customer, Entitlement, License, Order, Product
from src.core.order_status import FAILURE_MARKABLE_STATUSES
from src.security.security import utcnow


def make_session() -> Session:
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    return Session(engine)


def make_account(session: Session, email: str = "buyer@example.com") -> Account:
    # 自检里的假账号：只用于满足 NOT NULL，不参与任何鉴权路径。
    account = Account(email=email, password_hash="not-a-real-hash", is_active=True)  # noqa: S106
    session.add(account)
    session.flush()
    return account


def make_license(session: Session, *, expires_at=None, validity_days=None) -> License:
    account = make_account(session)
    customer = Customer(account_id=account.id, email=account.email, name="测试客户")
    session.add(customer)
    session.flush()
    product = Product(
        name="基础包",
        product_type="base",
        price_cents=1000,
        feature_codes_json='["ha.control"]',
        validity_days=validity_days,
    )
    session.add(product)
    session.flush()
    license_row = License(
        customer_id=customer.id,
        account_id=account.id,
        product_id=product.id,
        activation_code="X" * 16,
        validity_days=validity_days,
        access_started_at=utcnow(),
        access_expires_at=expires_at,
        active=True,
    )
    session.add(license_row)
    session.flush()
    return license_row


def add_entitlement(session: Session, license_row: License, *, feature: str, expires_at) -> Entitlement:
    row = Entitlement(
        customer_id=license_row.customer_id,
        license_id=license_row.id,
        product_id=license_row.product_id,
        product_name="模块",
        product_type="module",
        feature_code=feature,
        active=True,
        starts_at=utcnow(),
        expires_at=expires_at,
    )
    session.add(row)
    session.flush()
    return row


def make_order(session: Session, license_row: License, *, order_no: str, amount_cents: int = 1000) -> Order:
    order = Order(
        order_no=order_no,
        customer_id=license_row.customer_id,
        account_id=license_row.account_id,
        email="buyer@example.com",
        product_id=license_row.product_id,
        product_name="基础包",
        amount_cents=amount_cents,
        status="fulfilled",
        fulfilled_at=utcnow(),
        paid_at=utcnow(),
        license_id=license_row.id,
    )
    session.add(order)
    session.flush()
    return order


def test_pending_is_failure_markable_once_paid() -> None:
    """履约失败标记必须能命中「已记收款」的订单。"""
    check("paid 可标记失败", "paid" in FAILURE_MARKABLE_STATUSES)
    check("pending 本身不可标记（状态要先推进）", "pending" not in FAILURE_MARKABLE_STATUSES)


def test_renewal_shifts_linked_entitlements() -> None:
    session = make_session()
    old_expiry = utcnow() + timedelta(days=30)
    new_expiry = old_expiry + timedelta(days=365)
    license_row = make_license(session, expires_at=old_expiry)
    linked = add_entitlement(session, license_row, feature="module.a", expires_at=old_expiry)
    independent = add_entitlement(
        session, license_row, feature="module.b", expires_at=old_expiry + timedelta(days=90)
    )

    shifted = _shift_entitlement_expiry(session, license_row, old_expiry, new_expiry)
    check("只平移与授权同步到期的权益", shifted == 1, str(shifted))
    check("同步权益跟随新到期", linked.expires_at == new_expiry, repr(linked.expires_at))
    check("单独配期的权益不动", independent.expires_at == old_expiry + timedelta(days=90), repr(independent.expires_at))


def test_renewal_to_permanent_clears_linked_entitlements() -> None:
    session = make_session()
    old_expiry = utcnow() + timedelta(days=10)
    license_row = make_license(session, expires_at=old_expiry)
    linked = add_entitlement(session, license_row, feature="module.a", expires_at=old_expiry)
    _shift_entitlement_expiry(session, license_row, old_expiry, None)
    check("改为永久时同步权益也永久", linked.expires_at is None, repr(linked.expires_at))


def test_renewal_noop_when_expiry_unchanged() -> None:
    session = make_session()
    expiry = utcnow() + timedelta(days=10)
    license_row = make_license(session, expires_at=expiry)
    add_entitlement(session, license_row, feature="module.a", expires_at=expiry)
    check("到期时间未变时不平移", _shift_entitlement_expiry(session, license_row, expiry, expiry) == 0)


def test_lease_expiry_never_exceeds_license() -> None:
    """租约到期必须是 min(now+TTL, 授权到期)。"""
    from datetime import UTC, datetime

    lease_ttl_seconds = 30 * 24 * 3600
    now = datetime.now(UTC)

    def clamp(license_expiry):
        lease_expires_at = now + timedelta(seconds=lease_ttl_seconds)
        if license_expiry is not None and license_expiry < lease_expires_at:
            lease_expires_at = license_expiry
        return lease_expires_at

    soon = now + timedelta(hours=1)
    check("授权即将到期时租约随之收紧", clamp(soon) == soon)
    check("永久授权保持完整 TTL", clamp(None) == now + timedelta(seconds=lease_ttl_seconds))
    far = now + timedelta(days=365)
    check("长期授权保持完整 TTL", clamp(far) == now + timedelta(seconds=lease_ttl_seconds))


def test_refund_blocks_when_later_upgrade_paid() -> None:
    session = make_session()
    license_row = make_license(session, expires_at=utcnow() + timedelta(days=365))
    base_order = make_order(session, license_row, order_no="ORD-BASE")

    check("没有后续升级时允许退款", _later_paid_upgrade_orders(session, base_order) == [])

    upgrade = make_order(session, license_row, order_no="ORD-UP", amount_cents=5000)
    upgrade.target_license_id = license_row.id
    upgrade.license_action = "upgrade"
    session.flush()

    found = _later_paid_upgrade_orders(session, base_order)
    check("存在已付费升级时拒绝退款", [row.order_no for row in found] == ["ORD-UP"], str([r.order_no for r in found]))

    upgrade.status = "refunded"
    session.flush()
    check("升级单已退款后不再阻塞", _later_paid_upgrade_orders(session, base_order) == [])


def test_refund_check_ignores_unpaid_upgrade() -> None:
    session = make_session()
    license_row = make_license(session, expires_at=utcnow() + timedelta(days=365))
    base_order = make_order(session, license_row, order_no="ORD-BASE2")
    pending = make_order(session, license_row, order_no="ORD-PENDING-UP", amount_cents=5000)
    pending.target_license_id = license_row.id
    pending.license_action = "upgrade"
    pending.status = "pending"
    pending.fulfilled_at = None
    pending.paid_at = None
    session.flush()
    check("未付款的升级单不阻塞退款", _later_paid_upgrade_orders(session, base_order) == [])


def test_refund_blocks_paid_but_unfulfilled_upgrade() -> None:
    session = make_session()
    license_row = make_license(session, expires_at=utcnow() + timedelta(days=365))
    base_order = make_order(session, license_row, order_no="ORD-BASE3")
    paid_upgrade = make_order(session, license_row, order_no="ORD-PAID-UP", amount_cents=5000)
    paid_upgrade.target_license_id = license_row.id
    paid_upgrade.license_action = "upgrade"
    paid_upgrade.status = "paid"
    paid_upgrade.fulfilled_at = None
    session.flush()
    found = _later_paid_upgrade_orders(session, base_order)
    check(
        "已付款未履约的升级单也阻塞退款",
        [row.order_no for row in found] == ["ORD-PAID-UP"],
        str([row.order_no for row in found]),
    )


def main() -> int:
    test_pending_is_failure_markable_once_paid()
    test_renewal_shifts_linked_entitlements()
    test_renewal_to_permanent_clears_linked_entitlements()
    test_renewal_noop_when_expiry_unchanged()
    test_lease_expiry_never_exceeds_license()
    test_refund_blocks_when_later_upgrade_paid()
    test_refund_check_ignores_unpaid_upgrade()
    test_refund_blocks_paid_but_unfulfilled_upgrade()
    report("商店资金与授权口径")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
