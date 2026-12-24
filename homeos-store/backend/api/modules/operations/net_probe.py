"""门面 re-export：实现已下沉 ``platform/runtime/net_probe.py``（叶子层）。

保留本模块路径是为了让既有调用方零改动；新代码请直接用 runtime 层的真源。
"""

from __future__ import annotations

from ...platform.runtime.net_probe import (
    DEFAULT_TIMEOUT_SECONDS,
    LEVEL_FAIL,
    LEVEL_PASS,
    LEVEL_SKIP,
    LEVEL_WARN,
    PASSING_LEVELS,
    check_result,
    host_from_url,
    is_private_host,
    probe_http,
    probe_tls,
    resolve_host,
)

__all__ = [
    "DEFAULT_TIMEOUT_SECONDS",
    "LEVEL_FAIL",
    "LEVEL_PASS",
    "LEVEL_SKIP",
    "LEVEL_WARN",
    "PASSING_LEVELS",
    "check_result",
    "host_from_url",
    "is_private_host",
    "probe_http",
    "probe_tls",
    "resolve_host",
]