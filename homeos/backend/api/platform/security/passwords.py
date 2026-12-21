"""口令哈希（主应用侧薄绑定：实现统一在 ``shared_python.security.passwords``）。

口令哈希统一为 **argon2id**（``argon2-cffi`` 默认参数：time_cost=3 /
memory_cost=65536 / parallelism=4），同时兼容旧商店 PBKDF2 哈希校验。

**口令强度判据不在这里**：真源是 ``shared_python.security.password_policy``（与 ``homeos-store``
共用同一份），本模块只做转发，让调用点继续 ``from .passwords import
is_password_policy_compliant``。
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
    password_hasher,
    verify_password,
    verify_password_or_dummy,
)

__all__ = [
    "EXTERNAL_PASSWORD_SENTINEL",
    "PASSWORD_MAX_LENGTH",
    "PASSWORD_MIN_LENGTH",
    "PASSWORD_POLICY_MESSAGE",
    "hash_password",
    "is_credentialless",
    "is_password_hash",
    "is_password_policy_compliant",
    "needs_rehash",
    "password_hasher",
    "verify_password",
    "verify_password_or_dummy",
]
