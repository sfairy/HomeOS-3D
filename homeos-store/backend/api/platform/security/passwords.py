"""口令哈希薄转发（实现与公开名统一在 ``shared_py.security.passwords``）。

调用点继续 ``from ...platform.security.passwords import ...``，不再在两侧后端
重复维护 import 清单。``PBKDF2_ITERATIONS`` 由 shared_py 侧 ``__getattr__`` 兼容层
延迟提供，无需在此重复导出。
"""

from __future__ import annotations

from shared_py.security.passwords import *  # noqa: F403
from shared_py.security.passwords import __all__ as _SHARED_ALL

#: 与 homeos/backend 同名转发件保持同一惯例：把共享清单固化成本模块的 list。
__all__ = list(_SHARED_ALL)