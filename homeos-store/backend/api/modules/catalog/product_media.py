"""商品图片的事务后磁盘队列。

上传 / 删除商品图片时，数据库事务与磁盘文件必须保持一致：

- 上传先写临时文件，事务提交后再原子替换目标文件；
- 删除先登记目标路径，事务提交后再真正 unlink；
- 事务回滚时丢弃队列并清理临时文件。

队列挂在 ``Session.info`` 上，监听器在应用装配阶段通过
:func:`register_product_media_listeners` 显式注册一次（不在路由模块 import 时产生全局副作用）。
提交后的文件 IO 交给后台线程执行，失败只记日志，绝不把异常抛回请求提交路径。
"""

from __future__ import annotations

import logging
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from sqlalchemy import event
from sqlalchemy.orm import Session

logger = logging.getLogger("api.commerce.product_media")

#: 「事务提交后再删」的磁盘路径队列（``session.info`` 键）。
_PENDING_DELETES_KEY = "product_images_pending_delete"
#: 上传图片的「提交后再原子发布」队列：``(临时文件, 目标文件, 过期旧文件)``。
_PENDING_PUBLISH_KEY = "product_images_pending_publish"

#: 单 worker 串行执行，保证同一进程内针对同一路径的发布 / 删除按提交顺序落盘。
_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="store-product-media")
_registered = False


def queue_delete_after_commit(session: Session, target: Path) -> None:
    """把磁盘删除推迟到事务提交之后。

    先删后写的顺序在 DB 侧失败时不可回滚：文件已经没了，行还指着旧路径，
    商品图变成 404 —— 而事务回滚恰好是「什么都没发生」的语义。
    """
    session.info.setdefault(_PENDING_DELETES_KEY, []).append(target)


def queue_publish_after_commit(
    session: Session, tmp: Path, target: Path, stale: Path | None
) -> None:
    """登记一次上传后的原子发布：提交后 ``tmp -> target``，并清理被替换的旧图。"""
    session.info.setdefault(_PENDING_PUBLISH_KEY, []).append((tmp, target, stale))


def _apply_publish(entries: list[tuple[Path, Path, Path | None]]) -> None:
    for tmp, target, stale in entries:
        try:
            os.replace(tmp, target)
        except Exception as exc:  # pragma: no cover - 磁盘异常分支
            logger.warning("发布商品图片文件失败 %s：%s", target, exc)
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass
            continue
        if stale is not None and stale != target:
            try:
                stale.unlink(missing_ok=True)
            except OSError as exc:
                logger.warning("清理旧商品图片失败 %s：%s", stale, exc)


def _apply_deletes(targets: list[Path]) -> None:
    for target in targets:
        try:
            target.unlink(missing_ok=True)
        except Exception as exc:  # pragma: no cover - 磁盘异常分支
            # 提交后再失败只能记日志：DB 已经是新状态，留下孤儿文件比让接口报错好。
            logger.warning("清理商品图片文件失败 %s：%s", target, exc)


def _apply_pending(
    publish: list[tuple[Path, Path, Path | None]], deletes: list[Path]
) -> None:
    try:
        _apply_publish(publish)
        _apply_deletes(deletes)
    except Exception:  # pragma: no cover - 后台线程兜底，避免任务异常静默丢失
        logger.exception("处理商品图片提交后队列失败")


def _schedule(publish: list[tuple[Path, Path, Path | None]], deletes: list[Path]) -> None:
    if not publish and not deletes:
        return
    try:
        _EXECUTOR.submit(_apply_pending, publish, deletes)
    except Exception:
        # 进程退出阶段线程池可能已关闭：退回同步执行，保证不丢清理。
        logger.exception("提交商品图片后台任务失败，退回同步处理")
        _apply_pending(publish, deletes)


def _flush_pending_image_changes(session: Session) -> None:
    publish = session.info.pop(_PENDING_PUBLISH_KEY, [])
    deletes = session.info.pop(_PENDING_DELETES_KEY, [])
    try:
        _schedule(publish, deletes)
    except Exception:  # pragma: no cover - 监听器绝不向提交路径抛异常
        logger.exception("调度商品图片提交后任务失败")


def _drop_pending_image_changes(session: Session) -> None:
    session.info.pop(_PENDING_DELETES_KEY, None)
    for tmp, _target, _stale in session.info.pop(_PENDING_PUBLISH_KEY, []):
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass


def register_product_media_listeners() -> None:
    """在应用启动装配阶段显式注册一次全局 Session 监听器（幂等）。"""
    global _registered
    if _registered:
        return
    event.listen(Session, "after_commit", _flush_pending_image_changes)
    event.listen(Session, "after_rollback", _drop_pending_image_changes)
    _registered = True


def drain_product_media_tasks(timeout: float | None = None) -> None:
    """等待已排队的商品图片磁盘任务完成（自检 / 关停时使用）。"""
    future = _EXECUTOR.submit(lambda: None)
    future.result(timeout=timeout)
