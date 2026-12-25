"""备份数据库/场景/素材校验与恢复预检。"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import sqlite3
import zipfile
from contextlib import closing
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any
from uuid import uuid4
from zipfile import ZipFile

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
from .scope import (
    DB_NAME,
    MAX_EXPANDED,
)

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
    "_INT64_MAX",
    "BackupError",
    "_backups_prefix_in_data_dir",
    "_copy_bounded",
    "_extract_data_files",
    "_hash",
    "_now_iso",
    "_overlaps_backups_dir",
    "_remove_sidecars",
    "_report_progress",
    "_resolved",
    "_safe_relative",
    "_sync_directory",
    "backup_busy_payload",
]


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
    from ...platform.database import models as _models  # noqa: F401  # pyright: ignore[reportUnusedImport]  # 注册 SQLAlchemy 表结构
    from ...platform.database.database import Base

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

    from ..home_assistant.ha.integration.schema import HAConnectionInput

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

    from ..dashboard.panel.schema import CustomPopup
    from ...platform.config.json_validation import require_finite_json_value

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
    from ..studio.studio3d.lighting import LIGHT_REGION_ARCHIVE, valid_light_region_overrides
    from ...platform.config.json_validation import require_finite_json_value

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

    from ..studio.studio3d.studio_draft import normalize_legacy_ids, validate_studio_scene
    from ...platform.config.json_validation import require_finite_json_value
    from ...platform.contracts.scene_components import scene_model_ids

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

    from ..dashboard.panel.asset_refs import material_theme_ids_in_document
    from ..dashboard.panel.schema import validate_panel_document
    from ...platform.config.json_validation import require_finite_json_value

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

    from ..studio.studio3d.studio_draft import normalize_legacy_ids, validate_studio_scene
    from ...platform.config.json_validation import require_finite_json_value
    from ...platform.contracts.scene_components import scene_model_ids
    from ...platform.http.asset_paths import UPLOAD_CONTENT_TYPES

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
    from ..studio.studio3d.material_themes import validate_restored_themes
    from ..studio.studio3d.materials import MaterialStore, validate_restored_materials_strict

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
        from ..studio.studio3d.models import validate_restored_models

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
    from ...platform.database import models  # noqa: F401  # 注册模型到 Base.metadata  # pyright: ignore[reportUnusedImport]
    from ...platform.database.database import Base

    return set(Base.metadata.tables)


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
    if format_version < FORMAT_VERSION:
        raise BackupError(f"备份格式版本 {format_version} 低于当前程序支持的 {FORMAT_VERSION}，请用当前版本重新导出。")
    database = value.get("database")
    if not isinstance(database, dict) or not database.get("name"):
        raise BackupError("备份缺少数据库快照。")
