"""授权生命周期：监听器、状态记录、启动/停止、周期心跳调度。"""
from __future__ import annotations

import asyncio
import time
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from .crypto import (
    LicenseCryptoError,
    parse_timestamp,
)
from .endpoints import LICENSE_RETRY_SECONDS
from .lease import (
    ACCESS_STATES,
    CLOCK_CHECK_SECONDS,
    LEGACY_REJECTION_RECHECKS,
    RETRY_DELAYS,
    STATUS_LABELS,
    logger,
)
from .lifecycle import (
    aware,
)
from .responses import (
    LicenseClientError,
)
from ...platform.contracts.license_contract import TERMINAL_STATES
from ...platform.database.models import LicenseState
from ...platform.runtime.async_work import durable_work

if TYPE_CHECKING:

    class _LicenseLifecycleHost:
        """宿主（LicenseService）提供的属性/方法；运行期由组合类提供。"""

        BINDING_CONFIRM_THROTTLE_SECONDS: Any = None
        _clock_problem: Any = None
        _clock_sample_outside_window: Any = None
        _credential_snapshot: Any = None
        _endpoint_pool: Any = None
        _error_code: Any = None
        _event_failures: Any = None
        _event_lock: Any = None
        _instance_id: Any = None
        _last_binding_confirm_at: Any = None
        _legacy_rechecks_remaining: Any = None
        _loop: Any = None
        _mark_access_expired: Any = None
        _mark_binding_released: Any = None
        _mark_instance_conflict: Any = None
        _mark_revoked: Any = None
        _next_attempt: Any = None
        _observed_status: Any = None
        _owns_process_lock: Any = None
        _payload: Any = None
        _process_lock: Any = None
        _rate_limited_until: Any = None
        _read_bound_lease: Any = None
        _retry_task: Any = None
        _schedule_changed: Any = None
        _schedule_loop: Any = None
        _startup_validation_pending: Any = None
        _status_listeners: Any = None
        _stop: Any = None
        _task: Any = None
        database: Any = None
        event_log: Any = None
        heartbeat: Any = None
        recover: Any = None
        settings: Any = None
        verifier: Any = None

else:
    _LicenseLifecycleHost = object


class LicenseLifecycleMixin(_LicenseLifecycleHost):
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

    def _activation_credentials(self) -> tuple[bool, str | None, str]:
        with self.database.session_factory() as database:
            state = self._state(database)
            return (bool(state.license_id), state.encrypted_activation_code, state.activation_email or "")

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
