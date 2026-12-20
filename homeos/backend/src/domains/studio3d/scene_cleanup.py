"""场景文件租约清理：只在确认无持久归属且无编辑租约时回收不可变场景快照。

对应上游 ``scene_cleanup.py``：编辑器新建场景前 ``retain_scene()`` 写一个租约标记
``.lease-<sceneId>``；保存/删除后 ``prune_after_edit()`` 在素材目录写锁内清理。
被项目草稿、当前户型草稿引用，或仍处于租约窗口 / 缓冲期内的场景绝不删除；
无法可靠判定引用（数据库缺失或读取失败）时 fail-closed，整轮跳过清理。
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from pathlib import Path

from sqlalchemy.exc import SQLAlchemyError

logger = logging.getLogger("homeos.studio3d.scene_cleanup")

#: 新建场景后等待编辑器保存的缓冲时间（秒）。
SCENE_BUFFER_SECONDS = 600
#: 无引用快照至少保留最近 N 份（与旧 interaction3d 清理器口径一致）。
SCENE_SNAPSHOT_KEEP = 5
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


#: 按 ``(引擎绑定 id, project_id)`` 缓存每份草稿的 ``revision -> sceneId 集合``。
#: 保存单个项目时只重新解析变化的那一份草稿，其余直接复用，避免每次清理扫描并解析全表 JSON。
_scene_ref_cache: dict[tuple[int, str], tuple[int, frozenset[str]]] = {}
_scene_ref_cache_lock = threading.Lock()


def _invalidate_scene_ref_cache(database=None) -> None:
    """清空场景引用索引缓存（测试 / 数据库切换时使用）。"""
    bind_id = None
    if database is not None:
        try:
            bind_id = id(database.get_bind())
        except Exception:
            bind_id = None
    with _scene_ref_cache_lock:
        if bind_id is None:
            _scene_ref_cache.clear()
        else:
            for key in [key for key in _scene_ref_cache if key[0] == bind_id]:
                _scene_ref_cache.pop(key, None)


def collect_referenced_scene_ids(database) -> set[str] | None:
    """仍被任何项目草稿或当前户型草稿引用的场景标识；读取失败返回 ``None``。"""
    if database is None:
        logger.warning("场景清理缺少数据库会话，无法判定引用（fail-closed）")
        return None
    referenced: set[str] = set()
    try:
        from sqlalchemy import select

        from .projects.schema import ProjectDraft

        try:
            bind_id = id(database.get_bind())
        except Exception:
            bind_id = id(database)
        rows = database.execute(
            select(ProjectDraft.project_id, ProjectDraft.revision).order_by(ProjectDraft.project_id)
        ).all()
        seen_projects: set[str] = set()
        for project_id, revision in rows:
            project_id = str(project_id)
            seen_projects.add(project_id)
            cache_key = (bind_id, project_id)
            rev = int(revision or 0)
            with _scene_ref_cache_lock:
                cached = _scene_ref_cache.get(cache_key)
            if cached is not None and cached[0] == rev:
                referenced.update(cached[1])
                continue
            document_json = database.execute(
                select(ProjectDraft.document_json).where(ProjectDraft.project_id == project_id)
            ).scalar_one_or_none()
            if not isinstance(document_json, str):
                with _scene_ref_cache_lock:
                    _scene_ref_cache[cache_key] = (rev, frozenset())
                continue
            try:
                parsed = json.loads(document_json)
            except (ValueError, TypeError) as error:
                # 解析不了就无法确认是否引用了某个快照 —— fail-closed，整轮跳过清理。
                logger.warning("项目草稿 JSON 无法解析，跳过本次场景清理：%s", error)
                return None
            ids: set[str] = set()
            _collect_scene_ids(parsed, ids)
            frozen = frozenset(ids)
            with _scene_ref_cache_lock:
                _scene_ref_cache[cache_key] = (rev, frozen)
            referenced.update(frozen)
        with _scene_ref_cache_lock:
            for key in [key for key in _scene_ref_cache if key[0] == bind_id]:
                if key[1] not in seen_projects:
                    _scene_ref_cache.pop(key, None)
    except SQLAlchemyError as error:
        logger.warning("读取项目草稿失败，无法判定场景引用：%s", error)
        return None
    try:
        from . import draft_repository

        snapshot = draft_repository.read_snapshot(database)
        if snapshot is not None:
            _collect_scene_ids({"scene": snapshot.scene}, referenced)
    except (SQLAlchemyError, ValueError, TypeError) as error:
        logger.warning("读取当前户型草稿失败，无法判定场景引用：%s", error)
        return None
    except Exception as error:
        logger.warning("读取当前户型草稿失败，无法判定场景引用：%s", error)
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
    # 租约从建标时间起算：进入会话窗口后不能再次 touch，否则每次清理都会把过期时间往后推，无引用快照永远不会被回收。
    return age <= EDITOR_LEASE_SECONDS


def prune_scene_snapshots(
    settings,
    *,
    now: float | None = None,
    database=None,
    keep: int | None = None,
) -> list[str]:
    """清理无引用、无租约、超出缓冲期与保留份数的旧场景快照及其背景图副本。

    ``database`` 缺失或引用读取失败时 fail-closed 返回空列表，绝不按空引用集合误删。
    """
    directory = _scene_directory(settings)
    if not directory.is_dir():
        return []
    if database is None:
        logger.warning("场景清理缺少数据库引用来源，跳过本次清理")
        return []
    current = time.time() if now is None else now
    referenced = collect_referenced_scene_ids(database)
    if referenced is None:
        return []
    keep_count = SCENE_SNAPSHOT_KEEP if keep is None else max(0, int(keep))
    try:
        snapshots = sorted(
            (
                entry
                for entry in directory.glob("*.json")
                if entry.is_file() and SCENE_ID.fullmatch(entry.stem)
            ),
            key=lambda entry: entry.stat().st_mtime_ns,
            reverse=True,
        )
    except OSError:
        logger.warning("读取户型场景快照目录失败，跳过本次清理", exc_info=True)
        return []
    removed: list[str] = []
    for index, path in enumerate(snapshots):
        scene_id = path.stem
        if index < keep_count:
            continue
        if scene_id in referenced:
            continue
        try:
            # 缓冲期内的新快照可能尚未被任何草稿引用（编辑器还在保存链路中），不得清理。
            age = current - path.stat().st_mtime
            if age < SCENE_BUFFER_SECONDS:
                continue
            if _leased(directory, scene_id, current):
                continue
            path.unlink(missing_ok=True)
            for background in directory.iterdir():
                match = BACKGROUND.fullmatch(background.name)
                if match and match.group(1) == scene_id and not background.is_symlink():
                    background.unlink(missing_ok=True)
            removed.append(scene_id)
        except (OSError, ValueError):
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
    database_state = getattr(app.state, "database", None)
    session_factory = getattr(database_state, "session_factory", None)
    if session_factory is None:
        # fail-closed：拿不到数据库就跳过清理，而不是按「无引用」误删。
        logger.warning("app.state.database.session_factory 缺失，跳过户型场景清理")
        return []
    try:

        def _run() -> list[str]:
            with session_factory() as session:
                return prune_scene_snapshots(app.state.settings, database=session)

        if lock is not None:
            with lock:
                return _run()
        return _run()
    except (OSError, ValueError, SQLAlchemyError, RuntimeError) as error:
        log = getattr(app.state, "global_log", None)
        if log is not None:
            log.append("warning", "系统后台", "文件", "未能核对户型快照回收", details=str(error))
        return []
