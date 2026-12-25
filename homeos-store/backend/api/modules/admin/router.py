"""管理后台 API：``/store-admin/v1/*``。
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import and_, case, func, select
from sqlalchemy.orm import Session

from ..coupons import service as coupons
from ..operations import incidents
from ..orders import fulfill
from ..orders.order_status import (
    FULFILLABLE_STATUSES as ORDER_FULFILLABLE_STATUSES,
)
from ..orders.order_status import (
    ORDER_ATTENTION_STATUSES,
    ORDER_STATUS_CHOICES,
    ORDER_STATUS_LABELS,
)
from ..orders.order_status import (
    REFUNDABLE_STATUSES as ORDER_REFUNDABLE_STATUSES,
)
from ..payments import money
from ..payments.sweeper import sweep_status
from ..referrals import service as referrals
from ..settings import service as site_config
from ...bootstrap.deps import AdminAccount, DbSession, SettingsDep
from ...platform.config import features
from ...platform.contracts.schemas import (
    AdminLicensePatch,
    AdminWalletAdjustRequest,
)
from ...platform.database.models import (
    Account,
    DeviceBinding,
    Entitlement,
    License,
    Order,
    OrderRefund,
    Product,
    ReferralWallet,
    ReferralWithdrawal,
)
from ...platform.runtime.clock import iso_z, utcnow

logger = logging.getLogger("api.admin")


from .deps import (
    _OVERVIEW_WINDOWS,
    OVERVIEW_EXPIRING_DAYS,
    OVERVIEW_LOW_STOCK_THRESHOLD,
    PAID_MONEY_STATUSES,
    _admin_actor,
    _audit,
    _license_detail,
    _naive_utc,
)
from ..accounts import admin_bindings
from ..accounts import admin_router as admin_accounts
from ..catalog import admin_entitlements
from ..catalog import admin_router as admin_products
from ..coupons import admin_router as admin_coupons
from ..licensing import admin_router as admin_licenses
from ..operations import admin_compliance, admin_ops
from ..orders import admin as admin_orders
from ..payments import admin_withdrawals
from ..settings import admin_router as admin_settings

router = APIRouter(prefix="/store-admin/v1", tags=["admin"])


def _scalar_count(session: Session, statement) -> int:
    """执行一条 ``SELECT count/sum`` 并取出单个标量（缺失时按 0 计）。"""
    return int(session.execute(statement).scalar_one() or 0)


def _scalar_counts(session: Session, statements: list) -> list[int]:
    """将多条独立计数收进一次往返执行（每条仍是标量子查询，语义与逐条一致）。"""
    if not statements:
        return []
    row = session.execute(select(*[statement.scalar_subquery() for statement in statements])).one()
    return [int(value or 0) for value in row]


def _overview_windows(session: Session, moment: datetime) -> list[dict]:
    """一次聚合算出全部时间窗的收款/退款/人工补记（替代 3 个窗口各 3 条 SQL）。"""
    windows = [(key, moment - span) for key, span in _OVERVIEW_WINDOWS]
    order_columns = []
    for _key, since in windows:
        billable = and_(Order.paid_at >= since, Order.manual_settlement.is_(False))
        manual = and_(Order.paid_at >= since, Order.manual_settlement.is_(True))
        order_columns.extend(
            [
                func.coalesce(func.sum(case((billable, Order.amount_cents), else_=0)), 0),
                func.coalesce(func.sum(case((billable, Order.id), else_=0)), 0),
                func.coalesce(func.sum(case((manual, Order.amount_cents), else_=0)), 0),
                func.coalesce(func.sum(case((manual, Order.id), else_=0)), 0),
            ]
        )
    order_row = session.execute(
        select(*order_columns).where(
            Order.paid_at.is_not(None),
            Order.status.in_(PAID_MONEY_STATUSES),
        )
    ).one()
    refund_columns = []
    for _key, since in windows:
        refund_condition = and_(OrderRefund.created_at >= since, Order.manual_settlement.is_(False))
        refund_columns.append(
            func.coalesce(func.sum(case((refund_condition, OrderRefund.amount_cents), else_=0)), 0)
        )
    refund_row = session.execute(
        select(*refund_columns)
        .join(Order, Order.id == OrderRefund.order_id)
        .where(OrderRefund.status == "succeeded", Order.manual_settlement.is_(False))
    ).one()
    buckets = []
    for index, (key, _since) in enumerate(windows):
        gross = int(order_row[index * 4] or 0)
        paid_orders = int(order_row[index * 4 + 1] or 0)
        manual_cents = int(order_row[index * 4 + 2] or 0)
        manual_orders = int(order_row[index * 4 + 3] or 0)
        refunded = int(refund_row[index] or 0)
        buckets.append(
            {
                "key": key,
                "grossCents": gross,
                "refundCents": refunded,
                "netCents": gross - refunded,
                "paidOrders": paid_orders,
                "manualCents": manual_cents,
                "manualOrders": manual_orders,
            }
        )
    return buckets


def _overview_revenue(session: Session, moment: datetime) -> dict:
    """营收总览：累计收款 / 退款 / 人工补记，以及各时间窗的净现金流。"""
    billable = and_(
        Order.paid_at.is_not(None),
        Order.status.in_(PAID_MONEY_STATUSES),
        Order.manual_settlement.is_(False),
    )
    manual = and_(
        Order.paid_at.is_not(None),
        Order.status.in_(PAID_MONEY_STATUSES),
        Order.manual_settlement.is_(True),
    )
    total_row = session.execute(
        select(
            func.coalesce(func.sum(case((billable, Order.amount_cents), else_=0)), 0),
            func.coalesce(func.sum(case((billable, Order.refund_amount_cents), else_=0)), 0),
            func.coalesce(func.sum(case((manual, Order.amount_cents), else_=0)), 0),
        ).where(Order.paid_at.is_not(None), Order.status.in_(PAID_MONEY_STATUSES))
    ).one()
    total_gross = int(total_row[0] or 0)
    total_refunded = int(total_row[1] or 0)
    total_manual = int(total_row[2] or 0)
    return {
        "totalCents": total_gross - total_refunded,
        "totalGrossCents": total_gross,
        "totalRefundCents": total_refunded,
        "totalManualCents": total_manual,
        "currency": "CNY",
        "windows": _overview_windows(session, moment),
    }


def _overview_funnel(session: Session) -> list[dict]:
    """订单漏斗：按状态分组的单量与金额，并把空状态补进词表顺序里。"""
    status_rows = session.execute(
        select(
            Order.status,
            func.count(Order.id),
            func.coalesce(func.sum(Order.amount_cents), 0),
        ).group_by(Order.status)
    ).all()
    by_status = {
        str(status_row[0]): {
            "count": int(status_row[1] or 0),
            "amountCents": int(status_row[2] or 0),
        }
        for status_row in status_rows
    }
    return [
        {
            "status": code,
            "label": ORDER_STATUS_LABELS.get(code, code),
            "count": by_status.get(code, {}).get("count", 0),
            "amountCents": by_status.get(code, {}).get("amountCents", 0),
        }
        for code in ORDER_STATUS_CHOICES
    ]


def _overview_referral(session: Session) -> tuple[dict, int]:
    """返利概览：钱包总量与待提现单数（``(referral, 待提现单数)``）。

    待提现一律用**总额**（``points_centi``）汇总，与 ``frozen_centi`` 同口径：冻结额就是
    按总额累加的，所以 ``frozenPoints == pendingWithdrawalPoints`` 是应当成立、可用来
    对账的不变量。用净额汇总会直接破坏它，让「提现中积分」与「待提现积分」同一屏里
    对不上。手续费与实际到账额各自单列，需要时仍能拿到。
    """
    pending_withdrawal_rows = session.execute(
        select(
            func.count(ReferralWithdrawal.id),
            func.coalesce(func.sum(ReferralWithdrawal.points_centi), 0),
            func.coalesce(func.sum(ReferralWithdrawal.fee_points_centi), 0),
            func.coalesce(func.sum(ReferralWithdrawal.net_points_centi), 0),
            select(func.count(ReferralWallet.id)).scalar_subquery(),
            select(func.coalesce(func.sum(ReferralWallet.balance_centi), 0)).scalar_subquery(),
            select(func.coalesce(func.sum(ReferralWallet.frozen_centi), 0)).scalar_subquery(),
        ).where(ReferralWithdrawal.status == "pending")
    ).one()
    pending_withdrawals = int(pending_withdrawal_rows[0] or 0)
    referral = {
        "wallets": int(pending_withdrawal_rows[4] or 0),
        "balancePoints": money.format_centi(pending_withdrawal_rows[5] or 0),
        "frozenPoints": money.format_centi(pending_withdrawal_rows[6] or 0),
        "availablePoints": money.format_centi(
            int(pending_withdrawal_rows[5] or 0) - int(pending_withdrawal_rows[6] or 0)
        ),
        # 与 frozenPoints 同口径（总额），两者应当相等。
        "pendingWithdrawalPoints": money.format_centi(pending_withdrawal_rows[1] or 0),
        "pendingWithdrawalFeePoints": money.format_centi(pending_withdrawal_rows[2] or 0),
        "pendingWithdrawalNetPoints": money.format_centi(pending_withdrawal_rows[3] or 0),
    }
    return referral, pending_withdrawals


def _overview_attention(
    session: Session, moment: datetime, pending_withdrawals: int
) -> tuple[dict, list[License], list[Product]]:
    """待处理事项计数，附带即将到期的授权与低库存商品（各取前 20 条）。"""
    order_count_columns = [
        func.coalesce(
            func.sum(
                case(
                    (
                        and_(Order.status == "paid", Order.fulfillment_mode == "automatic"),
                        1,
                    ),
                    else_=0,
                )
            ),
            0,
        ),
        *[
            func.coalesce(func.sum(case((Order.status == status, 1), else_=0)), 0)
            for status in ORDER_ATTENTION_STATUSES
        ],
        func.coalesce(func.sum(case((Order.needs_review.is_(True), 1), else_=0)), 0),
    ]
    order_counts = session.execute(select(*order_count_columns)).one()
    awaiting_fulfillment = int(order_counts[0] or 0)
    attention_counts = {
        status: int(order_counts[index + 1] or 0)
        for index, status in enumerate(ORDER_ATTENTION_STATUSES)
    }
    needs_review = int(order_counts[-1] or 0)
    expiring_licenses = list(
        session.scalars(
            select(License)
            .where(
                License.active.is_(True),
                License.access_expires_at.is_not(None),
                License.access_expires_at <= moment + timedelta(days=OVERVIEW_EXPIRING_DAYS),
            )
            .order_by(License.access_expires_at.asc())
            .limit(20)
        )
    )
    # 与商品列表「soldout / lowstock」筛选同一口径：可用库存 = 现货 - 已预占，而不是只看现货。
    available_stock = Product.stock_quantity - func.coalesce(Product.reserved_stock, 0)
    low_stock_filters = (
        Product.active.is_(True),
        Product.stock_quantity.is_not(None),
        available_stock <= OVERVIEW_LOW_STOCK_THRESHOLD,
    )
    low_stock = list(
        session.scalars(
            select(Product)
            .where(*low_stock_filters)
            .order_by(available_stock.asc(), Product.sort_order.asc(), Product.created_at.asc())
            .limit(20)
        )
    )
    low_stock_total = _scalar_count(session, select(func.count(Product.id)).where(*low_stock_filters))
    sold_out_total = _scalar_count(
        session,
        select(func.count(Product.id)).where(
            Product.active.is_(True),
            Product.stock_quantity.is_not(None),
            available_stock <= 0,
        ),
    )
    summary = {
        "awaitingFulfillment": awaiting_fulfillment,
        "fulfillmentFailed": attention_counts["fulfillment_failed"],
        "paymentFailed": attention_counts["payment_failed"],
        "needsReview": needs_review,
        "expiringLicenses": len(expiring_licenses),
        "expiringWindowDays": OVERVIEW_EXPIRING_DAYS,
        "lowStock": low_stock_total,
        "pendingWithdrawals": pending_withdrawals,
        "soldOut": sold_out_total,
    }
    return summary, expiring_licenses, low_stock


def _expiring_license_payload(license: License) -> dict:
    return {
        "activationCodeId": license.id,
        "codeHint": license.code_hint,
        "productName": license.product_name,
        "productType": license.product_type,
        "accountId": license.account_id,
        "accessExpiresAt": iso_z(license.access_expires_at),
    }


def _low_stock_payload(product: Product) -> dict:
    return {
        "id": product.id,
        "name": product.name,
        "stockQuantity": int(product.stock_quantity or 0),
        "reservedStock": int(product.reserved_stock or 0),
        "availableStock": max(0, int(product.stock_quantity or 0) - int(product.reserved_stock or 0)),
    }


@router.get("/overview")
def overview(session: DbSession, _admin: AdminAccount, settings: SettingsDep) -> dict:
    """经营看板数据。
    """
    del settings  # 读路径不做同步过期收尾，交由支付巡检
    setting = site_config.get_setting(session)
    moment = utcnow()

    revenue = _overview_revenue(session, moment)
    funnel = _overview_funnel(session)
    referral, pending_withdrawals = _overview_referral(session)
    attention, expiring_licenses, low_stock = _overview_attention(
        session, moment, pending_withdrawals
    )

    (
        accounts_count,
        products_count,
        licenses_count,
        active_licenses_count,
        pending_orders_count,
        fulfilled_orders_count,
        entitlements_count,
        active_entitlements_count,
        device_bindings_count,
    ) = _scalar_counts(
        session,
        [
            select(func.count(Account.id)),
            select(func.count(Product.id)),
            select(func.count(License.id)),
            select(func.count(License.id)).where(License.active.is_(True)),
            select(func.count(Order.id)).where(Order.status == "pending"),
            select(func.count(Order.id)).where(Order.status == "fulfilled"),
            select(func.count(Entitlement.id)),
            select(func.count(Entitlement.id)).where(Entitlement.active.is_(True)),
            select(func.count(DeviceBinding.id)).where(DeviceBinding.live_clause()),
        ],
    )
    return {
        "accounts": accounts_count,
        "products": products_count,
        "licenses": licenses_count,
        "activeLicenses": active_licenses_count,
        "pendingOrders": pending_orders_count,
        "fulfilledOrders": fulfilled_orders_count,
        "entitlements": entitlements_count,
        "activeEntitlements": active_entitlements_count,
        "revenueCents": revenue["totalCents"],
        "pendingWithdrawals": pending_withdrawals,
        "deviceBindings": device_bindings_count,
        "serverTime": iso_z(moment),
        "maintenanceMode": bool(setting.maintenance_mode),
        "paymentSweep": sweep_status(),
        "incidents": incidents.status(),
        "revenue": revenue,
        "orderFunnel": funnel,
        "attention": attention,
        "expiringLicenses": [_expiring_license_payload(item) for item in expiring_licenses],
        "lowStockProducts": [_low_stock_payload(product) for product in low_stock],
        "referral": referral,
    }


@router.post("/maintenance/recompute-stock")
def admin_recompute_stock(session: DbSession, admin: AdminAccount) -> dict:
    """按订单表重算各商品的 ``reserved_stock``。
    """
    changes = fulfill.recompute_reserved_stock(session)
    detail = "、".join(f"{pid} {delta:+d}" for pid, delta in changes.items()) or "无变化"
    _audit(session, _admin_actor(admin), "maintenance.recompute_stock", "", detail)
    return {"updated": len(changes), "changes": changes, "detail": detail}

@router.post("/maintenance/recompute-coupons")
def admin_recompute_coupons(session: DbSession, admin: AdminAccount) -> dict:
    """按核销表重算各优惠码的 ``redeemed_count``。

    与「重算库存预留」对称：优惠码名额同样是被反规范化成计数列的快照，
    发现后台显示的已核销数与真实占用对不上时，用它一次性纠回。
    """
    changes = coupons.recompute_coupon_slots(session)
    detail = "、".join(f"{cid} {delta:+d}" for cid, delta in changes.items()) or "无变化"
    _audit(session, _admin_actor(admin), "maintenance.recompute_coupons", "", detail)
    return {"updated": len(changes), "changes": changes, "detail": detail}


@router.post("/incidents/ack")
def admin_ack_incidents(session: DbSession, admin: AdminAccount) -> dict:
    """确认（清零）资金/履约异常计数。
    """
    before = incidents.clear(actor=_admin_actor(admin))
    detail = (
        "、".join(f"{item['label']} {item['count']} 次" for item in before["kinds"])
        or "无异常"
    )
    _audit(
        session,
        _admin_actor(admin),
        "incidents.ack",
        "",
        f"清零 {before['total']} 次：{detail}",
    )
    return {"cleared": before["total"], "detail": detail, "incidents": incidents.status()}


@router.get("/feature-codes")
def admin_feature_codes(_admin: AdminAccount) -> dict:
    """商品可选的功能码目录（中文名 + 说明）。
    """
    return features.feature_catalog_payload()


router.include_router(admin_products.router)


@router.get("/order-status-meta")
def admin_order_status_meta(_admin: AdminAccount) -> dict:
    """下发订单状态词表与两个动作集合（后台下拉、标签、按钮门禁的唯一来源）。
    """
    return {
        "labels": dict(ORDER_STATUS_LABELS),
        "choices": list(ORDER_STATUS_CHOICES),
        "fulfillable": list(ORDER_FULFILLABLE_STATUSES),
        "refundable": list(ORDER_REFUNDABLE_STATUSES),
    }


router.include_router(admin_orders.router)


router.include_router(admin_licenses.router)
router.include_router(admin_bindings.router)


router.include_router(admin_coupons.router)
router.include_router(admin_withdrawals.router)


router.include_router(admin_settings.router)
router.include_router(admin_accounts.router)


def _shift_entitlement_expiry(
    session: Session,
    license: License,
    old_expiry: datetime | None,
    new_expiry: datetime | None,
) -> int:
    """让套餐权益跟随授权有效期一起平移，返回被平移的条数。

    权益在发放时被钉死为 ``license.access_expires_at``（见 ``commerce.fulfill``）。续期
    只改授权本身的话，客户付了钱、授权页显示「有效期到 2027」，而套餐里的模块仍按旧日期
    过期 —— 续费反而变成降级。只平移**与授权同步到期**的权益，单独配置过期限的不动。
    """
    if old_expiry == new_expiry:
        return 0
    shifted = 0
    rows = session.scalars(select(Entitlement).where(Entitlement.license_id == license.id)).all()
    for row in rows:
        if row.expires_at != old_expiry:
            continue
        row.expires_at = new_expiry
        shifted += 1
    return shifted


@router.patch("/licenses/{license_id}")
def admin_patch_license(
    license_id: str,
    payload: AdminLicensePatch,
    session: DbSession,
    settings: SettingsDep,
    admin: AdminAccount,
) -> dict:
    """修正授权的有效期 / 备注。
    """
    license = session.get(License, license_id)
    if license is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="授权不存在。")

    data = payload.model_dump(exclude_unset=True)
    extend_days = data.get("extend_days")
    explicit_expiry = "access_expires_at" in data
    if extend_days and explicit_expiry:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="顺延天数与绝对到期时间不能同时提交，请二选一。",
        )

    changed: list[str] = []
    old_expiry = license.access_expires_at
    if explicit_expiry:
        license.access_expires_at = _naive_utc(data["access_expires_at"])
        changed.append("access_expires_at")
        if license.access_expires_at is None:
            license.validity_days = None
            if "validity_days" not in changed:
                changed.append("validity_days")
    elif extend_days:
        base = license.access_expires_at or utcnow()
        license.access_expires_at = base + timedelta(days=int(extend_days))
        changed.append("access_expires_at")
    elif "validity_days" in data:
        if data["validity_days"] in (None, 0):
            license.access_expires_at = None
            data["validity_days"] = None
        else:
            start = license.access_started_at or license.issued_at or utcnow()
            license.access_expires_at = start + timedelta(days=int(data["validity_days"]))
        changed.append("access_expires_at")
    if "access_expires_at" in changed:
        # 套餐权益必须一起平移，否则续费只延长了授权、模块仍按旧日期过期。
        shifted = _shift_entitlement_expiry(session, license, old_expiry, license.access_expires_at)
        if shifted:
            logger.info("授权续期同步平移 %s 条权益 license=%s", shifted, license.id)

    if "validity_days" in data:
        license.validity_days = data["validity_days"]
        changed.append("validity_days")
    if "access_started_at" in data:
        license.access_started_at = _naive_utc(data["access_started_at"])
        changed.append("access_started_at")
    if "user_label" in data:
        license.user_label = data["user_label"]
        changed.append("user_label")

    if not changed:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="没有需要更新的字段。"
        )

    license.updated_at = utcnow()
    session.flush()
    _audit(session, _admin_actor(admin), "license.update", license.id, ",".join(sorted(changed)))
    return _license_detail(session, settings, license)


router.include_router(admin_entitlements.router)
@router.post("/referral-wallets/{account_id}/adjust")
def admin_adjust_wallet(
    account_id: str, payload: AdminWalletAdjustRequest, session: DbSession, admin: AdminAccount
) -> dict:
    """人工调账（有资金影响）。
    """
    account = session.get(Account, account_id)
    if account is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="账号不存在。")
    note = payload.note.strip()
    if not note:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="人工调账必须填写备注。"
        )

    try:
        delta_centi = money.to_centi(payload.delta)
        frozen_delta_centi = money.to_centi(payload.frozen_delta)
    except ValueError as error:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=f"变动金额必须是有限数字（{error}）。"
        ) from None
    if delta_centi == 0 and frozen_delta_centi == 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="变动金额不能为 0。")

    wallet = referrals.get_or_create_wallet(session, account)
    next_balance_centi = int(wallet.balance_centi or 0) + delta_centi
    next_frozen_centi = int(wallet.frozen_centi or 0) + frozen_delta_centi
    if next_balance_centi < 0 or next_frozen_centi < 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"调账后余额或冻结金额不能为负（余额 "
                f"{money.format_centi(next_balance_centi)} / 冻结 "
                f"{money.format_centi(next_frozen_centi)}）。"
            ),
        )
    if next_frozen_centi > next_balance_centi:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"冻结金额不能超过余额（余额 "
                f"{money.format_centi(next_balance_centi)} / 冻结 "
                f"{money.format_centi(next_frozen_centi)}）。"
            ),
        )

    try:
        entry = referrals.ledger_entry(
            session,
            wallet,
            kind="manual_adjust",
            delta_centi=delta_centi,
            frozen_delta_centi=frozen_delta_centi,
            note=note,
            reference=_admin_actor(admin),
            min_balance_centi=0,
            min_frozen_centi=0,
        )
    except referrals.WalletGuardError:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "钱包余额刚刚被其它操作改动，这次调账会让余额或冻结额为负，已拒绝。"
                "请刷新后按最新余额重算。"
            ),
        ) from None
    _audit(
        session,
        _admin_actor(admin),
        "wallet.adjust",
        account.id,
        f"余额 {money.format_centi(delta_centi)} / 冻结 "
        f"{money.format_centi(frozen_delta_centi)}，备注：{note}",
    )
    return {
        "accountId": account.id,
        "balance": money.format_centi(wallet.balance_centi),
        "frozen": money.format_centi(wallet.frozen_centi),
        "ledgerId": entry.id,
    }


router.include_router(admin_ops.router)


router.include_router(admin_compliance.router)
