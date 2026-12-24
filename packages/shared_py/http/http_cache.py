"""HTTP 条件请求（ETag / 304）的共享小工具：主后端与商店后端共用的唯一真源。

展示页每次冷启动都会重新拉草稿与素材清单。这些响应不大但很稳定，服务端只要给出
强 ETag，浏览器就会用 `If-None-Match` 回源校验，命中时返回空 304，省掉 JSON
序列化、文档解析与传输。这里集中放生成/匹配逻辑，避免各路由各写一份。

只用于"已授权后仍必须每次校验"的私有数据：`Cache-Control: private, no-cache`
表示浏览器可以存，但每次使用前都要回源确认；不要把这里的结果标成 public。

归一历史：主后端原有 ``homeos/backend/api/platform/http/http_cache.py`` 副本
（提供 make_etag/request_etag_matches/set_private_revalidate/not_modified），
shared 副本原有的 ``etag_matches(request, response)`` 已重命名为
``response_etag_matches``，两边同名不同义的 ``etag_matches`` 归一为纯字符串版
``etag_value_matches``。行为均不变。
"""
from __future__ import annotations

import hashlib
from typing import Any

from fastapi import Request, Response

__all__ = [
    "etag_value_matches",
    "make_etag",
    "not_modified",
    "request_etag_matches",
    "response_etag_matches",
    "set_private_revalidate",
]


def etag_value_matches(if_none_match: str | None, etag: str) -> bool:
    """纯字符串版的条件匹配：``If-None-Match`` 是否命中给定强 ETag。

    两个后端都有「已经在手里握着一份缓存字节，只想问一句要不要回 304」的场景
    （商店的 ``products_cache`` 就是），它们拿不到 ``Response`` 对象，也不该为了问这一句
    去构造一个。RFC 9110 的匹配规则只有一套，因此拆成纯函数，由 :func:`response_etag_matches`
    与调用方共用。判定规则：

    - 只处理 ``GET``/``HEAD`` 且响应为 200（在 :func:`response_etag_matches` 侧把关）；
    - 支持逗号分隔的多值、``*``、弱校验前缀 ``W/``；
    - 任一侧缺失 ``etag`` 或 ``if-none-match`` 都视为不命中。
    """
    if not if_none_match or not etag:
        return False
    normalized = etag.removeprefix("W/")
    return any(
        value == "*" or value.removeprefix("W/") == normalized
        for value in (part.strip() for part in if_none_match.split(","))
    )


def response_etag_matches(request: Any, response: Any) -> bool:
    """GET/HEAD 条件请求的校验器是否命中此可缓存响应。

    原名 ``etag_matches``（shared 副本）；为避免与主副本
    ``etag_matches(if_none_match, etag)`` 同名不同义，归一时重命名。
    """
    if request.method not in {"GET", "HEAD"} or response.status_code != 200:
        return False
    return etag_value_matches(
        request.headers.get("if-none-match"), response.headers.get("etag") or ""
    )


def make_etag(*parts: object) -> str:
    """由稳定字段生成强 ETag；字段顺序即语义顺序。"""
    joined = "\x1f".join(str(part) for part in parts)
    digest = hashlib.sha256(joined.encode("utf-8")).hexdigest()[:32]
    return f'"{digest}"'


def request_etag_matches(request: Request, etag: str) -> bool:
    """条件请求是否命中；非 GET/HEAD 一律视为未命中。"""
    if request.method not in {"GET", "HEAD"}:
        return False
    return etag_value_matches(request.headers.get("if-none-match"), etag)


def set_private_revalidate(response: Response, etag: str) -> None:
    """给 200 响应挂上 ETag，并要求浏览器每次使用前回源校验。"""
    response.headers["ETag"] = etag
    response.headers["Cache-Control"] = "private, no-cache"


def not_modified(etag: str) -> Response:
    """条件命中时的空 304，保留与 200 相同的校验器与缓存策略。"""
    return Response(
        status_code=304,
        headers={"ETag": etag, "Cache-Control": "private, no-cache"},
    )