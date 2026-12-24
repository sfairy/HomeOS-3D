"""共享口令哈希契约（主应用与商店共用）。

- 新口令统一为 **argon2id**（``argon2-cffi`` 默认参数）。
- 存量商店账号的 ``pbkdf2$sha256$iterations$salt$digest`` 继续可登录校验，并在下一次
  成功登录时由调用方按 ``needs_rehash`` 结果就地升级为 argon2id。
- 两端因此可以安全地跨服务传输 **哈希**（``passwordHash``）而不是明文口令。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
from typing import Any

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

from .password_policy import (
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
    PASSWORD_POLICY_MESSAGE,
    is_password_policy_compliant,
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

#: 主哈希器（argon2id，库默认参数）。
password_hasher = PasswordHasher()

#: 「无本地凭据」哨兵口令：备份导入的账号用它占位（凭据留在导出的那台机器上）。
EXTERNAL_PASSWORD_SENTINEL = "!no-local-credential-v1!"  # noqa: S105 — 无本地凭据哨兵值，非凭据

#: 兼容旧商店 PBKDF2 哈希时的迭代次数上限（防止损坏/恶意超大参数变成 CPU DoS）。
_PBKDF2_MAX_ITERATIONS = 4_000_000
_PBKDF2_DEFAULT_ITERATIONS = 600_000
_PBKDF2_ALGORITHM = "sha256"


def is_credentialless(hashed: str | None) -> bool:
    """该口令哈希是否为「无本地凭据」哨兵。"""
    return (hashed or "") == EXTERNAL_PASSWORD_SENTINEL


def hash_password(password: str) -> str:
    """生成 argon2id 哈希（新密码一律走这里）。"""
    return password_hasher.hash(password)


def _verify_pbkdf2_legacy(password: str, encoded: str) -> bool:
    try:
        scheme, algorithm, iterations, salt_b64, digest_b64 = encoded.split("$")
        if scheme != "pbkdf2" or algorithm != _PBKDF2_ALGORITHM:
            return False
        if not iterations.isdigit():
            return False
        rounds = int(iterations)
        if rounds <= 0 or rounds > _PBKDF2_MAX_ITERATIONS:
            return False
        expected = base64.b64decode(digest_b64)
        actual = hashlib.pbkdf2_hmac(
            algorithm,
            password.encode("utf-8"),
            base64.b64decode(salt_b64),
            rounds,
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected)


def verify_password(password: str, encoded: str | None) -> bool:
    """校验口令（argon2id，兼容存量 PBKDF2 商店哈希）。"""
    if not encoded:
        return False
    if encoded.startswith("$argon2"):
        try:
            return password_hasher.verify(encoded, password)
        except (InvalidHashError, VerificationError):
            return False
    if encoded.startswith("pbkdf2$"):
        return _verify_pbkdf2_legacy(password, encoded)
    return False


def needs_rehash(encoded: str | None) -> bool:
    """该哈希是否应升级为当前 argon2id 参数。"""
    if not encoded:
        return False
    if encoded == EXTERNAL_PASSWORD_SENTINEL:
        return False
    if not encoded.startswith("$argon2"):
        # 非 argon2（含非法格式）都按需重算；但只有成功登录后调用方才拿得到明文。
        return True
    try:
        return bool(password_hasher.check_needs_rehash(encoded))
    except (InvalidHashError, VerificationError):
        return True


def is_password_hash(value: str | None) -> bool:
    """跨服务同步时接受的口令哈希形态（仅 argon2id，不再接收明文）。"""
    return isinstance(value, str) and value.startswith("$argon2") and 20 <= len(value) <= 512


_DUMMY_HASH: list[str] = []


def _dummy_hash() -> str:
    if not _DUMMY_HASH:
        _DUMMY_HASH.append(password_hasher.hash("homeos-dummy-password-for-constant-time-login"))
    return _DUMMY_HASH[0]


def verify_password_or_dummy(password: str, hashed: str | None) -> bool:
    """始终付出一次 argon2 成本的校验（抹平响应时间差）。"""
    if not hashed or not hashed.startswith("$argon2"):
        verify_password(password, _dummy_hash())
        return False
    return verify_password(password, hashed)


def __getattr__(name: str) -> Any:
    # 兼容旧常量名：仅保留读取，避免调用方 import 失败。
    if name == "PBKDF2_ITERATIONS":
        return _PBKDF2_DEFAULT_ITERATIONS
    raise AttributeError(name)
