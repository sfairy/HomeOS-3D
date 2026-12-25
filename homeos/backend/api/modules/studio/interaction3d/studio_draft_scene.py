"""交互侧读取「当前 3D 户型草稿」的唯一入口。

权威草稿只有 ``studio_drafts`` 单行表一处：数据库有行就是当前草稿；无行或损坏时返回
``None``，调用方按「没有草稿」处理（409/404），绝不猜。
"""

from __future__ import annotations

import logging
import threading

from ..studio3d import draft_repository

LOGGER = logging.getLogger(__name__)

#: ``(指纹, 草稿)``：控制链路每条命令都要校验绑定模型是否还在，整篇草稿 JSON 可达
#: 数 MB，每请求全量 SELECT + ``json.loads`` 是热路径浪费。单槽缓存，只保留当前版本。
_draft_cache: tuple[tuple[int, str, int], dict] | None = None
_draft_cache_lock = threading.Lock()


def read_current_studio_draft_fingerprint(database) -> tuple[int, str, int] | None:
    """当前草稿的廉价指纹；读取失败与「没有草稿」同样返回 ``None``。"""
    try:
        return draft_repository.read_fingerprint(database)
    except Exception:
        LOGGER.warning("读取 studio_drafts 指纹失败，按没有草稿处理", exc_info=True)
        return None


def read_current_studio_draft(database) -> dict | None:
    """返回 ``{revision, scene, updatedAt}``；不存在/损坏时返回 ``None``（并留警告）。

    按 ``(revision, updated_at, scene 长度)`` 指纹缓存解析结果：指纹一致时直接返回
    缓存；返回值共享，调用方不得修改。先读指纹、后按需读全量：写入竞态下最坏是缓存
    挂在略旧的指纹上，下一次指纹不符即重读，不会读到旧数据。
    """
    global _draft_cache
    fingerprint = read_current_studio_draft_fingerprint(database)
    with _draft_cache_lock:
        cached = _draft_cache
    if fingerprint is not None and cached is not None and cached[0] == fingerprint:
        return cached[1]
    try:
        snapshot = draft_repository.read_snapshot(database)
    except Exception:
        LOGGER.warning("读取 studio_drafts 失败，按没有草稿处理", exc_info=True)
        return None
    if snapshot is None:
        with _draft_cache_lock:
            _draft_cache = None
        return None
    payload = {
        "revision": snapshot.revision,
        "scene": snapshot.scene,
        "updatedAt": snapshot.updated_at,
    }
    if fingerprint is not None:
        with _draft_cache_lock:
            _draft_cache = (fingerprint, payload)
    return payload


def read_current_studio_draft_readonly(database) -> dict | None:
    """与 :func:`read_current_studio_draft` 同值、共享同一份指纹缓存；调用方不得修改。"""
    return read_current_studio_draft(database)
