"""门面 re-export：实现已下沉 ``platform/mail/mail_settings.py``（与 mailer 同域）。

保留本模块路径是为了让既有调用方零改动；新代码请直接用 platform.mail 的真源。
"""

from __future__ import annotations

from ...platform.mail.mail_settings import (
    DEFAULT_SMTP_PORTS,
    MAIL_MODES,
    MAX_TTL_SECONDS,
    MIN_TTL_SECONDS,
    SMTP_PRESETS,
    SMTP_SECURITY_MODES,
    effective_verification_window,
    mail_delivery_summary,
    mail_presets_payload,
    merge_mail_settings,
    validate_verification_window,
)

__all__ = [
    "DEFAULT_SMTP_PORTS",
    "MAIL_MODES",
    "MAX_TTL_SECONDS",
    "MIN_TTL_SECONDS",
    "SMTP_PRESETS",
    "SMTP_SECURITY_MODES",
    "effective_verification_window",
    "mail_delivery_summary",
    "mail_presets_payload",
    "merge_mail_settings",
    "validate_verification_window",
]