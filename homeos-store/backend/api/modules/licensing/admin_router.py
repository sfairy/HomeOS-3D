"""运营后台的 licenses 资源组。
"""
from __future__ import annotations

import logging
from datetime import timedelta

from fastapi import APIRouter, HTTPException, Request, status
from sqlalchemy import func, or_, select

from ..catalog.queries import license_meta
from ..orders import fulfill
from ..settings import service as site_config
from ...bootstrap.deps import AdminAccount, DbSession, SettingsDep
from ...platform.contracts.schemas import (
    AdminLicenseRequest,
    AdminOrderActionRequest,
)
from ...platform.contracts.serializers import (
    json_list,
    license_payload,
    list_json,
)
from ...platform.database.models import (
    Account,
    Customer,
    DeviceBinding,
    License,
    Order,
)
from ...platform.runtime.clock import iso_z, utcnow
from ...platform.runtime.ids import activation_code_hint

logger = logging.getLogger("api.admin")


from ..admin.deps import (
    _admin_actor,
    _audit,
    _cooldown,
    _count_rows,
    _page_bounds,
    _product_or_404,
)

router = APIRouter()


@router.get("/licenses")
def admin_list_licenses(
    session: DbSession,
    settings: SettingsDep,
    _admin: AdminAccount,
    keyword: str | None = None,
    status_filter: str | None = None,
    expiring_days: int | None = None,
    account_id: str | None = None,
    limit: int = 200,
    offset: int = 0,
) -> dict:
    """激活码列表（分页 + 筛选）。
    """
    base = select(License)
    if keyword:
        like = f"%{keyword.strip()}%"
        base = base.where(
            or_(
                License.activation_code.like(like),
                License.code_hint.like(like),
                License.product_name.like(like),
                License.user_label.like(like),
            )
        )
    status_value = (status_filter or "").strip()
    if status_value == "active":
        base = base.where(License.active.is_(True))
    elif status_value == "inactive":
        base = base.where(License.active.is_(False))
    if account_id:
        base = base.where(License.account_id == account_id)
    if expiring_days is not None:
        moment = utcnow()
        base = base.where(
            License.access_expires_at.is_not(None),
            License.access_expires_at >= moment,
            License.access_expires_at <= moment + timedelta(days=max(1, int(expiring_days))),
        )

    size, skip = _page_bounds(limit, offset)
    total = _count_rows(session, base)
    rows = list(session.scalars(base.order_by(License.created_at.desc()).limit(size).offset(skip)))
    meta = license_meta(session, rows)
    setting = site_config.get_setting(session)
    return {
        "items": [
            license_payload(
                license,
                customer=meta.get(license.id, {}).get("customer"),
                binding=meta.get(license.id, {}).get("binding"),
                cooldown_seconds=_cooldown(setting, settings),
                last_released_at=meta.get(license.id, {}).get("last_released_at"),
            )
            for license in rows
        ],
        "total": total,
        "limit": size,
        "offset": skip,
    }


@router.post("/licenses")
def admin_issue_license(
    payload: AdminLicenseRequest, session: DbSession, admin: AdminAccount
) -> dict:
    product = _product_or_404(session, payload.product_id)
    email = payload.email.strip().lower()
    account = session.scalars(select(Account).where(Account.email == email)).first()
    if account is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="该邮箱尚未注册账号。")
    customer = session.scalars(
        select(Customer).where(Customer.account_id == account.id)
    ).first()
    if customer is None:
        customer = Customer(account_id=account.id, email=email, name=email)
        session.add(customer)
        session.flush()

    moment = utcnow()
    validity_days = payload.validity_days if payload.validity_days is not None else product.validity_days

    # 手工开授权也要校验商品是否配置了功能码：``features_for`` 是 fail-closed 的，没有功能码的商品发出去的码永远激活失败（客户拿着一张用不了的码）。
    if not fulfill.product_grants_features(session, product):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="该商品没有配置任何功能码，签发的授权将无法激活；请先到商品设置里补齐功能码或包含的商品。",
        )

    def build(code: str) -> License:
        return License(
            activation_code=code,
            code_hint=activation_code_hint(code),
            customer_id=customer.id,
            account_id=account.id,
            product_id=product.id,
            product_name=product.name,
            product_type=product.product_type,
            feature_codes_json=list_json(json_list(product.feature_codes_json)),
            price_cents=product.price_cents,
            validity_days=validity_days,
            issuance_source="manual",
            active=True,
            issued_at=moment,
            access_started_at=moment,
            access_expires_at=(
                moment + timedelta(days=int(validity_days)) if validity_days else None
            ),
        )

    license = fulfill.insert_license_with_unique_code(session, build)
    fulfill.grant_bundled_entitlements(
        session, license=license, product=product, customer=customer, now=moment
    )
    if str(product.product_type or "").strip().lower() in {"trial", "试用"} and account.trial_used_at is None:
        account.trial_used_at = moment
    _audit(
        session,
        _admin_actor(admin),
        "license.issue",
        license.id,
        f"{license.code_hint}（人工签发）",
    )
    return {
        "activationCodeId": license.id,
        "activationCode": license.activation_code,
        "email": email,
        "productName": license.product_name,
        "accessExpiresAt": iso_z(license.access_expires_at),
        "validityDays": validity_days,
    }


@router.post("/licenses/{license_id}/deactivate")
def admin_deactivate_license(
    license_id: str,
    payload: AdminOrderActionRequest,
    session: DbSession,
    admin: AdminAccount,
    request: Request,
) -> dict:
    license = session.get(License, license_id)
    if license is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="授权不存在。")
    license.active = False
    license.revoked_at = utcnow()
    authority = getattr(request.app.state, "license_authority", None)
    for binding in session.scalars(
        select(DeviceBinding).where(DeviceBinding.license_id == license.id)
    ):
        binding.active = False
        binding.released_at = utcnow()
        if authority is not None:
            authority.revoke_binding_credentials(session, binding.id)
    session.flush()
    _audit(session, _admin_actor(admin), "license.deactivate", license.id, payload.note)
    return {"activationCodeId": license.id, "active": False}


@router.post("/licenses/{license_id}/activate")
def admin_activate_license(license_id: str, session: DbSession, admin: AdminAccount) -> dict:
    license = session.get(License, license_id)
    if license is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="授权不存在。")
    refunded_order = None
    if license.order_id:
        origin = session.get(Order, license.order_id)
        if origin is not None and origin.status == "refunded":
            refunded_order = origin
    if refunded_order is None:
        refunded_order = session.scalars(
            select(Order).where(Order.license_id == license.id, Order.status == "refunded").limit(1)
        ).first()
    if refunded_order is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="已退款的授权不能直接重新启用，请重新签发。",
        )
    license.active = True
    license.revoked_at = None
    session.flush()
    _audit(session, _admin_actor(admin), "license.activate", license.id)
    return {"activationCodeId": license.id, "active": True}


@router.post("/licenses/{license_id}/email")
def admin_resend_license_email(
    license_id: str,
    request: Request,
    session: DbSession,
    admin: AdminAccount,
) -> dict:
    license = session.get(License, license_id)
    if license is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="授权不存在。")
    order = session.scalars(
        select(Order).where(Order.license_id == license.id).order_by(Order.created_at.desc())
    ).first()
    if order is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="找不到这张授权对应的订单，无法发信。手工签发的授权请复制激活码发给买家。",
        )
    from ..orders import delivery

    result = delivery.notify_license_issued(request.app.state.database, order_id=order.id, force=True)
    _audit(session, _admin_actor(admin), "license.resend_email", license.id, str(result.get("reason") or "sent"))
    return {"activationCodeId": license.id, **result}


@router.delete("/licenses/{license_id}")
def admin_delete_license(license_id: str, session: DbSession, admin: AdminAccount) -> dict:
    """彻底删除一条授权（含级联的权益、绑定、租约与会话）。

    仍被订单引用的授权拒绝删除：orders.license_id 是 SET NULL，硬删之后
    _revoke_order_entitlements 再也找不到这张授权，退款会静默地不撤销权益。
    """
    license = session.get(License, license_id)
    if license is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="授权不存在。")

    if license.active:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="请先停用该授权，确认无设备在用后再删除。",
        )

    active_binding = session.scalars(
        select(DeviceBinding).where(
            DeviceBinding.license_id == license.id, DeviceBinding.live_clause()
        )
    ).first()
    if active_binding is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="该授权仍有活跃设备绑定，请先强制解绑。",
        )

    referencing_order = session.scalars(
        select(Order.id).where(Order.license_id == license.id).limit(1)
    ).first()
    if referencing_order is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="该授权已被订单引用，删除后这些订单的退款将无法再撤销权益；请改为停用。",
        )

    code_hint = license.code_hint
    binding_count = int(
        session.execute(
            select(func.count(DeviceBinding.id)).where(DeviceBinding.license_id == license.id)
        ).scalar_one()
        or 0
    )
    session.delete(license)
    session.flush()
    _audit(
        session,
        _admin_actor(admin),
        "license.delete",
        license_id,
        f"{code_hint}（连带清理 {binding_count} 条绑定记录）",
    )
    return {"activationCodeId": license_id, "deleted": True, "bindings": binding_count}


