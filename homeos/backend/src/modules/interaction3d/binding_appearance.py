"""模型绑定类控件共用的外观字段（开窗器 / 开门器）。

## 为什么需要这个模块

前端打开「3D 交互」配置面板时，会把**所有**「绑定模型」的条目统一规整一遍
（``config-ui/.../panel-sections.ts``）：补写 ``size / visible / icon / clickAction /
iconSize``；拖拽与相机编辑还会写 ``hitSize`` / ``focusCamera``。

后端每个绑定类型各有一份字段白名单（``window.py`` / ``door_opener.py``），
**白名单外的键不是被忽略，而是整份仪表盘保存直接 422**。于是「配置过开窗器」
就等于「仪表盘再也存不进去」，而用户只看到一句「设备配置无效」，无法定位。

把外观字段抽到这里，新增一个绑定类型时只需 ``*APPEARANCE_FIELDS``，
不必逐个抄、漏一个就复现同一故障。

## 口径

- 缺省一律放行（这些字段都是"可选的显示细节"）；
- 显式给了就必须合契约：布尔严格 ``bool``、数值有限且在量程内、
  ``clickAction`` 落在枚举内、``focusCamera`` 合相机契约；
- ``clickAction`` 允许的档位取各控件的**并集**：单看某一类控件用不到全部档位，
  但前端规整时是按并集写的，收紧只会再次造成 422。
"""

from __future__ import annotations

import math
from typing import Any

from fastapi import HTTPException

from .config_ctx import ValidationContext

#: 通用外观字段（布尔 / 数值 / 对象混合，分类见下面三个常量）。
APPEARANCE_FIELDS = frozenset({"clickAction", "visible", "hitSize", "iconSize", "focusCamera"})

#: 外观字段中按数值校验的键与区间。上界刻意宽松：这是展示尺寸，不是几何尺寸。
APPEARANCE_RANGES: dict[str, tuple[float, float]] = {
    "hitSize": (8, 400),
    "iconSize": (8, 200),
}

#: 外观字段中按布尔校验的键。
APPEARANCE_BOOLEAN_FIELDS = frozenset({"visible"})

#: 外观字段中**不是文本**的键。派生文本集合时必须减去它，否则 ``focusCamera``
#: 这个 dict 会被当成字符串校验而必然失败。
APPEARANCE_NON_TEXT_FIELDS = APPEARANCE_BOOLEAN_FIELDS | frozenset(APPEARANCE_RANGES) | {"focusCamera"}

#: ``clickAction`` 的并集档位。前端在规整时按并集写，这里保持同一口径。
CLICK_ACTIONS = (
    "focus",
    "panel",
    "focus-panel",
    "turn-on-focus",
    "turn-on",
    "turn-on-panel",
)


def appearance_ok(item: dict[str, Any]) -> bool:
    """通用外观字段是否合规；缺省一律视为合规。

    返回布尔而不是抛错，让调用方用自己那份具名错误（"窗扇配置无效" / "开门器配置无效"），
    避免把用户引到错误的控件类型上。
    """
    if "visible" in item and type(item["visible"]) is not bool:
        return False
    for key, (low, high) in APPEARANCE_RANGES.items():
        if key not in item:
            continue
        value = item[key]
        # ``bool`` 是 ``int`` 的子类：``True`` 不该被当成 1 通过区间校验。
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return False
        try:
            if not math.isfinite(value) or not low <= value <= high:
                return False
        except OverflowError:
            return False
    if "clickAction" in item and item["clickAction"] not in CLICK_ACTIONS:
        return False
    camera = item.get("focusCamera")
    if camera is not None:
        # 相机契约（模式 / 缩放 / 三轴坐标 / 视野角）与布局控件共用同一份判定。
        try:
            ValidationContext().validate_camera(camera)
        except HTTPException:
            return False
    return True


__all__ = [
    "APPEARANCE_BOOLEAN_FIELDS",
    "APPEARANCE_FIELDS",
    "APPEARANCE_NON_TEXT_FIELDS",
    "APPEARANCE_RANGES",
    "CLICK_ACTIONS",
    "appearance_ok",
]
