"""业务备份会话协调器（票据、限流、维护标记与启动期清理）。"""
from __future__ import annotations

import asyncio
import json
import logging
import shutil
import time
from pathlib import Path
from typing import Any
from uuid import uuid4

from .backup_format import RECOVERY_JOURNAL, ROLLBACK_KEEP, _recovery_root
from .restore import recover_interrupted_restore
from ...platform.runtime.async_work import durable_work
from ...platform.security.login_limiter import LoginAttemptLimiter

logger = logging.getLogger("homeos.backup.business")

class BackupCoordinator:
    """业务备份会话协调器：票据、限流、维护标记与启动期清理。"""

    def __init__(self, app: Any) -> None:
        self.app = app
        self.jobs: dict[str, dict[str, Any]] = {}
        self.recovery_required = False
        self.maintenance = False
        self._lock = asyncio.Lock()
        self.backup_password_limiter = LoginAttemptLimiter(max_failures=5, window_seconds=300, block_seconds=600)

    async def run_exclusive(self, function: Any, *args: Any, **kwargs: Any) -> Any:
        """串行执行备份 / 恢复类作业（本进程内的唯一串行点）。

        备份与恢复读写的都是同一份数据库与数据目录：定时备份若与手动恢复并发，备份可能
        采到「数据库已换、数据文件只挪了一半」的中间态，产出一个自相矛盾、事后无法恢复
        的包；反过来备份期间恢复也会读到正在写入的产物。``_lock`` 过去只被创建、从未被
        使用，这里把它用起来。作业本身在 worker 线程里跑，别卡住事件循环。
        """
        async with self._lock:
            return await durable_work(function, *args, **kwargs)

    async def wait_idle(self) -> None:
        """等待正在执行的备份/恢复作业结束（停机释放数据库前用）。"""
        async with self._lock:
            return

    def cleanup_startup(self) -> None:
        settings = self.app.state.settings
        work = settings.data_dir / "backup-work"
        if work.is_dir():
            shutil.rmtree(work, ignore_errors=True)
        if recover_interrupted_restore(settings):
            self.recovery_required = True
        self.prune_rollbacks()

    def workspace(self) -> Path:
        root = self.app.state.settings.data_dir / "backup-work" / uuid4().hex
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        return root

    def cleanup_job(self, directory: Path | None) -> None:
        if directory is None:
            return
        shutil.rmtree(directory, ignore_errors=True)

    def expire_jobs(self) -> None:
        now = time.time()
        expired = [ticket for ticket, job in self.jobs.items() if job["expiresAt"] <= now]
        for ticket in expired:
            job = self.jobs.pop(ticket, None)
            if job:
                self.cleanup_job(job.get("directory"))

    async def cleanup_job_async(self, directory: Path | None) -> None:
        """``cleanup_job`` 的异步版本：目录删除放进 worker 线程，不阻塞事件循环。"""
        if directory is not None:
            await asyncio.to_thread(self.cleanup_job, directory)

    async def expire_jobs_async(self) -> None:
        """``expire_jobs`` 的异步版本：票据在事件循环里出队，磁盘删除进 worker 线程。

        出队必须留在事件循环线程（``jobs`` 由多个请求协程共享，遍历中插入会让
        ``dict.items()`` 抛 "dictionary changed size during iteration"）；只有
        ``rmtree`` 这种纯文件系统动作才值得跨线程。
        """
        now = time.time()
        expired = [ticket for ticket, job in list(self.jobs.items()) if job["expiresAt"] <= now]
        if not expired:
            return
        directories: list[Path | None] = []
        for ticket in expired:
            job = self.jobs.pop(ticket, None)
            if job:
                directories.append(job.get("directory"))
        await asyncio.to_thread(self._remove_directories, directories)

    @staticmethod
    def _remove_directories(directories: list[Path | None]) -> None:
        for directory in directories:
            if directory is not None:
                shutil.rmtree(directory, ignore_errors=True)

    def prune_rollbacks(self, keep: int = ROLLBACK_KEEP) -> None:
        """只保留最近若干个**已完成**的还原回退副本，避免磁盘无限增长。

        判据必须是 journal 里的 ``phase == "done"``：只要目录存在就等于「已完成」的话，
        一次回滚失败（例如 os.replace 因权限/ENOSPC 失败）留下的目录会在下一行被删掉，
        而它正是还原前数据库快照的唯一副本 —— 那之后备份接口只会一直 503，材料却没了。
        """
        recovery = _recovery_root(self.app.state.settings)
        if not recovery.is_dir():
            return
        finished = []
        for path in recovery.iterdir():
            if not path.is_dir():
                continue
            journal_path = path / RECOVERY_JOURNAL
            if not journal_path.is_file():
                shutil.rmtree(path, ignore_errors=True)
                continue
            try:
                journal = json.loads(journal_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):  # fmt: skip
                logger.warning("还原回退目录的 journal 无法解析，已保留：%s", path.name)
                continue
            if not isinstance(journal, dict) or journal.get("phase") != "done":
                logger.warning("保留未完成的还原回退目录（尚未回滚）：%s", path.name)
                continue
            finished.append(path)
        finished.sort(key=lambda path: path.stat().st_mtime, reverse=True)
        for stale in finished[max(0, keep) :]:
            shutil.rmtree(stale, ignore_errors=True)

    async def prune_rollbacks_async(self, keep: int = ROLLBACK_KEEP) -> None:
        """``prune_rollbacks`` 的异步版本：目录扫描 + rmtree 放进 worker 线程。"""
        await asyncio.to_thread(self.prune_rollbacks, keep)

