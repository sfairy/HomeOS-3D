#!/usr/bin/env python3
"""商店资金流程自检（内存 SQLite，真实履约/退款代码路径）。

此前的 ``store_licensing_selftest`` 只覆盖纯函数（归属、续期平移、租约夹取）。
这里补**流程**：附加包「买两次退一次」把时长收回去、履约失败的标记真能落上。
这两条都是钱的问题，且只能靠「先写坏、再核对状态」才测得出来。
"""

from __future__ import annotations

import json
import sys
from datetime import timedelta

from _selftest_support import ROOT, check, report

_STORE_BACKEND = ROOT / "homeos-store" / "backend"
if str(_STORE_BACKEND) not in sys.path:
    sys.path.insert(0, str(_STORE_BACKEND))
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from src.commerce import fulfill
from src.core.models import (
    Account,
    Base,
    Customer,
    Entitlement,
    License,
    Order,
    Product,
    StoreSetting,
)
from src.security.security import utcnow


def make_session() -> Session:
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    return Session(engine)


def make_setting(session: Session) -> StoreSetting:
    setting = session.scalars(select(StoreSetting)).first()
    if setting is None:
        setting = StoreSetting()
        session.add(setting)
        session.flush()
    return setting


def make_account(session: Session, email: str = "buyer@example.com") -> Account:
    account = Account(email=email, password_hash="not-a-real-hash", is_active=True)  # noqa: S106
    session.add(account)
    session.flush()
    return account


def make_base_license(session: Session, *, days: int = 365) -> tuple[License, Customer, Product, Account]:
    account = make_account(session)
    customer = Customer(account_id=account.id, email=account.email, name="客户")
    session.add(customer)
    session.flush()
    product = Product(
        name="基础包",
        product_type="base",
        price_cents=10000,
        feature_codes_json=json.dumps(["ha.control"]),
        validity_days=days,
    )
    session.add(product)
    session.flush()
    moment = utcnow()
    license_row = License(
        activation_code="BASE-CODE-0001",
        customer_id=customer.id,
        account_id=account.id,
        product_id=product.id,
        product_name=product.name,
        product_type="base",
        feature_codes_json=json.dumps(["ha.control"]),
        price_cents=product.price_cents,
        validity_days=days,
        active=True,
        issued_at=moment,
        access_started_at=moment,
        access_expires_at=moment + timedelta(days=days),
    )
    session.add(license_row)
    session.flush()
    return license_row, customer, product, account


def make_addon(session: Session) -> Product:
    addon = Product(
        name="设备扩展包",
        product_type="addon",
        price_cents=3000,
        feature_codes_json=json.dumps(["device.extra"]),
        validity_days=30,
    )
    session.add(addon)
    session.flush()
    return addon


def make_order(session: Session, *, order_no: str, product: Product, license_row: License) -> Order:
    order = Order(
        order_no=order_no,
        customer_id=license_row.customer_id,
        account_id=license_row.account_id,
        email="buyer@example.com",
        product_id=product.id,
        product_name=product.name,
        product_type=product.product_type,
        license_action="patch",
        target_license_id=license_row.id,
        license_id=license_row.id,
        amount_cents=3000,
        # 能走到「退款」这一步的订单必然已履约：``has_other_live_grant`` 判的就是
        # 「还有没有别的 **fulfilled** 订单在为同一商品付款」。
        status="fulfilled",
        paid_at=utcnow(),
        fulfilled_at=utcnow(),
    )
    session.add(order)
    session.flush()
    return order


def addon_entitlement(session: Session, license_row: License) -> Entitlement:
    row = session.scalars(
        select(Entitlement).where(
            Entitlement.license_id == license_row.id, Entitlement.feature_code == "device.extra"
        )
    ).first()
    assert row is not None
    return row


def test_addon_refund_restores_window_when_another_grant_remains() -> None:
    """同一附加包买两次、只退一单：时长必须退回到「只买一次」。"""
    session = make_session()
    make_setting(session)
    license_row, customer, _base, _account = make_base_license(session)
    addon = make_addon(session)

    first = make_order(session, order_no="ORD-ADDON-1", product=addon, license_row=license_row)
    fulfill.apply_addon_to_license(session, order=first, product=addon, license=license_row, customer=customer)
    session.flush()
    row = addon_entitlement(session, license_row)
    window_after_first = row.expires_at

    second = make_order(session, order_no="ORD-ADDON-2", product=addon, license_row=license_row)
    fulfill.apply_addon_to_license(session, order=second, product=addon, license=license_row, customer=customer)
    session.flush()
    check(
        "第二次购买把窗口顺延",
        row.expires_at is not None and window_after_first is not None and row.expires_at > window_after_first,
        f"{window_after_first} → {row.expires_at}",
    )

    snapshot = json.loads(second.license_state_before_json or "{}")
    check("退款快照记录了权益窗口", "entitlement_window" in snapshot, str(sorted(snapshot)))

    check("退款还原生效", fulfill.revert_license_change(session, order=second, license=license_row) is True)
    session.flush()
    check(
        "权益窗口退回只买一次的时长",
        row.expires_at == window_after_first,
        f"期望 {window_after_first}，实际 {row.expires_at}",
    )
    check("权益仍处于启用状态（第一单还有效）", row.active is True)


def test_addon_refund_disables_entitlement_when_no_grant_left() -> None:
    """只买过一次就退：权益停用，而不是留一个还能用的窗口。"""
    session = make_session()
    make_setting(session)
    license_row, customer, _base, _account = make_base_license(session)
    addon = make_addon(session)
    order = make_order(session, order_no="ORD-ADDON-ONLY", product=addon, license_row=license_row)
    fulfill.apply_addon_to_license(session, order=order, product=addon, license=license_row, customer=customer)
    session.flush()
    row = addon_entitlement(session, license_row)
    check("权益已建立", row.active is True)

    fulfill.revert_license_change(session, order=order, license=license_row)
    session.flush()
    check("唯一的发放被退款后权益停用", row.active is False)


def test_refund_snapshot_is_idempotent() -> None:
    """首次快照之后不得被覆盖：重试退款时快照必须保持「最初状态」。"""
    session = make_session()
    make_setting(session)
    license_row, _customer, _base, _account = make_base_license(session)
    addon = make_addon(session)
    order = make_order(session, order_no="ORD-SNAP", product=addon, license_row=license_row)

    fulfill._capture_license_state(session, order, license_row)
    first_snapshot = order.license_state_before_json
    assert license_row.access_expires_at is not None
    license_row.access_expires_at = license_row.access_expires_at + timedelta(days=99)
    session.flush()
    fulfill._capture_license_state(session, order, license_row)
    check("快照只拍一次", order.license_state_before_json == first_snapshot)


def test_manual_settlement_status_allows_failure_marking() -> None:
    """人工入账必须把状态推进到 ``paid``，否则履约失败的标记打不上去。

    ``_fulfill_with_failure_state`` 的 UPDATE 带 ``status IN ('paid','fulfillment_failed')``；
    订单若停在 ``pending``，那条失败标记是空更新，订单随后被过期、已收的钱既不在
    收入口径里也不可退。
    """
    from src.api.admin.orders.settlement import _fulfill_with_failure_state
    from src.core.order_status import FAILURE_MARKABLE_STATUSES

    check("paid 在可标记失败的集合里", "paid" in FAILURE_MARKABLE_STATUSES)
    check("pending 不在其中（所以状态必须先推进）", "pending" not in FAILURE_MARKABLE_STATUSES)

    session = make_session()
    setting = make_setting(session)
    license_row, customer, _base, _account = make_base_license(session)
    # 商品没有可用功能码 → 履约必然失败，正好用来验证失败标记能否落上。
    broken = Product(
        name="坏商品",
        product_type="base",
        price_cents=1000,
        feature_codes_json=json.dumps([]),
        validity_days=30,
    )
    session.add(broken)
    session.flush()
    order = Order(
        order_no="ORD-FAIL",
        customer_id=customer.id,
        account_id=license_row.account_id,
        email="buyer@example.com",
        product_id=broken.id,
        product_name=broken.name,
        license_action="issue",
        amount_cents=1000,
        # 模拟「人工入账已把状态推进到 paid」之后的那一步。
        status="paid",
        paid_at=utcnow(),
    )
    session.add(order)
    session.flush()

    payload = _fulfill_with_failure_state(session, order=order, setting=setting, actor="admin")
    session.flush()
    check("履约失败被标记为 fulfillment_failed", payload.get("status") == "fulfillment_failed", str(payload.get("status")))
    check("已请求复核", payload.get("needsReview") is True, str(payload.get("needsReview")))
    check("失败原因写进备注", "履约失败" in str(payload.get("reviewNote") or ""), str(payload.get("reviewNote")))
    check("失败后 fulfilled_at 被清空", order.fulfilled_at is None, str(order.fulfilled_at))


def main() -> int:
    test_addon_refund_restores_window_when_another_grant_remains()
    test_addon_refund_disables_entitlement_when_no_grant_left()
    test_refund_snapshot_is_idempotent()
    test_manual_settlement_status_allows_failure_marking()
    report("商店资金流程")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
