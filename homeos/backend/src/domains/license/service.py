"""授权客户端：激活、心跳续租、租约恢复与能力门禁。"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import secrets
import threading
import time
from collections.abc import Collection
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import select

from .attempt import RecoveryAttempt
from .crypto import (
    RECOVERY_PROFILE,
    LeaseVerifier,
    LicenseCryptoError,
    LicenseTransportCipher,
    SecretCipher,
    parse_timestamp,
)
from .endpoints import LICENSE_RETRY_SECONDS, LicenseEndpointPool
from .features import (
    FEATURE_EDITOR,
    FEATURE_INTERACTION_3D,
    MODULE_FEATURES,
    active_entitlement_codes,
    expand,
    granted,
)
from .lifecycle import (
    TERMINAL_STATES as TERMINAL_STATES_VIEW,
)
from .lifecycle import (
    aware,
    cached_allow,
    decide_effective_status,
    downgrade_if_unverified,
    hardware_instance_id,
    heartbeat_seconds,
    lease_features_and_products,
    mask_email,
    signed_timestamp,
    verify_license_trust_anchors,
)
from .process_lock import LicenseProcessLock
from .responses import (
    LicenseClientError,
    authenticated_error,
    business_error,
    ingress_rate_limit,
    is_legacy_capability_probe,
    valid_success,
)
from ...config import Settings
from ...platform.core.db.database import Database
from ...platform.core.db.models import LicenseState
from ...platform.core.runtime.async_work import durable_work

# 事件日志是可选的：由 GlobalLogStore 注入；未注入时授权服务只做本地状态记录，
# 不阻塞任何流程。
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


#: 心跳间隔下限（秒）等纯计算已移到 ``heartbeat.py``；``service`` 继续对外导出这两个名字，
#: 既有调用方（``bootstrap`` / 自检脚本）无需改动。


def _heartbeat_seconds(raw: Any, default: int = 300) -> int:
    """兼容别名：实现见 ``heartbeat.heartbeat_seconds``。"""
    return heartbeat_seconds(raw, default)


TERMINAL_STATES = TERMINAL_STATES_VIEW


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


class LicenseService:
    def __init__(
        self,
        settings: Settings,
        database: Database,
        transport: httpx.AsyncBaseTransport | None,
        *,
        endpoint_pool: LicenseEndpointPool | None = None,
        event_log: EventLogLike | None = None,
        process_lock: LicenseProcessLock | None = None,
    ) -> None:
        self.settings = settings
        self.database = database
        self.event_log = event_log
        verify_license_trust_anchors(settings)
        self._event_lock = threading.RLock()
        self._observed_status = None
        self._event_failures = {}
        self.verifier = LeaseVerifier(trusted_keys=settings.license_trusted_public_keys)
        self.cipher = SecretCipher(settings.license_secret_key_path)
        self.transport_cipher = LicenseTransportCipher(
            settings.license_transport_public_key_path,
            settings.license_transport_key_id,
            settings.license_transport_public_key_sha256,
        )
        self._transport = transport
        self._endpoint_pool = endpoint_pool or LicenseEndpointPool(settings.effective_license_server_batches)
        self._task = None
        self._heartbeat_error_delay = float(RETRY_DELAYS[0])
        self._heartbeat_lock = asyncio.Lock()
        self._stop = asyncio.Event()
        self._schedule_changed = asyncio.Event()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._cached_instance_id = None
        self._startup_validation_pending = False
        self._owns_process_lock = process_lock is None
        self._process_lock = process_lock or LicenseProcessLock(settings.data_dir)
        self._retry_task = None
        self._failures = 0
        self._next_attempt = None
        self._manual_retry_after = 0.0
        self._activation_retry_after = 0.0
        self._error_code = None
        self._success_generation = 0
        self._legacy_rechecks_remaining = 0
        self._server_capabilities: tuple[bool, bool] | None = None
        self._probe_again_at = 0.0
        self._clock_sample: tuple[datetime, float] | None = None
        self._schedule_loop: asyncio.AbstractEventLoop | None = None
        self._last_binding_confirm_at = 0.0
        self._rate_limited_until = 0.0
        self._allow_cache: dict[tuple[str, int, str], tuple[float, bool]] = {}
        self._allow_cache_ttl_seconds = 2.0
        self._identity_snapshot: tuple[float, str, int] | None = None
        self._status_listeners: list[Any] = []

    def add_status_listener(self, listener) -> None:
        """注册状态变化回调；同一回调只注册一次（网关重连时不会越积越多）。"""
        with self._event_lock:
            if listener not in self._status_listeners:
                self._status_listeners.append(listener)

    def _rate_limit_remaining(self) -> float:
        return max(0.0, self._rate_limited_until - time.monotonic())

    async def _run_local(self, function, *args, **kwargs):
        return await asyncio.to_thread(function, *args, **kwargs)

    async def _run_durable(self, function, *args, **kwargs):
        return await durable_work(function, *args, **kwargs)

    def _wake_schedule(self) -> None:
        loop = self._schedule_loop or self._loop
        try:
            current = asyncio.get_running_loop()
        except RuntimeError:
            current = None
        if loop is not None and not loop.is_closed() and loop is not current:
            try:
                loop.call_soon_threadsafe(self._schedule_changed.set)
                return
            except RuntimeError:
                pass
        self._schedule_changed.set()

    def _credential_snapshot(self) -> dict[str, Any]:
        """一次性取出当前凭据代次快照，供恢复尝试与异步响应回写时做一致性校验。"""
        with self.database.session_factory() as database:
            state = self._state(database)
            lease = self._read_bound_lease(state)
            expires = lease.expires_at if lease else None
            now = datetime.now(UTC)
            return {
                "instance_id": state.instance_id,
                "license_id": state.license_id,
                "session": state.encrypted_session_token,
                "recovery": state.encrypted_recovery_token,
                "sequence": state.lease_sequence,
                "status": state.status,
                "session_id": state.session_id,
                "attempt": state.encrypted_recovery_attempt,
                "expired": bool(expires is not None and expires <= now),
                "wait": self._scheduled_wait_seconds(state, now, expires_at=expires),
            }

    BINDING_CONFIRM_THROTTLE_SECONDS = 60.0

    def _binding_needs_confirm(self) -> bool:
        with self.database.session_factory() as database:
            state = self._state(database)
            return bool(
                state.license_id
                and state.signed_lease
                and state.status
                in frozenset({"ACTIVE", "CONNECTION_WARNING", "STARTUP_VALIDATION_REQUIRED", "LEASE_EXPIRED"})
            )

    async def confirm_binding(self, *, force: bool = False) -> None:
        if not self.settings.license_required or not self._endpoint_pool.configured:
            return
        if self._rate_limit_remaining() > 0:
            return
        now = time.monotonic()
        if not force and (now - self._last_binding_confirm_at) < self.BINDING_CONFIRM_THROTTLE_SECONDS:
            return
        self._last_binding_confirm_at = now
        if not await self._run_local(self._binding_needs_confirm):
            return
        try:
            await self.heartbeat()
        except LicenseClientError as error:
            if error.is_confirmed_revocation:
                self._log_event("warning", f"""联网确认绑定失败（已吊销）：{error}""")

    def _log_event(
        self,
        level: str,
        message: str,
        *,
        context: dict[str, object] | None = None,
        details: str | None = None,
    ) -> None:
        if self.event_log is None:
            return
        try:
            self.event_log.append(level, "授权服务", "授权", message, context=context, details=details)
        except Exception as exc:
            logger.warning("授权事件写入失败 level=%s message=%s: %s", level, message, exc)

    def _record_status(self, status: str, reason: str | None = None) -> None:
        labels = STATUS_LABELS
        with self._event_lock:
            previous = self._observed_status
            if previous == status:
                return
            self._observed_status = status
            current_label = labels.get(status, f"未知状态（{status}）")
            previous_label = labels.get(previous, f"未知状态（{previous}）") if previous else None
            message = f"""授权状态：{current_label}"""
            if previous_label is not None:
                message = f"""授权状态变化：{previous_label} → {current_label}"""
            if reason:
                message += f"""；原因：{reason}"""
            level = (
                "success" if status == "ACTIVE" else "info" if status in {"DEACTIVATED", "UNACTIVATED"} else "warning"
            )
            if status in {
                "INVALID",
                "REVOKED",
                "CLOCK_ROLLBACK",
                "INSTANCE_MISMATCH",
                "RECOVERY_REQUIRED",
                "REMOTE_REJECTED",
            }:
                level = "error"
            self._log_event(
                level,
                message,
                context={"code": f"LICENSE_STATE_{status}"[:128], "reason": reason, "eventType": "状态变化"},
            )
            listeners = tuple(self._status_listeners)
        for listener in listeners:
            try:
                listener(status)
            except Exception as exc:
                logger.warning("授权状态监听器执行失败 status=%s: %s", status, exc)

    def _record_failure(
        self, operation: str, error: Exception | str, *, sensitive_values: tuple[str, ...] = ()
    ) -> None:
        reason = str(error)
        for value in sorted(set(sensitive_values), key=len, reverse=True):
            if not value:
                continue
            reason = reason.replace(value, "***")
        with self._event_lock:
            now = time.monotonic()
            failure = self._event_failures.setdefault(operation, {"count": 0, "logged_at": None, "reason": None})
            failure["count"] += 1
            if failure["reason"] == reason and failure["logged_at"] is not None and now - failure["logged_at"] < 300:
                return
            failure.update(logged_at=now, reason=reason)
            status_code = getattr(error, "status_code", None)
            suffix = f"""，HTTP {status_code}""" if status_code else ""
            diagnostic_code = str(getattr(error, "code", "") or "LICENSE_OPERATION_FAILED")[:128]
            self._log_event(
                "error" if operation in {"激活", "本地校验"} else "warning",
                f"""授权{operation}失败（累计 {failure["count"]} 次{suffix}）：{reason}""",
                context={
                    "eventType": "授权操作",
                    "code": "LICENSE_OPERATION_FAILED",
                    "diagnostic_code": diagnostic_code,
                    "operation": operation,
                    "chinese_reason": reason[:512],
                    "hint": "核对激活码与本机时间、网络；持续失败时携带诊断代码联系厂商。",
                },
            )

    def _record_online_success(self, operation: str) -> None:
        self._rate_limited_until = 0.0
        with self._event_lock:
            failures = [
                (name, self._event_failures.pop(name)) for name in ("心跳", "租约恢复") if name in self._event_failures
            ]
            if failures:
                counts = "、".join(f"""{name}失败 {failure["count"]} 次""" for name, failure in failures)
                self._log_event("success", f"""授权连接已恢复，{operation}成功；此前{counts}。""")
            if operation == "激活":
                self._event_failures.pop("激活", None)
                self._log_event(
                    "success",
                    "授权激活成功。",
                    context={
                        "eventType": "授权操作",
                        "code": "LICENSE_OPERATION_COMPLETED",
                        "operation": operation,
                        "chinese_reason": "激活成功。",
                    },
                )

    def _record_local_success(self) -> None:
        with self._event_lock:
            failure = self._event_failures.pop("本地校验", None)
            if failure:
                self._log_event("success", f"""授权本地校验已恢复；此前校验失败 {failure["count"]} 次。""")

    def _raise_credential_error(self, error: LicenseClientError) -> None:
        if error.requires_rebind:
            self._mark_binding_released(str(error))
        elif error.is_instance_mismatch:
            self._mark_instance_conflict(str(error))
        elif error.is_access_expired:
            self._mark_access_expired(str(error))
            raise LicenseClientError(str(error), status_code=error.status_code, code="ACCESS_EXPIRED") from error
        elif error.is_confirmed_revocation:
            self._mark_revoked(str(error), error.code or "LICENSE_REVOKED")
            raise LicenseClientError(str(error), status_code=error.status_code, code=error.code) from error
        else:
            return
        raise LicenseClientError(str(error), status_code=error.status_code, code=error.code) from error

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

    def _activation_credentials(self) -> tuple[bool, str | None, str]:
        with self.database.session_factory() as database:
            state = self._state(database)
            return (bool(state.license_id), state.encrypted_activation_code, state.activation_email or "")

    @asynccontextmanager
    async def _credential_operation(self):
        async with self._heartbeat_lock:
            temporary = self._process_lock.fd is None
            if temporary:
                self._process_lock.acquire()
            try:
                yield
            finally:
                if temporary:
                    self._process_lock.release()

    def _state(self, database) -> LicenseState:
        state = database.scalar(select(LicenseState).limit(1))
        instance_id = self._instance_id()
        if state is None:
            state = LicenseState(id=1, instance_id=instance_id)
            database.add(state)
            database.commit()
            database.refresh(state)
        elif state.instance_id != instance_id:
            state.instance_id = instance_id
            state.lease_id = None
            state.session_id = None
            state.lease_sequence = 0
            state.signed_lease = None
            state.encrypted_session_token = None
            state.encrypted_recovery_token = None
            state.encrypted_recovery_attempt = None
            state.lease_issued_at = None
            state.lease_expires_at = None
            state.status = "INSTANCE_CHANGED" if state.license_id else "UNACTIVATED"
            state.last_error = "本机安装标识已变化，需要重新激活授权。" if state.license_id else None
            self._error_code = "INSTANCE_CHANGED" if state.license_id else None
            database.commit()
            self._record_status(state.status, state.last_error)
        return state

    async def start(self) -> None:
        if self._task is not None and not self._task.done():
            return
        self._process_lock.acquire()
        self._loop = asyncio.get_running_loop()
        await self._run_local(self._prepare_start)
        if self._endpoint_pool.configured:
            self._stop.clear()
            self._task = asyncio.create_task(self._heartbeat_loop(), name="license-heartbeat")
            self._task.add_done_callback(self._on_heartbeat_done)

    def _prepare_start(self) -> None:
        """启动准备：读取并校验本地状态、算好首次尝试时刻。"""
        with self.database.session_factory() as database:
            state = self._state(database)
            self._validate_saved_state(state, database)
            self._startup_validation_pending = bool(
                self.settings.license_required
                and state.license_id
                and state.signed_lease
                and state.status not in TERMINAL_STATES
            )
            self._legacy_rechecks_remaining = (
                LEGACY_REJECTION_RECHECKS
                if self.settings.license_required
                and state.status == "REMOTE_REJECTED"
                and state.license_id
                and state.encrypted_recovery_token
                else 0
            )
            self._record_status("STARTUP_VALIDATION_REQUIRED" if self._startup_validation_pending else state.status)
        if self._startup_validation_pending or self._legacy_rechecks_remaining:
            self._next_attempt = time.monotonic()

    async def stop(self) -> None:
        self._stop.set()
        self._wake_schedule()
        tasks = [task for task in (self._task, self._retry_task) if task is not None]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._task = None
        self._loop = None
        self._schedule_loop = None
        if self._owns_process_lock:
            self._process_lock.release()

    def _defer_clock_check(self) -> None:
        self._next_attempt = max(self._next_attempt or 0, time.monotonic() + CLOCK_CHECK_SECONDS)

    def _prepare_check(self, *, recover: bool, manual: bool) -> dict | None:
        with self.database.session_factory() as database:
            state = self._state(database)
            clock_locked = state.status == "CLOCK_ROLLBACK"
            legacy_recheck = (
                state.status == "REMOTE_REJECTED" and not manual and self._legacy_rechecks_remaining > 0
            )
            manual_recheck = manual and state.status in {"REMOTE_REJECTED", "RECOVERY_REQUIRED"}
            if state.status in TERMINAL_STATES:
                if not ((recover or clock_locked) or legacy_recheck or manual_recheck):
                    return self._payload(state)
            if manual and not state.license_id:
                return self._payload(state)
            lease = self._read_bound_lease(state)
            now = datetime.now(UTC)
            problem = self._clock_problem(state, lease.issued_at, now) if lease else None
            if clock_locked and (
                not state.encrypted_recovery_token or not lease or self._clock_sample_outside_window(now)
            ):
                self._defer_clock_check()
                return self._payload(state)
            if problem:
                self._defer_clock_check()
                if state.status in ACCESS_STATES | {"LEASE_EXPIRED"}:
                    state.status = "CLOCK_ROLLBACK"
                    state.last_error = problem
                    database.commit()
                    self._wake_schedule()
                return self._payload(state)
            if (
                manual
                and state.status in ACCESS_STATES | {"LEASE_EXPIRED"}
                and state.signed_lease
                and not lease
            ):
                self._validate_saved_state(state, database)
                return self._payload(state)
            if legacy_recheck:
                self._legacy_rechecks_remaining -= 1
            return None

    def _validate_saved_state(self, state: LicenseState, database) -> None:
        if not state.signed_lease or state.status in TERMINAL_STATES | {"UNACTIVATED"}:
            return
        try:
            body = self.verifier.verify(state.signed_lease, state.instance_id)
            if body["leaseSequence"] != state.lease_sequence:
                raise LicenseCryptoError("本地租约序号与签名租约不一致。")
            if (
                body["activationCodeId"] != state.license_id
                or body["leaseId"] != state.lease_id
                or body["sessionId"] != state.session_id
            ):
                raise LicenseCryptoError("本地授权会话与签名租约不一致。")
            expires = parse_timestamp(body["expiresAt"])
            now = datetime.now(UTC)
            if parse_timestamp(body["issuedAt"]) > now + timedelta(seconds=self.settings.license_clock_skew_seconds):
                state.status = "CLOCK_ROLLBACK"
                state.last_error = "检测到系统时间回拨，请校准系统时间后重新验证授权。"
            else:
                if state.status != "RECOVERY_RETRY":
                    state.status = "ACTIVE" if expires > now else "LEASE_EXPIRED"
                state.last_verified_at = now
                state.last_error = None
        except LicenseCryptoError as error:
            if "当前实例" in str(error):
                state.status = "INSTANCE_CHANGED"
                state.last_error = "本机安装标识已变化，需要重新激活授权。"
            else:
                state.status = "INVALID"
                state.last_error = str(error)
            self._record_failure("本地校验", error, sensitive_values=(state.signed_lease,))
        database.commit()
        self._record_status(state.status)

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

    async def _negotiate(self) -> tuple[bool, bool]:
        if self._server_capabilities is None or time.monotonic() >= self._probe_again_at:
            capabilities = await self._post("/v2/capabilities", {})
            self._server_capabilities = (
                capabilities["recoverAttemptV1"],
                capabilities["encryptedErrorsV1"],
            )
            self._probe_again_at = time.monotonic() + LICENSE_RETRY_SECONDS
        return self._server_capabilities

    async def _post(self, path: str, payload: dict) -> dict:
        candidates = self._endpoint_pool.candidates()
        if not self._endpoint_pool.configured:
            raise LicenseClientError("尚未配置授权服务器地址。")
        if not candidates:
            raise LicenseClientError("授权服务器暂时不可用，请稍后重试。")
        last_failure: LicenseClientError | None = None
        attempts: list[str] = []
        probe = path == "/v2/capabilities"
        legacy_origin = False
        profile = RECOVERY_PROFILE if ("recoveryAttemptId" in payload or "ackRecoveryAttemptId" in payload) else None
        strict_errors = payload.get("acceptEncryptedErrors") == 1
        async with httpx.AsyncClient(
            transport=self._transport,
            timeout=self.settings.license_request_timeout_seconds,
            follow_redirects=False,
        ) as client:
            for index, endpoint in enumerate(candidates, 1):
                sent = {**payload, "nonce": secrets.token_urlsafe(24)} if (probe or profile) else payload
                request_payload, response_key = self.transport_cipher.encrypt_request(sent, path, profile)
                status: int | None = None
                parsed: object = None
                reason: str | None = None
                code = "LICENSE_RESPONSE_INVALID"
                try:
                    response = await client.post(f"{endpoint.base_url}{path}", json=request_payload)
                    status = response.status_code
                    if 300 <= status < 400:
                        reason = "重定向"
                    elif status >= 500:
                        reason = "线路或服务不可用"
                        code = "LICENSE_SERVER_UNAVAILABLE"
                    elif not response.content:
                        reason = "空响应"
                    try:
                        parsed = response.json()
                    except (ValueError, RecursionError):
                        reason = "非 JSON" if reason is None else reason
                    if 400 <= status < 500:
                        now = datetime.now(UTC)
                        retry_after = response.headers.get("Retry-After", "")
                        if (
                            probe
                            and is_legacy_capability_probe(status, parsed)
                            and response.headers.get("content-type", "").split(";")[0].strip().lower()
                            == "application/json"
                        ):
                            legacy_origin = legacy_origin or endpoint.batch == "direct"
                            attempts.append(f"{endpoint.batch} #{index} HTTP {status} 能力入口缺失")
                            last_failure = LicenseClientError(
                                "能力入口尚未得到授权源站确认。", status_code=404, code=code
                            )
                            continue
                        denial: LicenseClientError | None = None
                        if strict_errors:
                            if isinstance(parsed, dict) and any(
                                key in parsed for key in ("ciphertext", "keyId", "iv", "profile")
                            ):
                                try:
                                    body = self.transport_cipher.decrypt_response(parsed, path, response_key, profile)
                                    denial = authenticated_error(path, status, body, sent, retry_after, now)
                                except LicenseCryptoError:
                                    reason = "无法认证拒绝响应"
                            elif status == 429:
                                denial = ingress_rate_limit(retry_after, now)
                        elif status == 429:
                            denial = ingress_rate_limit(retry_after, now)
                        else:
                            denial = business_error(path, status, parsed, retry_after, now)
                        if denial is None and status == 429:
                            denial = ingress_rate_limit(retry_after, now)
                        if denial is not None:
                            denial.line_attempts = (
                                *attempts, f"{endpoint.batch} #{index} HTTP {status} 已识别业务响应"
                            )
                            raise denial
                        reason = reason or "未识别的拒绝响应"
                    elif 200 <= status < 300 and isinstance(parsed, dict):
                        decoded: dict | None = None
                        try:
                            decoded = self.transport_cipher.decrypt_response(parsed, path, response_key, profile)
                        except LicenseCryptoError:
                            reason = "无法认证响应"
                        if decoded is not None and valid_success(path, sent, decoded):
                            if attempts:
                                operation = {
                                    "/v2/capabilities": "能力探测",
                                    "/v2/activate": "激活",
                                    "/v2/heartbeat": "心跳",
                                    "/v2/recover": "租约恢复",
                                }[path]
                                await self._run_local(
                                    self._log_event,
                                    "warning",
                                    f"授权{operation}已切换线路。",
                                    context={
                                        "phase": "license-operation",
                                        "operation": "授权" + operation,
                                        "code": "LICENSE_ENDPOINT_FAILOVER",
                                        "attemptCount": len(attempts) + 1,
                                    },
                                    details="\n".join(
                                        [*attempts, f"{endpoint.batch} #{index} HTTP {status} 成功"]
                                    ),
                                )
                            return decoded
                        reason = "授权响应字段不完整" if decoded is not None else reason or "无法认证响应"
                    elif reason is None:
                        reason = "未预期的响应状态"
                except httpx.HTTPError as error:
                    timeout = isinstance(error, httpx.TimeoutException)
                    reason = "连接超时" if timeout else "连接失败"
                    code = "NETWORK_TIMEOUT" if timeout else "NETWORK_UNAVAILABLE"
                self._endpoint_pool.mark_failed(endpoint.base_url)
                attempts.append(f"{endpoint.batch} #{index} HTTP {status if status is not None else '-'} {reason}")
                message = (
                    "授权服务器响应格式无效。"
                    if code == "LICENSE_RESPONSE_INVALID"
                    else "无法连接授权服务器。"
                )
                last_failure = LicenseClientError(message, status_code=status, code=code)
        if legacy_origin:
            return {"recoverAttemptV1": False, "encryptedErrorsV1": False}
        if last_failure is None:
            raise LicenseClientError("无法连接授权服务器。", code="NETWORK_UNAVAILABLE")
        last_failure.line_attempts = tuple(attempts)
        raise last_failure

    def _expect_state(self, state: LicenseState, snapshot: dict[str, Any]) -> None:
        if (
            state.instance_id != snapshot["instance_id"]
            or state.license_id != snapshot["license_id"]
            or state.encrypted_session_token != snapshot["session"]
            or state.encrypted_recovery_token != snapshot["recovery"]
            or state.lease_sequence != snapshot["sequence"]
            or state.session_id != snapshot["session_id"]
            or state.encrypted_recovery_attempt != snapshot.get("attempt")
        ):
            raise _ObsoleteResponse()

    def _still_current(self, snapshot: dict[str, Any]) -> None:
        with self.database.session_factory() as database:
            self._expect_state(self._state(database), snapshot)

    def _read_attempt(self, snapshot: dict[str, Any]) -> RecoveryAttempt | None:
        if snapshot["attempt"] is None:
            return None
        row = RecoveryAttempt.open(self.cipher, snapshot["attempt"])
        if (
            not isinstance(snapshot["recovery"], str)
            or row.license_id != snapshot["license_id"]
            or row.instance_id != snapshot["instance_id"]
            or (
                row.phase == "intent"
                and (
                    row.sequence != snapshot["sequence"]
                    or row.source_tag != row.credential_tag(snapshot["recovery"])
                )
            )
            or (
                row.phase == "ack_pending"
                and (
                    row.target_session != snapshot["session_id"]
                    or row.sequence >= snapshot["sequence"]
                )
            )
        ):
            raise LicenseCryptoError("恢复操作与本地凭证代次不一致。")
        return row

    def _begin_attempt(self, snapshot: dict[str, Any], capabilities: tuple[bool, bool]) -> tuple[dict[str, Any], RecoveryAttempt]:
        attempt = RecoveryAttempt.new(snapshot, *capabilities)
        sealed = attempt.seal(self.cipher)
        with self.database.session_factory() as database:
            state = self._state(database)
            self._expect_state(state, snapshot)
            state.encrypted_recovery_attempt = sealed
            database.commit()
        return ({**snapshot, "attempt": sealed}, attempt)

    async def _attempt_request(
        self,
        path: str,
        body: dict[str, Any],
        snapshot: dict[str, Any],
        attempt: RecoveryAttempt,
        *,
        confirm: bool = False,
    ) -> dict:
        if attempt.encrypted_errors:
            body["acceptEncryptedErrors"] = 1
        payload = {**body, "clientVersion": self.settings.version, "nonce": secrets.token_urlsafe(24)}
        try:
            response = await self._post(path, payload)
            return await self._run_local(
                self._apply_response, response, expected=snapshot, attempt=attempt, confirm=confirm
            )
        except LicenseClientError as error:
            await self._run_local(self._still_current, snapshot)
            message = str(error)
            for value in (
                attempt.attempt_id,
                body.get("recoveryToken"),
                body.get("sessionToken"),
                snapshot["attempt"],
                snapshot["recovery"],
                snapshot["session"],
                attempt.original,
            ):
                if value:
                    message = message.replace(str(value), "***")
            if message != str(error):
                raise LicenseClientError(
                    message,
                    status_code=error.status_code,
                    code=error.code,
                    retry_after=error.retry_after,
                    line_attempts=error.line_attempts,
                ) from error
            raise

    async def _receive_delivery(self, snapshot: dict[str, Any], attempt: RecoveryAttempt) -> dict:
        source = await self._run_local(self.cipher.decrypt, attempt.original or snapshot["recovery"])
        body = {
            "recoveryToken": source,
            "instanceId": attempt.instance_id,
            "leaseSequence": attempt.sequence,
        }
        if attempt.mode == "enhanced":
            body["recoveryAttemptId"] = attempt.attempt_id
        return await self._attempt_request("/v2/recover", body, snapshot, attempt)

    async def _saved_delivery(self, delivered: RecoveryAttempt) -> tuple[dict[str, Any], RecoveryAttempt]:
        snapshot = await self._run_local(self._credential_snapshot)
        attempt = await self._run_local(self._read_attempt, snapshot)
        if attempt is None or attempt.phase != "ack_pending" or attempt.attempt_id != delivered.attempt_id:
            raise _ObsoleteResponse()
        return snapshot, attempt

    async def _confirm_attempt(self, snapshot: dict[str, Any], attempt: RecoveryAttempt) -> dict:
        session = await self._run_local(self.cipher.decrypt, snapshot["session"])
        body = {
            "sessionToken": session,
            "leaseSequence": snapshot["sequence"],
            "ackRecoveryAttemptId": attempt.attempt_id,
        }
        result = await self._attempt_request("/v2/heartbeat", body, snapshot, attempt, confirm=True)
        await self._run_local(self._record_online_success, "租约恢复")
        return result

    def _apply_response(
        self,
        response: dict,
        *,
        activation_code_hint: str | None = None,
        activation_code: str | None = None,
        email: str | None = None,
        account_name: str | None = None,
        expected: dict[str, Any] | None = None,
        attempt: RecoveryAttempt | None = None,
        confirm: bool = False,
    ) -> dict:
        signed_lease = response.get("signedLease", "")
        with self.database.session_factory() as database:
            state = self._state(database)
            if expected is not None:
                self._expect_state(state, expected)
            enhanced = attempt is not None and attempt.mode == "enhanced"
            if enhanced:
                assert attempt is not None
                request_field = "ackRecoveryAttemptId" if confirm else "recoveryAttemptId"
                path = "/v2/heartbeat" if confirm else "/v2/recover"
                if not valid_success(path, {request_field: attempt.attempt_id}, response):
                    raise LicenseClientError("授权恢复回执不匹配。", code="LICENSE_RESPONSE_INVALID")
            try:
                payload = self.verifier.verify(signed_lease, state.instance_id)
            except LicenseCryptoError as error:
                state.status = "INSTANCE_MISMATCH" if "当前实例" in str(error) else "INVALID"
                state.last_error = str(error)
                database.commit()
                self._record_status(state.status)
                self._record_failure("本地校验", error, sensitive_values=(signed_lease,))
                raise LicenseClientError(str(error)) from error
            features = payload.get("features")
            if not isinstance(features, list) or not all(isinstance(item, str) for item in features):
                problem = "授权服务器返回的权益列表无效。"
                state.status = "INVALID"
                state.last_error = problem
                database.commit()
                self._record_status("INVALID", problem)
                raise LicenseClientError(problem)
            for token_key in ("sessionToken", "recoveryToken"):
                if token_key in response and (
                    not isinstance(response[token_key], str) or not response[token_key].strip()
                ):
                    raise LicenseClientError("授权服务器返回的凭证格式无效。", code="LICENSE_RESPONSE_INVALID")
            expires_at = parse_timestamp(payload["expiresAt"])
            issued_at = parse_timestamp(payload["issuedAt"])
            lease_sequence = payload["leaseSequence"]
            if enhanced:
                assert attempt is not None
                if lease_sequence <= state.lease_sequence:
                    self._next_attempt = max(self._next_attempt or 0, time.monotonic() + RETRY_DELAYS[0])
                    self._wake_schedule()
                    raise _ObsoleteResponse()
                claims = response.get("lease")
                if isinstance(claims, dict) and any(
                    claims.get(field) != payload[field]
                    for field in ("activationCodeId", "instanceId", "leaseSequence", "sessionId", "leaseId")
                ):
                    raise LicenseClientError("签名租约与恢复回执不匹配。", code="LICENSE_RESPONSE_INVALID")
                if confirm:
                    if (
                        payload["sessionId"] != state.session_id
                        or payload["sessionId"] != attempt.target_session
                        or "sessionToken" in response
                        or "recoveryToken" in response
                    ):
                        raise LicenseClientError("确认回执的会话不匹配。", code="LICENSE_RESPONSE_INVALID")
                elif attempt.phase == "ack_pending":
                    if (
                        payload["sessionId"] != attempt.target_session
                        or response["recoveryAttemptExpiresAt"] != attempt.deadline
                        or response["sessionToken"] != self._decrypt_optional(state.encrypted_session_token)
                        or response["recoveryToken"] != self._decrypt_optional(state.encrypted_recovery_token)
                    ):
                        raise LicenseClientError("补领结果与已保存的凭证代次不匹配。", code="LICENSE_RESPONSE_INVALID")
                elif (
                    payload["sessionId"] == state.session_id
                    or response["recoveryToken"] == self._decrypt_optional(state.encrypted_recovery_token)
                    or response["sessionToken"] == response["recoveryToken"]
                ):
                    raise LicenseClientError("换代回执未更换会话。", code="LICENSE_RESPONSE_INVALID")
            now = datetime.now(UTC)
            if activation_code_hint is None and state.license_id and payload["activationCodeId"] != state.license_id:
                problem = "授权服务器返回的授权标识与当前租约不一致。"
                state.status = "INVALID"
                state.last_error = problem
                database.commit()
                self._record_status("INVALID", problem)
                raise LicenseClientError(problem)
            if (
                payload["activationCodeId"] == state.license_id
                and lease_sequence <= state.lease_sequence
                and state.signed_lease != signed_lease
            ):
                problem = "授权服务器返回了未递增的租约序号。"
                state.status = "INVALID"
                state.last_error = problem
                database.commit()
                self._record_status("INVALID", problem)
                raise LicenseClientError(problem)
            raw_server_time = response.get("serverTime")
            try:
                server_time = parse_timestamp(raw_server_time) if isinstance(raw_server_time, str) else None
            except LicenseCryptoError:
                server_time = None
            if server_time is not None and server_time < issued_at:
                server_time = None
            if enhanced and server_time is None:
                raise LicenseClientError("授权恢复回包缺少有效的服务器时间。", code="LICENSE_RESPONSE_INVALID")
            skew = timedelta(seconds=self.settings.license_clock_skew_seconds)
            ahead = bool(
                server_time is not None
                and server_time < expires_at
                and (now - server_time) > skew
                and (enhanced or expires_at <= now or state.status == "CLOCK_ROLLBACK")
            )
            if (server_time is not None and expires_at <= server_time) or (
                expires_at <= now and not ahead
            ):
                problem = "授权服务器返回了已到期租约。"
                state.status = "INVALID"
                state.last_error = problem
                database.commit()
                self._record_status("INVALID", problem)
                raise LicenseClientError(problem)
            clock_problem = CLOCK_FAST if ahead else self._clock_problem(state, issued_at, now)
            if enhanced and not confirm:
                assert attempt is not None
                original = attempt.original or state.encrypted_recovery_token
                if original is None:
                    raise LicenseClientError("没有可用的恢复凭证，请重新激活。", code="CREDENTIAL_MISSING")
                deadline = response.get("recoveryAttemptExpiresAt")
                if not isinstance(deadline, str) or not deadline:
                    raise LicenseClientError("授权恢复回包缺少有效期。", code="LICENSE_RESPONSE_INVALID")
                state.encrypted_recovery_attempt = attempt.delivered(
                    original, payload["sessionId"], deadline
                ).seal(self.cipher)
            elif activation_code_hint or attempt is not None:
                state.encrypted_recovery_attempt = None
            state.license_id = payload["activationCodeId"]
            state.lease_id = payload["leaseId"]
            state.session_id = payload["sessionId"]
            state.lease_sequence = lease_sequence
            state.signed_lease = signed_lease
            state.lease_issued_at = issued_at
            state.lease_expires_at = expires_at
            state.product_edition = lease_product_edition(payload)
            state.feature_set = json.dumps(features, separators=(",", ":"))
            state.heartbeat_interval_seconds = max(30, int(response.get("heartbeatIn", 300)))
            if "sessionToken" in response:
                state.encrypted_session_token = self.cipher.encrypt(response["sessionToken"])
            if "recoveryToken" in response:
                state.encrypted_recovery_token = self.cipher.encrypt(response["recoveryToken"])
            if activation_code_hint is not None:
                state.activation_code_hint = activation_code_hint
            if activation_code:
                state.encrypted_activation_code = self.cipher.encrypt(activation_code)
            if email:
                state.activation_email = email
            if account_name:
                state.activated_by = account_name
            if clock_problem:
                state.status = "CLOCK_ROLLBACK"
                state.last_error = clock_problem
            else:
                state.status = "ACTIVE"
                state.last_error = None
                state.last_heartbeat_at = now
                state.last_verified_at = max(aware(state.last_verified_at) or now, now)
                state.deactivated_at = None
                if state.activated_at is None:
                    state.activated_at = now
            database.commit()
            self._startup_validation_pending = False
            self._legacy_rechecks_remaining = 0
            if clock_problem:
                self._clock_sample = (server_time, time.monotonic()) if server_time is not None else None
                self._next_attempt = time.monotonic() + CLOCK_CHECK_SECONDS
                self._error_code = "CLOCK_INVALID"
                self._record_status(state.status, clock_problem)
                self._wake_schedule()
                if enhanced and not confirm:
                    return self._payload(state)
                raise LicenseClientError(clock_problem, code="CLOCK_INVALID")
            self._clock_sample = None
            if not enhanced or confirm:
                self._failures = 0
                self._next_attempt = None
                self._error_code = None
            self.invalidate_allow_cache()
            self._success_generation += 1
            self._wake_schedule()
            return self._payload(state)

    async def activate(self, activation_code: str, email: str | None = None, account_name: str | None = None) -> dict:
        async with self._credential_operation():
            return await self._activate_unlocked(activation_code, email, account_name)

    async def _activate_unlocked(
        self, activation_code: str, email: str | None = None, account_name: str | None = None
    ) -> dict:
        if time.monotonic() < self._activation_retry_after:
            raise LicenseClientError("请求过于频繁，请稍后重试。", code="RATE_LIMITED", status_code=429)
        snapshot = await self._run_local(self._credential_snapshot)
        body = {
            "activationCode": activation_code.strip().upper(),
            "instanceId": snapshot["instance_id"],
            "product": "homeos",
            "clientVersion": self.settings.version,
            "nonce": secrets.token_urlsafe(24),
        }
        normalized_email = (email or "").strip().lower()
        if not normalized_email:
            self._record_failure("激活", "请输入购买授权时使用的邮箱。")
            raise LicenseClientError("请输入购买授权时使用的邮箱。", status_code=422)
        body["email"] = normalized_email
        normalized_account = (account_name or "").strip()
        if normalized_account:
            body["accountName"] = normalized_account
        attempt = await self._run_local(self._read_attempt, snapshot)
        if attempt is not None and attempt.mode == "enhanced" and attempt.encrypted_errors:
            body["acceptEncryptedErrors"] = 1
        try:
            try:
                response = await self._post("/v2/activate", body)
            except LicenseClientError as error:
                if not error.is_nonce_replay:
                    raise
                body["nonce"] = secrets.token_urlsafe(24)
                response = await self._post("/v2/activate", body)
            result = await self._run_local(
                self._apply_response,
                response,
                activation_code_hint=activation_code.strip()[-9:],
                activation_code=body["activationCode"],
                email=normalized_email,
                account_name=normalized_account or None,
            )
        except _ObsoleteResponse:
            return await self.status_async()
        except (LicenseClientError, LicenseCryptoError) as error:
            self._record_failure(
                "激活",
                error,
                sensitive_values=(
                    activation_code,
                    activation_code.strip(),
                    body["activationCode"],
                    email or "",
                    normalized_email,
                ),
            )
            if isinstance(error, LicenseClientError):
                if error.code == "LICENSE_RATE_LIMITED" or error.code == "RATE_LIMITED":
                    retry_after = error.retry_after
                    delay = retry_after if retry_after is not None else RATE_LIMIT_COOLDOWN_SECONDS
                    self._activation_retry_after = time.monotonic() + max(0.0, float(delay))
                    error = LicenseClientError(
                        str(error), status_code=429, code="RATE_LIMITED", retry_after=error.retry_after
                    )
                if error.is_instance_mismatch:
                    self._mark_instance_conflict(str(error))
            raise error if isinstance(error, LicenseClientError) else LicenseClientError(str(error)) from error
        self._record_online_success("激活")
        self._wake_schedule()
        return result

    async def reactivate(self, account_name: str | None = None) -> dict:
        (licensed, encrypted_activation_code, email) = await self._run_durable(self._activation_credentials)
        if not licensed:
            raise LicenseClientError(
                "当前安装尚未激活，请填写激活码完成激活。", status_code=409, code=MANUAL_ACTIVATION_REQUIRED
            )
        try:
            return await self.heartbeat()
        except LicenseClientError as error:
            if error.is_confirmed_revocation and not error.requires_rebind:
                raise
            renewal_error = error
        if not encrypted_activation_code:
            raise LicenseClientError(
                "本机没有保存激活凭证，请重新输入激活码完成激活。", status_code=409, code=MANUAL_ACTIVATION_REQUIRED
            ) from renewal_error
        try:
            activation_code = self.cipher.decrypt(encrypted_activation_code)
        except LicenseCryptoError as error:
            self._record_failure("重新激活", error, sensitive_values=(encrypted_activation_code,))
            raise LicenseClientError(
                "本机保存的激活凭证无法解密，请重新输入激活码完成激活。",
                status_code=409,
                code=MANUAL_ACTIVATION_REQUIRED,
            ) from error
        try:
            return await self.activate(activation_code, email, account_name)
        except LicenseClientError as error:
            self._record_failure("重新激活", error, sensitive_values=(activation_code, email))
            raise

    def _in_session(self, work: Any) -> Any:
        with self.database.session_factory() as database:
            return work(database, self._state(database))

    async def heartbeat(self) -> dict:
        generation = self._success_generation
        async with self._credential_operation():
            if generation != self._success_generation:
                return await self.status_async()
            blocked = await self._run_local(self._prepare_check, recover=False, manual=False)
            if blocked is not None:
                return blocked
            return await self._heartbeat_unlocked()

    async def _heartbeat_unlocked(self) -> dict:
        snapshot = await self._run_local(self._credential_snapshot)
        encrypted = snapshot["session"]
        if not encrypted:
            return await self._recover_unlocked()
        session_token = ""
        try:
            attempt = await self._run_local(self._read_attempt, snapshot)
            if attempt is not None and attempt.mode == "enhanced":
                return await self._recover_unlocked()
            errors = attempt.encrypted_errors if attempt is not None else (await self._negotiate())[1]
            session_token = await self._run_local(self.cipher.decrypt, encrypted)
            body: dict[str, Any] = {
                "sessionToken": session_token,
                "instanceId": snapshot["instance_id"],
                "leaseSequence": snapshot["sequence"],
                "clientVersion": self.settings.version,
                "nonce": secrets.token_urlsafe(24),
            }
            if errors:
                body["acceptEncryptedErrors"] = 1
            response = await self._post("/v2/heartbeat", body)
            result = await self._run_local(
                self._apply_response, response, expected=snapshot, attempt=attempt
            )
            await self._run_local(self._record_online_success, "心跳")
            return result
        except _ObsoleteResponse:
            return await self.status_async()
        except LicenseCryptoError as error:
            await self._run_local(
                self._record_failure, "心跳", error, sensitive_values=(session_token, encrypted)
            )
            await self._run_local(self._mark_failure, error)
            raise LicenseClientError(str(error), code=self._error_code) from error
        except LicenseClientError as error:
            await self._run_local(
                self._record_failure, "心跳", error, sensitive_values=(session_token, encrypted)
            )
            if error.is_confirmed_revocation:
                await self._run_local(self._mark_revoked, str(error), error.code or "LICENSE_REVOKED")
                raise
            if error.code in {"SESSION_INVALID", "SESSION_REPLACED", "LICENSE_SESSION_INVALID"} or error.is_nonce_replay:
                return await self._recover_unlocked()
            await self._run_local(self._mark_failure, error)
            raise LicenseClientError(
                str(error), status_code=error.status_code, code=self._error_code
            ) from error

    async def recover(self) -> dict:
        generation = self._success_generation
        async with self._credential_operation():
            if generation != self._success_generation:
                return await self.status_async()
            return await self._recover_unlocked(manual=False)

    async def retry_now(self) -> dict:
        """并发点击共用同一个任务，令牌轮换从不排队。"""
        if self._retry_task is not None and not self._retry_task.done():
            await asyncio.shield(self._retry_task)
            return await self.status_async()
        if time.monotonic() < self._manual_retry_after:
            return await self.status_async()
        self._manual_retry_after = time.monotonic() + 2
        self._retry_task = asyncio.create_task(self._manual_retry(), name="license-manual-retry")
        await asyncio.shield(self._retry_task)
        return await self.status_async()

    async def _manual_retry(self) -> dict | None:
        generation = self._success_generation
        async with self._credential_operation():
            if generation != self._success_generation:
                return await self.status_async()
            self._endpoint_pool.retry_failed()
            try:
                await self._recover_unlocked(manual=True)
            except LicenseClientError:
                logger.info("手动重试恢复授权失败，保持当前状态", exc_info=True)
            finally:
                self._manual_retry_after = time.monotonic() + 2
            return await self.status_async()

    async def _recover_unlocked(self, *, manual: bool = False) -> dict:
        blocked = await self._run_local(self._prepare_check, recover=True, manual=manual)
        if blocked is not None:
            return blocked
        snapshot = await self._run_local(self._credential_snapshot)
        encrypted = snapshot["recovery"]
        if not encrypted:
            await self._run_local(self._record_failure, "租约恢复", "没有可用的租约恢复凭证，请重新激活。")
            error = LicenseClientError("没有可用的租约恢复凭证，请重新激活。", code="CREDENTIAL_MISSING")
            await self._run_local(self._mark_failure, error)
            raise error
        try:
            attempt = await self._run_local(self._read_attempt, snapshot)
            if attempt is None:
                capabilities = await self._negotiate()
                snapshot, attempt = await self._run_local(self._begin_attempt, snapshot, capabilities)
            if attempt.phase == "intent":
                result = await self._receive_delivery(snapshot, attempt)
                if attempt.mode == "legacy":
                    await self._run_local(self._record_online_success, "租约恢复")
                    return result
                snapshot, attempt = await self._saved_delivery(attempt)
                try:
                    return await self._confirm_attempt(snapshot, attempt)
                except LicenseClientError as error:
                    session_denied = error.code in {"SESSION_INVALID", "SESSION_REPLACED", "LICENSE_SESSION_INVALID"}
                    deadline = attempt.deadline
                    expired = (
                        deadline is not None
                        and snapshot["status"] != "CLOCK_ROLLBACK"
                        and datetime.now(UTC) >= parse_timestamp(deadline)
                    )
                    line_fault = error.code in {
                        "NETWORK_TIMEOUT",
                        "NETWORK_UNAVAILABLE",
                        "LICENSE_RESPONSE_INVALID",
                        "LICENSE_SERVER_UNAVAILABLE",
                    }
                    if not (
                        session_denied
                        or error.code == "RECOVERY_ACK_CONFLICT"
                        or (expired and line_fault)
                    ):
                        raise
                    try_source = session_denied and not expired
                    if try_source:
                        try:
                            await self._receive_delivery(snapshot, attempt)
                            saved, delivered = await self._saved_delivery(attempt)
                            return await self._confirm_attempt(saved, delivered)
                        except LicenseClientError as error:
                            if error.code != "RECOVERY_TOKEN_INVALID":
                                raise
            else:
                return await self._confirm_attempt(snapshot, attempt)
            self._endpoint_pool.retry_failed()
            self._probe_again_at = 0
            capabilities = await self._negotiate()
            snapshot, attempt = await self._run_local(self._begin_attempt, snapshot, capabilities)
            result = await self._receive_delivery(snapshot, attempt)
            if attempt.mode == "enhanced":
                saved, delivered = await self._saved_delivery(attempt)
                return await self._confirm_attempt(saved, delivered)
            await self._run_local(self._record_online_success, "租约恢复")
            return result
        except _ObsoleteResponse:
            return await self._run_local(self.status)
        except (LicenseClientError, LicenseCryptoError) as error:
            await self._run_local(
                self._record_failure, "租约恢复", error, sensitive_values=(encrypted,)
            )
            if isinstance(error, LicenseClientError) and error.is_confirmed_revocation:
                await self._run_local(self._mark_revoked, str(error), error.code or "LICENSE_REVOKED")
                raise
            await self._run_local(self._mark_failure, error)
            raise LicenseClientError(
                str(error), status_code=getattr(error, "status_code", None), code=self._error_code
            ) from error

    def _keep_valid_session(self, reason: str) -> bool:
        with self.database.session_factory() as database:
            state = self._state(database)
            if state.status not in {"ACTIVE", "CONNECTION_WARNING", "LEASE_EXPIRED"}:
                return False
            signed_lease = state.signed_lease or ""
            instance_id = state.instance_id
        if not signed_lease:
            return False
        try:
            body = self.verifier.verify(signed_lease, instance_id)
            expires_at = parse_timestamp(body["expiresAt"])
            issued_at = parse_timestamp(body["issuedAt"])
        except (LicenseCryptoError, KeyError, TypeError, ValueError):
            return False
        now = datetime.now(UTC)
        if issued_at > now + timedelta(seconds=self.settings.license_clock_skew_seconds):
            return False
        if expires_at <= now:
            return False
        self._error_code = None
        self._next_attempt = None
        self._log_event(
            "warning",
            f"授权租约恢复失败（{reason}），但本地租约仍有效，继续提供服务。",
        )
        return True

    def _mark_revoked(self, message: str, code: str = "LICENSE_REVOKED") -> None:
        with self.database.session_factory() as database:
            state = self._state(database)
            state.status = "REVOKED"
            state.last_error = message[:1000]
            state.signed_lease = ""
            state.encrypted_recovery_attempt = None
            database.commit()
        self.invalidate_allow_cache()
        self._error_code = code or "LICENSE_REVOKED"
        self._startup_validation_pending = False
        self._next_attempt = None
        self._record_status("REVOKED")
        self._wake_schedule()

    def _mark_instance_conflict(self, message: str) -> None:
        with self.database.session_factory() as database:
            state = self._state(database)
            state.status = "INSTANCE_MISMATCH"
            state.last_error = message[:1000]
            database.commit()
        self.invalidate_allow_cache()
        self._error_code = "INSTANCE_MISMATCH"
        self._next_attempt = None
        self._record_status("INSTANCE_MISMATCH", message[:200])
        self._wake_schedule()

    def _mark_binding_released(self, message: str) -> None:
        with self.database.session_factory() as database:
            state = self._state(database)
            state.status = "INSTANCE_CHANGED"
            state.last_error = "该授权已在商店解除设备绑定，请重新激活授权。"
            database.commit()
        self.invalidate_allow_cache()
        self._error_code = "INSTANCE_CHANGED"
        self._next_attempt = None
        self._record_status("INSTANCE_CHANGED", message[:200])
        self._wake_schedule()

    def _mark_access_expired(self, message: str) -> None:
        with self.database.session_factory() as database:
            state = self._state(database)
            state.status = "ACCESS_EXPIRED"
            state.last_error = message[:1000]
            database.commit()
        self.invalidate_allow_cache()
        self._error_code = "ACCESS_EXPIRED"
        self._failures = 0
        self._startup_validation_pending = False
        self._next_attempt = time.monotonic() + LICENSE_RETRY_SECONDS
        self._record_status("ACCESS_EXPIRED", message[:200])
        self._wake_schedule()

    def _mark_failure(self, error: Exception) -> None:
        message = str(error)
        http_status = getattr(error, "status_code", None)
        code = getattr(error, "code", None)
        nonce_replay = isinstance(error, LicenseClientError) and error.is_nonce_replay
        if nonce_replay:
            code = "LICENSE_NONCE_REPLAY"
        if code in {"LICENSE_RATE_LIMITED", "RATE_LIMITED"}:
            self._rate_limited_until = time.monotonic() + RATE_LIMIT_COOLDOWN_SECONDS
            code = "LICENSE_RATE_LIMITED"
        self._failures += 1
        retry = True
        delay = 2 if http_status == 401 else RETRY_DELAYS[min(self._failures - 1, len(RETRY_DELAYS) - 1)]
        with self.database.session_factory() as database:
            state = self._state(database)
            if state.status in TERMINAL_STATES - {"RECOVERY_REQUIRED", "REMOTE_REJECTED"}:
                retry = False
                code = code or state.status
            elif isinstance(error, LicenseCryptoError) or code == "CREDENTIAL_MISSING":
                state.status = "INVALID" if isinstance(error, LicenseCryptoError) else "RECOVERY_REQUIRED"
                code = code or "CREDENTIAL_INVALID"
                retry = False
            elif http_status == 401:
                retry = state.status not in {"RECOVERY_RETRY", "RECOVERY_REQUIRED"}
                state.status = "RECOVERY_RETRY" if retry else "RECOVERY_REQUIRED"
                code = code or "RECOVERY_TOKEN_INVALID"
            elif (
                http_status is not None
                and 400 <= http_status < 500
                and http_status not in {408, 429}
                and not nonce_replay
            ):
                state.status = "REMOTE_REJECTED"
                code = code or "LICENSE_REMOTE_REJECTED"
                retry = False
            elif state.status in {"RECOVERY_RETRY", "REMOTE_REJECTED", "RECOVERY_REQUIRED"}:
                code = code or "NETWORK_UNAVAILABLE"
                retry = state.status == "RECOVERY_RETRY"
            else:
                expires = aware(state.lease_expires_at)
                state.status = "CONNECTION_WARNING" if expires and expires > datetime.now(UTC) else "LEASE_EXPIRED"
                code = code or "NETWORK_UNAVAILABLE"
            state.last_error = message[:1000]
            database.commit()
            self._record_status(state.status)
        self._error_code = code
        self._next_attempt = time.monotonic() + delay if retry else None
        self._startup_validation_pending = False
        self._wake_schedule()

    @staticmethod
    def _heartbeat_wait_seconds(
        state: LicenseState, now: datetime | None = None, *, expires_at: datetime | None = None
    ) -> float | None:
        if not state.license_id or state.status in TERMINAL_STATES:
            return None
        if state.status == "RECOVERY_RETRY":
            return 2
        if state.status == "LEASE_EXPIRED":
            return float(LICENSE_RETRY_SECONDS)
        interval = float(
            LICENSE_RETRY_SECONDS
            if state.status == "CONNECTION_WARNING"
            else max(30, state.heartbeat_interval_seconds or 300)
        )
        expires = expires_at if expires_at is not None else aware(state.lease_expires_at)
        if expires is None:
            return interval
        remaining = (expires - (now or datetime.now(UTC))).total_seconds()
        return max(0, min(interval, remaining))

    def _scheduled_wait_seconds(
        self, state: LicenseState, now: datetime | None = None, *, expires_at: datetime | None = None
    ) -> float | None:
        if not state.license_id or state.status in TERMINAL_STATES:
            return None
        if self._next_attempt is not None:
            return max(0.0, self._next_attempt - time.monotonic())
        return self._heartbeat_wait_seconds(state, now, expires_at=expires_at)

    def _can_auto_check(self) -> bool:
        return not self._prepare_check(recover=False, manual=False)

    async def _heartbeat_loop(self) -> None:
        self._schedule_loop = asyncio.get_running_loop()
        unexpected_failures = 0
        while not self._stop.is_set():
            self._schedule_changed.clear()
            snapshot = await self._run_local(self._credential_snapshot)
            try:
                await asyncio.wait_for(self._schedule_changed.wait(), timeout=snapshot["wait"])
                continue
            except TimeoutError:
                pass
            if self._stop.is_set():
                return
            snapshot = await self._run_local(self._credential_snapshot)
            if snapshot["wait"] is not None and self._schedule_changed.is_set():
                continue
            recover = bool(
                snapshot.get("attempt")
                or self._startup_validation_pending
                or snapshot["status"] in {"LEASE_EXPIRED", "CLOCK_ROLLBACK", "RECOVERY_RETRY", "REMOTE_REJECTED"}
                or snapshot["expired"]
            )
            self._endpoint_pool.retry_failed()
            try:
                if recover:
                    await self.recover()
                else:
                    await self.heartbeat()
                unexpected_failures = 0
            except LicenseClientError:
                unexpected_failures = 0
            except asyncio.CancelledError:
                raise
            except Exception as error:
                delay = float(RETRY_DELAYS[min(unexpected_failures, len(RETRY_DELAYS) - 1)])
                unexpected_failures += 1
                self._next_attempt = max(self._next_attempt or 0, time.monotonic() + delay)
                await self._run_local(
                    self._log_event,
                    "error",
                    f"授权检查发生异常（{type(error).__name__}），后台稍后重试。",
                )
                if self._stop.is_set():
                    return
                await asyncio.sleep(delay)

    def _on_heartbeat_done(self, task: asyncio.Task[None]) -> None:
        if task.cancelled() or self._stop.is_set():
            return
        error = task.exception()
        if error is not None:
            logger.error("授权心跳循环意外退出", exc_info=error)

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

        # 面板展示「这台上现在可用的码」：租约 features 与权益码的并集，再逐码过同一判定。
        # 目录里没有的未知码也如实列出（商店签了新码时便于排查），可见性由 allowed 收口。
        available_codes = granted_codes | expand(entitlement_codes)
        visible_features = [code for code in sorted(available_codes) if _granted(code)]
        return {
            "required": self.settings.license_required,
            "allowed": allowed,
            "editorAllowed": _granted(FEATURE_EDITOR),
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
        # 时间回拨只以签名租约为锚：``issuedAt`` 晚于本机就说明本机时钟落后。
        # 这里不再参考本地 ``last_verified_at`` —— 那是可写列，抹掉它就能让回拨检测失效，
        # 而签名时间戳必须拿到商店私钥才能伪造。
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
        # 快路径：最近一次租约身份 + 与 _allow_cache 相同的 2s TTL，命中则不再开
        # session（否则每条受保护请求都要多读一次 LicenseState）。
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
