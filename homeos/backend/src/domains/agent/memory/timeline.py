"""设备状态翻转时序与因果归因。

对齐 Nest ``AgentTimelineService``：

- 订阅 ``ha.state_changed`` / ``ha.state_changed.batch``，记录每次「状态翻转」；
- 归因触发源：HA 事件 ``context.user_id`` → ``MANUAL_APP``，``context.parent_id`` →
  ``HA_AUTOMATION``，本进程刚下发过命令 → ``MANUAL_APP``（带操作者），其余 →
  ``EXTERNAL_DEVICE``；
- 记录本次翻转的持续时长（下一条同实体记录到来时结算）；
- 记录同房间其它设备的状态快照，供「开灯时窗帘是开的」这类因果复盘；
- 60 天保留期，后台按批次清理。

写库一律放进后台任务：状态变更 fan-out 是热路径，不能在这里 await SQLite。
"""

from __future__ import annotations

import asyncio
import itertools
import json
import logging
import math
import os
import time
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import load_only

from ....platform.core.db.exec import run_db
from ....platform.core.db.json_field import read_json_object
from ....platform.core.db.models import AgentContextTimeline
from ....platform.core.runtime.background import spawn_background

logger = logging.getLogger("homeos.agent.timeline")

#: 触发源枚举（前端按此展示）
SOURCE_MANUAL = "MANUAL_APP"
SOURCE_AUTOMATION = "HA_AUTOMATION"
SOURCE_EXTERNAL = "EXTERNAL_DEVICE"
#: 时序保留天数（默认值；可用 ``HOMEOS_AGENT_TIMELINE_RETENTION_DAYS`` 覆盖）。
RETENTION_DAYS = 30
#: 保留天数环境变量名。
RETENTION_DAYS_ENV = "HOMEOS_AGENT_TIMELINE_RETENTION_DAYS"
#: 旧默认值（60 天）。仅用于日志提示：传感器抖动下 60 天实测积累到千万行。
LEGACY_RETENTION_DAYS = 60
#: 同房间快照最多记录多少台设备
MAX_PEERS = 20
#: 本地命令标记有效期（秒）：同实体在窗口内的翻转归因为本地下发
LOCAL_MARK_TTL_SECONDS = 10.0
#: 数值型传感器的最小记录间隔（秒）。
#:
#: 传感器每变一次读数就落一行时序，实测单机每天 20 万行以上（`agent_context_timeline`
#: 11 天 208 万行 / 900MB 库）。这里只节流「数值 → 数值」的抖动；开关、不可用这类
#: 语义翻转照常记录，因果复盘的可用性不受影响。
NUMERIC_THROTTLE_SECONDS = 300.0
#: 变化率阈值：超过它就**不再**节流。
#:
#: 只按时间间隔丢会让真实突变一起消失（300 秒内 0 → 3000W 的功率跳变不留痕），
#: 排查「为什么跳闸 / 为什么全功率」时恰好缺那一条。所以改成双条件：
#: 跨零 / 跨量级（变化率 ≥ 该值）必记，小幅抖动才按间隔节流。
NUMERIC_RECORD_RATIO = 0.10
#: 参与数值节流的域。
NUMERIC_THROTTLE_DOMAINS = frozenset({"sensor", "number", "input_number"})
#: 节流表上限：超过就整体丢弃重建，避免无界增长。
NUMERIC_THROTTLE_MAX_KEYS = 4096
#: 纯时间刻度实体：值每秒都在变，但「几点几分」没有任何因果复盘价值。
#:
#: 实测这类实体占剩余写入的大头（`sensor.time` / `time_utc` / `date_time` 等
#: 每个每天 1,440 行 × 5 个），却是查「谁在什么时候开过灯」时完全无用的噪音。
CLOCK_ENTITY_PATTERNS = (
    "sensor.time",
    "sensor.date",
    "sensor.date_time",
    "sensor.time_date",
    "sensor.time_utc",
    "sensor.last_boot",
    "sensor.uptime",
)
#: 写入队列容量与单批条数（队列满时丢弃并计数，不阻塞状态 fan-out 热路径）。
WRITE_QUEUE_MAXSIZE = 4096
WRITE_BATCH_SIZE = 64
#: 两轮保留期清理之间的最小间隔（秒）。
PRUNE_MIN_INTERVAL_SECONDS = 600.0
#: 单轮清理的分批大小与最大批数：避免单个事务删除数十万行长时间持有写锁。
PRUNE_BATCH_SIZE = 2000
PRUNE_MAX_BATCHES = 20
#: 单次查询上限
MAX_QUERY_ROWS = 100
#: ``last_on_since`` 回退扫描的行数上限。
#:
#: 正常路径走「未结束行」（每台设备一行），只有没有未结束记录的实体才回退到这里；
#: 上限的作用是给历史脏数据兜底，不让一次调用把某台设备的历史全捞出来。
LAST_ON_FALLBACK_ROWS = 2000


def _resolve_retention_days() -> int:
    """读取保留天数：环境变量优先，非法/非正数回落到 ``RETENTION_DAYS``。"""
    raw = os.getenv(RETENTION_DAYS_ENV)
    if raw is None or not raw.strip():
        return RETENTION_DAYS
    try:
        value = int(raw.strip())
    except ValueError:
        logger.debug("保留天数环境变量非法，按默认 %s 处理: %r", RETENTION_DAYS, raw)
        return RETENTION_DAYS
    return value if value > 0 else RETENTION_DAYS


def _is_numeric_text(value: Any) -> bool:
    """``True`` 表示该状态是有限数值（用于判断是否为可节流的读数抖动）。"""
    if isinstance(value, bool) or value is None:
        return False
    if isinstance(value, (int, float)):
        return math.isfinite(value)
    text = str(value).strip()
    if not text or text[0] not in "+-.0123456789":
        return False
    try:
        return math.isfinite(float(text))
    except ValueError:
        # "1e" / "12%" 这类看起来像数字但不是的文本；调用点只关心真假。
        logger.debug("状态值无法解析为数值，按非数值处理: %r", text)
        return False


#: 时序行里**真正会被读取**的 context 字段：归因只认这两个（见 ``_resolve_source``）。
#:
#: HA 的 ``context`` 还带一个每事件唯一的 ``id``（ULID）。实测 227 万行里 context
#: 平均 72 字节、**去重后仍是 227 万条**——也就是说这 72 字节几乎全是被存下来却从没被
#: 读过的 ``id``（约 163 MB）。这里只保留归因字段：两个都为空的常见情况下就是 ``{}``。
CONTEXT_KEEP_KEYS = ("user_id", "parent_id")


def _slim_context(value: Any) -> dict[str, Any]:
    """只保留归因字段的 context（丢掉逐事件唯一的 ``id``）。

    读取侧只关心 ``user_id``（本地下发）与 ``parent_id``（HA 自动化），其余字段没有任何
    消费方；整份照存等于每行白写约 70 字节。
    """
    if not isinstance(value, dict):
        return {}
    slim = {key: value[key] for key in CONTEXT_KEEP_KEYS if value.get(key) not in (None, "")}
    return slim


def _numeric_value(value: Any) -> float | None:
    """把状态值转成 float；非数值返回 ``None``。"""
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = float(str(value).strip()) if not isinstance(value, (int, float)) else float(value)
    except (TypeError, ValueError):  # fmt: skip
        # "1e" / "12%" 这类看起来像数字但不是的文本：按非数值处理（调用方只关心真假）。
        logger.debug("状态值无法解析为数值: %r", value)
        return None
    return number if math.isfinite(number) else None


def _numeric_jump(old_state: Any, new_state: Any) -> bool:
    """数值是否发生了「需要留痕」的突变：跨零 / 从零起跳 / 变化率超阈值。"""
    before = _numeric_value(old_state)
    after = _numeric_value(new_state)
    if before is None or after is None:
        return False
    if before == after:
        return False
    # 跨零（含 0 → 非 0）：开关型读数（功率、流量）从静止起跳是最有信息量的时刻。
    if before == 0 or after == 0 or (before < 0) != (after < 0):
        return True
    return abs(after - before) / max(abs(before), abs(after)) >= NUMERIC_RECORD_RATIO


def _aware_to_naive_utc(value: Any) -> datetime:
    """把时间归一成 naive UTC。

    落库口径统一为 naive UTC：``_parse_time`` 已经这样归一，但从库里读回的
    ``previous.changed_at`` 也是 naive —— 若调用方直接塞进来 aware datetime，
    时长相减会抛「can't subtract offset-naive and offset-aware」，整批写入失败。
    """
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            return value.astimezone(UTC).replace(tzinfo=None)
        return value
    return _parse_time(value)


def _parse_time(raw: Any) -> datetime:
    """解析 HA 的 ISO 时间；非法 / 缺失回退当前时间（不带时区偏移，落库口径统一）。"""
    if isinstance(raw, datetime):
        moment = raw
    elif isinstance(raw, str) and raw.strip():
        text = raw.strip().replace("Z", "+00:00")
        try:
            moment = datetime.fromisoformat(text)
        except ValueError:
            logger.debug("状态时间格式非法，回退当前时间: %s", text)
            moment = datetime.now(UTC)
    else:
        moment = datetime.now(UTC)
    if moment.tzinfo is not None:
        moment = moment.astimezone(UTC).replace(tzinfo=None)
    return moment


def _state_of(value: Any) -> str | None:
    if isinstance(value, dict):
        state = value.get("state")
        return str(state) if state is not None else None
    if isinstance(value, str):
        return value
    return None


class AgentTimelineService:
    """状态翻转时序记录与查询。"""

    def __init__(
        self,
        session_factory: Any = None,
        state_store: Any = None,
        enrichment: Any = None,
        event_bus: Any = None,
        *,
        log_session_factory: Any = None,
    ) -> None:
        #: 业务库会话（保留策略读取 ``system_configs`` 等）。
        self._session_factory = session_factory
        #: 日志库会话（``agent_context_timeline`` 住在这里：实测每天 20 万行，是写入最热的
        #: 时序表）。未提供时回退业务库 —— 自检与单文件部署只有一份库。
        self._log_session_factory = log_session_factory or session_factory
        self._state_store = state_store
        self._enrichment = enrichment
        self._event_bus = event_bus
        #: entity_id → (monotonic, actor 名称)
        self._local_marks: dict[str, tuple[float, str]] = {}
        #: 数值传感器节流表：entity_id → 上次落库的 monotonic 时刻
        self._numeric_last: dict[str, float] = {}
        self._written = 0
        self._dropped = 0
        self._prune_lock = asyncio.Lock()
        self._retention_days = _resolve_retention_days()
        #: 写入队列与单消费者：把「每条状态变更一个后台任务」收敛成一次批量落库，
        #: 避免传感器抖动时几十个线程同时抢 SQLite 写锁。
        self._queue: asyncio.Queue[dict[str, Any]] | None = None
        self._consumer: asyncio.Task[None] | None = None
        self._last_prune = 0.0
        #: 区域归因失败计数与限流告警时间（见 ``_warn_area_failure``）。
        self._area_warn_count = 0
        self._area_warn_at = 0.0
        #: ``ops`` 配置读取器：用于 ``eventLogSkipSensorTimeline``（跳过 sensor 域时序）。
        #: 由装配层注入，未注入时按默认「不跳过」处理。
        self._ops_provider: Any = None

    def set_ops_provider(self, provider: Any) -> None:
        """注入 ``ops`` 分区读取器（``Callable[[], dict]``）。

        ``eventLogSkipSensorTimeline`` 此前只有默认值与校验、设置页也有开关，
        但**没有任何消费者** —— 用户勾上「跳过 sensor 时间线」完全没有效果。
        """
        self._ops_provider = provider

    def _skip_sensor_timeline(self) -> bool:
        provider = self._ops_provider
        if not callable(provider):
            return False
        try:
            ops = provider()
        except Exception:  # 配置读失败按「不跳过」处理：宁可多写也不要静默丢时序
            logger.debug("读取 ops 配置失败，按不跳过 sensor 时序处理", exc_info=True)
            return False
        if not isinstance(ops, dict):
            return False
        return ops.get("eventLogSkipSensorTimeline") is True

    # 生命周期 / 事件绑定
    def bind_events(self) -> None:
        """订阅状态变更事件（幂等：重复绑定会重复写，故只由装配层调用一次）。"""
        if self._event_bus is None:
            return
        self._event_bus.on("ha.state_changed", self._on_single)
        self._event_bus.on("ha.state_changed.batch", self._on_batch)

    def _on_single(self, payload: Any) -> None:
        if isinstance(payload, dict) and payload.get("entity_id"):
            self._schedule(payload)

    def _on_batch(self, payload: Any) -> None:
        changes = payload.get("changes") if isinstance(payload, dict) else None
        if not isinstance(changes, list):
            return
        for change in changes:
            if isinstance(change, dict) and change.get("entity_id"):
                self._schedule(change)

    def _schedule(self, change: dict[str, Any]) -> None:
        # 上游会在同一次 fan-out 里就地补全 old_state，必须立即拷出需要的字段
        new_state = change.get("new_state")
        new_state_obj = read_json_object(new_state, {}) if isinstance(new_state, dict) else {}
        snapshot = {
            "entity_id": str(change.get("entity_id") or ""),
            "old_state": _state_of(change.get("old_state")),
            "new_state": _state_of(new_state),
            "changed_at": change.get("changed_at") or new_state_obj.get("last_changed"),
            "context": change.get("context") or new_state_obj.get("context"),
            "attributes": new_state_obj.get("attributes") if isinstance(new_state_obj.get("attributes"), dict) else {},
        }
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            logger.debug("无运行中的事件循环，跳过时序写入: %s", snapshot.get("entity_id"))
            return
        if self._should_skip_numeric(snapshot):
            return
        self._ensure_consumer(loop)
        queue = self._queue
        if queue is None:
            return
        try:
            queue.put_nowait(snapshot)
        except asyncio.QueueFull:
            self._dropped += 1
            if self._dropped == 1 or self._dropped % 500 == 0:
                logger.warning(
                    "设备时序写入队列已满（容量 %s），丢弃事件累计 %s 条",
                    WRITE_QUEUE_MAXSIZE,
                    self._dropped,
                )

    def _should_skip_numeric(self, snapshot: dict[str, Any]) -> bool:
        entity_id = str(snapshot.get("entity_id") or "")
        # 纯时间刻度（几点几分）永远不是「设备状态翻转」，直接丢弃。
        if entity_id.startswith(CLOCK_ENTITY_PATTERNS):
            return True
        domain = entity_id.split(".", 1)[0]
        # 「跳过 sensor 时间线」：配置项此前无消费者，勾了也不生效。
        # sensor 是写入量最大的一类（实测占大头），跳过能显著降低时序表体积。
        if domain == "sensor" and self._skip_sensor_timeline():
            return True
        if domain not in NUMERIC_THROTTLE_DOMAINS:
            return False
        old_state = snapshot.get("old_state")
        new_state = snapshot.get("new_state")
        if not (_is_numeric_text(old_state) and _is_numeric_text(new_state)):
            return False
        now = time.monotonic()
        if _numeric_jump(old_state, new_state):
            # 真实突变：立刻记录，并把节流时间戳推到当前，避免紧接着的抖动又写一条。
            self._remember_numeric(entity_id, now)
            return False
        last = self._numeric_last.get(entity_id)
        if last is not None and now - last < NUMERIC_THROTTLE_SECONDS:
            return True
        self._remember_numeric(entity_id, now)
        return False

    def _remember_numeric(self, entity_id: str, now: float) -> None:
        if len(self._numeric_last) >= NUMERIC_THROTTLE_MAX_KEYS:
            # 宁可整体丢弃重建，也不让节流表随设备数无界增长。
            self._numeric_last.clear()
        self._numeric_last[entity_id] = now

    def _ensure_consumer(self, loop: asyncio.AbstractEventLoop) -> None:
        """确保写入消费者在跑（懒启动，避免在模块导入期绑事件循环）。"""
        if self._queue is None:
            self._queue = asyncio.Queue(maxsize=WRITE_QUEUE_MAXSIZE)
        consumer = self._consumer
        if consumer is None or consumer.done():
            self._consumer = loop.create_task(self._consume_loop(), name="agent-timeline-writer")

    async def _consume_loop(self) -> None:
        """单消费者：成批取出、成批落库（一个事务写一批）。"""
        queue = self._queue
        if queue is None:
            return
        while True:
            first = await queue.get()
            batch = [first]
            while len(batch) < WRITE_BATCH_SIZE and not queue.empty():
                batch.append(queue.get_nowait())
            try:
                await self._record_batch(batch)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("批量写入设备时序失败: %s (%s 条)", exc, len(batch))
            finally:
                for _ in batch:
                    queue.task_done()

    async def close(self) -> None:
        """停止写入消费者，并把队列里剩余的事件落库（lifespan 关停时调用）。"""
        consumer = self._consumer
        self._consumer = None
        if consumer is not None and not consumer.done():
            consumer.cancel()
            try:
                await consumer
            except asyncio.CancelledError:
                logger.debug("设备时序写入消费者已取消")
        queue = self._queue
        self._queue = None
        if queue is None:
            return
        pending: list[dict[str, Any]] = []
        while not queue.empty():
            pending.append(queue.get_nowait())
        rows = [row for row in (self._prepare(snapshot) for snapshot in pending) if row]
        if rows:
            try:
                await run_db(self._write_many_sync, rows)
            except Exception as exc:
                logger.debug("关停时落盘设备时序失败: %s", exc)

    # 本地命令标记
    def mark_local_control(self, entity_id: str, actor: Any = None) -> None:
        """记下「这条命令是本进程刚下发的」，让随后的状态翻转归因为手动操作。"""
        ident = str(entity_id or "").strip()
        if not ident:
            return
        username = ""
        if isinstance(actor, str):
            username = actor
        elif actor is not None:
            username = str(getattr(actor, "username", "") or getattr(actor, "user_id", "") or "")
        now = time.monotonic()
        # 顺带清理过期标记，避免长期运行后字典只增不减
        for key, (stamp, _name) in list(self._local_marks.items()):
            if now - stamp > LOCAL_MARK_TTL_SECONDS:
                self._local_marks.pop(key, None)
        self._local_marks[ident] = (now, username)

    def _consume_local_mark(self, entity_id: str) -> str | None:
        entry = self._local_marks.pop(entity_id, None)
        if entry is None:
            return None
        stamp, username = entry
        if time.monotonic() - stamp > LOCAL_MARK_TTL_SECONDS:
            return None
        return username or ""

    # 归因
    def _resolve_source(self, entity_id: str, context: Any) -> tuple[str, str]:
        context_obj = context if isinstance(context, dict) else {}
        username = self._consume_local_mark(entity_id)
        if username is not None:
            return SOURCE_MANUAL, username
        if context_obj.get("user_id"):
            return SOURCE_MANUAL, str(context_obj.get("user_id"))
        if context_obj.get("parent_id"):
            return SOURCE_AUTOMATION, ""
        return SOURCE_EXTERNAL, ""

    # 区域 / 同房间快照
    def _area_of(self, entity_id: str, attributes: dict[str, Any]) -> tuple[str, str]:
        area_id = str(attributes.get("area_id") or "").strip()
        area_name = str(attributes.get("area_name") or "").strip()
        if area_id or area_name:
            return area_id, area_name
        enrichment = self._enrichment
        if enrichment is None:
            return "", ""
        try:
            entity = self._state_store.get(entity_id) if self._state_store is not None else None
            enriched = enrichment.enrich_entity_sync(entity or {}) if entity else {}
        except Exception as exc:
            logger.debug("解析设备区域失败: %s", entity_id, exc_info=True)
            self._warn_area_failure(f"解析设备区域失败: {entity_id} ({exc})")
            return "", ""
        attrs = read_json_object(enriched, {}).get("attributes")
        attrs = attrs if isinstance(attrs, dict) else {}
        area_id = str(attrs.get("area_id") or "")
        area_name = str(attrs.get("area_name") or "")
        if not area_id:
            ready = bool(getattr(enrichment, "is_ready", False))
            if ready:
                # 索引已建好却仍取不到区域：这是「该实体本就未分配房间」
                # （实测 ha_devices 212 台里有 92 台没有 area_id），属正常数据，
                # 归因列留空就是正确结果，不该报成故障。只有索引没建好时
                # （ready=False）整列 areaId 才会空掉 —— 那才是要抓的失效。
                logger.debug("实体未分配区域: %s", entity_id)
            else:
                self._warn_area_failure(f"区域索引尚未加载（enrichment ready={ready}），{entity_id} 的 areaId 将写空")
        return area_id, area_name

    def _warn_area_failure(self, message: str) -> None:
        """区域归因失败告警（5 分钟一条，避免刷屏）。

        ``areaId`` 与 ``peerSnapshot`` 都是「有值才有用」的列：整列空掉时功能其实
        已经失效，只是不会报错。限流告警 + 计数是唯一能让它被发现的方式。
        """
        self._area_warn_count += 1
        now = time.monotonic()
        if now - self._area_warn_at < 300:
            return
        self._area_warn_at = now
        logger.warning("设备时序区域归因异常（累计 %s 次）：%s", self._area_warn_count, message)

    def _peer_snapshot(self, area_id: str, exclude_entity: str) -> dict[str, str]:
        """同房间其它设备的当前状态（限量），供因果复盘。"""
        if not area_id or self._state_store is None:
            return {}
        peers: dict[str, str] = {}
        try:
            ids: list[str] = []
            enrichment = self._enrichment
            if enrichment is not None:
                ids = list(enrichment.get_entity_ids_by_area_id(area_id))
            if not ids:
                return {}
            for entity_id in ids:
                if len(peers) >= MAX_PEERS:
                    break
                if entity_id == exclude_entity:
                    continue
                entity = self._state_store.get(entity_id)
                if not entity:
                    continue
                state = _state_of(entity)
                if state is not None:
                    peers[entity_id] = state
        except Exception:
            logger.debug("同房间状态快照失败", exc_info=True)
        return peers

    # 写入
    async def _record(self, snapshot: dict[str, Any]) -> None:
        """单条记录（保留给直接调用方与小批量路径）。"""
        row = self._prepare(snapshot)
        if row is None:
            return
        try:
            await run_db(self._write_many_sync, [row])
        except Exception as exc:
            logger.debug("写入设备时序失败: %s (%s)", row.get("entity_id"), exc)
            return
        self._after_written(1)

    async def _record_batch(self, snapshots: list[dict[str, Any]]) -> None:
        """批量记录：区域/同房间富化在事件循环里做，落库合并成一个事务。"""
        rows = [row for row in (self._prepare(snapshot) for snapshot in snapshots) if row]
        if not rows:
            return
        await run_db(self._write_many_sync, rows)
        self._after_written(len(rows))

    def _prepare(self, snapshot: dict[str, Any]) -> dict[str, Any] | None:
        """把一条状态变更归一成待写入的行；不是有效翻转时返回 ``None``。"""
        entity_id = str(snapshot.get("entity_id") or "")
        new_state = snapshot.get("new_state")
        old_state = snapshot.get("old_state")
        if not entity_id or new_state is None:
            return None
        if old_state == new_state:
            # 同状态重发（属性抖动 / 区域补全）不是翻转，不记录
            return None
        domain = entity_id.split(".", 1)[0]
        attributes = snapshot.get("attributes")
        attributes = attributes if isinstance(attributes, dict) else {}
        area_id, area_name = self._area_of(entity_id, attributes)
        trigger_source, actor = self._resolve_source(entity_id, snapshot.get("context"))
        peers = self._peer_snapshot(area_id, entity_id)
        changed_at = _parse_time(snapshot.get("changed_at"))
        return {
            "entity_id": entity_id,
            "domain": domain,
            "area_id": area_id,
            "area_name": area_name,
            "old_state": old_state,
            "new_state": new_state,
            "changed_at": changed_at,
            "trigger_source": trigger_source,
            "actor": actor,
            "context": _slim_context(snapshot.get("context")),
            "peer_snapshot": peers,
        }

    def _after_written(self, count: int) -> None:
        self._written += count
        self._maybe_prune()

    def _maybe_prune(self) -> None:
        """按时间节流触发保留期清理（不再按「每 200 条」触发）。"""
        now = time.monotonic()
        if now - self._last_prune < PRUNE_MIN_INTERVAL_SECONDS:
            return
        self._last_prune = now
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            logger.debug("无运行中的事件循环，跳过保留期清理")
            return
        spawn_background(self.prune())

    def _write_many_sync(self, rows: list[dict[str, Any]]) -> None:
        if self._log_session_factory is None or not rows:
            return
        with self._log_session_factory() as session:
            pending: dict[str, Any] = {}
            entity_ids = {str(row["entity_id"]) for row in rows}
            # 只取结算需要的五列。整行实体会把 ``context`` / ``peerSnapshot`` /
            # ``oldState`` / ``newState`` 四个 TEXT 一起读出来（``peerSnapshot`` 平均 176B），
            # 而这个查询在**每一次**状态批次写入时都要跑一遍；实体本身在下面一个都不复用。
            # 慢查询日志里这条实测 226ms，其中很大一块是这些列的多余回表。
            existing = (
                session.execute(
                    select(AgentContextTimeline)
                    .options(
                        load_only(
                            AgentContextTimeline.id,
                            AgentContextTimeline.entity_id,
                            AgentContextTimeline.changed_at,
                            AgentContextTimeline.ended_at,
                            AgentContextTimeline.duration_seconds,
                        )
                    )
                    .where(
                        AgentContextTimeline.entity_id.in_(entity_ids),
                        AgentContextTimeline.ended_at.is_(None),
                    )
                    .order_by(AgentContextTimeline.changed_at.asc())
                )
                .scalars()
                .all()
            )
            # 同一实体可能已经有多条「未结束」记录（并发写升级 / 旧版本遗留：实测 787 台
            # 设备共 1051 条，单台最多 70 条）。只结算最新那条会让更旧的一直停在
            # ``endedAt = NULL``，而**每一次**写这批实体都要把它们重新捞出来 —— 这是这条
            # 写路径唯一会只增不减的成本。这里按 ``changedAt`` 升序把整条链逐条接通，
            # 顺带把历史脏数据修好。
            open_chains: dict[str, list[AgentContextTimeline]] = {}
            for previous in existing:  # 已按 changedAt 升序
                open_chains.setdefault(previous.entity_id, []).append(previous)
            for chain in open_chains.values():
                for earlier, later in itertools.pairwise(chain):
                    self._settle(earlier, later.changed_at)
                pending[chain[0].entity_id] = chain[-1]

            created: list[AgentContextTimeline] = []
            for row in rows:
                entity_id = str(row["entity_id"])
                changed_at = _aware_to_naive_utc(row["changed_at"])
                previous = pending.get(entity_id)
                if previous is not None:
                    self._settle(previous, changed_at)
                record = AgentContextTimeline(
                    entity_id=entity_id,
                    domain=row["domain"],
                    area_id=row["area_id"],
                    area_name=row["area_name"],
                    old_state=row["old_state"],
                    new_state=row["new_state"],
                    changed_at=changed_at,
                    trigger_source=row["trigger_source"],
                    actor=row["actor"],
                    context=json.dumps(row["context"], ensure_ascii=False),
                    peer_snapshot=json.dumps(row["peer_snapshot"], ensure_ascii=False),
                )
                created.append(record)
                pending[entity_id] = record
            session.add_all(created)
            session.commit()

    @staticmethod
    def _settle(previous: AgentContextTimeline, boundary: datetime) -> None:
        """用下一条记录的时刻结算一条「未结束」记录。

        边界夹到不早于自身的 ``changed_at``：HA 补发批量事件时确实出现过乱序（库里实测
        8 行 ``endedAt < changedAt``），时长本来就会被压成 0，但留下一个「负区间」会让
        因果复盘看到一段根本不存在的时间。
        """
        moment = max(boundary, previous.changed_at)
        previous.ended_at = moment
        previous.duration_seconds = max(0, int((moment - previous.changed_at).total_seconds()))

    # 查询
    async def query(
        self,
        *,
        entity_id: str = "",
        area_id: str = "",
        hours: int = 24,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """按实体 / 区域 + 时间窗查询翻转记录（最新在前）。"""
        hours = max(1, min(24 * 60, int(hours or 24)))
        limit = max(1, min(MAX_QUERY_ROWS, int(limit or 50)))
        since = datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=hours)
        try:
            rows = await run_db(self._query_sync, entity_id, area_id, since, limit)
        except Exception as exc:
            logger.warning("查询设备时序失败: %s", exc)
            return []
        return rows

    def _query_sync(self, entity_id: str, area_id: str, since: datetime, limit: int) -> list[dict[str, Any]]:
        if self._log_session_factory is None:
            return []
        with self._log_session_factory() as session:
            query = select(AgentContextTimeline).where(AgentContextTimeline.changed_at >= since)
            if entity_id:
                query = query.where(AgentContextTimeline.entity_id == entity_id)
            if area_id:
                query = query.where(AgentContextTimeline.area_id == area_id)
            rows = list(session.execute(query.order_by(AgentContextTimeline.changed_at.desc()).limit(limit)).scalars())
        return [
            {
                "entityId": row.entity_id,
                "domain": row.domain,
                "areaId": row.area_id or "",
                "areaName": row.area_name or "",
                "oldState": row.old_state,
                "newState": row.new_state,
                "changedAt": row.changed_at.isoformat() if row.changed_at else None,
                "endedAt": row.ended_at.isoformat() if row.ended_at else None,
                "durationSeconds": row.duration_seconds,
                "triggerSource": row.trigger_source,
                "actor": row.actor or "",
                "peerSnapshot": read_json_object(row.peer_snapshot, {}),
            }
            for row in rows
        ]

    async def last_on_since(self, entity_ids: list[str]) -> dict[str, datetime]:
        """取每个实体最近一次「变为开启」的时间（看门狗判断空转时长用）。"""
        ids = [str(item) for item in entity_ids if item]
        if not ids or self._log_session_factory is None:
            return {}
        try:
            return await run_db(self._last_on_sync, ids)
        except Exception as exc:
            logger.debug("读取设备开启时间失败: %s", exc)
            return {}

    def _last_on_sync(self, entity_ids: list[str]) -> dict[str, datetime]:
        """取每个实体最近一次「变为开启」的时间（看门狗判断空转时长用）。

        两段式，原因是一条语句扫全历史会随库体积劣化：

        - 调用方（看门狗）传进来的都是**当前处于开启态**的设备，它们在时序里的
          「当前状态」就是那条 ``endedAt IS NULL`` 的记录 —— 一次 ``open_idx``
          索引 seek 就能拿到，每台一行；
        - 老实现是 ``WHERE entityId IN (...) AND newState IN (...)`` 再
          ``ORDER BY changedAt DESC``：没有能同时满足这两个条件的索引，只能对每台设备
          沿实体索引扫**全部历史**再用临时 B 树排序。实测对一台 11.5 万行的实体单独
          跑就是 0.25s，几家店的热门实体凑一起 4–7s。
        - 没有未结束记录的实体（新装 / 行被保留期清掉了）才回退扫历史，且只扫这些实体、
          带上限 —— 正常情况下这个集合是空的。
        """
        if self._log_session_factory is None:
            return {}
        ids = [str(item) for item in entity_ids if item]
        if not ids:
            return {}
        on_states = ("on", "open", "playing", "heat", "cool", "auto", "heat_cool", "dry", "fan_only")
        result: dict[str, datetime] = {}
        with self._log_session_factory() as session:
            open_rows = session.execute(
                select(
                    AgentContextTimeline.entity_id,
                    AgentContextTimeline.changed_at,
                )
                .where(
                    AgentContextTimeline.entity_id.in_(ids),
                    AgentContextTimeline.new_state.in_(on_states),
                    AgentContextTimeline.ended_at.is_(None),
                )
                .order_by(AgentContextTimeline.changed_at.desc())
            ).all()
            for entity_id, changed_at in open_rows:
                result.setdefault(entity_id, changed_at)
            missing = [item for item in ids if item not in result]
            if not missing:
                return result
            rows = session.execute(
                select(
                    AgentContextTimeline.entity_id,
                    AgentContextTimeline.changed_at,
                )
                .where(
                    AgentContextTimeline.entity_id.in_(missing),
                    AgentContextTimeline.new_state.in_(on_states),
                )
                .order_by(AgentContextTimeline.changed_at.desc())
                .limit(LAST_ON_FALLBACK_ROWS)
            ).all()
        for entity_id, changed_at in rows:
            result.setdefault(entity_id, changed_at)
        return result

    # 保留期
    async def prune(self) -> int:
        """清理超过保留期的时序记录（返回删除条数）。"""
        if self._log_session_factory is None:
            return 0
        async with self._prune_lock:
            cutoff = datetime.now(UTC).replace(tzinfo=None) - timedelta(days=self._retention_days)
            try:
                removed = await run_db(self._prune_sync, cutoff)
            except Exception as exc:
                logger.debug("清理设备时序失败: %s", exc)
                return 0
            if removed:
                logger.info("设备时序清理完成：删除 %s 行（保留 %s 天）", removed, self._retention_days)
            return removed

    def _prune_sync(self, cutoff: datetime) -> int:
        if self._log_session_factory is None:
            return 0
        total = 0
        for _ in range(PRUNE_MAX_BATCHES):
            with self._log_session_factory() as session:
                ids = list(
                    session.execute(
                        select(AgentContextTimeline.id)
                        .where(AgentContextTimeline.changed_at < cutoff)
                        .limit(PRUNE_BATCH_SIZE)
                    ).scalars()
                )
                if not ids:
                    break
                result = session.execute(delete(AgentContextTimeline).where(AgentContextTimeline.id.in_(ids)))
                session.commit()
                total += int(result.rowcount or 0)
            if len(ids) < PRUNE_BATCH_SIZE:
                break
        return total

    #: 未结束链路修复一次最多处理多少行。超过就整批跳过并告警 —— 该量级的脏数据应
    #: 走单独的维护脚本，不该在启动期顺手做掉。
    REPAIR_MAX_ROWS = 20000

    async def repair_open_chains(self) -> int:
        """把同一实体的多条「未结束」记录收敛成一条（返回被结算掉的条数）。

        写路径 ``_write_many_sync`` 已经会在**下一次**写到该实体时把整条链接通，但它
        只能修「还会继续变化」的实体：已经停更的实体（换掉的传感器、删掉的设备）会一直
        把 ``endedAt = NULL`` 留着。实测 787 个实体共 1044 条未结束记录，其中一个实体积了
        70 条 —— 这些行既让下面那条按 ``(entityId, endedAt)`` 的查询多返回 25% 的行，
        也让时长统计失真（除最后一条外，每条都停在一个不存在的「永远持续」状态）。

        保守落点：
        - 只动 ``endedAt IS NULL`` 的行，不碰任何已结算的历史；
        - 超过 ``REPAIR_MAX_ROWS`` 整批跳过，不拖慢启动；
        - 失败只记 debug，绝不影响启动。
        """
        if self._log_session_factory is None:
            return 0
        try:
            return await run_db(self._repair_open_chains_sync)
        except Exception as exc:
            logger.debug("未结束时序链路修复失败: %s", exc)
            return 0

    def _repair_open_chains_sync(self) -> int:
        if self._log_session_factory is None:
            return 0
        with self._log_session_factory() as session:
            rows = (
                session.execute(
                    select(AgentContextTimeline)
                    .options(
                        load_only(
                            AgentContextTimeline.id,
                            AgentContextTimeline.entity_id,
                            AgentContextTimeline.changed_at,
                            AgentContextTimeline.ended_at,
                            AgentContextTimeline.duration_seconds,
                        )
                    )
                    .where(AgentContextTimeline.ended_at.is_(None))
                    .order_by(
                        AgentContextTimeline.entity_id.asc(),
                        AgentContextTimeline.changed_at.asc(),
                    )
                    .limit(self.REPAIR_MAX_ROWS + 1)
                )
                .scalars()
                .all()
            )
            if len(rows) > self.REPAIR_MAX_ROWS:
                logger.warning(
                    "未结束时序记录超过 %s 条，跳过启动期修复（请用维护脚本处理）", self.REPAIR_MAX_ROWS
                )
                return 0
            settled = 0
            previous: AgentContextTimeline | None = None
            for row in rows:
                # 已按 (entity_id, changed_at) 升序：同实体的相邻两行构成一条链。
                if previous is not None and previous.entity_id == row.entity_id:
                    self._settle(previous, row.changed_at)
                    settled += 1
                previous = row
            if not settled:
                return 0
            session.commit()
            logger.info("未结束时序链路修复：收敛 %s 条重复记录", settled)
            return settled

    #: 当前生效的保留天数（环境变量可覆盖）。
    @property
    def retention_days(self) -> int:
        return self._retention_days


__all__ = [
    "LEGACY_RETENTION_DAYS",
    "PRUNE_BATCH_SIZE",
    "PRUNE_MAX_BATCHES",
    "RETENTION_DAYS",
    "RETENTION_DAYS_ENV",
    "SOURCE_AUTOMATION",
    "SOURCE_EXTERNAL",
    "SOURCE_MANUAL",
    "AgentTimelineService",
]
