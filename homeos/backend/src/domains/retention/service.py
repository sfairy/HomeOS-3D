"""数据库历史保留清理服务（对齐 ``common/database/retention.service.ts`` 的面板/清理能力）。

当前实现聚焦「数据保留」设置面板所需的读取接口与一次性清理：
- 各表保留策略（配置键 / 物理表名 / 中文显示名 / 生效保留天数）；
- 最近一次清理统计（RuntimeKv 持久化）；
- 各表估算行数（sqlite_stat1 / MAX(rowid)，不做全表 COUNT）；
- 按表更新保留天数；
- :meth:`DatabaseRetentionService.run_cleanup` 分批删除 5 张业务表的历史记录。

定时调度（首次延迟 + 周期）由 :meth:`DatabaseRetentionService.start_schedule` 在 app
生命周期内接入；同时保留 :meth:`DatabaseRetentionService.run_cleanup` 作为一次性同步入口。
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, literal_column, select, text

from homeos_shared.clock import naive_utc_now

from ..logs.event_stats_rollup import backfill_missing_bucket_utc, prune_before
from ...platform.core.db.log_database import LOG_TABLE_NAMES
from ...platform.core.db.models import (
    AgentContextTimeline,
    EnergyUsageHourly,
    EventLog,
    Notification,
    SecurityEvent,
)
from ...platform.core.db.retention import (
    RETENTION_DAYS_MAX,
    RETENTION_TABLE_KEYS,
    RETENTION_TABLE_LABELS,
    RETENTION_TABLE_NAMES,
)
from ...platform.core.db.runtime_kv import load_runtime_kv, persist_runtime_kv
from ...platform.core.db.water_usage_model import WaterUsageDaily
from ...platform.core.http.errors import BusinessException, ErrorCode
from ...platform.core.runtime.task_control import cancel_task

logger = logging.getLogger("homeos.retention")

RETENTION_STATS_STORAGE_ID = "retention-last-cleanup"

#: 数据库维护互斥锁（对齐 Nest ``DB_MAINTENANCE_LOCK_KEY``）。
DB_MAINTENANCE_LOCK_KEY = "db-maintenance"
#: 维护锁 TTL（30 分钟，覆盖整轮清理）。
DB_MAINTENANCE_LOCK_TTL_MS = 30 * 60_000

#: 单表单轮最多删多少批：写入方持续产生「已过保留期」的行时，删除循环否则永不返回，
#: 会把维护锁一直占着、面板也永远拿不到结果。
_MAX_DELETE_BATCHES = 10_000
#: 单表单轮清理的时间上限（秒）：到点先在批次之间收尾，剩下的留给下一轮。
_DELETE_TIME_BUDGET = 120.0

#: 清理后附加维护策略（B14）：
#: - ``incremental``（默认）：``PRAGMA incremental_vacuum`` + ``PRAGMA optimize`` +
#:   ``ANALYZE event_logs`` + 被动 WAL checkpoint。只把删除留下的空闲页还给文件系统，
#:   不重写整库、不长时间持锁。前提是库的 auto_vacuum=INCREMENTAL；老库是 0 时会
#:   自动跳过并告警一次（需一次性 ``PRAGMA auto_vacuum=INCREMENTAL; VACUUM``）；
#: - ``light``：不做增量回收，只 optimize/analyze/checkpoint —— **不还任何空间**，
#:   原先的默认值，日志库因此长期沉淀空洞（实测 1.4 GB 里 768 MB 是空洞）；
#: - ``full``：旧行为，整库 ``VACUUM``（排障/手动维护时用）；
#: - ``off``：只删数据，不做任何附加维护。
RETENTION_VACUUM_MODE_ENV = "HOMEOS_RETENTION_VACUUM_MODE"
RETENTION_VACUUM_MIN_ROWS_ENV = "HOMEOS_RETENTION_VACUUM_MIN_ROWS"
#: 本轮删除达到多少行才触发附加维护（默认 1000 行）。
DEFAULT_VACUUM_MIN_ROWS = 1000
#: 未配置时的维护策略：``incremental``。
#:
#: 为什么不再默认 ``light``：light 只做 optimize/analyze/checkpoint，**一行空间都不还**。
#: 而日志库的体积主体是设备时序（170 万行 / 1.4 GB 量级），保留策略每轮删数千行，
#: 空闲页于是永久沉淀——实测一个 1.4 GB 的库里有 768 MB 是空洞（占 49.7%）。
#: incremental 只在 auto_vacuum≠0 的库上执行（老库由 ``_auto_vacuum_ready`` 拦下并告警），
#: 且不重写整库、不长时间持锁，因此把它作为默认。
DEFAULT_VACUUM_MODE = "incremental"
_VACUUM_MODES = frozenset({"light", "incremental", "full", "off"})

_RETENTION_MODELS: dict[str, tuple[Any, str, str]] = {
    # (ORM 模型, 物理表名, 时间列)。时间列不能统一假设成 ``createdAt``：
    # 时序表用的是 ``changedAt``，写错名字会让清理静默删 0 行。
    "eventLog": (EventLog, "event_logs", "createdAt"),
    "notification": (Notification, "notifications", "createdAt"),
    "securityEvent": (SecurityEvent, "security_events", "createdAt"),
    "deviceTimeline": (AgentContextTimeline, "agent_context_timeline", "changedAt"),
}

#: 日志库（log DB）里的表：附加维护跑在 ``_log_session_factory`` 那个库上，所以触发量
#: 只能统计这几张表。``notification`` 在主库，不算进来。
#: 为什么必须含 ``deviceTimeline``：它才是日志库的体积主体（实测 170 万行 / 1.4 GB），
#: 而 ``eventLog`` 只有万行级。只盯着 eventLog 时，时序表的删除（每轮数千行）永远
#: 达不到 1000 行阈值 → 附加维护从不执行 → 删除留下的空闲页永久沉淀。
_LOG_DB_RETENTION_KEYS: tuple[str, ...] = ("eventLog", "securityEvent", "deviceTimeline")

#: 清理结果里的键 → 中文短名。直接打 ``dict`` 会变成 ``{'eventLog': 1}``，
#: 读日志的人还得在脑子里翻译一遍键名。
_CLEANUP_LABELS: dict[str, str] = {
    "eventLog": "事件日志",
    "notification": "通知记录",
    "securityEvent": "安防事件",
    "deviceTimeline": "设备时序",
    "notificationCooldownPruned": "通知冷却条目",
}


def _describe_counts(values: dict[str, Any], unit: str, fallback: str) -> str:
    """把计数表写成「事件日志 6 条、安防事件 2 条」，非正整数项忽略。"""
    parts = []
    for key, value in values.items():
        try:
            count = int(value)
        except (TypeError, ValueError):  # fmt: skip
            continue
        if count <= 0:
            continue
        parts.append(f"{_CLEANUP_LABELS.get(key, key)} {count} {unit}")
    return "、".join(parts) or fallback


def _describe_deleted(deleted: dict[str, Any]) -> str:
    """把清理计数表写成「事件日志 6 条、安防事件 2 条」。"""
    return _describe_counts(deleted, "条", "无明细")


def _describe_retention(days: dict[str, Any]) -> str:
    """把保留策略写成「事件日志 7 天、安防事件 30 天」，避免直接打 dict repr。"""
    return _describe_counts(days, "天", "未更改")


def parse_positive_int(raw: Any) -> int | None:
    if raw is None or raw == "":
        return None
    try:
        n = int(float(raw))
    except (TypeError, ValueError):  # fmt: skip
        return None
    return n if n > 0 else None


def resolve_positive_int(from_config: Any, env_keys: list[str], fallback: int) -> int:
    if isinstance(from_config, (int, float)) and not isinstance(from_config, bool) and from_config > 0:
        return int(from_config)
    for key in env_keys:
        found = parse_positive_int(os.environ.get(key))
        if found is not None:
            return found
    return fallback


def resolve_vacuum_mode() -> str:
    """读取附加维护策略；未设置或非法值回退 ``DEFAULT_VACUUM_MODE``（incremental）。"""
    raw = os.environ.get(RETENTION_VACUUM_MODE_ENV)
    mode = raw.strip().lower() if isinstance(raw, str) else ""
    return mode if mode in _VACUUM_MODES else DEFAULT_VACUUM_MODE


def resolve_vacuum_min_rows() -> int:
    """读取触发附加维护的删除行数阈值；非法/非正回退 1000。"""
    raw = os.environ.get(RETENTION_VACUUM_MIN_ROWS_ENV)
    try:
        value = int(raw) if raw is not None else DEFAULT_VACUUM_MIN_ROWS
    except (TypeError, ValueError):  # fmt: skip
        logger.debug("附加维护行数阈值非法,回退默认 %s: %r", DEFAULT_VACUUM_MIN_ROWS, raw)
        return DEFAULT_VACUUM_MIN_ROWS
    return value if value > 0 else DEFAULT_VACUUM_MIN_ROWS


#: ``auto_vacuum=0`` 的告警只打一次：每轮清理都吼一遍只会把日志刷满，而它要么已经被
#: 人工修好，要么同一句话重复一万遍也没人看。
_AUTO_VACUUM_WARNED = False


def _auto_vacuum_ready(conn: Any, mode: str) -> bool:
    """库是否真的会回收空闲页；不会时告警一次，并返回「增量回收可执行」。

    SQLite 对 ``auto_vacuum=0`` 的库执行 ``incremental_vacuum`` **不报错、也不做任何事**。
    老安装（日志库在 ``auto_vacuum`` 默认值下建库，之后才加上这条 PRAGMA）就是这种状态：
    删掉的页只能等一次完整 ``VACUUM`` 才还给文件系统。这里读库文件里的真实值再决定，
    并把「哪个文件、多少空洞、怎么修」写进日志——否则运维看到「维护完成」会以为已经缩容。

    注意：连接级 ``PRAGMA auto_vacuum=INCREMENTAL`` 对已存在的库是「下次 VACUUM 时生效」，
    读回仍是 0，所以这条判断不会被每连接执行的 PRAGMA 骗过去。
    """
    try:
        auto_vacuum = int(conn.exec_driver_sql("PRAGMA auto_vacuum").scalar() or 0)
    except Exception as exc:
        # 诊断失败不该连累维护本身：按原行为继续跑。
        logger.debug("读取 auto_vacuum 失败,按原行为执行增量回收: %s", exc)
        return True
    if auto_vacuum != 0:
        return True
    global _AUTO_VACUUM_WARNED
    if not _AUTO_VACUUM_WARNED:
        _AUTO_VACUUM_WARNED = True
        logger.warning(
            "日志库 auto_vacuum=0，删除留下的空闲页不会自动归还（mode=%s 下 incremental_vacuum 是空操作，"
            "light 本身也不缩容）：%s",
            mode,
            _describe_auto_vacuum_fix(conn),
        )
    return False


def _describe_auto_vacuum_fix(conn: Any) -> str:
    """拼出「空闲页多少 MB + 一次性修复命令」；量测失败时只给修复命令。"""
    path = "（未知文件）"
    hole_mb = 0
    try:
        # ``database_list`` 的第一行固定是 main；取文件名只为让告警里的命令可直接复制。
        rows = conn.exec_driver_sql("PRAGMA database_list").all()
        if rows and rows[0][2]:
            path = str(rows[0][2])
        page_size = int(conn.exec_driver_sql("PRAGMA page_size").scalar() or 0)
        freelist = int(conn.exec_driver_sql("PRAGMA freelist_count").scalar() or 0)
        hole_mb = round(page_size * freelist / 1024 / 1024)
    except Exception:
        pass
    return (
        f"空闲页约 {hole_mb} MB（{path}）；一次性修复：停掉后端后执行 "
        f"sqlite3 '{path}' 'PRAGMA auto_vacuum=INCREMENTAL; VACUUM;'"
        "（VACUUM 需要独占写锁与约 1 倍库大小的临时空间）"
    )


class DatabaseRetentionService:
    def __init__(
        self,
        session_factory,
        app_config,
        jobs=None,
        lock=None,
        log_session_factory=None,
        maintenance_hooks=None,
    ) -> None:
        self._session_factory = session_factory
        #: DB 清理之后顺带跑的「无库维护」任务（返回释放字节数）。
        #:
        #: 为什么挂在这条循环上：磁盘类垃圾（GLB 墓碑、派生图片缓存）需要的是**周期性**
        #: 触发，而进程可能几个月不重启。另起一条 asyncio 循环要为它多抄一遍首延迟 /
        #: 停止 / 锁语义，收益却只有一个 `purge_retired()` 调用。
        self._maintenance_hooks = tuple(maintenance_hooks or ())
        #: 日志库会话（``event_logs`` / 小时汇总 / 设备时序）。未传时回退主库。
        self._log_session_factory = log_session_factory or session_factory
        self._app_config = app_config
        self._jobs = jobs
        self._lock = lock
        self._cooldown: Any | None = None
        self._retention_days = 7
        self._last_cleanup_stats: dict[str, Any] | None = None
        self._stop = False
        self._task: asyncio.Task[Any] | None = None

    def _factory_for(self, table_name: str):
        """按表归属选会话工厂：日志库的表走日志库，其余走业务库。

        同一轮清理里两种库并存是刻意的（``security_events`` 留在业务库），所以不能按
        「整轮清理」二选一；判据必须落到表名上，且与 ``LOG_TABLE_NAMES`` 同源。
        """
        return self._log_session_factory if table_name in LOG_TABLE_NAMES else self._session_factory

    @property
    def lock(self) -> Any:
        """分布式锁服务（app 装配阶段注入；缺省时清理直接执行）。"""
        return self._lock

    @lock.setter
    def lock(self, value: Any) -> None:
        self._lock = value

    @property
    def cooldown(self) -> Any | None:
        """通知/联动冷却服务（用于 prune 过期冷却键；缺省时跳过）。"""
        return self._cooldown

    @cooldown.setter
    def cooldown(self, value: Any) -> None:
        self._cooldown = value

    def start(self) -> None:
        self._retention_days = self.resolve_retention_days()
        try:
            with self._session_factory() as session:
                self._last_cleanup_stats = load_runtime_kv(session, RETENTION_STATS_STORAGE_ID)
        except Exception as exc:
            logger.warning("加载上次清理统计失败: %s", exc)
        logger.info("数据库历史保留: %s 天", self._retention_days)

    def on_config_updated(self, sections: list[str]) -> None:
        if "other" in sections or "retention" in sections:
            self._retention_days = self.resolve_retention_days()
            logger.info("数据库历史保留策略已更新: %s 天", self._retention_days)
        # ops 变更（清理周期 / 首次延迟）时重启调度
        if "ops" in sections and self._task is not None:
            self.restart_schedule()

    # 定时调度（首次延迟 + 周期，对齐 Nest restartCleanupSchedule）
    def cleanup_interval_ms(self) -> int:
        """周期性清理间隔毫秒数，默认 1 小时；配置 <= 0 时退回 1 小时兜底。"""
        raw = self._ops().get("retentionCleanupIntervalHours")
        hours = raw if isinstance(raw, (int, float)) and not isinstance(raw, bool) else 0
        return int((hours if hours > 0 else 1) * 3_600_000)

    def first_delay_ms(self) -> int:
        """首次延迟毫秒数，默认 15s；配置 <= 0 时退回 15s 兜底（避开冷启动峰值）。"""
        raw = self._ops().get("retentionFirstDelaySec")
        sec = raw if isinstance(raw, (int, float)) and not isinstance(raw, bool) else 0
        return int((sec if sec > 0 else 15) * 1000)

    async def start_schedule(self) -> None:
        """启动「首次延迟 + 周期」清理调度（幂等：重复调用先停旧任务）。"""
        if self._task is not None:
            return
        self._stop = False
        self._task = asyncio.create_task(self._loop())
        first_delay = self.first_delay_ms() / 1000
        interval_hours = self.cleanup_interval_ms() / 3_600_000
        logger.info(
            "数据库清理计划：%.0f 秒后首次执行，之后每 %g 小时一次",
            first_delay,
            interval_hours,
        )

    def restart_schedule(self) -> None:
        """在运行中的事件循环内重启调度（配置热更新触发）。

        若在无事件循环的线程上下文中被调用，则忽略（保持既有调度）以避免崩溃。
        """
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._task is not None:
            self._task.cancel()
            self._task = None
        self._stop = False
        self._task = loop.create_task(self._loop())

    async def stop_schedule(self) -> None:
        """停止调度任务，避免句柄泄漏（对齐 Nest onModuleDestroy）。"""
        self._stop = True
        await cancel_task(self._task)
        self._task = None

    async def _loop(self) -> None:
        try:
            await asyncio.sleep(self.first_delay_ms() / 1000)
        except asyncio.CancelledError:
            return
        if self._stop:
            return
        await self._tick()
        while not self._stop:
            try:
                await asyncio.sleep(self.cleanup_interval_ms() / 1000)
            except asyncio.CancelledError:
                return
            if self._stop:
                return
            await self._tick()

    async def _tick(self) -> None:
        options = {"description": "数据库历史保留清理", "intervalMs": self.cleanup_interval_ms()}
        try:
            if self._jobs is not None:
                await self._jobs.run("data-retention", options, self.run_cleanup_locked)
            else:
                await self.run_cleanup_locked()
        except Exception as exc:
            logger.warning("数据库历史保留清理失败: %s", exc)

    # 保留天数解析
    def _ops(self) -> dict[str, Any]:
        return self._app_config.get("ops") or {}

    def resolve_retention_days(self) -> int:
        retention_cfg = self._app_config.get("retention") or {}
        event_log = retention_cfg.get("eventLog")
        if isinstance(event_log, (int, float)) and not isinstance(event_log, bool) and event_log > 0:
            return min(int(event_log), RETENTION_DAYS_MAX)
        # 保留天数只认 ``retention.eventLog``，缺省时回落到环境变量 / 7 天。
        return resolve_positive_int(
            None,
            ["DATA_RETENTION_DAYS"],
            7,
        )

    def resolve_retention_days_for(self, key: str) -> int:
        retention_cfg = self._app_config.get("retention") or {}
        days = resolve_positive_int(retention_cfg.get(key), [], self.resolve_retention_days())
        return min(max(days, 1), RETENTION_DAYS_MAX)

    def cutoff_for_days(self, days: int) -> datetime:
        """返回「当前时间 - days」的 **naive UTC** 时间（与库中 ``createdAt`` 存储格式一致）。"""
        return naive_utc_now() - timedelta(days=days)

    def get_cutoff_date(self) -> datetime:
        return self.cutoff_for_days(self._retention_days)

    # 面板数据
    def get_retention_policies(self) -> list[dict[str, Any]]:
        return [
            {
                "key": key,
                "table": RETENTION_TABLE_NAMES[key],
                "label": RETENTION_TABLE_LABELS[key],
                "retentionDays": self.resolve_retention_days_for(key),
            }
            for key in RETENTION_TABLE_KEYS
        ]

    def get_last_cleanup_stats(self) -> dict[str, Any] | None:
        return self._last_cleanup_stats

    def estimate_table_rows(self) -> dict[str, int]:
        """估算各保留表的行数。

        ``SELECT COUNT(*)`` 在 SQLite 上是全表扫：几十万行就是几百毫秒，还会和写入抢锁，
        而这里只是面板展示的估算值。优先读 ``sqlite_stat1``（ANALYZE 的产物，O(1)），
        没有再退回 ``MAX(rowid)``（rowid 主键上的 O(1) 查找，删除留空洞只会高估）。
        """
        result = dict.fromkeys(RETENTION_TABLE_KEYS, 0)
        for key, (_model, table, _time_col) in _RETENTION_MODELS.items():
            # 逐表选库：日志库的表不在主库里，用主库会话查它们只会得到 0。
            with self._factory_for(table)() as session:
                result[key] = self._estimate_rows(session, table)
        return result

    @staticmethod
    def _estimate_rows(session: Any, table: str) -> int:
        """单表行数估算：``sqlite_stat1`` → ``MAX(rowid)`` → 0。"""
        try:
            # sqlite_stat1.stat 形如 "120000 3 1"（行数 + 各索引平均重复数），取第一段
            row = session.execute(
                text("SELECT stat FROM sqlite_stat1 WHERE tbl = :table LIMIT 1"),
                {"table": table},
            ).first()
            if row is not None and row[0]:
                return int(str(row[0]).split()[0])
        except Exception as exc:
            logger.debug("读取 sqlite_stat1 失败(%s): %s", table, exc)
        try:
            row = session.execute(
                text(f'SELECT MAX(rowid) FROM "{table}"')  # noqa: S608 - table 来自内部常量
            ).scalar()
            return int(row or 0)
        except Exception as exc:
            logger.debug("估算 %s 行数失败: %s", table, exc)
            return 0

    def update_retention_policies(self, days: dict[str, Any]) -> list[dict[str, Any]]:
        self._app_config.update({"retention": days})
        self._retention_days = self.resolve_retention_days()
        logger.info("数据保留策略已更新：%s", _describe_retention(days))
        return self.get_retention_policies()

    # 清理
    async def run_cleanup_locked(self) -> dict[str, Any]:
        """带分布式锁的清理入口（对齐 Nest ``runCleanup``）。

        - 未接入锁服务时直接执行（单副本语义完整）；
        - 锁被其他实例持有时跳过本轮，返回空统计（不抛错）。
        """
        if self._lock is None:
            return await self._run_full_cleanup()
        try:
            return await self._lock.run_exclusive(
                DB_MAINTENANCE_LOCK_KEY,
                self._run_full_cleanup,
                DB_MAINTENANCE_LOCK_TTL_MS,
            )
        except BusinessException as exc:
            if exc.error_code == ErrorCode.CONFLICT:
                logger.debug("跳过保留清理:其他实例持有锁")
                cutoff = self.get_cutoff_date()
                return {
                    "retentionDays": self._retention_days,
                    "cutoff": cutoff.replace(tzinfo=UTC).isoformat().replace("+00:00", "Z"),
                    "deleted": {},
                    "total": 0,
                }
            raise

    async def _run_full_cleanup(self) -> dict[str, Any]:
        """完整一轮清理：DB 分批删除（线程）+ 磁盘维护钩子。"""
        result = await asyncio.to_thread(self.run_cleanup)
        self._persist_cleanup_stats(result)
        # 磁盘维护失败绝不能影响「数据库都清完了」这个结果：单独兜住异常并只记日志，
        # 否则一轮墓碑回收的 OSError 会让面板上的清理统计整轮丢失。
        for hook in self._maintenance_hooks:
            try:
                freed = await asyncio.to_thread(hook)
            except Exception:  # 维护任务互不影响
                logger.warning("周期维护钩子执行失败：%s", getattr(hook, "__name__", hook), exc_info=True)
                continue
            if freed:
                logger.info("周期维护释放磁盘 %d 字节（%s）", freed, getattr(hook, "__name__", hook))
        return result

    def _persist_cleanup_stats(self, result: dict[str, Any]) -> None:
        total = int(result.get("total") or 0)
        stats = {
            "at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
            "retentionDays": self._retention_days,
            "total": total,
            # 保留最近一轮清理的「行数来源」，便于面板展示各表清理明细
            "deleted": result.get("deleted", {}),
            "elapsedMs": result.get("elapsedMs", 0),
        }
        self._last_cleanup_stats = stats
        try:
            persist_runtime_kv(self._session_factory, RETENTION_STATS_STORAGE_ID, stats)
        except Exception as exc:
            logger.warning("持久化清理统计失败: %s", exc)

    def run_cleanup(self) -> dict[str, Any]:
        started = time.monotonic()
        cutoff = self.get_cutoff_date()
        raw_batch = self._ops().get("retentionDeleteBatchSize")
        batch_size = int(raw_batch) if isinstance(raw_batch, (int, float)) and raw_batch > 0 else 800
        deleted: dict[str, int] = {}
        for key in RETENTION_TABLE_KEYS:
            model, _table, time_col = _RETENTION_MODELS[key]
            try:
                count = self._delete_batched(
                    model,
                    self.cutoff_for_days(self.resolve_retention_days_for(key)),
                    batch_size,
                    time_column=time_col,
                )
                if count > 0:
                    deleted[key] = count
            except Exception as exc:
                logger.warning("清理 %s 失败: %s", key, exc)

        # 日志库大批量删除后做附加维护（默认轻量：optimize/analyze/被动 checkpoint，
        # 不再每次整库 VACUUM；策略见 HOMEOS_RETENTION_VACUUM_MODE）。
        # 触发量按**日志库**的删除总量算：``deviceTimeline`` 每轮删数千行，而
        # ``eventLog`` 常为个位数；只统计后者会让阈值永远打不到（见 _LOG_DB_RETENTION_KEYS）。
        self._maintain_log_database(sum(deleted.get(key, 0) for key in _LOG_DB_RETENTION_KEYS))
        self._prune_event_stats_rollup()
        self._prune_energy_hourly()

        # 通知冷却 prune（与表清理独立，失败仅告警）
        try:
            cooldown = self._cooldown
            if cooldown is not None:
                pruned = int(cooldown.prune_expired() or 0)
                if pruned > 0:
                    deleted["notificationCooldownPruned"] = pruned
        except Exception as exc:
            logger.warning("通知冷却 prune 失败: %s", exc)

        total = sum(deleted.values())
        elapsed_ms = int((time.monotonic() - started) * 1000)
        result = {
            "retentionDays": self._retention_days,
            "cutoff": cutoff.replace(tzinfo=UTC).isoformat().replace("+00:00", "Z"),
            "deleted": deleted,
            "total": total,
            "elapsedMs": elapsed_ms,
        }
        self._persist_cleanup_stats(result)
        if total > 0:
            logger.info("数据库清理完成：共删除 %s 条超期记录（%s）", total, _describe_deleted(deleted))
        return result

    # 附加清理步骤
    def _prune_event_stats_rollup(self) -> None:
        """清掉超期的小时汇总行。

        ``event_log_stats_hourly`` 与 ``event_logs`` 同生命周期：只清原始表会让汇总行
        永远留着（行数 = 小时数 × 实体数，涨得很慢但只增不减），报表还会读到已过期数据。
        按 ``bucketUtc``（UTC 小时文本）做字符串比较，不依赖家庭时区。
        """
        cutoff = self.cutoff_for_days(self.resolve_retention_days_for("eventLog"))
        cutoff_hour = cutoff.strftime("%Y-%m-%d %H")
        try:
            with self._log_session_factory() as session:
                # 先把历史行的空 ``bucketUtc`` 补上：空串在字符串比较下恒小于 cutoff，
                # 第一轮清理就会把它们整批删掉，而 ``ensure_backfilled`` 只在整表为空时
                # 才回填 —— 部分误删不可自愈。
                backfill_missing_bucket_utc(session)
                session.commit()
                removed = prune_before(session, cutoff_hour)
                if removed:
                    session.commit()
                    logger.info("事件汇总清理：删除 %s 小时桶（早于 %s）", removed, cutoff_hour)
        except Exception as exc:
            logger.warning("事件汇总清理失败: %s", exc)

    def _prune_energy_hourly(self) -> None:
        """清掉超期的能耗小时行。

        小时行是日行的 24 倍量级，只服务「峰谷电价的精确拆分」；历史只需要日/月两种粒度。
        保留期跟随**事件日志**（而不是新增一个配置键）：两者都是「原始过程数据」，
        多一个 retention 键就要多一套校验 / 面板 / 自检，而收益几乎为零。
        """
        cutoff = self.cutoff_for_days(self.resolve_retention_days_for("eventLog"))
        cutoff_hour = cutoff.strftime("%Y-%m-%d %H")
        cutoff_day = cutoff.strftime("%Y-%m-%d")
        try:
            with self._session_factory() as session:
                result = session.execute(delete(EnergyUsageHourly).where(EnergyUsageHourly.hour < cutoff_hour))
                removed = int(result.rowcount or 0)
                  # 日用水同属「原始过程数据」：与小时能耗同一轮、同一保留期，不新增配置键。
                water_deleted = int(
                    session.execute(delete(WaterUsageDaily).where(WaterUsageDaily.day < cutoff_day)).rowcount or 0
                )
                if removed or water_deleted:
                    session.commit()
                    logger.info(
                        "过程数据清理：能耗小时 %s 行、日用水 %s 行（早于 %s）",
                        removed,
                        water_deleted,
                        cutoff_hour,
                    )
        except Exception as exc:
            logger.warning("过程数据清理失败: %s", exc)

    def _maintain_log_database(self, deleted_count: int) -> None:
        """日志库附加维护：删除只负责提交数据，空间/统计的收尾都在这里。

        与触发量配套使用：``deleted_count`` 是**日志库**各表的删除合计（见
        ``_LOG_DB_RETENTION_KEYS``），不是 ``eventLog`` 单表。
        """
        mode = resolve_vacuum_mode()
        min_rows = resolve_vacuum_min_rows()
        if deleted_count < min_rows:
            return
        if mode == "off":
            logger.debug("日志库附加维护已关闭(本次删除 %s 行)", deleted_count)
            return
        with self._log_session_factory() as session:
            try:
                engine = session.get_bind()
            except Exception as exc:
                logger.warning("获取数据库引擎失败: %s", exc)
                return
        steps: list[str] = []
        try:
            with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
                # 先做一次库级诊断：auto_vacuum=0 时不论哪种模式都不会缩容，必须让人看见。
                auto_vacuum_ready = _auto_vacuum_ready(conn, mode)
                if mode == "full":
                    conn.exec_driver_sql("VACUUM")
                    steps.append("VACUUM")
                elif mode == "incremental" and auto_vacuum_ready:
                    conn.exec_driver_sql("PRAGMA incremental_vacuum")
                    steps.append("INCREMENTAL VACUUM")
                conn.exec_driver_sql("PRAGMA optimize")
                steps.append("OPTIMIZE")
                conn.exec_driver_sql('ANALYZE "event_logs"')
                steps.append("ANALYZE event_logs")
                conn.exec_driver_sql("PRAGMA wal_checkpoint(PASSIVE)")
                steps.append("WAL CHECKPOINT(PASSIVE)")
        except Exception as exc:
            # 附加维护失败不影响数据清理本身：删除已提交，这里只是空间/统计优化。
            logger.warning(
                "日志库附加维护失败(mode=%s,本次删除 %s 行): %s",
                mode,
                deleted_count,
                exc,
            )
            return
        logger.info("日志库附加维护完成(%s;本次删除 %s 行)", " + ".join(steps), deleted_count)

    def _delete_batched(self, model: Any, cutoff: datetime, batch_size: int, *, time_column: str = "createdAt") -> int:
        """分批删除 ``<time_column> < cutoff`` 的历史行（SQLite ``rowid`` 子查询）。

        ``time_column`` 由 ``_RETENTION_MODELS`` 提供：时序表用的是 ``changedAt``，
        写死 ``createdAt`` 会让那条清理静默删 0 行（表一直涨、面板却显示「已清理」）。

        有批次与时限双上限：``while True`` 只有在「写入方不停产生过期行」或子查询打不中行
        时才会一直转，那会把维护锁和清理线程一起长期占住。到上限就先收尾，剩下的留待下一轮。
        """
        table = model.__table__
        created_col = table.c[time_column]
        rowid = literal_column("rowid")
        total = 0
        deadline = time.monotonic() + _DELETE_TIME_BUDGET
        for _batch in range(_MAX_DELETE_BATCHES):
            subquery = select(rowid).select_from(table).where(created_col < cutoff).limit(batch_size)
            statement = table.delete().where(literal_column("rowid").in_(subquery))
            with self._factory_for(table.name)() as session:
                result = session.execute(statement)
                session.commit()
                count = result.rowcount or 0
            total += count
            if count < batch_size:
                return total
            if time.monotonic() > deadline:
                logger.warning(
                    "清理 %s 达到时间上限(%.0fs)，本轮删除 %s 行后停止",
                    table.name,
                    _DELETE_TIME_BUDGET,
                    total,
                )
                return total
        logger.warning(
            "清理 %s 达到批次上限(%s)，本轮删除 %s 行后停止",
            table.name,
            _MAX_DELETE_BATCHES,
            total,
        )
        return total


__all__ = ["RETENTION_STATS_STORAGE_ID", "DatabaseRetentionService", "resolve_positive_int"]
