"""Height extensions for world labels. Legacy height remains an absolute input."""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException

from ....platform.runtime.numbers import is_real_number


def valid_model_offset(item: dict, low: float, high: float) -> bool:
    if "heightOffset" not in item:
        return True
    value = item["heightOffset"]
    if "height" in item:
        return False
    return is_real_number(value) and low <= float(value) <= high


def validate_marker_height(item: Any, *, low: float, high: float, path: str = "标记") -> None:
    if not isinstance(item, dict):
        return
    if "followFloor" in item and not isinstance(item["followFloor"], bool):
        raise HTTPException(422, f"{path} 的跟随地面开关无效。")
    if "heightOffset" in item and not valid_model_offset(item, low, high):
        raise HTTPException(422, f"{path} 的高度偏移无效。")
    if "height" in item and "heightOffset" in item:
        raise HTTPException(422, f"{path} 不能同时指定高度与高度偏移。")
