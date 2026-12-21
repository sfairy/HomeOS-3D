"""授权客户端：激活、心跳续租、租约恢复与能力门禁。"""

from __future__ import annotations

import logging
import os
import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from .attempt import RecoveryAttempt
from .crypto import (
    LicenseCryptoError,
    parse_timestamp,
)
from .lifecycle import (
    aware,
    decide_effective_status,
    downgrade_if_unverified,
    hardware_instance_id,
    lease_features_and_products,
    mask_email,
    signed_timestamp,
)
from ...platform.database.models import LicenseState

# 事件日志是可选的：由 GlobalLogStore 注入；未注入时授权服务只做本地状态记录，不阻塞任何流程。
EventLogLike = Any

logger = logging.getLogger("homeos.license.service")

RETRY_DELAYS = (2, 5, 10, 30, 60, 300)
CLOCK_CHECK_SECONDS = 90
LEGACY_REJECTION_RECHECKS = 3
ACCESS_STATES = frozenset({"ACTIVE", "CONNECTION_WARNING"})
CLOCK_SLOW = "授权服务器时间明显晚于本机时间，请先校准系统时间。"
CLOCK_FAST = "本机时间明显快于授权服务器，请先校准系统时间。"
BASE_FEATURES = frozenset(
    {
        "api",
        "assets",
        "editor",
        "display",
        "ha.sync",
        "ui.base",
        "ha.control",
        "ha.configure",
        "projects.write",
        "runtime.websocket",
    }
)


@dataclass(frozen=True)
class _BoundLease:
    claims: dict
    issued_at: datetime
    expires_at: datetime

    def active_features(self, now: datetime) -> set[str]:
        features = self.claims["features"]
        if "all" in features:
            return set(BASE_FEATURES)
        entitlements = self.claims.get("entitlements")
        if not isinstance(entitlements, list):
            return set(features)
        active: set[str] = set()
        for entry in entitlements:
            if not (isinstance(entry, dict) and isinstance(entry.get("code"), str)):
                continue
            expires_at = entry.get("expiresAt")
            if expires_at:
                try:
                    if parse_timestamp(expires_at) <= now:
                        continue
                except LicenseCryptoError:
                    continue
            active.add(entry["code"])
        return active


class _ObsoleteResponse(Exception):
    """A different local credential generation already owns the row."""



CONFIRMED_REVOCATION_CODES = frozenset({"REVOKED", "LICENSE_REVOKED"})
BINDING_RELEASED_CODES = frozenset({"BINDING_RELEASED"})
INSTANCE_MISMATCH_CODES = frozenset({"INSTANCE_MISMATCH"})
#: 「授权到期」码：商店不再用吊销语义回报到期，客户端据此按「续费即恢复」处理。
ACCESS_EXPIRED_CODES = frozenset({"ACCESS_EXPIRED"})

NONCE_REPLAY_DETAIL = "请求随机数已使用，请重新发起请求。"

#: 租约商品里「附加项」的类型：它们描述的是加购模块 / 模板，不是授权版本本身。
_ADDON_PRODUCT_TYPES = frozenset({"module", "template"})


def edition_from_products(products: list[Any]) -> str:
    """从租约商品列表推导「授权版本」。

    取第一个**非附加项**的 ``type``（商店侧形如 ``base`` / ``pro``）。租约里没有可判定
    的商品时回落 ``'base'`` —— ``_lease_features_and_products`` 在空列表时补的「基础版」
    与之一致。``lease_product_edition`` 与 ``/status`` 读路径共用本函数：老库的
    ``product_edition`` 仍是 NULL 时，也能按当前租约给出正确版本，而不是硬编码 ``full``。
    """
    for entry in products:
        if not isinstance(entry, dict):
            continue
        product_type = entry.get("type")
        if not isinstance(product_type, str):
            continue
        normalized = product_type.strip()
        if normalized and normalized.lower() not in _ADDON_PRODUCT_TYPES:
            return normalized
    return "base"


def lease_product_edition(lease: dict) -> str:
    """从签名租约推导「授权版本」（写进 ``LicenseState.product_edition``）。

    取租约 ``products`` 里第一个**非附加项**的 ``type``（商店侧形如 ``base`` / ``pro``），
    不能固定写 ``'full'``，否则只买了基础版的机器也会显示「完整版」。
    """
    products = lease.get("products")
    return edition_from_products(products) if isinstance(products, list) else "base"


MANUAL_ACTIVATION_REQUIRED = "LICENSE_ACTIVATION_REQUIRED"
RATE_LIMIT_COOLDOWN_SECONDS = 120.0

#: 状态 → 中文文案（事件日志与 ``_payload`` 的 ``statusLabel`` 共用一份，避免两处漂移）。
STATUS_LABELS = {
    "UNACTIVATED": "未激活",
    "ACTIVE": "正常",
    "CONNECTION_WARNING": "连接异常",
    "LEASE_EXPIRED": "租约已到期",
    "REVOKED": "已吊销",
    "INVALID": "校验无效",
    "INSTANCE_CHANGED": "安装标识已变化",
    "INSTANCE_MISMATCH": "安装标识不匹配",
    "CLOCK_ROLLBACK": "系统时间异常",
    "DEACTIVATED": "已停用",
    "RECOVERY_RETRY": "会话重新验证中",
    "RECOVERY_REQUIRED": "会话恢复需要管理员处理",
    "REMOTE_REJECTED": "授权后台拒绝当前会话",
    "ACCESS_EXPIRED": "授权已到期",
    "STARTUP_VALIDATION_REQUIRED": "等待启动联网验证",
}


if TYPE_CHECKING:

    class _LicenseLeaseHost:
        """宿主（LicenseService）提供的属性/方法；运行期由组合类提供。"""

        _cached_instance_id: Any = None
        _clock_sample: Any = None
        _credential_snapshot: Any = None
        _expect_state: Any = None
        _read_attempt: Any = None
        _record_status: Any = None
        _run_local: Any = None
        _startup_validation_pending: Any = None
        _state: Any = None
        _verified_access: Any = None
        cipher: Any = None
        database: Any = None
        settings: Any = None
        verifier: Any = None

else:
    _LicenseLeaseHost = object


class LicenseLeaseMixin(_LicenseLeaseHost):
    @staticmethod
    def _valid_instance_id(value: str) -> bool:
        return 16 <= len(value) <= 64 and all(character.isalnum() or character in "-_." for character in value)

    def _instance_id(self) -> str:
        if self._cached_instance_id:
            return self._cached_instance_id
        path = self.settings.instance_id_path
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            saved = path.read_text(encoding="utf-8").strip()
        except FileNotFoundError:
            saved = ""
        except OSError:
            logger.warning("读取实例标识文件失败，本次按首次绑定处理: %s", path, exc_info=True)
            saved = ""
        value = hardware_instance_id(
            machine_override=self.settings.hardware_machine_id_override,
            board_override=self.settings.hardware_board_id_override,
            required=True,
            fallback_path=self.settings.hardware_fallback_id_path,
        )
        if not self._valid_instance_id(value):
            raise RuntimeError("硬件指纹派生的实例标识无效，无法建立设备绑定。")
        if saved != value:
            temporary = path.with_name(f""".{path.name}.tmp""")
            descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as output:
                output.write(value + "\n")
            os.replace(temporary, path)
        os.chmod(path, 0o600)
        self._cached_instance_id = value
        return value

    def _bound_lease(self, state: LicenseState) -> _BoundLease:
        signed_lease = state.signed_lease
        if not signed_lease:
            raise LicenseCryptoError("本地授权记录缺少签名租约或租约关联信息。")
        claims = self.verifier.verify(signed_lease, state.instance_id)
        if claims["activationCodeId"] != state.license_id:
            raise LicenseCryptoError("本地授权标识与签名租约不一致。")
        if claims["leaseId"] != state.lease_id or claims["sessionId"] != state.session_id:
            raise LicenseCryptoError("本地租约或会话标识与签名租约不一致。")
        if claims["leaseSequence"] != state.lease_sequence:
            raise LicenseCryptoError("本地租约序号与签名租约不一致。")
        return _BoundLease(claims, parse_timestamp(claims["issuedAt"]), parse_timestamp(claims["expiresAt"]))

    def _decrypt_optional(self, value: str | None) -> str | None:
        return self.cipher.decrypt(value) if value else None

    def _read_bound_lease(self, state: LicenseState) -> _BoundLease | None:
        try:
            return self._bound_lease(state)
        except LicenseCryptoError:
            return None

    def _clock_problem(self, state: LicenseState, issued_at: datetime, now: datetime) -> str | None:
        skew = timedelta(seconds=self.settings.license_clock_skew_seconds)
        last_verified = aware(state.last_verified_at)
        if last_verified is not None and last_verified > now + skew:
            return "检测到系统时间回拨，请校准系统时间后重新验证授权。"
        if issued_at > now + skew:
            return CLOCK_SLOW
        return None

    def _clock_sample_outside_window(self, now: datetime) -> bool:
        if self._clock_sample is None:
            return False
        server_time, received_at = self._clock_sample
        estimated = server_time + timedelta(seconds=time.monotonic() - received_at)
        return abs((now - estimated).total_seconds()) > self.settings.license_clock_skew_seconds

    @staticmethod
    def _signed_timestamp(payload: dict, key: str) -> datetime | None:
        """兼容入口：实现见 ``status_view.signed_timestamp``。"""
        return signed_timestamp(payload, key)

    @staticmethod
    def _mask_email(email: str | None) -> str | None:
        """兼容入口：实现见 ``status_view.mask_email``。"""
        return mask_email(email)

    def _public_key_fingerprint(self) -> str:
        """授权公钥指纹（只给前后缀），供状态页核对是否与商店发布一致。"""
        raw = (self.settings.license_public_key_sha256 or "").strip()
        if not raw:
            return ""
        if len(raw) <= 20:
            return raw
        return f"{raw[:8]}…{raw[-8:]}"

    def _public_key_fingerprint_full(self) -> str:
        """完整公钥 SHA-256 指纹（64 位十六进制），仅供已登录的本机管理页比对。"""
        return (self.settings.license_public_key_sha256 or "").strip()

    def _full_activation_code(self, state: LicenseState) -> str | None:
        """解密库里的完整激活码，供已登录的本机管理页展示 / 抄录。

        激活码只以 Fernet 密文落库（密钥在本机 ``license_secret_key_path``），这里解密失败
        （密钥轮换、密文损坏）时返回 ``None``，由前端回落到 ``activationCodeHint``，
        不能让凭证问题连带把整个状态接口打挂。
        """
        if not state.encrypted_activation_code:
            return None
        try:
            return self.cipher.decrypt(state.encrypted_activation_code)
        except LicenseCryptoError:
            return None

    def _resolve_signed_lease_dict(self, state: LicenseState) -> dict:
        if not state.signed_lease:
            return {}
        try:
            return self.verifier.verify(state.signed_lease, state.instance_id)
        except LicenseCryptoError:
            return {}

    async def _saved_delivery(self, delivered: RecoveryAttempt) -> tuple[dict[str, Any], RecoveryAttempt]:
        snapshot = await self._run_local(self._credential_snapshot)
        attempt = await self._run_local(self._read_attempt, snapshot)
        if attempt is None or attempt.phase != "ack_pending" or attempt.attempt_id != delivered.attempt_id:
            raise _ObsoleteResponse()
        return snapshot, attempt

    def _resolve_effective_license_status(
        self,
        state: LicenseState,
        *,
        signed_lease: dict,
        now: datetime,
    ) -> tuple[str, str | None, bool]:
        """推算面板用的有效状态 / 错误文案 / 是否已验证通过。

        判定本身在 ``status_view.decide_effective_status``（纯函数，可单测）；这里只负责
        提供实例状态、落状态记录、以及最后一步「本地校验失败 → INVALID」。
        """
        lease_expires = signed_timestamp(signed_lease, "expiresAt") or aware(state.lease_expires_at)
        effective_status, effective_error = decide_effective_status(
            base_status=state.status,
            base_error=state.last_error,
            signed_lease=signed_lease,
            now=now,
            skew_seconds=self.settings.license_clock_skew_seconds,
            lease_expires=lease_expires,
            license_required=self.settings.license_required,
            startup_pending=self._startup_validation_pending,
        )
        self._record_status(effective_status)
        allowed = self._verified_access(state)
        effective_status, effective_error = downgrade_if_unverified(effective_status, effective_error, verified=allowed)
        return effective_status, effective_error, allowed

    def _lease_features_and_products(
        self,
        state: LicenseState,
        *,
        signed_lease: dict,
        allowed: bool,
    ) -> tuple[list, list[dict]]:
        """兼容入口：实现见 ``status_view.lease_features_and_products``。"""
        return lease_features_and_products(
            signed_lease=signed_lease,
            cached_feature_set=state.feature_set,
            allowed=allowed,
        )

    def _still_current(self, snapshot: dict[str, Any]) -> None:
        with self.database.session_factory() as database:
            self._expect_state(self._state(database), snapshot)
