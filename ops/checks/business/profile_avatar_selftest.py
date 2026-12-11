#!/usr/bin/env python3
"""头像校验自检（对齐参考实现 ``isAvatarImage``）。

用一段「结构合法的最小 JPEG」验证：前缀 / 体积 / base64 回环 / SOI-EOI / SOF0 尺寸；
以及各类畸形输入必须被拒（这类字符串会被原样写库并下发给所有客户端）。
"""

from __future__ import annotations

import base64
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.domains.auth.avatar_image import (
    AVATAR_PREFIX,
    MAX_ENCODED_LENGTH,
    is_avatar_image,
)

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


def jpeg(side: int = 256, *, precision: int = 8, with_eoi: bool = True) -> bytes:
    """构造 SOI + SOF0 + EOI 的最小 JPEG 结构（不含真实熵编码数据）。"""
    sof = (
        b"\xff\xc0"
        + (17).to_bytes(2, "big")  # 段长
        + bytes([precision])
        + side.to_bytes(2, "big")  # 高
        + side.to_bytes(2, "big")  # 宽
        + bytes([3])  # 分量数
        + bytes([1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
    )
    return b"\xff\xd8" + sof + (b"\xff\xd9" if with_eoi else b"")


def data_uri(payload: bytes) -> str:
    return AVATAR_PREFIX + base64.b64encode(payload).decode("ascii")


valid = data_uri(jpeg())
check("接受 256×256 JPEG", is_avatar_image(valid))
check("拒绝非字符串", not is_avatar_image(None))
check("拒绝非 JPEG data URI", not is_avatar_image("data:image/png;base64,AAAA"))
check("拒绝 128×128", not is_avatar_image(data_uri(jpeg(128))))
check("拒绝非 8bit 精度", not is_avatar_image(data_uri(jpeg(precision=12))))
check("拒绝缺少 EOI", not is_avatar_image(data_uri(jpeg(with_eoi=False))))
check("拒绝非法 base64", not is_avatar_image(AVATAR_PREFIX + "@@@@"))
check("拒绝截断数据", not is_avatar_image(AVATAR_PREFIX + base64.b64encode(b"\xff\xd8").decode()))

oversize = AVATAR_PREFIX + "A" * (MAX_ENCODED_LENGTH + 8)
check("拒绝超限体积", not is_avatar_image(oversize))

def main() -> int:
    print(f"头像校验自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
