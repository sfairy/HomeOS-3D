from __future__ import annotations

from ..infra.mailer import (
    MAX_SEND_WALL_SECONDS,
    MailResult,
    diagnose_mail,
    header_text_error,
    mail_from_error,
    send_license_email,
    send_test_email,
    send_verification_email,
)

__all__ = [
    "MAX_SEND_WALL_SECONDS",
    "MailResult",
    "diagnose_mail",
    "header_text_error",
    "mail_from_error",
    "send_license_email",
    "send_test_email",
    "send_verification_email",
]
