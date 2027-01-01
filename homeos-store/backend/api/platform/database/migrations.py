"""HomeOS Store 数据库结构真源：**ORM 元数据**，不再有历史迁移链。

## 为什么只有一条基线

表结构由各业务模块下的 SQLAlchemy 模型定义，全新装机时 `create_all` 直接按模型
建库（`prepare_schema` → `run_migrations` 的 fresh 分支），**一条迁移都不执行**。
迁移链本身没有消费者。

现在只剩 **1 号基线**（空操作）：作用是给 `schema_migrations` 写一行可读记录，让「结构由谁
负责」在库里可见。后续结构变更从 2 号开始追加，规则与主应用 `homeos/backend/api/platform/database/migrations.py`
完全一致：

1. 版本号连续递增，从 2 开始；`checksum` 一旦发布不得修改（改了要加新版本号）；
2. `apply` 内**必须**用 `connection.execute()` 逐条执行 —— 不要用 `executescript()`，
3. 迁移必须幂等（`IF NOT EXISTS` / 先查 `PRAGMA table_info`）；
4. 同时改模型与迁移，并跑 `ops/scripts/maintenance/reset-schema-version.py --dry-run`。

## 升级到此版本的一次性动作

老库里留有 2–8 号记录时会因「记录的版本在当前代码中不存在」拒绝启动（刻意如此）。
处理方式只有一条 —— 先确认库结构与模型一致，再重置版本表：

```bash
node ops/shared/py.mjs ops/scripts/maintenance/reset-schema-version.py --app store --dry-run
node ops/shared/py.mjs ops/scripts/maintenance/reset-schema-version.py --app store
```
"""

from __future__ import annotations

import sqlite3
from typing import Any

from shared_py.persistence.schema_migrate import Migration, MigrationContext, noop_migration

#: 1 号基线：空操作。表结构由 ORM 模型负责（见模块说明）。
BASELINE_VERSION = 1
BASELINE_NAME = "baseline-0.8.8"
BASELINE_CHECKSUM = "s0001-baseline"


def _table_exists(connection: sqlite3.Connection, table: str) -> bool:
    row = connection.execute(
        "SELECT 1 FROM main.sqlite_master WHERE type='table' AND name=? LIMIT 1", (table,)
    ).fetchone()
    return row is not None


#: 2 号：发货邮件发送中抢占列（`license_email_claimed_at` / `license_email_claim_token`）。
#: 并发履约/后台重发靠「时间 + 令牌」CAS 抢占，超时未释放的标记可被回收。
def _order_license_email_claim(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "orders"):
        return
    existing = {row[1] for row in connection.execute("PRAGMA table_info(orders)")}
    if "license_email_claimed_at" not in existing:
        connection.execute("ALTER TABLE orders ADD COLUMN license_email_claimed_at DATETIME")
    if "license_email_claim_token" not in existing:
        connection.execute("ALTER TABLE orders ADD COLUMN license_email_claim_token VARCHAR(64)")


#: 3 号：orders.paid_at partial index（后台营收聚合按 paid_at 过滤 / 分窗，消除全表扫描）。
#: 与 models.py 的 ``ix_orders_paid_at`` 定义一一对应；IF NOT EXISTS 保证幂等（全新库由 ORM 先建好）。
def _order_paid_at_index(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "orders"):
        return
    connection.execute(
        "CREATE INDEX IF NOT EXISTS ix_orders_paid_at ON orders (paid_at) WHERE paid_at IS NOT NULL"
    )


#: 4 号：账号试用占用标记。就地升级会改写授权类型，必须单独持久化「已用过试用」。
def _account_trial_used_at(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "accounts"):
        return
    existing = {row[1] for row in connection.execute("PRAGMA table_info(accounts)")}
    if "trial_used_at" not in existing:
        connection.execute("ALTER TABLE accounts ADD COLUMN trial_used_at DATETIME")


#: 5 号：订单上下单时的邀请奖励比例快照。
def _order_referral_rate_snapshot(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "orders"):
        return
    existing = {row[1] for row in connection.execute("PRAGMA table_info(orders)")}
    if "referral_rate_percent" not in existing:
        connection.execute("ALTER TABLE orders ADD COLUMN referral_rate_percent FLOAT")


#: 6 号：邀请奖励补发状态 + 自动履约失败订单 keyset 查询索引。
def _order_referral_reward_retry_state(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "orders"):
        return
    existing = {row[1] for row in connection.execute("PRAGMA table_info(orders)")}
    if "referral_reward_attempts" not in existing:
        connection.execute(
            "ALTER TABLE orders ADD COLUMN referral_reward_attempts INTEGER NOT NULL DEFAULT 0"
        )
    if "referral_reward_next_retry_at" not in existing:
        connection.execute("ALTER TABLE orders ADD COLUMN referral_reward_next_retry_at DATETIME")
    if "referral_reward_skip_reason" not in existing:
        connection.execute(
            "ALTER TABLE orders ADD COLUMN referral_reward_skip_reason VARCHAR(64) NOT NULL DEFAULT ''"
        )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS ix_orders_fulfillment_retry "
        "ON orders (paid_at, id) "
        "WHERE status = 'fulfillment_failed' AND fulfillment_mode != 'manual'"
    )


MIGRATIONS: tuple[Migration, ...] = (
    Migration(BASELINE_VERSION, BASELINE_NAME, BASELINE_CHECKSUM, noop_migration),
    Migration(2, "order-license-email-claim", "s0002-email-claim", _order_license_email_claim),
    Migration(3, "order-paid-at-partial-index", "s0003-order-paid-at-index", _order_paid_at_index),
    Migration(4, "account-trial-used-at", "s0004-account-trial-used", _account_trial_used_at),
    Migration(5, "order-referral-rate-snapshot", "s0005-order-referral-rate", _order_referral_rate_snapshot),
    Migration(
        6,
        "order-referral-reward-retry-state",
        "s0006-order-referral-reward-retry",
        _order_referral_reward_retry_state,
    ),
)


__all__: list[Any] = [
    "BASELINE_CHECKSUM",
    "BASELINE_NAME",
    "BASELINE_VERSION",
    "MIGRATIONS",
]
