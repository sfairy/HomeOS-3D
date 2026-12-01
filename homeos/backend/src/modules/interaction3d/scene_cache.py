"""3D 场景缓存的作用域键（上游 `modules/interaction3d/scene_cache.py` 的对应物）。

## 只保留一件事，以及为什么

上游把「场景同步键」和「场景文件读取」也放在这个模块。本项目的对应实现是：

- **同步键**：``stage_delivery.current_scene_entry`` 直接对整份 ``scene`` 做 sha256，
  作为 ``/current`` 的 ETag（内容哈希是同步键的超集，不再需要第二个键）；
- **场景文件读取**：``modules/interaction3d/scene_io`` 负责（它还要做归档/兼容处理）。

所以这里**不**重复实现那两件，只保留「浏览器侧场景/几何准备缓存的作用域」——
它此前内联在 ``stage_delivery`` 里，被 ``api.py`` 与模板场景模块共用，抽出来是为了
让「作用域口径」只有一处定义。

刻意不做的事：再导出一个 ``scene_sync_key`` / ``read_scene_file`` 只会变成零引用的死代码，
而两套「同一件事的不同实现」正是本项目一直在清理的东西。
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

#: 浏览器侧场景准备缓存的作用域版本。改「作用域的组成」才需要动它。
SCOPE_VERSION = "i3d-scene-cache-v1"


def scene_cache_scope(light_scope: str, viewer: Any, project_id: str) -> str:
    """浏览器侧场景/几何准备缓存的作用域。

    有 HA 连接时与灯光历史作用域相同（缓存键不变）；HA 未连接时灯光历史作用域为空，
    但几何准备与 HA 无关，按「用户 + 项目」退回一个稳定值，避免每次打开都整场景冷构建。
    """
    if light_scope:
        return light_scope
    principal = getattr(viewer, "user", None)
    if not project_id or principal is None or not principal.id:
        return ""
    identity = [SCOPE_VERSION, "user", principal.id, project_id]
    return hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode("utf-8")).hexdigest()


__all__ = ["SCOPE_VERSION", "scene_cache_scope"]
