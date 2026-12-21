"""备份模块共享常量、基础助手与异常（被拆分后的各子模块共用）。"""
from __future__ import annotations

import hashlib
import logging
import os
from collections.abc import Callable
from pathlib import Path, PurePosixPath
from typing import Any
from zipfile import ZipFile

from .scope import (
    DB_NAME,
    DB_SIDECARS,
    MAX_EXPANDED,
    MAX_FILES,
)
from ...platform.http.upload_limits import MAX_BACKUP_ARCHIVE_BYTES

logger = logging.getLogger("homeos.backup.business")

MAGIC = b"HABACKUP\x01"
#: 归档本体上限（与 ``platform.core.upload_limits.MAX_BACKUP_ARCHIVE_BYTES`` 同源）：请求体门禁按同一数字放行 ``/backups/inspect``，否则这里连同它的报错文案都够不着。
MAX_ARCHIVE = MAX_BACKUP_ARCHIVE_BYTES
MAX_JSON = 128 * 1024 * 1024
JOB_TTL_SECONDS = 10 * 60

#: 写入 ``studio_interaction_sync.document_json`` 的恢复批次标记：文件型素材可能在恢复时回到旧 revision，前端据此识别「主题库已被还原」。
RESTORE_COMMIT_KEY = "_businessRestoreCommit"

MANIFEST_NAME = "manifest.json"
PAYLOAD_NAME = "payload.zip"

#: 数据目录内的回退工作区（一次还原一个子目录；已被备份排除，不进包）
RECOVERY_DIR = "backup-recovery"
RECOVERY_JOURNAL = "journal.json"
RECOVERY_ASIDE = "aside"
#: 保留多少个已完成还原的回退副本（供「还原后反悔」用；超出按时间清理）
ROLLBACK_KEEP = 1

PRODUCT = "HomeOS"
KIND = "homeos-full-backup"


def _recovery_root(settings: Any) -> Path:
    """还原回退副本根目录（``data_dir/backup-recovery``）。"""
    return settings.data_dir / RECOVERY_DIR


def _report_progress(progress: Callable[[str], None] | None, phase: str) -> None:
    if progress is not None:
        try:
            progress(phase)
        except Exception:
            logger.debug("备份阶段进度回调失败", exc_info=True)


def backup_busy_payload(state: str = "maintenance") -> dict[str, Any]:
    """备份维护/恢复未完成时的结构化 503 载荷（同时保留 detail 字符串）。"""
    if state == "recovery-required":
        reason = "上次业务恢复未完成，已阻止新的备份操作以保护当前数据。"
        message = "恢复回退尚未完成，请重启服务或联系管理员后再试备份操作。"
        hint = "请重启服务完成启动期检查，并在启动后核对业务数据；若仍无法恢复，保留日志中的请求编号与备份文件。"
        stage = "等待启动完成恢复"
        persistence = "业务恢复未提交"
    elif state == "startup-waiting":
        reason = "程序启动期的恢复检查尚未完成。"
        message = "正在等待启动完成恢复检查，请稍候再试。"
        hint = "等待启动完成后重试；若持续停在此状态，请查看全局日志中的备份阶段诊断。"
        stage = "等待启动完成恢复"
        persistence = "启动后核对"
    else:
        reason = "正在恢复业务数据，恢复完成前已暂停其他业务操作。"
        message = "正在恢复业务数据，请稍候…"
        hint = "请等待当前恢复任务完成；若长时间无变化，请查看全局日志中的备份阶段诊断，确认数据是否已提交。"
        stage = "等待业务恢复提交"
        persistence = "业务恢复进行中"
    return {
        "code": "BACKUP_BUSY",
        "message": message,
        "detail": message,
        "reason": reason,
        "hint": hint,
        "stage": stage,
        "persistenceState": persistence,
        "retryAfterSeconds": 5,
    }
FORMAT_VERSION = 2

#: 恢复时需要重新校验的 HA 显示精度字段（与 ``modules/home_assistant/ha/display_precision.py`` 同源口径）。
HA_PRECISION_FIELDS = frozenset({"display_precision", "suggested_display_precision"})
#: 恢复后需要做「单调递增」对齐的修订号表（避免展示端缓存命中旧修订）。
REVISION_KEYS: dict[str, str] = {
    "project_drafts": "project_id",
    "global_custom_popup_state": "id",
}
_INT64_MAX = 0x7FFFFFFFFFFFFFFF


class BackupError(RuntimeError):
    """业务备份/恢复可预期失败（密码错误、超限、版本不兼容等）。"""


def _now_iso() -> str:
    # 毫秒精度时间戳单点在 ``platform.core.runtime.clock``（本文件曾自带一份实现）。
    from ...platform.runtime.clock import iso_now_ms

    return iso_now_ms()


def _hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as reader:
        while True:
            chunk = reader.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _sync_directory(directory: Path) -> None:
    try:
        descriptor = os.open(str(directory), os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(descriptor)
    except OSError:
        pass
    finally:
        os.close(descriptor)


def _remove_sidecars(database_path: Path) -> None:
    for suffix in DB_SIDECARS:
        Path(f"{database_path}{suffix}").unlink(missing_ok=True)


def _safe_relative(name: str) -> str | None:
    """校验 zip 内条目名为安全的相对 posix 路径（拒绝绝对路径 / 反斜杠 / ``..``）。"""
    if not isinstance(name, str) or not name or "\\" in name or "\x00" in name:
        return None
    path = PurePosixPath(name)
    if path.is_absolute() or path.as_posix() != name:
        return None
    if any(part in {"", ".", ".."} for part in path.parts):
        return None
    return name


def _resolved(path: Any) -> Path | None:
    if path is None:
        return None
    try:
        return Path(path).resolve()
    except OSError:
        return None


def _backups_prefix_in_data_dir(settings: Any) -> str | None:
    """备份包目录落在 ``data_dir`` **内部**时，返回它在数据目录下的相对前缀；否则 ``None``。

    容器里 ``HOMEOS_BACKUPS_DIR=/data/backups`` 就在数据卷内，所以这个前缀通常非空 ——
    收集数据文件时必须排除它，否则新备份包会把所有旧备份包连同正在写入的自己一起装进去。
    """
    base = _resolved(getattr(settings, "data_dir", None))
    backups = _resolved(getattr(settings, "backups_dir", None))
    if base is None or backups is None:
        return None
    try:
        relative = backups.relative_to(base)
    except ValueError:
        return None
    prefix = relative.as_posix()
    return None if prefix in {"", "."} else prefix


def _overlaps_backups_dir(settings: Any, target: Path) -> bool:
    """``target`` 与备份包目录是否重叠（同一路径、或互为祖先/后代）。

    恢复数据文件时用它拦下归档里的备份目录条目：既不能让恢复把当前备份目录整块挪走
    （那正是恢复工作目录所在处），也不能用归档里的旧备份覆盖当前备份历史。
    """
    backups = _resolved(getattr(settings, "backups_dir", None))
    candidate = _resolved(target)
    if backups is None or candidate is None:
        return False
    return candidate == backups or candidate in backups.parents or backups in candidate.parents

def _copy_bounded(source: Any, destination: Any, *, limit: int, what: str) -> int:
    """按块把 zip 条目写到目标，**实际写出的字节数**超过 ``limit`` 即中止，返回总字节数。

    `ZipInfo.file_size` 是压缩包头里的自述值，可以撒谎；`shutil.copyfileobj` 又是无上限的，
    所以解包侧必须自己数一遍 —— 否则一个几十 KB 的 zip bomb 就能在恢复/预览时把磁盘写满。
    """
    total = 0
    while True:
        chunk = source.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > limit:
            raise BackupError(f"{what}展开后超过上限（{limit // (1024 * 1024)} MB），已中止。")
        destination.write(chunk)
    return total


def _extract_data_files(archive: ZipFile, extract_root: Path, allowed: set[str]) -> None:
    """把归档里的数据文件解到 ``extract_root``，并在此**重新**校验规模上限与清单成员。

    写入侧（``create_payload``）有 4 GB / 50000 文件的上限，但那只约束「我们自己造包时」；
    恢复入口接受外部上传的 zip，条目数与解压后体积都由上传方说了算，所以这里必须再数一遍。

    ``allowed`` 是清单里列出的数据文件集合：**只有**清单成员才允许落盘。只遍历归档条目
    而不比对清单，任何未列出的成员（例如 ``secrets/ha_credentials.key``）都能被原样写进
    数据目录，且没有任何大小 / 摘要校验。
    """
    total = 0
    count = 0
    for info in archive.infolist():
        name = info.filename
        if name.endswith("/") or name in {DB_NAME, MANIFEST_NAME}:
            continue
        if _safe_relative(name) is None:
            raise BackupError("备份含非法路径，已中止恢复。")
        if name not in allowed:
            raise BackupError(f"备份含清单未列出的文件，已中止恢复：{name}")
        count += 1
        if count > MAX_FILES:
            raise BackupError(f"备份条目数超过上限（{MAX_FILES} 个），已中止恢复。")
        target = extract_root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        with archive.open(info) as source, target.open("wb") as destination:
            total += _copy_bounded(source, destination, limit=MAX_EXPANDED - total, what="备份数据")
