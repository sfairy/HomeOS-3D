"""支付网关的 HTTP 出口：进程内复用一条 keep-alive 连接池。

支付网关调用过去每次新建临时客户端，重新做 TCP+TLS 握手。这里收敛成进程级 httpx.Client：
连接复用、连接池有上限、退出时统一关闭。行为不变 —— 超时、trust_env、异常类型都保留。
"""

from __future__ import annotations

import atexit
import logging
import threading

import httpx

logger = logging.getLogger("src.payments")

#: 与各 provider 原本的字面量超时保持一致。
DEFAULT_TIMEOUT_SECONDS = 15.0

_client: httpx.Client | None = None
_lock = threading.Lock()


def _build_client(*, trust_env: bool) -> httpx.Client:
    return httpx.Client(
        timeout=DEFAULT_TIMEOUT_SECONDS,
        limits=httpx.Limits(max_keepalive_connections=8, max_connections=16),
        trust_env=trust_env,
    )


def shared_client() -> httpx.Client:
    """进程级客户端（懒加载 + 双检锁）；线程安全。

    代理环境变量有 httpx 解析不了的写法（如 NO_PROXY="...,::1,[::1]"）时，构造会抛 InvalidURL —— 每次支付调用变成未捕获的 500。
    构造失败时降级为直连并告警；直连失败会退化成 httpx.HTTPError，由 provider 转成可读的 PaymentError。
    """
    global _client
    client = _client
    if client is None:
        with _lock:
            if _client is None:
                try:
                    created = _build_client(trust_env=True)
                except httpx.InvalidURL as error:
                    logger.warning(
                        "支付 HTTP 客户端构造失败（代理环境变量异常），本进程降级为直连：%s",
                        error,
                    )
                    created = _build_client(trust_env=False)
                atexit.register(created.close)
                _client = created
            client = _client
    return client


def request(
    method: str,
    url: str,
    *,
    content: bytes | None = None,
    data: dict | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
) -> httpx.Response:
    """共享客户端上的单次请求；参数语义与 ``httpx.request`` 一致。"""
    return shared_client().request(
        method,
        url,
        content=content,
        data=data,
        headers=headers,
        timeout=timeout,
    )
