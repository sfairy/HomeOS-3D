"""运营后台的 bindings 资源组。
"""
from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException, Request, status
from sqlalchemy import or_, select

from ...core.clock import iso_z, utcnow
from ...core.deps import AdminAccount, DbSession
from ...core.models import (
    DeviceBinding,
    DeviceReleaseEvent,
    License,
)
from ...core.schemas import (
    AdminOrderActionRequest,
)

logger = logging.getLogger("src.admin")


from .admin_deps import (
    _admin_actor,
    _audit,
    _count_rows,
    _page_bounds,
)

router = APIRouter()

router_extra = APIRouter()


@router.get("/bindings")
def admin_list_bindings(
    session: DbSession,
    _admin: AdminAccount,
    active_only: bool = False,
    keyword: str | None = None,
    limit: int = 200,
    offset: int = 0,
) -> dict:
    """设备绑定列表（分页 + 筛选）。
    """
    base = select(DeviceBinding)
    if active_only:
        base = base.where(DeviceBinding.live_clause())
    if keyword:
        like = f"%{keyword.strip()}%"
        hinted_license_ids = select(License.id).where(
            or_(License.activation_code.like(like), License.code_hint.like(like))
        )
        base = base.where(
            or_(
                DeviceBinding.instance_id.like(like),
                DeviceBinding.client_version.like(like),
                DeviceBinding.account_name.like(like),
                DeviceBinding.last_ip.like(like),
                DeviceBinding.license_id.in_(hinted_license_ids),
            )
        )

    size, skip = _page_bounds(limit, offset)
    total = _count_rows(session, base)
    rows = list(
        session.scalars(
            base.order_by(DeviceBinding.updated_at.desc()).limit(size).offset(skip)
        )
    )
    license_ids = {row.license_id for row in rows}
    hints = {
        license.id: license.code_hint
        for license in session.scalars(select(License).where(License.id.in_(license_ids or {""})))
    }
    items = [
        {
            "bindingId": binding.id,
            "licenseId": binding.license_id,
            "activationCodeHint": hints.get(binding.license_id),
            "instanceId": binding.instance_id,
            "clientVersion": binding.client_version,
            "accountName": binding.account_name,
            "lastIp": binding.last_ip,
            "bound": bool(binding.is_live),
            "activatedAt": iso_z(binding.activated_at),
            "lastHeartbeatAt": iso_z(binding.last_heartbeat_at),
            "releasedAt": iso_z(binding.released_at),
        }
        for binding in rows
    ]
    return {"items": items, "total": total, "limit": size, "offset": skip}


@router.post("/bindings/{binding_id}/release")
def admin_release_binding(
    binding_id: str,
    payload: AdminOrderActionRequest,
    session: DbSession,
    admin: AdminAccount,
    request: Request,
) -> dict:
    binding = session.get(DeviceBinding, binding_id)
    if binding is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="设备绑定不存在。")
    if not binding.is_live:
        # 已经是未绑定状态：不再写第二条释放事件。device_release_events 决定解绑
        # 冷却窗口，重复写等于把冷却一直往后推。
        note = (payload.note or "").strip()
        _audit(
            session,
            _admin_actor(admin),
            "binding.release",
            binding.id,
            f"{note}｜已是未绑定状态，未重复记录解绑事件" if note else "已是未绑定状态，未重复记录解绑事件",
        )
        return {"bindingId": binding.id, "released": True, "alreadyReleased": True}
    license = session.get(License, binding.license_id)
    account_id = license.account_id if license is not None else None
    binding.active = False
    binding.released_at = utcnow()
    authority = getattr(request.app.state, "license_authority", None)
    if authority is not None:
        authority.revoke_binding_credentials(session, binding.id)
    session.add(
        DeviceReleaseEvent(
            license_id=binding.license_id,
            account_id=account_id,
            instance_id=binding.instance_id,
            source="admin",
        )
    )
    session.flush()
    _audit(session, _admin_actor(admin), "binding.release", binding.id, payload.note)
    return {"bindingId": binding.id, "released": True}


@router_extra.delete("/bindings/{binding_id}")
def admin_delete_binding(
    binding_id: str, session: DbSession, admin: AdminAccount, request: Request
) -> dict:
    """物理删除设备绑定记录；删的是「绑定着设备」的那行时先真正解绑。
    """
    binding = session.get(DeviceBinding, binding_id)
    if binding is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="绑定记录不存在。")
    license_id = binding.license_id
    instance_id = binding.instance_id
    released = bool(binding.is_live)
    if released:
        # 删行之前先把「这台设备被解绑了」这件事落库：删掉 live 行却只删行不写事件，
        # 解绑冷却不会开始，运营侧也查不到这次强制解绑（只有一条 audit 文字）。
        # 与 release 路径一致：先吊销该绑定签发的凭证，再写释放事件、删行。
        binding.active = False
        binding.released_at = utcnow()
        authority = getattr(request.app.state, "license_authority", None)
        if authority is not None:
            authority.revoke_binding_credentials(session, binding.id)
        license = session.get(License, binding.license_id)
        session.add(
            DeviceReleaseEvent(
                license_id=license_id,
                account_id=license.account_id if license is not None else None,
                instance_id=instance_id,
                source="admin",
            )
        )
    session.delete(binding)
    session.flush()
    detail = f"授权 {license_id} / 实例 {instance_id}"
    if released:
        detail = f"{detail}（删除前已强制解绑）"
    _audit(session, _admin_actor(admin), "binding.delete", binding_id, detail)
    return {"id": binding_id, "deleted": True, "licenseId": license_id, "released": released}
