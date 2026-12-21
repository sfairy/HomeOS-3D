"""头像图片校验（对齐参考实现 ``auth/avatar-image.js``）。"""

from __future__ import annotations

import base64
import binascii
from typing import Any

#: 只接受 JPEG data URI：浏览器上传前由前端统一裁成 256×256 JPEG。
AVATAR_PREFIX = "data:image/jpeg;base64,"
#: 编码后的上限（128 KB）：头像存进 ``users`` 行，太大每次登录都会拖着它走。
MAX_ENCODED_LENGTH = 128 * 1024
#: 头像必须恰好是 256×256（前端 canvas 已裁好，这里只做守门）。
AVATAR_SIDE = 256


def is_avatar_image(value: Any) -> bool:
    """校验 ``data:image/jpeg;base64,`` 头像：前缀、体积、base64 回环、SOI/EOI、尺寸。

    逐项校验而不是只看前缀：``data:image/jpeg;base64,`` 后面跟什么都能通过前缀检查，
    而这段字符串会被原样写进数据库并下发给所有客户端。
    """
    if not isinstance(value, str) or not value.startswith(AVATAR_PREFIX):
        return False
    if len(value) > MAX_ENCODED_LENGTH + len(AVATAR_PREFIX):
        return False
    encoded = value[len(AVATAR_PREFIX) :]
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):  # fmt: skip
        return False
    # 严格回环：容忍 ``b64decode`` 对填充位的宽松实现
    if base64.b64encode(data).decode("ascii") != encoded:
        return False
    if len(data) < 5 or data[0] != 0xFF or data[1] != 0xD8 or data[-2] != 0xFF or data[-1] != 0xD9:
        return False
    offset = 2
    while offset + 3 < len(data) and data[offset] == 0xFF:
        while offset < len(data) and data[offset] == 0xFF:
            offset += 1
        if offset >= len(data):
            return False
        marker = data[offset]
        offset += 1
        if marker == 0xDA or offset + 2 > len(data):
            return False
        length = int.from_bytes(data[offset : offset + 2], "big")
        if length < 2 or offset + length > len(data):
            return False
        if marker in (0xC0, 0xC2):
            # SOF0 / SOF2：长度 >= 8，精度 8bit，高 / 宽均为 256
            return (
                length >= 8
                and data[offset + 2] == 8
                and int.from_bytes(data[offset + 3 : offset + 5], "big") == AVATAR_SIDE
                and int.from_bytes(data[offset + 5 : offset + 7], "big") == AVATAR_SIDE
            )
        offset += length
    return False


__all__ = ["AVATAR_PREFIX", "AVATAR_SIDE", "MAX_ENCODED_LENGTH", "is_avatar_image"]
