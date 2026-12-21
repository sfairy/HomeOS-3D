"""文本归一化的公共实现。

同一套「应用名归一」在两个模块里逐字重复（``modules/devices/device_profile/appletv.py`` 与
``modules/agent/runtime/fast_path.py``）：NFKC → 去空格 → 去首尾空白 → 小写。

抽到 platform 层的理由：两处分属不同域（设备画像 / Agent 快路径），谁作为出处都会让
另一侧产生跨域反向依赖。
"""

from __future__ import annotations

import unicodedata


def clean_text(value: object) -> str:
    """把任意值收敛成「去首尾空白的字符串」：``None`` → 空串，其余走 ``str()``。

    这是全仓最高频的一行变换（``str(x or "").strip()`` 出现过上百次），但此前没有任何
    公共入口：需要它的模块要么内联那一行、要么各自定义 ``_text``。内联的写法一致，
    定义过的却有 5 份逐字相同（``device_profile/climate``、``app_config/validate/energy_roles``、
    ``agent/speech/tts``、``alerts/sources``、``media/service``）。

    注意它**不**做大小写或空白折叠：``"a  b"`` 仍是 ``"a  b"``。需要折叠的调用点另行处理。
    """
    return str(value or "").strip()


def normalize_app_name(value: object) -> str:
    """应用名归一：NFKC + 去空格 + 去首尾空白 + 小写。

    用于「用户说的应用名」与「设备画像里的 app 字段」比较，两边必须同一口径，
    否则 ``"You Tube"`` 与 ``"youtube"`` 会被当成两个不同的应用。
    """
    return unicodedata.normalize("NFKC", str(value or "")).replace(" ", "").strip().lower()


__all__ = ["clean_text", "normalize_app_name"]
