"""门面 re-export：实现已下沉 ``platform/contracts/product_rules.py``（叶子层）。

保留本模块路径是为了让既有调用方零改动；新代码请直接用 contracts 层的真源。
"""

from __future__ import annotations

from ...platform.contracts.product_rules import ADDON_PRODUCT_TYPES, is_addon_product

__all__ = ["ADDON_PRODUCT_TYPES", "is_addon_product"]