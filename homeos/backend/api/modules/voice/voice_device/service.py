"""智能音箱配对授权（对齐参考 ``voice-device.service.js``）。

三条规则决定了这里的实现形状：

1. **凭据只落哈希**。配对码 / 设备凭证 / 访问令牌三把串都只存 sha256：库被读走也换不出
   可用凭据。参考实现同样如此，这不是本项目自创的收紧。
2. **配对码一次性**。消费用条件更新（``UPDATE … WHERE pairingHash = ? AND revokedAt IS NULL``），
   受影响行数不是 1 就拒绝 —— 两个音箱同时用同一码时只有一个能成功。
3. **同设备只留最新授权**。配对成功后吊销同 ``(gatewayId, deviceId)`` 的旧行：音箱重装会换
   新凭证，旧凭证不能继续可用。

时间口径与参考一致：配对码 10 分钟、访问令牌 15 分钟；设备凭证长期有效，直到被吊销或
音箱重新配对。
"""

from __future__ import annotations

import hashlib
import json
import logging
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, func, select, update

from shared_py.runtime.clock import naive_utc_now

from ...auth.user_aliases import parse_user_aliases
from ....platform.database.models import User, VoiceDeviceGrant
from ....platform.security.auth_context import resolve_restrictions

logger = logging.getLogger("homeos.voice_device")

#: 配对码有效期（10 分钟）。
PAIRING_TTL = timedelta(minutes=10)
#: 访问令牌有效期（15 分钟）。
ACCESS_TTL = timedelta(minutes=15)
#: 配对码 / 设备凭证 / 访问令牌的明文长度（``token_urlsafe(24)`` = 32 字符）。
SECRET_LENGTH = 32
#: ``gatewayId`` / ``deviceId`` 允许的字符（挡住带路径分隔符的注入式取值）。
_ID_CHARS = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
_ID_MAX = 96


class VoiceDeviceError(Exception):
    """带 HTTP 语义的业务错误（``status`` 由 API 层映射成响应码）。"""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


def utc_now() -> datetime:
    """UTC naive：与库里的 ``DateTime`` 列（无时区）同一口径。"""
    return naive_utc_now()


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _secret() -> str:
    # ``token_urlsafe(24)`` 恰好 32 个 URL 安全字符；长度是配对校验的一部分。
    return secrets.token_urlsafe(24)


def _valid_id(value: Any) -> bool:
    text = str(value or "")
    return 0 < len(text) <= _ID_MAX and set(text) <= _ID_CHARS


def parse_notify_member_ids(raw: Any) -> list[str]:
    """解析 ``notifyMemberIds`` 列：只保留非空字符串并去重（保序）。"""
    if not raw:
        return []
    parsed: Any = raw
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError):  # fmt: skip
            logger.debug("notifyMemberIds 不是合法 JSON，按空处理: %r", raw)
            return []
    if not isinstance(parsed, list):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in parsed:
        text = str(item).strip() if isinstance(item, str) else ""
        if text and text not in seen:
            seen.add(text)
            out.append(text)
    return out


def display_name_of(user: User) -> str:
    """展示名：优先 ``displayName``，空时回退 ``username``。"""
    return str(getattr(user, "display_name", None) or user.username or "").strip()


class VoiceDeviceService:
    """音箱配对授权服务。

    ``session_factory`` 由装配层注入（与其它域一致）；每个方法自开一次短会话，不与
    请求级会话共享 —— 配对发生在音箱侧，没有登录 Cookie，不能依赖请求上下文。
    """

    def __init__(self, session_factory: Any) -> None:
        self._session_factory = session_factory

    # ── 配对码
    def create_pairing(self, member_id: str | None = None) -> dict[str, Any]:
        """生成一次性配对码（10 分钟）。未指定成员时落到最早启用的普通成员。"""
        code = _secret()
        now = utc_now()
        expires = now + PAIRING_TTL
        with self._session_factory() as session:
            member = self._resolve_member(session, member_id)
            # 过期未消费的配对码**整行删除**，不要只把 pairingHash 置 NULL。置 NULL 看着更"温和"，实际会留下一堆永远无法再被使用的死行：既没有凭证（不在设备列表里）、也没有配对码（不可能被消费），只是把表撑大；而且它们和「设备已吊销」在数据上无从区分，排查时会误导。
            session.execute(
                delete(VoiceDeviceGrant).where(
                    VoiceDeviceGrant.pairing_hash.is_not(None),
                    VoiceDeviceGrant.credential_hash.is_(None),
                    VoiceDeviceGrant.pairing_expires < now,
                )
            )
            grant = VoiceDeviceGrant(
                member_id=member.id,
                pairing_hash=_hash(code),
                pairing_expires=expires,
                created_at=now,
            )
            session.add(grant)
            session.commit()
            return {"id": grant.id, "pairingCode": code, "expiresAt": _iso(expires)}

    def _resolve_member(self, session: Any, member_id: str | None) -> User:
        """解析要授权的账号：新配对必须落在启用中的普通成员（``MEMBER``）。

        既有绑定 ADMIN 的历史授权不受影响（列表 / 鉴权 / 续期继续放行），只是不再允许
        新配对默认或显式回退到管理员。
        """
        message = "请选择已启用的普通成员"
        if member_id:
            member = session.get(User, str(member_id))
            if (
                member is None
                or not bool(getattr(member, "is_active", True))
                or str(getattr(member, "role", "") or "").upper() != "MEMBER"
            ):
                raise VoiceDeviceError(message, 409)
            return member
        member = session.scalars(
            select(User)
            .where(
                User.is_active.is_(True),
                func.upper(User.role) == "MEMBER",
            )
            .order_by(User.created_at.asc())
            .limit(1)
        ).first()
        if member is None:
            raise VoiceDeviceError(message, 409)
        return member

    # ── 列表 / 授权开关
    def list_devices(self) -> list[dict[str, Any]]:
        """已配对（有设备凭证且未吊销）的音箱列表。"""
        with self._session_factory() as session:
            rows = session.scalars(
                select(VoiceDeviceGrant)
                .where(
                    VoiceDeviceGrant.credential_hash.is_not(None),
                    VoiceDeviceGrant.revoked_at.is_(None),
                )
                .order_by(VoiceDeviceGrant.created_at.desc())
            ).all()
            members = {
                row.id: row
                for row in session.scalars(select(User).where(User.id.in_([r.member_id for r in rows] or [""]))).all()
            }
            out: list[dict[str, Any]] = []
            for row in rows:
                member = members.get(row.member_id)
                out.append(
                    {
                        "id": row.id,
                        "memberId": row.member_id,
                        "memberName": display_name_of(member) if member is not None else "",
                        "voiceGatewayId": row.voice_gateway_id,
                        "voiceDeviceId": row.voice_device_id,
                        "allowVoiceWakeWordAdd": bool(row.allow_voice_wake_word_add),
                        "notifyMemberIds": parse_notify_member_ids(row.notify_member_ids),
                        "areaId": row.area_id,
                        "roomLabel": row.room_label,
                        "isSharedDevice": bool(row.is_shared_device),
                        "allowSpeakerIntercom": bool(row.allow_speaker_intercom),
                        "allowReceiveIntercom": (
                            True if row.allow_receive_intercom is None else bool(row.allow_receive_intercom)
                        ),
                        "quietHoursMuted": bool(row.quiet_hours_muted),
                        "lastUsedAt": _iso(row.last_used_at),
                        "revokedAt": _iso(row.revoked_at),
                        "createdAt": _iso(row.created_at),
                    }
                )
            return out

    def set_wake_word_permission(self, grant_id: str, allowed: Any) -> dict[str, Any]:
        if not isinstance(allowed, bool):
            raise VoiceDeviceError("权限设置必须是布尔值")
        with self._session_factory() as session:
            updated = session.execute(
                update(VoiceDeviceGrant)
                .where(
                    VoiceDeviceGrant.id == grant_id,
                    VoiceDeviceGrant.revoked_at.is_(None),
                    VoiceDeviceGrant.credential_hash.is_not(None),
                )
                .values(allow_voice_wake_word_add=allowed)
            )
            session.commit()
            if updated.rowcount != 1:
                raise VoiceDeviceError("未找到有效的音箱配对授权", 404)
        return {"allowVoiceWakeWordAdd": allowed}

    def set_notify_members(self, grant_id: str, member_ids: Any) -> dict[str, Any]:
        """设置「发到手机」未点名时的默认接收人。

        空数组合法（= 回退发言人本人）。非空时必须每个 id 都存在且启用 ——
        静默丢弃无效 id 会让用户以为已经配好了。
        """
        if not isinstance(member_ids, list) or any(
            not isinstance(item, str) or not item.strip() for item in member_ids
        ):
            raise VoiceDeviceError("默认推送成员名单必须是有效的成员 ID 列表")
        unique = list(dict.fromkeys(item.strip() for item in member_ids))
        with self._session_factory() as session:
            if unique:
                found = session.scalars(select(User.id).where(User.id.in_(unique), User.is_active.is_(True))).all()
                if len(found) != len(unique):
                    raise VoiceDeviceError("默认推送名单中包含无效或已停用的账号", 409)
            updated = session.execute(
                update(VoiceDeviceGrant)
                .where(
                    VoiceDeviceGrant.id == grant_id,
                    VoiceDeviceGrant.revoked_at.is_(None),
                    VoiceDeviceGrant.credential_hash.is_not(None),
                )
                .values(notify_member_ids=json.dumps(unique, ensure_ascii=False) if unique else None)
            )
            session.commit()
            if updated.rowcount != 1:
                raise VoiceDeviceError("未找到有效的音箱配对授权", 404)
        return {"notifyMemberIds": unique}

    def get_notify_member_ids(self, grant_id: str) -> list[str]:
        with self._session_factory() as session:
            row = session.scalars(
                select(VoiceDeviceGrant).where(
                    VoiceDeviceGrant.id == grant_id,
                    VoiceDeviceGrant.revoked_at.is_(None),
                )
            ).first()
            return parse_notify_member_ids(row.notify_member_ids) if row is not None else []

    def set_placement(self, grant_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        """设置音箱位置与共享归属：``areaId`` / ``roomLabel`` / ``isSharedDevice``。"""
        updates: dict[str, Any] = {}
        if "areaId" in payload:
            raw_area = payload.get("areaId")
            if raw_area is None:
                updates["area_id"] = None
            elif not isinstance(raw_area, str):
                raise VoiceDeviceError("区域 ID 无效")
            else:
                text = raw_area.strip()
                if len(text) > 96:
                    raise VoiceDeviceError("区域 ID 无效")
                updates["area_id"] = text or None
        if "roomLabel" in payload:
            raw_room = payload.get("roomLabel")
            if raw_room is None:
                updates["room_label"] = None
            elif not isinstance(raw_room, str):
                raise VoiceDeviceError("房间名称长度不能超过 32 个字符")
            else:
                text = raw_room.strip()
                if len(text) > 32:
                    raise VoiceDeviceError("房间名称长度不能超过 32 个字符")
                updates["room_label"] = text or None
        if "isSharedDevice" in payload:
            value = payload.get("isSharedDevice")
            if not isinstance(value, bool):
                raise VoiceDeviceError("共享音箱开关必须是布尔值")
            updates["is_shared_device"] = value
        if not updates:
            raise VoiceDeviceError("请至少提供一项位置配置")
        with self._session_factory() as session:
            updated = session.execute(
                update(VoiceDeviceGrant)
                .where(
                    VoiceDeviceGrant.id == grant_id,
                    VoiceDeviceGrant.revoked_at.is_(None),
                    VoiceDeviceGrant.credential_hash.is_not(None),
                )
                .values(**updates)
            )
            session.commit()
            if updated.rowcount != 1:
                raise VoiceDeviceError("未找到有效的音箱配对授权", 404)
            grant = session.get(VoiceDeviceGrant, grant_id)
            if grant is None:  # pragma: no cover - 刚更新成功
                raise VoiceDeviceError("未找到有效的音箱配对授权", 404)
            return {
                "areaId": grant.area_id,
                "roomLabel": grant.room_label,
                "isSharedDevice": bool(grant.is_shared_device),
            }

    def set_intercom_permissions(self, grant_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        """设置跨房传话权限：允许发起 / 允许接收 / 夜间勿扰静音。"""
        mapping = {
            "allowSpeakerIntercom": "allow_speaker_intercom",
            "allowReceiveIntercom": "allow_receive_intercom",
            "quietHoursMuted": "quiet_hours_muted",
        }
        updates: dict[str, Any] = {}
        for key, column in mapping.items():
            if key not in payload:
                continue
            value = payload.get(key)
            if not isinstance(value, bool):
                raise VoiceDeviceError("权限设置必须是布尔值")
            updates[column] = value
        if not updates:
            raise VoiceDeviceError("请至少提供一项传话权限配置")
        with self._session_factory() as session:
            updated = session.execute(
                update(VoiceDeviceGrant)
                .where(
                    VoiceDeviceGrant.id == grant_id,
                    VoiceDeviceGrant.revoked_at.is_(None),
                    VoiceDeviceGrant.credential_hash.is_not(None),
                )
                .values(**updates)
            )
            session.commit()
            if updated.rowcount != 1:
                raise VoiceDeviceError("未找到有效的音箱配对授权", 404)
            grant = session.get(VoiceDeviceGrant, grant_id)
            if grant is None:  # pragma: no cover - 刚更新成功
                raise VoiceDeviceError("未找到有效的音箱配对授权", 404)
            return {
                "allowSpeakerIntercom": bool(grant.allow_speaker_intercom),
                "allowReceiveIntercom": (
                    True if grant.allow_receive_intercom is None else bool(grant.allow_receive_intercom)
                ),
                "quietHoursMuted": bool(grant.quiet_hours_muted),
            }

    @staticmethod
    def _grant_fields(grant: VoiceDeviceGrant) -> dict[str, Any]:
        return {
            "id": grant.id,
            "memberId": grant.member_id,
            "voiceGatewayId": grant.voice_gateway_id,
            "voiceDeviceId": grant.voice_device_id,
            "areaId": grant.area_id,
            "roomLabel": grant.room_label,
            "isSharedDevice": bool(grant.is_shared_device),
            "notifyMemberIds": parse_notify_member_ids(grant.notify_member_ids),
            "allowSpeakerIntercom": bool(grant.allow_speaker_intercom),
            "allowReceiveIntercom": (
                True if grant.allow_receive_intercom is None else bool(grant.allow_receive_intercom)
            ),
            "quietHoursMuted": bool(grant.quiet_hours_muted),
            "createdAt": _iso(grant.created_at),
        }

    def find_active_grant_by_id(self, grant_id: str) -> dict[str, Any] | None:
        with self._session_factory() as session:
            grant = session.scalars(
                select(VoiceDeviceGrant).where(
                    VoiceDeviceGrant.id == grant_id,
                    VoiceDeviceGrant.revoked_at.is_(None),
                    VoiceDeviceGrant.credential_hash.is_not(None),
                )
            ).first()
            return self._grant_fields(grant) if grant is not None else None

    def find_active_grant_by_voice_device_id(self, voice_device_id: str) -> dict[str, Any] | None:
        with self._session_factory() as session:
            grant = session.scalars(
                select(VoiceDeviceGrant)
                .where(
                    VoiceDeviceGrant.voice_device_id == voice_device_id,
                    VoiceDeviceGrant.revoked_at.is_(None),
                    VoiceDeviceGrant.credential_hash.is_not(None),
                )
                .order_by(VoiceDeviceGrant.created_at.desc())
            ).first()
            return self._grant_fields(grant) if grant is not None else None

    def require_intercom_permission(self, grant_id: str) -> None:
        """发起跨房传话的闸门：授权有效+已配对+已开启权限+成员启用且为 MEMBER。"""
        with self._session_factory() as session:
            grant = session.scalars(
                select(VoiceDeviceGrant).where(
                    VoiceDeviceGrant.id == grant_id,
                    VoiceDeviceGrant.revoked_at.is_(None),
                    VoiceDeviceGrant.credential_hash.is_not(None),
                    VoiceDeviceGrant.allow_speaker_intercom.is_(True),
                )
            ).first()
            member = session.get(User, grant.member_id) if grant is not None else None
            if (
                member is None
                or not bool(getattr(member, "is_active", True))
                or str(getattr(member, "role", "") or "").upper() != "MEMBER"
            ):
                raise VoiceDeviceError("这台音箱未获得跨房传话的权限。", 403)

    def resolve_announce_targets(self, input_data: dict[str, Any]) -> dict[str, Any]:
        """解析跨房传话的语音音箱目标（``others`` / ``room`` / ``member``）。"""
        with self._session_factory() as session:
            grants = list(
                session.scalars(
                    select(VoiceDeviceGrant)
                    .where(
                        VoiceDeviceGrant.revoked_at.is_(None),
                        VoiceDeviceGrant.credential_hash.is_not(None),
                        VoiceDeviceGrant.voice_gateway_id.is_not(None),
                        VoiceDeviceGrant.voice_device_id.is_not(None),
                    )
                    .order_by(VoiceDeviceGrant.created_at.desc())
                ).all()
            )
            unique_grants: list[VoiceDeviceGrant] = []
            seen_keys: set[str] = set()
            for grant in grants:
                key = f"{grant.voice_gateway_id}:{grant.voice_device_id}"
                if key in seen_keys:
                    continue
                seen_keys.add(key)
                unique_grants.append(grant)
            member_ids = list(dict.fromkeys(g.member_id for g in unique_grants))
            users = (
                session.scalars(select(User).where(User.id.in_(member_ids), User.is_active.is_(True))).all()
                if member_ids
                else []
            )
        users_by_id = {user.id: user for user in users}
        all_targets: list[dict[str, Any]] = []
        for grant in unique_grants:
            user = users_by_id.get(grant.member_id)
            if user is None or not grant.voice_gateway_id or not grant.voice_device_id:
                continue
            all_targets.append(
                {
                    "grantId": grant.id,
                    "memberId": grant.member_id,
                    "voiceGatewayId": grant.voice_gateway_id,
                    "voiceDeviceId": grant.voice_device_id,
                    "areaId": grant.area_id,
                    "roomLabel": grant.room_label,
                    "isSharedDevice": bool(grant.is_shared_device),
                    "allowReceiveIntercom": (
                        True if grant.allow_receive_intercom is None else bool(grant.allow_receive_intercom)
                    ),
                    "quietHoursMuted": bool(grant.quiet_hours_muted),
                    "memberDisplayName": display_name_of(user),
                    "username": str(user.username or ""),
                    "aliases": parse_user_aliases(getattr(user, "aliases", None)),
                }
            )

        def strip(target: dict[str, Any]) -> dict[str, Any]:
            return {k: v for k, v in target.items() if k not in ("username", "aliases")}

        scope = str(input_data.get("targetScope") or input_data.get("target_scope") or "").strip()
        origin_device_id = str(
            input_data.get("originVoiceDeviceId") or input_data.get("origin_voice_device_id") or ""
        ).strip()
        if scope == "others":
            targets = [
                t
                for t in all_targets
                if t["voiceDeviceId"] != origin_device_id and t["allowReceiveIntercom"]
            ]
            if not targets:
                return {"status": "not_found", "reason": "没有找到其他允许接收传话的音箱。"}
            return {"status": "ok", "targets": [strip(t) for t in targets]}
        if scope == "room":
            target_room = str(input_data.get("targetRoom") or input_data.get("target_room") or "").strip()
            needle = target_room.lower()
            if not needle:
                return {"status": "not_found", "reason": "请说明要通知哪个房间。"}
            raw_areas = input_data.get("areas")
            areas: list[Any] = raw_areas if isinstance(raw_areas, list) else []
            clean_areas = [a for a in areas if isinstance(a, dict)]
            exact_area_ids = {
                str(a.get("area_id") or a.get("id") or "").lower()
                for a in clean_areas
                if str(a.get("area_id") or a.get("id") or "").lower() == needle
                or str(a.get("name") or "").strip().lower() == needle
            }
            exact_area_ids.discard("")
            fuzzy_area_ids = (
                exact_area_ids or {
                    str(a.get("area_id") or a.get("id") or "")
                    for a in clean_areas
                    if needle in str(a.get("area_id") or a.get("id") or "").lower()
                    or needle in str(a.get("name") or "").strip().lower()
                }
            )
            fuzzy_area_ids.discard("")
            matches = [t for t in all_targets if t.get("areaId") and t["areaId"] in fuzzy_area_ids]
            if not matches:
                exact_label = [
                    t for t in all_targets if t.get("roomLabel") and t["roomLabel"].strip().lower() == needle
                ]
                matches = (
                    exact_label or [
                        t
                        for t in all_targets
                        if t.get("roomLabel") and needle in t["roomLabel"].strip().lower()
                    ]
                )
            eligible = [
                t for t in matches if t["voiceDeviceId"] != origin_device_id and t["allowReceiveIntercom"]
            ]
            if not eligible:
                if matches and any(t["voiceDeviceId"] == origin_device_id for t in matches):
                    area_map = {
                        str(a.get("area_id") or a.get("id") or ""): str(a.get("name") or "")
                        for a in clean_areas
                    }
                    matched_self = next(t for t in matches if t["voiceDeviceId"] == origin_device_id)
                    matched_room_name = (
                        (matched_self.get("areaId") and area_map.get(matched_self["areaId"]))
                        or matched_self.get("roomLabel")
                        or target_room
                    )
                    other_rooms = list(
                        dict.fromkeys(
                            label
                            for label in (
                                (t.get("areaId") and area_map.get(t["areaId"])) or t.get("roomLabel") or ""
                                for t in all_targets
                                if t["voiceDeviceId"] != origin_device_id and t["allowReceiveIntercom"]
                            )
                            if label
                        )
                    )
                    return {
                        "status": "not_found",
                        "reason": (
                            f"您当前正在使用的就是「{matched_room_name}」的音箱，无需向本房间传话。"
                            f"请说明要通知其他哪个房间（可用房间：{'、'.join(other_rooms)}）。"
                            if other_rooms
                            else f"您当前正在使用的就是「{matched_room_name}」的音箱，目前家中没有其他可接收传话的房间音箱。"
                        ),
                    }
                if matches and all(not t["allowReceiveIntercom"] for t in matches):
                    return {"status": "not_found", "reason": f"「{target_room}」的音箱当前已关闭接收跨房传话。"}
                return {"status": "not_found", "reason": f"未找到「{target_room}」内可接收传话的音箱。"}
            return {"status": "ok", "targets": [strip(t) for t in eligible]}

        target_member = str(input_data.get("targetMember") or input_data.get("target_member") or "").strip()
        needle = target_member.lower()
        if not needle:
            return {"status": "not_found", "reason": "请说明要通知哪位家庭成员。"}
        non_shared = [t for t in all_targets if not t["isSharedDevice"]]
        if not non_shared:
            return {"status": "not_found", "reason": "当前没有绑定给具体家庭成员的专属音箱。"}
        by_member: dict[str, list[dict[str, Any]]] = {}
        for target in non_shared:
            by_member.setdefault(target["memberId"], []).append(target)

        def match_members(pred: Any) -> list[str]:
            return [mid for mid, items in by_member.items() if pred(items[0])]

        matched_ids = match_members(lambda s: s["memberDisplayName"].strip().lower() == needle)
        if not matched_ids:
            matched_ids = match_members(lambda s: any(a.lower() == needle for a in s["aliases"]))
        if not matched_ids:
            matched_ids = match_members(lambda s: s["username"].strip().lower() == needle)
        if not matched_ids:
            matched_ids = match_members(
                lambda s: s["memberDisplayName"].strip().lower().find(needle) >= 0
                or any(needle in a.lower() for a in s["aliases"])
                or needle in s["username"].strip().lower()
            )
        if not matched_ids:
            return {"status": "not_found", "reason": f"未找到与「{target_member}」匹配的家庭成员音箱。"}
        if len(matched_ids) > 1:
            candidates = [by_member[mid][0]["memberDisplayName"] for mid in matched_ids]
            return {
                "status": "ambiguous",
                "candidates": candidates,
                "reason": f"「{target_member}」匹配到多位成员（{'、'.join(candidates)}），请确认要通知哪一位？",
            }
        matched_targets = [
            t
            for t in by_member.get(matched_ids[0], [])
            if t["voiceDeviceId"] != origin_device_id and t["allowReceiveIntercom"]
        ]
        if not matched_targets:
            name = by_member[matched_ids[0]][0]["memberDisplayName"]
            return {
                "status": "not_found",
                "reason": f"「{name}」名下的音箱当前未开启接收传话，或就是您正在使用的这台音箱。",
            }
        return {"status": "ok", "targets": [strip(t) for t in matched_targets]}

    # ── 配对 / 续期 / 吊销
    def pair(self, code: Any, gateway_id: Any, device_id: Any) -> dict[str, Any]:
        """用配对码换设备凭证；同设备旧授权一并吊销。"""
        if (
            not isinstance(code, str)
            or len(code) != SECRET_LENGTH
            or not _valid_id(gateway_id)
            or not _valid_id(device_id)
        ):
            raise VoiceDeviceError("配对信息无效", 401)
        pairing_hash = _hash(code)
        now = utc_now()
        device_credential = _secret()
        with self._session_factory() as session:
            grant = session.scalars(
                select(VoiceDeviceGrant).where(VoiceDeviceGrant.pairing_hash == pairing_hash)
            ).first()
            if grant is None or grant.revoked_at is not None:
                raise VoiceDeviceError("配对码已失效", 401)
            if grant.pairing_expires is None or grant.pairing_expires <= now:
                raise VoiceDeviceError("配对码已失效", 401)
            member = session.get(User, grant.member_id)
            if (
                member is None
                or not bool(getattr(member, "is_active", True))
                or str(getattr(member, "role", "") or "").upper() != "MEMBER"
            ):
                raise VoiceDeviceError("成员已停用", 401)
            consumed = session.execute(
                update(VoiceDeviceGrant)
                .where(
                    VoiceDeviceGrant.id == grant.id,
                    VoiceDeviceGrant.pairing_hash == pairing_hash,
                    VoiceDeviceGrant.revoked_at.is_(None),
                    VoiceDeviceGrant.pairing_expires > now,
                )
                .values(
                    voice_gateway_id=str(gateway_id),
                    voice_device_id=str(device_id),
                    pairing_hash=None,
                    pairing_expires=None,
                    credential_hash=_hash(device_credential),
                    last_used_at=now,
                )
            )
            if consumed.rowcount != 1:
                session.rollback()
                raise VoiceDeviceError("配对码已失效", 401)
            # 同一台音箱重新配对：旧凭证必须立刻不可用（否则重装后两份凭证并存）。
            session.execute(
                update(VoiceDeviceGrant)
                .where(
                    VoiceDeviceGrant.voice_gateway_id == str(gateway_id),
                    VoiceDeviceGrant.voice_device_id == str(device_id),
                    VoiceDeviceGrant.id != grant.id,
                    VoiceDeviceGrant.revoked_at.is_(None),
                )
                .values(revoked_at=now, access_hash=None, access_expires=None)
            )
            session.commit()
            return {
                "deviceCredential": device_credential,
                "voiceGatewayId": str(gateway_id),
                "voiceDeviceId": str(device_id),
                "memberId": member.id,
                "memberName": display_name_of(member),
            }

    def renew(self, token: Any) -> dict[str, Any]:
        """设备凭证换 15 分钟访问令牌。

        凭据校验 + 续约合并为单条条件 UPDATE：WHERE 同时核对凭证与有效性，
        受影响行数即成败，免掉 authorize 的 SELECT + 这里 UPDATE 两次往返。
        rowcount 为 0 时按原因分别抛原有异常，对外语义不变。
        """
        if not isinstance(token, str) or len(token) != SECRET_LENGTH:
            raise VoiceDeviceError("设备授权无效", 401)
        credential = _hash(token)
        access_token = _secret()
        now = utc_now()
        expires = now + ACCESS_TTL
        with self._session_factory() as session:
            renewed = session.execute(
                update(VoiceDeviceGrant)
                .where(
                    VoiceDeviceGrant.credential_hash == credential,
                    VoiceDeviceGrant.revoked_at.is_(None),
                    VoiceDeviceGrant.voice_gateway_id.is_not(None),
                    VoiceDeviceGrant.voice_device_id.is_not(None),
                )
                .values(
                    access_hash=_hash(access_token),
                    access_expires=expires,
                    last_used_at=now,
                )
            )
            if renewed.rowcount == 1:
                # 原 authorize 会拦「成员已停用」：条件 UPDATE 覆盖不到 users 表，
                # 命中后补一次成员校验，异常语义与原来一致。
                grant = session.scalars(
                    select(VoiceDeviceGrant).where(VoiceDeviceGrant.credential_hash == credential)
                ).first()
                member = session.get(User, grant.member_id) if grant is not None else None
                if member is None or not bool(getattr(member, "is_active", True)):
                    session.rollback()
                    raise VoiceDeviceError("成员已停用", 401)
                session.commit()
                return {"accessToken": access_token, "expiresIn": int(ACCESS_TTL.total_seconds())}
            session.rollback()
            # 未命中：区分「凭证无效/设备未激活」与「成员已停用」，保持原 authorize 语义。
            grant = session.scalars(
                select(VoiceDeviceGrant).where(
                    VoiceDeviceGrant.credential_hash == credential,
                    VoiceDeviceGrant.voice_gateway_id.is_not(None),
                    VoiceDeviceGrant.voice_device_id.is_not(None),
                )
            ).first()
            if grant is None or grant.revoked_at is not None:
                raise VoiceDeviceError("设备授权无效", 401)
            member = session.get(User, grant.member_id)
            if member is None or not bool(getattr(member, "is_active", True)):
                raise VoiceDeviceError("成员已停用", 401)
            raise VoiceDeviceError("设备授权无效", 401)

    def authorize(self, kind: str, token: Any) -> dict[str, Any]:
        """按凭证类型解析授权行；``kind`` ∈ ``credentialHash`` / ``accessHash``。"""
        if kind not in ("credentialHash", "accessHash"):  # pragma: no cover - 内部调用约束
            raise VoiceDeviceError("设备授权无效", 401)
        match = token if isinstance(token, str) else ""
        if len(match) != SECRET_LENGTH:
            raise VoiceDeviceError("设备授权无效", 401)
        column = VoiceDeviceGrant.credential_hash if kind == "credentialHash" else VoiceDeviceGrant.access_hash
        now = utc_now()
        with self._session_factory() as session:
            grant = session.scalars(
                select(VoiceDeviceGrant).where(
                    column == _hash(match),
                    VoiceDeviceGrant.revoked_at.is_(None),
                    VoiceDeviceGrant.voice_gateway_id.is_not(None),
                    VoiceDeviceGrant.voice_device_id.is_not(None),
                )
            ).first()
            if grant is None:
                raise VoiceDeviceError("设备授权无效", 401)
            if kind == "accessHash" and (grant.access_expires is None or grant.access_expires <= now):
                raise VoiceDeviceError("设备授权已失效", 401)
            member = session.get(User, grant.member_id)
            if member is None or not bool(getattr(member, "is_active", True)):
                raise VoiceDeviceError("成员已停用", 401)
            return {
                "id": grant.id,
                "memberId": grant.member_id,
                "memberName": display_name_of(member),
                "voiceGatewayId": grant.voice_gateway_id,
                "voiceDeviceId": grant.voice_device_id,
                "allowVoiceWakeWordAdd": bool(grant.allow_voice_wake_word_add),
                "role": str(getattr(member, "role", "") or "ADMIN"),
                "restrictions": resolve_restrictions(getattr(member, "preferences", None)),
            }

    def require_wake_word_permission(self, grant_id: str) -> None:
        """语音端加词前的闸门：授权行必须开着「允许语音添加唤醒词」且账号有效。"""
        with self._session_factory() as session:
            grant = session.scalars(
                select(VoiceDeviceGrant).where(
                    VoiceDeviceGrant.id == grant_id,
                    VoiceDeviceGrant.revoked_at.is_(None),
                    VoiceDeviceGrant.credential_hash.is_not(None),
                    VoiceDeviceGrant.allow_voice_wake_word_add.is_(True),
                )
            ).first()
            member = session.get(User, grant.member_id) if grant is not None else None
            if member is None or not bool(getattr(member, "is_active", True)):
                raise VoiceDeviceError("这台音箱未获得通过语音添加唤醒词的权限。", 403)

    def revoke(self, grant_id: str) -> dict[str, Any]:
        with self._session_factory() as session:
            session.execute(
                update(VoiceDeviceGrant)
                .where(VoiceDeviceGrant.id == grant_id, VoiceDeviceGrant.revoked_at.is_(None))
                .values(
                    revoked_at=utc_now(),
                    pairing_hash=None,
                    pairing_expires=None,
                    access_hash=None,
                    access_expires=None,
                )
            )
            session.commit()
        return {"ok": True}

    def unlink(self, token: Any) -> dict[str, Any]:
        """音箱自己解绑（设备凭证鉴权）。"""
        grant = self.authorize("credentialHash", token)
        return self.revoke(grant["id"])

    # ── 给工具层用的收件人解析
    def find_member_by_name(self, needle: str) -> tuple[dict[str, Any] | None, str | None]:
        """按显示名 / 称呼别名 / 用户名找成员：精确优先，再退到包含匹配。

        返回 ``(member, error)``：``error`` 非空时给用户看的文案（0 命中 / 多命中）。
        只认启用账号 —— 停用账号点不到名下设备，匹配上也没有意义。
        """
        text = str(needle or "").strip().lower()
        if not text:
            return None, "请说明要发送给哪位成员。"
        with self._session_factory() as session:
            rows = session.scalars(select(User).where(User.is_active.is_(True))).all()

        def _hit(user: User) -> tuple[str, ...]:
            aliases = parse_user_aliases(getattr(user, "aliases", None))
            names = (
                str(getattr(user, "display_name", None) or "").strip().lower(),
                str(user.username or "").strip().lower(),
                *(alias.strip().lower() for alias in aliases),
            )
            return tuple(name for name in names if name)

        exact = [row for row in rows if text in _hit(row)]
        candidates = exact or [row for row in rows if any(text in name for name in _hit(row))]
        if not candidates:
            return None, f"未找到名为「{needle}」的家庭成员，无法推送到手机。"
        if len(candidates) > 1:
            names = "、".join(display_name_of(row) for row in candidates)
            return None, f"「{needle}」匹配到多位成员（{names}），请明确说明要发送给哪一位。"
        member = candidates[0]
        return {"id": member.id, "name": display_name_of(member)}, None

    def resolve_notify_recipients(self, grant_id: str, speaker_user_id: str | None) -> dict[str, Any]:
        """「发到手机」未点名时的收件人：音箱默认名单，未配置时回退发言人本人。

        返回 ``{"userIds": [...], "names": [...], "source": "configured"|"self"}``。
        调用方负责判断这些账号有没有推送设备 —— 那要看订阅表，不属于本服务。
        """
        configured = self.get_notify_member_ids(grant_id)
        with self._session_factory() as session:
            if configured:
                members = session.scalars(select(User).where(User.id.in_(configured), User.is_active.is_(True))).all()
                if members:
                    return {
                        "userIds": [m.id for m in members],
                        "names": [display_name_of(m) for m in members],
                        "source": "configured",
                    }
            if speaker_user_id:
                member = session.get(User, speaker_user_id)
                if member is not None and bool(getattr(member, "is_active", True)):
                    return {
                        "userIds": [member.id],
                        "names": [display_name_of(member)],
                        "source": "self",
                    }
        return {"userIds": [], "names": [], "source": "none"}


def _iso(value: Any) -> str | None:
    """``datetime`` → ISO 字符串；空值保持 ``None``（前端按缺失渲染）。"""
    if value is None:
        return None
    try:
        return value.replace(tzinfo=UTC).isoformat()
    except AttributeError:  # pragma: no cover - 非 datetime 防御
        return str(value)
