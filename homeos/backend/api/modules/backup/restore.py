"""业务备份恢复事务、回滚、版本与授权/登录材料处理。"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
import sqlite3
import sys
import time
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from typing import Any
from uuid import uuid4
from zipfile import ZipFile

logger = logging.getLogger("homeos.backup.restore")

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
    _recovery_root,
    _remove_sidecars,
    _report_progress,
    _resolved,
    _safe_relative,
    _sync_directory,
    backup_busy_payload,
)
from .scope import (
    AUTH_EXCLUDED_FILES,
    DB_NAME,
    EXCLUDED_TOP_DIRS,
    LICENSE_TABLE,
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
from ...platform.database.log_database import reset_log_database
from ...platform.database.schema import prepare_schema

__all__ = [
    "FORMAT_VERSION",
    "HA_PRECISION_FIELDS",
    "JOB_TTL_SECONDS",
    "KIND",
    "MAGIC",
    "MANIFEST_NAME",
    "MAX_ARCHIVE",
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
    "BackupError",
    "StudioBackupError",
    "_backups_prefix_in_data_dir",
    "_check_sqlite_value",
    "_copy_bounded",
    "_extract_data_files",
    "_hash",
    "_now_iso",
    "_overlaps_backups_dir",
    "_preflight_restore",
    "_recovery_root",
    "_remove_sidecars",
    "_report_progress",
    "_required_tables",
    "_resolved",
    "_safe_relative",
    "_sync_directory",
    "_validate_backup_materials",
    "_validate_backup_scenes",
    "_validate_business_database",
    "_validate_critical_table_rows",
    "_validate_database_file",
    "_validate_global_popups",
    "_validate_ha_connections",
    "_validate_studio_drafts",
    "_validate_studio_sync",
    "_write_json_atomic",
    "backup_busy_payload",
    "read_manifest",
    "validate_full_backup",
]


def snapshot_database(settings: Any, target: Path) -> None:
    """把当前 SQLite 库以 ``VACUUM INTO`` 快照到 ``target``（不阻塞并发读写）。"""
    source = settings.database_path
    if not source.is_file() or source.stat().st_size == 0:
        raise BackupError("数据库文件不存在，无法创建备份。")
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    target.unlink(missing_ok=True)
    connection = sqlite3.connect(source, isolation_level=None)
    try:
        connection.execute("PRAGMA busy_timeout=5000")
        connection.execute("VACUUM INTO ?", (str(target),))
    except sqlite3.Error as error:
        target.unlink(missing_ok=True)
        raise BackupError(f"生成数据库快照失败：{error}") from error
    finally:
        connection.close()
    _validate_database_file(target)


def _auth_file_paths(settings: Any) -> tuple[Path, ...]:
    """本机授权相关文件：标准 ``data_dir`` 布局 + 可覆盖路径（去重）。

    备份侧用它把授权文件挡在包外，恢复侧用同一份清单决定「哪些文件必须保持本机原样」。
    覆盖路径也收进来：``license_secret_key_path`` / ``instance_id_path`` 可由配置改到别的
    位置，只按固定相对路径排除会漏掉它们。
    """
    candidates: list[Path] = []
    data_dir = getattr(settings, "data_dir", None)
    if data_dir:
        candidates.extend(Path(data_dir) / relative for relative in AUTH_EXCLUDED_FILES)
    for attribute in ("license_secret_key_path", "instance_id_path", "hardware_fallback_id_path"):
        value = getattr(settings, attribute, None)
        if value:
            candidates.append(Path(value))
    unique: dict[str, Path] = {}
    for path in candidates:
        unique.setdefault(str(path), path)
    return tuple(unique.values())


def _write_journal(rollback_dir: Path, journal: dict[str, Any]) -> None:
    (rollback_dir / RECOVERY_JOURNAL).write_text(json.dumps(journal, ensure_ascii=False), encoding="utf-8")

def _restore_data_files(
    settings: Any,
    payload: Path,
    directory: Path,
    rollback_dir: Path,
    journal: dict[str, Any],
    manifest: dict[str, Any],
    *,
    staged_root: Path | None = None,
) -> None:
    if staged_root is not None:
        # 预检阶段已在 staging 中解包并写回规范化结果：直接安装，避免二次解包覆盖规范化数据。
        extract_root = staged_root
    else:
        extract_root = directory / "extracted"
        if extract_root.exists():
            shutil.rmtree(extract_root)
        extract_root.mkdir(parents=True, exist_ok=True)
        with ZipFile(payload, "r") as archive:
            _extract_data_files(archive, extract_root, set((manifest.get("files") or {}).keys()))

    created: list[str] = journal.setdefault("created", [])
    moved: dict[str, str] = journal.setdefault("moved", {})
    aside = rollback_dir / RECOVERY_ASIDE
    for source in sorted(extract_root.iterdir()):
        top = source.name
        if top in {DB_NAME, MANIFEST_NAME}:
            continue
        target = settings.data_dir / top
        if top in EXCLUDED_TOP_DIRS:
            logger.warning("备份包含内部目录条目，已跳过：%s", top)
            continue
        # 归档里的备份目录条目一律跳过：挪走它等于把恢复自己的工作目录挪走，而用归档里的旧备份覆盖当前备份历史同样是错的。
        if _overlaps_backups_dir(settings, target):
            logger.warning("备份包内含备份目录条目，已跳过：%s", top)
            continue
        # 挂载点（容器只读卷 / bind mount）无法整体移动：rename 会 EBUSY，回退 rmtree 会 EROFS。即使旧备份包里带着这类条目，也跳过而不是让整个恢复失败。
        if _is_mount_point(target):
            logger.warning("恢复目标 %s 是挂载点目录，无法整体替换，已跳过", top)
            continue
        # 先落盘「回退意图」再动文件：即使中途崩溃，启动期回滚也能据此还原。
        if target.exists() or target.is_symlink():
            stored = aside / top
            _remove_path(stored)
            moved[top] = str(stored)
            _write_journal(rollback_dir, journal)
            aside.mkdir(parents=True, exist_ok=True)
            shutil.move(str(target), str(stored))
        else:
            created.append(top)
            _write_journal(rollback_dir, journal)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(source), str(target))
        _sync_directory(target.parent)
    _write_journal(rollback_dir, journal)


# 授权保持本机原样：不进备份，也不被恢复覆盖


def _capture_local_license(path: Path) -> tuple[list[str], list[tuple[Any, ...]]] | None:
    """读取恢复前的本机授权行；库没有授权表时返回 ``None``。

    返回 ``(列名, 行)``：列名取自**恢复前**的库（当前版本 schema）；恢复后的库跑过迁移，
    这些列一定都在。

    读不到就**取消恢复**（``BackupError``）：把「读失败」当成「本机没有授权」会在恢复后
    清空授权表，等于把用户的激活状态弄丢 —— 而授权保持原样正是这条链路的前提。
    """
    if not path.is_file():
        raise BackupError("数据库文件不存在，无法保留本机授权状态，已取消恢复。")
    try:
        with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as connection:
            connection.execute("PRAGMA busy_timeout=5000")
            exists = connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (LICENSE_TABLE,)
            ).fetchone()
            if exists is None:
                # 极老的库还没有授权表：本机确实没有授权可保留。
                return None
            cursor = connection.execute(f'SELECT * FROM "{LICENSE_TABLE}"')  # noqa: S608 - 表名来自常量
            columns = [str(item[0]) for item in cursor.description or []]
            rows = [tuple(row) for row in cursor.fetchall()]
    except sqlite3.Error as error:
        raise BackupError(f"读取本机授权状态失败，已取消恢复（授权必须保持原样）：{error}") from error
    if not columns:
        return None
    return columns, rows


def _apply_local_license(
    path: Path, captured: tuple[list[str], list[tuple[Any, ...]]] | None
) -> None:
    try:
        connection = sqlite3.connect(path, isolation_level=None)
    except sqlite3.Error as error:
        raise BackupError(f"写回本机授权状态失败：{error}") from error
    try:
        connection.execute("PRAGMA busy_timeout=5000")
        connection.execute(f'DELETE FROM "{LICENSE_TABLE}"')  # noqa: S608 - 表名来自常量白名单
        if captured is not None:
            columns, rows = captured
            if rows:
                quoted = ", ".join(f'"{name}"' for name in columns)
                placeholders = ", ".join("?" for _ in columns)
                connection.executemany(
                    f'INSERT INTO "{LICENSE_TABLE}" ({quoted}) VALUES ({placeholders})',  # noqa: S608
                    rows,
                )
    except sqlite3.Error as error:
        raise BackupError(f"写回本机授权状态失败：{error}") from error
    finally:
        connection.close()


def _capture_auth_files(settings: Any) -> dict[Path, tuple[bytes, int]]:
    """把本机授权文件读进内存（密钥、实例标识都是小文件），恢复后原样写回。

    读取失败直接取消恢复：写回阶段会按这份副本决定「删掉恢复出来的授权文件 / 写回本机
    文件」，读不到内容时继续恢复只会让本机授权文件凭空消失。
    """
    captured: dict[Path, tuple[bytes, int]] = {}
    for path in _auth_file_paths(settings):
        try:
            if path.is_file():
                captured[path] = (path.read_bytes(), path.stat().st_mode & 0o777)
        except OSError as error:
            raise BackupError(f"读取本机授权文件失败，已取消恢复（授权必须保持原样）：{path}") from error
    return captured


def _restore_auth_files(settings: Any, captured: dict[Path, tuple[bytes, int]]) -> None:
    for path in _auth_file_paths(settings):
        kept = captured.get(path)
        try:
            if kept is None:
                if path.exists() or path.is_symlink():
                    _remove_path(path)
                continue
            content, mode = kept
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode or 0o600)
            with os.fdopen(descriptor, "wb") as output:
                output.write(content)
            os.chmod(path, mode or 0o600)
        except OSError as error:
            raise BackupError(f"写回本机授权文件失败：{path}") from error


def _remove_path(path: Path) -> None:
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path, ignore_errors=True)
    elif path.exists() or path.is_symlink():
        path.unlink(missing_ok=True)


def _is_mount_point(path: Path) -> bool:
    """路径是否为挂载点（容器卷 / bind mount）。

    ``os.path.ismount`` 只看 st_dev 与父目录是否不同，同文件系统的 bind mount
    （容器里 ``/data/client-keys`` 就是这种）会被漏判；Linux 上再查
    ``/proc/self/mountinfo`` 兜底。挂载点不能整体 rename/rmtree，否则 EBUSY/EROFS。
    """
    # 兼容旧调用方通过 ``business_backup._is_mount_point`` 注入探针（测试或平台适配）：
    # 只查已加载模块缓存而不再 ``import .business_backup``，避免门面 ↔ 子模块形成环。
    _business_backup = sys.modules.get(f"{__package__}.business_backup") if __package__ else None
    override = getattr(_business_backup, "_is_mount_point", None) if _business_backup is not None else None
    if override is not None and override is not _is_mount_point:
        return bool(override(path))
    try:
        if path.exists() and os.path.ismount(path):
            return True
    except OSError:
        pass
    try:
        resolved = os.path.realpath(path)
    except OSError:
        resolved = str(path)
    try:
        with open("/proc/self/mountinfo", encoding="utf-8") as mountinfo:
            for line in mountinfo:
                fields = line.split()
                if len(fields) > 4 and fields[4] == resolved:
                    return True
    except OSError:
        pass
    return False


def _rollback_restore(
    settings: Any,
    rollback_dir: Path,
    journal: dict[str, Any],
    dispose: Callable[[], None] | None,
) -> None:
    """把本次还原新建的数据文件删除，并把移出副本与数据库快照搬回原位。"""
    for top in journal.get("created", []):
        _remove_path(settings.data_dir / top)
    for top, stored in (journal.get("moved") or {}).items():
        stored_path = Path(str(stored))
        if not stored_path.exists():
            continue
        target = settings.data_dir / top
        # 挂载点从未也无法被整体移走（rename EBUSY），旧日志里可能仍记着它；直接跳过，避免回滚把 aside 副本搬进 target/top 形成嵌套目录或 EROFS。
        if _is_mount_point(target):
            logger.warning("回滚跳过挂载点目录（无法整体移动）：%s", top)
            continue
        _remove_path(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(stored_path), str(target))
        _sync_directory(target.parent)
    if journal.get("dbReplaced"):
        snapshot = rollback_dir / DB_NAME
        if snapshot.is_file():
            if dispose is not None:
                try:
                    dispose()
                except Exception:
                    logger.warning("释放数据库连接池失败", exc_info=True)
            _remove_sidecars(settings.database_path)
            os.replace(str(snapshot), str(settings.database_path))
            os.chmod(settings.database_path, 0o600)


def dispose_databases(app: Any) -> None:
    """还原前释放**两个**库的连接池（业务库 + 日志库）。

    只 dispose 主库会让日志库的连接继续指向被替换/删除的 inode：还原后写进一个已经
    不在目录里的文件，表现为「历史永远停在还原前一秒」，且重启才恢复。
    """
    for attribute in ("database", "log_database"):
        database = getattr(getattr(app, "state", None), attribute, None)
        dispose = getattr(database, "dispose", None)
        if callable(dispose):
            try:
                dispose()
            except Exception:
                logger.warning("释放 %s 连接池失败", attribute, exc_info=True)


def _require_plain_data_dir(settings: Any) -> None:
    """数据目录本身必须是**真目录**，不能是符号链接。

    为什么在恢复入口就拦：恢复会按顶层条目整块移动 ``data_dir`` 下的东西。如果
    ``data_dir`` 是个符号链接（用户把数据卷软链到别处、或升级脚本留下的残留），
    移动目标就落到了链接指向的目录之外 —— 一旦中途失败，回滚会按旧路径操作，
    数据既不在原位也不在链接目标里（上游用同一条文案拦在这里）。
    """
    data_dir = Path(getattr(settings, "data_dir", None) or "")
    if not str(data_dir):
        return
    if data_dir.is_symlink():
        raise BackupError("当前业务数据目录含符号链接，无法安全恢复。")


def _next_restore_revision(archived: int, existing: int, now_ms: int) -> int:
    """恢复后的修订号必须严格大于备份内、本机恢复前与当前时钟，防止缓存回退。"""
    revision = max(int(archived), int(existing), int(now_ms)) + 1
    if revision >= 0x8000000000000000 or revision > _INT64_MAX:
        raise BackupError("备份修订超出可恢复范围。")
    return revision


def _capture_restore_revisions(path: Path) -> dict[str, int]:
    if not path.is_file():
        return {}
    captured: dict[str, int] = {}
    try:
        with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as connection:
            tables = {
                str(row[0])
                for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
            }
            for table in REVISION_KEYS:
                if table not in tables:
                    continue
                row = connection.execute(f'SELECT MAX(revision) FROM "{table}"').fetchone()  # noqa: S608
                if row and row[0] is not None:
                    captured[table] = int(row[0])
    except (sqlite3.Error, TypeError, ValueError):
        logger.warning("读取恢复前修订号失败，按 0 处理", exc_info=True)
    return captured


def _normalize_restored_precision(connection: sqlite3.Connection) -> None:
    """把恢复库中不合法的 HA 显示精度置空（bool/float/字符串/越界一律视为脏数据）。"""
    columns = {str(row[1]) for row in connection.execute("PRAGMA table_info(ha_entities)").fetchall()}
    fields = HA_PRECISION_FIELDS & columns
    if not fields:
        return
    rows = connection.execute(
        f"SELECT id, {', '.join(sorted(fields))} FROM ha_entities"  # noqa: S608 - 列名来自常量白名单
    ).fetchall()
    updates: list[tuple[Any, ...]] = []
    for row in rows:
        changed: dict[str, Any] = {}
        for index, name in enumerate(sorted(fields), start=1):
            value = row[index]
            if value is None:
                continue
            if isinstance(value, bool):
                changed[name] = None
                continue
            if not isinstance(value, int) or value < 0 or value > 100:
                changed[name] = None
        if changed:
            assignments = ", ".join(f'"{name}" = ?' for name in changed)
            updates.append((*changed.values(), row[0]))
            connection.execute(
                f"UPDATE ha_entities SET {assignments} WHERE id = ?",  # noqa: S608 - 列名来自 HA_PRECISION_FIELDS 白名单
                updates[-1],
            )
    if updates:
        connection.commit()


def restore_generation(database: Any) -> str:
    """文件型资源（材质主题 / 材质）可能因恢复回到旧 revision，用恢复批次标记区分。"""
    try:
        connection = database.connection()
        raw = connection.exec_driver_sql(
            "SELECT document_json FROM studio_interaction_sync WHERE id=1"
        ).scalar()
        marker = json.loads(raw).get(RESTORE_COMMIT_KEY) if raw else None
    except Exception:
        # 表尚未创建 / 连接不可用时退化为「初始代」，不影响主题读取。
        marker = None
    return hashlib.sha256((str(marker) if marker else "").encode("utf-8")).hexdigest()


def _bump_restore_revisions(path: Path, previous: dict[str, int]) -> None:
    """恢复后把草稿/弹窗修订号抬到 max(归档值, 恢复前本机值, 当前毫秒)+1。"""
    if not path.is_file():
        return
    now_ms = int(time.time() * 1000)
    connection = sqlite3.connect(path, isolation_level=None)
    try:
        connection.execute("PRAGMA busy_timeout=5000")
        existing_tables = {
            str(row[0]) for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        if "studio_interaction_sync" in existing_tables:
            row = connection.execute(
                "SELECT document_json FROM studio_interaction_sync WHERE id = 1"
            ).fetchone()
            try:
                sync_document = json.loads(row[0]) if row and row[0] else {}
            except (TypeError, ValueError):
                sync_document = {}
            if not isinstance(sync_document, dict):
                sync_document = {}
            sync_document[RESTORE_COMMIT_KEY] = f"{now_ms}:{uuid4().hex}"
            connection.execute(
                "UPDATE studio_interaction_sync SET document_json = ? WHERE id = 1",
                (json.dumps(sync_document, ensure_ascii=False, separators=(",", ":")),),
            )
        for table in REVISION_KEYS:
            if table not in existing_tables:
                continue
            if table == "global_custom_popup_state":
                row = connection.execute("SELECT MAX(revision) FROM global_custom_popup_state").fetchone()
                archived = int(row[0]) if row and row[0] is not None else 0
                revision = _next_restore_revision(archived, previous.get(table, 0), now_ms)
                connection.execute("UPDATE global_custom_popup_state SET revision = ?", (revision,))
                continue
            rows = connection.execute(
                "SELECT project_id, revision FROM project_drafts"
            ).fetchall()
            # 每行独立递增：以归档修订、恢复前本机历史最大修订与时钟三者取大。
            base_existing = previous.get(table, 0)
            for project_id, archived_value in rows:
                archived = int(archived_value or 0)
                revision = _next_restore_revision(archived, base_existing, now_ms)
                connection.execute(
                    "UPDATE project_drafts SET revision = ? WHERE project_id = ?",
                    (revision, project_id),
                )
                base_existing = max(base_existing, revision)
        _normalize_restored_precision(connection)
    except sqlite3.Error as error:
        raise BackupError(f"恢复后修订号对齐失败：{error}") from error
    finally:
        connection.close()


def _validate_restored_json_columns(settings: Any, require_finite: Callable[..., None]) -> None:
    """校验还原库里已知 JSON 文本列不包含 NaN / Infinity。"""
    columns = {
        "project_drafts": ("document_json",),
        "global_custom_popup_state": ("popups_json",),
        "studio_interaction_sync": ("document_json",),
        "material_themes": ("document_json",),
    }
    database_path = Path(getattr(settings, "database_path", None) or "")
    if not str(database_path) or not database_path.is_file():
        return
    with closing(sqlite3.connect(database_path, timeout=30)) as connection:
        for table, names in columns.items():
            existing = {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
            for column in names:
                if column not in existing:
                    continue
                for (raw,) in connection.execute(
                    f"SELECT {column} FROM {table}"  # noqa: S608 - 表名与列名来自函数内常量白名单
                ):
                    if not isinstance(raw, str) or not raw:
                        continue
                    try:
                        value = json.loads(raw)
                        require_finite(value, location=f"{table}.{column}")
                    except ValueError as error:
                        raise ValueError(
                            "备份数据包含非有限数字或损坏的 JSON，无法恢复。"
                        ) from error


def _validate_restored_business_data(settings: Any) -> None:
    """恢复后的**嵌套业务根**校验（材质库 / 材质主题）。

    为什么需要单独一步：恢复按 ``data_dir`` 的**顶层条目**整块替换，``assets/`` 是
    一个条目，于是 ``assets/materials`` 与 ``assets/material-themes`` 这两个嵌套根
    没有自己的回滚点，也没有任何校验 —— 旧包里可能带着 `.upload-*` 临时目录、
    半个 ``texture.webp``、或引用了已不存在贴图的主题。

    这里做三件事（都只删「明显不可用」的东西，不删用户数据）：
    1. 清临时目录/文件（``.upload-*`` / ``.theme-*.tmp``）；
    2. 丢掉缺 ``texture.webp`` 的材质目录；
    3. 丢掉无法解析的主题文件（缺贴图的主题保留，降级为「该槽回落到基底」）。
    """
    user_assets = Path(getattr(settings, "user_assets_dir", None) or "")
    if not str(user_assets):
        return
    from ..studio.studio3d.material_themes import validate_restored_themes
    from ..studio.studio3d.materials import MaterialStore, validate_restored_materials
    from ...platform.config.json_validation import require_finite_json_value

    frontend_dir = Path(getattr(settings, "frontend_dir", None) or "")
    _validate_restored_json_columns(settings, require_finite_json_value)
    removed_materials = validate_restored_materials(user_assets / "materials")
    store = MaterialStore(user_assets / "materials", frontend_dir)
    removed_themes = validate_restored_themes(user_assets / "material-themes", store)
    if removed_materials or removed_themes:
        logger.warning(
            "恢复后清理了不可用的材质数据：材质 %d 项、主题 %d 项",
            len(removed_materials),
            len(removed_themes),
        )


def restore_business(
    settings: Any,
    directory: Path,
    *,
    dispose: Callable[[], None] | None = None,
    progress: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    _report_progress(progress, "backup-restore-check")
    _require_plain_data_dir(settings)
    payload = directory / PAYLOAD_NAME
    manifest = read_manifest(payload)
    validate_full_backup(manifest)
    _report_progress(progress, "backup-restore-preflight")
    staged_root, staged_db = _preflight_restore(settings, directory, payload, manifest)

    recovery = _recovery_root(settings)
    recovery.mkdir(parents=True, exist_ok=True, mode=0o700)
    identifier = uuid4().hex
    rollback_dir = recovery / identifier
    rollback_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    journal: dict[str, Any] = {
        "id": identifier,
        "phase": "snapshot",
        "startedAt": _now_iso(),
        "moved": {},
        "created": [],
        "dbReplaced": False,
    }
    _write_journal(rollback_dir, journal)
    try:
        kept_license = _capture_local_license(settings.database_path)
        kept_auth_files = _capture_auth_files(settings)
        kept_revisions = _capture_restore_revisions(settings.database_path)

        # 当前数据库回退快照
        _report_progress(progress, "backup-rollback-copy")
        snapshot_database(settings, rollback_dir / DB_NAME)
        journal["phase"] = "files"
        _write_journal(rollback_dir, journal)

        # 数据文件（不含数据库）替换
        _report_progress(progress, "backup-restore-files")
        _restore_data_files(
            settings,
            payload,
            directory,
            rollback_dir,
            journal,
            manifest,
            staged_root=staged_root,
        )
        journal["phase"] = "database"
        _write_journal(rollback_dir, journal)

        # 数据库原子替换（使用预检阶段已校验并规范化过的 staging 副本）
        _report_progress(progress, "backup-restore-write")
        restored_db = staged_db
        _validate_database_file(restored_db)
        os.chmod(restored_db, 0o600)
        if dispose is not None:
            try:
                dispose()
            except Exception:
                logger.warning("释放数据库连接池失败", exc_info=True)
        _remove_sidecars(settings.database_path)
        journal["dbReplaced"] = True
        _write_journal(rollback_dir, journal)
        os.replace(restored_db, settings.database_path)
        os.chmod(settings.database_path, 0o600)

        # 日志库不在备份里：还原后清空，由 prepare_schema 重建（见 reset_log_database）。
        reset_log_database(settings)

        # 4.5) 业务数据里的嵌套根（材质库 / 材质主题）校验：清掉半成品目录、丢掉不可解析的主题，避免 ``prepare_schema`` 之前就带着坏数据启动。
        _validate_restored_business_data(settings)

        # 补齐缺失的表并校验结构与完整性。metadata 来自组合根（api/schema_assembly.py）：platform 是叶子层，不持有模型清单。
        from ..studio.studio3d.draft_refs import register_draft_ref_extractor
        from ... import schema_assembly

        register_draft_ref_extractor()
        prepare_schema(settings, metadata=schema_assembly.main_metadata(), log_metadata=schema_assembly.log_metadata())

        _report_progress(progress, "backup-restore-commit")
        _bump_restore_revisions(settings.database_path, kept_revisions)
        _apply_local_license(settings.database_path, kept_license)
        _restore_auth_files(settings, kept_auth_files)
        _report_progress(progress, "backup-reindex")
        _prune_restored_scenes(settings)

        journal["phase"] = "done"
        journal["finishedAt"] = _now_iso()
        _write_journal(rollback_dir, journal)
        return {"ok": True, "restored": True, "rollback": str(rollback_dir)}
    except Exception:
        try:
            _rollback_restore(settings, rollback_dir, journal, dispose)
            shutil.rmtree(rollback_dir, ignore_errors=True)
        except Exception:
            logger.exception("全量恢复失败后的自动回滚未完成")
        raise


def _prune_restored_scenes(settings: Any) -> None:
    """还原后按场景清理规则移除无持久归属且无租约的旧场景快照。"""
    try:
        from sqlalchemy import create_engine
        from sqlalchemy.orm import Session

        from ..studio.studio3d.scene_cleanup import prune_scene_snapshots

        engine = create_engine(f"sqlite:///{settings.database_path}")
        try:
            with Session(engine) as session:
                prune_scene_snapshots(settings, database=session)
        finally:
            engine.dispose()
    except Exception:
        logger.warning("还原后清理场景快照失败", exc_info=True)


def recover_interrupted_restore(settings: Any) -> bool:
    """启动期检测未完成的恢复并回滚；回滚失败返回 True（需人工介入）。"""
    root = _recovery_root(settings)
    if not root.is_dir():
        return False
    failed = False
    for rollback_dir in sorted(path for path in root.iterdir() if path.is_dir()):
        journal_path = rollback_dir / RECOVERY_JOURNAL
        if not journal_path.is_file():
            shutil.rmtree(rollback_dir, ignore_errors=True)
            continue
        try:
            journal = json.loads(journal_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):  # fmt: skip
            # 损坏的记录不能静默删除：它可能是唯一能还原现场的依据，交给人工介入。
            logger.error("恢复记录损坏，请保留数据并检查备份恢复记录：%s", rollback_dir.name)
            failed = True
            continue
        if not isinstance(journal, dict) or not isinstance(journal.get("moved", {}), dict) or not isinstance(
            journal.get("created", []), list
        ):
            logger.error("恢复记录损坏，请保留数据并检查备份恢复记录：%s", rollback_dir.name)
            failed = True
            continue
        phase = journal.get("phase")
        if phase == "done":
            continue
        try:
            _rollback_restore(settings, rollback_dir, journal, None)
            shutil.rmtree(rollback_dir, ignore_errors=True)
            logger.warning("检测到上次全量恢复未完成，已自动回滚到恢复前状态（中断阶段：%s）", phase)
        except Exception:
            failed = True
            logger.exception("检测到未完成的全量恢复，自动回滚失败（中断阶段：%s），请检查数据目录", phase)
    return failed


