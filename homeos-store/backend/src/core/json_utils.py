"""JSON 列解析的共享小工具（无业务依赖，供 core.serializers 与 payments.channels 共用）。"""

from __future__ import annotations

import json


def json_array(raw: object) -> list:
    """把库里的 JSON 数组字符串解析成 list；空值/非法 JSON/非数组都当空。"""
    if not isinstance(raw, str) or not raw.strip():
        return []
    try:
        value = json.loads(raw)
    except (ValueError, TypeError):
        return []
    return value if isinstance(value, list) else []
