"""事件日志报表层（compare 四类报表的聚合与装配；对齐 Nest ``report.service.ts``）。

从 ``event_log.py`` 抽出：宿主 ``EventLogService`` 混入本层，只提供
``_database``（session factory）与 ``_ops``（ops 配置）两个依赖，使报表口径
可以独立演进与测试，不必穿过缓冲写入 / 保留清理的代码路径。
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, TypedDict

from sqlalchemy import func, or_, select

logger = logging.getLogger("homeos.event_log")


class ParsedStateDiff(TypedDict):
    state: str
    oldState: str
    attrText: str | None


class EventHistoryRow(TypedDict):
    id: Any
    entityId: str
    state: str
    oldState: str
    attrText: str | None
    stateDiff: str | None
    createdAt: str | None


class EventLogStatsPayload(TypedDict):
    total: int
    byDomain: dict[str, int]
    byTime: list[dict[str, Any]]
    topEntities: list[dict[str, Any]]


from .event_stats_rollup import ensure_backfilled, entity_totals, series_by_day
from ..client_power.energy_meter import (
    business_day_key,
    reading_to_kwh,
    resolve_business_timezone,
)
from ..energy.history import (
    _format_short_label,
    _round2,
    read_range_history,
    select_energy_candidates,
)
from ...platform.core.db.models import (
    DeviceUsageStat,
    EnergyCandidateEntity,
    EnvironmentRecord,
    EventLog,
)
from ...platform.security.entity_access import is_entity_allowed

BY_ENTITY_LIMIT = 20


# stateDiff 解析（对齐 util.ts parseStateDiff / mapEventLogHistoryRow）
def parse_state_diff(state_diff: str | None) -> ParsedStateDiff:
    if not state_diff:
        return {"state": "", "oldState": "", "attrText": None}
    if state_diff.startswith("attr:"):
        body = state_diff[5:]
        arrow = body.find("→")
        if arrow < 0:
            return {"state": "", "oldState": "", "attrText": body}
        key_part = body[:arrow]
        colon = key_part.find(":")
        key = key_part[:colon] if colon >= 0 else key_part
        old_raw = key_part[colon + 1 :] if colon >= 0 else ""
        new_raw = body[arrow + 1 :]
        attr_text = f"{key}: {old_raw} → {new_raw}" if colon >= 0 else body
        return {"state": "", "oldState": "", "attrText": attr_text}
    parts = state_diff.split("→")
    if len(parts) >= 2:
        return {"oldState": parts[0] or "", "state": parts[-1] or "", "attrText": None}
    return {"state": state_diff, "oldState": "", "attrText": None}


#: 历史列表只读这四列。列裁剪不是微优化：``oldState`` / ``newState`` 是 Text，
#: 单行几十到几百字节，200 行/页白读几十 KB，还会多触一次页访问。
#: 用列元组而不是 ``load_only``：后者在访问未加载列时会触发**逐行**延迟加载（N+1）。
#: 使用方必须只读这四个属性 —— 需要全文时走 ``include_full_state`` 那条分支。
HISTORY_COLUMNS = (
    EventLog.id,
    EventLog.entity_id,
    EventLog.state_diff,
    EventLog.created_at,
)


def map_history_row(event_log: Any) -> EventHistoryRow:
    """一条历史行 → DTO。

    入参可以是 ORM 实例，也可以是 ``select(*HISTORY_COLUMNS)`` 产出的 Row —— 两者对这四个
    字段都支持属性访问，因此不必为「裁剪后的查询」再写一份映射。
    """
    parsed = parse_state_diff(event_log.state_diff)
    return {
        "id": event_log.id,
        "entityId": event_log.entity_id,
        "state": parsed["state"],
        "oldState": parsed["oldState"],
        "attrText": parsed["attrText"],
        "stateDiff": event_log.state_diff,
        "createdAt": _iso(event_log.created_at),
    }


def resolve_event_log_time_granularity(window_hours: int) -> str:
    return "hour" if window_hours <= 48 else "day"


def build_event_log_stats(
    domain_rows: list[tuple[str, int]],
    entity_rows: list[tuple[str, int]],
    time_rows: list[tuple[str, int]],
    window_hours: int,
    now: datetime,
) -> EventLogStatsPayload:
    """装配 stats 报表。``now`` 必须显式传入家庭时区的「现在」（见 :func:`_report_now`）。

    传参而非回落 ``datetime.now()`` 是有意的：分桶键是**家庭时区墙钟**文本，坐标轴必须
    用同一坐标才能对齐，否则非 UTC 主机上会整体错位（东八区 8 小时）。
    """
    by_domain: dict[str, int] = {}
    total = 0
    for domain, count in domain_rows:
        by_domain[domain or ""] = int(count)
        total += int(count)
    return {
        "total": total,
        "byDomain": by_domain,
        "byTime": _build_time_series(time_rows, window_hours, now),
        "topEntities": [{"entityId": eid, "count": int(count)} for eid, count in entity_rows],
    }


def _bucket_frame_ms(reference: datetime) -> int:
    """把「现在」换算到分桶键所在坐标：**家庭时区墙钟按 UTC 解释**。

    ``_bucket_expr`` 先把 UTC 存储值平移家庭时区偏移再截取，得到的是家庭墙钟文本
    （东八区 ``2026-10-15 20``）；:func:`_parse_bucket_key` 又把它当 UTC 解析。两者相抵，
    坐标轴就必须用同一种「墙钟字段按 UTC 解释」的毫秒。用 ``datetime.now()``（naive
    本地时间）当坐标轴，在 UTC 容器里会与东八区数据整体错位 8 小时，还会把窗口外的数据
    塞成额外的时间点。
    """
    wall_clock = reference.replace(tzinfo=None) if reference.tzinfo is not None else reference
    return int(wall_clock.replace(tzinfo=UTC).timestamp() * 1000)


def _build_time_series(rows: list[tuple[str, int]], window_hours: int, now: datetime) -> list[dict[str, Any]]:
    granularity = resolve_event_log_time_granularity(window_hours)
    bucket_seconds = 3600 if granularity == "hour" else 86_400
    now_ms = _bucket_frame_ms(now)
    window_ms = window_hours * 3600_000
    bucket_ms = bucket_seconds * 1000
    start = (now_ms - window_ms) // bucket_ms * bucket_ms
    end = now_ms // bucket_ms * bucket_ms
    buckets: dict[int, int] = {}
    ts = start
    while ts <= end:
        buckets[ts] = 0
        ts += bucket_ms
    for bucket_key, count in rows:
        parsed = _parse_bucket_key(bucket_key, granularity)
        if parsed is None:
            continue
        key = parsed // bucket_ms * bucket_ms
        buckets[key] = buckets.get(key, 0) + int(count)
    return [
        {"ts": ts, "count": count, "label": _format_time_label(ts, granularity)}
        for ts, count in sorted(buckets.items())
    ]


def _parse_bucket_key(bucket_key: str, granularity: str) -> int | None:
    if not bucket_key:
        return None
    try:
        if granularity == "hour":
            dt = datetime.strptime(bucket_key[:13], "%Y-%m-%d %H")
        else:
            dt = datetime.strptime(bucket_key[:10], "%Y-%m-%d")
    except ValueError:
        return None
    return int(dt.replace(tzinfo=UTC).timestamp() * 1000)


def _format_time_label(timestamp: int, granularity: str) -> str:
    dt = datetime.fromtimestamp(timestamp / 1000, tz=UTC)
    if granularity == "hour":
        return f"{dt.hour:02d}:00"
    return f"{dt.month}/{dt.day}"


# 周期对比报表辅助（对齐 report.service.ts）
def _start_of_day(day: datetime) -> datetime:
    return day.replace(hour=0, minute=0, second=0, microsecond=0)


def _monday_of(day: datetime) -> datetime:
    diff = day.weekday()  # 0=周一
    return _start_of_day(day - timedelta(days=diff))


def _format_day_label(day: datetime) -> str:
    return day.strftime("%Y-%m-%d")


def _build_day_labels(start: datetime, end: datetime) -> list[str]:
    labels: list[str] = []
    cursor = _start_of_day(start)
    last = _start_of_day(end)
    while cursor <= last and len(labels) < 62:
        labels.append(_format_day_label(cursor))
        cursor += timedelta(days=1)
    return labels


def _round1(number: float) -> float:
    return round(number * 10) / 10


def _build_compare_row(key: str, current: float, previous: float | None, rounder=_round2) -> dict[str, Any]:
    cur = rounder(current)
    prev = None if previous is None else rounder(previous)
    delta = rounder(cur - (prev or 0))
    delta_pct: float | None = None
    if prev is not None:
        delta_pct = _round1(delta / prev * 100) if prev != 0 else (None if cur != 0 else 0)
    return {"key": key, "current": cur, "previous": prev, "delta": delta, "deltaPct": delta_pct}


def _timezone_offset_minutes(timezone_name: str | None) -> int:
    offset = datetime.now(resolve_business_timezone(timezone_name)).utcoffset()
    return int(offset.total_seconds() // 60) if offset is not None else 0


def _resolve_ops_timezone_name(ops: dict[str, Any] | None) -> str | None:
    return str((ops or {}).get("homeTimezone") or "").strip() or None


def _report_now(ops: dict[str, Any] | None) -> datetime:
    """报表周期基准时间：取家庭时区的「现在」，避免 UTC 容器下日切错位。"""
    return datetime.now(resolve_business_timezone(_resolve_ops_timezone_name(ops)))


def normalize_energy_range(value: str | None) -> str:
    """能耗历史窗口归一：``W|week`` → ``W``，``M|month`` → ``M``，``Y|year`` → ``Y``。

    非法/缺省回落 ``W``（与参考实现一致），不抛错 —— 报表参数写错不该 400。
    """
    text = str(value or "").strip().lower()
    if text in ("m", "month"):
        return "M"
    if text in ("y", "year"):
        return "Y"
    return "W"


def _build_comparison_periods(granularity: str, now: datetime) -> dict[str, Any]:
    if granularity == "week":
        current_start = _monday_of(now)
        span = now - current_start
        return {
            "current": {"start": current_start, "end": now, "label": "本周"},
            "previous": {
                "start": current_start - timedelta(days=7),
                "end": current_start - timedelta(days=7) + span,
                "label": "上周",
            },
        }
    current_start = _start_of_day(now.replace(day=1))
    span = now - current_start
    prev_month_last = current_start - timedelta(days=1)
    previous_start = _start_of_day(prev_month_last.replace(day=1))
    return {
        "current": {"start": current_start, "end": now, "label": "本月"},
        "previous": {"start": previous_start, "end": previous_start + span, "label": "上月"},
    }


def _restriction_conditions(restrictions: list[str] | None) -> list[Any]:
    """把 restrictions 转为 row 级过滤条件（None 无限制；[] 全拒）。"""
    if restrictions is None:
        return []
    if not restrictions:
        return [EventLog.entity_id.in_([])]
    conditions: list[Any] = []
    for prefix in restrictions:
        if not prefix:
            continue
        if "." in prefix:
            conditions.append(EventLog.entity_id.like(f"{prefix}%"))
        else:
            conditions.append(EventLog.domain == prefix)
    return [or_(*conditions)] if conditions else [EventLog.entity_id.in_([])]


def _iso(moment: datetime | None) -> str | None:
    if moment is None:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


class EventLogReportMixin:
    """报表层：依赖宿主注入的 ``_database`` / ``_log_database`` 与 ``_ops``。"""

    # 宿主装配期注入：类体给 ``None`` 默认值，满足 ``reportUninitializedInstanceVariable``；
    # ``EventLogService.__init__`` 覆写。
    _database: Any = None
    #: **日志库**，与主库分开（日志量大时 ``EventLogService`` 会拿到独立 sqlite）。
    #: 报表读小时汇总表走的是它，不是 ``_database``：两张表不在同一个库里。
    _log_database: Any = None
    _ops: Any = None

    if TYPE_CHECKING:
        # 由 ``EnergyReportExtraMixin``（``domains/energy/report.py``）提供，本类在
        # ``EventLogService`` 里与它并列混入。不能在此处运行期导入那个模块：
        # 它反过来要 import 本模块的 ``normalize_energy_range``，会形成循环。
        def _with_cost(
            self, payload: dict[str, Any], ids: list[str], *, monthly: bool | None = None
        ) -> dict[str, Any]: ...

    def report_compare(self, compare_request: dict[str, Any]) -> dict[str, Any]:
        metric = compare_request.get("metric") or "events"
        if metric not in ("events", "energy", "environment", "device"):
            metric = "events"
        granularity = "month" if compare_request.get("granularity") == "month" else "week"
        field = compare_request.get("field") if compare_request.get("field") in ("humidity", "iaq") else "temperature"
        entity_ids = compare_request.get("entityIds")
        restrictions = compare_request.get("restrictions")
        periods = _build_comparison_periods(granularity, _report_now(self._ops))
        if metric == "environment":
            return self._build_environment_report(periods, granularity, field)
        if metric == "energy":
            return self._build_energy_report(periods, granularity, entity_ids, restrictions)
        if metric == "device":
            return self._build_device_report(periods, granularity, entity_ids, restrictions)
        return self._build_events_report(periods, granularity, entity_ids, restrictions)

    def _build_events_report(self, periods, granularity, entity_ids, restrictions) -> dict[str, Any]:
        # 报表读**小时汇总表**（与 /events/stats 同源）：原始行上的 GROUP BY 要把整个
        # 窗口物化再排序，且分桶键被 datetime() 包住时用不上索引（实测 227 万行 0.4–0.6s，
        # 12M 行时是秒级）。汇总表的 bucketKey 是写入时按家庭时区算好的墙钟文本，
        # 顺带解决了「单一固定偏移跨夏令时算错日期」的问题（F-14）。
        ensure_backfilled(
            self._log_database.session_factory,
            resolve_business_timezone(_resolve_ops_timezone_name(self._ops)),
        )
        with self._log_database.session_factory() as session:
            cur_series = self._aggregate_event_series(session, periods["current"], entity_ids, restrictions)
            prev_series = self._aggregate_event_series(session, periods["previous"], entity_ids, restrictions)
            cur_entities = self._aggregate_event_by_entity(session, periods["current"], entity_ids, restrictions)
            prev_entities = self._aggregate_event_by_entity(session, periods["previous"], entity_ids, restrictions)
        prev_map = dict(prev_entities)
        by_entity = [_build_compare_row(eid, count, prev_map.get(eid, 0), round) for eid, count in cur_entities]
        return self._assemble_response("events", granularity, None, "次", periods, cur_series, prev_series, by_entity)

    def _period_key_range(self, period) -> tuple[str, str]:
        """周期的「家庭时区小时键」闭区间（与汇总表的 ``bucketKey`` 同口径）。"""
        timezone = resolve_business_timezone(_resolve_ops_timezone_name(self._ops))
        start = period["start"].astimezone(timezone).strftime("%Y-%m-%d %H")
        end = period["end"].astimezone(timezone).strftime("%Y-%m-%d %H")
        return start, end

    def _aggregate_event_series(self, session, period, entity_ids, restrictions) -> list[dict[str, Any]]:
        start_key, end_key = self._period_key_range(period)
        mapping = dict(series_by_day(session, start_key=start_key, end_key=end_key))
        return [
            {"date": date, "label": _format_short_label(date), "value": mapping.get(date, 0)}
            for date in _build_day_labels(period["start"], period["end"])
        ]

    def _aggregate_event_by_entity(self, session, period, entity_ids, restrictions) -> list[tuple[str, int]]:
        start_key, end_key = self._period_key_range(period)
        return entity_totals(
            session,
            start_key=start_key,
            end_key=end_key,
            entity_ids=entity_ids,
            entity_prefixes=restrictions,
            limit=BY_ENTITY_LIMIT,
        )

    def _build_energy_report(self, periods, granularity, entity_ids, restrictions) -> dict[str, Any]:
        with self._database.session_factory() as session:
            ids = self._resolve_energy_entity_ids(session, entity_ids, restrictions)
            if not ids:
                empty_cur = _empty_series(periods["current"])
                empty_prev = _empty_series(periods["previous"])
                return self._assemble_response("energy", granularity, None, "kWh", periods, empty_cur, empty_prev, [])
            cur_rows = self._read_energy_deltas(session, periods["current"], ids)
            prev_rows = self._read_energy_deltas(session, periods["previous"], ids)
        cur_series = _to_energy_series(cur_rows, periods["current"])
        prev_series = _to_energy_series(prev_rows, periods["previous"])
        by_entity = _build_energy_by_entity(cur_rows, prev_rows, periods)
        response = self._assemble_response(
            "energy", granularity, None, "kWh", periods, cur_series, prev_series, by_entity
        )
        # 费用同期口径：小时行完整时逐小时精确计价，否则按段时长占比估算并标记。
        costed = self._with_cost({"unit": "kWh", "series": cur_series}, ids, monthly=granularity == "month")
        response["series"]["current"] = costed["series"]
        response["cost"] = costed["cost"]
        response["costCurrency"] = costed.get("costCurrency")
        response["costEstimated"] = costed["costEstimated"]
        return response

    def _resolve_energy_entity_ids(self, session, entity_ids, restrictions) -> list[str]:
        ids = [eid for (eid,) in session.execute(select(EnergyCandidateEntity.entity_id)).all()]
        # 未显式指定时只取主电表（全量求和会重复计费）；未绑定则按账户家族兜底，
        # 账单快照实体一律剔除（见 :func:`select_energy_candidates`）。
        primary = getattr(self, "_resolve_energy_primary_entities", set)()
        ids = select_energy_candidates(ids, keep=set(entity_ids) if entity_ids else primary)
        if restrictions is not None:
            ids = [eid for eid in ids if is_entity_allowed(eid, restrictions)]
        return ids

    def query_energy_history(
        self,
        range_key: str | None,
        entity_ids: list[str] | None = None,
        restrictions: list[str] | None = None,
        unit: str | None = None,
    ) -> dict[str, Any]:
        """能耗历史（``W`` 近 7 天 / ``M`` 近 30 天 / ``Y`` 近 12 个月）。

        与 ``/reports/compare`` 的区别：这里**直接读日/月聚合表**，不做事件流 LAG 差分。
        SGCC 的 30 天日列表正是落在这两张表里，因此国网账户无需 HA 历史也能出图；
        ``unit`` 由调用方声明（电 ``kWh`` / 气水 ``m³``），聚合表里两类行并存。
        """
        resolved = normalize_energy_range(range_key)
        today = _report_now(self._ops).date()
        with self._database.session_factory() as session:
            ids = self._resolve_energy_entity_ids(session, entity_ids, restrictions)
            payload = read_range_history(session, ids, today, resolved, unit)
        # 费用：有完整小时行时逐小时精确计价，否则按段时长占比估算（见 ``_with_cost``）。
        return self._with_cost(payload, ids)

    def _bucket_expr(self, column: Any, length: int) -> Any:
        """按家庭时区取分桶键（SQLite 下先平移再截取 ISO 文本）。

        存储值是 UTC ISO 文本，直接 ``substr(col,1,N)`` 得到的是 UTC 分桶；
        家庭时区非 UTC 时需先平移（``datetime(col, '+480 minutes')``）再截取，
        否则东八区 00:00–08:00 的数据会被算进前一天，与能源日聚合、报表标签全都对不上。
        时区偏移为 0 时保持原样，避免对 UTC 部署产生任何 SQL 差异。
        """
        offset_minutes = _timezone_offset_minutes(_resolve_ops_timezone_name(self._ops))
        if offset_minutes == 0:
            return func.substr(column, 1, length)
        shifted = func.datetime(column, f"{offset_minutes:+d} minutes")
        return func.substr(shifted, 1, length)

    def _energy_direct_grain_entities(self) -> set[str]:
        """读数**本身就是当日用量**的实体集合。

        口径为 ``day`` 的主表（如 ``sensor.*_daily_ele``）上报的就是「今天用了多少」，
        再对它做跨日 LAG 差分等于把当天的量再减一遍 —— 得到 0 或负数，报表全错。
        显式绑定的日累计佐证表同理。``month`` 口径仍是累计值，需要差分，不在此列。
        """
        resolver = getattr(self, "_resolve_energy_bindings", None)
        if not callable(resolver):
            return set()
        try:
            raw_bindings = resolver()
        except Exception:  # 配置读取失败按累计口径处理（最保守）
            logger.debug("能耗绑定读取失败，按累计口径处理", exc_info=True)
            return set()
        # ``resolver`` 来自 ``getattr``（类型降级为 object），这里把形状收敛成字典：
        # 拿到别的东西就按「没有日口径表」处理，而不是在 ``.get`` 上抛 AttributeError。
        if not isinstance(raw_bindings, dict):
            return set()
        bindings: dict[str, Any] = raw_bindings
        direct: set[str] = set()
        primary = str(bindings.get("primary") or "").strip()
        if primary and str(bindings.get("scope") or "total") == "day":
            direct.add(primary)
        day_source = str(bindings.get("day") or "").strip()
        if day_source:
            direct.add(day_source)
        return direct

    def _read_energy_deltas(self, session, period, ids) -> list[dict[str, Any]]:
        window_start = period["start"] - timedelta(days=7)
        timezone_name = _resolve_ops_timezone_name(self._ops)
        rows = session.execute(
            select(
                EventLog.entity_id,
                EventLog.created_at,
                EventLog.state_diff,
                EventLog.new_state,
            )
            .where(
                EventLog.created_at >= _naive_utc(window_start),
                EventLog.created_at < _naive_utc(period["end"]),
                EventLog.entity_id.in_(ids),
                EventLog.state_diff.is_not(None),
            )
            .order_by(EventLog.entity_id.asc(), EventLog.created_at.asc())
        ).all()
        # 取每 (entity, day) 末次读数，再按日序 LAG 差分
        last_by_day: dict[tuple[str, str], float] = {}
        for entity_id, created_at, state_diff, new_state in rows:
            if not state_diff or state_diff.startswith("attr:") or "→" not in state_diff:
                continue
            new_part = state_diff.split("→")[-1]
            try:
                value = float(new_part)
            except (TypeError, ValueError):  # fmt: skip
                continue
            # Wh / MWh 口径统一折算成 kWh：否则 Wh 电表在图表里会大 1000 倍，
            # 与 agent（读 EnergyUsageDaily，已折算）对不上。
            value = reading_to_kwh(value, _state_attributes(new_state))
            day = str(day_expr_value(created_at, timezone_name))[:10]
            last_by_day[(entity_id, day)] = value
        grouped: dict[str, list[tuple[str, float]]] = {}
        for (entity_id, day), value in last_by_day.items():
            grouped.setdefault(entity_id, []).append((day, value))
        day_deltas: list[dict[str, Any]] = []
        direct_grain = self._energy_direct_grain_entities()
        for entity_id, entries in grouped.items():
            entries.sort(key=lambda entry: entry[0])
            if entity_id in direct_grain:
                # 日累计口径：读数即当日用量，逐日直接取值，不做跨日差分。
                for day, value in entries:
                    day_deltas.append({"entityId": entity_id, "date": day, "delta": max(0.0, value)})
                continue
            previous: float | None = None
            for day, value in entries:
                if previous is None:
                    # 窗口内首日无前序读数：LAG 为 NULL，对齐 PG GREATEST 语义记为 0 增量
                    previous = value
                    day_deltas.append({"entityId": entity_id, "date": day, "delta": 0.0})
                    continue
                # 负跳变按表底重置处理：把重置后的读数作为本段用量（与
                # ``compute_meter_delta`` 同口径）。记成 0 会静默吞掉一段真实用电，
                # 而且月口径表在每月 1 日必然负跳变，那一天永远是 0。
                delta = value - previous if value >= previous else max(0.0, value)
                day_deltas.append({"entityId": entity_id, "date": day, "delta": delta})
                previous = value
        return day_deltas

    def _build_environment_report(self, periods, granularity, field) -> dict[str, Any]:
        unit = "%" if field == "humidity" else ("分" if field == "iaq" else "℃")
        column = {
            "humidity": EnvironmentRecord.humidity,
            "iaq": EnvironmentRecord.iaq_score,
            "temperature": EnvironmentRecord.temperature,
        }[field]
        with self._database.session_factory() as session:
            cur_series = self._aggregate_env_series(session, periods["current"], column)
            prev_series = self._aggregate_env_series(session, periods["previous"], column)
            cur_rooms = self._aggregate_env_by_room(session, periods["current"], column)
            prev_rooms = self._aggregate_env_by_room(session, periods["previous"], column)
        prev_map = dict(prev_rooms)
        by_entity = [_build_compare_row(room, avg or 0, prev_map.get(room), _round1) for room, avg in cur_rooms]
        return self._assemble_response(
            "environment", granularity, field, unit, periods, cur_series, prev_series, by_entity
        )

    def _aggregate_env_series(self, session, period, column) -> list[dict[str, Any]]:
        day_expr = self._bucket_expr(EnvironmentRecord.recorded_at, 10)
        rows = session.execute(
            select(day_expr, func.avg(column))
            .where(
                EnvironmentRecord.recorded_at >= _naive_utc(period["start"]),
                EnvironmentRecord.recorded_at < _naive_utc(period["end"]),
            )
            .group_by(day_expr)
        ).all()
        mapping = {bucket_key: (None if avg is None else _round1(float(avg))) for bucket_key, avg in rows}
        return [
            {
                "date": date,
                "label": _format_short_label(date),
                "value": mapping.get(date),
            }
            for date in _build_day_labels(period["start"], period["end"])
        ]

    def _aggregate_env_by_room(self, session, period, column) -> list[tuple[str, float | None]]:
        rows = session.execute(
            select(EnvironmentRecord.room, func.avg(column))
            .where(
                EnvironmentRecord.recorded_at >= _naive_utc(period["start"]),
                EnvironmentRecord.recorded_at < _naive_utc(period["end"]),
            )
            .group_by(EnvironmentRecord.room)
            .order_by(func.avg(column).desc())
            .limit(BY_ENTITY_LIMIT)
        ).all()
        return [(bucket_key, None if avg is None else float(avg)) for bucket_key, avg in rows]

    def _build_device_report(self, periods, granularity, entity_ids, restrictions) -> dict[str, Any]:
        with self._database.session_factory() as session:
            ids = self._resolve_device_entity_ids(session, periods, entity_ids, restrictions)
            if ids is not None and not ids:
                return self._assemble_response(
                    "device",
                    granularity,
                    None,
                    "小时",
                    periods,
                    _empty_series(periods["current"]),
                    _empty_series(periods["previous"]),
                    [],
                )
            cur_rows = self._aggregate_device_series(session, periods["current"], ids)
            prev_rows = self._aggregate_device_series(session, periods["previous"], ids)
            cur_entities = self._aggregate_device_by_entity(session, periods["current"], ids)
            prev_entities = self._aggregate_device_by_entity(session, periods["previous"], ids)
        prev_map = dict(prev_entities)
        by_entity = [_build_compare_row(eid, ms / 3_600_000, prev_map.get(eid, 0)) for eid, ms in cur_entities]
        return self._assemble_response(
            "device",
            granularity,
            None,
            "小时",
            periods,
            _to_hours_series(cur_rows, periods["current"]),
            _to_hours_series(prev_rows, periods["previous"]),
            by_entity,
        )

    def _resolve_device_entity_ids(self, session, periods, entity_ids, restrictions) -> list[str] | None:
        if restrictions is None and not entity_ids:
            return None
        start_day = _format_day_label(periods["current"]["start"])
        end_day = _format_day_label(periods["current"]["end"])
        ids = [
            entity_id
            for (entity_id,) in session.execute(
                select(DeviceUsageStat.entity_id)
                .where(DeviceUsageStat.day >= start_day, DeviceUsageStat.day <= end_day)
                .distinct()
            ).all()
        ]
        if entity_ids:
            wanted = set(entity_ids)
            ids = [eid for eid in ids if eid in wanted]
        if restrictions is not None:
            ids = [eid for eid in ids if is_entity_allowed(eid, restrictions)]
        return ids

    def _aggregate_device_series(self, session, period, ids) -> list[tuple[str, float]]:
        start_day = _format_day_label(period["start"])
        end_day = _format_day_label(period["end"])
        conditions: list[Any] = [DeviceUsageStat.day >= start_day, DeviceUsageStat.day <= end_day]
        if ids is not None:
            conditions.append(DeviceUsageStat.entity_id.in_(ids))
        rows = session.execute(
            select(DeviceUsageStat.day, func.sum(DeviceUsageStat.total_runtime_ms))
            .where(*conditions)
            .group_by(DeviceUsageStat.day)
            .order_by(DeviceUsageStat.day.asc())
        ).all()
        return [(bucket_key, float(total or 0)) for bucket_key, total in rows]

    def _aggregate_device_by_entity(self, session, period, ids) -> list[tuple[str, float]]:
        start_day = _format_day_label(period["start"])
        end_day = _format_day_label(period["end"])
        conditions: list[Any] = [DeviceUsageStat.day >= start_day, DeviceUsageStat.day <= end_day]
        if ids is not None:
            conditions.append(DeviceUsageStat.entity_id.in_(ids))
        rows = session.execute(
            select(DeviceUsageStat.entity_id, func.sum(DeviceUsageStat.total_runtime_ms))
            .where(*conditions)
            .group_by(DeviceUsageStat.entity_id)
            .order_by(func.sum(DeviceUsageStat.total_runtime_ms).desc())
            .limit(BY_ENTITY_LIMIT)
        ).all()
        return [(bucket_key, float(total or 0)) for bucket_key, total in rows]

    # ---- 响应组装 ----
    def _assemble_response(
        self, metric, granularity, field, unit, periods, cur_series, prev_series, by_entity
    ) -> dict[str, Any]:
        def sum_of(points):
            return sum((p["value"] or 0) for p in points)

        def mean_of(points):
            values = [p["value"] for p in points if p["value"] is not None]
            return sum(values) / len(values) if values else None

        current_total = (mean_of(cur_series) or 0) if metric == "environment" else sum_of(cur_series)
        previous_total = mean_of(prev_series) if metric == "environment" else sum_of(prev_series)
        rounder = round if metric == "events" else _round2
        totals = _build_compare_row("total", current_total, previous_total, rounder)
        return {
            "metric": metric,
            "granularity": granularity,
            "field": field if metric == "environment" else None,
            "unit": unit,
            "periods": {
                "current": {
                    "start": _iso(periods["current"]["start"]),
                    "end": _iso(periods["current"]["end"]),
                    "label": periods["current"]["label"],
                },
                "previous": {
                    "start": _iso(periods["previous"]["start"]),
                    "end": _iso(periods["previous"]["end"]),
                    "label": periods["previous"]["label"],
                },
            },
            "series": {"current": cur_series, "previous": prev_series},
            "totals": totals,
            "byEntity": by_entity,
            "insights": _build_insights(metric, cur_series, by_entity),
        }


# 工具函数
def _state_text(state: Any) -> str:
    if not isinstance(state, dict):
        return "null"
    value = state.get("state")
    return "null" if value is None else str(value)


def _resolve_event_occurred_at(event: dict[str, Any]) -> datetime:
    for state in (event.get("new_state"), event.get("old_state")):
        if isinstance(state, dict):
            raw = state.get("last_changed") or state.get("last_updated")
            parsed = _parse_time(raw)
            if parsed is not None:
                return parsed
    return datetime.now(UTC)


def _parse_time(raw: Any) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    text = raw.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def _naive_utc(when: datetime) -> datetime:
    """SQLite 存储无时区偏移，统一按 UTC naive 存取，避免比较错位。"""
    if when.tzinfo is None:
        return when
    return when.astimezone(UTC).replace(tzinfo=None)


def _state_attributes(raw_state: Any) -> dict[str, Any] | None:
    """从事件日志存的 ``new_state`` JSON 里取 attributes（能耗报表按单位折算用）。"""
    if not raw_state or not isinstance(raw_state, str):
        return None
    try:
        payload = json.loads(raw_state)
    except (TypeError, ValueError):  # fmt: skip
        logger.debug("事件日志状态 JSON 解析失败，能耗单位按原值处理: %r", raw_state[:120])
        return None
    attributes = payload.get("attributes") if isinstance(payload, dict) else None
    return attributes if isinstance(attributes, dict) else None


def _full_event_row(event_log: EventLog) -> dict[str, Any]:
    return {
        "id": event_log.id,
        "entityId": event_log.entity_id,
        "oldState": _load_json(event_log.old_state),
        "newState": _load_json(event_log.new_state),
        "stateDiff": event_log.state_diff,
        "createdAt": _iso(event_log.created_at),
    }


def _load_json(raw: str | None) -> Any:
    if not raw:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):  # fmt: skip
        return None


def day_expr_value(created_at: datetime, timezone_name: str | None = None) -> str:
    return business_day_key(created_at, timezone_name)


def _empty_series(period) -> list[dict[str, Any]]:
    return [
        {"date": date, "label": _format_short_label(date), "value": 0}
        for date in _build_day_labels(period["start"], period["end"])
    ]


def _to_energy_series(rows: list[dict[str, Any]], period) -> list[dict[str, Any]]:
    first_day = _format_day_label(period["start"])
    mapping: dict[str, float] = {}
    for delta_row in rows:
        if delta_row["date"] < first_day:
            continue
        mapping[delta_row["date"]] = mapping.get(delta_row["date"], 0.0) + delta_row["delta"]
    return [
        {"date": date, "label": _format_short_label(date), "value": _round2(mapping.get(date, 0.0))}
        for date in _build_day_labels(period["start"], period["end"])
    ]


def _build_energy_by_entity(cur_rows, prev_rows, periods) -> list[dict[str, Any]]:
    def sum_by_entity(rows, period):
        first_day = _format_day_label(period["start"])
        mapping: dict[str, float] = {}
        for delta_row in rows:
            if delta_row["date"] < first_day:
                continue
            mapping[delta_row["entityId"]] = mapping.get(delta_row["entityId"], 0.0) + delta_row["delta"]
        return mapping

    cur = sum_by_entity(cur_rows, periods["current"])
    prev = sum_by_entity(prev_rows, periods["previous"])
    ordered = sorted(cur.items(), key=lambda entry: entry[1], reverse=True)[:BY_ENTITY_LIMIT]
    return [_build_compare_row(eid, current_total, prev.get(eid, 0)) for eid, current_total in ordered]


def _to_hours_series(rows: list[tuple[str, float]], period) -> list[dict[str, Any]]:
    mapping = {day: _round2(ms / 3_600_000) for day, ms in rows}
    return [
        {"date": date, "label": _format_short_label(date), "value": mapping.get(date, 0)}
        for date in _build_day_labels(period["start"], period["end"])
    ]


def _build_insights(metric, cur_series, by_entity) -> dict[str, Any]:
    avg_round = round if metric == "events" else (_round1 if metric == "environment" else _round2)
    peak_day = None
    total = 0.0
    active_days = 0
    for point in cur_series:
        value = point["value"]
        if value is None:
            continue
        if metric == "environment" or value != 0:
            active_days += 1
        total += value
        if peak_day is None or value > peak_day["value"]:
            peak_day = {"date": point["date"], "label": point["label"], "value": value}
    avg_per_day = avg_round(total / active_days) if active_days > 0 else None
    if peak_day is not None:
        peak_day = {**peak_day, "value": avg_round(peak_day["value"])}
    with_pct = [entity_row for entity_row in by_entity if entity_row.get("deltaPct") is not None]
    top_riser = top_faller = None
    for entity_row in with_pct:
        pct = entity_row["deltaPct"]
        if top_riser is None or pct > top_riser["deltaPct"]:
            top_riser = entity_row
        if top_faller is None or pct < top_faller["deltaPct"]:
            top_faller = entity_row
    return {
        "peakDay": peak_day,
        "avgPerDay": avg_per_day,
        "activeDays": active_days,
        "topRiser": top_riser,
        "topFaller": top_faller,
    }
