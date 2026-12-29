"""HA 媒体音箱广播子系统：配置持久化、目标解析、播报与恢复、管理路由。"""

from __future__ import annotations

from .config_store import (
    BroadcastConfigError,
    BroadcastConfigStore,
    broadcast_config_path,
    clamp_volume,
    normalize_origin,
)
from .router import router
from .service import (
    DEFAULT_TEST_TEXT,
    HaMediaAnnounceService,
    is_music_assistant_entity,
    is_private_ipv4,
)
from .target_resolver import resolve_targets

__all__ = [
    "DEFAULT_TEST_TEXT",
    "BroadcastConfigError",
    "BroadcastConfigStore",
    "HaMediaAnnounceService",
    "broadcast_config_path",
    "clamp_volume",
    "is_music_assistant_entity",
    "is_private_ipv4",
    "normalize_origin",
    "resolve_targets",
    "router",
]
