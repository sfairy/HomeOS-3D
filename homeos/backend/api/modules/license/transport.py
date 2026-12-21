"""授权网络传输：激活、心跳续租、恢复、重试与状态迁移。"""
from __future__ import annotations

import asyncio
import json
import secrets
import time
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import httpx

from .attempt import RecoveryAttempt
from .crypto import (
    RECOVERY_PROFILE,
    LicenseCryptoError,
    parse_timestamp,
)
from .endpoints import LICENSE_RETRY_SECONDS
from .lease import (
    CLOCK_CHECK_SECONDS,
    CLOCK_FAST,
    MANUAL_ACTIVATION_REQUIRED,
    RATE_LIMIT_COOLDOWN_SECONDS,
    RETRY_DELAYS,
    _ObsoleteResponse,
    lease_product_edition,
    logger,
)
from .lifecycle import (
    aware,
)
from .responses import (
    LicenseClientError,
    authenticated_error,
    business_error,
    ingress_rate_limit,
    is_legacy_capability_probe,
    valid_success,
)
from ...platform.contracts.license_contract import TERMINAL_STATES
from ...platform.database.models import LicenseState

if TYPE_CHECKING:

    class _LicenseTransportHost:
        """宿主（LicenseService）在兄弟混入类上提供的属性/方法；运行期由组合类提供。"""

        _activation_credentials: Any = None
        _activation_retry_after: Any = None
        _clock_problem: Any = None
        _clock_sample: Any = None
        _decrypt_optional: Any = None
        _endpoint_pool: Any = None
        _error_code: Any = None
        _failures: Any = None
        _heartbeat_lock: Any = None
        _legacy_rechecks_remaining: Any = None
        _log_event: Any = None
        _manual_retry_after: Any = None
        _next_attempt: Any = None
        _payload: Any = None
        _prepare_check: Any = None
        _probe_again_at: Any = None
        _process_lock: Any = None
        _rate_limited_until: Any = None
        _read_bound_lease: Any = None
        _record_failure: Any = None
        _record_online_success: Any = None
        _record_status: Any = None
        _retry_task: Any = None
        _run_durable: Any = None
        _run_local: Any = None
        _saved_delivery: Any = None
        _scheduled_wait_seconds: Any = None
        _server_capabilities: Any = None
        _startup_validation_pending: Any = None
        _state: Any = None
        _still_current: Any = None
        _success_generation: Any = None
        _transport: Any = None
        _wake_schedule: Any = None
        cipher: Any = None
        database: Any = None
        invalidate_allow_cache: Any = None
        settings: Any = None
        status: Any = None
        status_async: Any = None
        transport_cipher: Any = None
        verifier: Any = None

else:
    _LicenseTransportHost = object


class LicenseTransportMixin(_LicenseTransportHost):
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
                    await self._run_local(self._mark_instance_conflict, str(error))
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
