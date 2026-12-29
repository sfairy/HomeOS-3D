"""认证与初始化接口（单用户注册登录口径）。

对外路径为 ``/api/v1/setup/*`` 与 ``/api/v1/auth/*``，分别对应前端的注册页与登录页。

首装流程：
1. 首次部署无任何用户 → ``GET /setup/status`` 返回 ``initialized=false``，前端跳注册页；
2. 注册要求账号、密码、邮箱与邮箱验证码（验证码由商店服务器发送/校验），
   ``POST /auth/register`` 建号后立即建立登录会话；
3. 已有用户后注册入口关闭（409），只能 ``POST /auth/login``。

会话仍是 ``sessions`` 表的不透明令牌（HttpOnly Cookie），可服务端吊销。
"""

from __future__ import annotations

import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import Depends, HTTPException, Request, Response, status
from sqlalchemy import delete, func, or_, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..user_aliases import (
    UserAliasValidationError,
    normalize_user_aliases_input,
    parse_user_aliases,
)
from ...license.client import (
    StoreVerificationError,
    VerificationPurpose,
    verification_client_from_settings,
)
from ...settings.routers.settings_lock import require_settings_unlocked
from ....dependencies import CurrentUser, DatabaseSession, authenticated_user, owner_only_user
from ....platform.contracts.http.auth import (
    AvatarUpdateRequest,
    EntityRestrictionsRequest,
    LoginRequest,
    MemberCreateRequest,
    MemberUpdateRequest,
    PasswordChangeRequest,
    PasswordResetRequest,
    ProfileUpdateRequest,
    RegisterRequest,
    SetupStatusResponse,
    StoreAdminSyncRequest,
    UserResponse,
    VerificationRequest,
)
from ....platform.database.exec import run_db
from ....platform.database.json_field import read_json_object
from ....platform.database.models import (
    AgentScheduledTask,
    LoginSession,
    User,
    VoiceDeviceGrant,
)
from ....platform.http.diagnostics import log_operation
from ....platform.http.errors import BusinessException, ErrorCode, api_error, unauthorized
from ....platform.http.nest_router import NestRouter
from ....platform.security.auth_context import invalidate_session_cache, resolve_restrictions
from ....platform.security.client_address import (
    client_ip_from_request,
    resolve_client_address_from_request,
)
from ....platform.security.cookies import ensure_csrf_cookie
from ....platform.security.limiter import rate_limit
from ....platform.security.login_limiter import LoginAttemptLimiter, retry_after_headers
from ....platform.security.media_ticket import TICKET_TTL_SECONDS, issue_ticket
from ....platform.security.passwords import (
    EXTERNAL_PASSWORD_SENTINEL,
    PASSWORD_POLICY_MESSAGE,
    hash_password,
    is_credentialless,
    is_password_hash,
    is_password_policy_compliant,
    verify_password,
    verify_password_or_dummy,
)
from ....platform.security.request_origin import require_same_origin_write
from ....platform.security.session_store import (
    clear_login_sessions,
    clear_session_cookie,
    create_login_session,
    new_session_token,
    session_token_hash,
    set_session_cookie,
)

router = NestRouter(tags=["authentication"])

#: CSRF Cookie 有效期（30 天）：沿用原 ``/auth/status`` 引导端点的口径。
CSRF_MAX_AGE_MS = 30 * 24 * 3600 * 1000

#: 过期会话清理的批量大小（对齐上游 0.9.6，避免一次删除锁库过久）。
EXPIRED_SESSION_BATCH_SIZE = 128


def _account_ref(username: str) -> str:
    """日志里的账号引用：只留 sha256 前 10 位，不落明文用户名。"""
    digest = hashlib.sha256(username.casefold().encode("utf-8")).hexdigest()[:10]
    return f"账号#{digest}"


def prune_expired_sessions(session: Session) -> int:
    """按批清理已过期的登录会话，返回清理条数。"""
    now = datetime.now(UTC)
    removed = 0
    while True:
        expired = session.scalars(
            select(LoginSession.id_hash)
            .where(LoginSession.expires_at <= now)
            .limit(EXPIRED_SESSION_BATCH_SIZE)
        ).all()
        if not expired:
            break
        session.execute(delete(LoginSession).where(LoginSession.id_hash.in_(expired)))
        removed += len(expired)
        if len(expired) < EXPIRED_SESSION_BATCH_SIZE:
            break
    return removed


#: 头像预设（与参考实现一致）：前端用 lucide 图标渲染，不需要额外 SVG 资产。
AVATAR_PRESETS = ("sun", "moon", "leaf", "mountain", "house", "cat")


def allow_app_intercom_of(user: User) -> bool:
    """``allowAppIntercom`` 列的有效值：NULL / 缺失按默认允许。"""
    value = getattr(user, "allow_app_intercom", None)
    return True if value is None else bool(value)


def _member_payload(user: User) -> dict[str, Any]:
    """成员摘要（``GET /auth/users`` 等）：不含邮箱与任何凭据字段。"""
    return {
        "id": user.id,
        "username": user.username,
        "displayName": getattr(user, "display_name", None),
        "aliases": parse_user_aliases(getattr(user, "aliases", None)),
        "allowAppIntercom": allow_app_intercom_of(user),
        "role": str(getattr(user, "role", "") or "ADMIN"),
        "isActive": bool(user.is_active),
        "avatarPreset": getattr(user, "avatar_preset", None),
        "hasAvatarImage": bool(getattr(user, "avatar_image", None)),
    }


def public_user(user: User) -> UserResponse:
    preset = getattr(user, "avatar_preset", None)
    return UserResponse(
        id=user.id,
        username=user.username,
        email=user.email,
        role=str(getattr(user, "role", "") or "ADMIN"),
        displayName=getattr(user, "display_name", None),
        aliases=parse_user_aliases(getattr(user, "aliases", None)),
        allowAppIntercom=allow_app_intercom_of(user),
        avatarPreset=preset,
        # 自定义头像只在的确是 custom 时下发：预设头像不需要拖着一整张图。
        avatarImage=(getattr(user, "avatar_image", None) if preset == "custom" else None),
        restrictions=resolve_restrictions(getattr(user, "preferences", None)) or [],
    )


def request_metadata(request: Request) -> tuple[str, str]:
    """审计用的来源 IP 与 UA（IP 必须走可信代理判据，见 ``_login_limiter_keys``）。"""
    ip_address = client_ip_from_request(request) or ""
    return (ip_address[:64], request.headers.get("user-agent", "")[:512])


def _login_limiter_keys(request: Request, account_lower: str) -> tuple[str, ...]:
    address = resolve_client_address_from_request(request)
    if address.per_client and address.ip:
        return (f"ip:{address.ip}", f"account:{address.ip}:{account_lower}")
    return (f"account:{address.ip or 'unknown'}:{account_lower}",)


def _account_limiter(request: Request) -> LoginAttemptLimiter:
    """账号全局桶的限流器（跨 IP 聚合）。

    装配层未创建时退回严格桶：宁可更严，也不能静默放行。
    """
    return getattr(request.app.state, "login_account_limiter", None) or request.app.state.login_limiter


def _session_max_age(request: Request) -> int:
    return request.app.state.settings.session_max_age_seconds


def _usable_login_users(session: Session) -> list[User]:
    """能真正登录的账号：启用且口令不是哨兵。"""
    return [
        row
        for row in session.scalars(select(User)).all()
        if bool(row.is_active) and not is_credentialless(row.password)
    ]


def _claimable_credentialless_user(session: Session) -> User | None:
    """找出可被首装注册就地接管的无凭据行，没有则返回 ``None``。

    备份导入的无凭据行（哨兵口令）登录永远 401。只要全库都没有可用登录，就允许接管：
    一行时接管该行；多行时接管最早的一行，其余无凭据行停用，避免恢复后卡死在
    「已初始化但谁也登不进来」。
    """
    if _usable_login_users(session):
        return None
    rows = session.scalars(select(User).order_by(User.created_at.asc())).all()
    credentialless = [row for row in rows if is_credentialless(row.password)]
    return credentialless[0] if credentialless else None


def _verification_client(request: Request):
    return verification_client_from_settings(request.app.state.settings)


def _store_error(error: StoreVerificationError) -> HTTPException:
    """把商店错误翻译成有意义的响应。

    - 商店不可达：503 STORE_UNAVAILABLE，不能伪装成 422 让用户反复重试。
    - 商店限流（429）：透传 Retry-After。
    - 其余 4xx：422。
    """
    if error.unavailable:
        return HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "STORE_UNAVAILABLE", "message": str(error)},
        )
    if error.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
        return HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=str(error),
            headers=retry_after_headers(error.retry_after or 60),
        )
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(error))


async def _verify_email_code(request: Request, email: str, code: str, *, purpose: VerificationPurpose) -> None:
    """调用商店校验并消费指定用途的验证码；失败统一映射（见 :func:`_store_error`）。"""
    client = _verification_client(request)
    try:
        await client.verify_code(email, code, purpose=purpose)
    except StoreVerificationError as error:
        raise _store_error(error) from error


@router.get("/setup/status", response_model=SetupStatusResponse)
def setup_status(request: Request, response: Response) -> SetupStatusResponse:
    """系统初始化状态；同时兼作 CSRF 引导端点。

    ``initialized`` = 本机是否已有可用账号；拿哨兵口令的无凭据老行不算，它登不进来又能被注册接管。
    """
    settings = request.app.state.settings
    ensure_csrf_cookie(response, request, settings.csrf_cookie_name, CSRF_MAX_AGE_MS)
    with request.app.state.database.session_factory() as session:
        initialized = bool(_usable_login_users(session))
        return SetupStatusResponse(initialized=initialized)


def _sync_store_admin_in_transaction(
    session_factory,
    username: str,
    email: str,
    password_hash: str,
) -> dict[str, Any]:
    """把商店首次管理员同步成本机账号（幂等）。

    - 本机尚无可用账号（或仅有可接管的无凭据行）：建号 / 接管，角色为 ADMIN；
    - 已存在同邮箱或同账号名的用户：不覆盖密码，直接返回已存在；
    - 本机已有其他账号：不新建，避免商店初始化意外改写已有部署。

    ``password_hash`` 是商店侧已按共享 argon2id 契约生成的哈希，这里直接入库。
    """
    if not is_password_hash(password_hash):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="仅接受 argon2id 口令哈希。",
        )
    with session_factory() as session:
        session.commit()
        session.execute(text("BEGIN IMMEDIATE"))
        claim = _claimable_credentialless_user(session)
        existing = session.scalar(
            select(User).where(or_(User.username == username, func.lower(User.email) == email))
        )
        if existing is not None and (claim is None or existing.id != claim.id):
            result = {
                "created": False,
                "reason": "exists",
                "userId": existing.id,
                "username": existing.username,
                "email": existing.email,
            }
            session.rollback()
            return result
        if claim is not None:
            user = claim
            user.username = username
            user.email = email
            user.password = password_hash
            user.is_active = True
            user.role = "ADMIN"
            user.email_verified_at = datetime.now(UTC)
            created = False
        elif _usable_login_users(session):
            session.rollback()
            return {"created": False, "reason": "app_initialized"}
        else:
            user = User(
                username=username,
                email=email,
                password=password_hash,
                is_active=True,
                email_verified_at=datetime.now(UTC),
                role="ADMIN",
            )
            session.add(user)
            created = True
        try:
            session.flush()
        except IntegrityError as error:
            session.rollback()
            raise BusinessException(ErrorCode.CONFLICT, api_error("AUTH_ACCOUNT_TAKEN")) from error
        user_id, saved_username, saved_email = user.id, user.username, user.email
        session.commit()
        return {
            "created": created,
            "reason": "created" if created else "claimed",
            "userId": user_id,
            "username": saved_username,
            "email": saved_email,
        }


@router.post("/setup/store-admin", status_code=status.HTTP_200_OK)
async def sync_store_admin(
    payload: StoreAdminSyncRequest,
    request: Request,
) -> dict[str, Any]:
    """商店首次初始化管理员后，把同一账号同步为本机管理员（服务端调用）。

    仅接受带共享内部令牌（``HOMEOS_STORE_SYNC_TOKEN``）的请求；令牌未配置时
    端点关闭，防止任意来源在首装窗口抢先创建账号。
    """
    expected = (request.app.state.settings.store_sync_token or "").strip()
    provided = (request.headers.get("X-HomeOS-Store-Sync-Token") or "").strip()
    if not expected or not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="缺少或错误的主应用同步令牌。",
        )
    result = await run_db(
        _sync_store_admin_in_transaction,
        request.app.state.database.session_factory,
        payload.username,
        payload.email,
        payload.password_hash,
    )
    if result.get("created") or result.get("reason") == "claimed":
        request.app.state.global_log.append(
            "success",
            "系统后台",
            "账号",
            f"已从商店管理员同步创建本机账号 {payload.username}",
        )
    return result


@router.post(
    "/auth/verification",
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(rate_limit(5, 60.0))],
)
async def send_verification(
    payload: VerificationRequest,
    request: Request,
) -> dict:
    """请求商店发送验证码（公开，但要求同源写 + 限流）。

    - 注册用途在本机已有账号后关闭（防群发中继）。
    - 重置用途只对已登记邮箱真发信；查不到时返回同形响应，不泄露账号存在与否。
    """
    require_same_origin_write(request)
    session_factory = request.app.state.database.session_factory
    store_purpose: VerificationPurpose
    if payload.purpose == "register":
        if await run_db(_has_existing_account, session_factory):
            raise BusinessException(ErrorCode.CONFLICT, api_error("AUTH_LOCAL_ACCOUNT_EXISTS_RESET"))
        store_purpose = "homeos_register"
    else:
        if not await run_db(_email_registered, session_factory, payload.email):
            # 返回与成功逐字段同形的响应：不泄露账号不存在，也不消耗商店发信配额。resendAfter 取 60s 默认冷却；不回 deliveryMode（留着会泄露投递方式）。
            return {
                "email": payload.email,
                "delivered": True,
                "resendAfter": 60,
            }
        store_purpose = "homeos_reset"

    client = _verification_client(request)
    try:
        result = await client.send_code(payload.email, purpose=store_purpose)
    except StoreVerificationError as error:
        raise _store_error(error) from error
    return {
        "email": payload.email,
        "delivered": bool(result.get("delivered", True)),
        "resendAfter": result.get("resendAfter"),
    }


def _assert_registrable(session: Session) -> None:
    """注册判据：本机既没有可用账号，也没有可接管的无凭据行（否则 409）。"""
    if _usable_login_users(session):
        raise BusinessException(ErrorCode.CONFLICT, api_error("AUTH_LOCAL_ACCOUNT_EXISTS"))


def _registration_precheck(session_factory) -> None:
    """只读快速预判（供 ``run_db``）：已注册时直接 409，不消耗用户的验证码。"""
    with session_factory() as session:
        _assert_registrable(session)


def _has_existing_account(session_factory) -> bool:
    """``/auth/verification`` 注册用途的判定（供 ``run_db``）。"""
    with session_factory() as session:
        return bool(_usable_login_users(session))


def _email_registered(session_factory, email: str) -> bool:
    """重置用途：本机是否登记了该邮箱（供 ``run_db``，只回布尔值防账号枚举）。"""
    with session_factory() as session:
        return session.scalar(select(User.id).where(func.lower(User.email) == email.strip().lower())) is not None


def _register_in_transaction(
    session_factory,
    username: str,
    email: str,
    raw_password: str,
    ip_address: str,
    user_agent: str,
    max_age_seconds: int,
) -> tuple[User, str, str]:
    with session_factory() as session:
        # 结束 SQLAlchemy 的隐式事务，否则 BEGIN IMMEDIATE 会落在事务内而报错。
        session.commit()
        session.execute(text("BEGIN IMMEDIATE"))
        _assert_registrable(session)
        password_hash = hash_password(raw_password)
        claim = _claimable_credentialless_user(session)
        conflict_query = select(User).where(or_(User.username == username, func.lower(User.email) == email))
        if claim is not None:
            # 接管时这一行就是「自己」，不能把自己判成冲突（否则用回原账号名会被 409）。
            conflict_query = conflict_query.where(User.id != claim.id)
        if session.scalar(conflict_query) is not None:
            raise BusinessException(ErrorCode.CONFLICT, api_error("AUTH_ACCOUNT_TAKEN"))
        if claim is not None:
            user = claim
            user.username = username
            user.email = email
            user.password = password_hash
            user.is_active = True
            user.email_verified_at = datetime.now(UTC)
            user.role = "ADMIN"
            for leftover in session.scalars(select(User).where(User.id != user.id)).all():
                if is_credentialless(leftover.password):
                    leftover.is_active = False
            registered_note = f"账号 {user.username} 接管了无凭据行并完成注册"
        else:
            user = User(
                username=username,
                email=email,
                password=password_hash,
                is_active=True,
                email_verified_at=datetime.now(UTC),
            )
            session.add(user)
            registered_note = f"账号 {user.username} 完成注册"
        try:
            session.flush()
        except IntegrityError as error:
            # 兜底：users_email_idx / users.username 唯一约束（并发注册绕过了上面的判据）。
            raise BusinessException(ErrorCode.CONFLICT, api_error("AUTH_ACCOUNT_TAKEN")) from error
        # 只清该账号自己的会话：接管无凭据行后旧会话必须失效，但不能误踢别的账号。
        session.execute(delete(LoginSession).where(LoginSession.user_id == user.id))
        token = new_session_token()
        session.add(
            LoginSession(
                id_hash=session_token_hash(token),
                user_id=user.id,
                expires_at=datetime.now(UTC) + timedelta(seconds=max_age_seconds),
                ip_address=ip_address,
                user_agent=user_agent,
            )
        )
        session.commit()
        return user, token, registered_note


def _reset_password_in_db(session_factory, email: str, raw_password: str) -> tuple[str, str] | None:
    """同步事务体：验码通过后按邮箱改密并吊销全部会话（供 ``run_db``）。"""
    with session_factory() as session:
        user = session.scalar(select(User).where(func.lower(User.email) == email.strip().lower()))
        if user is None:
            # 与「验证码错误」同一句：不区分「码不对」与「邮箱不匹配本机账号」。
            return None
        user.password = hash_password(raw_password)
        user.email_verified_at = datetime.now(UTC)
        clear_login_sessions(session, user.id)
        user_id, username = user.id, user.username
        session.commit()
    return user_id, username


def _change_password_in_db(
    session_factory,
    request: Request,
    user_id: str,
    current_password: str,
    new_password: str,
    max_age_seconds: int,
) -> tuple[str, str, str, UserResponse]:
    """同步事务体：校验并轮换密码，返回 (id, username, 新会话 token, 用户资料)。

    改密即轮换会话：清掉该账号全部 DB 会话后立刻签发一条给当前浏览器 —— 否则被盗的
    旧 Cookie 在改密后仍然有效，改密就失去了「止血」的意义。
    """
    with session_factory() as session:
        account = session.get(User, user_id)
        if account is None:
            raise BusinessException(ErrorCode.UNAUTHORIZED, api_error("AUTH_LOGIN_STATE_EXPIRED"))
        if not verify_password(current_password, account.password):
            # 用 422 而不是 403：403 在本项目里还表示「CSRF 失效 / 授权受限」，会误导前端。
            raise BusinessException(ErrorCode.VALIDATION_FAILED, api_error("AUTH_CURRENT_PASSWORD_INCORRECT"))
        if verify_password(new_password, account.password):
            raise BusinessException(ErrorCode.CONFLICT, api_error("AUTH_PASSWORD_UNCHANGED"))
        account.password = hash_password(new_password)
        clear_login_sessions(session, account.id)
        token = create_login_session(session, request, account.id, max_age_seconds=max_age_seconds)
        account_id, username = account.id, account.username
        payload = public_user(account)
        session.commit()
    return account_id, username, token, payload


def _logout_in_db(session_factory, token: str) -> tuple[str, str | None]:
    """同步事务体：删除当前登录会话，返回 (用户名, 被吊销会话的 user_id)。"""
    username = "用户"
    revoked_user_id: str | None = None
    token_hash = session_token_hash(token)
    with session_factory() as session:
        record = session.scalar(select(LoginSession).where(LoginSession.id_hash == token_hash))
        if record is not None:
            revoked_user_id = record.user_id
            user = session.get(User, record.user_id)
            if user is not None:
                username = user.username
        session.execute(delete(LoginSession).where(LoginSession.id_hash == token_hash))
        session.commit()
    return username, revoked_user_id


@router.post(
    "/auth/register",
    response_model=UserResponse,
    status_code=status.HTTP_201_CREATED,
    # 注册是公开写端点：按来源 IP 限流 5 次/小时，压住「批量试验证码 / 批量建号」。
    dependencies=[Depends(rate_limit(5, 3600.0))],
)
async def register(
    payload: RegisterRequest,
    request: Request,
    response: Response,
) -> UserResponse:
    """单用户注册：账号 + 邮箱 + 密码 + 邮箱验证码，建号后立即登录。

    顺序：同源写校验 → 口令策略 → **只读预判**（已注册直接 409）→ 商店验码 →
    ``BEGIN IMMEDIATE`` 事务内复核 + 建号 + 签发会话。

    所有数据库操作都在 ``run_db``（``asyncio.to_thread``）里执行，事件循环不碰
    同步 SQLAlchemy 调用（async 路由里阻塞 DB 属明确禁止项）。
    """
    require_same_origin_write(request)
    if not is_password_policy_compliant(payload.password):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=PASSWORD_POLICY_MESSAGE,
        )
    settings = request.app.state.settings
    session_factory = request.app.state.database.session_factory
    max_age_seconds = settings.session_max_age_seconds
    (ip_address, user_agent) = request_metadata(request)
    await run_db(_registration_precheck, session_factory)
    # 先验码（商店侧消费）：验证码通过说明邮箱真实可用，才允许继续谈建号。
    await _verify_email_code(request, payload.email, payload.code, purpose="homeos_register")
    try:
        user, token, registered_note = await run_db(
            _register_in_transaction,
            session_factory,
            payload.username,
            payload.email,
            payload.password,
            ip_address,
            user_agent,
            max_age_seconds,
        )
    except BusinessException as error:
        if error.error_code == ErrorCode.CONFLICT:
            raise BusinessException(
                ErrorCode.CONFLICT,
                "验证码已使用。本机账号未能写入，请重新获取验证码后再试。",
            ) from error
        raise
    set_session_cookie(
        response,
        settings,
        token,
        max_age_seconds=max_age_seconds,
        request=request,
    )
    request.app.state.global_log.append("success", "系统后台", "账号", registered_note)
    return public_user(user)


@router.post(
    "/auth/login",
    response_model=UserResponse,
    status_code=status.HTTP_200_OK,
    # 路由级节流：账号桶之外还有一层「同 IP 每分钟最多 10 次」的粗粒度闸门。登录本身是低频操作，正常用户一次会话只发一两次请求。
    dependencies=[Depends(rate_limit(10, 60.0))],
)
def login(payload: LoginRequest, request: Request, response: Response) -> UserResponse:
    with request.app.state.database.session_factory() as session:
        return _login(session, payload, request, response)


def _login(session: Session, payload: LoginRequest, request: Request, response: Response) -> UserResponse:
    require_same_origin_write(request)
    account = payload.username.strip()
    account_lower = account.lower()
    account_ref = _account_ref(account)
    limiter_keys = _login_limiter_keys(request, account_lower)
    #: 跨 IP 聚合的账号桶键：与上面的 IP 桶分开，避免两类阈值互相污染。
    account_key = f"acct:{account_lower}"
    limiter: LoginAttemptLimiter = request.app.state.login_limiter
    account_limiter = _account_limiter(request)
    retry_after = max(
        *[limiter.retry_after(key) for key in limiter_keys],
        account_limiter.retry_after(account_key),
    )
    if any(limiter.blocked(key) for key in limiter_keys) or account_limiter.blocked(account_key):
        log_operation(
            request,
            "warning",
            "系统后台",
            "账号",
            "登录失败次数过多，请稍后再试。",
            actor=account_ref,
            code="ADMIN_LOGIN_LOCKED",
            eventType="认证与安全",
            phase="login",
        )
        raise BusinessException(
            ErrorCode.VALIDATION_FAILED,
            api_error("AUTH_LOGIN_RATE_LIMITED"),
            http_status=status.HTTP_429_TOO_MANY_REQUESTS,
            headers=retry_after_headers(retry_after),
        )
    user = session.scalar(
        select(User).where(or_(func.lower(User.username) == account_lower, func.lower(User.email) == account_lower))
    )
    # ``verify_password_or_dummy``：账号不存在 / 已停用时也跑一次 argon2，避免用响应时间判断「本机唯一管理员账号是否存在」。
    password_ok = verify_password_or_dummy(payload.password, user.password if user is not None else None)
    # 单用户登录授权：家庭成员（MEMBER）只是家庭档案与设备归属，不是登录账号。
    # 即使历史库里有带口令的 MEMBER 行，也只放行 ADMIN，且按统一凭据错误回复以免枚举。
    is_admin = user is not None and str(getattr(user, "role", "") or "ADMIN").strip().upper() == "ADMIN"
    if user is None or not is_admin or not user.is_active or not password_ok:
        for key in limiter_keys:
            limiter.record_failure(key)
        account_limiter.record_failure(account_key)
        raise BusinessException(ErrorCode.UNAUTHORIZED, api_error("AUTH_CREDENTIALS_INVALID"))
    for key in limiter_keys:
        limiter.reset(key)
    account_limiter.reset(account_key)
    prune_expired_sessions(session)
    token = create_login_session(session, request, user.id, max_age_seconds=_session_max_age(request))
    session.commit()
    set_session_cookie(
        response,
        request.app.state.settings,
        token,
        max_age_seconds=_session_max_age(request),
        request=request,
    )
    log_operation(
        request,
        "success",
        "系统后台",
        "账号",
        f"账号 {account_ref} 已登录",
        actor=account_ref,
        code="ADMIN_LOGIN_SUCCEEDED",
        eventType="操作记录",
        operation="管理员登录",
    )
    return public_user(user)


async def _disconnect_realtime(request: Request, user_id: str) -> None:
    """切断某账号的实时连接（登出 / 改密 / 重置密码共用）。"""
    gateway = getattr(request.app.state, "realtime", None)
    if gateway is not None and user_id:
        await gateway.disconnect_user(user_id)


@router.post(
    "/auth/password/reset",
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(rate_limit(5, 60.0))],
)
async def reset_password(
    payload: PasswordResetRequest,
    request: Request,
    response: Response,
) -> dict:
    """用注册邮箱验证码重置本机管理员密码（未登录可调用）。

    顺序是「**先验码**、再查库」：验证码由商店校验并消费，没有码的人拿不到任何关于
    「这个邮箱是不是本机账号」的差异化响应。验码通过后邮箱必然已通过商店验证，
    因此命中用户时也顺带把 ``email_verified_at`` 补上。

    改密后**吊销全部会话**并清掉当前 Cookie —— 与 ``clear_login_sessions`` 的既有语义
    一致（改密即全端下线）。刻意**不**改 ``is_active``：被停用的账号重置完仍然登不进来。
    """
    require_same_origin_write(request)
    if not is_password_policy_compliant(payload.password):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=PASSWORD_POLICY_MESSAGE,
        )
    await _verify_email_code(request, payload.email, payload.code, purpose="homeos_reset")
    session_factory = request.app.state.database.session_factory
    result = await run_db(_reset_password_in_db, session_factory, payload.email, payload.password)
    if result is None:
        raise BusinessException(
            ErrorCode.VALIDATION_FAILED,
            "验证码已使用，但该邮箱未绑定本机账号。请确认邮箱后重新获取验证码。",
        )
    user_id, username = result
    invalidate_session_cache(None)
    clear_session_cookie(response, request.app.state.settings, request)
    log_operation(
        request,
        "success",
        "系统后台",
        "账号",
        f"账号 {username} 通过邮箱验证码重置了密码",
        actor=username,
        code="ADMIN_ACCOUNT_CONFIGURED",
        eventType="操作记录",
    )
    # 光删 DB 会话不够：WS 在握手时一次性鉴权、之后不再查库，必须显式切断。
    await _disconnect_realtime(request, user_id)
    return {"reset": True}


@router.post(
    "/auth/password/change",
    response_model=UserResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(rate_limit(5, 60.0))],
)
async def change_password(
    payload: PasswordChangeRequest,
    request: Request,
    response: Response,
    user: CurrentUser,
) -> UserResponse:
    """已登录管理员修改本机密码。

    改密即轮换会话：清掉全部 DB 会话后立刻签发新会话给当前浏览器——否则被盗旧 Cookie 在改密后仍有效。
    """
    require_same_origin_write(request)
    settings = request.app.state.settings
    session_factory = request.app.state.database.session_factory
    max_age_seconds = _session_max_age(request)
    account_id, username, token, user_payload = await run_db(
        _change_password_in_db,
        session_factory,
        request,
        user.id,
        payload.current_password,
        payload.new_password,
        max_age_seconds,
    )
    invalidate_session_cache(None)
    set_session_cookie(
        response,
        settings,
        token,
        max_age_seconds=max_age_seconds,
        request=request,
    )
    request.app.state.global_log.append("success", "系统后台", "账号", f"账号 {username} 已修改密码")
    await _disconnect_realtime(request, account_id)
    return user_payload


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    request: Request,
    response: Response,
) -> None:
    # 登出在 CSRF 豁免表里，但同站不同端口即可发 POST 踢下线，来源校验补位。
    require_same_origin_write(request)
    settings = request.app.state.settings
    token = request.cookies.get(settings.cookie_name, "")
    username = "用户"
    revoked_user_id: str | None = None
    ended = False
    if token:
        session_factory = request.app.state.database.session_factory
        username, revoked_user_id = await run_db(_logout_in_db, session_factory, token)
        invalidate_session_cache(token)
        ended = revoked_user_id is not None
    # 找不到会话（重复登出 / Cookie 已被清）也要留一条：只清登录标记，不算「已退出」。
    message = f"{username} 已退出登录" if ended else "已处理退出请求：未找到已有会话，返回清除登录标记。"
    log_operation(
        request,
        "info",
        "系统后台",
        "账号",
        message,
        actor=username,
        code="LOGIN_SESSION_ENDED" if ended else "LOGIN_MARKER_CLEARED",
        eventType="操作记录",
        operation="结束管理员登录",
    )
    clear_session_cookie(response, settings, request)
    # 光删 DB 会话不够：WS 连接握一次就不查库了，登出后那条连接还会持续收到状态变更。
    gateway = getattr(request.app.state, "realtime", None)
    if gateway is not None and revoked_user_id:
        await gateway.disconnect_user(revoked_user_id)


@router.get("/auth/ticket")
def media_ticket(request: Request, response: Response, database: DatabaseSession) -> dict[str, Any]:
    """签发 60 秒短票据：``<img>`` / MJPEG / SSE 用 ``?ticket=`` 走同一会话。

    票据只换「原始会话令牌」的短时访问权，不能续期、不能提权；媒体端点仍然
    ``refresh=False``，因此吊销账号时已建立的流会在下一次复检被掐断。
    """
    authenticated_user(request, response, database)
    settings = request.app.state.settings
    session_token = request.cookies.get(settings.cookie_name, "")
    if not session_token:
        # Cookie 不在（例如已用票据鉴权）时不签发，避免用票据换新票据。
        unauthorized("请先登录。")
    return {"success": True, "ticket": issue_ticket(session_token), "expiresIn": TICKET_TTL_SECONDS}


@router.get("/auth/me", response_model=UserResponse)
def me(request: Request, response: Response, database: DatabaseSession) -> UserResponse:
    try:
        user = authenticated_user(request, response, database)
    except BusinessException as error:
        settings = request.app.state.settings
        if request.cookies.get(settings.cookie_name):
            # 失效 Cookie 不清的话外壳每次探测都多一发必然 401。仅在首屏探测这一处清，其它接口可能与刚完成的登录并发，删 Cookie 会误删新会话。
            cleared = Response()
            clear_session_cookie(cleared, settings, request)
            error.headers = {"set-cookie": cleared.headers["set-cookie"]}
        raise
    return public_user(user)


@router.patch("/auth/profile", response_model=UserResponse)
def update_profile(
    payload: ProfileUpdateRequest,
    request: Request,
    response: Response,
    database: DatabaseSession,
) -> UserResponse:
    """修改本机资料（本轮只允许显示名；建号 / 改密 / 启停不在本期）。"""
    require_same_origin_write(request)
    user = authenticated_user(request, response, database)
    name = payload.displayName
    if name is not None and not isinstance(name, str):
        raise BusinessException(ErrorCode.VALIDATION_FAILED, "displayName 须为字符串")
    cleaned = "" if name is None else name.strip()
    if len(cleaned) > 64:
        raise BusinessException(ErrorCode.VALIDATION_FAILED, "显示名最长 64 个字符")
    row = database.get(User, user.id)
    if row is None:
        unauthorized("登录状态已失效，请重新登录。")
    row.display_name = cleaned or None
    database.commit()
    database.refresh(row)
    request.app.state.global_log.append("info", "系统后台", "账号", "账号资料已更新")
    return public_user(row)


@router.patch("/auth/profile/avatar")
def update_avatar(
    payload: AvatarUpdateRequest,
    request: Request,
    response: Response,
    database: DatabaseSession,
) -> dict[str, Any]:
    """修改头像：预设（sun…cat）/ 自定义 JPEG / 清空（``null``）。"""
    from ..avatar_image import is_avatar_image

    require_same_origin_write(request)
    user = authenticated_user(request, response, database)
    preset = payload.avatarPreset
    if preset is not None and preset not in (*AVATAR_PRESETS, "custom"):
        raise BusinessException(ErrorCode.VALIDATION_FAILED, "头像预设不合法")
    image: str | None = None
    if preset == "custom":
        if not is_avatar_image(payload.avatarImage):
            raise BusinessException(
                ErrorCode.VALIDATION_FAILED, "自定义头像须为 256×256 的 JPEG（≤128KB）"
            )
        image = str(payload.avatarImage)
    row = database.get(User, user.id)
    if row is None:
        unauthorized("登录状态已失效，请重新登录。")
    row.avatar_preset = preset
    row.avatar_image = image
    database.commit()
    database.refresh(row)
    return {
        "success": True,
        "avatarPreset": row.avatar_preset,
        # 与参考实现一致：custom 时把图片回给调用方（前端无需再拉一次）
        **({"avatarImage": row.avatar_image} if row.avatar_preset == "custom" else {}),
    }


@router.get("/auth/restrictions")
def get_entity_restrictions(
    request: Request,
    response: Response,
    database: DatabaseSession,
    _owner: User = Depends(owner_only_user),
) -> dict[str, Any]:
    """读取当前管理员账号的实体白名单。空列表表示不额外限制。"""
    user = authenticated_user(request, response, database)
    row = database.get(User, user.id)
    if row is None:
        unauthorized("登录状态已失效，请重新登录。")
    return {"restrictions": resolve_restrictions(row.preferences) or []}


@router.put("/auth/restrictions")
def put_entity_restrictions(
    payload: EntityRestrictionsRequest,
    request: Request,
    response: Response,
    database: DatabaseSession,
    _owner: User = Depends(owner_only_user),
) -> dict[str, Any]:
    """写入当前管理员账号的实体白名单。空列表清除限制。"""
    require_same_origin_write(request)
    require_settings_unlocked(request, database)
    user = authenticated_user(request, response, database)
    row = database.get(User, user.id)
    if row is None:
        unauthorized("登录状态已失效，请重新登录。")
    cleaned = [str(item).strip() for item in payload.restrictions if str(item or "").strip()]
    prefs = read_json_object(row.preferences)
    if cleaned:
        prefs["entityRestrictions"] = cleaned
    else:
        prefs.pop("entityRestrictions", None)
        access = prefs.get("access")
        if isinstance(access, dict):
            access.pop("restrictions", None)
    row.preferences = json.dumps(prefs, ensure_ascii=False)
    database.commit()
    invalidate_session_cache(None)
    request.app.state.global_log.append("info", "系统后台", "账号", "实体访问白名单已更新")
    return {"restrictions": cleaned}


@router.get("/auth/users")
def list_members(
    request: Request,
    _owner: User = Depends(owner_only_user),
) -> list[dict[str, Any]]:
    """成员摘要列表（仅管理员）。

    **不返回**邮箱、口令哈希或任何凭据字段。头像只给预设 + 是否有自定义图的标记：
    列表里逐人下发 128KB 图片会让这个接口变成成员数 × 头像体积。
    """
    with request.app.state.database.session_factory() as session:
        rows = session.scalars(select(User).order_by(User.created_at.asc())).all()
        return [_member_payload(row) for row in rows]


def _validation(message: str) -> BusinessException:
    return BusinessException(ErrorCode.VALIDATION_FAILED, message)


def _revoke_member_grants(
    session: Session, user_id: str, revoke_at: datetime
) -> None:
    """撤销成员名下所有仍有效的音箱授权（停用/删除成员时调用）。"""
    session.execute(
        update(VoiceDeviceGrant)
        .where(VoiceDeviceGrant.member_id == user_id, VoiceDeviceGrant.revoked_at.is_(None))
        .values(
            revoked_at=revoke_at,
            pairing_hash=None,
            pairing_expires=None,
            access_hash=None,
            access_expires=None,
        )
    )


def _cancel_member_self_tasks(session: Session, user_id: str) -> None:
    """删除成员时停用其仅通知本人的任务（一次性与周期都停，避免幽灵定时任务继续触发）。"""
    rows = session.scalars(
        select(AgentScheduledTask).where(AgentScheduledTask.enabled.is_(True))
    ).all()
    for row in rows:
        try:
            actor = json.loads(row.actor or "{}")
        except (TypeError, ValueError):  # fmt: skip
            continue
        if not isinstance(actor, dict) or str(actor.get("userId") or actor.get("user_id") or "") != user_id:
            continue
        try:
            meta = json.loads(row.meta or "{}")
        except (TypeError, ValueError):  # fmt: skip
            meta = {}
        scope = str(meta.get("notifyScope") or "SELF").upper() if isinstance(meta, dict) else "SELF"
        if scope == "ALL":
            continue
        row.enabled = False
        row.next_run_at = None
        row.last_status = "CANCELLED"


def _remove_member_from_notify_lists(session: Session, user_id: str) -> None:
    """把已删除成员从所有音箱的默认推送名单里摘掉，避免留下指向不存在账号的脏 id。"""
    rows = session.scalars(
        select(VoiceDeviceGrant).where(VoiceDeviceGrant.notify_member_ids.is_not(None))
    ).all()
    for row in rows:
        try:
            parsed = json.loads(row.notify_member_ids or "[]")
        except (TypeError, ValueError):  # fmt: skip
            continue
        if not isinstance(parsed, list) or user_id not in parsed:
            continue
        remaining = [item for item in parsed if item != user_id and isinstance(item, str) and item.strip()]
        row.notify_member_ids = json.dumps(remaining, ensure_ascii=False) if remaining else None


@router.post("/auth/users", status_code=status.HTTP_201_CREATED)
def create_member(
    payload: MemberCreateRequest,
    request: Request,
    database: DatabaseSession,
    _owner: User = Depends(owner_only_user),
) -> dict[str, Any]:
    """创建家庭成员档案（仅允许 ``MEMBER``；管理员账号唯一且由首装创建）。

    本项目是单用户登录授权：成员只用于语音终端归属、传话点名与推送收件人，
    **不是登录账号**，因此不设口令（写入无本地凭据哨兵，``/auth/login`` 也拒绝 MEMBER）。
    """
    require_same_origin_write(request)
    if payload.role is not None and payload.role != "MEMBER":
        raise BusinessException(ErrorCode.FORBIDDEN, "Only MEMBER accounts can be created")
    if "password" in payload.model_fields_set:
        raise _validation("Family members cannot sign in")
    username = payload.username
    if not isinstance(username, str) or not username.strip():
        raise _validation("Username required")
    cleaned_username = username.strip()
    if len(cleaned_username) > 64 or any(ord(ch) < 32 or ord(ch) == 127 for ch in cleaned_username):
        raise _validation("Invalid username")
    display_name = payload.displayName
    if display_name is not None and not isinstance(display_name, str):
        raise _validation("Invalid display name")
    if isinstance(display_name, str) and len(display_name.strip()) > 64:
        raise _validation("Display name must be 1-64 characters")
    if payload.allowAppIntercom is not None and not isinstance(payload.allowAppIntercom, bool):
        raise _validation("Invalid allowAppIntercom value")
    aliases_json: str | None = None
    if "aliases" in payload.model_fields_set:
        try:
            aliases_json = normalize_user_aliases_input(payload.aliases)
        except UserAliasValidationError as error:
            raise _validation(str(error)) from error
    row = User(
        username=cleaned_username,
        password=EXTERNAL_PASSWORD_SENTINEL,
        display_name=(display_name.strip() or None) if isinstance(display_name, str) else None,
        aliases=aliases_json,
        allow_app_intercom=(
            payload.allowAppIntercom if isinstance(payload.allowAppIntercom, bool) else True
        ),
        role="MEMBER",
        is_active=True,
    )
    database.add(row)
    try:
        database.commit()
    except IntegrityError as error:
        database.rollback()
        raise BusinessException(ErrorCode.CONFLICT, "Username already exists") from error
    database.refresh(row)
    request.app.state.global_log.append(
        "info", "系统后台", "账号", f"已创建家庭成员 {row.username}"
    )
    return _member_payload(row)


@router.patch("/auth/users/{user_id}")
def update_member(
    user_id: str,
    payload: MemberUpdateRequest,
    request: Request,
    database: DatabaseSession,
    _owner: User = Depends(owner_only_user),
) -> dict[str, Any]:
    """局部更新成员：显示名 / 别名 / App 广播权限 / 启停。角色与登录口令不可修改。"""
    require_same_origin_write(request)
    fields = payload.model_fields_set
    if "role" in fields:
        raise BusinessException(ErrorCode.FORBIDDEN, "Account roles cannot be changed")
    row = database.get(User, user_id)
    if row is None:
        raise BusinessException(ErrorCode.NOT_FOUND, "User not found")
    is_admin = str(getattr(row, "role", "") or "ADMIN").upper() == "ADMIN"

    updates: dict[str, Any] = {}
    if "displayName" in fields:
        value = payload.displayName
        if value is not None and not isinstance(value, str):
            raise _validation("Invalid display name")
        if isinstance(value, str) and len(value.strip()) > 64:
            raise _validation("Display name must be 1-64 characters")
        updates["display_name"] = (value.strip() or None) if isinstance(value, str) else None
    if "aliases" in fields:
        try:
            updates["aliases"] = normalize_user_aliases_input(payload.aliases)
        except UserAliasValidationError as error:
            raise _validation(str(error)) from error
    if "allowAppIntercom" in fields:
        value = payload.allowAppIntercom
        if not isinstance(value, bool):
            raise _validation("Invalid allowAppIntercom value")
        if is_admin and value is False:
            raise BusinessException(
                ErrorCode.FORBIDDEN, "Administrator broadcast permission cannot be disabled"
            )
        updates["allow_app_intercom"] = value
    if "isActive" in fields:
        value = payload.isActive
        if not isinstance(value, bool):
            raise _validation("Invalid active status")
        if is_admin and value is False:
            raise BusinessException(ErrorCode.FORBIDDEN, "The administrator cannot be disabled")
        updates["is_active"] = value
    if "password" in fields:
        raise _validation("Family members cannot sign in")

    for key, value in updates.items():
        setattr(row, key, value)
    if updates.get("is_active") is False:
        _revoke_member_grants(database, row.id, datetime.now(UTC))
        clear_login_sessions(database, row.id)
    database.commit()
    database.refresh(row)
    if updates.get("is_active") is False:
        invalidate_session_cache(None)
    request.app.state.global_log.append(
        "info", "系统后台", "账号", f"已更新家庭成员 {row.username}"
    )
    return _member_payload(row)


@router.delete("/auth/users/{user_id}")
def delete_member(
    user_id: str,
    request: Request,
    database: DatabaseSession,
    _owner: User = Depends(owner_only_user),
) -> dict[str, Any]:
    """删除普通成员（不能删除自己与管理员）；同步撤销其音箱授权与本人一次性任务。"""
    require_same_origin_write(request)
    if _owner.id == user_id:
        raise BusinessException(ErrorCode.FORBIDDEN, "You cannot delete your own account")
    row = database.get(User, user_id)
    if row is None:
        raise BusinessException(ErrorCode.NOT_FOUND, "User not found")
    if str(getattr(row, "role", "") or "ADMIN").upper() != "MEMBER":
        raise BusinessException(ErrorCode.FORBIDDEN, "The administrator cannot be removed")
    now = datetime.now(UTC)
    _revoke_member_grants(database, row.id, now)
    _cancel_member_self_tasks(database, row.id)
    _remove_member_from_notify_lists(database, row.id)
    clear_login_sessions(database, row.id)
    removed_username = row.username
    database.delete(row)
    database.commit()
    invalidate_session_cache(None)
    request.app.state.global_log.append(
        "info", "系统后台", "账号", f"已删除家庭成员 {removed_username}"
    )
    return {"success": True}
