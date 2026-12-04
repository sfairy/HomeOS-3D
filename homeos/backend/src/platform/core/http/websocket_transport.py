"""WebSocket 握手应答的收尾保护（对齐上游 0.9.5 ``websocket_transport.py``）。

## 解决什么

页面在握手应答**发出之前**就离开（关标签、切路由、弱网断连）时，``websocket.accept()``
与 ``websocket.close()`` 会以三种形态失败：

- ``starlette.websockets.WebSocketDisconnect``：客户端已断开；
- ``uvicorn.protocols.utils.ClientDisconnected``：ASGI 层观察到对端消失；
- ``RuntimeError``：Starlette 的固定文案（``close`` 之后再 ``send``、``close`` 之后再
  ``accept``、响应已完成）。这几条不是业务错误，而是「握手窗口内对端先走了」。

未处理时它们是**后台异常**：用户看不到，运维在日志里看到一坨 traceback，而且
ASGI 的收尾状态机可能停在半开。这个模块把它们统一收敛成 ``False``（= 连接没建立成功）。

## 边界

- 只吞上面这三种「对端先走」的形态。**其它 ``RuntimeError`` 必须原样抛出** ——
  把真正的编程错误静默掉，下一次出问题就再也定位不到了；
- 返回 ``True`` 表示应答已发出，调用方可以继续读写；``False`` 表示应当直接返回；
- ``message`` 只用于拼 Starlette 的文案（``websocket.accept`` / ``websocket.close``），
  不是业务语义。

## 为什么不用 ``contextlib.suppress``

三个来源的异常类型不同，且 ``RuntimeError`` 需要按文案甄别；``suppress`` 表达不了
「只在匹配这几条文案时吞」，也表达不了返回值。
"""

from __future__ import annotations

from collections.abc import Awaitable
from typing import Literal

from starlette.websockets import WebSocketDisconnect
from uvicorn.protocols.utils import ClientDisconnected

#: Starlette 在「close 之后又发消息」时抛出的固定文案（版本相关，全部收录）。
_CLOSED_TRANSPORT_MESSAGES = frozenset(
    {
        'Cannot call "send" once a close message has been sent.',
        "Unexpected ASGI message 'websocket.send', after sending 'websocket.close'.",
        "Unexpected ASGI message 'websocket.send', after sending 'websocket.close' or response already completed.",
    }
)

HandshakeMessage = Literal["websocket.accept", "websocket.close"]


def _is_closed_transport_error(error: RuntimeError, message: HandshakeMessage) -> bool:
    """这条 ``RuntimeError`` 是不是「连接已经关了 / 响应已完成」这一类。"""
    text = str(error)
    if text in _CLOSED_TRANSPORT_MESSAGES:
        return True
    # 与当前动作相关的两条：例如 accept 时拿到 close 的状态。
    return text in {
        f"Expected ASGI message 'websocket.send' or 'websocket.close', but got '{message}'.",
        f"Unexpected ASGI message '{message}', after sending 'websocket.close'.",
        f"Unexpected ASGI message '{message}', after sending 'websocket.close' or response already completed.",
    }


async def send_websocket_handshake(operation: Awaitable[None], message: HandshakeMessage) -> bool:
    """执行握手应答；客户端已离开时返回 ``False``。

    @param operation ``websocket.accept()`` 或 ``websocket.close(...)`` 的协程对象
        （传协程而不是已 await 的结果，才能在这里统一接住异常）。
    @param message 对应动作的 ASGI 消息名，用于匹配 Starlette 的报错文案。
    @returns 应答已发出为 ``True``；对端先走 / 连接已关闭为 ``False``。
    @raises RuntimeError 不属于「对端先走」的编程错误原样抛出。
    """
    try:
        await operation
        return True
    except (WebSocketDisconnect, ClientDisconnected):  # fmt: skip
        return False
    except RuntimeError as error:
        if not _is_closed_transport_error(error, message):
            raise
        return False


__all__ = ["HandshakeMessage", "send_websocket_handshake"]
