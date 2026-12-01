#!/usr/bin/env python3
"""通知收件人隔离自检。

回归背景：``notifications`` 表没有收件人字段，``read-all`` / ``clear`` / ``delete``
只要求登录 —— 任何账号都能清空别人的个人提醒（含安防告警历史）。「发到手机」的语义
此前只在 WebPush 那一侧成立。

15 号迁移加了 ``targetUserId``：``NULL`` = 全屋可见，否则只有该用户可见。这里钉住：

- 可见性条件（列表 / 已读 / 删除 / 清空）都按收件人过滤；
- ``targetUserIds`` 只有一个用户时落到实体行，多个/缺失时为 NULL；
- 存量行（NULL）升级后行为不变。
"""

from __future__ import annotations

import sqlite3

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.notification.dispatch import _single_target_user
from homeos.backend.src.domains.notification.service import NotificationService
from homeos.backend.src.platform.core.db.migrations import (
    MIGRATIONS,
    _notification_target_user,
)
from homeos.backend.src.schema_assembly import main_metadata


def test_single_target_user() -> None:
    check("字符串收件人", _single_target_user("u-1") == "u-1")
    check("单元素数组收件人", _single_target_user(["u-1"]) == "u-1")
    check("多用户 → None（全屋）", _single_target_user(["u-1", "u-2"]) is None)
    check("空值 → None", _single_target_user(None) is None and _single_target_user([]) is None)
    check("空白字符串 → None", _single_target_user("   ") is None)


def test_visible_condition_shape() -> None:
    """可见性条件必须是「NULL 或本用户」，不能是「等于本用户」（会把全屋通知藏掉）。"""
    anonymous = NotificationService._visible_to(None)
    owned = NotificationService._visible_to("u-1")
    anon_sql = str(anonymous.compile(compile_kwargs={"literal_binds": True}))
    owned_sql = str(owned.compile(compile_kwargs={"literal_binds": True}))
    check("匿名只看全屋", "IS NULL" in anon_sql and "u-1" not in anon_sql)
    check("登录用户看全屋 + 自己", "IS NULL" in owned_sql and "u-1" in owned_sql)


def test_migration_present() -> None:
    versions = [migration.version for migration in MIGRATIONS]
    check("15 号迁移已登记", 15 in versions, str(versions[-3:]))
    names = {migration.name for migration in MIGRATIONS}
    check("迁移名可辨识", "notification-target-user" in names)


def test_target_user_index_name_matches_migration() -> None:
    """ORM 的索引名必须与 15 号迁移建出的一致。

    回归背景：``targetUserId`` 曾用 ``index=True``（默认索引名
    ``ix_notifications_targetUserId``），而 15 号迁移建的是
    ``notifications_target_user_idx``。老库里 ``notifications`` 表早已存在，
    ``create_all`` 只建缺失的表、不给已存在的表补索引，于是启动自检判
    「``notifications`` 缺索引 ``ix_notifications_targetUserId``」并拒绝启动。
    """
    orm_names = {index.name for index in main_metadata().tables["notifications"].indexes}
    connection = sqlite3.connect(":memory:")
    try:
        connection.execute("CREATE TABLE notifications (id VARCHAR(36) NOT NULL PRIMARY KEY)")
        _notification_target_user(connection, None)  # type: ignore[arg-type]
        migrated_names = {
            row[1] for row in connection.execute("PRAGMA index_list('notifications')")
        }
    finally:
        connection.close()
    check(
        "收件人索引名 ORM 与迁移一致",
        "notifications_target_user_idx" in orm_names
        and "notifications_target_user_idx" in migrated_names,
        f"orm={sorted(orm_names)} migrated={sorted(migrated_names)}",
    )


def main() -> int:
    test_single_target_user()
    test_visible_condition_shape()
    test_migration_present()
    test_target_user_index_name_matches_migration()
    report("通知收件人隔离")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
