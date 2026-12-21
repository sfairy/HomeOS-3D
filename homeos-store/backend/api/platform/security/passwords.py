"""口令哈希（商店侧薄绑定：实现统一在 ``shared_python.security.passwords``）。

历史版本使用 PBKDF2-HMAC-SHA256；现已统一为共享 argon2id 契约，存量 pbkdf2 哈希仍可
登录校验并在下次成功登录时就地 rehash。口令策略符号继续转发自共享模块。
"""

from __future__ import annotations

from shared_python.security.passwords import (
    EXTERNAL_PASSWORD_SENTINEL,
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
    PASSWORD_POLICY_MESSAGE,
    hash_password,
    is_credentialless,
    is_password_hash,
    is_password_policy_compliant,
    needs_rehash,
    verify_password,
    verify_password_or_dummy,
)

#: 历史 PBKDF2 迭代次数（仅文档 / 旧数据核对参考，不再用于生成新哈希）。
PBKDF2_ITERATIONS = 600_000

__all__ = [
    "EXTERNAL_PASSWORD_SENTINEL",
    "PASSWORD_MAX_LENGTH",
    "PASSWORD_MIN_LENGTH",
    "PASSWORD_POLICY_MESSAGE",
    "PBKDF2_ITERATIONS",
    "hash_password",
    "is_credentialless",
    "is_password_hash",
    "is_password_policy_compliant",
    "needs_rehash",
    "verify_password",
    "verify_password_or_dummy",
]
