"""草稿引用索引回填的提取器注册点。

迁移 19 位于 platform 层，不能反向 import domains；而引用提取规则（场景/素材/绑定身份）
由 ``domains.studio3d.draft_refs`` 维护。组合根在调用 ``prepare_schema`` 前把提取器注册进来，
迁移只负责建表 / 回填，不复制一份领域规则。
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

DraftRefExtractor = Callable[
    [dict[str, Any]],
    tuple[set[str], set[str], set[tuple[str, str, str, str]]],
]

_extractor: DraftRefExtractor | None = None


def register_draft_ref_extractor(extractor: DraftRefExtractor) -> None:
    """注册/替换草稿引用提取器（幂等）。"""
    global _extractor
    _extractor = extractor


def get_draft_ref_extractor() -> DraftRefExtractor | None:
    """取当前已注册的提取器；未注册返回 ``None``（迁移跳过回填且不写完成标记）。"""
    return _extractor
