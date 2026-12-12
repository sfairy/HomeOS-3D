"""文本归一化的公共实现。

同一套「应用名归一」在两个模块里逐字重复（``domains/device_profile/appletv`` 与
``domains/agent/runtime/fast_path``）：NFKC → 去空格 → 去首尾空白 → 小写。

抽到 platform 层的理由：两处分属不同域（设备画像 / Agent 快路径），谁作为出处都会让
另一侧产生跨域反向依赖。
"""

from __future__ import annotations

import unicodedata


def normalize_app_name(value: object) -> str:
    """应用名归一：NFKC + 去空格 + 去首尾空白 + 小写。

    用于「用户说的应用名」与「设备画像里的 app 字段」比较，两边必须同一口径，
    否则 ``"You Tube"`` 与 ``"youtube"`` 会被当成两个不同的应用。
    """
    return unicodedata.normalize("NFKC", str(value or "")).replace(" ", "").strip().lower()


__all__ = ["normalize_app_name"]
