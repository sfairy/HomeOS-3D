"""口令哈希薄转发（实现与公开名统一在 ``shared_py.security.passwords``）。

调用点继续 ``from ...platform.security.passwords import ...``，不再在两侧后端
重复维护 import 清单。
"""

from __future__ import annotations

from shared_py.security.passwords import *  # noqa: F403
from shared_py.security.passwords import __all__

__all__ = list(__all__)