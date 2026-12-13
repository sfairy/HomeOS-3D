from __future__ import annotations

import asyncio
import base64
import ipaddress
import json
import logging
import random
import re
import secrets
import smtplib
import socket
import ssl
import time
from collections import OrderedDict
from dataclasses import dataclass
from datetime import UTC, datetime
from email.message import EmailMessage
from email.utils import parsedate_to_datetime
from html import escape
from typing import Any
from urllib.parse import quote, urlparse

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import delete, select

from .messages import (
    MOCK_AGENT_CONFIG_GUIDE,
    ChannelConfig,
    ChannelMessage,
    EmailChannelConfig,
    MessageHandler,
    WebPushChannelConfig,
    WecomChannelConfig,
    markdown_to_wecom_text,
    split_wecom_text,
)
from .reply import format_channel_reply
from ...platform.core.db.json_field import read_json_object
from ...platform.core.db.models import WebPushSubscription
from ...platform.core.http.errors import (
    BusinessException,
    ErrorCode,
    api_error,
    bad_request,
)
from ...platform.core.runtime.config_events import subscribe as subscribe_config_updates

logger = logging.getLogger("homeos.channels.providers")

#: layout 缓存有效期（30 秒），平衡配置实时性与读取开销
CACHE_MS = 30_000


def _int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):  # fmt: skip
        return default


def _str(value: Any, default: str = "") -> str:
    return str(value) if value is not None else default


def parse_email_config(raw: Any) -> EmailChannelConfig | None:
    """解析 ``channelConfig.email``（非对象 → None）。"""
    if not isinstance(raw, dict):
        return None
    tls = raw.get("tlsEnabled")
    return EmailChannelConfig(
        enabled=raw.get("enabled") is True,
        smtp_host=_str(raw.get("smtpHost")),
        smtp_port=_int(raw.get("smtpPort")),
        smtp_user=_str(raw.get("smtpUser")),
        smtp_password=_str(raw.get("smtpPassword")),
        from_address=_str(raw.get("fromAddress")),
        to_addresses=_str(raw.get("toAddresses")),
        tls_enabled=tls if isinstance(tls, bool) else None,
    )


def parse_webpush_config(raw: Any) -> WebPushChannelConfig | None:
    """解析 ``channelConfig.webpush``（非对象 → None）。"""
    if not isinstance(raw, dict):
        return None
    return WebPushChannelConfig(
        enabled=raw.get("enabled") is True,
        vapid_public_key=_str(raw.get("vapidPublicKey")),
        vapid_private_key=_str(raw.get("vapidPrivateKey")),
        subject=_str(raw.get("subject")),
    )


def parse_wecom_config(raw: Any) -> WecomChannelConfig | None:
    """解析 ``channelConfig.wecom``（非对象 → None）。"""
    if not isinstance(raw, dict):
        return None
    agent_id = raw.get("agentId")
    return WecomChannelConfig(
        enabled=raw.get("enabled") is True,
        corp_id=_str(raw.get("corpId")),
        corp_secret=_str(raw.get("corpSecret")),
        agent_id=agent_id if isinstance(agent_id, (str, int)) and not isinstance(agent_id, bool) else 0,
        callback_token=_str(raw.get("callbackToken")),
        callback_aes_key=_str(raw.get("callbackAesKey")),
        api_proxy=raw.get("apiProxy") if isinstance(raw.get("apiProxy"), str) else None,
        allowed_users=raw.get("allowedUsers") if isinstance(raw.get("allowedUsers"), str) else None,
        bound_home_os_user_id=(raw.get("boundHomeOsUserId") if isinstance(raw.get("boundHomeOsUserId"), str) else None),
    )


class ChannelConfigService:
    """通道配置服务：带 TTL 的 layout 缓存 + 事件失效。"""

    def __init__(self, ui_config: Any, event_bus: Any = None) -> None:
        self._ui_config = ui_config
        self._event_bus = event_bus
        #: 已缓存的 layout 结构（来自 UiConfig 的解析结果）
        self._layout_cache: dict[str, Any] | None = None
        #: 当前缓存到期时间戳（ms）；0 表示无缓存
        self._cache_ttl = 0

    # 事件绑定
    def bind_events(self) -> None:
        """订阅系统配置更新事件（对齐 ``onModuleInit``）。"""
        if self._event_bus is None:
            return

        def on_system_config_updated(_payload: Any = None) -> None:
            logger.debug("检测到配置更新，正在使通道配置缓存失效")
            self.invalidate_cache()

        subscribe_config_updates(self._event_bus, on_system_config_updated)

    # layout 读取
    async def get_layout(self) -> dict[str, Any] | None:
        """获取通道 layout 配置（带缓存）；失败返回 None，不抛出。"""
        now = time.monotonic() * 1000
        if self._layout_cache is not None and now < self._cache_ttl:
            return self._layout_cache
        try:
            project_id = self._ui_config.resolve_active_project_id()
            cfg = self._ui_config.get_config(project_id)
            if not cfg or not cfg.get("layout"):
                return None
            layout, _ = self._ui_config.parse_layout_field(cfg.get("layout"))
            self._layout_cache = layout
            self._cache_ttl = now + CACHE_MS
            return layout
        except Exception as exc:
            logger.warning("读取通道配置失败: %s", exc)
            return None

    def invalidate_cache(self) -> None:
        """主动失效缓存（供配置更新事件或外部强制刷新调用）。"""
        self._layout_cache = None
        self._cache_ttl = 0

    # 各通道配置
    async def get_channel_config(self) -> ChannelConfig:
        """解析聚合通道配置（缺失分区为 None）。"""
        layout = await self.get_layout()
        raw = layout.get("channelConfig") if isinstance(layout, dict) else None
        raw = raw if isinstance(raw, dict) else {}
        return ChannelConfig(
            email=parse_email_config(raw.get("email")),
            webpush=parse_webpush_config(raw.get("webpush")),
            wecom=parse_wecom_config(raw.get("wecom")),
            raw=raw,
        )

    async def get_email_config(self) -> EmailChannelConfig | None:
        """获取 Email 通道配置；未配置时返回 None。"""
        layout = await self.get_layout()
        raw = layout.get("channelConfig") if isinstance(layout, dict) else None
        return parse_email_config((raw or {}).get("email") if isinstance(raw, dict) else None)

    async def get_webpush_config(self) -> WebPushChannelConfig | None:
        """获取 WebPush 通道配置；未配置时返回 None。"""
        layout = await self.get_layout()
        raw = layout.get("channelConfig") if isinstance(layout, dict) else None
        return parse_webpush_config((raw or {}).get("webpush") if isinstance(raw, dict) else None)

    async def get_wecom_config(self) -> WecomChannelConfig | None:
        """获取企业微信通道配置；未配置时返回 None。"""
        layout = await self.get_layout()
        raw = layout.get("channelConfig") if isinstance(layout, dict) else None
        return parse_wecom_config((raw or {}).get("wecom") if isinstance(raw, dict) else None)


#: 默认发信主题
DEFAULT_SUBJECT = "HomeOS 通知"

#: SMTP 状态缓存：避免每次 /channels/status 都真实建连 + login；失败结果缓存更短。
EMAIL_STATUS_TTL_SECONDS = 30.0
EMAIL_STATUS_ERROR_TTL_SECONDS = 10.0


def escape_html(text: str) -> str:
    """转义 HTML 特殊字符，防邮件正文注入（正文可能含 HA 实体 friendly_name）。"""
    return escape(str(text), quote=True).replace("&#x27;", "&#39;")


class EmailService:
    """Email 通道服务：SMTP 发信 + 配置热重载。"""

    #: 通道名称，对应 ChannelKind
    name = "email"

    def __init__(self, channel_config: Any, event_bus: Any = None) -> None:
        self._channel_config = channel_config
        self._event_bus = event_bus
        self._enabled = False
        self._from_address = ""
        self._to_addresses: list[str] = []
        #: 运行时 SMTP 配置（reload 后填充）
        self._smtp: dict[str, Any] = {}
        self._message_handler: MessageHandler | None = None
        self._status_cache: tuple[float, dict[str, Any]] | None = None

    # 事件绑定
    def bind_events(self) -> None:
        """订阅配置更新事件，热重载 SMTP 配置（对齐 ``onModuleInit``）。"""
        if self._event_bus is None:
            return

        async def on_system_config_updated(_payload: Any = None) -> None:
            logger.debug("检测到配置更新，正在热重载 Email 通道...")
            self._channel_config.invalidate_cache()
            await self.reload()

        subscribe_config_updates(self._event_bus, on_system_config_updated)

    # 配置加载
    async def reload(self) -> None:
        """重新加载 Email 通道配置并初始化 SMTP 传输器。"""
        self._status_cache = None
        cfg = await self._channel_config.get_email_config()
        self._enabled = bool(cfg and cfg.enabled)

        if not self._enabled:
            # 「没启用」不是故障：只用 WebPush 的家庭每次启动都会看到一条 WARN，
            # 看起来像坏了。降为 DEBUG，真正的配置残缺仍然告警。
            logger.debug("Email 通道未启用，已跳过")
            self._reset()
            return

        missing = [
            label
            for label, value in (
                ("SMTP 服务器", cfg.smtp_host),
                ("SMTP 用户名", cfg.smtp_user),
                ("SMTP 密码", cfg.smtp_password),
            )
            if not value
        ]
        if missing:
            logger.warning(
                "Email 通道已启用但缺少%s，暂不投递；在「系统设置 → 通知通道」补全后会自动生效",
                "、".join(missing),
            )
            self._reset()
            return

        self._from_address = cfg.from_address or cfg.smtp_user
        self._to_addresses = [addr.strip() for addr in (cfg.to_addresses or "").split(",") if addr.strip()]
        if not self._to_addresses:
            logger.warning("Email 收件人列表为空，邮件通知无法投递；请在「系统设置 → 通知通道」填写收件人")

        self._smtp = {
            "host": cfg.smtp_host,
            "port": cfg.smtp_port or 587,
            # 对齐 nodemailer ``secure: tlsEnabled ?? true``（true = 直连 TLS）
            "tls": True if cfg.tls_enabled is None else cfg.tls_enabled,
            "user": cfg.smtp_user,
            "password": cfg.smtp_password,
        }
        try:
            await asyncio.to_thread(self._verify_sync)
            logger.info("Email 通道已热重载")
        except Exception as exc:
            # 配置本身是完整的，只是**这一刻**连不上（整机断电重启时 SMTP 往往还没起来）。
            # 过去这里清空 ``_smtp``，而 ``get_status`` 见到空配置就直接返回「未配置」、
            # 不再重探 —— 于是邮件通道永久失效，只有再改一次配置才会恢复。
            # 保留凭据：发送失败会照常记日志，状态查询会按 TTL 重新探活。
            logger.warning("Email 通道初次探活失败（保留配置，稍后重试）: %s", exc)

    def _reset(self) -> None:
        self._smtp = {}
        self._from_address = ""
        self._to_addresses = []

    def _connect(self) -> smtplib.SMTP:
        """建立 SMTP 连接并按 TLS 策略升级（对齐 nodemailer secure/STARTTLS 语义）。"""
        host = str(self._smtp["host"])
        port = int(self._smtp["port"])
        context = ssl.create_default_context()
        if self._smtp["tls"]:
            client: smtplib.SMTP = smtplib.SMTP_SSL(host, port, timeout=15, context=context)
        else:
            client = smtplib.SMTP(host, port, timeout=15)
        client.ehlo()
        if not self._smtp["tls"] and client.has_extn("starttls"):
            client.starttls(context=context)
            client.ehlo()
        client.login(str(self._smtp["user"]), str(self._smtp["password"]))
        return client

    def _verify_sync(self) -> None:
        """测试 SMTP 连接（对齐 nodemailer ``transporter.verify()``）。"""
        client = self._connect()
        try:
            client.noop()
        finally:
            client.quit()

    # 状态
    async def get_status(self) -> dict[str, Any]:
        """查询通道运行状态（供 ``/channels/status`` 使用）。"""
        if not self._enabled:
            return {
                "enabled": False,
                "configured": False,
                "fromAddress": "",
                "toAddressCount": 0,
            }
        base = {
            "enabled": True,
            "fromAddress": self._from_address,
            "toAddressCount": len(self._to_addresses),
        }
        if not self._smtp:
            return {**base, "configured": False}
        now = time.monotonic()
        if self._status_cache is not None:
            checked_at, cached = self._status_cache
            ttl = EMAIL_STATUS_ERROR_TTL_SECONDS if cached.get("error") else EMAIL_STATUS_TTL_SECONDS
            if now - checked_at < ttl:
                return dict(cached)
        try:
            await asyncio.to_thread(self._verify_sync)
            result = {**base, "configured": True}
        except Exception as exc:
            result = {**base, "configured": False, "error": str(exc)}
        self._status_cache = (now, result)
        return dict(result)

    # ChannelProvider
    def on_message(self, handler: MessageHandler) -> None:
        """注册消息处理回调。Email 为单向通知通道，此方法仅保存回调。"""
        self._message_handler = handler

    async def send_text(self, to: str | int, text: str, subject: str | None = None) -> bool:
        """发送邮件通知；``to`` 为空时使用配置中的收件人列表。返回是否真正送出。"""
        if not self._enabled or not self._smtp:
            logger.warning("Email 通道未启用或未配置")
            return False

        recipients = [str(to).strip()] if isinstance(to, str) and str(to).strip() else list(self._to_addresses)
        if not recipients:
            logger.warning("无收件人地址")
            return False

        message = EmailMessage()
        message["From"] = self._from_address
        message["To"] = ", ".join(recipients)
        # 标题可由调用方定制（告警规则自定义标题）；缺省回退系统默认主题
        message["Subject"] = str(subject or "").strip() or DEFAULT_SUBJECT
        message.set_content(text)
        # 转义 HTML：text 可来自 HA 实体 friendly_name，防止注入 <script> 等标签
        message.add_alternative(f"<pre>{escape_html(text)}</pre>", subtype="html")

        try:
            await asyncio.to_thread(self._send_sync, message, recipients)
            logger.info("已向 %s 个收件人发送邮件通知", len(recipients))
            return True
        except Exception as exc:
            logger.error("发送邮件失败: %s", exc)
            return False

    def _send_sync(self, message: EmailMessage, recipients: list[str]) -> None:
        client = self._connect()
        try:
            client.send_message(message, from_addr=self._from_address, to_addrs=recipients)
        finally:
            client.quit()


def _webpush_outcome_state(outcome: Any) -> str:
    """把 ``WebPushService.send_text`` 的返回归一成 ok / failed / skipped。"""
    if isinstance(outcome, dict):
        if int(outcome.get("attempted") or 0) <= 0:
            return "skipped"
        return "ok" if int(outcome.get("delivered") or 0) > 0 else "failed"
    # 无返回值按「未抛异常即成功」处理，但不能据此认为已投递
    # （调用方只在至少一个通道为 ok 且无 failed 时才记投递成功）。
    return "ok" if outcome is None or outcome else "failed"


#: 群聊 @提及 后缀（如 ``/clear@bot`` → ``/clear``）
_MENTION_SUFFIX_RE = re.compile(r"@[\w_]+$", re.IGNORECASE)

#: 单个会话保留的最大历史轮次（user + assistant 各计 1 条）
MAX_HISTORY = 16
#: 同时在内存中维护的最大会话数；超出时淘汰最旧会话
MAX_SESSIONS = 200
#: 入站消息限流：单渠道用户每分钟最多 N 条（与 HTTP 对话的 20 次/分同量级）
INBOUND_RATE_LIMIT = 12
INBOUND_RATE_WINDOW_SECONDS = 60.0
#: 入站限流用的共享状态命名空间
INBOUND_RATE_NAMESPACE = "agent.channel.inbound"


class ChannelsService:
    """消息通道分发服务：注册回调 + Agent 转发 + 外部告警投递。"""

    def __init__(
        self,
        email_service: Any,
        web_push_service: Any,
        wecom_service: Any,
        agent_service: Any,
        channel_config: Any,
        session_factory: Any,
    ) -> None:
        self._email = email_service
        self._webpush = web_push_service
        self._wecom = wecom_service
        self._agent = agent_service
        self._channel_config = channel_config
        self._session_factory = session_factory
        #: 会话历史表：session_key → 历史条目数组（保持插入顺序，便于淘汰最旧）
        self._sessions: OrderedDict[str, list[dict[str, str]]] = OrderedDict()
        #: 通道提供者注册表：名称 → 提供者实例
        self._providers: dict[str, Any] = {}
        #: 入站限流用的共享状态（未注入时退化为进程内）
        self._state_store: Any = None

    def bind_state_store(self, store: Any = None) -> None:
        """注入共享状态库：多 worker 时入站限流也按同一份计数。"""
        self._state_store = store

    # 生命周期
    async def stop(self) -> None:
        """停机关闭各通道的 HTTP 客户端（WebPush / 企微），避免连接池泄漏。"""
        for provider in (self._webpush, self._wecom):
            close = getattr(provider, "close", None)
            if close is None:
                continue
            try:
                await close()
            except Exception as exc:
                logger.warning("关闭消息通道失败: %s", exc)

    def start(self) -> None:
        """模块初始化：注册各通道消息回调（Email/WebPush 为出站，企微为入站）。"""
        self._providers[getattr(self._email, "name", "email")] = self._email
        self._providers[getattr(self._webpush, "name", "webpush")] = self._webpush
        self._providers[getattr(self._wecom, "name", "wecom")] = self._wecom
        self._wecom.on_message(lambda msg: self.handle_channel_message(msg, self._wecom))
        logger.info("消息通道分发服务已就绪（Email / WebPush / 企业微信）")

    # 渠道身份解析
    async def _inbound_limited(self, msg: ChannelMessage) -> bool:
        """入站限流：同一渠道同一用户每分钟最多 :data:`INBOUND_RATE_LIMIT` 条。

        HTTP 对话链路有自己的限流，但渠道入站（企微回调）直接调用
        ``agent.chat``，绕过了那一层：不限制的话，一个白名单用户连发消息就能
        把家庭当天的 LLM 预算耗光（日预算一拦，全家当天都没法用）。
        """
        store = self._state_store
        if store is None:
            return False
        key = f"{msg.channel}:{str(msg.from_user or '').lower()}"
        try:
            return not bool(
                store.hit(
                    INBOUND_RATE_NAMESPACE,
                    key,
                    limit=INBOUND_RATE_LIMIT,
                    window_seconds=INBOUND_RATE_WINDOW_SECONDS,
                )
            )
        except Exception as exc:  # 状态库异常时不拦截：限流是防滥用，不该让通道失效
            logger.debug("通道入站限流判定失败，放行: %s", exc)
            return False

    async def resolve_channel_actor(self, channel: str) -> Any:
        """解析渠道绑定的 HomeOS 用户作为 Agent 执行身份。

        未绑定则返回 None → 控制类工具被 ACL 拒绝（只读）。
        """
        if channel != "wecom":
            return None
        from ..agent.runtime.agent_actor import AgentActor

        cfg = await self._channel_config.get_wecom_config()
        user_id = str((cfg.bound_home_os_user_id if cfg else "") or "").strip()
        if not user_id:
            return None
        user = await self._find_user(user_id)
        if user is None:
            logger.warning("企微绑定用户不存在: %s", user_id)
            return None
        prefs = read_json_object(user.preferences)
        restrictions = prefs.get("restrictions") if isinstance(prefs.get("restrictions"), list) else None
        # 实体级白名单（当前恒为空）：非空时收敛该渠道身份可控制的实体。
        return AgentActor(
            user_id=user.id,
            username=user.username,
            restrictions=[str(item) for item in restrictions] if restrictions else None,
        )

    async def _find_user(self, user_id: str) -> Any:
        from ...platform.core.db.models import User

        def _query() -> Any:
            from sqlalchemy import select

            with self._session_factory() as session:
                return session.scalar(select(User).where(User.id == user_id))

        import asyncio

        return await asyncio.to_thread(_query)

    # 状态 / 外部告警
    async def get_status(self) -> dict[str, Any]:
        """获取所有通道的运行状态（供 ``/channels/status`` 使用）。"""
        email, webpush, wecom = (
            await self._email.get_status(),
            await self._webpush.get_status(),
            await self._wecom.get_status(),
        )
        return {"email": email, "webpush": webpush, "wecom": wecom}

    def push_device_count(self, user_ids: list[str] | None = None) -> int:
        """可投递的 WebPush 设备数（按账号过滤）；通道未启用时 0。

        「发到手机」用它做前置判断：没有设备就明确失败，而不是回一句「已提交」让用户
        以为消息在路上。历史无归属订阅计入，与 ``send_text`` 的投递口径一致。
        """
        counter = getattr(self._webpush, "count_for_users", None)
        if not callable(counter):
            return 0
        try:
            raw_count = counter(user_ids)
        except Exception as exc:  # pragma: no cover - 通道自身防御
            logger.debug("读取 WebPush 设备数失败: %s", exc)
            return 0
        # ``counter`` 取自 getattr，静态类型只看到 ``object`` 返回；按契约只认整数，
        # 其它类型当作「无法判断」——这里与调用方口径一致，返回 0 表示没有可投递设备。
        return raw_count if isinstance(raw_count, int) else 0

    async def send_external_alert(
        self,
        channels: list[str],
        message: str,
        title: str | None = None,
        user_ids: list[str] | None = None,
    ) -> dict[str, str]:
        """告警/系统通知的外部通道投递（Email / WebPush / 企业微信）。

        主动推送正文统一前置 ``[YYYY-MM-DD HH:mm:ss]`` 时间戳（Asia/Shanghai）。

        返回**逐通道结果**：``"ok"``（真正送出）/ ``"failed"``（启用且尝试过但失败）/
        ``"skipped"``（未启用或未配置，根本没尝试）。调用方据此判断是否算「已投递」，
        不能吞掉异常后把「什么都没发出去」记成成功。

        ``user_ids`` 只对 WebPush 生效：非空时只推这些账号的设备（「发到手机上」）。
        邮件与企业微信没有「设备归属」概念，按通道本身广播。
        """
        if not isinstance(channels, list) or not channels or not str(message or "").strip():
            return {}

        from ...platform.core.runtime.home_time import with_push_timestamp

        status = await self.get_status()
        text = with_push_timestamp(message)
        results: dict[str, str] = {}
        for channel in channels:
            if channel in ("email", "webpush", "wecom"):
                results[channel] = await self._send_external_channel(channel, status, text, title, user_ids)
        return results

    async def _send_external_channel(
        self,
        channel: str,
        status: dict[str, Any],
        text: str,
        title: str | None,
        user_ids: list[str] | None = None,
    ) -> str:
        """投递单个外部通道；返回 ``ok`` / ``failed`` / ``skipped``。"""
        if channel == "email":
            return await self._send_email(status, text, title)
        if channel == "webpush":
            if not (status["webpush"].get("enabled") and status["webpush"].get("configured")):
                return "skipped"
            try:
                return _webpush_outcome_state(await self._webpush.send_text("", text, title, user_ids))
            except Exception as exc:
                logger.error("WebPush 告警投递失败: %s", exc)
                return "failed"
        if channel == "wecom":
            if not status["wecom"].get("enabled"):
                return "skipped"
            try:
                result = await self._wecom.send_alert_broadcast(text, title)
                # 部分送达也算「已送达」：整渠道重试会把已经收到的人再刷一遍。
                return "ok" if result.get("delivered") else "failed"
            except Exception as exc:
                logger.error("企业微信告警投递失败: %s", exc)
                return "failed"
        return "skipped"

    async def _send_email(self, status: dict[str, Any], text: str, title: str | None) -> str:
        """Email 通道（独立成方法，压掉 ``_send_external_channel`` 的分支数）。"""
        if not (status["email"].get("enabled") and status["email"].get("configured")):
            return "skipped"
        try:
            ok = await self._email.send_text("", text, title)
            return "ok" if ok else "failed"
        except Exception as exc:
            logger.error("Email 告警投递失败: %s", exc)
            return "failed"

    # 会话历史
    def clear_session(self, session_key: str) -> None:
        """清除指定会话的历史记忆。"""
        self._sessions.pop(session_key, None)

    def _get_history(self, session_key: str) -> list[dict[str, str]]:
        return list(self._sessions.get(session_key, []))

    def _push_turn(self, session_key: str, user: str, assistant: str) -> None:
        """追加一轮对话到会话历史，并执行容量控制。"""
        items = self._sessions.get(session_key, [])
        items.append({"role": "user", "content": user[:2000]})
        if assistant.strip():
            items.append({"role": "assistant", "content": assistant[:2000]})
        while len(items) > MAX_HISTORY:
            items.pop(0)
        self._sessions[session_key] = items
        self._sessions.move_to_end(session_key)
        while len(self._sessions) > MAX_SESSIONS:
            self._sessions.popitem(last=False)

    # 入站消息处理
    async def handle_channel_message(self, msg: ChannelMessage, provider: Any) -> None:
        """处理来自通道的用户消息：解析命令 → 调用 Agent → 格式化回复 → 回发。"""
        logger.info('收到来自 %s [%s] 的消息: "%s"', msg.channel, msg.from_user, msg.content)

        trimmed = msg.content.strip()
        first_token = trimmed.split()[0] if trimmed.split() else ""
        command = _MENTION_SUFFIX_RE.sub("", first_token).lower()
        if await self._inbound_limited(msg):
            logger.warning("通道入站消息被限流: %s %s", msg.channel, msg.from_user)
            await provider.send_text(msg.chat_id, "消息过于频繁，请稍后再试。")
            return
        if command == "/clear" or trimmed == "清除记忆":
            self.clear_session(msg.session_key)
            try:
                actor = await self.resolve_channel_actor(msg.channel)
                if actor is not None:
                    options = self._build_options(actor)
                    await self._agent.chat("清除记忆", None, options)
            except Exception:  # 会话已清空即达成语义，记忆清理失败只影响回显
                logger.debug("清除通道记忆失败", exc_info=True)
            await provider.send_text(msg.chat_id, "已清除本对话记忆。")
            return

        try:
            provider_info = self._agent.get_provider_info()
            if provider_info.get("provider") == "mock" or not provider_info.get("ready"):
                await provider.send_text(msg.chat_id, MOCK_AGENT_CONFIG_GUIDE)
                return

            history = self._get_history(msg.session_key)
            actor = await self.resolve_channel_actor(msg.channel)
            if actor is None:
                logger.warning("渠道 %s 未绑定 HomeOS 用户:控制类指令将被拒绝,仅允许查询", msg.channel)

            options = self._build_options(actor)
            result = await self._agent.chat(msg.content, history, options)
            reply_text = format_channel_reply(result)
            if reply_text:
                self._push_turn(msg.session_key, msg.content, reply_text)
                await provider.send_text(msg.chat_id, reply_text)
            elif self._outcome(result) == "success":
                fallback = format_channel_reply({"outcome": "success", "reply": ""})
                self._push_turn(msg.session_key, msg.content, fallback)
                await provider.send_text(msg.chat_id, fallback)
        except Exception as exc:
            logger.error("执行 %s 智能对话失败: %s", msg.channel, exc)
            await provider.send_text(msg.chat_id, "出了点问题，请重试。")

    @staticmethod
    def _outcome(result: Any) -> str:
        return result.get("outcome", "") if isinstance(result, dict) else getattr(result, "outcome", "")

    @staticmethod
    def _build_options(actor: Any) -> Any:
        from ..agent.runtime.service import AgentChatOptions

        return AgentChatOptions(actor=actor, entry="wecom")


#: 单条推送 payload 的记录大小（RFC 8188 推荐 4096）
RECORD_SIZE = 4096
#: 推送服务（FCM 等）对整包 body 的硬上限；超了会 413 且整条推送被丢弃。
MAX_PUSH_BODY_BYTES = 4096
#: 单记录头长度：salt(16) + rs(4) + keyid_len(1) + 未压缩公钥(65)。
_PUSH_HEADER_BYTES = 16 + 4 + 1 + 65
#: 可安全承载的明文字节数：body 上限扣掉记录头、AEAD tag(16) 与 0x02 分隔符(1)。
MAX_PUSH_PLAINTEXT_BYTES = MAX_PUSH_BODY_BYTES - _PUSH_HEADER_BYTES - 16 - 1
#: 推送有效期（秒）
DEFAULT_TTL = 2419200
#: 发送超时（秒）
SEND_TIMEOUT = 15.0

#: 永久性投递拒绝状态：订阅已失效，或与当前 VAPID 公钥不再匹配。收到即摘除订阅，
#: 否则每条后续通知都会一直重投这个死地址。413（负载过大）不属于此类，不应摘订阅。
PERMANENT_SUBSCRIPTION_STATUSES = frozenset({400, 401, 403, 404, 410})

#: 可重试的瞬时拒绝：限流（429）与网关 / 服务端错误。重试有意义；其它 4xx 语义错误
#: 重试多少次结果都一样，只会浪费一次投递窗口。
RETRYABLE_PUSH_STATUSES = frozenset({408, 425, 429, 500, 502, 503, 504})
#: 瞬时失败的最大尝试次数（含首次）。再多会把告警拖到失去时效性。
MAX_TRANSIENT_ATTEMPTS = 3
#: 指数退避的基准与单次上限（秒）
RETRY_BASE_DELAY_SECONDS = 1.0
RETRY_MAX_DELAY_SECONDS = 15.0
#: 一次投递内允许用于「等待重试」的总时长（秒）：超出即放弃内联重试并如实报失败。
INLINE_RETRY_BUDGET_SECONDS = 30.0
#: 服务端 ``Retry-After`` 允许的最长内联等待（秒）。推送服务动辄要求等几分钟，内联等
#: 下去会拖垮整批投递，所以超过这个值就放弃本次重试（但仍记失败，不谎报成功）。
MAX_HONORED_RETRY_AFTER_SECONDS = 30.0
#: 单条订阅的退避窗口上限（秒）。一次广播命中限流后，上层的整通道重试会很快再次尝试，
#: 若没有订阅级退避窗口就会把限流越踩越深；有窗口才能让服务端「喘过气」。
MAX_ENDPOINT_BACKOFF_SECONDS = 300.0
#: VAPID 授权头缓存时长：JWT 默认 12h 过期，缓到一半时长就刷新，留出时钟偏差与重试余量。
VAPID_AUTHORIZATION_CACHE_SECONDS = 6 * 3600

#: 私网/回环/链路本地/保留 host 名后缀（mDNS / Docker internal / 本地解析等）
BLOCKED_WEBPUSH_HOST_SUFFIXES = (
    ".local",
    ".internal",
    ".localhost",
    ".lan",
    ".home.arpa",
    ".test",
    ".invalid",
)


def _b64url_decode(value: str) -> bytes:
    """base64url（可缺省 padding）解码。"""
    text = str(value or "").strip()
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + padding)


def _b64url_encode(raw: bytes) -> str:
    """base64url 编码（去 padding）。"""
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def parse_retry_after(value: str | None, *, now: float | None = None) -> float | None:
    """解析 ``Retry-After``（RFC 9110：delta-seconds 或 HTTP-date），返回待等待秒数。

    无法识别时返回 ``None``：宁可按本地指数退避处理，也不能把坏值当成「立即重试」——
    那正好与限流服务的意图相反。
    """
    text = str(value or "").strip()
    if not text:
        return None
    try:
        return max(0.0, float(text))
    except ValueError:
        pass
    try:
        parsed = parsedate_to_datetime(text)
    except (TypeError, ValueError):  # fmt: skip
        return None
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    reference = time.time() if now is None else now
    return max(0.0, parsed.timestamp() - reference)


def retry_delay_seconds(attempt: int, retry_after: str | None) -> float:
    """本次重试的等待秒数：优先尊重服务端 ``Retry-After``，否则指数退避 + 抖动。

    抖动不是可选项：一次广播会给几十个订阅同时投递，固定间隔会让它们在同一毫秒一起
    重试，正好把刚触发的限流再踩一遍。
    """
    server_delay = parse_retry_after(retry_after)
    if server_delay is not None:
        return min(server_delay, MAX_HONORED_RETRY_AFTER_SECONDS)
    base = min(RETRY_BASE_DELAY_SECONDS * (2 ** max(0, attempt - 1)), RETRY_MAX_DELAY_SECONDS)
    return base + random.uniform(0, base * 0.5)


def is_private_ipv4(ip: str) -> bool:
    """判断 IPv4 字面量是否属私网/回环/链路本地/保留段。"""
    try:
        parts = [int(part) for part in ip.split(".")]
    except ValueError:
        return True
    if len(parts) != 4 or any(part < 0 or part > 255 for part in parts):
        return True
    a, b, c = parts[0], parts[1], parts[2]
    if a in (10, 127, 0):
        return True
    if a == 169 and b == 254:
        return True
    if a == 172 and 16 <= b <= 31:
        return True
    if a == 192 and b == 168:
        return True
    if a == 100 and 64 <= b <= 127:
        return True
    if a == 192 and b in (0, 2):
        return True
    if a == 198 and b in (18, 19):
        return True
    if a == 198 and b == 51 and c == 100:
        return True
    if a == 203 and b == 0 and c == 113:
        return True
    return a >= 224


def is_blocked_webpush_host(hostname: str) -> bool:
    """判断 hostname 是否指向私网/回环/链路本地（防 SSRF）。"""
    # URL.hostname 对 IPv6 返回带方括号的 "[::1]"，需剥离后才能识别并拦截回环地址
    host = str(hostname or "").lower().strip("[]")
    if not host:
        return True
    if host in ("localhost", "ip6-localhost", "ip6-loopback"):
        return True
    if any(host.endswith(suffix) for suffix in BLOCKED_WEBPUSH_HOST_SUFFIXES):
        return True
    try:
        parsed = ipaddress.ip_address(host)
    except ValueError:
        return False
    if isinstance(parsed, ipaddress.IPv4Address):
        return is_private_ipv4(host)
    # IPv6
    if parsed.is_loopback or parsed.is_unspecified:
        return True
    mapped = getattr(parsed, "ipv4_mapped", None)
    if mapped is not None:
        return is_private_ipv4(str(mapped))
    return bool(parsed.is_private or parsed.is_link_local)


def is_safe_webpush_endpoint(endpoint: str) -> bool:
    """校验 WebPush 订阅 endpoint（须 https 公网推送服务，防 SSRF）。"""
    try:
        parsed = urlparse(str(endpoint or ""))
    except ValueError:
        return False
    if parsed.scheme != "https":
        return False
    # 注意：这里只看**字面**主机名，挡不住 DNS rebinding（注册时解析到公网、投递时改解析到
    # 内网）。真正投递前还要过一次 `resolve_public_endpoint`。
    return not is_blocked_webpush_host(parsed.hostname or "")


def resolve_public_endpoint(endpoint: str) -> tuple[bool, str]:
    """解析 endpoint 主机名，确认它**只**指向公网地址（防 DNS rebinding），返回 ``(放行, 说明)``。

    为什么注册期的检查不够：`evil.example.com` 可以先解析到公网地址通过注册，投递时再改解析
    到 `127.0.0.1` 或 `169.254.169.254`（云元数据）—— 服务端就替攻击者打了内网。解析失败
    也不放行：把「解析不出来」当成「公网」正是 rebinding 想要的状态。
    """
    try:
        parsed = urlparse(str(endpoint or ""))
        host = parsed.hostname or ""
        port = parsed.port or 443
    except ValueError as error:
        return False, f"endpoint 无法解析：{error}"
    if not host or is_blocked_webpush_host(host):
        return False, "endpoint 主机名不合法"
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError as error:
        return False, f"DNS 解析失败：{error}"
    addresses = {str(info[4][0]) for info in infos}
    if not addresses:
        return False, "DNS 未返回任何地址"
    blocked = sorted(address for address in addresses if is_blocked_webpush_host(address))
    if blocked:
        return False, f"解析到内网/回环地址 {blocked}"
    return True, ""


def _hkdf(salt: bytes, ikm: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


def encrypt_webpush_payload(
    payload: bytes,
    p256dh: str,
    auth_secret_b64: str,
) -> tuple[bytes, str]:
    """按 RFC 8291（aes128gcm）加密推送 body。

    @returns ``(密文, ephemeral_public_key_b64url)``；密文已含 RFC 8188 头部。
    """
    ua_public_raw = _b64url_decode(p256dh)
    auth_secret = _b64url_decode(auth_secret_b64)
    ua_public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_public_raw)

    server_key = ec.generate_private_key(ec.SECP256R1())
    server_public_raw = server_key.public_key().public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )
    shared_secret = server_key.exchange(ec.ECDH(), ua_public)

    # IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info\0" || ua_public || as_public, 32)
    key_info = b"WebPush: info\x00" + ua_public_raw + server_public_raw
    ikm = _hkdf(auth_secret, shared_secret, key_info, 32)

    salt = secrets.token_bytes(16)
    content_encryption_key = _hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)

    # 单记录：正文 + 0x02 填充分隔符（最后一条记录）
    #
    # 负载长度由调用方（``send_text`` 的 ``_build_push_payload``）按字节预算裁剪正文后
    # 保证。这里**不能**截断原始字节：载荷是 JSON，截断会得到半截 JSON，service worker
    # 的 ``JSON.parse`` 抛错后退化成 ``event.data.text()``，用户手机上看到的是
    # ``{"title":"HomeOS","body":"台风…`` 这种碎片，而推送服务回 2xx 还被记成「已送达」。
    if len(payload) > MAX_PUSH_PLAINTEXT_BYTES:
        logger.error(
            "WebPush 负载超限但未被裁剪（%s > %s 字节），本次推送可能被服务端拒绝：调用方应改用 _build_push_payload",
            len(payload),
            MAX_PUSH_PLAINTEXT_BYTES,
        )
    plaintext = payload + b"\x02"
    ciphertext = AESGCM(content_encryption_key).encrypt(nonce, plaintext, None)

    header = salt + RECORD_SIZE.to_bytes(4, "big") + bytes([len(server_public_raw)]) + server_public_raw
    return header + ciphertext, _b64url_encode(server_public_raw)


def _vapid_audience(endpoint: str) -> str:
    """VAPID JWT 的 audience：推送服务的 origin（路径与查询参数不参与签名）。"""
    parsed = urlparse(endpoint)
    return f"{parsed.scheme}://{parsed.netloc}"


def build_vapid_authorization(
    endpoint: str,
    vapid_public_key: str,
    vapid_private_key: str,
    subject: str,
    expires_seconds: int = 12 * 3600,
) -> str:
    """构造 ``Authorization: vapid t=<jwt>,k=<publicKey>``（RFC 8292 ES256）。"""
    audience = _vapid_audience(endpoint)

    def _segment(raw: bytes) -> str:
        return _b64url_encode(raw)

    header = _segment(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
    now = int(time.time())
    claims = _segment(
        json.dumps(
            {
                "aud": audience,
                "exp": now + expires_seconds,
                "sub": subject,
            },
            separators=(",", ":"),
        ).encode()
    )
    signing_input = f"{header}.{claims}".encode()

    private_value = int.from_bytes(_b64url_decode(vapid_private_key), "big")
    private_key = ec.derive_private_key(private_value, ec.SECP256R1())
    der_signature = private_key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
    r, s = _decode_der_signature(der_signature)
    jwt = f"{header}.{claims}.{_segment(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"
    return f"vapid t={jwt},k={vapid_public_key}"


def _decode_der_signature(der: bytes) -> tuple[int, int]:
    """从 DER (r, s) 解出两个 32 字节整数（JWT 需要 raw r||s）。"""
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

    return decode_dss_signature(der)


@dataclass
class PushSubscription:
    """WebPush 订阅条目。"""

    endpoint: str
    p256dh: str
    auth: str
    user_agent: str | None = None
    label: str | None = None
    id: str | None = None
    #: 订阅归属账号；``None`` = 历史行 / 未登录注册，推送时按「全局设备」处理。
    user_id: str | None = None
    created_at: datetime | None = None

    def to_public(self) -> dict[str, Any]:
        """订阅列表对外结构（对齐 Nest ``listSubscriptions`` 字段名）。"""
        return {
            "id": self.id,
            "endpoint": self.endpoint,
            "label": self.label,
            "userAgent": self.user_agent,
            "userId": self.user_id,
            "createdAt": self.created_at.isoformat() if self.created_at else None,
        }


def _valid_webpush_keys(p256dh: str, auth: str) -> bool:
    """校验订阅密钥的 base64url 形状：P-256 未压缩点 65 字节、auth 16 字节。"""
    if not p256dh or not auth:
        return False
    try:
        point = base64.urlsafe_b64decode(p256dh + "=" * (-len(p256dh) % 4))
        secret = base64.urlsafe_b64decode(auth + "=" * (-len(auth) % 4))
    except (TypeError, ValueError):  # fmt: skip
        logger.info("WebPush 订阅密钥不是合法 base64url，拒绝注册")
        return False
    return len(point) == 65 and point[0] == 0x04 and len(secret) == 16


class WebPushService:
    """WebPush 通道服务：VAPID 推送 + 订阅持久化 + 热重载。"""

    name = "webpush"

    def __init__(self, channel_config: Any, session_factory: Any, event_bus: Any = None) -> None:
        self._channel_config = channel_config
        self._session_factory = session_factory
        self._event_bus = event_bus
        self._enabled = False
        self._vapid: dict[str, str] = {}
        self._subscriptions: dict[str, PushSubscription] = {}
        #: 订阅级退避窗口：endpoint → 可再次尝试的 monotonic 时刻。
        self._endpoint_backoff_until: dict[str, float] = {}
        #: audience 级 VAPID 授权头缓存：(audience, 公钥, subject) → (Authorization, 到期时刻)。
        #: 一次扇出几十条订阅通常只落在 1~2 个推送服务域名上，逐订阅签 ECDSA 纯属浪费；
        #: 公钥参与缓存键，密钥轮换后旧签名自然不再命中。
        self._vapid_authorization_cache: dict[tuple[str, str, str], tuple[str, float]] = {}
        self._vapid_lock = asyncio.Lock()
        self._message_handler: MessageHandler | None = None
        self._http = httpx.AsyncClient(timeout=SEND_TIMEOUT)

    def _set_vapid(self, vapid: dict[str, str]) -> None:
        """更新 VAPID 配置并丢弃旧的授权头缓存（密钥轮换后不能复用旧签名）。"""
        self._vapid = vapid
        self._vapid_authorization_cache.clear()

    # 事件绑定
    def bind_events(self) -> None:
        """订阅配置更新事件，热重载 VAPID 配置。"""
        if self._event_bus is None:
            return

        async def on_system_config_updated(_payload: Any = None) -> None:
            self._channel_config.invalidate_cache()
            await self.reload()

        subscribe_config_updates(self._event_bus, on_system_config_updated)

    async def start(self) -> None:
        """模块初始化：加载配置并从 DB 恢复订阅（对齐 ``onModuleInit``）。"""
        await self.reload()
        await self.load_subscriptions_from_db()

    # 配置
    async def reload(self) -> None:
        cfg = await self._channel_config.get_webpush_config()
        self._enabled = bool(cfg and cfg.enabled)
        if not self._enabled:
            # 未启用是预期状态（只用 App / 邮件），不必每次启动都报 WARN。
            logger.debug("WebPush 通道未启用，已跳过")
            self._set_vapid({})
            return
        missing = [
            label
            for label, value in (
                ("VAPID 公钥", cfg.vapid_public_key),
                ("VAPID 私钥", cfg.vapid_private_key),
            )
            if not value
        ]
        if missing:
            logger.warning(
                "WebPush 通道已启用但缺少%s，浏览器推送暂不可用；在「系统设置 → 通知通道」重新生成密钥后生效",
                "、".join(missing),
            )
            self._set_vapid({})
            self._enabled = False
            return
        self._set_vapid(
            {
                "publicKey": cfg.vapid_public_key,
                "privateKey": cfg.vapid_private_key,
                "subject": cfg.subject or "mailto:webmaster@homeos.local",
            }
        )
        try:
            # 只做 base64 解码是不够的：解码出垃圾字节时服务会「看起来已配置」而实际永远
            # 发不出去（health 报 configured=true，通知照记已投递）。这里把密钥真正用起来
            # 校验一遍，等价 web-push 的 setVapidDetails：公钥必须是合法未压缩 P-256 点，
            # 且与私钥同源（轮换后写错一个字段正是最常见的故障）。
            public_raw = _b64url_decode(cfg.vapid_public_key)
            if len(public_raw) != 65 or public_raw[0] != 0x04:
                raise ValueError("VAPID 公钥不是合法的未压缩 P-256 点")
            ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), public_raw)
            private_key = ec.derive_private_key(
                int.from_bytes(_b64url_decode(cfg.vapid_private_key), "big"),
                ec.SECP256R1(),
            )
            derived = private_key.public_key().public_bytes(
                serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
            )
            if derived != public_raw:
                raise ValueError("VAPID 公私钥不匹配")
        except Exception as exc:
            logger.error("WebPush 通道初始化失败: %s", exc)
            self._set_vapid({})
            self._enabled = False
            return
        logger.info("WebPush 通道已热重载")

    def _load_rows(self) -> list[WebPushSubscription]:
        with self._session_factory() as session:
            return list(session.scalars(select(WebPushSubscription).limit(500)))

    async def load_subscriptions_from_db(self) -> None:
        """从 DB 恢复订阅（跳过不安全 endpoint）。"""
        try:
            rows = await asyncio.to_thread(self._load_rows)
            self._subscriptions.clear()
            self._endpoint_backoff_until.clear()
            skipped = 0
            for row in rows:
                endpoint = str(row.endpoint or "")
                if not is_safe_webpush_endpoint(endpoint):
                    skipped += 1
                    logger.debug("跳过不安全的 WebPush 订阅 endpoint: %s", endpoint[:60])
                    continue
                self._subscriptions[endpoint] = PushSubscription(
                    endpoint=endpoint,
                    p256dh=str(row.p256dh),
                    auth=str(row.auth),
                    user_agent=row.user_agent,
                    label=row.label,
                    id=row.id,
                    user_id=getattr(row, "user_id", None),
                    created_at=row.created_at,
                )
            loaded = len(self._subscriptions)
            if loaded:
                note = f"，跳过 {skipped} 条不安全的 endpoint" if skipped else ""
                logger.info("已恢复 %s 条 WebPush 订阅%s", loaded, note)
            else:
                # 「0 条订阅」在通道未启用时是常态，INFO 只会陪跑一行噪音。
                logger.debug("暂无 WebPush 订阅（浏览器授权推送后会自动登记）")
        except Exception as exc:
            logger.warning("加载 WebPush 订阅失败（数据表可能尚未迁移）: %s", exc)

    # 状态 / 订阅管理
    async def get_status(self) -> dict[str, Any]:
        if not self._enabled:
            return {"enabled": False, "configured": False, "subscriptionCount": 0}
        base = {"enabled": True, "subscriptionCount": len(self._subscriptions)}
        try:
            cfg = await self._channel_config.get_webpush_config()
            # configured 必须反映**已验证可用**的 VAPID 状态（self._vapid），而不是原始配置
            # 字符串：否则密钥是垃圾/被轮换掉时，健康检查仍报 configured=true。
            return {
                **base,
                "configured": bool(self._vapid),
                "vapidPublicKey": cfg.vapid_public_key if cfg else None,
            }
        except Exception as exc:
            return {**base, "configured": bool(self._vapid), "error": str(exc)}

    async def get_public_key(self) -> str | None:
        if not self._enabled:
            return None
        cfg = await self._channel_config.get_webpush_config()
        return (cfg.vapid_public_key if cfg else "") or None

    def list_subscriptions(self) -> list[dict[str, Any]]:
        return [sub.to_public() for sub in self._subscriptions.values()]

    def count_for_users(self, user_ids: list[str] | None = None) -> int:
        """可投递的订阅数（按账号过滤；无归属的历史行计入）。

        ``user_ids`` 为空时返回全部订阅数。历史行（``user_id`` 为空）计入，是因为
        ``send_text(user_ids=…)`` 也会推它们 —— 判断「有没有手机可收」必须与投递口径一致，
        否则会出现「说有设备、实际推不到」或反之。
        """
        if not self._enabled:
            return 0
        if not user_ids:
            return len(self._subscriptions)
        wanted = {str(item) for item in user_ids if str(item or "").strip()}
        if not wanted:
            return len(self._subscriptions)
        return sum(1 for sub in self._subscriptions.values() if sub.user_id in wanted or not sub.user_id)

    async def register_subscription(
        self,
        endpoint: str,
        keys: dict[str, Any] | None,
        user_agent: str | None = None,
        label: str | None = None,
        user_id: str | None = None,
    ) -> None:
        """注册订阅：endpoint/keys 校验 → 内存缓存 → DB upsert。

        ``user_id`` 是订阅归属：同一台手机换账号登录时，endpoint 不变但归属要跟着改，
        否则「发到手机上」会把消息推到上一个账号名下（设备其实是同一台）。
        """
        p256dh = str((keys or {}).get("p256dh") or "")
        auth = str((keys or {}).get("auth") or "")
        if not is_safe_webpush_endpoint(endpoint) or not _valid_webpush_keys(p256dh, auth):
            bad_request(api_error("CHANNEL_WEBPUSH_ENDPOINT_INVALID"))

        subscription = PushSubscription(
            endpoint=endpoint,
            p256dh=p256dh,
            auth=auth,
            user_agent=user_agent,
            label=label,
            user_id=user_id,
        )
        self._subscriptions[endpoint] = subscription
        try:
            row = await asyncio.to_thread(self._upsert_row, subscription)
            if row is not None:
                subscription.id = row.id
                subscription.created_at = row.created_at
                self._subscriptions[endpoint] = subscription
        except Exception as exc:
            logger.warning("持久化 WebPush 订阅失败(仍保留内存): %s", exc)
        logger.info("已注册 WebPush 订阅: %s...", endpoint[:40])

    def _upsert_row(self, subscription: PushSubscription) -> WebPushSubscription | None:
        with self._session_factory() as session:
            existing = session.scalar(
                select(WebPushSubscription).where(WebPushSubscription.endpoint == subscription.endpoint)
            )
            if existing is None:
                existing = WebPushSubscription(
                    endpoint=subscription.endpoint,
                    p256dh=subscription.p256dh,
                    auth=subscription.auth,
                    user_agent=subscription.user_agent,
                    label=subscription.label,
                    user_id=subscription.user_id,
                )
                session.add(existing)
            else:
                existing.p256dh = subscription.p256dh
                existing.auth = subscription.auth
                existing.user_agent = subscription.user_agent
                existing.label = subscription.label
                existing.user_id = subscription.user_id
                existing.updated_at = datetime.now(UTC)
            session.commit()
            session.refresh(existing)
            return existing

    async def unregister_subscription(self, endpoint: str) -> None:
        self._subscriptions.pop(endpoint, None)
        self._endpoint_backoff_until.pop(endpoint, None)

        def _delete() -> None:
            with self._session_factory() as session:
                session.execute(delete(WebPushSubscription).where(WebPushSubscription.endpoint == endpoint))
                session.commit()

        try:
            await asyncio.to_thread(_delete)
        except Exception as exc:
            logger.warning("删除 WebPush 订阅失败: %s", exc)
        logger.info("已取消 WebPush 订阅: %s...", endpoint[:40])

    # ChannelProvider
    def on_message(self, handler: MessageHandler) -> None:
        self._message_handler = handler

    async def send_text(
        self,
        to: str | int,
        text: str,
        title: str | None = None,
        user_ids: list[str] | None = None,
    ) -> dict[str, int]:
        """发送文本推送；``to`` 为空表示广播给全部订阅者。

        ``user_ids`` 非空时只推这些账号的设备（「发到手机上」的精准投递）。过滤规则：
        订阅归属命中 → 推；历史行（``user_id`` 为空）→ **只在没有任何命中时**作为兜底
        全量推，避免老订阅在升级后彻底收不到消息。

        返回 ``{"attempted": n, "delivered": m}``：调用方据此判断「是否真的送达」，
        而不再把「没有抛异常」当作投递成功。
        """
        if not self._enabled:
            logger.warning("WebPush 通道未启用")
            return {"attempted": 0, "delivered": 0}

        targets: list[PushSubscription] = []
        if isinstance(to, str) and to.strip():
            sub = self._subscriptions.get(to.strip())
            if sub is None:
                logger.warning("未找到 endpoint: %s", to)
                return {"attempted": 0, "delivered": 0}
            targets.append(sub)
        elif user_ids:
            wanted = {str(item) for item in user_ids if str(item or "").strip()}
            # 归属命中 + 历史行（`user_id` 为空）一起推：历史行来自本功能上线前注册的
            # 设备，单账号部署下它们就是同一个人的手机。**只在有命中时才带上历史行**会让
            # 那台没再打开过的浏览器永久收不到推送；而多推一次最多收到一个 410 并自动清理。
            targets.extend(sub for sub in self._subscriptions.values() if sub.user_id in wanted or not sub.user_id)
        else:
            targets.extend(self._subscriptions.values())

        if not targets:
            logger.warning("无 WebPush 订阅者")
            return {"attempted": 0, "delivered": 0}
        if not self._vapid:
            logger.warning("WebPush VAPID 未就绪,跳过推送")
            return {"attempted": 0, "delivered": 0}

        payload = self._build_push_payload(text, title)
        results = await asyncio.gather(*(self._send_one(sub, payload) for sub in targets), return_exceptions=True)
        delivered = sum(1 for item in results if item is True)
        return {"attempted": len(targets), "delivered": delivered}

    @staticmethod
    def _encode_push_payload(body: str, title: str) -> bytes:
        return json.dumps(
            {
                # 标题由调用方定制（如「地震速报(官方已确认)」），缺省回退品牌名
                "title": title,
                "body": body,
                "icon": "/logo/logo.svg",
            },
            ensure_ascii=False,
        ).encode()

    def _build_push_payload(self, text: str, title: str | None) -> bytes:
        """构造推送负载：先按字节预算裁剪**正文**，再序列化。

        裁的是正文而不是已编码的 JSON —— 后者会得到半截 JSON，service worker 解析失败
        后直接把碎片当文本显示，而推送服务返回 2xx、统计口径还是「已送达」。
        正文用二分收缩，保证结果一定是合法 JSON 且整包不超 ``MAX_PUSH_PLAINTEXT_BYTES``。
        """
        heading = str(title or "").strip() or "HomeOS"
        body = str(text or "")
        payload = self._encode_push_payload(body, heading)
        if len(payload) <= MAX_PUSH_PLAINTEXT_BYTES:
            return payload
        low, high = 0, len(body)
        while low < high:
            middle = (low + high + 1) // 2
            if len(self._encode_push_payload(body[:middle] + "…", heading)) <= MAX_PUSH_PLAINTEXT_BYTES:
                low = middle
            else:
                high = middle - 1
        clipped = self._encode_push_payload(body[:low] + "…" if low else "", heading)
        logger.warning(
            "WebPush 正文过长，已裁剪到 %s 字（整包 %s 字节，上限 %s）",
            low,
            len(clipped),
            MAX_PUSH_PLAINTEXT_BYTES,
        )
        return clipped

    async def _vapid_authorization(self, endpoint: str) -> str:
        """取该 endpoint 所属推送服务的 VAPID 授权头（按 audience 缓存，过期重签一次）。"""
        vapid = self._vapid
        if not vapid:
            raise RuntimeError("WebPush VAPID 未就绪")
        cache_key = (_vapid_audience(endpoint), vapid["publicKey"], vapid["subject"])
        async with self._vapid_lock:
            cached = self._vapid_authorization_cache.get(cache_key)
            if cached is not None and cached[1] > time.time():
                return cached[0]
            # 签名是 CPU 密集的椭圆曲线运算，别占住事件循环；同一 audience 的并发投递
            # 在锁上排队，只有第一个真正签名，其余直接命中缓存。
            authorization = await asyncio.to_thread(
                build_vapid_authorization,
                endpoint,
                vapid["publicKey"],
                vapid["privateKey"],
                vapid["subject"],
            )
            expiry = time.time() + VAPID_AUTHORIZATION_CACHE_SECONDS
            self._vapid_authorization_cache[cache_key] = (authorization, expiry)
            return authorization

    def _backoff_remaining(self, endpoint: str) -> float:
        """该订阅还剩多少退避时间（秒）；``0`` 表示可以立即尝试。"""
        return max(0.0, self._endpoint_backoff_until.get(endpoint, 0.0) - time.monotonic())

    def _set_endpoint_backoff(self, endpoint: str, seconds: float) -> None:
        """为单条订阅设置退避窗口（钳到 ``MAX_ENDPOINT_BACKOFF_SECONDS``）。"""
        capped = min(max(0.0, seconds), MAX_ENDPOINT_BACKOFF_SECONDS)
        if capped <= 0:
            return
        self._endpoint_backoff_until[endpoint] = time.monotonic() + capped

    async def _send_one(self, sub: PushSubscription, payload: bytes) -> bool:
        """投递单条订阅，返回是否真正送达（2xx）。

        瞬时失败（429 限流 / 5xx 网关错误 / 连接未建立）会**逐订阅**退避重试：推送服务
        常在响应里给出 ``Retry-After``，照它等才有意义。固定 1s/2s 的重试远早于服务端
        允许的时间，三次会全部撞在同一段限流窗口里，这条通知就永远送不出去。
        """
        remaining = self._backoff_remaining(sub.endpoint)
        if remaining > 0:
            logger.warning("WebPush 订阅仍在退避中(%.0fs),跳过本次投递: %s", remaining, sub.endpoint[:60])
            return False
        try:
            # 投递前再解析一次：注册期的字面检查挡不住 DNS rebinding，这里是最后一道门。
            allowed, reason = await asyncio.to_thread(resolve_public_endpoint, sub.endpoint)
            if not allowed:
                logger.error("跳过 WebPush 投递（%s）：%s", reason, sub.endpoint[:80])
                return False
            body, _ = await asyncio.to_thread(encrypt_webpush_payload, payload, sub.p256dh, sub.auth)
            authorization = await self._vapid_authorization(sub.endpoint)
        except Exception as exc:
            logger.error("构造 WebPush 请求失败: %s", exc)
            return False

        headers = {
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            "TTL": str(DEFAULT_TTL),
            "Authorization": authorization,
        }
        waited = 0.0
        for attempt in range(1, MAX_TRANSIENT_ATTEMPTS + 1):
            try:
                response = await self._http.post(sub.endpoint, content=body, headers=headers)
            except httpx.ConnectError as exc:
                # 连接根本没建立 → 推送一定没送达，重试不会产生重复。
                delay = retry_delay_seconds(attempt, None)
                if attempt >= MAX_TRANSIENT_ATTEMPTS or waited + delay > INLINE_RETRY_BUDGET_SECONDS:
                    logger.error("发送 WebPush 失败(连接失败): %s", exc)
                    self._set_endpoint_backoff(sub.endpoint, RETRY_MAX_DELAY_SECONDS)
                    return False
                logger.warning("WebPush 连接失败,%.1fs 后重试(第 %s 次): %s", delay, attempt + 1, sub.endpoint[:60])
                await asyncio.sleep(delay)
                waited += delay
                continue
            except Exception as exc:
                # 读取超时等无法判断是否已送达：重试可能造成重复推送，故不重试。
                message = str(exc)
                logger.error("发送 WebPush 失败: %s", message)
                if any(token in message for token in ("410", "404", "expired")):
                    await self.unregister_subscription(sub.endpoint)
                return False

            status = response.status_code
            if status in PERMANENT_SUBSCRIPTION_STATUSES:
                # 永久性拒绝：订阅已失效或与当前 VAPID 公钥不再匹配（密钥轮换后浏览器
                # 会用旧 endpoint 一律 401/403）。必须摘掉，否则每条后续通知都会一直
                # 重投这些死地址，投递循环持续劣化且永远自愈不了。
                logger.info("WebPush 订阅永久失效(%s),自动清理: %s", status, sub.endpoint[:80])
                await self.unregister_subscription(sub.endpoint)
                return False
            if status < 400:
                # 投递成功即清掉退避窗口：服务端已恢复，没必要继续压着这条订阅。
                self._endpoint_backoff_until.pop(sub.endpoint, None)
                return True
            if status not in RETRYABLE_PUSH_STATUSES:
                logger.error("发送 WebPush 失败: HTTP %s %s", status, response.text[:200])
                return False
            server_delay = parse_retry_after(response.headers.get("Retry-After"))
            # 服务端明确要求等待的时间超出本次投递的等待预算：把预算全烧在一次注定仍被拒
            # 的重试上没有意义，不如立刻如实报失败，把时间让给其它通道与后续通知；同时
            # 按服务端要求把这条订阅压进退避窗口，避免上层重试立刻再撞一次限流。
            if server_delay is not None and server_delay > INLINE_RETRY_BUDGET_SECONDS:
                logger.error(
                    "发送 WebPush 失败(HTTP %s,服务端要求 %ss 后重试,超出本次投递预算 %ss): %s",
                    status,
                    int(server_delay),
                    int(INLINE_RETRY_BUDGET_SECONDS),
                    sub.endpoint[:80],
                )
                self._set_endpoint_backoff(sub.endpoint, server_delay)
                return False
            delay = retry_delay_seconds(attempt, response.headers.get("Retry-After"))
            if attempt >= MAX_TRANSIENT_ATTEMPTS or waited + delay > INLINE_RETRY_BUDGET_SECONDS:
                logger.error(
                    "发送 WebPush 失败(已尝试 %s 次,最后 HTTP %s): %s",
                    attempt,
                    status,
                    response.text[:200],
                )
                self._set_endpoint_backoff(
                    sub.endpoint, server_delay if server_delay is not None else RETRY_MAX_DELAY_SECONDS
                )
                return False
            logger.warning(
                "WebPush 瞬时失败(HTTP %s),%.1fs 后重试(第 %s 次): %s",
                status,
                delay,
                attempt + 1,
                sub.endpoint[:60],
            )
            await asyncio.sleep(delay)
            waited += delay
        return False

    async def send_test(self, endpoint: str | None = None) -> dict[str, int]:
        """测试推送：向全部或指定 endpoint 发送。

        未真正送达时抛业务异常（fail-closed）：禁用 / 未配置 / 无订阅 / 投递失败
        都不能以 2xx + ``sent:0`` 冒充「已发送」。
        """
        outcome = await self.send_text(endpoint or "", "这是一条 HomeOS 测试推送")
        # 用 send_text 的真实投递结果，而不是「订阅还在不在」推断：发送失败
        # （VAPID 未就绪 / 全部 410 / 退避中）时不能再给用户报“已发送”。
        delivered = int(outcome.get("delivered") or 0) if isinstance(outcome, dict) else 0
        attempted = int(outcome.get("attempted") or 0) if isinstance(outcome, dict) else 0
        if delivered <= 0:
            if not self._enabled:
                raise BusinessException(
                    ErrorCode.SERVICE_UNAVAILABLE,
                    "WebPush 通道未启用，测试推送未发送",
                )
            if not self._vapid:
                raise BusinessException(
                    ErrorCode.CONFIG_ERROR,
                    "WebPush VAPID 未就绪，测试推送未发送",
                )
            if attempted <= 0:
                raise BusinessException(
                    ErrorCode.SERVICE_UNAVAILABLE,
                    "没有可投递的 WebPush 订阅，测试推送未发送",
                )
            raise BusinessException(
                ErrorCode.EXTERNAL_ERROR,
                "WebPush 测试推送未能送达",
            )
        return {"sent": delivered, "delivered": delivered, "attempted": attempted}

    async def close(self) -> None:
        await self._http.aclose()


#: 企微 access_token 提前刷新余量（毫秒），对齐 TS 实现的 60s
TOKEN_REFRESH_MARGIN_MS = 60_000
#: 分片发送间隔（秒），规避企微频控
CHUNK_SLEEP_SECONDS = 0.3
#: 出站默认 API 域名
QYAPI_BASE = "https://qyapi.weixin.qq.com"


class WecomService:
    """企业微信应用消息通道服务。"""

    name = "wecom"

    def __init__(self, channel_config: Any, event_bus: Any = None) -> None:
        self._channel_config = channel_config
        self._event_bus = event_bus
        self._corp_id: str | None = None
        self._corp_secret: str | None = None
        self._agent_id = 0
        self._callback_token: str | None = None
        self._aes_key: str | None = None
        self._api_proxy: str | None = None
        #: 出站/白名单 UserId（保留原始大小写，供 message/send）
        self._allowed_users: list[str] = []
        #: 入站鉴权用小写集合
        self._allowed_users_lower: set[str] = set()
        self._access_token: str | None = None
        self._token_expires_at = 0.0
        self._token_lock = asyncio.Lock()
        self._message_handler: MessageHandler | None = None
        self._http = httpx.AsyncClient(timeout=15.0)

    # 事件绑定
    def bind_events(self) -> None:
        """订阅配置更新事件，热重载企业微信通道。"""
        if self._event_bus is None:
            return

        async def on_system_config_updated(_payload: Any = None) -> None:
            logger.debug("检测到配置更新，正在热重载企业微信通道...")
            self._channel_config.invalidate_cache()
            await self.reload()

        subscribe_config_updates(self._event_bus, on_system_config_updated)

    async def start(self) -> None:
        """模块初始化：执行首次配置加载。"""
        await self.reload()

    # 配置
    async def reload(self) -> None:
        """重新加载企微通道配置；不完整或未启用时清空运行时状态并停用通道。"""
        cfg = await self._channel_config.get_wecom_config()
        if not cfg or not cfg.enabled:
            # 未启用是预期状态（多数家庭只用 App / WebPush），不必每次启动都报 WARN。
            logger.debug("企业微信通道未启用，已跳过")
            self._clear_state()
            return
        missing = [label for label, value in (("企业 ID", cfg.corp_id), ("应用 Secret", cfg.corp_secret)) if not value]
        if missing:
            logger.warning(
                "企业微信通道已启用但缺少%s，暂不投递；在「系统设置 → 通知通道」补全后会自动生效",
                "、".join(missing),
            )
            self._clear_state()
            return
        self._corp_id = cfg.corp_id
        self._corp_secret = cfg.corp_secret
        try:
            self._agent_id = int(cfg.agent_id or 0)
        except (TypeError, ValueError):  # fmt: skip
            self._agent_id = 0
        self._callback_token = cfg.callback_token
        self._aes_key = cfg.callback_aes_key
        self._api_proxy = cfg.api_proxy
        self._allowed_users = (
            [item.strip() for item in cfg.allowed_users.split(",") if item.strip()] if cfg.allowed_users else []
        )
        self._allowed_users_lower = {item.lower() for item in self._allowed_users}
        self._access_token = None
        self._token_expires_at = 0.0
        logger.info("企业微信通道已热重载")

    def _clear_state(self) -> None:
        """配置不可用时清空运行时状态，避免继续用旧凭据投递。"""
        self._corp_id = None
        self._corp_secret = None
        self._agent_id = 0
        self._callback_token = None
        self._aes_key = None
        self._api_proxy = None
        self._allowed_users = []
        self._allowed_users_lower = set()
        self._access_token = None
        self._token_expires_at = 0.0

    def get_security_config(self) -> dict[str, str | None]:
        """返回回调鉴权所需配置（token / aesKey / corpId）。"""
        return {"token": self._callback_token, "aesKey": self._aes_key, "corpId": self._corp_id}

    async def get_status(self) -> dict[str, Any]:
        """查询通道运行状态（供 ``/channels/status`` 使用）。"""
        cfg = await self._channel_config.get_wecom_config()
        enabled = bool(cfg and cfg.enabled)
        configured = bool(cfg and cfg.corp_id and cfg.corp_secret and cfg.callback_token and cfg.callback_aes_key)
        return {
            "enabled": enabled,
            "configured": configured,
            "corpId": cfg.corp_id if cfg else None,
            "agentId": int(cfg.agent_id or 0) if cfg else 0,
        }

    # ChannelProvider
    def on_message(self, handler: MessageHandler) -> None:
        """注册消息处理回调，将入站消息接入 Agent 流水线。"""
        self._message_handler = handler

    async def send_text(self, to: str | int, text: str, title: str | None = None) -> bool:
        """向指定用户发送文本：Markdown 转纯文本 → 长文本分片 → 逐片发送。返回是否全部送出。"""
        plain_text = markdown_to_wecom_text(text)
        chunks = split_wecom_text(plain_text)
        delivered = 0
        for index, chunk in enumerate(chunks):
            try:
                await self.send_wecom_text_single(str(to), chunk)
                delivered += 1
                if index < len(chunks) - 1:
                    await asyncio.sleep(CHUNK_SLEEP_SECONDS)
            except Exception as exc:
                logger.error("企微消息分片发送失败 %s/%s: %s", index + 1, len(chunks), exc)
        return bool(chunks) and delivered == len(chunks)

    async def send_alert_broadcast(self, text: str, title: str | None = None) -> dict[str, Any]:
        """告警/系统通知广播：优先 UserId 白名单，否则 @all。

        返回 ``{"ok": 是否全部送出, "delivered": 送达数, "failed": [失败目标]}``。
        逐个目标记录结果，而不是只回一个布尔：布尔让上层只能「整渠道重试」，
        已经收到的 N-1 个人会再收一遍同样的告警。
        """
        if not self._corp_id or not self._corp_secret or not self._agent_id:
            logger.warning("企微出站未就绪(缺少 CorpId/Secret/AgentId),跳过告警推送")
            return {"ok": False, "delivered": 0, "failed": []}
        # 标题以 Markdown `#` 前置，经 markdownToWecomText 转为 `◆ 标题` 醒目行
        heading = str(title or "").strip()
        body = f"# {heading}\n\n{text}" if heading else text
        targets = self._allowed_users or ["@all"]
        delivered = 0
        failed: list[str] = []
        for to in targets:
            try:
                if await self.send_text(to, body):
                    delivered += 1
                else:
                    failed.append(to)
            except Exception as exc:
                logger.error("企微告警推送失败 (%s): %s", to, exc)
                failed.append(to)
        return {"ok": not failed, "delivered": delivered, "failed": failed}

    # 入站消息
    async def handle_incoming_message(self, from_user: str, content: str) -> None:
        """处理企微入站消息：白名单鉴权（fail-closed）→ 构造消息 → 调用回调。"""
        if not self._allowed_users_lower:
            logger.warning("企微白名单为空，拒绝入站消息: %s", from_user)
            await self.send_text(from_user, "未配置控制授权白名单，请联系管理员在企微通道配置允许的用户。")
            return
        if from_user.lower() not in self._allowed_users_lower:
            logger.warning("未授权企微用户: %s", from_user)
            await self.send_text(from_user, "您未获得控制授权，请联系管理员配置白名单。")
            return
        if self._message_handler is None:
            return
        channel_msg = ChannelMessage(
            channel="wecom",
            account_id=self._corp_id,
            from_user=from_user,
            chat_id=from_user,
            content=content,
            chat_type="direct",
            session_key=f"wecom:{from_user}",
        )
        try:
            result = self._message_handler(channel_msg)
            if asyncio.iscoroutine(result):
                await result
        except Exception as exc:
            logger.error("企微消息处理失败: %s", exc)
            await self.send_text(from_user, "系统内部处理消息出错")

    # 出站 API
    async def get_access_token(self) -> str:
        """获取企微 access_token：带过期缓存 + 并发去重刷新。"""
        now_ms = time.time() * 1000
        if self._access_token and self._token_expires_at > now_ms + TOKEN_REFRESH_MARGIN_MS:
            return self._access_token

        corp_id = self._corp_id
        corp_secret = self._corp_secret
        if not corp_id or not corp_secret:
            raise BusinessException(ErrorCode.CONFIG_ERROR, api_error("WECOM_CREDENTIALS_MISSING"))

        async with self._token_lock:
            # 双重检查：并发等待期间可能已被其他协程刷新
            now_ms = time.time() * 1000
            if self._access_token and self._token_expires_at > now_ms + TOKEN_REFRESH_MARGIN_MS:
                return self._access_token
            url = (
                f"{QYAPI_BASE}/cgi-bin/gettoken"
                f"?corpid={quote(corp_id, safe='')}&corpsecret={quote(corp_secret, safe='')}"
            )
            response = await self.fetch_api(url)
            data = response.json() if response.content else {}
            if not isinstance(data, dict) or not data.get("access_token"):
                raise BusinessException(
                    ErrorCode.EXTERNAL_ERROR,
                    api_error("WECOM_GET_TOKEN_FAILED", f"{data!r}".replace("'", '"')),
                )
            self._access_token = str(data["access_token"])
            expires_in = data.get("expires_in") or 7200
            try:
                expires_seconds = int(expires_in)
            except (TypeError, ValueError):  # fmt: skip
                expires_seconds = 7200
            self._token_expires_at = time.time() * 1000 + expires_seconds * 1000
            return self._access_token

    async def send_wecom_text_single(self, to_user: str, text: str) -> None:
        """向指定用户发送单条文本消息（不分片，由 send_text 上层负责分片）。"""
        token = await self.get_access_token()
        url = f"{QYAPI_BASE}/cgi-bin/message/send?access_token={quote(token, safe='')}"
        body = {
            "touser": to_user,
            "msgtype": "text",
            "agentid": self._agent_id,
            "text": {"content": text},
            "safe": 0,
        }
        response = await self.fetch_api(
            url, method="POST", json_body=body, headers={"Content-Type": "application/json"}
        )
        data = response.json() if response.content else {}
        if not isinstance(data, dict) or data.get("errcode") != 0:
            raise BusinessException(
                ErrorCode.EXTERNAL_ERROR,
                api_error("WECOM_SEND_FAILED", f"{data!r}".replace("'", '"')),
            )

    async def fetch_api(
        self,
        url: str,
        method: str = "GET",
        json_body: Any = None,
        headers: dict[str, str] | None = None,
    ) -> httpx.Response:
        """调用企微 API 的统一出口，支持可选 apiProxy 代理前缀。"""
        target_url = url
        if self._api_proxy:
            try:
                original = urlparse(url)
                proxy = self._api_proxy.rstrip("/")
                target_url = f"{proxy}{original.path}"
                if original.query:
                    target_url = f"{target_url}?{original.query}"
            except Exception as exc:
                logger.error("无效的 API URL:%s,%s", url, exc)
        return await self._http.request(method, target_url, json=json_body, headers=headers)

    async def close(self) -> None:
        await self._http.aclose()
