"""进程级共享 ``httpx.AsyncClient``（连接池 + keep-alive）。

为什么需要：media / security / voice / license / game_console 等轮询与诊断路径原先
每次请求都新建客户端，白白付出 TCP+TLS 握手成本。这里提供一份进程内共享客户端
（范式与 ``modules/agent/shared_http.py`` 相同，但放在 platform 层，避免跨模块导入）：

- 调用方**不要** ``async with`` :func:`shared_http_client` 的返回值：那会在退出时把
  共享客户端关掉，后续调用全部失败；
- 请求级超时 / 重定向策略通过 ``client.get/post/request/stream(..., timeout=...,
  follow_redirects=...)`` 逐次传入，不要依赖 client 级默认值（并发请求会互相覆盖）；
- 需要自定义 transport（测试注入 MockTransport）的调用方保留局部 client；
- 应用关闭时统一经 :func:`close_shared_http_client` 释放（挂接到 bootstrap 停机链）。
"""

from __future__ import annotations

import httpx

#: 并发上限：多模块共享（都是短请求），比 HA 连接池宽一档。
_SHARED_MAX_CONNECTIONS = 32
_SHARED_KEEPALIVE_CONNECTIONS = 16
_SHARED_KEEPALIVE_EXPIRY_SECONDS = 30.0

_shared_client: httpx.AsyncClient | None = None


def shared_http_client() -> httpx.AsyncClient:
    """返回进程级共享客户端（懒加载；已被关闭时自动重建）。"""
    global _shared_client
    if _shared_client is None or _shared_client.is_closed:
        _shared_client = httpx.AsyncClient(
            limits=httpx.Limits(
                max_connections=_SHARED_MAX_CONNECTIONS,
                max_keepalive_connections=_SHARED_KEEPALIVE_CONNECTIONS,
                keepalive_expiry=_SHARED_KEEPALIVE_EXPIRY_SECONDS,
            )
        )
    return _shared_client


async def close_shared_http_client() -> None:
    """关闭并清空共享客户端（可重复调用）。"""
    global _shared_client
    client = _shared_client
    _shared_client = None
    if client is not None and not client.is_closed:
        await client.aclose()


__all__ = ["close_shared_http_client", "shared_http_client"]