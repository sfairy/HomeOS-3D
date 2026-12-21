"""Classify the current authorization server's v2 wire responses."""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime

from .crypto import LicenseCryptoError, parse_timestamp


class LicenseClientError(RuntimeError):
    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        code: str | None = None,
        retry_after: float | None = None,
        line_attempts: tuple[str, ...] = (),
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.retry_after = retry_after
        self.line_attempts = line_attempts

    @property
    def is_nonce_replay(self) -> bool:
        return self.code in {'NONCE_REPLAY', 'LICENSE_NONCE_REPLAY'}

    @property
    def is_confirmed_revocation(self) -> bool:
        return self.code in {'LICENSE_EXPIRED', 'LICENSE_REVOKED', 'LICENSE_DISABLED'}

    # 项目既有接口兼容属性（0.9.5 调用方仍在使用）。
    @property
    def requires_rebind(self) -> bool:
        return self.code == 'BINDING_RELEASED'

    @property
    def is_instance_mismatch(self) -> bool:
        return self.code == 'INSTANCE_MISMATCH'

    @property
    def is_access_expired(self) -> bool:
        return self.code == 'ACCESS_EXPIRED'


_COMMON_ERRORS = {
    (403, '商品授权有效期已结束。'): 'LICENSE_REVOKED',
    (409, '请求随机数已使用，请重新发起请求。'): 'LICENSE_NONCE_REPLAY',
    (429, '请求过于频繁，请稍后重试。'): 'LICENSE_RATE_LIMITED',
}
_RENEWAL_ERRORS = {
    (403, '实例绑定已停用。'): 'LICENSE_REVOKED',
    (403, '客户授权或激活码已停用。'): 'LICENSE_REVOKED',
    (403, '客户、激活码或实例绑定已停用。'): 'LICENSE_REVOKED',
    (403, '用户不存在或已被删除。'): 'LICENSE_REVOKED',
    (409, '客户端租约序号超前，拒绝签发新租约。'): 'LICENSE_REMOTE_REJECTED',
}
_ACTIVATION_ERRORS = {
    (401, '激活码无效或已停用。'): 'LICENSE_ACTIVATION_REJECTED',
    (401, '激活码与邮箱不匹配。'): 'LICENSE_ACTIVATION_REJECTED',
    (403, '客户授权已停用。'): 'LICENSE_REVOKED',
    (409, '旧激活码缺少安装绑定记录，请由管理员重新生成激活码。'): 'LICENSE_ACTIVATION_REJECTED',
    (409, '激活码已绑定其他安装。'): 'LICENSE_ACTIVATION_REJECTED',
    (422, '激活码不属于当前产品。'): 'LICENSE_ACTIVATION_REJECTED',
}
_SESSION_ERRORS = {
    (401, '租约会话已过期，请执行恢复。'): 'LICENSE_SESSION_INVALID',
    (401, '租约会话已被其他在线会话替换。'): 'LICENSE_SESSION_INVALID',
}
_OPERATION_ERRORS = {
    '/v2/activate': {**_ACTIVATION_ERRORS, **_RENEWAL_ERRORS, **_SESSION_ERRORS},
    '/v2/heartbeat': {**_RENEWAL_ERRORS, **_SESSION_ERRORS},
    '/v2/recover': {**_RENEWAL_ERRORS, (401, '恢复凭证无效。'): 'RECOVERY_TOKEN_INVALID'},
}


def _retry_after(value: str, now: datetime) -> float | None:
    value = value.strip()
    if value.isascii() and value.isdecimal():
        digits = value.lstrip('0')
        seconds = 300 if len(digits) > 3 else int(digits or '0')
    else:
        try:
            target = parsedate_to_datetime(value)
            if target.tzinfo is None:
                target = target.replace(tzinfo=UTC)
            seconds = (target - now).total_seconds()
        except (ValueError, TypeError, OverflowError):
            return None
    return min(300, max(0, seconds))


def is_legacy_capability_probe(status: int, parsed: object) -> bool:
    """旧版授权服务没有 /v2/capabilities：按框架默认 404 / 405 响应识别。"""
    return (status == 404 and parsed == {'detail': 'Not Found'}) or (
        status == 405 and parsed == {'detail': 'Method Not Allowed'}
    )


def business_error(
    path: str,
    status: int,
    parsed: object,
    retry_after: str,
    now: datetime,
) -> LicenseClientError | None:
    operation = _OPERATION_ERRORS.get(path)
    detail = parsed.get('detail') if isinstance(parsed, dict) else None
    if operation is None or not isinstance(detail, str):
        return None
    code = operation.get((status, detail)) or _COMMON_ERRORS.get((status, detail))
    if code:
        return LicenseClientError(
            detail,
            code=code,
            status_code=status,
            retry_after=_retry_after(retry_after, now) if code == 'LICENSE_RATE_LIMITED' else None,
        )
    return None


def has_lease_response_fields(path: str, payload: dict) -> bool:
    fields = ('signedLease',) if path == '/v2/heartbeat' else ('signedLease', 'sessionToken', 'recoveryToken')
    interval = payload.get('heartbeatIn')
    return (
        type(interval) is int
        and interval > 0
        and all(isinstance(payload.get(key), str) and payload[key].strip() for key in fields)
    )


_DENIAL_TEXT = {
    'LICENSE_DISABLED': '客户授权或激活码已停用。',
    'LICENSE_REVOKED': '实例绑定已撤销。',
    'LICENSE_EXPIRED': '商品授权有效期已结束。',
    'ACTIVATION_REJECTED': '授权后台拒绝此次激活。',
    'RECOVERY_TOKEN_INVALID': '恢复凭证无效。',
    'SESSION_INVALID': '租约会话已过期，请执行恢复。',
    'SESSION_REPLACED': '租约会话已被其他在线会话替换。',
    'LEASE_SEQUENCE_AHEAD': '客户端租约序号超前，拒绝签发新租约。',
    'NONCE_REPLAY': '请求随机数已使用，请重新发起请求。',
    'RATE_LIMITED': '请求过于频繁，请稍后重试。',
    'RECOVERY_ACK_CONFLICT': '恢复确认与当前操作不匹配。',
}

_SHARED_DENIALS = frozenset({
    (403, 'LICENSE_EXPIRED'),
    (403, 'LICENSE_REVOKED'),
    (403, 'LICENSE_DISABLED'),
    (409, 'NONCE_REPLAY'),
    (429, 'RATE_LIMITED'),
})
_WIRE_DENIALS = {
    '/v2/activate': _SHARED_DENIALS | {
        (401, 'LICENSE_DISABLED'),
        (401, 'ACTIVATION_REJECTED'),
        (409, 'ACTIVATION_REJECTED'),
        (422, 'ACTIVATION_REJECTED'),
    },
    '/v2/heartbeat': _SHARED_DENIALS | {
        (401, 'SESSION_INVALID'),
        (401, 'SESSION_REPLACED'),
        (409, 'LEASE_SEQUENCE_AHEAD'),
    },
    '/v2/recover': _SHARED_DENIALS | {
        (401, 'RECOVERY_TOKEN_INVALID'),
        (409, 'LEASE_SEQUENCE_AHEAD'),
    },
}


def authenticated_error(
    path: str,
    status: int,
    body: dict,
    sent: dict,
    retry_after: str,
    now: datetime,
) -> LicenseClientError | None:
    code = body.get('code')
    detail = body.get('detail')
    if (
        body.get('kind') != 'licenseError'
        or type(body.get('v')) is not int
        or body['v'] != 1
        or type(body.get('status')) is not int
        or body['status'] != status
        or body.get('requestNonce') != sent['nonce']
        or not isinstance(code, str)
        or not isinstance(detail, str)
        or not detail.strip()
    ):
        return None
    allowed = (status, code) in _WIRE_DENIALS.get(path, ())
    if path == '/v2/heartbeat' and 'ackRecoveryAttemptId' in sent:
        allowed = allowed or (status, code) == (409, 'RECOVERY_ACK_CONFLICT')
    if path == '/v2/recover' and 'recoveryAttemptId' in sent:
        allowed = allowed or (status, code) == (401, 'SESSION_REPLACED')
    if allowed:
        message = _DENIAL_TEXT[code]
        if code == 'ACTIVATION_REJECTED' and _OPERATION_ERRORS[path].get((status, body['detail'])) == 'LICENSE_ACTIVATION_REJECTED':
            message = body['detail']
        return LicenseClientError(
            message,
            code=code,
            status_code=status,
            retry_after=_retry_after(retry_after, now) if status == 429 else None,
        )
    return None


def ingress_rate_limit(retry_after: str, now: datetime) -> LicenseClientError:
    delay = _retry_after(retry_after, now)
    return LicenseClientError(
        _DENIAL_TEXT['RATE_LIMITED'],
        code='RATE_LIMITED',
        status_code=429,
        retry_after=delay if delay is not None else 2,
    )


def valid_success(path: str, sent: dict, body: dict) -> bool:
    if path == '/v2/capabilities':
        return (
            body.get('nonce') == sent['nonce']
            and type(body.get('recoverAttemptV1')) is bool
            and type(body.get('encryptedErrorsV1')) is bool
        )
    if not has_lease_response_fields(path, body):
        return False
    try:
        attempt = sent.get('ackRecoveryAttemptId') or sent.get('recoveryAttemptId')
        if attempt:
            if body.get('recoveryAttemptHash') != hashlib.sha256(attempt.encode('ascii')).hexdigest():
                return False
            if 'ackRecoveryAttemptId' in sent:
                return body.get('recoveryAck') in ('confirmed', 'currentNoPending')
            deadline = body.get('recoveryAttemptExpiresAt')
            if not isinstance(deadline, str) or not deadline:
                return False
            parse_timestamp(deadline)
        return True
    except LicenseCryptoError:
        return False


__all__ = [
    'LicenseClientError',
    'authenticated_error',
    'business_error',
    'has_lease_response_fields',
    'ingress_rate_limit',
    'is_legacy_capability_probe',
    'valid_success',
]
