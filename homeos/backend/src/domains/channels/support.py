from __future__ import annotations

import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

# ===== mock_guide.py =====
#: 通道在 Agent Mock 时的固定引导文案
MOCK_AGENT_CONFIG_GUIDE = (
    "智能管家当前为演示模式（未配置有效 API Key），无法执行远程控家。"
    "请在 HomeOS「设置 → 智能管家 → 模型配置」填写 API Key 并保存后再试。"
)


# ===== types.py =====
#: 通道类型枚举。当前支持 ``email`` / ``webpush`` / ``wecom``。
ChannelKind = Literal["email", "webpush", "wecom"]

#: 会话类型枚举。
ChatType = Literal["direct", "group", "email", "webpush", "wecom"]


@dataclass
class ChannelMessage:
    """通道消息统一结构。

    各通道提供者需将平台原始消息归一化为该结构后交给 ChannelsService 处理。
    """

    #: 消息来源通道类型
    channel: str
    #: 发送者显示名
    from_user: str = ""
    #: 会话 ID（Email 收件人或 WebPush endpoint），用于回发消息
    chat_id: str | int = ""
    #: 消息文本内容
    content: str = ""
    #: 会话类型：direct 私聊 / group 群聊 / email 邮件 / webpush 推送 / wecom 企微
    chat_type: str = "direct"
    #: 会话级唯一键，用于隔离对话记忆（形如 ``email:<email>``）
    session_key: str = ""
    #: 通道内的账号标识（如 Email 发件人地址），用于多账号区分
    account_id: str | None = None


#: 消息处理回调：可同步或异步。
MessageHandler = Callable[[ChannelMessage], Any | Awaitable[Any]]


class ChannelProvider(Protocol):
    """通道提供者契约。

    每个具体通道（EmailService、WebPushService 等）需实现该接口，
    由 ChannelsService 统一调度：注册消息回调、回发文本。
    """

    #: 通道名称，与 ChannelKind 对应
    name: str

    def on_message(self, handler: MessageHandler) -> None:
        """注册消息处理回调。通道收到用户消息时调用 handler。"""
        ...

    async def send_text(self, to: str | int, text: str, title: str | None = None) -> None:
        """向指定会话回发文本消息。"""
        ...


@dataclass
class EmailChannelConfig:
    """Email 通道配置结构（对应 UI 配置中 ``channelConfig.email``）。"""

    enabled: bool = False
    smtp_host: str = ""
    smtp_port: int = 0
    smtp_user: str = ""
    smtp_password: str = ""
    from_address: str = ""
    #: 收件人地址列表（逗号分隔）
    to_addresses: str = ""
    tls_enabled: bool | None = None


@dataclass
class WebPushChannelConfig:
    """WebPush 通道配置结构（对应 UI 配置中 ``channelConfig.webpush``）。"""

    enabled: bool = False
    vapid_public_key: str = ""
    vapid_private_key: str = ""
    subject: str = ""


@dataclass
class WecomChannelConfig:
    """企业微信应用通道配置（存于 ``layout.channelConfig.wecom``）。"""

    enabled: bool = False
    corp_id: str = ""
    corp_secret: str = ""
    agent_id: str | int = 0
    callback_token: str = ""
    callback_aes_key: str = ""
    #: 可选 API 代理前缀（内网访问 qyapi）
    api_proxy: str | None = None
    #: 逗号分隔 UserId 白名单，空则不限制（fail-closed：空则拒绝所有入站）
    allowed_users: str | None = None
    #: 绑定的 HomeOS 用户 ID；未配置时渠道消息仅允许查询类工具
    bound_home_os_user_id: str | None = None


@dataclass
class ChannelConfig:
    """全部通道的配置聚合。"""

    email: EmailChannelConfig | None = None
    webpush: WebPushChannelConfig | None = None
    wecom: WecomChannelConfig | None = None
    #: 原始 layout.channelConfig 对象（保留未知字段，便于未来扩展）
    raw: dict[str, Any] = field(default_factory=dict)


# ===== wecom_utils.py =====
#: 企微单条文本消息的字节上限（与官方文档一致）
WECOM_TEXT_BYTE_LIMIT = 2000


def get_byte_length(text: str) -> int:
    """计算字符串在 UTF-8 编码下的字节长度（企微按字节计限）。"""
    return len(str(text).encode("utf-8"))


_CODE_BLOCK_RE = re.compile(r"```(\w*)\n([\s\S]*?)```")
_INLINE_CODE_RE = re.compile(r"`([^`]+)`")
_H3_RE = re.compile(r"^### (.+)$", re.MULTILINE)
_H2_RE = re.compile(r"^## (.+)$", re.MULTILINE)
_H1_RE = re.compile(r"^# (.+)$", re.MULTILINE)
_BOLD3_RE = re.compile(r"\*\*\*([^*]+)\*\*\*")
_BOLD_RE = re.compile(r"\*\*([^*]+)\*\*")
_ITALIC_RE = re.compile(r"\*([^*]+)\*")
_LINK_RE = re.compile(r"\[([^\]]+)\]\(([^)]+)\)")
_LIST_RE = re.compile(r"^[-*] ", re.MULTILINE)
_HR_RE = re.compile(r"^[-*_]{3,}$", re.MULTILINE)
_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\([^)]+\)")


def markdown_to_wecom_text(markdown: str) -> str:
    """将 Markdown 转换为企微可读纯文本。"""
    if not markdown:
        return markdown
    text = markdown

    def _code_block(match: re.Match[str]) -> str:
        lang, code = match.group(1), match.group(2)
        lines = "\n".join(f"  {line}" for line in code.strip().split("\n"))
        return f"[{lang}]\n{lines}" if lang else lines

    text = _CODE_BLOCK_RE.sub(_code_block, text)
    text = _INLINE_CODE_RE.sub(r"\1", text)
    text = _H3_RE.sub(r"▸ \1", text)
    text = _H2_RE.sub(r"■ \1", text)
    text = _H1_RE.sub(r"◆ \1", text)
    text = _BOLD3_RE.sub(r"\1", text)
    text = _BOLD_RE.sub(r"\1", text)
    text = _ITALIC_RE.sub(r"\1", text)
    text = _LINK_RE.sub(r"\1 (\2)", text)
    text = _LIST_RE.sub("• ", text)
    text = _HR_RE.sub("────────────", text)
    text = _IMAGE_RE.sub(r"[图片: \1]", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def split_wecom_text(text: str, byte_limit: int = WECOM_TEXT_BYTE_LIMIT) -> list[str]:
    """按字节上限对长文本进行自然断点分片（对齐 TS 实现）。"""
    if get_byte_length(text) <= byte_limit:
        return [text]
    chunks: list[str] = []
    remaining = text
    while remaining:
        if get_byte_length(remaining) <= byte_limit:
            chunks.append(remaining)
            break
        low, high = 1, len(remaining)
        while low < high:
            mid = (low + high + 1) // 2
            if get_byte_length(remaining[:mid]) <= byte_limit:
                low = mid
            else:
                high = mid - 1
        split_index = low
        search_start = max(0, split_index - 200)
        search_text = remaining[search_start:split_index]
        natural_break = search_text.rfind("\n\n")
        if natural_break == -1:
            natural_break = search_text.rfind("\n")
        if natural_break == -1:
            natural_break = search_text.rfind("。")
            if natural_break != -1:
                natural_break += 1
        if natural_break != -1 and natural_break > 0:
            split_index = search_start + natural_break
        if split_index <= 0:
            split_index = min(len(remaining), byte_limit // 3)
        chunks.append(remaining[:split_index].strip())
        remaining = remaining[split_index:]
    return chunks
