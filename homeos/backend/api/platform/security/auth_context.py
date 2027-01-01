"""鉴权依赖：DB 会话解析与登录守卫。

会话真相源是 homeos-3d 的 ``sessions`` 表（``LoginSession``）：Cookie
``settings.cookie_name`` 携带不透明令牌，落库形态为其 sha256，因而会话**可服务端吊销**，
并自带滑动续期。

**角色维度只在「管理员」这一侧**：HomeOS 是单用户登录授权 —— 注册即唯一可登录账号
（``users.role == 'ADMIN'``）。家庭成员（``MEMBER``）只作语音终端归属/传话点名/推送收件人的
家庭档案，**不是登录账号**：``/auth/login`` 只放行 ADMIN，本模块解析会话时也会拒绝非 ADMIN
账号（防止历史库里带口令的成员行再次获得会话）。因此本模块只提供「是否已登录」判定；
「只有管理员能改系统级配置」这条边界由 ``dependencies.owner_only_user`` 按库里的 ``role`` 判定。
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
from sqlalchemy import bindparam, select, update
from sqlalchemy.orm import Session

from .media_ticket import resolve_ticket, ticket_path_allowed
from .session_store import (
    LAST_SEEN_REFRESH_SECONDS,
    session_token_hash,
    set_session_cookie,
)
from ..database.json_field import read_json_object
from ..database.models import LoginSession, User
from ..http.errors import forbidden, unauthorized
from ..runtime.numbers import as_aware_utc

#: 登录会话解析缓存：受保护请求在 TTL 内不再查 sessions 表。登出 / 改密会显式清空，因此窗口只影响「同一 token 的并发请求」，不延长吊销。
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


#: 静态资源门禁（``signed_in``）的「会话有效」判定缓存：与上面同一把锁、同一 TTL，并由 ``invalidate_session_cache`` 一并清空，吊销语义与用户解析缓存一致。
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


#: 会话续期（``last_seen_at`` / ``expires_at``）的延迟写回：请求路径只在内存脏表里合并，
#: 后台守护线程按周期批量 UPDATE 回库。收敛目标：高频请求下不再出现每请求一次的 SQLite
#: commit 写放大。语义保证：
#:
#: - 过期判定 / 吊销行为不变：脏表写回滞后是秒级（远小于刷新阈值
#:   ``LAST_SEEN_REFRESH_SECONDS`` 与会话生存期），过期清理与登出清缓存仍走原同步路径；
#: - 写回失败的批次合并回脏表等下一轮重试；行已被吊销 / 删除时 UPDATE 命中 0 行，自然无害。
_SESSION_RENEWAL_FLUSH_SECONDS = 2.0
_SESSION_RENEWAL_MAX_DIRTY = 4096
_SESSION_RENEWAL_CHUNK_SIZE = 512
_renewal_dirty: dict[str, tuple[datetime, datetime]] = {}
_renewal_lock = threading.Lock()
_renewal_thread: threading.Thread | None = None
_renewal_stop = threading.Event()
_renewal_wakeup = threading.Event()
_renewal_session_factory: Any = None


def _take_renewal_batch() -> dict[str, tuple[datetime, datetime]]:
    global _renewal_dirty
    with _renewal_lock:
        batch = _renewal_dirty
        _renewal_dirty = {}
        return batch


def _write_renewal_batch(batch: dict[str, tuple[datetime, datetime]]) -> None:
    """把一批续期按分片 executemany 写回库；失败分片合并回脏表等下一轮重试。"""
    if not batch:
        return
    factory = _renewal_session_factory
    if factory is None:
        return
    stmt = (
        update(LoginSession)
        .where(LoginSession.id_hash == bindparam("b_id_hash"))
        .values(
            last_seen_at=bindparam("b_last_seen"),
            expires_at=bindparam("b_expires_at"),
        )
    )
    items = list(batch.items())
    for start in range(0, len(items), _SESSION_RENEWAL_CHUNK_SIZE):
        chunk = items[start : start + _SESSION_RENEWAL_CHUNK_SIZE]
        params = [
            {
                "b_id_hash": id_hash,
                "b_last_seen": last_seen,
                "b_expires_at": expires_at,
            }
            for id_hash, (last_seen, expires_at) in chunk
        ]
        try:
            with factory() as session:
                session.execute(stmt, params)
                session.commit()
        except Exception as exc:
            logger.debug("会话续期写回失败，合并回脏表重试: %s", exc)
            with _renewal_lock:
                for id_hash, (last_seen, expires_at) in chunk:
                    _renewal_dirty.setdefault(id_hash, (last_seen, expires_at))


def _flush_session_renewals() -> None:
    """把当前脏表整批写回（后台线程与停机收敛共用）。"""
    _write_renewal_batch(_take_renewal_batch())


def _ensure_renewal_flusher() -> None:
    """懒启动后台写回线程（守护线程；进程退出即终止）。"""
    global _renewal_thread
    with _renewal_lock:
        if _renewal_thread is not None and _renewal_thread.is_alive():
            return
        _renewal_stop.clear()
        _renewal_thread = threading.Thread(
            target=_renewal_flush_loop, name="session-renewal-flush", daemon=True
        )
        _renewal_thread.start()


def _renewal_flush_loop() -> None:
    while not _renewal_stop.is_set():
        _renewal_wakeup.wait(_SESSION_RENEWAL_FLUSH_SECONDS)
        _renewal_wakeup.clear()
        if _renewal_stop.is_set():
            break
        _flush_session_renewals()


def _mark_session_renewed(session_factory: Any, id_hash: str, last_seen: datetime, expires_at: datetime) -> None:
    """登记一次会话续期（内存合并）；溢出时只唤醒后台线程，不在请求线程同步写库。"""
    global _renewal_session_factory
    _renewal_session_factory = session_factory
    with _renewal_lock:
        _renewal_dirty[id_hash] = (last_seen, expires_at)
        overflow = len(_renewal_dirty) >= _SESSION_RENEWAL_MAX_DIRTY
    _ensure_renewal_flusher()
    if overflow:
        _renewal_wakeup.set()


def flush_session_renewals() -> None:
    """停机收敛：把剩余续期写回（幂等）。挂接到 bootstrap 停机链，须在数据库释放前调用。"""
    _flush_session_renewals()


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
    # ORM ``User.preferences`` 落库是 JSON 文本；不先解析的话 HTTP ACL 会把已配置的白名单当成「未配置」而放行。
    if isinstance(preferences, str):
        preferences = read_json_object(preferences)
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
        "isActive": bool(getattr(user, "is_active", True)),
        "restrictions": resolve_restrictions(getattr(user, "preferences", None)),
        "mfa": True,
        "notificationPrefs": {},
        "allowedSceneIds": None,
    }


def authenticate_session(
    request: Request,
    response: Response,
    session: Session,
    *,
    refresh: bool = True,
    read_only: bool = False,
) -> User | None:
    """HTTP 请求唯一的 DB 会话入口：解析 + 滑动续期 + 回写 Cookie。

    设计要点：

    - **Cookie 与服务端记录同寿**：会话记录续期后立即把新的到期时间写回 Cookie，
      否则服务端已续、浏览器却按旧期限丢弃 Cookie，表现为「用着用着就掉线」。
    - 只有超过 ``LAST_SEEN_REFRESH_SECONDS`` 才续期与 ``Set-Cookie``，避免只读请求
      写放大（与 ``session_store.resolve_login_session`` 的阈值一致）；续期的库写入
      不再同步 commit，而是并入内存脏表由后台线程批量写回（见 ``_mark_session_renewed``）。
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
        # ``?ticket=``：``<img>`` / MJPEG / SSE 无法携带自定义头时的短票据通道。只在媒体路径上认（见 ``media_ticket.MEDIA_TICKET_PATH_PREFIXES``）：否则 URL 泄露一次就从「60 秒看一张图」变成「全 API 的 Bearer 凭据」。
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
    if as_aware_utc(record.expires_at) <= now:
        if not read_only:
            session.delete(record)
            session.commit()
        return None
    max_age = settings.session_max_age_seconds
    if refresh and not read_only and not ticket_authenticated and now - as_aware_utc(record.last_seen_at) >= timedelta(
        seconds=LAST_SEEN_REFRESH_SECONDS
    ):
        # 续期延迟写回：只改内存脏表、由后台线程批量 UPDATE（不碰 ORM 对象，避免请求
        # 会话后续 commit 顺带刷库）。写回滞后为秒级，过期判定 / 吊销语义不变。
        _mark_session_renewed(
            request.app.state.database.session_factory, record.id_hash, now, now + timedelta(seconds=max_age)
        )
        set_session_cookie(response, settings, token, max_age_seconds=max_age, request=request)
    if user is None or not getattr(user, "is_active", True):
        if not read_only:
            session.delete(record)
            session.commit()
        return None
    # 单用户登录授权：只有管理员账号能持有登录会话；成员（MEMBER）只是家庭档案。
    if str(getattr(user, "role", "") or "ADMIN").strip().upper() != "ADMIN":
        if not read_only:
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
    if user.get("isActive") is False:
        forbidden("账号已停用")
    return user


__all__ = [
    "authenticate_session",
    "flush_session_renewals",
    "get_current_user",
    "invalidate_session_cache",
    "require_owner",
    "require_user",
]
