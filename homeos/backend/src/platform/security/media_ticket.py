from __future__ import annotations

import secrets
import threading
import time

#: 票据有效期（秒）。与参考实现的 60s 一致。
TICKET_TTL_SECONDS = 60
#: 同时存在的票据上限：超过后按过期时间淘汰最旧的一批。
MAX_TICKETS = 512

#: 票据**只**在这些路径上生效（媒体代理 / HLS / 图片）。
#: 少一条会让对应媒体拉不到，多一条就是权限放大 —— 新增媒体路由时必须同步这里。
MEDIA_TICKET_PATH_PREFIXES = (
    "/api/camera_proxy/",
    "/api/camera_proxy_stream/",
    "/api/image_proxy/",
    "/api/media_player_proxy/",
    "/api/hls/",
    "/api/camera_hls/",
)

_tickets: dict[str, tuple[str, float]] = {}
_lock = threading.Lock()


def ticket_path_allowed(path: str) -> bool:
    """该请求路径是否允许用 ``?ticket=`` 鉴权（仅媒体）。"""
    text = str(path or "")
    return any(text.startswith(prefix) for prefix in MEDIA_TICKET_PATH_PREFIXES)


def issue_ticket(session_token: str, ttl: int = TICKET_TTL_SECONDS) -> str:
    """为一条有效会话令牌签发短票据。空令牌不签（调用方应先校验登录态）。"""
    token = str(session_token or "").strip()
    if not token:
        raise ValueError("session token is required")
    ticket = secrets.token_urlsafe(32)
    expires_at = time.monotonic() + max(1, int(ttl))
    with _lock:
        _prune()
        if len(_tickets) >= MAX_TICKETS:
            oldest = sorted(_tickets, key=lambda key: _tickets[key][1])[: len(_tickets) // 2]
            for key in oldest:
                _tickets.pop(key, None)
        _tickets[ticket] = (token, expires_at)
    return ticket


def resolve_ticket(ticket: str | None) -> str | None:
    """票据 → 原始会话令牌；无效/过期返回 ``None``（并顺手删除过期项）。"""
    key = str(ticket or "").strip()
    if not key:
        return None
    with _lock:
        entry = _tickets.get(key)
        if entry is None:
            return None
        token, expires_at = entry
        if expires_at <= time.monotonic():
            _tickets.pop(key, None)
            return None
        return token


def _prune() -> None:
    now = time.monotonic()
    for key in [key for key, (_, expires_at) in _tickets.items() if expires_at <= now]:
        _tickets.pop(key, None)


def clear_tickets() -> None:
    """测试 / 停机清理。"""
    with _lock:
        _tickets.clear()


__all__ = [
    "MAX_TICKETS",
    "TICKET_TTL_SECONDS",
    "clear_tickets",
    "issue_ticket",
    "resolve_ticket",
]
