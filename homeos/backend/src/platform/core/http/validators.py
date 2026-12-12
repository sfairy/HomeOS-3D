"""Pydantic ``BeforeValidator`` 的校验器工厂。

这些工厂产出的是「校验函数」，供 ``Annotated[T, BeforeValidator(factory(...))]`` 使用。
抽出来的原因：同一套「可空字符串 / 字符串数组 / 任意数组」判定在 ``api/voice``、
``api/entities``、``api/system/lifestyle`` 里逐字复制过三遍，文案却按字段不同 ——
所以把**判定**收在这里、**文案**仍由调用方传入。

文案必须由调用方给的理由：同一判定在不同端点要说不同的话（``"audio 须为字符串"``
vs ``"format 须为字符串"``），前端直接展示 ``detail``，把文案写成通用的
「值类型错误」等于让用户看不懂是哪个字段。
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any


def string_value(message: str) -> Callable[[Any], Any]:
    """可空字符串：``None`` 放行，非字符串以 ``message`` 报错。"""

    def check(value: Any) -> Any:
        if value is None or isinstance(value, str):
            return value
        raise ValueError(message)

    return check


def string_list(array_message: str, item_message: str) -> Callable[[Any], Any]:
    """可空字符串数组：区分「不是数组」与「元素不是字符串」两条文案。"""

    def check(value: Any) -> Any:
        if value is None:
            return value
        if not isinstance(value, list):
            raise ValueError(array_message)
        if any(not isinstance(item, str) for item in value):
            raise ValueError(item_message)
        return value

    return check


def any_list(array_message: str) -> Callable[[Any], Any]:
    """可空数组（元素由子 DTO 自行校验，这里只管「是不是数组」）。"""

    def check(value: Any) -> Any:
        if value is None:
            return value
        if not isinstance(value, list):
            raise ValueError(array_message)
        return value

    return check


__all__ = ["any_list", "string_list", "string_value"]
