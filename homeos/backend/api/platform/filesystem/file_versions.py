"""文件身份：不靠路径字符串判断「是不是同一份文件」(上游 `file_versions.py`)。

## 为什么需要

``data_dir`` 会被备份/恢复、升级脚本、容器挂载反复搬动。同一个路径在不同时刻可能是：

- 同一份文件（内容没变）→ 缓存应当命中；
- 被整体替换的新文件（路径相同、inode 变了）→ 缓存必须失效；
- 硬链接 / 同一 inode 的另一个路径 → 应当视为同一份。

只看 ``mtime`` 会漏掉「同一秒内被重写」，只看路径会漏掉「换了一份文件」。
``st_dev + st_ino`` 认身份、``st_size + st_mtime_ns`` 认版本，两者合起来足够且很便宜
（一次 ``stat``，无需读内容）。

与上游的差别只有一处：这里额外接受 ``Path``，内部再 ``stat``，调用方少写一行。
"""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
from typing import Any

#: 身份 + 版本的固定字段顺序。任何缓存键都按这个顺序拼，避免「同一份文件两种键」。
IDENTITY_FIELDS = ("st_dev", "st_ino", "st_size", "st_mtime_ns")

#: 读摘要时的块大小（1 MiB：比默认 64 KiB 少 16 倍 syscall，又不至于占太多内存）。
_DIGEST_CHUNK = 1024 * 1024


def file_identity(stat_result: Any) -> tuple[int, int, int, int]:
    """``os.stat`` 结果 → 不可变的文件身份元组。

    不读内容、不解码、不跟随语义：调用方把它当缓存键的一部分即可。
    """
    return (
        int(stat_result.st_dev),
        int(stat_result.st_ino),
        int(stat_result.st_size),
        int(stat_result.st_mtime_ns),
    )


def path_identity(path: str | os.PathLike[str]) -> tuple[int, int, int, int] | None:
    """``path`` 的身份；不存在或无权限时返回 ``None``（不抛错，便于缓存降级）。"""
    try:
        return file_identity(os.stat(path))
    except OSError:
        return None


def file_digest(path: str | os.PathLike[str]) -> str | None:
    """内容摘要（sha256 十六进制）；读不到返回 ``None``。

    只在「必须确认内容一致」的场合用（例如校验备份包清单）。日常缓存键请用
    :func:`file_identity` —— 算摘要要把整份文件读一遍，几十 MB 的模型文件不值得。
    """
    digest = hashlib.sha256()
    try:
        with Path(path).open("rb") as handle:
            for chunk in iter(lambda: handle.read(_DIGEST_CHUNK), b""):
                digest.update(chunk)
    except OSError:
        return None
    return digest.hexdigest()


__all__ = ["IDENTITY_FIELDS", "file_digest", "file_identity", "path_identity"]
