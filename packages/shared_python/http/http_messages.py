"""HTTP 错误文案与正则生成物 —— 不要手改。

真源：``ops/contracts/http-messages.json``
生成：``node ops/scripts/sync/sync-http-messages.mjs``（``--check`` 用于门禁）

TS 侧同一份生成物见 ``packages/shared/src/infra/errors/http-messages.ts``。
"""

from __future__ import annotations

import re

HTTP_MESSAGE_TEXTS: dict[str, str] = {
    "badRequest": "请求无效",
    "forbidden": "没有权限执行此操作",
    "notFound": "请求的资源不存在",
    "conflict": "操作冲突，请刷新后重试",
    "timeout": "请求超时，请稍后重试",
    "rateLimited": "操作过于频繁，请约 1 分钟后再试",
    "internalServerError": "服务器内部错误",
    "csrf": "安全校验失败，请刷新页面后重试",
    "tokenExpired": "登录已过期，请重新登录",
}

HTTP_STATUS_MESSAGES: dict[int, str] = {
    400: HTTP_MESSAGE_TEXTS["badRequest"],
    403: HTTP_MESSAGE_TEXTS["forbidden"],
    404: HTTP_MESSAGE_TEXTS["notFound"],
    408: HTTP_MESSAGE_TEXTS["timeout"],
    409: HTTP_MESSAGE_TEXTS["conflict"],
    429: HTTP_MESSAGE_TEXTS["rateLimited"],
    500: HTTP_MESSAGE_TEXTS["internalServerError"],
}

HTTP_MESSAGE_PATTERNS: dict[str, re.Pattern[str]] = {
    "throttler": re.compile("throttler|too many requests", re.IGNORECASE),
    "badRequest": re.compile("^bad request$", re.IGNORECASE),
    "forbidden": re.compile("^forbidden$", re.IGNORECASE),
    "forbiddenResource": re.compile("forbidden resource", re.IGNORECASE),
    "notFound": re.compile("^not found$", re.IGNORECASE),
    "conflict": re.compile("^conflict$", re.IGNORECASE),
    "timeout": re.compile("timeout|timed?\\s*out", re.IGNORECASE),
    "internalServerError": re.compile("internal server error", re.IGNORECASE),
    "csrf": re.compile("csrf", re.IGNORECASE),
    "tokenExpired": re.compile("jwt expired|token expired|invalid token|jwt malformed", re.IGNORECASE),
}

__all__ = [
    "HTTP_MESSAGE_PATTERNS",
    "HTTP_MESSAGE_TEXTS",
    "HTTP_STATUS_MESSAGES",
]
