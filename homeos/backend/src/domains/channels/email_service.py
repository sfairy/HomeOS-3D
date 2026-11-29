"""Email 通道适配服务（对齐 ``channels/email/service.ts``）。

通过标准 SMTP 发送邮件通知，支持 TLS / STARTTLS。
使用标准库 ``smtplib`` + ``email.message`` 在线程池中执行，避免阻塞事件循环
（对齐 nodemailer 的语义：``secure=TLS直连``、否则 STARTTLS）。
"""

from __future__ import annotations

import asyncio
import logging
import smtplib
import ssl
import time
from email.message import EmailMessage
from html import escape
from typing import Any

from .types import MessageHandler
from ...platform.core.runtime.config_events import subscribe as subscribe_config_updates

logger = logging.getLogger("homeos.channels.email")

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


__all__ = ["DEFAULT_SUBJECT", "EmailService", "escape_html"]
