from __future__ import annotations

import copy
import hashlib
import itertools
import logging
import math
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import and_, or_
from sqlalchemy.sql.elements import ColumnElement

from shared_py.persistence.timeseries_bucket import (
    build_time_series,
    floor_local,
    format_local_label,
    format_series,
    resolve_granularity,
)

from ..security.alerts.sources import (
    NotificationSourceDbFilter,
    build_notification_source_db_filter,
    normalize_notification_source,
)
from ..security.config import (
    DEFAULT_SECURITY_CONFIG,
    load_home_timezone,
    load_notification_config,
    load_security_config,
)
from ..settings.app_config.defaults import DEFAULT_APP_CONFIG
from ...platform.config.config_sections import config_section
from ...platform.runtime.clock import iso_ms_or_none
from ...platform.runtime.clock import now_ms as _now_ms

#: 这些名字并非本模块实现，但下游仍按 `config_loader.<name>` 引用（合并前在 config.py 里是 import 带出来的再导出）。本模块历史上重复实现了 ``security/config`` 的两个加载函数（实现逐字相同）；现在统一从那里取。
load_security_section = load_security_config

#: 本模块历史上自己实现了 ``load_notification_config`` / ``load_security_section``（与 ``security/config`` 逐字相同）；实现已收过去，这里改为再导出。必须列进 ``__all__``：``modules/notifications/service.py`` 按这些名字导入，而本文件不引用它们，ruff 会把「仅用于再导出」的导入当未使用删掉。
__all__ = [
    "DEFAULT_SECURITY_CONFIG",
    "load_home_timezone",
    "load_notification_config",
    "load_security_section",
]
from ...platform.database.json_field import parse_json_array
from ...platform.runtime.app_config import load_raw_config, merge_raw_config_section

logger = logging.getLogger("homeos.notification.pipeline_support")

#: 各分区默认值同样单点在 ``domains.app_config.defaults``；本模块只保留「本域真正读取的那一份深拷贝」。过去这里是五个整段字面量，与 defaults.py 各自维护 —— 两边一旦不同步，「导出给前端的默认值」和「后端 tick 时用的默认值」就会是两套数字。
DEFAULT_NOTIFICATION_CONFIG: dict[str, Any] = copy.deepcopy(DEFAULT_APP_CONFIG["notification"])

DEFAULT_ENERGY_CONFIG: dict[str, Any] = copy.deepcopy(DEFAULT_APP_CONFIG["energy"])

DEFAULT_WATER_CONFIG: dict[str, Any] = copy.deepcopy(DEFAULT_APP_CONFIG["water"])

DEFAULT_IAQ_CONFIG: dict[str, Any] = copy.deepcopy(DEFAULT_APP_CONFIG["iaq"])

#: ``other`` 分区里只有这两项属于「通知 / 播报」面；其余（事件日志、备份、时区）不在这里镜像。
DEFAULT_OTHER_CONFIG: dict[str, Any] = {
    "speakCooldownMin": DEFAULT_APP_CONFIG["other"]["speakCooldownMin"],
    "tipCooldownHours": DEFAULT_APP_CONFIG["other"]["tipCooldownHours"],
}


def load_energy_config(session) -> dict[str, Any]:
    raw = load_raw_config(session)
    return {**DEFAULT_ENERGY_CONFIG, **config_section(raw, "energy")}


def load_water_config(session) -> dict[str, Any]:
    raw = load_raw_config(session)
    return {**DEFAULT_WATER_CONFIG, **config_section(raw, "water")}


def load_iaq_config(session) -> dict[str, Any]:
    raw = load_raw_config(session)
    return {**DEFAULT_IAQ_CONFIG, **config_section(raw, "iaq")}


def load_other_config(session) -> dict[str, Any]:
    raw = load_raw_config(session)
    return {**DEFAULT_OTHER_CONFIG, **config_section(raw, "other")}


def load_env_sensor_map(session) -> dict[str, Any]:
    """读取 ``envSensorMap``（房间环境传感器映射），非对象时返回空表。"""
    raw = load_raw_config(session)
    value = raw.get("envSensorMap")
    return value if isinstance(value, dict) else {}


def merge_notification_settings(session_factory, partial: dict[str, Any]) -> None:
    """把全屋级通知设置增量写回 SystemConfig 的 ``notification`` 分区。"""
    if not partial:
        return
    merge_raw_config_section(session_factory, "notification", partial)


IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60
CONTENT_DEDUPE_SECONDS = 10
#: 去重表上限：超过后按插入顺序（最近触达即最近写入）裁掉最旧四分之一，避免无限增长。
MAX_ENTRIES = 2000
#: 每次裁剪最多检查多少个最旧条目做 TTL 清理，避免锁内全表扫描/全量排序。
_PRUNE_TTL_SCAN_LIMIT = 64
#: 落库节流：每写入这么多次才持久化一次（避免每条通知都写一次 SQLite）。
PERSIST_EVERY = 25
#: 持久化 debounce 延迟（秒）：后台守护线程延迟合并写入，不阻塞通知调用线程。
PERSIST_DEBOUNCE_SECONDS = 1.0
KV_ID = "notification-dedupe"

#: 来源前缀：主动外呼（管家 / 计划任务）默认参与 24h 幂等。
_PROACTIVE_SOURCE_PREFIXES = ("agent", "watchdog", "task")


def _normalize(message: str) -> str:
    """归一正文：折叠空白并去首尾，大小写不敏感（中文不受影响，英文避免大小写重复）。"""
    return " ".join(str(message or "").split()).lower()


def _digest(*parts: Any) -> str:
    raw = "|".join("" if part is None else str(part) for part in parts)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


class NotificationDeduplicator:
    """两层去重：24h 幂等 + 10s 内容去重。线程安全，可注入 ``session_factory`` 落库。"""

    def __init__(self, session_factory: Callable[[], Any] | None = None) -> None:
        self._session_factory = session_factory
        self._entries: dict[str, float] = {}
        self._lock = threading.Lock()
        self._loaded = False
        self._writes_since_persist = 0
        self._persist_pending = False
        self._persist_timer: threading.Timer | None = None

    # 公共 API
    def should_suppress(
        self,
        *,
        source: str,
        entity_id: str | None,
        message: str,
        action_prompt: str | None = None,
        idempotency_key: str | None = None,
        level: str = "info",
        resolved: bool = False,
        life_safety: bool = False,
    ) -> bool:
        """返回 ``True`` 表示这条通知应被抑制（不投递、不入库）。

        被抑制的调用**不会**刷新时间戳：否则持续重复的同一事件会一直被续期，
        永远无法在窗口结束后重新送达。
        """
        if life_safety or resolved or level == "danger":
            return False
        idempotency_entry_key = self._idempotency_key(source, entity_id, message, action_prompt, idempotency_key, level=level)
        content_dedupe_entry_key = _digest("c", source, entity_id or "", _normalize(message))
        now = self._now()
        with self._lock:
            self._ensure_loaded()
            if idempotency_entry_key is not None and self._within(idempotency_entry_key, now, IDEMPOTENCY_TTL_SECONDS):
                return True
            if self._within(content_dedupe_entry_key, now, CONTENT_DEDUPE_SECONDS):
                return True
            if idempotency_entry_key is not None:
                self._entries.pop(idempotency_entry_key, None)
                self._entries[idempotency_entry_key] = now
            self._entries.pop(content_dedupe_entry_key, None)
            self._entries[content_dedupe_entry_key] = now
            self._prune(now)
            self._maybe_persist()
        return False

    async def should_suppress_async(
        self,
        *,
        source: str,
        entity_id: str | None,
        message: str,
        action_prompt: str | None = None,
        idempotency_key: str | None = None,
        level: str = "info",
        resolved: bool = False,
        life_safety: bool = False,
    ) -> bool:
        """异步入口：把首次加载/去重锁与后台持久化调度移出事件循环线程。"""
        import asyncio

        return await asyncio.to_thread(
            self.should_suppress,
            source=source,
            entity_id=entity_id,
            message=message,
            action_prompt=action_prompt,
            idempotency_key=idempotency_key,
            level=level,
            resolved=resolved,
            life_safety=life_safety,
        )

    async def warm_async(self) -> None:
        """启动期预热去重表：把首次通知路径里的懒加载 SELECT 提前到服务启动阶段。"""
        import asyncio

        def _warm() -> None:
            with self._lock:
                self._ensure_loaded()

        try:
            await asyncio.to_thread(_warm)
        except Exception as exc:  # 预热失败不阻断启动，后续首次通知会自行重试/退化为内存去重
            logger.debug("通知去重表预热失败: %s", exc)

    def reset(self) -> None:
        """清空去重表（诊断 / 测试用）。"""
        with self._lock:
            self._entries.clear()
            self._loaded = True
            self._writes_since_persist = 0
            self._persist_pending = False
            if self._persist_timer is not None:
                self._persist_timer.cancel()
                self._persist_timer = None

    # 内部
    @staticmethod
    def _now() -> float:
        return time.time()

    def _idempotency_key(
        self,
        source: str,
        entity_id: str | None,
        message: str,
        action_prompt: str | None,
        idempotency_key: str | None,
        *,
        level: str,
    ) -> str | None:
        """24h 幂等键；不满足「显式键 / 主动外呼」时返回 ``None``（不做 24h 去重）。"""
        if idempotency_key:
            return _digest("i", idempotency_key)
        proactive = any(str(source or "").startswith(prefix) for prefix in _PROACTIVE_SOURCE_PREFIXES)
        if not proactive:
            return None
        return _digest("i", source, entity_id or "", _normalize(message), action_prompt or "", level)

    def _within(self, key: str, now: float, ttl: float) -> bool:
        seen = self._entries.get(key)
        return seen is not None and now - seen < ttl

    def _prune(self, now: float) -> None:
        if len(self._entries) <= MAX_ENTRIES:
            return
        # 有界清理：只扫最旧的一小段做 TTL 清理，再按插入顺序淘汰最旧条目，避免锁内全量排序。
        cutoff = now - IDEMPOTENCY_TTL_SECONDS
        entries = self._entries
        stale_keys = [
            key for key in itertools.islice(entries, _PRUNE_TTL_SCAN_LIMIT) if entries[key] < cutoff
        ]
        for key in stale_keys:
            entries.pop(key, None)
        target = max(1, int(MAX_ENTRIES * 0.75))
        while len(entries) > target:
            oldest_key = next(iter(entries))
            entries.pop(oldest_key, None)

    def _ensure_loaded(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        if self._session_factory is None:
            return
        try:
            from ...platform.database.runtime_kv import load_runtime_kv

            with self._session_factory() as session:
                raw = load_runtime_kv(session, KV_ID)
        except Exception as exc:  # 去重表加载失败不应阻断通知
            logger.debug("通知去重表加载失败: %s", exc)
            return
        if not isinstance(raw, dict):
            return
        now = self._now()
        cutoff = now - IDEMPOTENCY_TTL_SECONDS
        for key, at in raw.items():
            try:
                timestamp = float(at)
            except (TypeError, ValueError):  # fmt: skip
                continue
            if timestamp >= cutoff:
                self._entries[str(key)] = timestamp

    def _maybe_persist(self) -> None:
        """计数并 lazily 安排后台 debounce 持久化；本函数在锁内只做内存操作。"""
        if self._session_factory is None:
            return
        self._writes_since_persist += 1
        if self._writes_since_persist < PERSIST_EVERY:
            return
        self._writes_since_persist = 0
        self._persist_pending = True
        if self._persist_timer is not None:
            return
        timer = threading.Timer(PERSIST_DEBOUNCE_SECONDS, self._persist_now)
        timer.daemon = True
        self._persist_timer = timer
        timer.start()

    def _persist_now(self) -> None:
        """后台线程执行：快照在锁内生成，SQLite 写入不持有去重锁。"""
        with self._lock:
            self._persist_timer = None
            if not self._persist_pending:
                return
            self._persist_pending = False
            now = self._now()
            cutoff = now - IDEMPOTENCY_TTL_SECONDS
            snapshot = {key: at for key, at in self._entries.items() if at >= cutoff}
        try:
            from ...platform.database.runtime_kv import persist_runtime_kv

            persist_runtime_kv(self._session_factory, KV_ID, snapshot)
        except Exception as exc:
            logger.debug("通知去重表持久化失败: %s", exc)


ALERT_LEVELS = ("info", "warn", "danger")


def map_notification_row(row: Any) -> dict[str, Any]:
    """将数据库行映射为对外暴露的通知视图。

    对齐 JS ``undefined`` 序列化语义：``entityId`` / ``deliveredAt`` 为空时省略该键；
    键序对齐 ``mapNotificationRow``。
    """
    delivery_channels = [str(item) for item in parse_json_array(getattr(row, "delivery_channels", None))]
    payload: dict[str, Any] = {
        "id": row.id,
        "level": row.level,
        "message": row.message,
    }
    if row.entity_id:
        payload["entityId"] = row.entity_id
    payload["source"] = row.source
    payload["read"] = bool(row.read)
    payload["createdAt"] = iso_ms_or_none(row.created_at)
    delivered_at = iso_ms_or_none(row.delivered_at)
    if delivered_at:
        payload["deliveredAt"] = delivered_at
    action_prompt = getattr(row, "action_prompt", None)
    if action_prompt:
        payload["actionPrompt"] = action_prompt
    payload["deliveryChannels"] = delivery_channels
    return payload


def resolve_notification_time_granularity(window_hours: int) -> str:
    """48 小时以内按小时聚合，超过则按天聚合（判据与事件日志报表共用一份）。"""
    return resolve_granularity(window_hours)


def clamp_notification_stats_hours(hours: Any, fallback: int = 24) -> int:
    """将统计时间窗口 clamp 到 1-720 小时；非法输入回退 fallback。"""
    try:
        value = int(float(hours))
    except (TypeError, ValueError):  # fmt: skip
        return fallback
    if value <= 0:
        return fallback
    return min(max(value, 1), 720)


def build_notification_source_conditions(
    filter_key: str,
) -> ColumnElement[bool] | None:
    """把 source 过滤键转换为 SQLAlchemy where 条件（对齐 ``prismaNotificationSourceWhere``）。"""
    from ...platform.database.models import Notification

    spec: NotificationSourceDbFilter | None = build_notification_source_db_filter(filter_key)
    if not spec:
        return None
    kind = spec.get("kind")
    if kind == "exact":
        return Notification.source == spec.get("value")
    if kind == "startsWith":
        return Notification.source.startswith(str(spec.get("value") or ""))
    if kind == "or":
        clauses: list[ColumnElement[bool]] = []
        for clause in spec.get("clauses") or []:
            if clause.get("exact") is not None:
                clauses.append(Notification.source == clause["exact"])
            elif clause.get("startsWith") is not None:
                clauses.append(Notification.source.startswith(clause["startsWith"]))
            else:
                clauses.append(Notification.source == "__invalid__")
        return or_(*clauses) if clauses else None
    return None


def combine_conditions(*conditions: ColumnElement[bool] | None) -> ColumnElement[bool] | None:
    present = [condition for condition in conditions if condition is not None]
    if not present:
        return None
    if len(present) == 1:
        return present[0]
    return and_(*present)


def _round_half_up(value: float, digits: int = 1) -> float:
    factor = 10**digits
    return math.floor(value * factor + 0.5) / factor



def _resolve_timezone(time_zone: str | None):
    """家庭时区；未配置 / 非法时回退本机时区（与 ``zoned_time`` 同口径）。"""
    from ...platform.runtime.zoned_time import _tzinfo

    return _tzinfo(time_zone)


def _parse_created_at(text: Any) -> datetime | None:
    """把库里的 ``created_at`` 解析成带时区的时刻（naive 值按 UTC 解释）。

    调用方传入的是 ORM 的 ``str(datetime)``，即 ``2026-11-28 23:52:08.225286``（空格分隔、
    无时区后缀），而历史契约写的是 ``YYYY-MM-DDTHH:MM:SS.mmmZ``。只认后者会让**每一个**
    时间戳都解析失败、统计时间序列整条为零线且不报错。这里同时接受 ``datetime`` 对象与
    空格/``T`` 分隔、可带 ``Z`` / 偏移的文本。
    """
    if isinstance(text, datetime):
        return text.astimezone(UTC) if text.tzinfo is not None else text.replace(tzinfo=UTC)
    raw = str(text or "").strip()
    if len(raw) < 19:
        return None
    try:
        # 空格分隔（ORM ``str(datetime)`` 的默认输出）与 ``T`` 分隔都要能解析；3.11+ 的 fromisoformat 也接受 ``Z`` 后缀，无需预替换。
        moment = datetime.fromisoformat(raw)
    except ValueError:
        return None
    return moment.astimezone(UTC) if moment.tzinfo is not None else moment.replace(tzinfo=UTC)


def build_notification_time_series_in_zone(
    timestamps: list[Any],
    window_hours: int,
    time_zone: str | None,
    now_ms: int | None = None,
) -> list[dict[str, Any]]:
    granularity = resolve_notification_time_granularity(window_hours)
    tz = _resolve_timezone(time_zone)
    reference = datetime.fromtimestamp((now_ms if now_ms is not None else _now_ms()) / 1000, tz=UTC)
    local_now = reference.astimezone(tz) if tz is not None else reference.astimezone()
    anchor = floor_local(local_now, granularity)
    step = timedelta(hours=1) if granularity == "hour" else timedelta(days=1)
    span = window_hours if granularity == "hour" else max(1, window_hours // 24)

    buckets: dict[int, int] = {}
    for offset in range(span, -1, -1):
        bucket_start = anchor - offset * step
        buckets[int(bucket_start.timestamp() * 1000)] = 0

    # 没有家庭时区时用本机时区：``local_now`` 已按同一规则换算，分桶键必须一致。
    for raw in timestamps:
        parsed = _parse_created_at(raw)
        if parsed is None:
            continue
        local = parsed.astimezone(tz) if tz is not None else parsed.astimezone()
        key = int(floor_local(local, granularity).timestamp() * 1000)
        if key not in buckets:
            # 窗口边界外的桶不补：SQL 已按 ``created_at >= since`` 过滤，这里多出来的只会是取整溢出的那半个桶，补进去会让 X 轴出现窗口外的刻度。
            continue
        buckets[key] += 1

    return format_series(buckets, lambda ts: format_local_label(ts, granularity, tz))


def build_notification_time_series(
    rows: list[tuple[Any, int]],
    window_hours: int,
    now_ms: int | None = None,
) -> list[dict[str, Any]]:
    """构建完整时间序列（补齐空桶），按粒度的桶边界对齐。"""
    reference = now_ms if now_ms is not None else int(datetime.now(UTC).timestamp() * 1000)
    return build_time_series(rows, window_hours, reference)


def build_notification_stats(
    *,
    total: int,
    unread: int,
    delivered: int,
    window_hours: int,
    source_rows: list[tuple[str, int]],
    level_rows: list[tuple[str, int]],
    time_rows: list[tuple[Any, int]] | None = None,
    time_timestamps: list[Any] | None = None,
    time_zone: str | None = None,
) -> dict[str, Any]:
    """构建完整的通知统计结果（对齐 ``buildNotificationStats``）。

    ``time_timestamps`` 优先：按家庭时区分桶（正确处理时差 / 跨午夜 / DST）。
    ``time_rows`` 是旧的「SQL 已按 UTC 分桶」入参，仅在调用方没给逐条时间时使用。
    """
    by_source: dict[str, int] = {}
    for source, count in source_rows:
        key = normalize_notification_source(source)
        by_source[key] = by_source.get(key, 0) + int(count)

    by_level: dict[str, int] = {}
    for level, count in level_rows:
        by_level[level] = by_level.get(level, 0) + int(count)

    top_sources = [
        {"source": source, "count": count}
        for source, count in sorted(by_source.items(), key=lambda item: item[1], reverse=True)[:12]
    ]

    read = max(0, total - unread)
    if time_timestamps is not None:
        by_time = build_notification_time_series_in_zone(time_timestamps, window_hours, time_zone)
    else:
        by_time = build_notification_time_series(time_rows or [], window_hours)
    return {
        "total": total,
        "unread": unread,
        "delivered": delivered,
        "read": read,
        "windowHours": window_hours,
        "bySource": by_source,
        "byLevel": by_level,
        "byTime": by_time,
        "topSources": top_sources,
        "deliveryRate": _round_half_up(delivered / total * 100, 2) if total else 0,
        "readRate": _round_half_up(read / total * 100, 2) if total else 0,
    }
