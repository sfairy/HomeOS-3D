from __future__ import annotations

import httpx

_shared_client: httpx.AsyncClient | None = None


def shared_http_client() -> httpx.AsyncClient:
    """返回进程级共享客户端（懒加载；已被关闭时自动重建）。

    不要在调用方 ``async with`` 它：那会在退出时把共享客户端关掉，后续调用全部失败。
    请求级超时请用 ``client.get/post(..., timeout=...)`` 传入，避免并发请求互相改超时。
    """
    global _shared_client
    if _shared_client is None or _shared_client.is_closed:
        _shared_client = httpx.AsyncClient()
    return _shared_client


async def close_shared_http_client() -> None:
    """关闭并清空共享客户端（可重复调用）。"""
    global _shared_client
    client = _shared_client
    _shared_client = None
    if client is not None and not client.is_closed:
        await client.aclose()


__all__ = ["close_shared_http_client", "shared_http_client"]
