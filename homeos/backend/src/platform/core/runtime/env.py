"""进程环境变量映射解析（显式注入优先，否则 ``os.environ``）。"""

from __future__ import annotations

import os
from collections.abc import Mapping

__all__ = ["resolve_env"]


def resolve_env(env: Mapping[str, str] | None) -> Mapping[str, str]:
    return env if env is not None else os.environ
