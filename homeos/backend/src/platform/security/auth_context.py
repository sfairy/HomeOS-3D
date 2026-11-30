"""鉴权依赖：DB 会话解析与登录守卫。

会话真相源是 homeos-3d 的 ``sessions`` 表（``LoginSession``）：Cookie
``settings.cookie_name`` 携带不透明令牌，落库形态为其 sha256，因而会话**可服务端吊销**，
并自带滑动续期。

**角色维度只在「管理员」这一侧**：HomeOS 仍是单账号部署 —— 注册即唯一账号，``users.role``
恒为 ``ADMIN``，库里不存在非管理员用户（也没有创建成员的入口，见 ``api/auth.py``）。
因此本模块只提供「是否已登录」判定；「只有管理员能改系统级配置」这条边界由
``dependencies.owner_only_user`` 按库里的 ``role`` 判定（先落地，后续加成员时零改动）。
授权边界仍落在「登录会话 + 授权许可（license）」两层上。

返回字典形状（``userId`` / ``username`` / ``role`` / ``restrictions``）保持稳定，使业务路由调用点零改动。
"""

from __future__ import annotations

import logging
import os
import threading
import time
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from .media_ticket import resolve_ticket, ticket_path_allowed
from .session_store import (
    LAST_SEEN_REFRESH_SECONDS,
    session_token_hash,
    set_session_cookie,
)
from ..core.db.models import LoginSession, User
from ..core.http.errors import forbidden, unauthorized

#: 登录会话解析缓存：受保护请求在 TTL 内不再查 sessions 表。
#: 登出 / 改密会显式清空，因此窗口只影响「同一 token 的并发请求」，不延长吊销。
_SESSION_CACHE_DEFAULT_TTL_SECONDS = 2.0


def _session_cache_ttl() -> float:
    """读 ``HOMEOS_AUTH_CACHE_SECONDS``；非法值必须回落默认值而不是让进程起不来。

    这个常量在模块导入期求值，直接 ``float(os.getenv(...))`` 会把一个拼错的环境变量
    变成「服务无法启动 + 一条与变量名无关的 ValueError」。
    """
    raw = os.getenv("HOMEOS_AUTH_CACHE_SECONDS")
    if raw is None or not str(raw).strip():
        return _SESSION_CACHE_DEFAULT_TTL_SECONDS
    try:
        return max(0.0, float(str(raw).strip()))
    except (TypeError, ValueError):  # fmt: skip
        logger.warning("环境变量 HOMEOS_AUTH_CACHE_SECONDS 不是数字（%r），按默认值 2 处理", raw)
        return _SESSION_CACHE_DEFAULT_TTL_SECONDS


logger = logging.getLogger("homeos.security.auth")
_SESSION_CACHE_TTL_SECONDS = _session_cache_ttl()
_SESSION_CACHE_MAX_ENTRIES = 256
_session_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_session_cache_lock = threading.Lock()


#: 静态资源门禁（``signed_in``）的「会话有效」判定缓存：与上面同一把锁、同一 TTL，
#: 并由 ``invalidate_session_cache`` 一并清空，吊销语义与用户解析缓存一致。
_signed_in_cache: dict[str, float] = {}


def invalidate_session_cache(token: str | None = None) -> None:
    """清空会话解析缓存；``token`` 为空时清空全部（改密 / 重置密码）。"""
    with _session_cache_lock:
        if token is None:
            _session_cache.clear()
            _signed_in_cache.clear()
            return
        key = session_token_hash(token)
        _session_cache.pop(key, None)
        _signed_in_cache.pop(key, None)


def cached_signed_in(token: str) -> bool:
    """TTL 内是否已确认过该令牌对应有效会话（命中用户解析缓存也算）。"""
    if _SESSION_CACHE_TTL_SECONDS <= 0 or not token:
        return False
    key = session_token_hash(token)
    now = time.monotonic()
    with _session_cache_lock:
        user_entry = _session_cache.get(key)
        if user_entry is not None and user_entry[0] > now:
            return True
        expires_at = _signed_in_cache.get(key)
        if expires_at is None:
            return False
        if expires_at <= now:
            _signed_in_cache.pop(key, None)
            return False
        return True


def remember_signed_in(token: str) -> None:
    if _SESSION_CACHE_TTL_SECONDS <= 0 or not token:
        return
    key = session_token_hash(token)
    with _session_cache_lock:
        if len(_signed_in_cache) >= _SESSION_CACHE_MAX_ENTRIES:
            _signed_in_cache.clear()
        _signed_in_cache[key] = time.monotonic() + _SESSION_CACHE_TTL_SECONDS


def _cached_user(token: str) -> dict[str, Any] | None:
    if _SESSION_CACHE_TTL_SECONDS <= 0:
        return None
    key = session_token_hash(token)
    now = time.monotonic()
    with _session_cache_lock:
        entry = _session_cache.get(key)
        if entry is None:
            return None
        expires_at, payload = entry
        if expires_at <= now:
            _session_cache.pop(key, None)
            return None
        return dict(payload)


def _cache_user(token: str, payload: dict[str, Any]) -> None:
    if _SESSION_CACHE_TTL_SECONDS <= 0:
        return
    key = session_token_hash(token)
    now = time.monotonic()
    with _session_cache_lock:
        if len(_session_cache) >= _SESSION_CACHE_MAX_ENTRIES:
            _session_cache.clear()
        _session_cache[key] = (now + _SESSION_CACHE_TTL_SECONDS, dict(payload))


def _settings(request: Request):
    return request.app.state.settings


def resolve_restrictions(preferences: Any = None) -> list[str] | None:
    """实体级白名单限制：从用户偏好读取，缺省视为「不限制」。

    这是与角色无关的独立维度（per-entity whitelist）。此前这里恒返回 ``None``，
    导致下游所有 `is_entity_allowed` 判定与 `require_viewer_entity` 都退化成恒放行 ——
    「实体归属校验」只写在注释里。

    当前没有写入界面，所以实际部署里仍是 ``None``（无限制）；但一旦写入（应用偏好、
    导入备份、脚本），判定立刻生效，不必再改代码。接受两种写法：

    - ``preferences["entityRestrictions"] = ["light.", "switch.foo"]``
    - ``preferences["access"]["restrictions"] = [...]``

    空列表 / 缺键 / 非数组统一归一为 ``None``（两者语义相同 = 无过滤）。
    """
    if isinstance(preferences, Mapping):
        raw = preferences.get("entityRestrictions")
        if raw is None:
            access = preferences.get("access")
            if isinstance(access, Mapping):
                raw = access.get("restrictions")
        if isinstance(raw, (list, tuple)):
            items = [str(item).strip() for item in raw if str(item or "").strip()]
            return items or None
    return None


def _user_from_db(user: Any) -> dict[str, Any]:
    """把 ORM ``User`` 归一成守卫链使用的用户字典。

    ``mfa`` 恒记 ``True``：DB 会话只在完整登录之后才签发，会话本身即代表已通过登录校验。
    ``role`` / ``displayName`` 供「仅管理员」门禁与推送收件人展示使用；缺省按管理员处理
    （老库/备份导入的行在 12 号迁移里已回填 ``ADMIN``）。
    """
    return {
        "userId": user.id,
        "username": user.username,
        "role": str(getattr(user, "role", "") or "ADMIN"),
        "displayName": getattr(user, "display_name", None),
        "restrictions": resolve_restrictions(getattr(user, "preferences", None)),
        "mfa": True,
        "notificationPrefs": {},
        "allowedSceneIds": None,
    }


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def authenticate_session(
    request: Request, response: Response, session: Session, *, refresh: bool = True
) -> User | None:
    """HTTP 请求唯一的 DB 会话入口：解析 + 滑动续期 + 回写 Cookie。

    设计要点：

    - **Cookie 与服务端记录同寿**：会话记录续期后立即把新的到期时间写回 Cookie，
      否则服务端已续、浏览器却按旧期限丢弃 Cookie，表现为「用着用着就掉线」。
    - 只有超过 ``LAST_SEEN_REFRESH_SECONDS`` 才写库与 ``Set-Cookie``，避免只读请求
      写放大（与 ``session_store.resolve_login_session`` 的阈值一致）。
    - 过期、账号删除 / 停用的会话立即清理并返回 ``None``（吊销即时生效）。

    不用 ``session_store.resolve_login_session`` 是因为那个函数不返回「是否续期」
    的信号，而这里必须知道该不该补 ``Set-Cookie``；两处阈值与判定保持同源常量。

    ``refresh=False`` 只做校验、不续期，也不写 ``Set-Cookie``：长连接（摄像头流、
    媒体代理）逐帧复检若照常续期，一条一直开着的流就能把会话无限延长，吊销要等
    流自己断开才生效。
    """
    settings = _settings(request)
    token = request.cookies.get(settings.cookie_name, "")
    #: 本次身份是否来自 ``?ticket=``。票据只做「这一次媒体请求」的身份，不能升级成 Cookie。
    ticket_authenticated = False
    if not token:
        # ``?ticket=``：``<img>`` / MJPEG / SSE 无法携带自定义头时的短票据通道。
        # 只在媒体路径上认（见 ``media_ticket.MEDIA_TICKET_PATH_PREFIXES``）：
        # 否则 URL 泄露一次就从「60 秒看一张图」变成「全 API 的 Bearer 凭据」。
        ticket = request.query_params.get("ticket")
        if ticket and ticket_path_allowed(request.url.path):
            token = resolve_ticket(ticket) or ""
            ticket_authenticated = bool(token)
    if not token:
        return None
    row = session.execute(
        select(LoginSession, User)
        .outerjoin(User, User.id == LoginSession.user_id)
        .where(LoginSession.id_hash == session_token_hash(token))
    ).first()
    if row is None:
        return None
    record, user = row
    now = datetime.now(UTC)
    if _aware(record.expires_at) <= now:
        session.delete(record)
        session.commit()
        return None
    max_age = settings.session_max_age_seconds
    if refresh and not ticket_authenticated and now - _aware(record.last_seen_at) >= timedelta(
        seconds=LAST_SEEN_REFRESH_SECONDS
    ):
        record.last_seen_at = now
        record.expires_at = now + timedelta(seconds=max_age)
        session.commit()
        set_session_cookie(response, settings, token, max_age_seconds=max_age, request=request)
    if user is None or not getattr(user, "is_active", True):
        session.delete(record)
        session.commit()
        return None
    return user


def get_current_user(request: Request, response: Response) -> dict[str, Any]:
    settings = _settings(request)
    token = request.cookies.get(settings.cookie_name, "")
    if token:
        cached = _cached_user(token)
        if cached is not None:
            return cached
    with request.app.state.database.session_factory() as session:
        user = authenticate_session(request, response, session)
    if user is None:
        if token:
            invalidate_session_cache(token)
        return unauthorized("未登录或登录已过期")
    payload = _user_from_db(user)
    if token:
        _cache_user(token, payload)
    return payload


async def require_user(request: Request, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    """受保护路由：已通过会话校验即放行（单一管理员模型，无角色判定）。"""
    return user


async def require_owner(request: Request, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    """管理员专属路由：在会话校验之上要求 ``role == ADMIN`` 且账号启用。

    保留**字典**返回形状（而非 ORM 对象），因为现存路由普遍用 ``user["userId"]`` /
    ``user.get("role")``，换成 ORM 需要改几十处调用点，风险远大于收益。

    停用账号与降权账号都在这里拦：``/system/*`` 的诊断、运行日志、设备解绑、
    清空历史这类操作一旦被普通成员拿到，等于把「管理员」这个边界抹掉。
    """
    role = str(user.get("role") or "ADMIN").strip().upper()
    if role != "ADMIN":
        forbidden("仅管理员可访问")
    return user


__all__ = [
    "authenticate_session",
    "get_current_user",
    "invalidate_session_cache",
    "require_owner",
    "require_user",
]
