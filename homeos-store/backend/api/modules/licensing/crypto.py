"""授权服务器侧的加密传输与租约签名。

传输通道的协议参数（``PROTOCOL`` / HKDF 的 info / AAD / base64url / 规范化 JSON）**不在本文件**，
而是共享真源 ``shared_python.security.license_transport`` —— 客户端与服务端读的是同一份。
HTTP 语义（状态码、错误码、中文文案）留在本模块，不进共享包。
"""

from __future__ import annotations

import json
import logging
import os
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from shared_python.runtime.clock import naive_utc
from shared_python.security import license_transport
from shared_python.security.license_transport import (
    AES_GCM_IV_LENGTH,
    REQUEST_DIRECTION,
    RESPONSE_DIRECTION,
    SESSION_KEY_LENGTH,
    b64url_encode,
    canonical_json_bytes,
    derive_key_info,
    transport_aad,
)

from .keys import load_ed25519_private, load_x25519_private

logger = logging.getLogger("api.license.crypto")

PRODUCT = "homeos"

#: 按状态码兜底的错误码。客户端只认结构化 ``code``，每个错误都必须带码 —— 缺码时只能退回按状态码猜。
DEFAULT_CODES: dict[int, str] = {
    400: "REQUEST_INVALID",
    401: "SESSION_INVALID",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    409: "CONFLICT",
    422: "VALIDATION_FAILED",
    429: "RATE_LIMITED",
    500: "SERVER_ERROR",
}

#: 兜底码（状态码不在 ``DEFAULT_CODES`` 里时用）。
FALLBACK_CODE = "REQUEST_FAILED"

#: 「这份授权没了」——客户端见到它就停止自动恢复并清本地授权。
REVOCATION_CODE = "REVOKED"


class LicenseServerError(Exception):
    """授权端点错误。``revoked`` 为真时表示这是客户端的「确认吊销」语义。"""

    def __init__(
        self,
        detail: str,
        *,
        status_code: int = 400,
        revoked: bool = False,
        retry_after: float | None = None,
        code: str | None = None,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code
        self.revoked = revoked
        self.retry_after = retry_after
        self.code = code

    def structured_code(self) -> str:
        """最终发给客户端的码：显式指定 > 吊销兜底 > 状态码默认 > 通用兜底。"""
        if self.code:
            return self.code
        if self.revoked:
            return REVOCATION_CODE
        return DEFAULT_CODES.get(self.status_code, FALLBACK_CODE)

    def as_body(self) -> dict[str, object]:
        """明文错误体：detail 给人看；code 给客户端做结构化判定。"""
        body: dict[str, object] = {"detail": self.detail, "code": self.structured_code()}
        if self.revoked:
            body["revoked"] = True
        return body


def b64url_decode(value: Any) -> bytes:
    """信封里的 base64url 字段：解码失败一律是「请求编码无效」（400）。"""
    try:
        return license_transport.b64url_decode(value)
    except (ValueError, TypeError) as error:
        raise LicenseServerError("授权请求编码无效。", status_code=400) from error


class TransportCipher:
    """服务端静态 X25519 私钥 + 客户端每次请求的临时公钥协商出一次性密钥。"""

    def __init__(self, private_key_path: Path, key_id: str) -> None:
        self._private = load_x25519_private(private_key_path)
        self.key_id = key_id

    def _derive(self, shared: bytes, path: str) -> bytes:
        """一次性会话密钥：HKDF-SHA256，``info`` 绑定协议、keyId 与路径。"""
        return HKDF(
            algorithm=hashes.SHA256(),
            length=SESSION_KEY_LENGTH,
            salt=None,
            info=derive_key_info(self.key_id, path),
        ).derive(shared)

    def decrypt_request(self, envelope: Any, path: str) -> tuple[dict[str, Any], bytes]:
        if not isinstance(envelope, dict):
            raise LicenseServerError("授权请求格式无效。", status_code=400)
        if envelope.get("keyId") != self.key_id:
            raise LicenseServerError("授权传输 keyId 不匹配。", status_code=400)
        raw_public = b64url_decode(envelope.get("ephemeralPublicKey", ""))
        if len(raw_public) != 32:
            raise LicenseServerError("授权传输临时公钥长度无效。", status_code=400)
        try:
            peer = X25519PublicKey.from_public_bytes(raw_public)
            shared = self._private.exchange(peer)
        except ValueError as error:
            raise LicenseServerError("授权传输临时公钥无效。", status_code=400) from error
        key = self._derive(shared, path)
        iv = b64url_decode(envelope.get("iv", ""))
        if len(iv) != AES_GCM_IV_LENGTH:
            raise LicenseServerError("授权传输 IV 长度无效。", status_code=400)
        ciphertext = b64url_decode(envelope.get("ciphertext", ""))
        aad = transport_aad(REQUEST_DIRECTION, self.key_id, path)
        try:
            plaintext = AESGCM(key).decrypt(iv, ciphertext, aad)
            payload = json.loads(plaintext)
        except Exception as error:
            raise LicenseServerError("授权请求无法解密或已被篡改。", status_code=400) from error
        if not isinstance(payload, dict):
            raise LicenseServerError("授权请求内容无效。", status_code=400)
        return payload, key

    def encrypt_response(self, payload: dict[str, Any], path: str, key: bytes) -> dict[str, str]:
        iv = os.urandom(AES_GCM_IV_LENGTH)
        aad = transport_aad(RESPONSE_DIRECTION, self.key_id, path)
        ciphertext = AESGCM(key).encrypt(iv, canonical_json_bytes(payload), aad)
        return {
            "keyId": self.key_id,
            "iv": b64url_encode(iv),
            "ciphertext": b64url_encode(ciphertext),
        }


class LeaseSigner:
    """用 Ed25519 私钥签发租约，公钥交给客户端做指纹校验。"""

    def __init__(self, private_key_path: Path, key_id: str, product: str = PRODUCT) -> None:
        self._private = load_ed25519_private(private_key_path)
        self.key_id = key_id
        self.product = product

    def sign(self, payload: dict[str, Any]) -> str:
        payload_bytes = canonical_json_bytes(payload)
        signature = self._private.sign(payload_bytes)
        return f"{b64url_encode(payload_bytes)}.{b64url_encode(signature)}"


@dataclass(frozen=True)
class KeyGeneration:
    """一代密钥：一对传输密钥 + 一对签名密钥，两者成对轮换。"""

    transport: TransportCipher
    signer: LeaseSigner
    retired_at: datetime | None = None

    @property
    def retired(self) -> bool:
        return self.retired_at is not None

    @property
    def transport_key_id(self) -> str:
        return self.transport.key_id


#: 退役代的默认接收窗口：30 天。窗口内旧客户端照常续租，窗口一过就只认新代。
DEFAULT_RETIREMENT_WINDOW_SECONDS = 30 * 24 * 3600


def as_naive_utc(value: datetime) -> datetime:
    """统一到 naive UTC（商店持久层口径）。"""
    return naive_utc(value)


class KeyRegistry:
    """多代密钥环：一代在用，若干代在退役窗口内仍可接收。"""

    def __init__(
        self,
        active: KeyGeneration,
        retired: Iterable[KeyGeneration] = (),
        *,
        retirement_window_seconds: int = DEFAULT_RETIREMENT_WINDOW_SECONDS,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        if not active.transport_key_id:
            raise ValueError("传输密钥的 keyId 不能为空。")
        self._active = active
        self._window = max(0, int(retirement_window_seconds))
        self._clock = clock or (lambda: datetime.now(UTC))
        self._retired = tuple(
            generation
            for generation in retired
            if generation.retired_at is not None and generation.transport_key_id != active.transport_key_id
        )
        if self._retired:
            logger.info(
                "授权密钥环：在用代 %s，退役代 %d 个仍在 %d 天窗口内",
                active.transport_key_id,
                len(self._retired),
                self._window // 86400,
            )

    @property
    def active(self) -> KeyGeneration:
        """新签发用的一代。"""
        return self._active

    @property
    def retired(self) -> tuple[KeyGeneration, ...]:
        """仍在窗口内的退役代（诊断/运维可见）。"""
        return self._retired

    def find(self, transport_key_id: Any) -> KeyGeneration | None:
        if not isinstance(transport_key_id, str) or not transport_key_id:
            return None
        if transport_key_id == self._active.transport_key_id:
            return self._active
        now = as_naive_utc(self._clock())
        for generation in self._retired:
            if generation.transport_key_id != transport_key_id:
                continue
            if generation.retired_at is None:
                continue
            age = (now - as_naive_utc(generation.retired_at)).total_seconds()
            if 0 <= age <= self._window:
                return generation
            logger.warning(
                "拒绝已过退役窗口的授权密钥代：%s（退役 %.1f 天）",
                transport_key_id,
                age / 86400,
            )
            return None
        return None
