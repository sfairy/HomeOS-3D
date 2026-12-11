"""账号资料域：头像校验等纯函数（无路由、无外部依赖）。"""

from __future__ import annotations

from .avatar_image import AVATAR_PREFIX, AVATAR_SIDE, MAX_ENCODED_LENGTH, is_avatar_image

__all__ = ["AVATAR_PREFIX", "AVATAR_SIDE", "MAX_ENCODED_LENGTH", "is_avatar_image"]
