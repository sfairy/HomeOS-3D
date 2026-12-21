"""Agent 对话端口与可选参数（纯契约，供渠道与 Agent 运行时共用）。"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable

from .agent_actor import AgentActor


@dataclass
class AgentChatOptions:
    """对话可选执行上下文。"""

    #: 执行身份；控制类工具必须提供，否则 ACL 拒绝
    actor: AgentActor | None = None
    #: 连续对话会话 ID：携带时按会话保存上下文，多轮指令共享历史
    session_id: str | None = None
    #: 调用入口（web / voice / wecom / channels / mcp），用于审计留痕
    entry: str = "web"
    #: 语音房间上下文：用户只说「开灯」时用于定位房间
    room: str | None = None
    #: 流式进度：token 增量与工具轨迹
    on_progress: Callable[[dict[str, Any]], None] | None = None
    #: 音箱授权 id：`send_notification` 的「发到手机」未点名时按该音箱的默认接收人推送
    voice_grant_id: str | None = None
    #: 语音上下文（``protocolVersion`` / ``gatewayId`` / ``speakerId`` / ``conversationId`` / ``turnId`` / ``capabilities``）；仅语音通道携带，web 对话恒为空
    voice_context: dict[str, Any] | None = None


@runtime_checkable
class AgentChatPort(Protocol):
    """渠道对 Agent 运行时的最小依赖面。"""

    async def chat(self, message: str, history: list[dict[str, str]] | None, options: AgentChatOptions | None = None) -> Any: ...

    def get_provider_info(self) -> dict[str, Any]: ...


__all__ = ["AgentChatOptions", "AgentChatPort"]
