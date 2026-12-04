#!/usr/bin/env python3
"""WebSocket 握手应答收尾保护的自检（上游 0.9.5 ``websocket_transport``）。

``send_websocket_handshake`` 的唯一职责是：把「客户端在握手应答前离开」的三种形态
收敛成 ``False``，其它 ``RuntimeError`` 一律原样抛出。后者尤其重要 —— 把编程错误
静默掉的写法看起来更「稳」，实际会让下一次故障完全查不到。
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from _selftest_support import check, report
from starlette.websockets import WebSocketDisconnect
from uvicorn.protocols.utils import ClientDisconnected

from homeos.backend.src.platform.core.http.websocket_transport import send_websocket_handshake


class _Raiser:
    """可等待对象：``await`` 时抛指定异常（模拟 accept / close 的失败）。"""

    def __init__(self, error: BaseException) -> None:
        self.error = error

    def __await__(self):
        raise self.error
        yield  # pragma: no cover - 让调用点成为生成器


class _Ok:
    def __await__(self):
        if False:  # pragma: no cover
            yield None


def _run(operation, message) -> bool:
    return asyncio.run(send_websocket_handshake(operation, message))


def test_swallowed() -> None:
    check("accept 成功返回 True", _run(_Ok(), "websocket.accept") is True)
    check(
        "WebSocketDisconnect 收敛为 False",
        _run(_Raiser(WebSocketDisconnect(code=1006)), "websocket.accept") is False,
    )
    check(
        "ClientDisconnected 收敛为 False",
        _run(_Raiser(ClientDisconnected()), "websocket.accept") is False,
    )
    # Starlette 在 close 之后又发消息时的固定文案（版本相关，全部要接住）。
    for text in (
        'Cannot call "send" once a close message has been sent.',
        "Unexpected ASGI message 'websocket.send', after sending 'websocket.close'.",
        "Unexpected ASGI message 'websocket.send', after sending 'websocket.close' or response already completed.",
    ):
        check(f"close 后发送收敛为 False：{text[:24]}", _run(_Raiser(RuntimeError(text)), "websocket.close") is False)
    # 与本次动作相关的两条。
    check(
        "accept 时状态已 close 收敛为 False",
        _run(_Raiser(RuntimeError("Unexpected ASGI message 'websocket.accept', after sending 'websocket.close'.")), "websocket.accept")
        is False,
    )
    check(
        "close 时状态已 completed 收敛为 False",
        _run(
            _Raiser(
                RuntimeError(
                    "Unexpected ASGI message 'websocket.close', after sending 'websocket.close' or response already completed."
                )
            ),
            "websocket.close",
        )
        is False,
    )


def test_reraised() -> None:
    """不属于「对端先走」的 RuntimeError 必须原样抛出。"""
    cases = [
        "something else entirely",
        "Expected ASGI message 'websocket.accept' or 'websocket.close', but got 'websocket.send'.",
    ]
    for text in cases:
        try:
            _run(_Raiser(RuntimeError(text)), "websocket.close")
        except RuntimeError as error:
            check(f"未知 RuntimeError 原样抛出：{text[:24]}", str(error) == text)
        else:
            raise AssertionError(f"未知 RuntimeError 被吞掉：{text}")

    # 非 RuntimeError 的异常同样不能吞：那是真故障，不是握手收尾。
    try:
        _run(_Raiser(ValueError("boom")), "websocket.accept")
    except ValueError as error:
        check("非 RuntimeError 原样抛出", str(error) == "boom")
    else:
        raise AssertionError("ValueError 被吞掉")


def main() -> int:
    test_swallowed()
    test_reraised()
    report("WebSocket 握手收尾")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
