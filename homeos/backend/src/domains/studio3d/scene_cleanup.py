"""场景文件租约清理：只在确认无持久归属且无编辑租约时回收不可变场景快照。

对应上游 ``scene_cleanup.py``：编辑器新建场景前 ``retain_scene()`` 写一个租约标记
``.lease-<sceneId>``；保存/删除后 ``prune_after_edit()`` 在素材目录写锁内清理。
被项目草稿、当前户型草稿引用，或仍处于租约窗口内的场景绝不删除。
"""

from __future__ import annotations

import json
import logging
import re
import sqlite3
import time
from pathlib import Path

logger = logging.getLogger("homeos.studio3d.scene_cleanup")

#: 新建场景后等待编辑器保存的缓冲时间（秒）。
SCENE_BUFFER_SECONDS = 600
#: 编辑会话租约（秒）。
EDITOR_LEASE_SECONDS = 86400
#: 场景目录内背景图副本：``<sceneId>-<assetId>.<ext>``。
BACKGROUND = re.compile(r"([0-9a-f]{32})-[0-9a-f]{32}\.(?:png|jpe?g|webp|svg|gif)", re.IGNORECASE)
#: 场景标识 / 背景图前缀。
SCENE_ID = re.compile(r"^[0-9a-f]{32}$")


def _scene_directory(settings) -> Path:
    path = Path(settings.data_dir) / "modules" / "interaction3d" / "scenes"
    if path.is_symlink():
        raise ValueError("户型快照目录不能是符号链接。")
    return path


def retain_scene(settings, scene_id: str) -> None:
    """在编辑器新建场景前登记租约，避免清理器把尚未保存进草稿的场景当垃圾删掉。"""
    if not isinstance(scene_id, str) or not SCENE_ID.fullmatch(scene_id):
        return
    directory = _scene_directory(settings)
    if (directory / f"{scene_id}.json").is_file():
        return
    try:
        directory.mkdir(parents=True, exist_ok=True)
    except OSError:
        return
    marker = directory / f".lease-{scene_id}"
    if marker.is_symlink():
        raise ValueError("户型快照租期路径无效。")
    try:
        marker.touch(mode=0o600)
    except OSError:
        logger.debug("写入户型场景租约失败：%s", marker, exc_info=True)


def _collect_scene_ids(value, out: set[str], depth: int = 0) -> None:
    if depth > 64:
        return
    if isinstance(value, dict):
        for key, item in value.items():
            if key == "sceneId" and isinstance(item, str) and item:
                out.add(item.removeprefix("user:"))
                continue
            _collect_scene_ids(item, out, depth + 1)
    elif isinstance(value, list):
        for item in value:
            _collect_scene_ids(item, out, depth + 1)


def collect_referenced_scene_ids(database) -> set[str] | None:
    """仍被任何项目草稿或当前户型草稿引用的场景标识；读取失败返回 ``None``。"""
    referenced: set[str] = set()
    try:
        from sqlalchemy import select

        from .projects.schema import ProjectDraft

        for document_json in database.execute(select(ProjectDraft.document_json)).scalars().all():
            if isinstance(document_json, str):
                _collect_scene_ids(json.loads(document_json), referenced)
    except (sqlite3.Error, ValueError, TypeError) as error:
        logger.warning("读取项目草稿失败，无法判定场景引用：%s", error)
        return None
    try:
        from . import draft_repository

        snapshot = draft_repository.read_snapshot(database)
        if snapshot is not None:
            _collect_scene_ids({"scene": snapshot.scene}, referenced)
    except Exception:
        logger.warning("读取当前户型草稿失败，无法判定场景引用", exc_info=True)
        return None
    return referenced


def _leased(directory: Path, scene_id: str, now: float) -> bool:
    marker = directory / f".lease-{scene_id}"
    if marker.is_symlink():
        raise ValueError("户型快照租期路径无效。")
    if not marker.is_file():
        return False
    try:
        age = now - marker.stat().st_mtime
    except OSError:
        return True
    if age > SCENE_BUFFER_SECONDS:
        # 进入正式租约窗口：从「新建缓冲」延长到编辑会话租约。
        try:
            marker.touch(mode=0o600)
        except OSError:
            pass
        return age <= EDITOR_LEASE_SECONDS
    return True


def prune_scene_snapshots(settings, *, now: float | None = None, database=None, keep: int | None = None) -> list[str]:
    """清理无引用、无租约的旧场景快照及其背景图副本；返回删除的场景标识。"""
    directory = _scene_directory(settings)
    if not directory.is_dir():
        return []
    current = time.time() if now is None else now
    referenced = collect_referenced_scene_ids(database) if database is not None else set()
    if referenced is None:
        return []
    snapshots = sorted(
        (
            entry
            for entry in directory.glob("*.json")
            if entry.is_file() and SCENE_ID.fullmatch(entry.stem)
        ),
        key=lambda entry: entry.stat().st_mtime_ns,
            reverse=True,
    )
    removed: list[str] = []
    for path in snapshots:
        scene_id = path.stem
        if scene_id in referenced:
            continue
        try:
            if _leased(directory, scene_id, current):
                continue
            path.unlink(missing_ok=True)
            for background in directory.iterdir():
                match = BACKGROUND.fullmatch(background.name)
                if match and match.group(1) == scene_id and not background.is_symlink():
                    background.unlink(missing_ok=True)
            removed.append(scene_id)
        except OSError:
            logger.warning("清理户型场景快照失败：%s", path, exc_info=True)
    # 清理租约过期的标记（只清理没有对应快照且超过编辑租约的）。
    for marker in directory.glob(".lease-*"):
        if not marker.is_file() or marker.is_symlink():
            continue
        scene_id = marker.name.removeprefix(".lease-")
        if not SCENE_ID.fullmatch(scene_id) or (directory / f"{scene_id}.json").is_file():
            continue
        try:
            if current - marker.stat().st_mtime > EDITOR_LEASE_SECONDS:
                marker.unlink(missing_ok=True)
        except OSError:
            continue
    return removed


def prune_after_edit(app) -> list[str]:
    """保存/删除户型后的回收入口：持有素材目录写锁，失败只记日志不打断保存。"""
    catalog = getattr(app.state, "asset_catalog", None)
    lock = catalog.mutation_lock if catalog is not None and hasattr(catalog, "mutation_lock") else None
    try:
        if lock is not None:
            with lock:
                return prune_scene_snapshots(
                    app.state.settings, database=getattr(app.state, "database_session", None)
                )
        return prune_scene_snapshots(app.state.settings)
    except (OSError, ValueError, sqlite3.Error) as error:
        log = getattr(app.state, "global_log", None)
        if log is not None:
            log.append("warning", "系统后台", "文件", "未能核对户型快照回收", details=str(error))
        return []
