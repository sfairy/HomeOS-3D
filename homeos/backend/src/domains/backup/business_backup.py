from __future__ import annotations

import asyncio
import hashlib
import inspect
import json
import logging
import math
import os
import re
import shutil
import sqlite3
import tempfile
import time
import zipfile
from collections.abc import Callable
from contextlib import closing
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any
from uuid import uuid4
from zipfile import ZipFile

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

from .scope import (
    AUTH_EXCLUDED_FILES,
    DB_NAME,
    DB_SIDECARS,
    EXCLUDED_DB_TABLES,
    EXCLUDED_TOP_DIRS,
    LICENSE_TABLE,
    MAX_EXPANDED,
    MAX_FILES,
    is_excluded,
    oversize_message,
)
from ...platform.core.db.log_database import reset_log_database
from ...platform.core.db.schema import prepare_schema
from ...platform.core.http.upload_limits import MAX_BACKUP_ARCHIVE_BYTES
from ...platform.core.runtime.async_work import durable_work as _durable_work
from ...platform.security.auth_context import invalidate_session_cache
from ...platform.security.login_limiter import LoginAttemptLimiter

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

#: 恢复时需要重新校验的 HA 显示精度字段（与 ``domains/ha/display_precision`` 同源口径）。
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
    from ...platform.core.runtime.clock import iso_now_ms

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


def _key(password: str | bytes, salt: bytes) -> bytes:
    raw = password.encode("utf-8") if isinstance(password, str) else password
    return Scrypt(salt=salt, length=32, n=32768, r=8, p=1).derive(raw)


def encrypt_archive(source: Path, target: Path, password: str) -> None:
    salt = os.urandom(16)
    nonce = os.urandom(12)
    header = MAGIC + salt + nonce
    encryptor = Cipher(algorithms.AES(_key(password, salt)), modes.GCM(nonce)).encryptor()
    # GCM AAD = MAGIC + salt + nonce
    encryptor.authenticate_additional_data(header)
    with source.open("rb") as reader, target.open("wb") as writer:
        writer.write(header)
        while True:
            chunk = reader.read(1024 * 1024)
            if not chunk:
                break
            writer.write(encryptor.update(chunk))
        writer.write(encryptor.finalize())
        writer.write(encryptor.tag)


def decrypt_archive(source: Path, target: Path, password: str) -> None:
    size = source.stat().st_size
    header_size = len(MAGIC) + 28
    if size > MAX_ARCHIVE or size < header_size + 16:
        raise BackupError("备份文件无效或超过 512 MB 上限。")
    with source.open("rb") as reader:
        header = reader.read(header_size)
        if not header.startswith(MAGIC):
            raise BackupError("不是有效的 HomeOS 加密备份文件。")
        salt = header[len(MAGIC) : len(MAGIC) + 16]
        nonce = header[-12:]
        reader.seek(size - 16)
        tag = reader.read(16)
    key = _key(password, salt)
    payload_size = size - header_size - 16
    partial = target.with_name(f"{target.name}.part")
    try:
        try:
            _stream_decrypt(
                source,
                partial,
                key=key,
                header=header,
                nonce=nonce,
                tag=tag,
                payload_size=payload_size,
                payload_offset=header_size,
                with_aad=True,
            )
        except Exception:
            # 早期包没有把 MAGIC+salt+nonce 作为 AAD：认证失败时按旧格式再流式解一次。
            _stream_decrypt(
                source,
                partial,
                key=key,
                header=header,
                nonce=nonce,
                tag=tag,
                payload_size=payload_size,
                payload_offset=header_size,
                with_aad=False,
            )
    except BackupError:
        raise
    except Exception as error:
        raise BackupError("备份密码不正确，或文件已损坏。") from error
    finally:
        if partial.exists():
            try:
                partial.unlink()
            except OSError:  # pragma: no cover - 清理失败不影响错误语义
                logger.debug("清理解密临时文件失败: %s", partial, exc_info=True)


# 数据库快照
def _stream_decrypt(
    source: Path,
    target: Path,
    *,
    key: bytes,
    header: bytes,
    nonce: bytes,
    tag: bytes,
    payload_size: int,
    payload_offset: int,
    with_aad: bool,
) -> None:
    """把 ``payload_size`` 字节密文按 1 MiB 流式解密到 ``target``（GCM 认证通过才落盘）。

    独立成函数是为了让 :func:`decrypt_archive` 只负责「读头 / 选 AAD / 清理临时文件」：
    循环 + 块大小 + finalize 这些细节放在这里，两个分支（新格式 / 旧格式）共用同一份。
    """
    chunk_size = 1024 * 1024
    decryptor = Cipher(algorithms.AES(key), modes.GCM(nonce, tag)).decryptor()
    if with_aad:
        decryptor.authenticate_additional_data(header)
    with source.open("rb") as reader, target.open("wb") as writer:
        reader.seek(payload_offset)
        remaining = payload_size
        while remaining > 0:
            chunk = reader.read(min(chunk_size, remaining))
            if not chunk:
                raise BackupError("备份文件被截断。")
            remaining -= len(chunk)
            writer.write(decryptor.update(chunk))
        writer.write(decryptor.finalize())
    os.replace(target, target.with_name(target.name.removesuffix(".part")))


def _validate_database_file(path: Path, *, require_all_tables: bool = True) -> None:
    required = _required_tables() if require_all_tables else _CORE_TABLES
    with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as connection:
        integrity = connection.execute("PRAGMA integrity_check").fetchone()
        if integrity is None or integrity[0] != "ok":
            detail = integrity[0] if integrity else "no result"
            raise BackupError(f"数据库完整性校验失败：{detail}")
        if connection.execute("PRAGMA foreign_key_check").fetchall():
            raise BackupError("数据库外键校验失败。")
        live = {str(row[0]) for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    missing = sorted(required - live)
    if missing:
        raise BackupError(f"数据库缺少业务表：{', '.join(missing)}")


_CORE_TABLES = frozenset({"users", "sessions", "project_configs", "notifications"})

#: 备份业务表单表行数上限（对齐上游 `validate_business`）。
_BACKUP_ROW_LIMIT = 100_000
#: 恢复前需要逐行结构 / 类型 / 引用校验的业务表（其余表仍经过完整性、外键与 JSON 校验）。
_BACKUP_CRITICAL_TABLES = (
    "users",
    "ha_connections",
    "ha_entities",
    "ha_devices",
    "ha_areas",
    "ha_sync_state",
    "projects",
    "project_drafts",
    "project_draft_entity_refs",
    "global_custom_popup_state",
    "studio_interaction_sync",
    "studio_drafts",
)


class StudioBackupError(BackupError):
    """备份户型文件校验失败（对齐上游 ``StudioBackupError``）：替换业务数据前中止恢复。"""


def _write_json_atomic(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.with_name(f".{path.name}.{uuid4().hex}.tmp")
    try:
        temporary.write_text(
            json.dumps(value, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _check_sqlite_value(table: str, column: str, declared: str, value: Any, required: bool) -> None:
    """按 SQLite 声明类型校验单个字段（对齐上游 ``validate_business`` 的类型分支）。"""
    if value is None:
        if required:
            raise BackupError(f"备份缺少必需字段：{table}.{column}")
        return
    kind = declared.upper()
    if "BOOL" in kind:
        if value not in (0, 1):
            raise BackupError(f"备份开关字段格式不正确：{table}.{column}")
        return
    if "INT" in kind:
        if type(value) is not int:
            raise BackupError(f"备份数字字段格式不正确：{table}.{column}")
        return
    if any(token in kind for token in ("CHAR", "TEXT", "CLOB", "DATETIME")):
        if not isinstance(value, str):
            raise BackupError(f"备份文本字段格式不正确：{table}.{column}")
        if "DATETIME" in kind and value:
            try:
                datetime.fromisoformat(value)
            except ValueError as error:
                raise BackupError(f"备份日期字段格式不正确：{table}.{column}") from error
        return
    if any(token in kind for token in ("REAL", "FLOA", "DOUB", "NUMERIC", "DECIMAL")):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
            raise BackupError(f"备份数字字段格式不正确：{table}.{column}")


def _validate_critical_table_rows(connection: sqlite3.Connection) -> dict[str, list[sqlite3.Row]]:
    """校验关键业务表的行数、字段集合、必填与声明类型；返回逐表行列表。"""
    from ...platform.core.db import models as _models  # noqa: F401  # pyright: ignore[reportUnusedImport]  # 注册 SQLAlchemy 表结构
    from ...platform.core.db.database import Base

    rows_by_table: dict[str, list[sqlite3.Row]] = {}
    for table in _BACKUP_CRITICAL_TABLES:
        schema = connection.execute(f'PRAGMA table_info("{table}")').fetchall()
        if not schema:
            raise BackupError(f"数据库缺少业务表：{table}")
        actual = {str(item["name"]) for item in schema}
        model_table = Base.metadata.tables.get(table)
        expected = {column.name for column in model_table.columns} if model_table is not None else set()
        if expected and actual != expected:
            raise BackupError("备份数据字段不受当前版本支持。")
        count = connection.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]  # noqa: S608
        if int(count) > _BACKUP_ROW_LIMIT:
            raise BackupError("备份数据数量或格式不受支持。")
        rows = connection.execute(f'SELECT * FROM "{table}"').fetchall()  # noqa: S608
        for row in rows:
            for item in schema:
                name = str(item["name"])
                value = row[name]
                declared = str(item["type"] or "")
                required = bool(item["notnull"]) or bool(item["pk"])
                _check_sqlite_value(table, name, declared, value, required)
                if table == "ha_entities" and name in {"display_precision", "suggested_display_precision"}:
                    if value is not None and (isinstance(value, bool) or not isinstance(value, int)):
                        raise BackupError("备份数字字段格式不正确。")
        rows_by_table[table] = rows
    return rows_by_table


def _validate_ha_connections(rows: list[sqlite3.Row]) -> None:
    from pydantic import ValidationError

    from ...api_payloads import HAConnectionInput

    for row in rows:
        encrypted = row["encrypted_access_token"]
        name = row["name"]
        if not isinstance(encrypted, str) or not encrypted or not isinstance(name, str) or not name.strip():
            raise BackupError("备份 HA 连接凭据不完整。")
        payload: dict[str, Any] = {
            "name": name,
            "baseUrl": row["base_url"],
            "accessToken": None,
            "verifyTls": bool(row["verify_tls"]),
        }
        external_base_url = dict(row).get("external_base_url")
        if external_base_url is not None:
            payload["externalBaseUrl"] = external_base_url
        try:
            HAConnectionInput.model_validate(payload)
        except (ValidationError, ValueError) as error:
            raise BackupError("备份 HA 连接凭据不完整。") from error


def _validate_global_popups(rows: list[sqlite3.Row]) -> list[Any]:
    from pydantic import ValidationError

    from ..studio3d.json_validation import require_finite_json_value
    from ...panel.schema import CustomPopup

    popup_library: list[Any] = []
    popup_ids: set[str] = set()
    for row in rows:
        if row["id"] != 1:
            raise BackupError("备份共享状态编号不正确。")
        if not isinstance(row["revision"], int) or row["revision"] < 1:
            raise BackupError("备份组合弹窗格式不正确。")
        try:
            popups = json.loads(row["popups_json"])
            require_finite_json_value(popups, location="$")
        except (TypeError, ValueError) as error:
            raise BackupError("备份组合弹窗格式不正确。") from error
        if not isinstance(popups, list):
            raise BackupError("备份组合弹窗格式不正确。")
        for popup in popups:
            try:
                checked = CustomPopup.model_validate(popup)
            except (ValidationError, ValueError, TypeError) as error:
                raise BackupError("备份组合弹窗格式不正确。") from error
            if checked.id in popup_ids:
                raise BackupError("备份组合弹窗编号重复。")
            popup_ids.add(checked.id)
        popup_library.extend(popups)
    return popup_library


def _validate_studio_sync(rows: list[sqlite3.Row]) -> None:
    from ..studio3d.json_validation import require_finite_json_value
    from ..studio3d.lighting import LIGHT_REGION_ARCHIVE, valid_light_region_overrides

    for row in rows:
        if row["id"] != 1:
            raise BackupError("备份共享状态编号不正确。")
        try:
            state = json.loads(row["document_json"])
            require_finite_json_value(state, location="$")
        except (TypeError, ValueError) as error:
            raise BackupError("备份户型同步状态不正确。") from error
        if not isinstance(state, dict):
            raise BackupError("备份户型同步状态不正确。")
        archive = state.get("archive", [])
        if not isinstance(archive, list):
            raise BackupError("备份户型同步状态不正确。")
        if not valid_light_region_overrides(state.get(LIGHT_REGION_ARCHIVE, {}), allow_default=True):
            raise BackupError("备份中的柔光范围撤销记录不正确。")


def _validate_studio_drafts(
    connection: sqlite3.Connection,
    rows: list[sqlite3.Row],
) -> set[str]:
    from fastapi import HTTPException

    from ..studio3d.json_validation import require_finite_json_value
    from ..studio3d.studio_draft import normalize_legacy_ids, validate_studio_scene
    from ...domains.interaction3d.scene_io import scene_model_ids

    model_references: set[str] = set()
    for row in rows:
        if row["id"] != 1:
            raise BackupError("备份共享状态编号不正确。")
        if not isinstance(row["revision"], int) or row["revision"] < 1:
            raise BackupError("备份户型同步状态不正确。")
        if not isinstance(row["schema_version"], int) or row["schema_version"] < 1:
            raise BackupError("备份户型同步状态不正确。")
        try:
            scene = json.loads(row["scene_json"])
        except (TypeError, ValueError) as error:
            raise BackupError("备份户型 studio_drafts 的 JSON 内容无法读取。") from error
        if not isinstance(scene, dict):
            raise BackupError("备份户型 studio_drafts 的 scene 必须为户型对象。")
        try:
            require_finite_json_value(scene, location="$")
            normalized = normalize_legacy_ids(scene)
            checked = validate_studio_scene(normalized)
        except HTTPException as error:
            detail = error.detail if isinstance(error.detail, str) else "户型图数据格式无效。"
            raise BackupError(f"备份户型 studio_drafts 的 {detail}") from error
        except (ValueError, RecursionError) as error:
            raise BackupError(f"备份户型 studio_drafts 的 {error}") from error
        model_references.update(scene_model_ids({"scene": checked}))
        if checked != scene:
            try:
                connection.execute(
                    "UPDATE studio_drafts SET scene_json = ? WHERE id = 1",
                    (json.dumps(checked, ensure_ascii=False, separators=(",", ":")),),
                )
                connection.commit()
            except sqlite3.Error as error:
                raise BackupError(f"写回规范化后的备份户型失败：{error}") from error
    return model_references


def _validate_business_database(database_path: Path, settings: Any) -> dict[str, Any]:
    """恢复前对备份数据库做表级业务校验（对齐上游 ``validate_business``）。

    只读校验备份的临时副本；其中 ``studio_drafts.scene_json`` 的旧版 id 规范化结果
    会写回临时副本，随后被安装到正式数据目录。
    """
    from fastapi import HTTPException
    from pydantic import ValidationError

    from ..studio3d.json_validation import require_finite_json_value
    from ...panel.asset_refs import material_theme_ids_in_document
    from ...panel.schema import validate_panel_document

    connection = sqlite3.connect(database_path)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute("PRAGMA busy_timeout=5000")
        tables = _validate_critical_table_rows(connection)
        for table in _BACKUP_CRITICAL_TABLES:
            if table in {"global_custom_popup_state", "studio_interaction_sync"}:
                for row in tables[table]:
                    if row["id"] != 1:
                        raise BackupError("备份共享状态编号不正确。")

        users = tables["users"]
        user_ids = {row["id"] for row in users}
        _validate_ha_connections(tables["ha_connections"])

        # HA 目录外键（即使备份 schema 未声明 FOREIGN KEY 也要拒绝悬空引用）。
        connection_ids = {row["id"] for row in tables["ha_connections"]}
        for table in ("ha_entities", "ha_devices", "ha_areas", "ha_sync_state"):
            for row in tables[table]:
                if row["connection_id"] not in connection_ids:
                    raise BackupError("备份数据关联不完整。")
        ha_area_order_exists = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ha_area_entity_order'"
        ).fetchone()
        if ha_area_order_exists is not None:
            for row in connection.execute("SELECT * FROM ha_area_entity_order"):
                if row["connection_id"] not in connection_ids:
                    raise BackupError("备份数据关联不完整。")

        projects = tables["projects"]
        project_ids = {row["id"] for row in projects}
        if len(project_ids) != len(projects):
            raise BackupError("备份存在重复仪表盘。")
        names: set[str] = set()
        slugs: set[str] = set()
        for row in projects:
            if not isinstance(row["name"], str) or not row["name"].strip():
                raise BackupError("备份存在重复仪表盘。")
            if not isinstance(row["slug"], str) or not row["slug"].strip():
                raise BackupError("备份存在重复仪表盘。")
            if row["name"] in names or row["slug"] in slugs:
                raise BackupError("备份存在重复仪表盘。")
            names.add(row["name"])
            slugs.add(row["slug"])
            if row["created_by"] not in user_ids:
                raise BackupError("备份数据关联不完整。")

        popup_library = _validate_global_popups(tables["global_custom_popup_state"])

        documents: list[dict[str, Any]] = []
        draft_project_ids: set[str] = set()
        for row in tables["project_drafts"]:
            try:
                document = json.loads(row["document_json"])
                require_finite_json_value(document, location="$")
            except (TypeError, ValueError) as error:
                raise BackupError("备份存在重复、缺失或不受支持的数据，当前数据未修改。") from error
            if not isinstance(document, dict):
                raise BackupError("备份存在重复、缺失或不受支持的数据，当前数据未修改。")
            try:
                validate_panel_document({**document, "customPopups": popup_library})
            except (ValidationError, ValueError, TypeError, KeyError, HTTPException) as error:
                raise BackupError("备份存在重复、缺失或不受支持的数据，当前数据未修改。") from error
            if row["schema_version"] != 1 or not isinstance(row["revision"], int) or row["revision"] < 1:
                raise BackupError("备份仪表盘修订不受支持。")
            project_id = row["project_id"]
            if project_id not in project_ids or document.get("projectId") != project_id:
                raise BackupError("备份仪表盘与草稿关联不完整。")
            if row["updated_by"] not in user_ids:
                raise BackupError("备份数据关联不完整。")
            draft_project_ids.add(project_id)
            documents.append(document)
        if draft_project_ids != project_ids:
            raise BackupError("备份有仪表盘缺少草稿。")

        refs_exists = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_draft_entity_refs'"
        ).fetchone()
        if refs_exists is not None:
            for row in connection.execute("SELECT project_id FROM project_draft_entity_refs"):
                if row["project_id"] not in draft_project_ids:
                    raise BackupError("备份数据关联不完整。")

        _validate_studio_sync(tables["studio_interaction_sync"])

        for row in tables["studio_drafts"]:
            if row["updated_by"] is not None and row["updated_by"] not in user_ids:
                raise BackupError("备份数据关联不完整。")
        model_references = _validate_studio_drafts(connection, tables["studio_drafts"])

        theme_references: set[str] = set()
        for document in documents:
            theme_references.update(material_theme_ids_in_document(document))
        for popup in popup_library:
            theme_references.update(material_theme_ids_in_document(popup))
        return {
            "model_references": model_references,
            "theme_references": theme_references,
        }
    except (sqlite3.Error, TypeError, ValueError) as error:
        if isinstance(error, BackupError):
            raise
        raise BackupError("备份存在重复、缺失或不受支持的数据，当前数据未修改。") from error
    finally:
        connection.close()


def _validate_backup_scenes(
    staging: Path,
    manifest: dict[str, Any],
    *,
    restoring: bool = True,
) -> set[str]:
    """校验备份里的 ``studio3d/draft.json`` 与 ``modules/interaction3d/scenes/*.json``。

    与上游 ``_validate_backup_scenes`` 对齐：只校验清单列出的文件、放行背景位图副本、
    拒绝非 JSON 户型文件、校验 ``scene`` / 正 ``revision`` / 有限数值 / 户型结构，
    收集模型引用并在恢复时把规范化后的 draft 写回 staging。
    """
    from fastapi import HTTPException

    from ..studio3d.json_validation import require_finite_json_value
    from ..studio3d.studio_draft import normalize_legacy_ids, validate_studio_scene
    from ...domains.interaction3d.scene_io import scene_model_ids
    from ...platform.core.http.asset_paths import UPLOAD_CONTENT_TYPES

    files = manifest.get("files") or {}
    if not isinstance(files, dict):
        raise BackupError("备份清单的文件表无效。")
    model_references: set[str] = set()
    draft: dict[str, Any] | None = None
    for name in sorted(str(item) for item in files):
        is_draft = name == "studio3d/draft.json"
        if not is_draft and not name.startswith("modules/interaction3d/scenes/"):
            continue
        path = PurePosixPath(name)
        if (
            path.parent.as_posix() == "modules/interaction3d/scenes"
            and re.fullmatch(r"[0-9a-f]{32}-[0-9a-f]{32}", path.stem)
            and path.suffix in UPLOAD_CONTENT_TYPES
        ):
            continue
        if path.suffix != ".json":
            raise StudioBackupError(f"备份户型 {name} 必须为 JSON 文件。")
        if not is_draft and (
            path.parent.as_posix() != "modules/interaction3d/scenes" or not re.fullmatch(r"[0-9a-f]{32}", path.stem)
        ):
            raise StudioBackupError(f"备份户型 {name} 的文件路径无效。")
        target = staging / name
        try:
            payload = json.loads(target.read_text(encoding="utf-8"))
        except (OSError, ValueError, RecursionError) as error:
            raise StudioBackupError(f"无法读取备份户型 {name} 的 JSON 内容。") from error
        if not isinstance(payload, dict) or not isinstance(payload.get("scene"), dict):
            raise StudioBackupError(f"备份户型 {name} 的 scene 必须为户型对象。")
        if is_draft:
            revision = payload.get("revision")
            if type(revision) is not int or revision < 1:
                raise StudioBackupError(f"备份户型 {name} 的 revision 必须为正整数。")
            draft = payload
        try:
            require_finite_json_value(
                {key: item for key, item in payload.items() if key != "scene"},
                location="$",
            )
            require_finite_json_value(payload["scene"], location="$")
            changed = normalize_legacy_ids(payload["scene"])
            checked = validate_studio_scene(changed)
        except HTTPException as error:
            detail = error.detail if isinstance(error.detail, str) else "户型图数据格式无效。"
            raise StudioBackupError(f"备份户型 {name} 的 {detail}") from error
        except RecursionError as error:
            raise StudioBackupError(f"备份户型 {name} 的文件元数据嵌套过深。") from error
        except ValueError as error:
            raise StudioBackupError(f"备份户型 {name} 的 {error}") from error
        normalized_payload = {**payload, "scene": checked}
        if restoring and normalized_payload != payload:
            _write_json_atomic(target, normalized_payload)
        model_references.update(scene_model_ids({"scene": checked}))
    if restoring and draft is not None and not (staging / "studio3d" / "draft.json").exists():
        # draft 只在 staging 有对应文件时才写回（与上游按文件清单校验一致）。
        pass
    return model_references


def _validate_backup_materials(settings: Any, theme_references: set[str], assets: Path) -> None:
    """恢复前校验备份材质库 / 主题库及草稿、弹窗对主题的引用（对齐上游）。"""
    from ..studio3d.material_themes import validate_restored_themes
    from ..studio3d.materials import MaterialStore, validate_restored_materials_strict

    try:
        validate_restored_materials_strict(assets)
    except ValueError as error:
        raise BackupError(str(error)) from error
    frontend_dir = Path(getattr(settings, "frontend_dir", None) or "")
    store = MaterialStore(assets / "materials", frontend_dir)
    try:
        validate_restored_themes(
            assets / "material-themes",
            store,
            theme_references,
            strict=True,
        )
    except (ValueError, OSError) as error:
        raise BackupError(str(error)) from error


def _preflight_restore(
    settings: Any,
    directory: Path,
    payload: Path,
    manifest: dict[str, Any],
) -> tuple[Path, Path]:
    """恢复前预检：把备份解包到独立 staging，完成数据库/场景/模型/材质校验。

    任何失败都抛 ``BackupError``，此时尚未触碰正式数据目录或数据库。
    """
    staging = directory / "staged"
    staged_db = directory / "staged.db"
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True, exist_ok=True, mode=0o700)
    staged_db.unlink(missing_ok=True)
    files = manifest.get("files") or {}
    try:
        with ZipFile(payload, "r") as archive:
            _extract_data_files(archive, staging, set(files.keys()) if isinstance(files, dict) else set())
            with archive.open(DB_NAME) as source, staged_db.open("wb") as destination:
                _copy_bounded(source, destination, limit=MAX_EXPANDED, what="数据库快照")
        os.chmod(staged_db, 0o600)
        _validate_database_file(staged_db)
        business = _validate_business_database(staged_db, settings)
        model_references = set(business["model_references"])
        model_references.update(_validate_backup_scenes(staging, manifest, restoring=True))
        from ..studio3d.models import validate_restored_models

        try:
            validate_restored_models(staging, model_references)
        except ValueError as error:
            raise BackupError(str(error)) from error
        _validate_backup_materials(settings, set(business["theme_references"]), staging / "assets")
        return staging, staged_db
    except BackupError:
        shutil.rmtree(staging, ignore_errors=True)
        staged_db.unlink(missing_ok=True)
        raise
    except (OSError, ValueError, TypeError, KeyError, zipfile.BadZipFile) as error:
        shutil.rmtree(staging, ignore_errors=True)
        staged_db.unlink(missing_ok=True)
        raise BackupError(f"备份恢复前校验失败：{error}") from error


def _required_tables() -> set[str]:
    from ...platform.core.db import models  # noqa: F401  # 注册模型到 Base.metadata  # pyright: ignore[reportUnusedImport]
    from ...platform.core.db.database import Base

    return set(Base.metadata.tables)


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
            connection.execute(f'DELETE FROM "{table}"')  # noqa: S608 - 表名来自常量白名单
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
                row = connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()  # noqa: S608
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
                count = connection.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()  # noqa: S608
            except sqlite3.Error:
                continue
            if count and int(count[0]) > 0:
                tables.append(str(name))
    return tables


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


def _verify_archive(archive: ZipFile, manifest: dict[str, Any]) -> None:
    names = set(archive.namelist())

    def _check(relative: str, meta: Any) -> None:
        if relative not in names:
            raise BackupError(f"备份缺少清单文件：{relative}")
        if not isinstance(meta, dict):
            raise BackupError(f"备份清单条目无效：{relative}")
        # 大小与摘要都必须存在：缺字段就静默跳过校验，会让「清单里只写个名字」的空文件通过全部校验 —— 对数据库条目而言，等于把整库换成空库后照报成功。
        raw_size = meta.get("size")
        if isinstance(raw_size, bool) or not isinstance(raw_size, (int, float)):
            raise BackupError(f"备份清单缺少文件大小：{relative}")
        expected_size = int(raw_size)
        if expected_size < 0:
            raise BackupError(f"备份清单缺少文件大小：{relative}")
        info = archive.getinfo(relative)
        if info.file_size != expected_size:
            raise BackupError(f"备份文件大小与清单不符：{relative}")
        expected_hash = str(meta.get("sha256") or "").lower()
        if not expected_hash:
            raise BackupError(f"备份清单缺少文件摘要：{relative}")
        digest = hashlib.sha256()
        with archive.open(relative) as reader:
            while True:
                chunk = reader.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
        if digest.hexdigest() != expected_hash:
            raise BackupError(f"备份文件摘要与清单不符：{relative}")

    database = manifest.get("database")
    if isinstance(database, dict) and database.get("name"):
        _check(str(database["name"]), database)
    _verify_manifest_files(manifest, _check)


def _verify_manifest_files(manifest: dict[str, Any], check: Any) -> None:
    """校验 ``manifest.files``（清单是外部输入，类型必须显式判）。"""
    files = manifest.get("files") or {}
    if not isinstance(files, dict):
        # ``files`` 写成 list / str 时 ``.items()`` 会抛 AttributeError，那不是 BackupError，API 层只会 500 且跳过临时目录清理。
        raise BackupError("备份清单的文件表无效。")
    for relative, meta in files.items():
        if _safe_relative(relative) is None:
            raise BackupError("备份清单含非法路径。")
        if not isinstance(meta, dict):
            raise BackupError(f"备份清单的文件条目无效：{relative}")
        check(relative, meta)


def read_manifest(payload: Path) -> dict[str, Any]:
    """读取并校验 zip 内 ``manifest.json`` 与文件清单。"""
    with ZipFile(payload, "r") as archive:
        names = set(archive.namelist())
        if MANIFEST_NAME not in names:
            raise BackupError("备份内容缺少 manifest.json。")
        encoded = archive.read(MANIFEST_NAME)
        if len(encoded) > MAX_JSON:
            raise BackupError("备份元数据过大。")
        manifest = json.loads(encoded.decode("utf-8"))
        if not isinstance(manifest, dict):
            raise BackupError("备份元数据无效。")
        if DB_NAME not in names:
            raise BackupError("备份缺少数据库快照。")
        _verify_archive(archive, manifest)
    return manifest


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
    try:
        with ZipFile(payload, "r") as archive, archive.open(DB_NAME) as source, stats_path.open("wb") as target:
            _copy_bounded(source, target, limit=MAX_EXPANDED, what="数据库快照")
        _validate_database_file(stats_path)
        counts = _database_counts(stats_path)
        restorable = _restorable_tables(stats_path)
    finally:
        stats_path.unlink(missing_ok=True)

    database = manifest.get("database") or {}
    files = manifest.get("files") or {}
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
        "hasSecrets": bool(manifest.get("hasSecrets")),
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


def validate_full_backup(value: dict[str, Any]) -> None:
    if not isinstance(value, dict):
        raise BackupError("备份元数据无效。")
    kind = value.get("kind")
    if kind != KIND:
        raise BackupError("不是 HomeOS 全量备份包。")
    try:
        format_version = int(value.get("formatVersion") or 0)
    except (TypeError, ValueError) as error:
        # 外部清单的字段类型不能假定：``"abc"`` / ``[]`` 会让 int() 抛 ValueError，而不是 BackupError，调用方的 400 分支与临时目录清理都会被跳过。
        raise BackupError("备份格式版本无效。") from error
    if format_version > FORMAT_VERSION:
        raise BackupError(f"备份格式版本 {format_version} 高于当前程序支持的 {FORMAT_VERSION}，请先升级程序。")
    database = value.get("database")
    if not isinstance(database, dict) or not database.get("name"):
        raise BackupError("备份缺少数据库快照。")


# 恢复（整库原样还原 + 数据文件替换）
def _recovery_root(settings: Any) -> Path:
    return settings.data_dir / RECOVERY_DIR


def _write_journal(rollback_dir: Path, journal: dict[str, Any]) -> None:
    (rollback_dir / RECOVERY_JOURNAL).write_text(json.dumps(journal, ensure_ascii=False), encoding="utf-8")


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
    from ..studio3d.json_validation import require_finite_json_value
    from ..studio3d.material_themes import validate_restored_themes
    from ..studio3d.materials import MaterialStore, validate_restored_materials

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

        # 补齐缺失的表并校验结构与完整性。metadata 来自组合根（src/schema_assembly.py）：platform 是叶子层，不持有模型清单。
        from ... import schema_assembly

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

        from ..studio3d.scene_cleanup import prune_scene_snapshots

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


async def refresh_runtime_after_restore(app: Any) -> None:
    """整库还原后重建内存态：会话缓存、系统配置、素材目录、HA 连接与授权缓存。

    会话缓存最先清：sessions 已是空表，旧 Cookie 在 TTL 内命中缓存仍算已登录，会被弹回首页。"""
    invalidate_session_cache(None)
    app_config = getattr(app.state, "app_config", None)
    reload_config = getattr(app_config, "reload_from_db", None)
    if callable(reload_config):
        try:
            reload_config()
        except Exception:
            logger.warning("还原后重载系统配置失败", exc_info=True)

    catalog = getattr(app.state, "asset_catalog", None)
    if catalog is not None and hasattr(catalog, "reload_user"):
        try:
            catalog.reload_user()
            # 内置目录也要重扫：还原可能换掉了 built_in_assets_dir 背后的内容，而单向 latch 会让旧目录一直生效（新增不出现、已删的仍解析得到）。
            reload_builtin = getattr(catalog, "reload_builtin", None)
            if callable(reload_builtin):
                reload_builtin()
        except Exception:
            logger.warning("还原后重载素材目录失败", exc_info=True)

    connector = getattr(app.state, "ha_connector", None)
    restart = getattr(connector, "restart", None)
    if inspect.iscoroutinefunction(restart):
        try:
            await restart()
        except Exception:
            logger.warning("还原后重连 Home Assistant 失败", exc_info=True)
    # 订阅集合按**旧库**算出来的：`restart` 只重连，不会摘掉旧实体。这里显式重置，否则恢复后仍在推旧设备的 state / 相机快照（「恢复后沿用旧内容」）。
    reset_ids = getattr(connector, "reset_persistent_entity_ids", None)
    if inspect.iscoroutinefunction(reset_ids):
        try:
            await reset_ids()
        except Exception:
            logger.warning("还原后重建关注实体集合失败", exc_info=True)
    # 相机快照是进程内缓存：库换了、HA 目标也可能换了，留着就是「新库配旧画面」。
    try:
        from ...api.ha.media_stream import camera_snapshot_cache, close_shared_media_clients

        camera_snapshot_cache.clear()
        # 共享的 HA 媒体连接也要断开：它绑着恢复前的 base_url + 令牌，继续复用等于拿旧凭据去拉新库的摄像头（刷新页面前一直失败，看起来像「摄像头又离线了」）。
        await close_shared_media_clients()
    except Exception:
        logger.warning("还原后清理相机快照缓存失败", exc_info=True)

    # 授权缓存也必须丢：整库换掉后进程内还留着还原前的 ``allows()`` 判定结果，直到2 秒 TTL 才自然过期。授权行本身已按「本机原样」写回（见 ``_apply_local_license``），这里只是让新库里的授权立刻生效，不需要重新激活。
    license_service = getattr(app.state, "license_service", None)
    invalidate_license = getattr(license_service, "invalidate_allow_cache", None)
    if callable(invalidate_license):
        try:
            invalidate_license()
        except Exception:
            logger.warning("还原后清理授权判定缓存失败", exc_info=True)


async def durable_work(function: Any, *args: Any, **kwargs: Any) -> Any:
    """「取消也不丢状态」的线程池执行：导出 / 素材 / 备份三处共用同一实现。"""
    return await _durable_work(function, *args, **kwargs)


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


__all__ = [
    "EXCLUDED_DB_TABLES",
    "HA_PRECISION_FIELDS",
    "JOB_TTL_SECONDS",
    "KIND",
    "MAX_ARCHIVE",
    "MAX_EXPANDED",
    "MAX_FILES",
    "REVISION_KEYS",
    "BackupCoordinator",
    "BackupError",
    "create_archive",
    "create_payload",
    "create_plain_archive",
    "decrypt_archive",
    "durable_work",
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
]
