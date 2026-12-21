"""通知渠道（Email / WebPush / 企微）与 IM 渠道回复格式化。

对齐 Nest ``ChannelsModule``：通道提供者（EmailService / WebPushService / WecomService）
统一由 :class:`ChannelsService` 调度。
"""

from __future__ import annotations

from .messages import MOCK_AGENT_CONFIG_GUIDE, ChannelMessage, markdown_to_wecom_text, split_wecom_text
from .providers import ChannelConfigService, ChannelsService, EmailService, WebPushService, WecomService
from .reply import format_channel_reply, strip_markdown_for_channel
from .wecom_crypto import compute_msg_signature, decrypt_wecom

__all__ = [
    "MOCK_AGENT_CONFIG_GUIDE",
    "ChannelConfigService",
    "ChannelMessage",
    "ChannelsService",
    "EmailService",
    "WebPushService",
    "WecomService",
    "compute_msg_signature",
    "decrypt_wecom",
    "format_channel_reply",
    "markdown_to_wecom_text",
    "split_wecom_text",
    "strip_markdown_for_channel",
]
