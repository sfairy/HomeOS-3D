"""启动期建库、迁移与结构自检。

启动顺序（两个后端一致）：
1. 迁移注册表把库带到当前版本（首次/旧库自动接管为基线）；
2. ORM 元数据补建新增的表与索引；
3. 核对库结构相对 ORM 没有缺口，再做完整性与外键校验。

迁移失败必须让启动失败；绝不空库重建或跳过版本。
"""

from __future__ import annotations

import logging

from sqlalchemy.schema import MetaData

from shared_py.persistence.schema_core import (
    IntegrityReport,
    SchemaError,
    ensure_schema,
    listed_index_names,
    missing_schema_objects,
    validate_database,
)
from shared_py.persistence.schema_migrate import run_migrations

from .migrations import MIGRATIONS
from ...config import Settings

# 名字必须落在 ``homeos`` 树下：控制台 handler 与运行日志缓冲只挂在这棵树与 uvicorn 上，用 ``__name__``（``api.platform.database.schema``）会一路传播到没有 handler 的 root，最终被 ``logging.lastResort`` 丢掉 —— INFO 级的迁移进度就这样整段消失。
LOGGER = logging.getLogger("homeos.platform.core.schema")


def _integrity_note(report: IntegrityReport) -> str:
    """体检强度的一句话来历：日志里得能看出「这次到底有没有逐页全查」。"""
    if report.pragma == "skipped":
        return "上次为干净关闭,已跳过逐页扫描"
    if report.clean_shutdown is None:
        return "显式指定强度"
    if report.clean_shutdown:
        return "上次为干净关闭"
    return "上次未干净关闭,故快速校验"


def prepare_schema(settings: Settings, *, metadata: MetaData, log_metadata: MetaData) -> None:
    from .database import Database
    from .log_database import LogDatabase, log_database_path, move_legacy_rows

    database = Database(settings.database_url)
    log_database = LogDatabase(settings.log_database_url)
    log_path = log_database_path(settings.data_dir)

    def _repair_missing_indexes(engine, target_metadata: MetaData) -> None:
        """``create_all`` 对已存在的表整表跳过，缺索引不会自动补；按元数据逐个补建缺失索引。"""
        from sqlalchemy import inspect

        inspector = inspect(engine)
        live_tables = set(inspector.get_table_names())
        for table in target_metadata.tables.values():
            if table.name not in live_tables or not table.indexes:
                continue
            live_indexes = listed_index_names(inspector, table.name)
            for index in table.indexes:
                if index.name and index.name not in live_indexes:
                    index.create(engine, checkfirst=True)

    def _create_schemas() -> None:
        ensure_schema(metadata, database.engine)
        ensure_schema(log_metadata, log_database.engine)
        _repair_missing_indexes(database.engine, metadata)
        _repair_missing_indexes(log_database.engine, log_metadata)

    try:
        report = run_migrations(
            database_path=settings.database_path,
            app="homeos",
            migrations=MIGRATIONS,
            create_schema=_create_schemas,
            data_dir=settings.data_dir,
            mode=settings.schema_mode,
            logger=LOGGER,
        )
        if report.applied:
            LOGGER.info(
                "迁移完成：v%s → v%s（本次执行 %s 条：%s）",
                report.from_version,
                report.to_version,
                len(report.applied),
                ", ".join(f"v{item}" for item in report.applied),
            )
        else:
            # 每次启动都是这个分支：库里已经是当前版本，没有待执行的迁移。
            LOGGER.info("已是最新：v%s（无需迁移）", report.to_version)
        if settings.schema_mode == "check":
            # check 是只读探测：不仅不能执行迁移，也不能用 create_all 顺手补表。
            missing = missing_schema_objects(database.engine, metadata)
            missing += missing_schema_objects(log_database.engine, log_metadata)
            if missing:
                raise SchemaError("check 模式发现库结构缺口（未做任何修改）：\n  - " + "\n  - ".join(missing))
        else:
            # 正常启动时库结构已完整：先只读检查，无缺口就不执行 create_all 的反射/DDL；
            # 仅当确实缺表/列/索引时才按需补建并复查，避免每次启动重复两轮建表检查。
            missing = missing_schema_objects(database.engine, metadata)
            missing += missing_schema_objects(log_database.engine, log_metadata)
            if missing:
                _create_schemas()
                missing = missing_schema_objects(database.engine, metadata)
                missing += missing_schema_objects(log_database.engine, log_metadata)
                if missing:
                    raise SchemaError("库结构与 ORM 元数据不一致：\n  - " + "\n  - ".join(missing))
            # 老库把日志行留在 ``homeos.db`` 里：搬到日志库后清空原表（表结构保留）。必须在两个库都建好表之后做，且分块提交 —— 大表（实测最坏 12M 行）中断后下次启动会从断点继续。
            moved = move_legacy_rows(settings.database_path, log_path, logger=LOGGER)
            if moved:
                LOGGER.info(
                    "日志库首次接管完成：%s",
                    "、".join(f"{table} {rows} 行" for table, rows in moved.items()),
                )
    finally:
        database.dispose()
        log_database.dispose()
    report = validate_database(settings.database_path, metadata.tables)
    # 体检强度与耗时写出来：默认档位按「上次是否干净关闭」自动选，日志里必须能看出这次是逐页全查还是轻量校验，否则「启动快了点」到底是运气还是改了档位说不清。
    LOGGER.info("数据库完整性体检通过:%s(%s),%.1f ms", report.pragma, _integrity_note(report), report.elapsed_ms)
    log_report = validate_database(settings.log_database_path, log_metadata.tables)
    LOGGER.info(
        "日志库完整性体检通过:%s(%s),%.1f ms",
        log_report.pragma,
        _integrity_note(log_report),
        log_report.elapsed_ms,
    )
