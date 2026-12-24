"""邮箱验证码、限流与口令确认闸门（商店 API 共享）。"""
from __future__ import annotations

import logging

from fastapi import HTTPException, Request, status
from sqlalchemy import select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import sessionmaker

from ...config import StoreSettings
from ...platform.database.models import Account, EmailVerification
from ...platform.runtime.clock import utcnow
from ...platform.runtime.ids import code_hash, token_matches
from ...platform.security import password_gate
from ...platform.security.limiter import SlidingWindowLimiter
from ...platform.security.request_security import resolve_client_ip

logger = logging.getLogger("api.accounts.verification")
MAX_VERIFICATION_SENDS_PER_HOUR = 10
_PURPOSES_REQUIRING_ACCOUNT = frozenset({"verify", "change_email"})
_VERIFICATION_IP_LIMITER = SlidingWindowLimiter(limit=20, window_seconds=3600.0)
_VERIFICATION_GLOBAL_LIMITERS: dict[int, SlidingWindowLimiter] = {}
def _verification_global_limiter(limit: int) -> SlidingWindowLimiter:
    cached = _VERIFICATION_GLOBAL_LIMITERS.get(limit)
    if cached is None:
        cached = SlidingWindowLimiter(limit=limit, window_seconds=3600.0)
        _VERIFICATION_GLOBAL_LIMITERS[limit] = cached
    return cached
def _enforce_verification_send_quota(
    request: Request, settings: StoreSettings, *, email: str
) -> None:
    """按来源 IP 与全站总量限制发信。超限抛 429。
    """
    address = resolve_client_ip(request)
    if address.per_client and address.ip:
        if not _VERIFICATION_IP_LIMITER.allow(f"ip:{address.ip}"):
            retry_after = max(1, int(_VERIFICATION_IP_LIMITER.retry_after(f"ip:{address.ip}")) or 1)
            logger.warning("发信配额：来源 IP 触顶 ip=%s", address.ip)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="当前网络获取验证码过于频繁，请 1 小时后再试。",
                headers={"Retry-After": str(retry_after)},
            )

    limit = max(1, int(settings.verification_global_hourly_limit or 500))
    global_limiter = _verification_global_limiter(limit)
    if not global_limiter.allow("global"):
        retry_after = max(1, int(global_limiter.retry_after("global")) or 1)
        logger.error(
            "发信配额：全站小时上限 %d 已触顶，所有用户都将暂时收不到验证码。"
            "如属正常业务量，请调高 STORE_VERIFICATION_GLOBAL_HOURLY_LIMIT。",
            limit,
        )
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="暂时无法发送验证码，请稍后再试。",
            headers={"Retry-After": str(retry_after)},
        )
def _assert_purpose_allowed(
    session, *, purpose: str, email: str, account: Account | None
) -> None:
    """按用途校验发码前置条件。
    """
    if purpose in _PURPOSES_REQUIRING_ACCOUNT and account is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="请先登录后再获取该验证码。"
        )


    if purpose in {"register", "reset", "homeos_register", "homeos_reset"}:
        return

    if purpose == "verify":
        if account is None or (account.email or "").strip().lower() != email:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="只能验证当前账号绑定的邮箱。",
            )
        if account.email_verified_at is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail="该邮箱已验证，无需重复验证。"
            )
        return

    if purpose == "change_email":
        if account is not None and (account.email or "").strip().lower() == email:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail="新邮箱与当前邮箱相同。"
            )
        return

    # schema 已用正则限制 purpose，但内部调用/未来新端点不能依赖“外层恰好校验过”：未知用途没有任何消费路径，写入只会留下无法验证的记录。
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST, detail="不支持的发码用途。"
    )
def _check_verification_code(
    session, *, email: str, purpose: str, code: str
) -> EmailVerification:
    """校验验证码，但**不**标记为已消费。

    调用方需要「校验 → 查重/占用判断 → 消费」这个顺序时用本函数，再用
    _consume_verification_record 收尾：中间那步失败（409）时验证码仍然有效，
    用户不必重新收码；而校验在查重之前，没有验证码的人依旧问不出「该邮箱注册过没有」。
    """
    scope = f"verify:{email}"
    if password_gate.retry_after_seconds(session, scope) > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="验证码错误次数过多，请稍后重新获取。",
        )
    record = session.scalars(
        select(EmailVerification)
        .where(EmailVerification.email == email)
        .where(EmailVerification.purpose == purpose)
        .where(EmailVerification.consumed_at.is_(None))
        .order_by(EmailVerification.created_at.desc())
        .limit(1)
    ).first()
    if record is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="请先获取邮箱验证码。")
    if record.expires_at <= utcnow():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="验证码已过期，请重新获取。")
    if int(record.attempts or 0) >= MAX_VERIFICATION_CODE_ATTEMPTS:
        _record_verify_failure(session, scope)
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="尝试次数过多，请重新获取验证码。")
    provided = code_hash(code.strip(), record.code_salt or "")
    if not token_matches(provided, record.code_hash):
        _record_verify_failure(session, scope)
        _bump_verification_attempts(session, record_id=record.id)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="验证码不正确。")
    return record


def _consume_verification_record(
    session, record: EmailVerification, *, email: str
) -> None:
    """原子消费一条已通过校验的验证码记录（同时清掉该邮箱的错误计数）。

    用条件 UPDATE ``WHERE consumed_at IS NULL`` 抢占：先查后改会让并发请求同时通过校验，
    两个注册/重置流程拿到同一张验证码。更新影响行数必须为 1，否则说明已被另一请求消费。
    """
    now = utcnow()
    result = session.execute(
        update(EmailVerification)
        .where(EmailVerification.id == record.id)
        .where(EmailVerification.consumed_at.is_(None))
        .values(consumed_at=now)
        .execution_options(synchronize_session=False)
    )
    if int(result.rowcount or 0) != 1:  # pyright: ignore[reportAttributeAccessIssue]
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="验证码已被使用，请重新获取。",
        )
    record.consumed_at = now
    password_gate.clear(session, f"verify:{email}")
    session.flush()


def _consume_verification(session, *, email: str, purpose: str, code: str) -> None:
    """校验并立即消费（给没有中间判断步骤的调用方用）。"""
    record = _check_verification_code(session, email=email, purpose=purpose, code=code)
    _consume_verification_record(session, record, email=email)
MAX_VERIFICATION_CODE_ATTEMPTS = 8
def _record_verify_failure(session, scope: str) -> None:
    """记录一次验证码失败，作为 verify:<email> 的限流依据。
    """
    record_attempt_in_new_session(session, scope)


def _bump_verification_attempts(session, *, record_id: str) -> None:
    """把某条验证码记录的尝试次数 +1，并在**独立事务**里提交。

    必须独立提交：调用方紧接着就会 raise，请求作用域的会话会整体回滚，
    写在同一事务里的自增会连同失败一起消失（单码尝试上限就永远不会生效）。
    """
    factory = sessionmaker(bind=session.get_bind(), expire_on_commit=False, future=True)
    try:
        with factory() as probe:
            probe.execute(
                update(EmailVerification)
                .where(EmailVerification.id == record_id)
                .values(attempts=EmailVerification.attempts + 1)
                .execution_options(synchronize_session=False)
            )
            probe.commit()
    except SQLAlchemyError:
        logger.warning("验证码尝试次数写入失败 record=%s", record_id, exc_info=True)
def record_attempt_in_new_session(session, scope: str) -> None:
    """在一个独立事务里记录失败尝试，确保外层请求回滚不会把它抹掉。
    """
    factory = sessionmaker(bind=session.get_bind(), expire_on_commit=False, future=True)
    try:
        with factory() as probe:
            password_gate.record_attempt(probe, scope, succeeded=False)
            probe.commit()
    except SQLAlchemyError:
        logger.warning("限流记录写入失败，本次不计入 scope=%s", scope, exc_info=True)
LOGIN_IP_MAX_ATTEMPTS = 30
LOGIN_FLOOD_ALERT_ATTEMPTS = 120
LOGIN_GLOBAL_SCOPE = "login-global"
def _login_scopes(request: Request, email: str) -> list[str]:
    """一次登录失败要记到哪些维度上。
    """
    scopes = [f"login:{email}"]
    address = resolve_client_ip(request)
    if address.per_client and address.ip:
        scopes.append(f"login-ip:{address.ip}")
    return scopes
def _note_login_failure(session, scopes: list[str]) -> None:
    """把失败记进各维度，并在全局量异常时告警。
    """
    session.rollback()
    for scope in scopes:
        record_attempt_in_new_session(session, scope)
    record_attempt_in_new_session(session, LOGIN_GLOBAL_SCOPE)
    try:
        factory = sessionmaker(bind=session.get_bind(), expire_on_commit=False, future=True)
        with factory() as probe:
            failures = password_gate.recent_failures(probe, LOGIN_GLOBAL_SCOPE)
    except SQLAlchemyError:
        logger.warning("全局登录失败计数读取失败，跳过告警判断", exc_info=True)
        return
    if failures >= LOGIN_FLOOD_ALERT_ATTEMPTS:
        logger.warning(
            "登录失败量异常：最近 %s 分钟内全局失败 %s 次，疑似分布式撞库（全局维度不拦截，"
            "如需止血请按来源网段处理）",
            password_gate.WINDOW_MINUTES,
            failures,
        )
_PASSWORD_CONFIRM_SCOPE_PREFIX = "confirm:"  # noqa: S105 — 密码确认作用域前缀，非凭据
def _password_confirmation_scope(account) -> str:
    """口令确认按**账号**限流，不按来源 IP。
    """
    return f"{_PASSWORD_CONFIRM_SCOPE_PREFIX}{account.id}"
def _enforce_password_confirmation_gate(session, account) -> str:
    """校验口令之前先看冷却，返回 scope 供失败/成功记账。
    """
    scope = _password_confirmation_scope(account)
    remaining = password_gate.retry_after_seconds(session, scope)
    if remaining > 0:
        logger.warning("口令确认被限流 scope=%s 剩余=%s 秒", scope, remaining)
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"密码错误次数过多，请 {remaining} 秒后再试。",
            headers={"Retry-After": str(remaining)},
        )
    return scope
def _note_password_confirmation_failure(session, scope: str) -> None:
    """记一次口令确认失败。
    """
    session.rollback()
    record_attempt_in_new_session(session, scope)

__all__ = [
    "LOGIN_FLOOD_ALERT_ATTEMPTS",
    "LOGIN_GLOBAL_SCOPE",
    "LOGIN_IP_MAX_ATTEMPTS",
    "MAX_VERIFICATION_CODE_ATTEMPTS",
    "MAX_VERIFICATION_SENDS_PER_HOUR",
    "logger",
    "record_attempt_in_new_session",
]
