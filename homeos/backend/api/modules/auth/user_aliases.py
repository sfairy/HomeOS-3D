"""成员称呼别名的解析与规范化（对齐上游 ``parseUserAliases`` / ``normalizeUserAliasesInput``）。

别名仅用于跨房传话的成员点名与成员管理展示，不参与通知收件人匹配。
"""

from __future__ import annotations

import json
from typing import Any

MAX_USER_ALIASES = 10
MAX_USER_ALIAS_LENGTH = 20


class UserAliasValidationError(ValueError):
    """别名输入校验失败（消息即对外文案）。"""


def parse_user_aliases(raw: Any) -> list[str]:
    """解析库里的 ``aliases`` 列：非 JSON/非数组/失败一律返回 ``[]``。"""
    if not raw:
        return []
    parsed: Any = raw
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError):  # fmt: skip
            return []
    if not isinstance(parsed, list):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in parsed:
        if not isinstance(item, str):
            continue
        text = item.strip()
        if text and text not in seen:
            seen.add(text)
            out.append(text)
    return out


def normalize_user_aliases_input(value: Any) -> str | None:
    """规范化写入的别名数组；空结果返回 ``None``（库中存 NULL）。

    校验失败抛 :class:`UserAliasValidationError`，消息沿用上游文案。
    """
    if value is None:
        return None
    if not isinstance(value, list):
        raise UserAliasValidationError("Invalid aliases")
    if len(value) > MAX_USER_ALIASES:
        raise UserAliasValidationError("At most 10 aliases allowed")
    unique: list[str] = []
    seen: set[str] = set()
    for item in value:
        if not isinstance(item, str):
            raise UserAliasValidationError("Invalid alias")
        text = item.strip()
        if not text:
            continue
        if len(text) > MAX_USER_ALIAS_LENGTH:
            raise UserAliasValidationError("Alias must be 1-20 characters")
        if text not in seen:
            seen.add(text)
            unique.append(text)
    if not unique:
        return None
    return json.dumps(unique, ensure_ascii=False)


__all__ = [
    "MAX_USER_ALIASES",
    "MAX_USER_ALIAS_LENGTH",
    "UserAliasValidationError",
    "normalize_user_aliases_input",
    "parse_user_aliases",
]
