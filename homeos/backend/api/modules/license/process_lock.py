"""每个数据目录只允许一个运行中的服务 / 凭证写入者（跨平台）。"""
from __future__ import annotations

import os
import sys
from pathlib import Path

if sys.platform == 'win32':  # pragma: no cover - Windows 分支
    import msvcrt

    def _lock(fd: int) -> None:
        # LK_NBLCK = 3 是非阻塞独占锁；锁第一个字节即可互斥
        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)

    def _unlock(fd: int) -> None:
        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
else:  # macOS / Linux
    import fcntl

    def _lock(fd: int) -> None:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def _unlock(fd: int) -> None:
        fcntl.flock(fd, fcntl.LOCK_UN)


class LicenseProcessLock:

    def __init__(self, directory: Path) -> None:
        self.path = directory / '.license-process.lock'
        self.fd: int | None = None

    def acquire(self) -> None:
        if self.fd is not None:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR, 0o600)
        try:
            _lock(fd)
            self.fd = fd
        except BaseException:
            os.close(fd)
            raise RuntimeError(
                '同一数据目录已有 HomeOS 进程运行，请通过现有服务管理器重启，勿重复启动。'
            ) from None

    def release(self) -> None:
        if self.fd is not None:
            fd = self.fd
            self.fd = None
            try:
                _unlock(fd)
            finally:
                os.close(fd)
