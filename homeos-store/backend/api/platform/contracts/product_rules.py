"""商品契约纯判定的唯一真源（下单、序列化、后台校验共用一份）。

叶子模块：只依赖类型协议，不得 import 任何业务模块；
``modules.catalog`` 保留门面 re-export，调用方 import 路径不变。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

#: 天然属于增量包的商品类型（模块包 / UI 方案包）。
ADDON_PRODUCT_TYPES = frozenset({"module", "template"})


def is_addon_product(product: Any) -> bool:
    """商品是否需要依附已有主授权（增量包）。

    唯一真源：``productType in {module, template}`` 或显式 ``requires_license``。
    """
    if product is None:
        return False
    if isinstance(product, Mapping):
        product_type = str(product.get("product_type") or product.get("productType") or "")
        requires_license = bool(product.get("requires_license") or product.get("requiresLicense"))
    else:
        product_type = str(getattr(product, "product_type", "") or "")
        requires_license = bool(getattr(product, "requires_license", False))
    return product_type in ADDON_PRODUCT_TYPES or requires_license


__all__ = ["ADDON_PRODUCT_TYPES", "is_addon_product"]