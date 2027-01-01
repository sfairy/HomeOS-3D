"""订单履约：发放激活码、追加减量包、记邀请奖励。"""

from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .order_status import RESERVING_STATUSES as RESERVING_STATUS_FROM_ORDER
from ..coupons import service as coupons
from ..operations import incidents
from ..referrals import service as referrals
from ...platform.contracts.order_status import LIVE_GRANT_STATUSES
from ...platform.contracts.serializers import json_list, list_json
from ...platform.database.models import (
    Account,
    Customer,
    Entitlement,
    License,
    Order,
    Product,
    StoreSetting,
)
from ...platform.runtime.clock import utcnow
from ...platform.runtime.ids import activation_code_hint, new_activation_code

logger = logging.getLogger("api.commerce.fulfill")


_LICENSE_SNAPSHOT_FIELDS = (
    "product_id",
    "product_name",
    "product_type",
    "price_cents",
    "validity_days",
    "issuance_source",
    "access_started_at",
    # 升级覆写 feature_codes_json；漏了它退款后客户仍留升级版功能码（权益泄漏）。
    "feature_codes_json",
)

_LICENSE_MOMENT_FIELDS = frozenset({"access_started_at", "access_expires_at"})


def _snapshot_license(license: License) -> str:
    """把一张授权的可还原字段序列化成 JSON（时间统一用 ISO 字符串）。"""
    payload: dict[str, object] = {}
    for field in _LICENSE_SNAPSHOT_FIELDS:
        value = getattr(license, field)
        payload[field] = value.isoformat() if isinstance(value, datetime) else value
    payload["access_expires_at"] = license.access_expires_at.isoformat() if license.access_expires_at else None
    return json.dumps(payload, ensure_ascii=False)


def _capture_license_state(session: Session, order: Order, license: License) -> None:
    """首次改动授权时留下快照（幂等）。同时记下权益窗口，避免退款后「退一单、留两单的时长」。"""
    if (order.license_state_before_json or "").strip():
        return
    payload = json.loads(_snapshot_license(license))
    window = _entitlement_window_snapshot(session, order=order, license=license)
    if window:
        payload["entitlement_window"] = window
    order.license_state_before_json = json.dumps(payload, ensure_ascii=False)


def _entitlement_window_snapshot(session: Session, *, order: Order, license: License) -> dict[str, object]:
    """本订单商品对应权益的 (feature_code, starts_at, expires_at) 快照。"""
    if not order.product_id:
        return {}
    row = session.scalars(
        select(Entitlement)
        .where(Entitlement.license_id == license.id, Entitlement.product_id == order.product_id)
        .limit(1)
    ).first()
    if row is None:
        return {}
    return {
        "feature_code": row.feature_code,
        "starts_at": row.starts_at.isoformat() if row.starts_at else None,
        "expires_at": row.expires_at.isoformat() if row.expires_at else None,
    }


def _parse_moment(value: object) -> datetime | None:
    if not value or not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def has_other_live_grant(session: Session, *, order: Order, license_id: str | None, product_id: str | None) -> bool:
    """除了这张订单，还有别的仍有效订单也在给同一个商品付款吗？"""
    if not product_id:
        return False
    return (
        session.scalars(
            select(Order.id)
            .where(Order.id != order.id)
            .where(Order.license_id == license_id)
            .where(Order.product_id == product_id)
            .where(Order.status.in_(LIVE_GRANT_STATUSES))
            .limit(1)
        ).first()
        is not None
    )


def _fulfilled_grant_moment(order: Order) -> datetime | None:
    """同一商品多次履约时，用 fulfilled_at（没有就用 created_at）比先后。"""
    return order.fulfilled_at or order.created_at


def is_latest_fulfilled_grant(
    session: Session, order: Order, license_id: str | None, product_id: str | None
) -> bool:
    """这单是不是 (license_id, product_id) 上最晚履约成功的那笔？只有最新一笔才能安全回滚窗口。"""
    if not product_id:
        return True
    my_moment = _fulfilled_grant_moment(order)
    if my_moment is None:
        return True
    # 把比较交给数据库；coalesce 与 _fulfilled_grant_moment 的「没有 fulfilled_at 就用 created_at」逐字对应。
    newer = session.scalars(
        select(Order.id)
        .where(Order.id != order.id)
        .where(Order.license_id == license_id)
        .where(Order.product_id == product_id)
        .where(Order.status.in_(LIVE_GRANT_STATUSES))
        .where(func.coalesce(Order.fulfilled_at, Order.created_at) > my_moment)
        .limit(1)
    ).first()
    return newer is None


def _restore_entitlement_window(snapshot: dict[str, Any], entitlement: Entitlement) -> None:
    """把权益窗口还原成下单前的值（只在快照记录的是同一 feature 时生效）。"""
    window = snapshot.get("entitlement_window")
    if not isinstance(window, dict):
        return
    if str(window.get("feature_code") or "") != str(entitlement.feature_code or ""):
        return
    starts_at = _parse_moment(window.get("starts_at"))
    if starts_at is not None:
        entitlement.starts_at = starts_at
    entitlement.expires_at = _parse_moment(window.get("expires_at"))


def revert_license_change(session: Session, *, order: Order, license: License) -> bool:
    """把升级 / 增量包改过的授权还原成快照里的样子。返回是否真的还原过。"""
    snapshot = json.loads(order.license_state_before_json or "{}")
    if not isinstance(snapshot, dict) or not snapshot:
        return False

    # 两个判据只与 (license_id, order.product_id) 有关，放在循环外避免每行权益重复查两次库。
    entitlements = session.scalars(
        select(Entitlement)
        .where(Entitlement.license_id == license.id)
        .where(Entitlement.product_id == order.product_id)
    ).all()
    other_live_grant = False
    restores_window = False
    if entitlements:
        other_live_grant = has_other_live_grant(
            session, order=order, license_id=license.id, product_id=order.product_id
        )
        # 只在「还有别的有效发放」时才判是不是最新一笔。
        restores_window = other_live_grant and is_latest_fulfilled_grant(
            session, order, license.id, order.product_id
        )
    for entitlement in entitlements:
        if other_live_grant:
            # 还有别的有效发放：不能停用这条权益。仅当本单是该商品最新履约单时还原窗口。
            if restores_window:
                _restore_entitlement_window(snapshot, entitlement)
            continue
        entitlement.active = False

    for field in (*_LICENSE_SNAPSHOT_FIELDS, "access_expires_at"):
        if field not in snapshot:
            continue
        value = snapshot[field]
        if field in _LICENSE_MOMENT_FIELDS:
            value = _parse_moment(value)
        setattr(license, field, value)

    restored = session.get(Product, license.product_id) if license.product_id else None
    if restored is not None and restored.id != order.product_id:
        restored_bundled = bundled_feature_codes(session, restored)
        if restored_bundled:
            customer = session.get(Customer, license.customer_id) if license.customer_id else None
            if customer is not None:
                grant_bundled_entitlements(
                    session,
                    license=license,
                    product=restored,
                    customer=customer,
                    bundled_codes=restored_bundled,
                )

    logger.warning(
        "订单 %s 退款：已把授权 %s 还原为升级前的状态（%s）",
        order.order_no,
        license.code_hint or license.id,
        snapshot.get("product_name") or snapshot.get("product_id"),
    )
    session.flush()
    return True


def _unique_activation_code(session: Session) -> str:
    for _ in range(32):
        candidate = new_activation_code()
        exists = session.scalars(select(License.id).where(License.activation_code == candidate)).first()
        if exists is None:
            return candidate
    raise RuntimeError("无法生成唯一激活码。")


def _is_activation_code_collision(session: Session, *, code: str, error: IntegrityError) -> bool:
    """这个 IntegrityError 是不是「激活码撞了唯一约束」。先认驱动文案，认不出就回查该码是否已存在。"""
    text = str(getattr(error, "orig", error)).upper()
    if "ACTIVATION_CODE" in text:
        return True
    return session.scalars(select(License.id).where(License.activation_code == code)).first() is not None


def insert_license_with_unique_code(session: Session, build, *, attempts: int = 8) -> License:
    """插入一行授权，激活码撞唯一约束就换一个码重试。"""
    for _ in range(attempts):
        code = _unique_activation_code(session)
        savepoint = session.begin_nested()
        try:
            license = build(code)
            session.add(license)
            session.flush()
        except IntegrityError as error:
            savepoint.rollback()
            if not _is_activation_code_collision(session, code=code, error=error):
                raise
            logger.warning("激活码 %s 撞上唯一约束，换一个码重试", activation_code_hint(code))
            continue
        else:
            if license.id is None:
                raise RuntimeError("授权插入后没有主键：build 必须把对象加进 session。")
            return license
    raise RuntimeError(f"连续 {attempts} 次生成的激活码都已被占用。")


def bundled_feature_codes(session: Session, product: Product) -> list[str]:
    """套餐 ``included_product_ids`` 展开出的功能码。"""
    included = [str(item) for item in json_list(product.included_product_ids_json)]
    if not included:
        return []
    own = {str(code) for code in json_list(product.feature_codes_json)}
    codes: list[str] = []
    for bundled in session.scalars(select(Product).where(Product.id.in_(included))):
        for code in json_list(bundled.feature_codes_json):
            text = str(code)
            if text and text not in own and text not in codes:
                codes.append(text)
    return codes


def _product_grants_features(
    session: Session, product: Product, *, bundled_codes: list[str] | None = None
) -> bool:
    """这个商品签出来的授权能不能拿到至少一个能力码（判据必须与 licensing/service.py 的 features_for 一致）。"""
    if json_list(product.feature_codes_json):
        return True
    if bundled_codes is not None:
        return bool(bundled_codes)
    return bool(bundled_feature_codes(session, product))


def product_grants_features(session: Session, product: Product) -> bool:
    """公开只读口径：该商品能否签发至少一个能力码（供手工开授权等旁路复用）。"""
    return _product_grants_features(session, product)


def _license_grants_features(session: Session, license: License) -> bool:
    """这张授权当前能不能开出至少一个能力码（与 licensing/service.features_for 同口径）。"""
    if not json_list(license.feature_codes_json) and license.product_id:
        product = session.get(Product, license.product_id)
        if product is not None and json_list(product.feature_codes_json):
            return True
    elif json_list(license.feature_codes_json):
        return True
    return (
        session.scalars(
            select(Entitlement.id).where(Entitlement.license_id == license.id).where(Entitlement.active.is_(True))
        ).first()
        is not None
    )


def _entitlement_for(session: Session, license_id: str, feature_code: str) -> Entitlement | None:
    """读该授权上某个功能码的权益（``None`` 表示还没有）。"""
    return session.scalars(
        select(Entitlement).where(Entitlement.license_id == license_id).where(Entitlement.feature_code == feature_code)
    ).first()


def _merge_entitlement_window(
    entry: Entitlement, *, starts_at: datetime, expires_at: datetime | None
) -> tuple[datetime, datetime | None]:
    """把本次发放的窗口并进既有权益窗口，返回合并后的 (starts_at, expires_at)。

    规则：永久不被限时降级；限时叠加从既有到期时间往后顺延。
    """
    existing_starts = entry.starts_at or starts_at
    existing_expires = entry.expires_at
    if expires_at is None:
        return min(existing_starts, starts_at), None
    if existing_expires is None:
        return existing_starts, None
    duration = max(expires_at - starts_at, timedelta(0))
    base = max(existing_expires, starts_at)
    return min(existing_starts, starts_at), base + duration


def _apply_grant(
    entry: Entitlement,
    *,
    product: Product,
    starts_at: datetime,
    expires_at: datetime | None,
    source_order_id: str | None = None,
) -> None:
    merged_start, merged_expires = _merge_entitlement_window(entry, starts_at=starts_at, expires_at=expires_at)
    entry.active = True
    entry.product_id = product.id
    entry.product_name = product.name
    entry.product_type = product.product_type
    entry.starts_at = merged_start
    entry.expires_at = merged_expires
    if source_order_id is not None:
        entry.source_order_id = source_order_id


def _upsert_entitlements(
    session: Session,
    *,
    customer: Customer,
    license: License,
    product: Product,
    feature_codes: list[str],
    starts_at: datetime,
    expires_at: datetime | None,
    source_order_id: str | None = None,
) -> int:
    """批量确保多个功能码的权益存在（一次预取已有行，避免逐码 SELECT）；返回新建条数。"""
    codes = list(dict.fromkeys(str(code) for code in feature_codes if str(code)))
    if not codes:
        return 0
    existing = {
        entry.feature_code: entry
        for entry in session.scalars(
            select(Entitlement).where(
                Entitlement.license_id == license.id,
                Entitlement.feature_code.in_(codes),
            )
        ).all()
    }
    created = 0
    for feature_code in codes:
        entry = existing.get(feature_code)
        if entry is not None:
            _apply_grant(
                entry,
                product=product,
                starts_at=starts_at,
                expires_at=expires_at,
                source_order_id=source_order_id,
            )
            continue
        entry = Entitlement(
            customer_id=customer.id,
            license_id=license.id,
            product_id=product.id,
            product_name=product.name,
            product_type=product.product_type,
            feature_code=feature_code,
            source_order_id=source_order_id,
            active=True,
            starts_at=starts_at,
            expires_at=expires_at,
        )
        try:
            with session.no_autoflush, session.begin_nested():
                session.add(entry)
                session.flush()
        except IntegrityError:
            if entry in session:
                session.expunge(entry)
            entry = _entitlement_for(session, license.id, feature_code)
            if entry is None:
                raise
            _apply_grant(entry, product=product, starts_at=starts_at, expires_at=expires_at, source_order_id=source_order_id)
            existing[feature_code] = entry
            continue
        existing[feature_code] = entry
        created += 1
    if created:
        session.flush()
    return created


def grant_bundled_entitlements(
    session: Session,
    *,
    license: License,
    product: Product,
    customer: Customer,
    now: datetime | None = None,
    bundled_codes: list[str] | None = None,
) -> int:
    """把套餐包含商品的功能码写成该授权上的权益，返回新增条数。"""
    moment = now or utcnow()
    codes = list(bundled_codes) if bundled_codes is not None else list(bundled_feature_codes(session, product))
    return _upsert_entitlements(
        session,
        customer=customer,
        license=license,
        product=product,
        feature_codes=codes,
        starts_at=moment,
        expires_at=license.access_expires_at,
    )


def upgrade_license_in_place(
    session: Session,
    *,
    order: Order,
    product: Product,
    license: License,
    customer: Customer,
    now: datetime | None = None,
    bundled_codes: list[str] | None = None,
) -> License:
    """把一张授权就地升级为订单上的商品。

    有时限 → 有时限：在剩余有效期之上叠加新商品天数，不丢已付天数。
    有时限 / 任意 → 永久（validity_days 为空或 0）：清空 access_expires_at。
    """
    moment = now or utcnow()
    validity_days = product.validity_days
    resolved_bundled = (
        list(bundled_codes) if bundled_codes is not None else bundled_feature_codes(session, product)
    )
    _capture_license_state(session, order, license)
    previous_type = str(license.product_type or "").strip().lower()
    previous_codes = {str(code) for code in json_list(license.feature_codes_json)}
    license.product_id = product.id
    license.product_name = product.name
    license.product_type = product.product_type
    license.price_cents = int(order.amount_cents or 0)
    license.validity_days = validity_days
    license.access_started_at = license.access_started_at or moment
    if validity_days:
        base = (
            license.access_expires_at
            if license.access_expires_at and license.access_expires_at > moment
            else moment
        )
        license.access_expires_at = base + timedelta(days=int(validity_days))
    else:
        license.access_expires_at = None
    if (license.issuance_source or "") == "manual":
        license.issuance_source = "payment_automatic"
    # 功能码快照必须跟着新商品走：features_for 只在快照为空时才回填，升级后不重写快照用户拿不到新商品自带的能力码。
    license.feature_codes_json = list_json(json_list(product.feature_codes_json))
    order.license_id = license.id
    grant_bundled_entitlements(
        session,
        license=license,
        product=product,
        customer=customer,
        now=moment,
        bundled_codes=resolved_bundled,
    )
    new_codes = {str(code) for code in json_list(product.feature_codes_json)}
    new_codes.update(resolved_bundled)
    stale = previous_codes - new_codes
    if stale:
        for entry in session.scalars(
            select(Entitlement).where(
                Entitlement.license_id == license.id,
                Entitlement.feature_code.in_(stale),
            )
        ):
            entry.active = False
    if previous_type in {"trial", "试用"} and order.account_id:
        account = session.get(Account, order.account_id)
        if account is not None and account.trial_used_at is None:
            account.trial_used_at = moment
    session.flush()
    return license


def create_license_for_order(
    session: Session,
    *,
    order: Order,
    product: Product,
    customer: Customer,
    now: datetime | None = None,
    bundled_codes: list[str] | None = None,
) -> License:
    moment = now or utcnow()
    validity_days = product.validity_days

    def build(code: str) -> License:
        return License(
            activation_code=code,
            code_hint=activation_code_hint(code),
            customer_id=customer.id,
            account_id=order.account_id,
            product_id=product.id,
            order_id=order.id,
            product_name=product.name,
            product_type=product.product_type,
            feature_codes_json=list_json(json_list(product.feature_codes_json)),
            price_cents=order.amount_cents,
            validity_days=validity_days,
            issuance_source="manual" if product.fulfillment_mode == "manual" else "payment_automatic",
            active=True,
            issued_at=moment,
            access_started_at=moment,
            access_expires_at=(moment + timedelta(days=int(validity_days)) if validity_days else None),
        )

    license = insert_license_with_unique_code(session, build)
    order.license_id = license.id
    grant_bundled_entitlements(
        session,
        license=license,
        product=product,
        customer=customer,
        now=moment,
        bundled_codes=bundled_codes,
    )
    kind = str(product.product_type or "").strip().lower()
    if kind in {"trial", "试用"} and order.account_id:
        account = session.get(Account, order.account_id)
        if account is not None and account.trial_used_at is None:
            account.trial_used_at = moment
    return license


def apply_addon_to_license(
    session: Session,
    *,
    order: Order,
    product: Product,
    license: License,
    customer: Customer,
    now: datetime | None = None,
    bundled_codes: list[str] | None = None,
) -> int:
    """把增量包的功能码写成该授权上的权益，返回新增/更新的权益条数。"""
    moment = now or utcnow()
    validity_days = product.validity_days
    expires_at = moment + timedelta(days=int(validity_days)) if validity_days else None
    created = 0
    _capture_license_state(session, order, license)
    own_codes = [str(code) for code in json_list(product.feature_codes_json)]
    resolved_bundled = (
        list(bundled_codes) if bundled_codes is not None else bundled_feature_codes(session, product)
    )
    codes = own_codes + [code for code in resolved_bundled if code not in own_codes]
    _upsert_entitlements(
        session,
        customer=customer,
        license=license,
        product=product,
        feature_codes=codes,
        starts_at=moment,
        expires_at=expires_at,
        source_order_id=order.id,
    )
    created += len(dict.fromkeys(codes))
    if validity_days and license.access_expires_at is not None:
        license.access_expires_at = license.access_expires_at + timedelta(days=int(validity_days))
    license.access_started_at = license.access_started_at or moment
    order.license_id = license.id
    session.flush()
    return created


def release_reserved_stock(session: Session, product: Product | None, quantity: int = 1) -> None:
    if product is None:
        return
    amount = max(0, int(quantity))
    if not amount:
        return
    result = session.execute(
        update(Product)
        .where(Product.id == product.id)
        .where(func.coalesce(Product.reserved_stock, 0) >= amount)
        .values(reserved_stock=Product.reserved_stock - amount)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
        clamped = session.execute(
            update(Product)
            .where(Product.id == product.id)
            .where(func.coalesce(Product.reserved_stock, 0) != 0)
            .values(reserved_stock=0)
            .execution_options(synchronize_session=False)
        )
        if clamped.rowcount:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
            logger.warning("商品 %s 的预留已被归还过，已夹到 0（请核对订单状态）", product.id)
    session.expire(product, ["reserved_stock"])
    session.flush()


def reserve_stock(session: Session, product: Product, quantity: int = 1) -> bool:
    """占用预留。返回是否成功（库存不足时返回 False 且不做任何改动）。"""
    amount = max(0, int(quantity))
    if not amount:
        return True
    statement = (
        update(Product)
        .where(Product.id == product.id)
        .values(reserved_stock=func.coalesce(Product.reserved_stock, 0) + amount)
        .execution_options(synchronize_session=False)
    )
    statement = statement.where(
        or_(
            Product.stock_quantity.is_(None),
            func.coalesce(Product.stock_quantity, 0) - func.coalesce(Product.reserved_stock, 0) >= amount,
        )
    )
    result = session.execute(statement)
    session.expire(product, ["reserved_stock"])
    session.flush()
    return result.rowcount > 0  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性


def consume_stock(session: Session, product: Product | None, quantity: int = 1) -> None:
    """把已卖出的数量从 ``stock_quantity`` 里真正扣掉。"""
    if product is None or product.stock_quantity is None:
        return
    amount = max(0, int(quantity))
    if not amount:
        return
    result = session.execute(
        update(Product)
        .where(Product.id == product.id)
        .where(Product.stock_quantity >= amount)
        .values(stock_quantity=Product.stock_quantity - amount)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
        session.execute(
            update(Product)
            .where(Product.id == product.id)
            .where(Product.stock_quantity != 0)
            .values(stock_quantity=0)
            .execution_options(synchronize_session=False)
        )
        logger.warning(
            "商品 %s 库存不足，已按 0 计（说明存在超卖，请核对订单与预留）",
            product.id,
        )
    session.expire(product, ["stock_quantity"])
    session.flush()


RESERVING_STATUSES = RESERVING_STATUS_FROM_ORDER


def release_order_reservation(session: Session, *, order: Order, product: Product | None, quantity: int = 1) -> bool:
    """归还这一单占用的预留，并在订单上打上「已归还」的标记。返回本次是否真的归还。"""
    if order.stock_reservation_released_at is not None:
        return False
    claim = session.execute(
        update(Order)
        .where(Order.id == order.id)
        .where(Order.stock_reservation_released_at.is_(None))
        .values(stock_reservation_released_at=utcnow())
        .execution_options(synchronize_session=False)
    )
    if claim.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
        return False
    release_reserved_stock(session, product, quantity)
    session.expire(order, ["stock_reservation_released_at"])
    session.flush()
    return True


def release_order_effects(session: Session, *, order: Order, product: Product | None) -> None:
    """归还这一单占用的库存预占与优惠码名额。"""
    release_order_reservation(session, order=order, product=product)
    coupons.release_coupon(session, order)


def close_pending_order(
    session: Session,
    *,
    order: Order,
    product: Product | None,
    status: str = "cancelled",
    moment: datetime | None = None,
) -> bool:
    """把**待支付**订单原子地推入终态，并释放它的库存预留与优惠码名额。"""
    claimed = session.execute(
        update(Order)
        .where(Order.id == order.id)
        .where(Order.status == "pending")
        .values(status=status, cancelled_at=moment or utcnow())
        .execution_options(synchronize_session=False)
    )
    if claimed.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
        return False
    release_order_effects(session, order=order, product=product)
    return True


def close_pending_after_channel_close(session: Session, *, order: Order) -> bool:
    """渠道已明确关单时，把本地待支付订单推进终态并记下 ``channel_closed_at``。

    不这么做的话订单会一直停在 pending：库存预留与优惠码名额继续被占着，直到本地
    TTL 或巡检才回收。
    """
    product = session.get(Product, order.product_id) if order.product_id else None
    closed = close_pending_order(session, order=order, product=product, status="expired")
    if not closed:
        return False
    session.execute(
        update(Order)
        .where(Order.id == order.id)
        .values(channel_closed_at=utcnow())
        .execution_options(synchronize_session=False)
    )
    session.flush()
    logger.warning("渠道已关单，本地订单同步过期 order=%s", order.order_no)
    return True


def recompute_reserved_stock(session: Session) -> dict[str, int]:
    """按订单表重算每个商品的 ``reserved_stock``，返回「商品 id → 修正量」。"""
    reserved = (
        select(
            Order.product_id.label("product_id"),
            func.count(Order.id).label("reserved"),
        )
        .where(Order.status.in_(RESERVING_STATUSES))
        .where(Order.stock_reservation_released_at.is_(None))
        .group_by(Order.product_id)
        .subquery()
    )
    changes: dict[str, int] = {}
    rows = session.execute(
        select(Product, func.coalesce(reserved.c.reserved, 0))
        .select_from(Product)
        .outerjoin(reserved, reserved.c.product_id == Product.id)
        .where(func.coalesce(Product.reserved_stock, 0) != func.coalesce(reserved.c.reserved, 0))
    ).all()
    for product, expected in rows:
        current = int(product.reserved_stock or 0)
        target = int(expected or 0)
        product.reserved_stock = target
        changes[product.id] = target - current
    session.flush()
    return changes


def _claim_order_for_fulfillment(session: Session, order: Order, moment: datetime) -> dict | None:
    """CAS 认领履约权；已履约返回短路结果，竞争失败返回已履约结果。"""
    if order.status == "fulfilled" or order.fulfilled_at is not None:
        return {"alreadyFulfilled": True, "licenseId": order.license_id}
    if order.status == "refunded":
        raise RuntimeError(f"订单 {order.order_no} 已退款，不能重新履约。")
    claimed = session.execute(
        update(Order)
        .where(Order.id == order.id)
        .where(Order.fulfilled_at.is_(None))
        .where(Order.status != "refunded")
        .values(fulfilled_at=moment)
        .execution_options(synchronize_session=False)
    )
    if claimed.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]  # SQLAlchemy CursorResult.rowcount 动态属性
        session.refresh(order)
        if order.status == "refunded":
            raise RuntimeError(f"订单 {order.order_no} 已退款，不能重新履约。")
        return {"alreadyFulfilled": True, "licenseId": order.license_id}
    session.refresh(order)
    return None


def _apply_license_action(
    session: Session,
    *,
    order: Order,
    product: Product,
    customer: Customer,
    moment: datetime,
    bundled_codes: list[str] | None = None,
) -> None:
    if order.license_action == "patch":
        license = session.get(License, order.target_license_id) if order.target_license_id else None
        if license is None:
            raise RuntimeError(f"订单 {order.order_no} 缺少可追加的目标授权。")
        if not license.active:
            raise RuntimeError(f"订单 {order.order_no} 的目标授权已作废，不能追加权益。")
        apply_addon_to_license(
            session,
            order=order,
            product=product,
            license=license,
            customer=customer,
            now=moment,
            bundled_codes=bundled_codes,
        )
    elif order.license_action == "upgrade":
        license = session.get(License, order.target_license_id) if order.target_license_id else None
        if license is None:
            raise RuntimeError(f"订单 {order.order_no} 缺少可升级的目标授权。")
        if not license.active:
            raise RuntimeError(f"订单 {order.order_no} 的目标授权已作废，不能升级。")
        upgrade_license_in_place(
            session,
            order=order,
            product=product,
            license=license,
            customer=customer,
            now=moment,
            bundled_codes=bundled_codes,
        )
    else:
        create_license_for_order(
            session,
            order=order,
            product=product,
            customer=customer,
            now=moment,
            bundled_codes=bundled_codes,
        )


def _grant_referral_reward(session: Session, order: Order, setting: StoreSetting) -> int:
    rate = order.referral_rate_percent
    if rate is None:
        rate = float(setting.referral_rate_percent or 0.0)
    try:
        with session.begin_nested():
            return referrals.grant_order_reward(
                session,
                order=order,
                rate_percent=float(rate or 0.0),
                enabled=bool(setting.referral_enabled),
            )
    except Exception as error:
        incidents.note("referral.reward", order_no=order.order_no, error=error)
        logger.exception("邀请奖励发放失败（不影响已签发的授权）order=%s", order.order_no)
        return 0


def fulfill_order(
    session: Session,
    *,
    order: Order,
    setting: StoreSetting,
    now: datetime | None = None,
) -> dict:
    """履约。幂等：已履约的订单直接返回。"""
    moment = now or utcnow()
    product = session.get(Product, order.product_id) if order.product_id else None
    if product is None:
        raise RuntimeError(f"订单 {order.order_no} 对应的商品不存在。")

    remaining_paid = max(0, int(order.amount_cents or 0) - int(order.refund_amount_cents or 0))
    payable = max(0, int(product.price_cents or 0) - int(order.discount_cents or 0))
    if order.refund_amount_cents and remaining_paid < payable:
        raise RuntimeError(
            f"订单 {order.order_no} 剩余实付不足以覆盖商品价格，不能继续履约。"
        )

    early = _claim_order_for_fulfillment(session, order, moment)
    if early is not None:
        return early

    customer = session.get(Customer, order.customer_id) if order.customer_id else None
    if customer is None:
        raise RuntimeError(f"订单 {order.order_no} 对应的客户不存在。")

    needs_features = order.license_action in {"issue", "patch", "upgrade"}
    # 履约上下文内只解析一次套餐附带功能码，供校验与发放路径复用，避免同一订单重复查询与 JSON 解析。
    bundled_codes = bundled_feature_codes(session, product) if needs_features else []
    if needs_features and not _product_grants_features(session, product, bundled_codes=bundled_codes):
        raise RuntimeError(
            f"商品「{product.name}」没有配置任何功能码，履约后无法开通任何能力。"
            "请先在后台给商品勾选功能码（或把它下架）后再履约。"
        )

    _apply_license_action(
        session,
        order=order,
        product=product,
        customer=customer,
        moment=moment,
        bundled_codes=bundled_codes,
    )

    if order.license_action in {"issue", "patch", "upgrade"}:
        session.flush()
        fulfilled_license = session.get(License, order.license_id) if order.license_id else None
        if fulfilled_license is not None and not _license_grants_features(session, fulfilled_license):
            raise RuntimeError(f"订单 {order.order_no} 履约后未产生任何可用能力，请检查商品与包含商品的功能码配置。")

    order.status = "fulfilled"
    order.fulfilled_at = moment
    if order.stock_reservation_released_at is None:
        release_order_reservation(session, order=order, product=product, quantity=1)
    consume_stock(session, product, 1)

    reward = _grant_referral_reward(session, order, setting)
    session.flush()

    logger.info(
        "订单已履约 order=%s type=%s license=%s reward=%s",
        order.order_no,
        order.order_type,
        order.license_id,
        reward,
    )
    return {
        "alreadyFulfilled": False,
        "licenseId": order.license_id,
        "referralRewardPointsCenti": reward,
    }
