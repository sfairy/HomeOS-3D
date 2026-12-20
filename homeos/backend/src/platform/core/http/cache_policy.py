"""HTTP 缓存头策略共享常量。"""

from __future__ import annotations

#: 内容寻址产物的长缓存头。``private`` 是因为这些资源受登录门禁保护，不允许共享代理缓存；``immutable`` 告诉浏览器连校验都不必发。
IMMUTABLE_PRIVATE_CACHE = "private, max-age=31536000, immutable"

__all__ = ["IMMUTABLE_PRIVATE_CACHE"]
