"""账号会话助手：Cookie 写入/清理、会话创建、客户档案解析（API 与服务共用）。"""
from __future__ import annotations

from datetime import timedelta

from fastapi import HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from ...config import StoreSettings
from ...platform.database.models import Account, AccountSession, Customer
from ...platform.runtime.clock import utcnow
from ...platform.runtime.ids import new_token, token_hash
from ...platform.security.request_security import resolve_client_ip, secure_cookies_required


def base_url(request: Request) -> str:
    return request.app.state.settings.public_base_url
def require_verified(account: Account) -> None:
    if account.email_verified_at is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="请先验证邮箱。"
        )
def set_session_cookies(
    request: Request, response: Response, *, token: str, hint: str
) -> None:
    settings: StoreSettings = request.app.state.settings
    secure = secure_cookies_required(request)
    response.set_cookie(
        settings.cookie_name,
        token,
        max_age=settings.session_max_age_seconds,
        httponly=True,
        samesite="lax",
        secure=secure,
        path="/",
    )
    response.set_cookie(
        settings.hint_cookie_name,
        hint,
        max_age=settings.session_max_age_seconds,
        httponly=False,
        samesite="lax",
        secure=secure,
        path="/",
    )
def clear_session_cookies(request: Request, response: Response) -> None:
    settings: StoreSettings = request.app.state.settings
    # 必须与写入时的 Secure/SameSite 一致，否则 HTTPS 下浏览器会拒绝删除 Secure Cookie。
    secure = secure_cookies_required(request)
    response.delete_cookie(settings.cookie_name, path="/", secure=secure, samesite="lax")
    response.delete_cookie(
        settings.hint_cookie_name, path="/", secure=secure, samesite="lax"
    )
def create_session(session, request: Request, account: Account) -> str:
    token = new_token(32)
    settings: StoreSettings = request.app.state.settings
    moment = utcnow()
    session.add(
        AccountSession(
            id_hash=token_hash(token),
            account_id=account.id,
            is_admin_session=bool(account.is_admin),
            expires_at=moment + timedelta(seconds=settings.session_max_age_seconds),
            last_seen_at=moment,
            ip_address=resolve_client_ip(request).ip[:64] or None,
            user_agent=(request.headers.get("user-agent") or "")[:512] or None,
        )
    )
    account.last_login_at = moment
    session.flush()
    return token
def customer_for(session, account: Account) -> Customer:
    """取（必要时创建）账号对应的客户档案行。

    并发创建撞唯一键时用 SAVEPOINT 只回滚这一条 INSERT：调用方在本事务里已完成的其它
    写入必须保住，因此不能整个事务回滚。
    """
    customer = session.scalars(
        select(Customer).where(Customer.account_id == account.id)
    ).first()
    if customer is not None:
        return customer

    customer = Customer(
        account_id=account.id,
        email=account.email,
        name=(account.username or account.email),
    )
    try:
        with session.begin_nested():
            session.add(customer)
            session.flush()
    except IntegrityError as error:
        message = str(getattr(error, "orig", error))
        if "UNIQUE constraint failed" not in message or "customers.account_id" not in message:
            raise
        if customer in session:
            session.expunge(customer)
        existing = session.scalars(
            select(Customer).where(Customer.account_id == account.id)
        ).first()
        if existing is None:
            raise
        return existing
    return customer

_PURPOSES_REQUIRING_ACCOUNT = frozenset({"verify", "change_email"})



# 兼容旧私有名
_base_url = base_url
_require_verified = require_verified
_set_session_cookies = set_session_cookies
_clear_session_cookies = clear_session_cookies
_create_session = create_session
_customer_for = customer_for

__all__ = [
    "base_url", "clear_session_cookies", "create_session", "customer_for",
    "require_verified", "set_session_cookies",
]
