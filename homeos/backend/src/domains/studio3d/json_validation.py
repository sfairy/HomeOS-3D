"""有限 JSON 校验：拒绝 NaN / Infinity 等标准 JSON 不允许的数值。"""

from __future__ import annotations

import math
from typing import Any

from fastapi import HTTPException


def is_finite_json(value: Any) -> bool:
    """递归检查值是否只包含有限数；其它可序列化 JSON 类型按原样接受。"""
    if isinstance(value, float):
        return math.isfinite(value)
    if isinstance(value, dict):
        return all(isinstance(key, str) and is_finite_json(item) for key, item in value.items())
    if isinstance(value, (list, tuple)):
        return all(is_finite_json(item) for item in value)
    return True


def require_finite_json(value: Any, *, message: str = "数据包含非有限数值，无法保存。") -> Any:
    """校验失败抛出 422；成功原样返回，方便作为管道中间件使用。"""
    if not is_finite_json(value):
        raise HTTPException(422, message)
    return value


def require_finite_json_value(value: Any, *, location: str = "") -> None:
    """与上游 ``require_finite_json(value, location=...)`` 对齐的递归校验。

    发现 NaN / Infinity 时抛出带路径的 ``ValueError``，由调用方转成 422。
    """
    if isinstance(value, float) and not math.isfinite(value):
        prefix = f"{location} " if location else ""
        raise ValueError(f"{prefix}数据包含非有限数字，请填写有效的有限数值。")
    if isinstance(value, dict):
        for key, item in value.items():
            require_finite_json_value(item, location=f"{location}.{key}" if location else str(key))
    elif isinstance(value, (list, tuple)):
        for index, item in enumerate(value):
            require_finite_json_value(item, location=f"{location}[{index}]" if location else f"[{index}]")
