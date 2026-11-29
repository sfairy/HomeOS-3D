from __future__ import annotations

import base64
import json
from collections.abc import Mapping
from typing import Any

#: 传输协议标识：同时参与 HKDF 的 info 与 AES-GCM 的 AAD。
#: 改名 = 与在役客户端 / 服务端不兼容（两侧同时升级才有意义，且必须成对）。
PROTOCOL = b'homeos-license-transport-v1'

#: 方向标记：同一把一次性密钥下用不同 AAD 绑死方向，防"把响应当请求重放"。
REQUEST_DIRECTION = b'request'
RESPONSE_DIRECTION = b'response'

#: HKDF-SHA256 派生出的会话密钥长度（AES-256-GCM 的 32 字节密钥）。
SESSION_KEY_LENGTH = 32

#: AES-GCM 的 IV 长度：96 位（NIST 推荐长度），两侧都按它校验。
AES_GCM_IV_LENGTH = 12

#: keyId 的长度上限与安全字符集：它会被拼进 HKDF info 与 AAD，必须限制在可打印安全字符内。
KEY_ID_MAX_LENGTH = 64
KEY_ID_SAFE_CHARACTERS = frozenset('-_.')


def _ascii_segment(segment: str) -> bytes:
    """协议段一律按 ASCII 编码：两侧派生必须逐字节一致，非 ASCII 直接抛 ``UnicodeEncodeError``。"""
    return segment.encode('ascii')


def derive_key_info(key_id: str, path: str) -> bytes:
    """HKDF 的 ``info``：``PROTOCOL \\x00 <keyId> \\x00 <path>``。"""
    return PROTOCOL + b'\x00' + _ascii_segment(key_id) + b'\x00' + _ascii_segment(path)


def transport_aad(direction: bytes, key_id: str, path: str) -> bytes:
    """AES-GCM 的 AAD：``PROTOCOL \\x00 <direction> \\x00 <path> \\x00 <keyId>``。"""
    return PROTOCOL + b'\x00' + direction + b'\x00' + _ascii_segment(path) + b'\x00' + _ascii_segment(key_id)


def b64url_encode(raw: bytes) -> str:
    """无填充 base64url（信封里的二进制字段一律用它）。"""
    return base64.urlsafe_b64encode(raw).rstrip(b'=').decode('ascii')


def b64url_decode(encoded: Any) -> bytes:
    """无填充 base64url 解码。

    非字符串抛 ``TypeError``、非法编码抛 ``ValueError`` —— 各端据此翻译成自己的错误类型
    （客户端 ``LicenseCryptoError``、服务端 400），不在这里决定 HTTP 语义。
    """
    if not isinstance(encoded, str):
        raise TypeError(f'需要字符串，实际是 {type(encoded).__name__}')
    # 用 b64decode(altchars='-_', validate=True) 而不是 urlsafe_b64decode：后者没有
    # validate 参数（新版本也没有），非法字符会被静默丢弃（"abc@" 解成 b'abc'），
    # 与上面 docstring「非法编码抛 ValueError」的契约不符。binascii.Error 是 ValueError
    # 子类，各端的 ValueError → 400 翻译保持不变。
    return base64.b64decode(
        encoded + '=' * (-len(encoded) % 4), altchars=b'-_', validate=True
    )


def canonical_json_bytes(document: Mapping[str, Any]) -> bytes:
    """规范化 JSON：键排序 + 紧凑分隔符 + 不转义非 ASCII。

    两侧必须逐字节一致，否则签名验不过（这是"同一份数据、两种字节"的经典坑）。
    """
    return json.dumps(document, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')


def is_valid_key_id(key_id: Any) -> bool:
    """keyId 是否可用于派生与 AAD：字符串、非空、≤64 字符、只用 **ASCII** 字母数字与 ``-_.``。

    必须限定 ASCII：``derive_key_info`` / ``transport_aad`` 用 ``.encode('ascii')`` 拼进
    HKDF info 与 AAD，若放行非 ASCII（如 ``str.isalnum()`` 会接受 ``'中'``），校验通过、
    握手期却在 ``UnicodeEncodeError`` 上炸掉。这里把关口收在 ASCII 字符集内，两侧一致。
    """
    if not isinstance(key_id, str) or not key_id or len(key_id) > KEY_ID_MAX_LENGTH:
        return False
    return all(
        character.isascii() and (character.isalnum() or character in KEY_ID_SAFE_CHARACTERS)
        for character in key_id
    )


__all__ = [
    'AES_GCM_IV_LENGTH',
    'KEY_ID_MAX_LENGTH',
    'PROTOCOL',
    'REQUEST_DIRECTION',
    'RESPONSE_DIRECTION',
    'SESSION_KEY_LENGTH',
    'b64url_decode',
    'b64url_encode',
    'canonical_json_bytes',
    'derive_key_info',
    'is_valid_key_id',
    'transport_aad',
]
