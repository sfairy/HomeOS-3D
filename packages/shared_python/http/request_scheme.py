"""请求实际使用的 scheme 判定（两个后端共用）。

为什么放在共享层：``Secure`` Cookie、HSTS、同源校验读的全是这一个判据；两份副本迟早会
分叉，而分叉方向一定是某一侧被放松（例如一侧采信了不可信对端送来的 ``X-Forwarded-Proto``）。

判据口径：

- ``X-Forwarded-Proto`` 是客户端可伪造的头 —— **只有** TCP 对端确实是可信代理时才采信。
  ``via_proxy`` 由调用方按 ``shared_python.contracts.client_ip`` 的结论传入，本模块不重复判定信任。
- 采信时取**第一段**（多级代理时最左一段是客户端到第一跳的协议），且只认 ``http`` / ``https``；
  认不出来（空值、``gopher`` 之类）就回退到请求自身的 scheme，不猜默认值。
- 本模块不 import FastAPI / Starlette：请求对象只按 ``headers.get`` 与 ``url.scheme`` 取字段，
  ``SimpleNamespace`` 造的替身也能用（与 ``client_ip`` 同样的理由）。
"""
from __future__ import annotations

from typing import Any

__all__ = ["FORWARDED_PROTO_HEADER", "forwarded_scheme", "resolve_request_scheme"]

#: 反代 / 隧道声明客户端协议用的头（小写；Starlette 的 ``Headers`` 查表大小写不敏感）。
FORWARDED_PROTO_HEADER = "x-forwarded-proto"

#: 只认这两个取值：别的协议（``gopher``、自造的标识符）一律当「没声明」。
_SCHEMES = frozenset({"http", "https"})


def forwarded_scheme(raw: str) -> str:
    """``X-Forwarded-Proto`` 的第一段（小写）；不认识时返回空串。

    多级代理会写成 ``"https, http"``（最左边是客户端到第一跳的那一段），只有它能描述
    「浏览器实际用的协议」；整条链都采信等于让最不可信的一跳决定 Secure 属性。
    """
    first = (raw or "").split(",")[0].strip().lower()
    return first if first in _SCHEMES else ""


def resolve_request_scheme(request: Any, *, via_proxy: bool) -> str:
    """本次请求**客户端实际使用的** scheme（``http`` / ``https``）。

    与「本服务应当以哪个 scheme 对外」是两件事：后者来自部署声明（``STORE_BASE_URL`` /
    ``APP_BASE_URL``），前者只描述这一条请求。双入口部署（公网 https + 内网明文直连）里
    两者会不同 —— 按声明判定会让明文那一条也拿到 ``Secure`` Cookie，浏览器直接丢弃，
    表现成「登录成功，刷新又变未登录」。

    代理声明 ``http`` 时也如实返回 ``http``：可信代理是这段关系的权威，它说客户端用的
    是明文，就不能发一个只有 https 才会回传的 Cookie。
    """
    if via_proxy:
        declared = forwarded_scheme(request.headers.get(FORWARDED_PROTO_HEADER, ""))
        if declared:
            return declared
    return (getattr(request.url, "scheme", "") or "http").lower()
