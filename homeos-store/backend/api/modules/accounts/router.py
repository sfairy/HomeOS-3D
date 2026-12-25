"""商店接口的 auth 资源组。
"""
from __future__ import annotations

import secrets

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import or_, select

from .account_session import (
    _clear_session_cookies,
    _create_session,
    _customer_for,
    _set_session_cookies,
)
from .account_sessions import drop_account_sessions as _drop_account_sessions
from .verification import (
    LOGIN_IP_MAX_ATTEMPTS,
    _check_verification_code,
    _consume_verification,
    _consume_verification_record,
    _enforce_password_confirmation_gate,
    _login_scopes,
    _note_login_failure,
    _note_password_confirmation_failure,
    logger,
)
from ..catalog.catalog_view import (
    _account_license_state,
    _has_used_trial,
)
from ..referrals import service as referrals
from ..settings import service as site_config
from ...bootstrap.deps import AuthedAccount, CurrentAccount, DbSession
from ...config import StoreSettings
from ...platform.contracts.schemas import (
    ChangePasswordRequest,
    LoginRequest,
    PasswordResetRequest,
    RegisterRequest,
)
from ...platform.contracts.serializers import (
    account_state_payload,
)
from ...platform.database.models import (
    Account,
    AccountSession,
    ReferralWallet,
)
from ...platform.runtime.clock import utcnow
from ...platform.runtime.ids import token_hash
from ...platform.runtime.text import normalize_referral_code
from ...platform.security import password_gate
from ...platform.security.passwords import hash_password, needs_rehash, verify_password
from ...platform.security.request_security import resolve_client_ip


def _find_account_by_login(session, account_key: str) -> Account | None:
    """按「账号名或邮箱」查找账号（与主应用登录口径一致）。"""
    key = account_key.strip()
    if not key:
        return None
    key_lower = key.lower()
    # 账号名与邮箱在写入时都已统一小写（``normalize_username`` / 注册时 ``email.lower()``），因此用等值查询即可命中 ix_accounts_username / ix_accounts_email。不要用 ``func.lower(column)``：那会让唯一索引失效，每次登录都变成全表扫描。
    return session.scalars(
        select(Account).where(
            or_(
                Account.username == key_lower,
                Account.email == key_lower,
            )
        )
    ).first()

router = APIRouter()

_dummy_hash: str | None = None


def _dummy_password_hash() -> str:
    global _dummy_hash
    if _dummy_hash is None:
        _dummy_hash = hash_password(secrets.token_urlsafe(32))
    return _dummy_hash


@router.post("/auth/register")
def register(payload: RegisterRequest, request: Request, session: DbSession) -> Response:
    email = payload.email.strip().lower()
    username = payload.username
    if payload.confirm_password and payload.confirm_password != payload.password:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="两次输入的密码不一致。")

    record = _check_verification_code(session, email=email, purpose="register", code=payload.code)

    existing = session.scalars(
        select(Account).where(
            # 写入侧两者都已归一化，等值查询命中唯一索引；``func.lower`` 会让索引失效。
            or_(Account.username == username, Account.email == email)
        )
    ).first()
    if existing is not None:
        if existing.username == username:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="该账号名已被占用。")
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="该邮箱已注册，请直接登录。")

    _consume_verification_record(session, record, email=email)

    account = Account(
        username=username,
        email=email,
        password_hash=hash_password(payload.password),
        email_verified_at=utcnow(),
    )
    session.add(account)
    session.flush()
    _customer_for(session, account)

    raw_referral_code = (payload.referral_code or "").strip()
    referral_code = normalize_referral_code(raw_referral_code)
    referral_note = ""
    setting = None
    if raw_referral_code:
        setting = site_config.get_setting(session)
        if not setting.referral_enabled:
            referral_note = "邀请活动暂时关闭，本次未绑定邀请关系。"
            raw_referral_code = ""
    if raw_referral_code:
        if referral_code is None:
            referral_note = "邀请码格式不正确（应为 6 位数字或 8 位邀请码），本次未绑定邀请关系。"
        else:
            referrer_wallet = session.scalars(
                select(ReferralWallet).where(ReferralWallet.code == referral_code)
            ).first()
            if referrer_wallet is None:
                referral_note = "邀请码不存在，本次未绑定邀请关系。"
            else:
                referrer = session.get(Account, referrer_wallet.account_id)
                if referrals.is_self_referral(session, referrer, account):
                    referral_note = "不能使用自己的邀请码，本次未绑定邀请关系。"
                    logger.warning("拦截自邀注册 email=%s code=%s", email, referral_code)
                else:
                    account.referred_by_account_id = referrer_wallet.account_id
                    account.referral_bound_at = utcnow()
                    session.flush()

    token = _create_session(session, request, account)
    session.commit()
    state = _account_license_state(session, account)
    body = account_state_payload(
        account,
        has_permanent=state[0],
        has_temporary=state[1],
        has_used_trial=_has_used_trial(session, account),
    )
    body["referralNote"] = referral_note
    response = JSONResponse(body)
    _set_session_cookies(
        request,
        response,
        token=token,
        hint="permanent" if state[0] else ("temporary" if state[1] else "unlicensed"),
    )
    return response


@router.post("/auth/login")
def login(payload: LoginRequest, request: Request, session: DbSession) -> Response:
    account_key = payload.account.strip()
    password_gate.maybe_prune(session)
    account_scope = f"login:{account_key.lower()}"
    address = resolve_client_ip(request)
    ip_scope = f"login-ip:{address.ip}" if address.per_client and address.ip else ""

    remaining = password_gate.retry_after_seconds(session, account_scope)
    blocked_scope = account_scope
    if remaining <= 0 and ip_scope:
        remaining = password_gate.retry_after_seconds(
            session, ip_scope, max_attempts=LOGIN_IP_MAX_ATTEMPTS
        )
        blocked_scope = ip_scope
    if remaining > 0:
        logger.warning("登录被限流 scope=%s 剩余=%s 秒", blocked_scope, remaining)
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"尝试过于频繁，请 {remaining} 秒后再试。",
            headers={"Retry-After": str(remaining)},
        )

    account = _find_account_by_login(session, account_key)
    if account is None or not account.is_active:
        verify_password(payload.password, _dummy_password_hash())
        ok = False
    else:
        ok = verify_password(payload.password, account.password_hash)
    if not ok:
        _note_login_failure(session, _login_scopes(request, account_key.lower()))
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="账号或密码不正确。")

    # 迭代次数升级后，存量账号的哈希仍停在旧参数上。这里是唯一同时握着明文口令与已通过校验的账号的时机：就地重算一次，用户无感，_create_session 的 commit 一并落库。
    if account is not None and needs_rehash(account.password_hash):
        account.password_hash = hash_password(payload.password)
        logger.info("口令哈希已按当前参数升级 account_id=%s", account.id)

    password_gate.clear(session, account_scope)
    if ip_scope:
        password_gate.clear(session, ip_scope)
    password_gate.record_attempt(session, account_scope, succeeded=True)

    assert account is not None

    token = _create_session(session, request, account)
    session.commit()
    permanent, temporary = _account_license_state(session, account)
    response = JSONResponse(
        account_state_payload(
            account,
            has_permanent=permanent,
            has_temporary=temporary,
            has_used_trial=_has_used_trial(session, account),
        )
    )
    _set_session_cookies(
        request,
        response,
        token=token,
        hint="permanent" if permanent else ("temporary" if temporary else "unlicensed"),
    )
    return response


@router.delete("/auth/logout")
def logout(request: Request, session: DbSession) -> Response:
    settings: StoreSettings = request.app.state.settings
    token = request.cookies.get(settings.cookie_name)
    if token:
        record = session.get(AccountSession, token_hash(token))
        if record is not None:
            session.delete(record)
            session.flush()
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    _clear_session_cookies(request, response)
    return response


@router.get("/auth/me")
def me(request: Request, session: DbSession, account: CurrentAccount) -> Response:
    if account is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="请先登录。")
    permanent, temporary = _account_license_state(session, account)
    response = JSONResponse(
        account_state_payload(
            account,
            has_permanent=permanent,
            has_temporary=temporary,
            has_used_trial=_has_used_trial(session, account),
        )
    )
    return response


@router.post("/auth/change-password")
def change_password(
    payload: ChangePasswordRequest,
    request: Request,
    session: DbSession,
    account: AuthedAccount,
) -> dict:
    """已登录账号修改密码。
    """
    confirm_scope = _enforce_password_confirmation_gate(session, account)
    if not verify_password(payload.old_password, account.password_hash):
        _note_password_confirmation_failure(session, confirm_scope)
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="当前密码不正确。")
    password_gate.clear(session, confirm_scope)

    if payload.new_password != payload.confirm_password:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="两次输入的新密码不一致。")

    if verify_password(payload.new_password, account.password_hash):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="新密码与当前密码相同。")

    account.password_hash = hash_password(payload.new_password)

    settings: StoreSettings = request.app.state.settings
    current = token_hash(request.cookies.get(settings.cookie_name) or "")
    _drop_account_sessions(session, account.id, keep_hash=current)

    session.commit()
    logger.info("密码已修改 account=%s", account.id)
    return {"success": True}


@router.post("/auth/password/reset")
def reset_password(payload: PasswordResetRequest, request: Request, session: DbSession) -> dict:
    email = payload.email.strip().lower()
    if payload.confirm_password and payload.confirm_password != payload.password:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="两次输入的密码不一致。")
    _consume_verification(session, email=email, purpose="reset", code=payload.code)

    account = session.scalars(select(Account).where(Account.email == email)).first()
    if account is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="该邮箱尚未注册。")

    account.password_hash = hash_password(payload.password)
    _drop_account_sessions(session, account.id)
    session.commit()
    return {"email": email, "reset": True}
