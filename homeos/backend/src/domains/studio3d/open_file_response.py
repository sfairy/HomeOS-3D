"""已验证句柄的只读文件响应：拒绝符号链接、支持 Range、禁止共享缓存。

对齐上游 0.9.6 ``open_file_response.py``：文件句柄在返回响应前已按
``O_NOFOLLOW`` / ``O_DIRECTORY`` 逐级打开并确认是普通文件，后续读取直接复用
这个句柄，避免「检查后路径被换成符号链接」的竞态。
"""

from __future__ import annotations

import os
import stat
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from anyio import CancelScope, wrap_file
from fastapi import HTTPException
from starlette.responses import FileResponse


class OpenFileResponse(FileResponse):
    """复用已打开且校验过的文件句柄，同时保留 ``FileResponse`` 的 Range 处理。"""

    def __init__(
        self,
        path: str | os.PathLike[str],
        source: Any,
        stat_result: os.stat_result,
        *,
        media_type: str,
        cache_control: str,
    ) -> None:
        super().__init__(
            path,
            media_type=media_type,
            stat_result=stat_result,
            headers={"Cache-Control": cache_control},
        )
        self._source = source
        self._file = wrap_file(source)

    @asynccontextmanager
    async def _open_file(self):
        # 句柄已校验过，直接使用它而不是按路径重新打开。
        try:
            yield self._file
        finally:
            with CancelScope(shield=True):
                await self._file.aclose()

    async def _handle_simple(self, send, send_header_only: bool, send_pathsend: bool) -> None:
        # 忽略 ASGI pathsend 扩展：那会绕过已验证句柄按路径再读一次。
        await super()._handle_simple(send, send_header_only, False)

    async def __call__(self, scope, receive, send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            try:
                self._source.close()
            except Exception:
                pass


def _invalid_path(error: OSError | ValueError) -> FileNotFoundError:
    return FileNotFoundError(error)


def open_regular_file(path: Path, root: Path):
    """在存储根目录内逐级 ``O_NOFOLLOW`` 打开普通文件，返回二进制文件对象。"""
    path = Path(path)
    root = Path(root)
    try:
        relative = path.relative_to(root)
    except ValueError as error:
        raise FileNotFoundError(path) from error
    if not relative.parts or ".." in relative.parts:
        raise FileNotFoundError(path)

    directory_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    directory: int | None = None
    descriptor: int | None = None
    try:
        try:
            directory = os.open(root, directory_flags)
        except OSError as error:
            raise _invalid_path(error) from error
        for name in relative.parts[:-1]:
            try:
                child = os.open(name, directory_flags, dir_fd=directory)
            except OSError as error:
                raise _invalid_path(error) from error
            os.close(directory)
            directory = child
        try:
            descriptor = os.open(
                relative.name,
                os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0),
                dir_fd=directory,
            )
        except OSError as error:
            raise _invalid_path(error) from error
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode):
            raise FileNotFoundError(path)
        os.close(directory)
        directory = None
        result = os.fdopen(descriptor, "rb")
        descriptor = None
        return result
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
        if directory is not None:
            try:
                os.close(directory)
            except OSError:
                pass


def open_file_response(
    path: Path,
    media_type: str | None,
    cache_control: str,
    *,
    root: Path,
) -> OpenFileResponse:
    """打开 ``root`` 下的普通文件并返回带 Range 支持的文件响应。"""
    source = open_regular_file(path, root)
    try:
        stat_result = os.fstat(source.fileno())
        return OpenFileResponse(
            path,
            source,
            stat_result,
            media_type=media_type or "application/octet-stream",
            cache_control=cache_control,
        )
    except BaseException:
        source.close()
        raise


# ── 兼容本项目旧调用点 ──────────────────────────────────────────────
def open_verified_file(path: Path, *, media_type: str = "", filename: str | None = None):
    """兼容旧接口：不跟随符号链接打开普通文件，返回 ``(fd, size)``。"""
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(str(path), flags)
    except OSError as error:
        raise HTTPException(404, "文件不存在。") from error
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise HTTPException(404, "文件不存在。")
    except Exception:
        os.close(fd)
        raise
    return fd, info.st_size


def file_response(
    path: Path,
    *,
    media_type: str | None = None,
    filename: str | None = None,
    root: Path | None = None,
    cache_control: str = "private, no-store",
):
    """兼容旧接口：构造安全文件响应（默认 ``private, no-store``）。"""
    try:
        if root is None:
            # 无存储根时仅允许打开该文件本身，仍禁止最终路径为符号链接。
            root = Path(path).parent
            target = Path(path)
        else:
            target = Path(path)
        return open_file_response(target, media_type, cache_control, root=root)
    except (FileNotFoundError, OSError, ValueError) as error:
        if isinstance(error, HTTPException):
            raise
        raise HTTPException(404, "文件不存在。") from error
