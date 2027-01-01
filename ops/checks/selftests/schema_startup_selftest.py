#!/usr/bin/env python3
"""启动期 schema 准备自检：干净库重启不重复建表、缺口按需修复、check 模式只读拒绝。"""

from __future__ import annotations

import os
import sqlite3
import tempfile
from pathlib import Path

from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

ensure_repo_on_path()


def _prepare_counts(settings, metadata, log_metadata, schema_module):
    """执行 prepare_schema 并返回 ensure_schema 调用次数（主库/日志库各算一次）。"""
    calls: list[int] = []
    original_ensure = schema_module.ensure_schema

    def counting_ensure(target_metadata, engine):
        calls.append(1)
        return original_ensure(target_metadata, engine)

    schema_module.ensure_schema = counting_ensure
    try:
        schema_module.prepare_schema(
            settings, metadata=metadata, log_metadata=log_metadata
        )
    finally:
        schema_module.ensure_schema = original_ensure
    return len(calls)


def _missing(settings, metadata):
    from sqlalchemy import create_engine

    from homeos.backend.api.platform.database.schema import missing_schema_objects

    engine = create_engine(settings.database_url)
    try:
        return missing_schema_objects(engine, metadata)
    finally:
        engine.dispose()


def main() -> int:
    from homeos.backend.api import schema_assembly
    from homeos.backend.api.config import Settings
    from homeos.backend.api.platform.database import schema as schema_module
    from homeos.backend.api.platform.database.schema import (
        SchemaError,
        prepare_schema,
    )

    metadata = schema_assembly.main_metadata()
    log_metadata = schema_assembly.log_metadata()

    # 测试隔离：避免外部 HOMEOS_DATABASE_URL 覆盖临时库路径。
    old_database_url = os.environ.pop("HOMEOS_DATABASE_URL", None)
    try:
        with tempfile.TemporaryDirectory() as tmp:
            settings = Settings(data_dir=Path(tmp))

            # ── 1. 全新库首次启动：仅 run_migrations 内的 bootstrap 各建一次主/日志库 ──
            calls = _prepare_counts(settings, metadata, log_metadata, schema_module)
            check("全新库首次启动只建表一次（主库 + 日志库）", calls == 2, str(calls))
            check("全新库准备后无结构缺口", not _missing(settings, metadata))

            # ── 2. 干净库重启：不应再调用 ensure_schema ──
            calls = _prepare_counts(settings, metadata, log_metadata, schema_module)
            check("干净库重启 ensure_schema 调用 0 次", calls == 0, str(calls))

            # ── 3. 缺表按需修复：检查到缺口后补建一次并复查通过 ──
            table_name = min(metadata.tables)
            with sqlite3.connect(settings.database_path) as connection:
                connection.execute(f'DROP TABLE "{table_name}"')
                connection.commit()
            check("先确认缺表缺口可被检测", bool(_missing(settings, metadata)))
            calls = _prepare_counts(settings, metadata, log_metadata, schema_module)
            check("缺表时按需调用 ensure_schema 一次", calls == 2, str(calls))
            check("缺表修复后结构无缺口", not _missing(settings, metadata))

            # ── 4. 缺索引按需修复 ──
            index_name = next(
                index.name
                for table in metadata.tables.values()
                for index in table.indexes
                if index.name
            )
            with sqlite3.connect(settings.database_path) as connection:
                connection.execute(f'DROP INDEX "{index_name}"')
                connection.commit()
            check("先确认缺索引缺口可被检测", bool(_missing(settings, metadata)))
            calls = _prepare_counts(settings, metadata, log_metadata, schema_module)
            check("缺索引时按需调用 ensure_schema 一次", calls == 2, str(calls))
            check("缺索引修复后结构无缺口", not _missing(settings, metadata))

            # ── 5. check 模式：发现缺口拒绝启动且不写库、不调用 ensure_schema ──
            with sqlite3.connect(settings.database_path) as connection:
                connection.execute(f'DROP TABLE "{table_name}"')
                connection.commit()
            check_settings = Settings(data_dir=Path(tmp), schema_mode="check")
            calls_during_check: list[int] = []
            original_ensure = schema_module.ensure_schema
            schema_module.ensure_schema = lambda *args, **kwargs: calls_during_check.append(1)
            try:
                raised: Exception | None = None
                try:
                    prepare_schema(
                        check_settings, metadata=metadata, log_metadata=log_metadata
                    )
                except SchemaError as error:
                    raised = error
                check("check 模式缺口抛出 SchemaError", raised is not None)
                check(
                    "check 模式错误信息提示未修改",
                    raised is not None and "未做任何修改" in str(raised),
                )
                check(
                    "check 模式不调用 ensure_schema",
                    calls_during_check == [],
                    str(calls_during_check),
                )
            finally:
                schema_module.ensure_schema = original_ensure
            with sqlite3.connect(settings.database_path) as connection:
                present = connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                    (table_name,),
                ).fetchone()
            check("check 模式未创建缺失表", present is None)

        # ── 6. 全新库 check 模式同样拒绝且不创建主库 ──
        with tempfile.TemporaryDirectory() as tmp:
            check_settings = Settings(data_dir=Path(tmp), schema_mode="check")
            fresh_raised = False
            try:
                prepare_schema(
                    check_settings, metadata=metadata, log_metadata=log_metadata
                )
            except Exception as error:  # MigrationPending / SchemaError 均属只读拒绝
                fresh_raised = "待执行迁移" in str(error) or "尚未创建" in str(error)
            check("全新库 check 模式只读拒绝", fresh_raised)
            check("全新库 check 模式未创建主库", not check_settings.database_path.exists())
    finally:
        if old_database_url is not None:
            os.environ["HOMEOS_DATABASE_URL"] = old_database_url

    report("数据库启动 schema 按需修复")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
