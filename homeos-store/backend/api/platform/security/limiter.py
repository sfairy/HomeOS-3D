"""进程内滑动窗口限流（真源见 shared_python.http.rate_limit）。

薄转发层，保留 from ..security.limiter import SlidingWindowLimiter 这个既有导入路径；
实现必须与主应用共用一份（限流器是安全组件，两份副本会分叉）。
"""
from __future__ import annotations

from shared_python.http.rate_limit import SlidingWindowLimiter

__all__ = ["SlidingWindowLimiter"]
