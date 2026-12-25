"""授权状态载荷与能力门禁。"""
from __future__ import annotations

import time
from collections.abc import Collection
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from .crypto import (
    LicenseCryptoError,
    parse_timestamp,
)
from .features import (
    FEATURE_API,
    FEATURE_DISPLAY,
    FEATURE_EDITOR,
    FEATURE_INTERACTION_3D,
    MODULE_FEATURES,
    active_entitlement_codes,
    expand,
    granted,
)
from .lease import (
    STATUS_LABELS,
    edition_from_products,
)
from .lifecycle import (
    aware,
    cached_allow,
)
from ...platform.contracts.license_contract import TERMINAL_STATES
from ...platform.database.models import LicenseState

if TYPE_CHECKING:

    class _LicenseStatusHost:
        """宿主（LicenseService）提供的属性/方法；运行期由组合类提供。"""

        _allow_cache: Any = None
        _allow_cache_ttl_seconds: Any = None
        _error_code: Any = None
        _failures: Any = None
        _full_activation_code: Any = None
        _heartbeat_lock: Any = None
        _identity_snapshot: Any = None
        _instance_id: Any = None
        _lease_features_and_products: Any = None
        _mask_email: Any = None
        _next_attempt: Any = None
        _public_key_fingerprint: Any = None
        _public_key_fingerprint_full: Any = None
        _record_failure: Any = None
        _record_local_success: Any = None
        _resolve_effective_license_status: Any = None
        _resolve_signed_lease_dict: Any = None
        _run_local: Any = None
        _startup_validation_pending: Any = None
        _state: Any = None
        database: Any = None
        settings: Any = None
        verifier: Any = None

else:
    _LicenseStatusHost = object


class LicenseStatusMixin(_LicenseStatusHost):
    def _build_license_status_body(
        self,
        state: LicenseState,
        *,
        now: datetime,
        status_triple: tuple[str, str | None, bool],
        lease_bundle: tuple[list, list[dict], Any],
    ) -> dict:
        """装配 ``/status`` 响应体（含能力码、商品、重试字段）。"""
        effective_status, effective_error, allowed = status_triple
        lease_features, visible_products, entitlements = lease_bundle
        entitlement_codes = active_entitlement_codes(entitlements, now=now)
        granted_codes = expand(feature_code for feature_code in lease_features if isinstance(feature_code, str))

        def _granted(code: str) -> bool:
            """单码判定：未验证通过（无授权 / 校验失败）时一律 false。

            直接委托 ``features.granted``（路由门禁 ``require_license_feature`` 的同一实现）。
            """
            if not (state.license_id and allowed):
                return False
            return granted(lease_features, entitlements, code, now=now)

        # 面板展示「这台上现在可用的码」：租约 features 与权益码的并集，再逐码过同一判定。目录里没有的未知码也如实列出（商店签了新码时便于排查），可见性由 allowed 收口。
        available_codes = granted_codes | expand(entitlement_codes)
        visible_features = [code for code in sorted(available_codes) if _granted(code)]
        return {
            "required": self.settings.license_required,
            "allowed": allowed,
            "apiAllowed": True if not self.settings.license_required else _granted(FEATURE_API),
            "editorAllowed": _granted(FEATURE_EDITOR),
            "displayAllowed": True if not self.settings.license_required else _granted(FEATURE_DISPLAY),
            "status": effective_status,
            "statusLabel": STATUS_LABELS.get(effective_status, effective_status),
            "instanceId": state.instance_id,
            "activationCodeId": state.license_id,
            "activationCodeHint": state.activation_code_hint,
            # 完整凭证 / 标识：只随 ``/status``（登录会话）下发，``availability()`` 会过滤掉。
            "activationCode": self._full_activation_code(state),
            "activationEmailFull": state.activation_email or None,
            "publicKeyFingerprintFull": self._public_key_fingerprint_full(),
            "activationEmail": self._mask_email(state.activation_email),
            "accountName": state.activated_by,
            "publicKeyFingerprint": self._public_key_fingerprint(),
            "leaseId": state.lease_id,
            "leaseSequence": state.lease_sequence,
            "edition": edition_from_products(visible_products) if allowed else None,
            "features": visible_features if allowed else [],
            "featureAccess": {
                "editor": _granted(FEATURE_EDITOR),
                "interaction3d": _granted(FEATURE_INTERACTION_3D),
                # 增量模块统一展开：前端导航/视图按标志显隐，不必各自硬编码码串。
                **{code: _granted(code) for code in sorted(MODULE_FEATURES)},
            },
            "products": visible_products if allowed else [],
            "entitlements": (
                [
                    {
                        "code": entitlement_entry.get("code"),
                        "startsAt": entitlement_entry.get("startsAt"),
                        "expiresAt": entitlement_entry.get("expiresAt"),
                    }
                    for entitlement_entry in entitlements
                    if isinstance(entitlement_entry, dict) and isinstance(entitlement_entry.get("code"), str)
                ]
                if allowed and isinstance(entitlements, list)
                else []
            ),
            "heartbeatIn": state.heartbeat_interval_seconds,
            "leaseIssuedAt": aware(state.lease_issued_at),
            "leaseExpiresAt": aware(state.lease_expires_at),
            "lastHeartbeatAt": aware(state.last_heartbeat_at),
            "lastVerifiedAt": aware(state.last_verified_at),
            "lastError": effective_error,
            "errorCode": (
                "LICENSE_RATE_LIMITED"
                if self._error_code == "RATE_LIMITED"
                else self._error_code
            )
            or {
                "RECOVERY_RETRY": "RECOVERY_TOKEN_INVALID",
                "RECOVERY_REQUIRED": "LICENSE_REMOTE_REJECTED",
                "REMOTE_REJECTED": "LICENSE_REMOTE_REJECTED",
                "REVOKED": "LICENSE_REVOKED",
                "INVALID": "CREDENTIAL_INVALID",
                "CLOCK_ROLLBACK": "CLOCK_INVALID",
                "INSTANCE_CHANGED": "INSTANCE_CHANGED",
                "INSTANCE_MISMATCH": "INSTANCE_MISMATCH",
                "LEASE_EXPIRED": "LEASE_EXPIRED",
            }.get(effective_status),
            "retryable": bool(state.license_id and effective_status not in TERMINAL_STATES),
            "canRetry": bool(
                state.license_id
                and effective_status not in TERMINAL_STATES - {"CLOCK_ROLLBACK", "REMOTE_REJECTED", "RECOVERY_REQUIRED"}
            ),
            "retrying": self._heartbeat_lock.locked(),
            "retryAttempt": self._failures,
            "nextRetryAt": (now + timedelta(seconds=max(0, self._next_attempt - time.monotonic()))).isoformat()
            if self._next_attempt is not None and effective_status not in TERMINAL_STATES
            else None,
            "startupValidationPending": self._startup_validation_pending,
        }

    def _payload(self, state: LicenseState) -> dict:
        now = datetime.now(UTC)
        signed_lease = self._resolve_signed_lease_dict(state)
        status_triple = self._resolve_effective_license_status(state, signed_lease=signed_lease, now=now)
        lease_features, visible_products = self._lease_features_and_products(
            state, signed_lease=signed_lease, allowed=status_triple[2]
        )
        return self._build_license_status_body(
            state,
            now=now,
            status_triple=status_triple,
            lease_bundle=(lease_features, visible_products, signed_lease.get("entitlements")),
        )

    def status(self) -> dict:
        with self.database.session_factory() as database:
            return self._payload(self._state(database))

    def earliest_entitlement_expiry(self, codes: Collection[str]) -> datetime:
        """取「租约整体到期时间」与指定权益到期时间中最早的一个。"""
        with self.database.session_factory() as database:
            state = self._state(database)
            payload = self.verifier.verify(state.signed_lease or "", state.instance_id)
        deadlines = [parse_timestamp(payload["expiresAt"])]
        for item in payload.get("entitlements", []):
            if not isinstance(item, dict):
                continue
            if item.get("code") not in codes:
                continue
            if not item.get("expiresAt"):
                continue
            deadlines.append(parse_timestamp(item["expiresAt"]))
        return min(deadlines)

    def availability(self) -> dict:
        """公开的恢复外壳不返回任何标识、凭证或原始错误。"""
        result = self.status()
        output = {
            key: result[key]
            for key in ("status", "errorCode", "retryable", "canRetry", "retrying", "retryAttempt", "nextRetryAt")
        }
        output["displayAllowed"] = self.allows("display")
        return output

    async def status_async(self) -> dict:
        """``status()`` 的线程版：sqlite 读取与签名校验都不占事件循环。"""
        return await self._run_local(self.status)

    async def availability_async(self) -> dict:
        """``availability()`` 的线程版：这是匿名可打的公开接口，更不能在循环里读盘。"""
        return await self._run_local(self.availability)

    def _verified_access(self, state: LicenseState, feature: str | None = None) -> bool:
        """重新校验签名租约，而不是信任可变的 SQLite 状态字段。"""
        if not self.settings.license_required:
            return True
        if state.status not in {"ACTIVE", "CONNECTION_WARNING"}:
            return False
        if not (state.signed_lease and state.license_id and state.lease_id and state.session_id):
            self._record_failure("本地校验", "授权记录缺少签名租约或租约关联信息。")
            return False
        try:
            body = self.verifier.verify(state.signed_lease, state.instance_id)
            issued_at = parse_timestamp(body["issuedAt"])
            expires_at = parse_timestamp(body["expiresAt"])
        except LicenseCryptoError as error:
            self._record_failure("本地校验", error, sensitive_values=(state.signed_lease,))
            return False
        now = datetime.now(UTC)
        # 时间回拨只以签名租约为锚：``issuedAt`` 晚于本机就说明本机时钟落后。这里不再参考本地 ``last_verified_at`` —— 那是可写列，抹掉它就能让回拨检测失效，而签名时间戳必须拿到商店私钥才能伪造。
        if issued_at > now + timedelta(seconds=self.settings.license_clock_skew_seconds):
            self._record_failure("本地校验", "授权服务器时间明显晚于本机时间，请先校准系统时间。")
            return False
        if expires_at <= now:
            self._record_failure("本地校验", "授权租约已到期。")
            return False
        if body["activationCodeId"] != state.license_id:
            self._record_failure("本地校验", "本地授权标识与签名租约不一致。")
            return False
        if body["leaseId"] != state.lease_id or body["sessionId"] != state.session_id:
            self._record_failure("本地校验", "本地租约或会话标识与签名租约不一致。")
            return False
        if body["leaseSequence"] != state.lease_sequence:
            self._record_failure("本地校验", "本地租约序号与签名租约不一致。")
            return False
        features = body.get("features")
        if not isinstance(features, list) or not all(isinstance(item, str) for item in features):
            self._record_failure("本地校验", "签名租约中的权益列表无效。")
            return False
        self._record_local_success()
        if feature is None:
            return True
        # 判定只走 features.granted（``all`` 展开 + 蕴含 + 未过期 entitlements）。
        return granted(features, body.get("entitlements"), feature, now=now)

    def invalidate_allow_cache(self) -> None:
        self._allow_cache.clear()
        self._identity_snapshot = None

    def expired_grace_active(self) -> bool:
        """租约**刚过期**但仍在宽限窗口内（判定见 :mod:`.grace`；关闭开关时恒为 False）。"""
        from .lifecycle import evaluate

        return evaluate(self)

    def cached_allows(self, feature: str | None = None) -> bool | None:
        return cached_allow(self._allow_cache, self._identity_snapshot, feature, time.monotonic())

    def allows(self, feature: str | None = None, *, database=None) -> bool:
        feature_key = feature or "*"
        # 快路径：最近一次租约身份 + 与 _allow_cache 相同的 2s TTL，命中则不再开session（否则每条受保护请求都要多读一次 LicenseState）。
        now = time.monotonic()
        if database is None:
            snapshot = self._identity_snapshot
            if snapshot is not None and snapshot[0] > now:
                cached = self._allow_cache.get((snapshot[1], snapshot[2], feature_key))
                if cached is not None and cached[0] > now:
                    return cached[1]

        def _evaluate(state: LicenseState) -> bool:
            cache_key = (str(state.lease_id or ""), int(state.lease_sequence or 0), feature_key)
            now = time.monotonic()
            cached = self._allow_cache.get(cache_key)
            if cached is not None and cached[0] > now:
                self._remember_identity(cache_key, now)
                return cached[1]
            allowed = self._verified_access(state, feature)
            self._allow_cache[cache_key] = (now + self._allow_cache_ttl_seconds, allowed)
            # 粗暴限长，避免特征组合膨胀
            if len(self._allow_cache) > 64:
                self._allow_cache.clear()
                self._allow_cache[cache_key] = (now + self._allow_cache_ttl_seconds, allowed)
            self._remember_identity(cache_key, now)
            return allowed

        if database is not None:
            state = database.scalar(select(LicenseState).limit(1))
            if state is None or state.instance_id != self._instance_id():
                return False
            return _evaluate(state)
        with self.database.session_factory() as session:
            return _evaluate(self._state(session))

    def _remember_identity(self, cache_key: tuple[str, int, str], now: float) -> None:
        """记下本次判定所用的租约身份，供 :meth:`allows` 的快路径在 TTL 内复用。"""
        self._identity_snapshot = (now + self._allow_cache_ttl_seconds, cache_key[0], cache_key[1])
