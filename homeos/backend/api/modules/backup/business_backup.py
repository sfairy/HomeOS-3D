"""业务备份门面：对外公开创建/检查接口，并按职责 re-export 拆分后的子模块。"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import sqlite3
import tempfile
import zipfile
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from typing import Any
from uuid import uuid4
from zipfile import ZipFile

from .archive_crypto import _key, _stream_decrypt, decrypt_archive, encrypt_archive
from .backup_format import (
    _INT64_MAX,
    FORMAT_VERSION,
    HA_PRECISION_FIELDS,
    JOB_TTL_SECONDS,
    KIND,
    MAGIC,
    MANIFEST_NAME,
    MAX_ARCHIVE,
    MAX_JSON,
    PAYLOAD_NAME,
    PRODUCT,
    RECOVERY_ASIDE,
    RECOVERY_DIR,
    RECOVERY_JOURNAL,
    RESTORE_COMMIT_KEY,
    REVISION_KEYS,
    ROLLBACK_KEEP,
    BackupError,
    _backups_prefix_in_data_dir,
    _copy_bounded,
    _extract_data_files,
    _hash,
    _now_iso,
    _overlaps_backups_dir,
    _remove_sidecars,
    _report_progress,
    _resolved,
    _safe_relative,
    _sync_directory,
    backup_busy_payload,
)
from .coordinator import BackupCoordinator
from .restore import (
    _apply_local_license,
    _auth_file_paths,
    _bump_restore_revisions,
    _capture_auth_files,
    _capture_local_license,
    _capture_restore_revisions,
    _is_mount_point,
    _next_restore_revision,
    _normalize_restored_precision,
    _prune_restored_scenes,
    _recovery_root,
    _remove_path,
    _require_plain_data_dir,
    _restore_auth_files,
    _restore_data_files,
    _rollback_restore,
    _validate_restored_business_data,
    _validate_restored_json_columns,
    _write_journal,
    dispose_databases,
    recover_interrupted_restore,
    restore_business,
    restore_generation,
    snapshot_database,
)
from .runtime_refresh import refresh_runtime_after_restore
from .scope import (
    DB_NAME,
    EXCLUDED_DB_TABLES,
    LICENSE_TABLE,
    MAX_EXPANDED,
    MAX_FILES,
    is_excluded,
    oversize_message,
)
from .validation import (
    _BACKUP_CRITICAL_TABLES,
    _BACKUP_ROW_LIMIT,
    _CORE_TABLES,
    StudioBackupError,
    _check_sqlite_value,
    _preflight_restore,
    _required_tables,
    _validate_backup_materials,
    _validate_backup_scenes,
    _validate_business_database,
    _validate_critical_table_rows,
    _validate_database_file,
    _validate_global_popups,
    _validate_ha_connections,
    _validate_studio_drafts,
    _validate_studio_sync,
    _write_json_atomic,
    read_manifest,
    validate_full_backup,
)


def _quote_identifier(name: str) -> str:
    """SQLite 标识符引用：双引号包裹并把内部双引号翻倍，避免表名里的引号打断语句（表名来自上传的备份库，不可信）。"""
    return '"' + str(name).replace('"', '""') + '"'


def purge_excluded_tables(path: Path) -> list[str]:
    """清空快照中历史/日志/缓存表的数据（保留表结构），并回收空间。

    只作用于备份快照副本，绝不触碰线上库；缺失的表跳过。
    """
    purged: list[str] = []
    connection = sqlite3.connect(path, isolation_level=None)
    try:
        connection.execute("PRAGMA busy_timeout=5000")
        existing = {
            str(row[0]) for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        for table in EXCLUDED_DB_TABLES:
            if table not in existing:
                continue
            connection.execute(f"DELETE FROM {_quote_identifier(table)}")  # noqa: S608 - 表名来自常量白名单
            purged.append(table)
        connection.execute("VACUUM")
    except sqlite3.Error as error:
        raise BackupError(f"清理历史数据失败：{error}") from error
    finally:
        connection.close()
    return purged


def _database_counts(path: Path) -> dict[str, int]:
    counts = {"projects": 0, "connections": 0, "users": 0}
    with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as connection:
        for key, table in (
            ("projects", "projects"),
            ("connections", "ha_connections"),
            ("users", "users"),
        ):
            try:
                row = connection.execute(f"SELECT COUNT(*) FROM {_quote_identifier(table)}").fetchone()  # noqa: S608 - 已做标识符转义
                counts[key] = int(row[0]) if row else 0
            except sqlite3.Error:
                counts[key] = 0
    return counts


def _restorable_tables(path: Path) -> list[str]:
    """备份里实际可恢复的业务表（用于 inspect 预览「可恢复范围」）。

    本项目是整包加密备份，没有参考实现的「按组件勾选」粒度；用户真正想知道的是
    「这份包里有哪些数据」。因此列出所有非空业务表，而不是给出可选组件清单。
    """
    with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as connection:
        rows = connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).fetchall()
        tables: list[str] = []
        for (name,) in rows:
            if name == LICENSE_TABLE:
                # 授权不参与还原（恢复后保持本机原样），不该出现在「可恢复范围」里。
                continue
            try:
                count = connection.execute(f"SELECT COUNT(*) FROM {_quote_identifier(name)}").fetchone()  # noqa: S608 - 已做标识符转义
            except sqlite3.Error:
                continue
            if count and int(count[0]) > 0:
                tables.append(str(name))
    return tables


# 创建备份
def _data_files(settings: Any) -> list[tuple[Path, str]]:
    base = settings.data_dir
    collected: list[tuple[Path, str]] = []
    if not base.is_dir():
        return collected
    backups_prefix = _backups_prefix_in_data_dir(settings)
    auth_paths = {str(path) for path in _auth_file_paths(settings)}
    for path in sorted(base.rglob("*")):
        relative = path.relative_to(base).as_posix()
        if is_excluded(relative):
            continue
        # 备份包目录可能就在 data_dir 内（容器即如此）：不排除的话，新包会把所有旧备份连同「正在写入的自己」一起装进去 —— 体积逐次翻倍，磁盘最满时备份功能先死，而且包里多出的顶层 ``backups/`` 会让恢复把当前备份目录整块挪走。
        if backups_prefix and (relative == backups_prefix or relative.startswith(backups_prefix + "/")):
            continue
        if path.is_symlink():
            raise BackupError(f"数据目录含符号链接，无法创建完整备份：{relative}")
        if str(path) in auth_paths:
            # 授权文件按本机实例绑定，不进包（固定相对路径已由 ``is_excluded`` 拦住，这里兜住被配置改到别处的覆盖路径）。
            continue
        if path.is_file():
            collected.append((path, relative))
    return collected


def create_payload(
    settings: Any, directory: Path, *, progress: Callable[[str], None] | None = None
) -> Path:
    """构建统一载荷 zip（``manifest.json`` + ``homeos.db`` + 数据文件），返回其路径。"""
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    # 先枚举文件清单，再快照数据库：反过来的话，快照之后被删除/改名的文件会从包里静默消失（清单不列它、``_verify_archive`` 也照样通过），恢复出来的库引用着一批不存在的资源。
    _report_progress(progress, "backup-snapshot")
    entries = list(_data_files(settings))
    db_snapshot = directory / DB_NAME
    snapshot_database(settings, db_snapshot)
    _report_progress(progress, "backup-prune")
    purged_tables = purge_excluded_tables(db_snapshot)
    _report_progress(progress, "backup-pack")
    payload = directory / PAYLOAD_NAME
    files: dict[str, dict[str, Any]] = {}
    #: 已收集条目里最大的几项，仅用于超限时的报错（不参与判定）。
    biggest: list[tuple[int, str]] = [(db_snapshot.stat().st_size, DB_NAME)]
    total = db_snapshot.stat().st_size
    try:
        with ZipFile(payload, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as archive:
            archive.write(db_snapshot, arcname=DB_NAME)
            for path, relative in entries:
                # 同一份字节既算摘要又写归档。读两次时文件可能在中途被改写，清单里的 sha256 与包内内容对不上 —— 最新备份反而无法恢复，而自动留存策略还会把它当成最新的一份保留下来。
                try:
                    data = path.read_bytes()
                except OSError as error:
                    raise BackupError(f"读取备份文件失败：{relative}（{error}）") from error
                size = len(data)
                total += size
                if total > MAX_EXPANDED:
                    raise BackupError(
                        oversize_message(f"展开后上限 {MAX_EXPANDED / 1024**3:.0f} GB", total, len(files) + 1, biggest)
                    )
                if len(files) + 1 >= MAX_FILES:
                    raise BackupError(oversize_message(f"文件数上限 {MAX_FILES}", total, len(files) + 1, biggest))
                biggest.append((size, relative))
                biggest.sort(reverse=True)
                del biggest[8:]
                files[relative] = {"sha256": hashlib.sha256(data).hexdigest(), "size": size}
                archive.writestr(relative, data)
            manifest = {
                "kind": KIND,
                "product": PRODUCT,
                "formatVersion": FORMAT_VERSION,
                "version": settings.version,
                "createdAt": _now_iso(),
                "database": {
                    "name": DB_NAME,
                    "sha256": _hash(db_snapshot),
                    "size": db_snapshot.stat().st_size,
                },
                "files": files,
                "excludedTables": sorted(purged_tables),
                "includesHistory": False,
                "hasSecrets": "secrets/ha_credentials.key" in files
                or any(name.startswith("secrets/") for name in files),
            }
            _report_progress(progress, "backup-manifest")
            encoded = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            if len(encoded) > MAX_JSON:
                raise BackupError("备份清单过大。")
            archive.writestr(MANIFEST_NAME, encoded)
    finally:
        db_snapshot.unlink(missing_ok=True)
    return payload


def create_archive(
    settings: Any,
    directory: Path,
    password: str,
    *,
    progress: Callable[[str], None] | None = None,
) -> Path:
    """创建加密全量备份（``.habackup``），供手动下载。"""
    if not (8 <= len(password) <= 128):
        raise BackupError("备份密码长度须为 8–128 个字符。")
    payload = create_payload(settings, directory, progress=progress)
    if payload.stat().st_size > MAX_ARCHIVE - 64:
        raise BackupError("生成的备份超过 512 MB，请先清理不需要的业务素材。")
    _report_progress(progress, "backup-encrypt")
    result = directory / "backup.habackup"
    encrypt_archive(payload, result, password)
    payload.unlink(missing_ok=True)
    _report_progress(progress, "backup-finalize")
    return result


def create_plain_archive(
    settings: Any, directory: Path, filename: str, *, progress: Callable[[str], None] | None = None
) -> Path:
    """创建明文全量备份包（zip），供服务器本地自动备份落盘。"""
    payload = create_payload(settings, directory, progress=progress)
    target = directory / filename
    payload.replace(target)
    return target


# 检查 / 预览
def stage_payload(
    source: Path,
    directory: Path,
    password: str | None,
    *,
    progress: Callable[[str], None] | None = None,
) -> Path:
    """把上传的加密包或明文 zip 统一落成 ``directory/payload.zip``。"""
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    _report_progress(progress, "backup-open")
    payload = directory / PAYLOAD_NAME
    with source.open("rb") as reader:
        head = reader.read(len(MAGIC))
    if head.startswith(MAGIC):
        if not password:
            raise BackupError("该备份已加密，请提供备份密码。")
        _report_progress(progress, "backup-decrypt")
        decrypt_archive(source, payload, password)
    elif head[:2] == b"PK":
        shutil.copyfile(source, payload)
    else:
        raise BackupError("不是有效的 HomeOS 备份文件。")
    return payload


#: 备份包文件名（``homeos-auto-*.zip`` / ``homeos-full-*.zip``）。与 ``server_backup.BUNDLE_NAME_RE`` 同形；这里单独写一份是为了让「启动前校验」不依赖 server_backup 模块的导入顺序（它在 lifespan 更早的位置才会被构造）。
_BUNDLE_NAME_RE = re.compile(r"^homeos-(?:auto|full)-[\w.:-]+\.zip$")


def verify_latest_archive(settings: Any) -> dict[str, Any]:
    """启动前校验最新一份备份包，返回结论（**不抛异常**）。

    公告里的「强化启动前数据库自动备份校验」不是「拒绝启动」：备份盘坏了就把用户的
    服务锁死，比「带着一个警告继续跑」更糟。所以这里把结论作为结构化状态返回，由
    lifespan 记日志并挂到 ``app.state.startup`` 上，前端系统诊断可读。

    校验三件事（都是「备份能不能真的用来恢复」的必要条件）：
    1. zip 可读、``manifest.json`` 可解析、清单文件齐全且大小对得上；
    2. 包内 ``homeos.db`` 能解出来；
    3. 解出来的库能过 ``PRAGMA integrity_check``。

    没有备份包时返回 ``state="empty"``：全新安装还没跑过备份，不是错误。
    """
    directory = getattr(settings, "backups_dir", None)
    base = _resolved(directory) if directory is not None else None
    if base is None or not base.is_dir():
        return {"state": "empty", "message": "尚未配置备份目录"}
    candidates: list[Path] = []
    try:
        for child in base.iterdir():
            if child.is_file() and _BUNDLE_NAME_RE.match(child.name):
                candidates.append(child)
    except OSError as error:
        return {"state": "failed", "message": f"无法读取备份目录：{error}"}
    if not candidates:
        return {"state": "empty", "message": "目录中还没有备份包"}
    latest = max(candidates, key=lambda item: item.stat().st_mtime)
    result: dict[str, Any] = {"name": latest.name, "size": latest.stat().st_size}
    with tempfile.TemporaryDirectory(prefix="homeos-backup-verify-") as workspace:
        target = Path(workspace)
        try:
            manifest = read_manifest(latest)
            result["createdAt"] = manifest.get("createdAt")
            result["formatVersion"] = manifest.get("formatVersion")
            result["entries"] = len(manifest.get("files") or {})
            with ZipFile(latest, "r") as archive, archive.open(DB_NAME) as source:
                database = target / DB_NAME
                with database.open("wb") as sink:
                    shutil.copyfileobj(source, sink)
            _validate_database_file(database, require_all_tables=False)
        except (BackupError, OSError, zipfile.BadZipFile, KeyError, ValueError) as error:
            return {**result, "state": "failed", "message": str(error)}
        except Exception as error:  # pragma: no cover - 解析器的意外失败也要留住结论
            return {**result, "state": "failed", "message": f"校验异常：{error}"}
    return {**result, "state": "ok", "message": "最近一份备份包校验通过"}


def inspect_payload(
    settings: Any, directory: Path, *, progress: Callable[[str], None] | None = None
) -> dict[str, Any]:
    _report_progress(progress, "backup-inspect")
    payload = directory / PAYLOAD_NAME
    if not payload.is_file():
        raise BackupError("备份内容缺失。")
    if payload.stat().st_size > MAX_ARCHIVE:
        raise BackupError("备份文件超过 512 MB 上限。")
    manifest = read_manifest(payload)
    (directory / MANIFEST_NAME).write_bytes(
        json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    )
    validate_full_backup(manifest)

    stats_path = directory / f"inspect-{uuid4().hex}.db"
    archive_names: set[str] = set()
    try:
        with ZipFile(payload, "r") as archive, archive.open(DB_NAME) as source, stats_path.open("wb") as target:
            archive_names = set(archive.namelist())
            _copy_bounded(source, target, limit=MAX_EXPANDED, what="数据库快照")
        _validate_database_file(stats_path)
        counts = _database_counts(stats_path)
        restorable = _restorable_tables(stats_path)
    finally:
        stats_path.unlink(missing_ok=True)

    database = manifest.get("database") or {}
    files = manifest.get("files") or {}
    has_secrets = "secrets/ha_credentials.key" in archive_names or any(
        name.startswith("secrets/") for name in archive_names
    )
    return {
        "kind": manifest.get("kind") or KIND,
        "product": manifest.get("product") or PRODUCT,
        "version": manifest.get("version") or "",
        "createdAt": manifest.get("createdAt") or "",
        "projects": counts["projects"],
        "connections": counts["connections"],
        "users": counts["users"],
        "files": len(files),
        "databaseSize": int(database.get("size") or 0),
        "hasSecrets": has_secrets,
        "includesHistory": bool(manifest.get("includesHistory", True)),
        "excludedTables": len(manifest.get("excludedTables") or []),
        # 可恢复范围：整包恢复，没有组件勾选；列出非空业务表让用户知道包内有什么。
        "restorableTables": restorable,
        "restoreMode": "full",
        "expiresIn": JOB_TTL_SECONDS,
    }


def inspect_archive(
    settings: Any,
    directory: Path,
    password: str,
    *,
    progress: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """解密并检查上传的 ``upload.habackup``，返回预览信息。"""
    upload = directory / "upload.habackup"
    if not upload.is_file():
        raise BackupError("请选择备份文件。")
    _report_progress(progress, "backup-validate")
    stage_payload(upload, directory, password, progress=progress)
    return inspect_payload(settings, directory, progress=progress)


# 恢复（整库原样还原 + 数据文件替换）

__all__ = [
    "EXCLUDED_DB_TABLES",
    "FORMAT_VERSION",
    "HA_PRECISION_FIELDS",
    "JOB_TTL_SECONDS",
    "KIND",
    "MAGIC",
    "MANIFEST_NAME",
    "MAX_ARCHIVE",
    "MAX_EXPANDED",
    "MAX_FILES",
    "MAX_JSON",
    "PAYLOAD_NAME",
    "PRODUCT",
    "RECOVERY_ASIDE",
    "RECOVERY_DIR",
    "RECOVERY_JOURNAL",
    "RESTORE_COMMIT_KEY",
    "REVISION_KEYS",
    "ROLLBACK_KEEP",
    "_BACKUP_CRITICAL_TABLES",
    "_BACKUP_ROW_LIMIT",
    "_CORE_TABLES",
    "_INT64_MAX",
    "BackupCoordinator",
    "BackupError",
    "StudioBackupError",
    "_apply_local_license",
    "_auth_file_paths",
    "_backups_prefix_in_data_dir",
    "_bump_restore_revisions",
    "_capture_auth_files",
    "_capture_local_license",
    "_capture_restore_revisions",
    "_check_sqlite_value",
    "_copy_bounded",
    "_extract_data_files",
    "_hash",
    "_is_mount_point",
    "_key",
    "_next_restore_revision",
    "_normalize_restored_precision",
    "_now_iso",
    "_overlaps_backups_dir",
    "_preflight_restore",
    "_prune_restored_scenes",
    "_recovery_root",
    "_remove_path",
    "_remove_sidecars",
    "_report_progress",
    "_require_plain_data_dir",
    "_required_tables",
    "_resolved",
    "_restore_auth_files",
    "_restore_data_files",
    "_rollback_restore",
    "_safe_relative",
    "_stream_decrypt",
    "_sync_directory",
    "_validate_backup_materials",
    "_validate_backup_scenes",
    "_validate_business_database",
    "_validate_critical_table_rows",
    "_validate_database_file",
    "_validate_global_popups",
    "_validate_ha_connections",
    "_validate_restored_business_data",
    "_validate_restored_json_columns",
    "_validate_studio_drafts",
    "_validate_studio_sync",
    "_write_journal",
    "_write_json_atomic",
    "backup_busy_payload",
    "create_archive",
    "create_payload",
    "create_plain_archive",
    "decrypt_archive",
    "dispose_databases",
    "encrypt_archive",
    "inspect_archive",
    "inspect_payload",
    "is_excluded",
    "oversize_message",
    "purge_excluded_tables",
    "read_manifest",
    "recover_interrupted_restore",
    "refresh_runtime_after_restore",
    "restore_business",
    "restore_generation",
    "snapshot_database",
    "stage_payload",
    "validate_full_backup",
]
