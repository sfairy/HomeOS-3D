from __future__ import annotations

import json
import logging
import sqlite3
from typing import Any

from shared_py.persistence.schema_migrate import Migration, MigrationContext, noop_migration

LOGGER = logging.getLogger("homeos.platform.core.migrations")

#: 1 号基线：空操作。表结构由 ORM 模型负责（见模块说明）。
BASELINE_VERSION = 1
BASELINE_NAME = "baseline-0.8.8"
BASELINE_CHECKSUM = "h0001-baseline"


#: 2 号：时序表的「未结束行」查询索引。``create_all`` 不会为已存在的表补索引，因此升级路径必须显式建（幂等）。
_TIMELINE_OPEN_INDEX_SQL = (
    "CREATE INDEX IF NOT EXISTS agent_context_timeline_open_idx ON agent_context_timeline (entityId, endedAt)"
)


def _table_exists(connection: sqlite3.Connection, table: str) -> bool:
    """表是否还在主库。

    日志 / 观测量的三张表已经搬到 ``homeos-logs.db``（见 ``log_database`` 模块）：
    全新库里主库**没有**这些表，而 ``ensure_schema(LogBase.metadata)`` 已经按模型建好了
    正确结构（含索引与唯一约束）。这些迁移只服务「升级上来的老库」，表不在就跳过 ——
    否则会在全新安装的第一步直接 ``no such table``。
    """
    row = connection.execute(
        "SELECT 1 FROM main.sqlite_master WHERE type='table' AND name=? LIMIT 1", (table,)
    ).fetchone()
    return row is not None


def _timeline_open_index(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "agent_context_timeline"):
        return
    connection.execute(_TIMELINE_OPEN_INDEX_SQL)


#: 3 号：事件日志的库级幂等索引。先按 ``(entityId, createdAt, stateDiff)`` 去重（保留最小 id），再建唯一索引；两步都幂等，重复执行不会失败。
_EVENT_LOG_DEDUPE_SQL = (
    "DELETE FROM event_logs WHERE id NOT IN (SELECT MIN(id) FROM event_logs GROUP BY entityId, createdAt, stateDiff)"
)
_EVENT_LOG_UNIQUE_INDEX_SQL = (
    "CREATE UNIQUE INDEX IF NOT EXISTS event_logs_entity_created_diff_uq ON event_logs (entityId, createdAt, stateDiff)"
)


def _event_log_dedupe(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    # 老库才有这张表；新库里它由 LogBase.metadata 直接建成带唯一索引的形状。
    if not _table_exists(connection, "event_logs"):
        return
    connection.execute(_EVENT_LOG_DEDUPE_SQL)
    connection.execute(_EVENT_LOG_UNIQUE_INDEX_SQL)


#: 4 号：事件统计表的 UTC 分桶索引。``event_log_stats_hourly`` 先有了 ``bucketKey`` / ``entityId`` 两条索引，``bucketUtc``的索引是后补的；而 ``create_all`` 对**已存在**的表整体跳过，不会补索引，于是老库启动时会卡在 ``prepare_schema`` 的结构自检（``缺索引 event_log_stats_hourly_utc_idx``）而拒绝启动。
_EVENT_STATS_UTC_INDEX_SQL = (
    "CREATE INDEX IF NOT EXISTS event_log_stats_hourly_utc_idx ON event_log_stats_hourly (bucketUtc)"
)


def _event_stats_utc_index(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "event_log_stats_hourly"):
        return
    connection.execute(_EVENT_STATS_UTC_INDEX_SQL)


#: 5 号：能耗日/月行的用能单位列（电 kWh / 燃气、水 m³）。加列而不是新建表：历史行全部是电，默认值 ``kWh`` 正好是它们的真实单位，不需要回填脚本。
_ENERGY_UNIT_COLUMNS: tuple[tuple[str, str], ...] = (
    ("energy_usage_daily", "unit"),
    ("energy_usage_monthly", "unit"),
)


def _energy_unit_columns(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    for table, column in _ENERGY_UNIT_COLUMNS:
        existing = {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
        if column not in existing:
            connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} VARCHAR(8) NOT NULL DEFAULT 'kWh'")


#: 6 号：能耗小时聚合表（峰谷计价的精确来源）。``create_all`` 只建**缺失的表**，所以升级路径必须显式建；``IF NOT EXISTS`` 保证与新库同形、重复执行不失败。
_ENERGY_HOURLY_SQL: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS energy_usage_hourly (
        id VARCHAR(36) NOT NULL PRIMARY KEY,
        entityId VARCHAR(255) NOT NULL,
        hour VARCHAR(16) NOT NULL,
        kwh FLOAT NOT NULL DEFAULT 0,
        unit VARCHAR(8) NOT NULL DEFAULT 'kWh',
        sampleCount INTEGER NOT NULL DEFAULT 0,
        updatedAt DATETIME NOT NULL,
        CONSTRAINT energy_usage_hourly_key UNIQUE (entityId, hour)
    )
    """,
    "CREATE INDEX IF NOT EXISTS energy_usage_hourly_hour_idx ON energy_usage_hourly (hour)",
)


def _energy_hourly_table(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    for statement in _ENERGY_HOURLY_SQL:
        connection.execute(statement)


#: 7 号：用水日用量表（用水「日用量异常」判定的数据源）。
_WATER_USAGE_SQL: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS water_usage_daily (
        id VARCHAR(36) NOT NULL PRIMARY KEY,
        entityId VARCHAR(255) NOT NULL,
        day VARCHAR(16) NOT NULL,
        cubicMeters FLOAT NOT NULL DEFAULT 0,
        sampleCount INTEGER NOT NULL DEFAULT 0,
        updatedAt DATETIME NOT NULL,
        CONSTRAINT water_usage_daily_key UNIQUE (entityId, day)
    )
    """,
    "CREATE INDEX IF NOT EXISTS water_usage_daily_day_idx ON water_usage_daily (day)",
)


def _water_usage_table(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    for statement in _WATER_USAGE_SQL:
        connection.execute(statement)


#: 8 号：删掉 ``event_logs`` 上与唯一索引重复的实体索引。
_EVENT_LOG_REDUNDANT_INDEX_SQL = "DROP INDEX IF EXISTS event_logs_entityId_createdAt_idx"


def _drop_event_log_redundant_index(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    connection.execute(_EVENT_LOG_REDUNDANT_INDEX_SQL)


#: 9 号：草稿实体引用派生表 + 两个高频过滤索引。
_PROJECT_DRAFT_REFS_SQL: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS project_draft_entity_refs (
        project_id VARCHAR(36) NOT NULL,
        entity_id VARCHAR(255) NOT NULL,
        PRIMARY KEY (project_id, entity_id),
        FOREIGN KEY (project_id) REFERENCES project_drafts (project_id) ON DELETE CASCADE
    )
    """,
    "CREATE INDEX IF NOT EXISTS ix_project_draft_entity_refs_entity_id ON project_draft_entity_refs (entity_id)",
)

_ADDITIONAL_INDEX_SQL: tuple[str, ...] = (
    "CREATE INDEX IF NOT EXISTS notifications_source_createdAt_idx ON notifications (source, createdAt)",
    "CREATE INDEX IF NOT EXISTS energy_usage_daily_day_idx ON energy_usage_daily (day)",
)


def _draft_entity_refs_table(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    for statement in _PROJECT_DRAFT_REFS_SQL:
        connection.execute(statement)
    for statement in _ADDITIONAL_INDEX_SQL:
        # 表可能还不存在（全新库先迁移后 create_all）：``IF NOT EXISTS`` 不覆盖「无此表」，这里先判存在性，避免在空库上 ``no such table``。
        table = statement.split(" ON ", 1)[1].split(" ", 1)[0]
        if _table_exists(connection, table):
            connection.execute(statement)

    # 回填：只在表为空时做一次。文档 JSON 是唯一真源，解析失败的行跳过（下次保存会补齐）。
    existing = connection.execute("SELECT COUNT(*) FROM project_draft_entity_refs").fetchone()[0]
    if existing:
        return
    # 延迟导入：迁移模块在启动早期被导入，避免把实体遍历的依赖一并拉进这条链路。
    from ..entity.refs import document_entity_ids

    rows = connection.execute("SELECT project_id, document_json FROM project_drafts").fetchall()
    payload: list[tuple[str, str]] = []
    for project_id, document_json in rows:
        try:
            document = json.loads(document_json)
        except (TypeError, ValueError) as error:  # fmt: skip
            LOGGER.warning("草稿文档 JSON 解析失败，回填跳过：project=%s（%s）", project_id, error)
            continue
        payload.extend((str(project_id), str(entity_id)) for entity_id in document_entity_ids(document))
    if payload:
        connection.executemany(
            "INSERT OR IGNORE INTO project_draft_entity_refs (project_id, entity_id) VALUES (?, ?)",
            payload,
        )


#: 10 号：家庭模式的分组归一 + 自动回落列。两件事都必须由迁移做，``create_all`` 只能给新库建列、补不了**已有数据**。
_MODE_ACTIVITY_NAME_HINTS: tuple[str, ...] = (
    "影音",
    "影院",
    "观影",
    "电影",
    "用餐",
    "吃饭",
    "会客",
    "清扫",
    "派对",
    "娱乐",
    "游戏",
    "k歌",
)
_MODE_ARRIVAL_TRIGGERS = ("lock_unlock", "arrive_home")
#: 到家类模式默认自动回落 20 分钟：够换鞋、开灯、放东西，又不至于一直挂着。
DEFAULT_ARRIVAL_SETTLE_MINUTES = 20


def _mode_is_activity(name: str) -> bool:
    lowered = name.lower()
    return any(hint in lowered for hint in _MODE_ACTIVITY_NAME_HINTS)


def _mode_implies_arrival(triggers: Any, config: Any) -> bool:
    """模式是否是「有人到家」：开锁/到家触发器，或布防 ``armed_home``。"""
    try:
        trigger_list = json.loads(triggers) if isinstance(triggers, str) and triggers else triggers
        action_list = json.loads(config) if isinstance(config, str) and config else config
    except (TypeError, ValueError):  # fmt: skip
        # 配置解析失败的模式不参与判定：宁可不动，也不要把用户数据改错。
        LOGGER.debug("家庭模式触发器/动作不是合法 JSON，跳过分组判定")
        return False
    if isinstance(trigger_list, list) and any(
        isinstance(item, dict) and item.get("type") in _MODE_ARRIVAL_TRIGGERS for item in trigger_list
    ):
        return True
    return isinstance(action_list, list) and any(
        isinstance(item, dict) and str(item.get("entity_id") or "").strip() == "armed_home" for item in action_list
    )


def _home_mode_settle_column(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "home_modes"):
        return
    columns = {row[1] for row in connection.execute("PRAGMA table_info(home_modes)")}
    if "settleMinutes" not in columns:
        connection.execute("ALTER TABLE home_modes ADD COLUMN settleMinutes INTEGER NOT NULL DEFAULT 0")
    _normalize_home_mode_groups(connection)


def _normalize_home_mode_groups(connection: sqlite3.Connection) -> None:
    """旧分组归一 + 同组多激活收敛；全部按主键更新，可重复执行。"""
    rows = connection.execute(
        "SELECT id, name, exclusiveGroup, isActive, priority, sortOrder, triggers, config FROM home_modes"
    ).fetchall()
    target_group: dict[str, str] = {}
    for mode_id, name, group, _active, _priority, _sort, _triggers, _config in rows:
        current = str(group or "default")
        if current == "comfort":
            current = "overlay" if _mode_is_activity(str(name or "")) else "default"
        target_group[str(mode_id)] = current

    # 先收敛激活态：同组只留「优先级最高、排序最前」的一条，避免更新分组时撞唯一索引。
    best: dict[str, tuple[int, int, str]] = {}
    active_ids: list[str] = []
    for mode_id, _name, _group, active, priority, sort, _triggers, _config in rows:
        if not active:
            continue
        active_ids.append(str(mode_id))
        key = (int(priority or 0), -int(sort or 0), str(mode_id))
        group = target_group[str(mode_id)]
        if group not in best or key > best[group]:
            best[group] = key
    keep = {key[2] for key in best.values()}
    for mode_id in active_ids:
        if mode_id not in keep:
            # 保留 deviceSnapshot：这些模式确实改过设备，用户需要能重试恢复。
            connection.execute("UPDATE home_modes SET isActive = 0 WHERE id = ?", (mode_id,))
            LOGGER.warning("家庭模式分组归一：同组存在多条激活，已停用 %s（快照保留）", mode_id)

    for mode_id, name, _group, _active, _priority, _sort, triggers, config in rows:
        connection.execute(
            "UPDATE home_modes SET exclusiveGroup = ? WHERE id = ? AND IFNULL(exclusiveGroup, '') <> ?",
            (target_group[str(mode_id)], str(mode_id), target_group[str(mode_id)]),
        )
        if target_group[str(mode_id)] == "overlay" or not _mode_implies_arrival(triggers, config):
            continue
        connection.execute(
            "UPDATE home_modes SET settleMinutes = ? WHERE id = ? AND IFNULL(settleMinutes, 0) = 0",
            (DEFAULT_ARRIVAL_SETTLE_MINUTES, str(mode_id)),
        )
        LOGGER.info("家庭模式「%s」已设置自动回落 %s 分钟", name, DEFAULT_ARRIVAL_SETTLE_MINUTES)


#: 11 号：把手动型的活动模式从 ``default`` 挪到 ``overlay``。
_ACTIVITY_TRIGGER_TYPES = ("time", "sun", "all_leave", "arrive_home", "lock_unlock", "calendar_away")


def _mode_is_manual_activity(name: Any, triggers: Any, config: Any) -> bool:
    if not _mode_is_activity(str(name or "")):
        return False
    try:
        action_list = json.loads(config) if isinstance(config, str) and config else config
        trigger_list = json.loads(triggers) if isinstance(triggers, str) and triggers else triggers
    except (TypeError, ValueError):  # fmt: skip
        # 配置解析失败的模式不参与判定：宁可不动，也不要把用户数据改错。
        LOGGER.debug("家庭模式触发器/动作不是合法 JSON，跳过分组判定")
        return False
    if isinstance(action_list, list) and any(
        isinstance(item, dict)
        and (str(item.get("kind") or "") == "security" or str(item.get("entity_id") or "").startswith("armed_"))
        for item in action_list
    ):
        return False
    if not isinstance(trigger_list, list):
        return True
    return all(isinstance(item, dict) and str(item.get("type") or "manual") == "manual" for item in trigger_list)


def _home_mode_activity_groups(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "home_modes"):
        return
    rows = connection.execute("SELECT id, name, exclusiveGroup, triggers, config FROM home_modes").fetchall()
    for mode_id, name, group, triggers, config in rows:
        if str(group or "default") != "default":
            continue
        if not _mode_is_manual_activity(name, triggers, config):
            continue
        connection.execute("UPDATE home_modes SET exclusiveGroup = 'overlay' WHERE id = ?", (str(mode_id),))
        LOGGER.info("家庭模式「%s」是手动活动，已归入叠加活动组", name)


#: 12 号：账号角色与显示名。
_USER_ROLE_COLUMNS: tuple[tuple[str, str], ...] = (
    ("role", "VARCHAR(16) NOT NULL DEFAULT 'ADMIN'"),
    ("displayName", "VARCHAR(64)"),
    ("avatarPreset", "VARCHAR(32)"),
)


def _user_role_columns(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "users"):
        return
    existing = {row[1] for row in connection.execute("PRAGMA table_info(users)")}
    for column, definition in _USER_ROLE_COLUMNS:
        if column not in existing:
            connection.execute(f"ALTER TABLE users ADD COLUMN {column} {definition}")
    # 老库里 role 可能被写成空串（手工插入 / 早期备份导入），统一收敛成 ADMIN。
    connection.execute("UPDATE users SET role = 'ADMIN' WHERE role IS NULL OR role = ''")


#: 13 号：WebPush 订阅归属。新增列 + 索引；历史行为 NULL（= 全局设备），推送时回退全量，不需要回填。
def _webpush_subscription_user(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "web_push_subscriptions"):
        return
    existing = {row[1] for row in connection.execute("PRAGMA table_info(web_push_subscriptions)")}
    if "userId" not in existing:
        connection.execute("ALTER TABLE web_push_subscriptions ADD COLUMN userId VARCHAR(36)")
    connection.execute(
        "CREATE INDEX IF NOT EXISTS web_push_subscriptions_userId_idx ON web_push_subscriptions (userId)"
    )


#: 14 号：智能音箱配对授权表。``create_all`` 只建缺失的表，升级路径必须显式建；``pairingHash`` 用**部分唯一索引**（``WHERE pairingHash IS NOT NULL``）表达「同一时刻只有一支未消费的配对码」——配对成功后该列置 NULL，普通 UNIQUE 会让多行 NULL 互相冲突。
_VOICE_DEVICE_SQL: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS voice_device_grants (
        id VARCHAR(36) NOT NULL PRIMARY KEY,
        memberId VARCHAR(36) NOT NULL,
        pairingHash VARCHAR(64),
        pairingExpires DATETIME,
        credentialHash VARCHAR(64),
        accessHash VARCHAR(64),
        accessExpires DATETIME,
        voiceGatewayId VARCHAR(96),
        voiceDeviceId VARCHAR(96),
        allowVoiceWakeWordAdd BOOLEAN NOT NULL DEFAULT 0,
        notifyMemberIds TEXT,
        lastUsedAt DATETIME,
        revokedAt DATETIME,
        createdAt DATETIME NOT NULL,
        FOREIGN KEY (memberId) REFERENCES users (id) ON DELETE CASCADE
    )
    """,
    (
        "CREATE UNIQUE INDEX IF NOT EXISTS voice_device_grants_pairing_uq "
        "ON voice_device_grants (pairingHash) WHERE pairingHash IS NOT NULL"
    ),
    "CREATE INDEX IF NOT EXISTS voice_device_grants_member_idx ON voice_device_grants (memberId)",
    (
        "CREATE INDEX IF NOT EXISTS voice_device_grants_device_idx "
        "ON voice_device_grants (voiceGatewayId, voiceDeviceId)"
    ),
)


def _voice_device_grants_table(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    for statement in _VOICE_DEVICE_SQL:
        connection.execute(statement)


def _notification_target_user(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    """15 号：给通知加收件人列。

    此前 ``notifications`` 没有收件人字段：``read-all`` / ``clear`` / ``delete`` 只要求
    登录，任何账号都能清空别人的个人提醒（含安防告警历史）。存量行一律置 NULL，
    语义是「全屋可见」——与升级前的实际行为一致，不会让历史通知突然消失。
    """
    if not _table_exists(connection, "notifications"):
        return
    existing = {row[1] for row in connection.execute("PRAGMA table_info(notifications)")}
    if "targetUserId" not in existing:
        connection.execute("ALTER TABLE notifications ADD COLUMN targetUserId VARCHAR(36)")
    connection.execute(
        "CREATE INDEX IF NOT EXISTS notifications_target_user_idx ON notifications (targetUserId)"
    )


#: 16 号：账号自定义头像列。头像存成 JPEG data URI（256×256，≤128KB，见 ``modules/auth/avatar_image.py``）；老库没有这一列时 ``create_all`` 不会补，升级必须显式 ALTER，否则启动自检直接失败。
def _user_avatar_image(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "users"):
        return
    existing = {row[1] for row in connection.execute("PRAGMA table_info(users)")}
    if "avatarImage" not in existing:
        connection.execute("ALTER TABLE users ADD COLUMN avatarImage TEXT")



#: 17 号：授权恢复两阶段操作日志（加密文本，不序列化到 API）。
def _license_recovery_attempt(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    if not _table_exists(connection, "license_state"):
        return
    existing = {row[1] for row in connection.execute("PRAGMA table_info(license_state)")}
    if "encrypted_recovery_attempt" not in existing:
        connection.execute("ALTER TABLE license_state ADD COLUMN encrypted_recovery_attempt TEXT")


#: 18 号：自动导图保存回执表（草稿保存时发布的导图预览批次）。
def _diagram_save_receipts_table(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS diagram_save_receipts (
            transaction_id VARCHAR(32) PRIMARY KEY,
            project_id VARCHAR(36) NOT NULL,
            payload_json TEXT NOT NULL DEFAULT '[]',
            state VARCHAR(16) NOT NULL DEFAULT 'published',
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS ix_diagram_save_receipts_project_id "
        "ON diagram_save_receipts (project_id)"
    )


#: 19 号：草稿场景 / 素材 / 交互绑定派生引用索引 + 首次回填。
_PROJECT_DRAFT_REF_INDEX_SQL: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS project_draft_scene_refs (
        project_id VARCHAR(36) NOT NULL,
        scene_id VARCHAR(255) NOT NULL,
        PRIMARY KEY (project_id, scene_id),
        FOREIGN KEY (project_id) REFERENCES project_drafts (project_id) ON DELETE CASCADE
    )
    """,
    (
        "CREATE INDEX IF NOT EXISTS ix_project_draft_scene_refs_scene_id "
        "ON project_draft_scene_refs (scene_id)"
    ),
    """
    CREATE TABLE IF NOT EXISTS project_draft_asset_refs (
        project_id VARCHAR(36) NOT NULL,
        asset_id VARCHAR(512) NOT NULL,
        PRIMARY KEY (project_id, asset_id),
        FOREIGN KEY (project_id) REFERENCES project_drafts (project_id) ON DELETE CASCADE
    )
    """,
    (
        "CREATE INDEX IF NOT EXISTS ix_project_draft_asset_refs_asset_id "
        "ON project_draft_asset_refs (asset_id)"
    ),
    """
    CREATE TABLE IF NOT EXISTS project_draft_binding_refs (
        project_id VARCHAR(36) NOT NULL,
        scene_id VARCHAR(255) NOT NULL DEFAULT '',
        floor_id VARCHAR(255) NOT NULL DEFAULT '',
        kind VARCHAR(32) NOT NULL DEFAULT '',
        ref_id VARCHAR(255) NOT NULL DEFAULT '',
        PRIMARY KEY (project_id, scene_id, floor_id, kind, ref_id),
        FOREIGN KEY (project_id) REFERENCES project_drafts (project_id) ON DELETE CASCADE
    )
    """,
    (
        "CREATE INDEX IF NOT EXISTS ix_project_draft_binding_refs_target "
        "ON project_draft_binding_refs (scene_id, floor_id, kind, ref_id)"
    ),
    (
        "CREATE INDEX IF NOT EXISTS ix_project_draft_binding_refs_identity "
        "ON project_draft_binding_refs (floor_id, kind, ref_id)"
    ),
    """
    CREATE TABLE IF NOT EXISTS project_draft_ref_index_state (
        id INTEGER PRIMARY KEY CHECK (id = 1)
    )
    """,
)


def _project_draft_reference_indexes(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    for statement in _PROJECT_DRAFT_REF_INDEX_SQL:
        connection.execute(statement)
    if connection.execute("SELECT 1 FROM project_draft_ref_index_state WHERE id = 1").fetchone():
        return
    if not _table_exists(connection, "project_drafts"):
        # 全新库先迁移后 create_all：空库直接标记已回填，后续写入由业务侧维护索引。
        connection.execute("INSERT OR IGNORE INTO project_draft_ref_index_state (id) VALUES (1)")
        return

    # 提取规则归 modules/studio/studio3d 维护：由组合根在 prepare_schema 前注册，platform 不反向 import modules。
    from .draft_ref_hooks import get_draft_ref_extractor

    extractor = get_draft_ref_extractor()
    if extractor is None:
        LOGGER.warning("草稿引用提取器未注册，跳过引用索引回填（不写完成标记，下次启动会重试）")
        return
    from ..entity.refs import document_entity_ids

    rows = connection.execute("SELECT project_id, document_json FROM project_drafts").fetchall()
    entity_payload: list[tuple[str, str]] = []
    scene_payload: list[tuple[str, str]] = []
    asset_payload: list[tuple[str, str]] = []
    binding_payload: list[tuple[str, str, str, str, str]] = []
    corrupt = False
    for project_id, document_json in rows:
        try:
            document = json.loads(document_json)
            if not isinstance(document, dict):
                raise ValueError("dashboard document must be an object")
        except (TypeError, ValueError) as error:  # fmt: skip
            LOGGER.warning("草稿文档 JSON 解析失败，引用索引回填留待后续修复：project=%s（%s）", project_id, error)
            corrupt = True
            continue
        pid = str(project_id)
        scene_ids, asset_ids, binding_ids = extractor(document)
        entity_payload.extend((pid, str(entity_id)) for entity_id in document_entity_ids(document))
        scene_payload.extend((pid, scene_id) for scene_id in scene_ids)
        asset_payload.extend((pid, asset_id) for asset_id in asset_ids)
        binding_payload.extend(
            (pid, scene_id, floor_id, kind, ref_id)
            for scene_id, floor_id, kind, ref_id in binding_ids
        )
    if corrupt:
        # 有草稿解析失败时不写回填标记：运行时保持 fail-closed，回退全表扫描直到草稿被修复/重存。
        return
    if entity_payload:
        connection.executemany(
            "INSERT OR IGNORE INTO project_draft_entity_refs (project_id, entity_id) VALUES (?, ?)",
            entity_payload,
        )
    if scene_payload:
        connection.executemany(
            "INSERT OR IGNORE INTO project_draft_scene_refs (project_id, scene_id) VALUES (?, ?)",
            scene_payload,
        )
    if asset_payload:
        connection.executemany(
            "INSERT OR IGNORE INTO project_draft_asset_refs (project_id, asset_id) VALUES (?, ?)",
            asset_payload,
        )
    if binding_payload:
        connection.executemany(
            "INSERT OR IGNORE INTO project_draft_binding_refs "
            "(project_id, scene_id, floor_id, kind, ref_id) VALUES (?, ?, ?, ?, ?)",
            binding_payload,
        )
    connection.execute("INSERT OR IGNORE INTO project_draft_ref_index_state (id) VALUES (1)")


#: 21 号：成员别名/App 广播权限、语音终端位置与跨房传话权限、传话审计表、任务服务端 meta 与运行租约。
_USER_INTERCOM_COLUMNS: tuple[tuple[str, str], ...] = (
    ("aliases", "TEXT"),
    ("allowAppIntercom", "BOOLEAN NOT NULL DEFAULT 1"),
)

_VOICE_INTERCOM_COLUMNS: tuple[tuple[str, str], ...] = (
    ("areaId", "VARCHAR(96)"),
    ("roomLabel", "VARCHAR(32)"),
    ("isSharedDevice", "BOOLEAN NOT NULL DEFAULT 0"),
    ("allowSpeakerIntercom", "BOOLEAN NOT NULL DEFAULT 0"),
    ("allowReceiveIntercom", "BOOLEAN NOT NULL DEFAULT 1"),
    ("quietHoursMuted", "BOOLEAN NOT NULL DEFAULT 0"),
)

_SPEAKER_INTERCOM_AUDIT_SQL = (
    """
    CREATE TABLE IF NOT EXISTS speaker_intercom_audits (
        id VARCHAR(36) NOT NULL PRIMARY KEY,
        originVoiceDeviceId VARCHAR(96),
        originMemberId VARCHAR(36),
        originChannel VARCHAR(32) NOT NULL DEFAULT 'web',
        targetScope VARCHAR(16) NOT NULL DEFAULT 'others',
        targetSummary VARCHAR(128),
        resolvedDeviceIds TEXT,
        outcome VARCHAR(32) NOT NULL DEFAULT 'failed',
        textDigest VARCHAR(96) NOT NULL DEFAULT '',
        createdAt DATETIME NOT NULL
    )
    """,
    (
        "CREATE INDEX IF NOT EXISTS speaker_intercom_audits_createdAt_idx "
        "ON speaker_intercom_audits (createdAt)"
    ),
)

_SCHEDULED_TASK_INTERCOM_COLUMNS: tuple[tuple[str, str], ...] = (
    ("meta", "TEXT NOT NULL DEFAULT '{}'"),
    ("runningSince", "DATETIME"),
)


def _add_missing_columns(
    connection: sqlite3.Connection, table: str, columns: tuple[tuple[str, str], ...]
) -> None:
    if not _table_exists(connection, table):
        return
    existing = {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
    for column, definition in columns:
        if column not in existing:
            connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def _speaker_intercom_alignment(connection: sqlite3.Connection, _context: MigrationContext) -> None:
    """21 号：音箱广播与传话对齐所需列与审计表（幂等）。"""
    _add_missing_columns(connection, "users", _USER_INTERCOM_COLUMNS)
    _add_missing_columns(connection, "voice_device_grants", _VOICE_INTERCOM_COLUMNS)
    for statement in _SPEAKER_INTERCOM_AUDIT_SQL:
        connection.execute(statement)
    _add_missing_columns(connection, "agent_scheduled_tasks", _SCHEDULED_TASK_INTERCOM_COLUMNS)


MIGRATIONS: tuple[Migration, ...] = (
    Migration(BASELINE_VERSION, BASELINE_NAME, BASELINE_CHECKSUM, noop_migration),
    Migration(2, "agent-timeline-open-index", "h0002-timeline-open-index", _timeline_open_index),
    Migration(3, "event-log-dedupe-unique", "h0003-event-log-unique", _event_log_dedupe),
    Migration(4, "event-stats-utc-index", "h0004-event-stats-utc-index", _event_stats_utc_index),
    Migration(5, "energy-usage-unit", "h0005-energy-usage-unit", _energy_unit_columns),
    Migration(6, "energy-usage-hourly", "h0006-energy-usage-hourly", _energy_hourly_table),
    Migration(7, "water-usage-daily", "h0007-water-usage-daily", _water_usage_table),
    Migration(8, "event-log-drop-redundant-index", "h0008-event-log-drop-dup-index", _drop_event_log_redundant_index),
    Migration(9, "draft-entity-refs-and-indexes", "h0009-draft-refs", _draft_entity_refs_table),
    Migration(10, "home-mode-settle-and-groups", "h0010-mode-settle-groups", _home_mode_settle_column),
    Migration(11, "home-mode-activity-groups", "h0011-mode-activity-groups", _home_mode_activity_groups),
    Migration(12, "user-role-and-profile", "h0012-user-role", _user_role_columns),
    Migration(13, "webpush-subscription-user", "h0013-webpush-user", _webpush_subscription_user),
    Migration(14, "voice-device-grants", "h0014-voice-device-grants", _voice_device_grants_table),
    Migration(15, "notification-target-user", "h0015-notification-target", _notification_target_user),
    Migration(16, "user-avatar-image", "h0016-user-avatar", _user_avatar_image),
    Migration(17, "license-recovery-attempt", "h0017-license-recovery-attempt", _license_recovery_attempt),
    Migration(18, "diagram-save-receipts", "h0018-diagram-save-receipts", _diagram_save_receipts_table),
    Migration(
        19,
        "draft-reference-indexes",
        "h0019-draft-reference-indexes",
        _project_draft_reference_indexes,
    ),
    Migration(
        20,
        "draft-binding-ref-identity-index",
        "h0020-draft-binding-ref-identity-index",
        _project_draft_reference_indexes,
    ),
    Migration(
        21,
        "speaker-intercom-alignment",
        "h0021-speaker-intercom-alignment",
        _speaker_intercom_alignment,
    ),
)


__all__ = [
    "BASELINE_CHECKSUM",
    "BASELINE_NAME",
    "BASELINE_VERSION",
    "MIGRATIONS",
]
