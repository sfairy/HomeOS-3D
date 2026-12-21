"""通道服务门面：按配置、邮件、分发、WebPush、企业微信拆分的实现统一导出。"""

from __future__ import annotations

from .providers_config import (
    ChannelConfigService,
    parse_email_config,
    parse_webpush_config,
    parse_wecom_config,
)
from .providers_dispatcher import ChannelsService
from .providers_email import EmailService, escape_html
from .providers_webpush import (
    PushSubscription,
    WebPushService,
    build_vapid_authorization,
    encrypt_webpush_payload,
    is_blocked_webpush_host,
    is_private_ipv4,
    is_safe_webpush_endpoint,
    parse_retry_after,
    resolve_public_endpoint,
    retry_delay_seconds,
)
from .providers_wecom import WecomService

__all__ = [
    "ChannelConfigService",
    "ChannelsService",
    "EmailService",
    "PushSubscription",
    "WebPushService",
    "WecomService",
    "build_vapid_authorization",
    "encrypt_webpush_payload",
    "escape_html",
    "is_blocked_webpush_host",
    "is_private_ipv4",
    "is_safe_webpush_endpoint",
    "parse_email_config",
    "parse_retry_after",
    "parse_webpush_config",
    "parse_wecom_config",
    "resolve_public_endpoint",
    "retry_delay_seconds",
]
