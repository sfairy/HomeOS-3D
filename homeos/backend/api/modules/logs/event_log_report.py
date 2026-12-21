"""事件日志报表层（compare 四类报表的聚合与装配；对齐 Nest ``report.service.ts``）。

从 ``event_log.py`` 抽出：宿主 ``EventLogService`` 混入本层，只提供
``_database``（session factory）与 ``_ops``（ops 配置）两个依赖，使报表口径
可以独立演进与测试，不必穿过缓冲写入 / 保留清理的代码路径。
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, TypedDict

from sqlalchemy import func, or_, select

from shared_python.persistence.timeseries_bucket import build_time_series
from shared_python.runtime.clock import naive_utc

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
from ...platform.contracts.energy_meter import business_day_key, resolve_business_timezone
from ...platform.contracts.energy_rules import format_short_label as _format_short_label
from ...platform.contracts.energy_rules import round_hundredths as _round_hundredths
from ...platform.contracts.event_log import build_compare_row as _build_compare_row
from ...platform.contracts.event_log import build_comparison_periods as _build_comparison_periods
from ...platform.contracts.event_log import build_day_labels as _build_day_labels
from ...platform.contracts.event_log import format_day_label as _format_day_label
from ...platform.contracts.event_log import report_now as _report_now
from ...platform.contracts.event_log import (
    resolve_ops_timezone_name,
)
from ...platform.contracts.event_log import round_tenths as _round_tenths
from ...platform.contracts.event_log import timezone_offset_minutes as _timezone_offset_minutes
from ...platform.database.models import (
    DeviceUsageStat,
    EnvironmentRecord,
    EventLog,
)
from ...platform.runtime.clock import iso_ms_or_none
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


#: 历史列表只读这四列。使用方必须只读这四个属性 —— 需要全文时走 ``include_full_state`` 那条分支。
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
        "createdAt": iso_ms_or_none(event_log.created_at),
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


def build_event_log_stats(
    domain_rows: list[tuple[str, int]],
    entity_rows: list[tuple[str, int]],
    time_rows: list[tuple[str, int]],
    window_hours: int,
    now: datetime,
) -> EventLogStatsPayload:
    """装配 stats 报表。``now`` 必须显式传入家庭时区的「现在」（见 :func:`_report_now`）。"""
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
    """把「现在」换算到分桶键所在坐标：家庭时区墙钟按 UTC 解释。"""
    wall_clock = reference.replace(tzinfo=None) if reference.tzinfo is not None else reference
    return int(wall_clock.replace(tzinfo=UTC).timestamp() * 1000)


def _build_time_series(rows: list[tuple[str, int]], window_hours: int, now: datetime) -> list[dict[str, Any]]:
    """把 SQL 的墙钟桶键聚合成补零序列（分桶与刻度口径在 ``shared_python``）。"""
    return build_time_series(rows, window_hours, _bucket_frame_ms(now))


class EventLogReportMixin:
    """报表层：依赖宿主注入的 ``_database`` / ``_log_database`` 与 ``_ops``。"""

    # 宿主装配期注入：类体给 ``None`` 默认值，满足 ``reportUninitializedInstanceVariable``；``EventLogService.__init__`` 覆写。
    _database: Any = None
    #: 日志库**，与主库分开（日志量大时 ``EventLogService`` 会拿到独立 sqlite）。报表读小时汇总表走的是它，不是 ``_database``：两张表不在同一个库里。
    _log_database: Any = None
    _ops: Any = None

    if TYPE_CHECKING:
        # 由 ``EnergyReportExtraMixin``（``modules/energy/report.py``）提供，本类在``EventLogService`` 里与它并列混入。不能在此处运行期导入那个模块：它反过来要 import 本模块的 ``normalize_energy_range``，会形成循环。
        def _with_cost(
            self, payload: dict[str, Any], ids: list[str], *, monthly: bool | None = None
        ) -> dict[str, Any]: ...

        def _build_energy_report(
            self, periods: Any, granularity: str, entity_ids: Any, restrictions: Any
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
        # 报表读**小时汇总表**（与 /events/stats 同源）：原始行上的 GROUP BY 要把整个窗口物化再排序，且分桶键被 datetime() 包住时用不上索引（实测 227 万行 0.4–0.6s，12M 行时是秒级）。汇总表的 bucketKey 是写入时按家庭时区算好的墙钟文本，顺带解决了「单一固定偏移跨夏令时算错日期」的问题（F-14）。
        ensure_backfilled(
            self._log_database.session_factory,
            resolve_business_timezone(resolve_ops_timezone_name(self._ops)),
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
        timezone = resolve_business_timezone(resolve_ops_timezone_name(self._ops))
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
        by_entity = [_build_compare_row(room, avg or 0, prev_map.get(room), _round_tenths) for room, avg in cur_rooms]
        return self._assemble_response(
            "environment", granularity, field, unit, periods, cur_series, prev_series, by_entity
        )

    def _bucket_expr(self, column: Any, length: int) -> Any:
        """按家庭时区取分桶键（SQLite 下先平移再截取 ISO 文本）。"""
        offset_minutes = _timezone_offset_minutes(resolve_ops_timezone_name(self._ops))
        if offset_minutes == 0:
            return func.substr(column, 1, length)
        shifted = func.datetime(column, f"{offset_minutes:+d} minutes")
        return func.substr(shifted, 1, length)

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
        mapping = {bucket_key: (None if avg is None else _round_tenths(float(avg))) for bucket_key, avg in rows}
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

    # 响应组装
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
        rounder = round if metric == "events" else _round_hundredths
        totals = _build_compare_row("total", current_total, previous_total, rounder)
        return {
            "metric": metric,
            "granularity": granularity,
            "field": field if metric == "environment" else None,
            "unit": unit,
            "periods": {
                "current": {
                    "start": iso_ms_or_none(periods["current"]["start"]),
                    "end": iso_ms_or_none(periods["current"]["end"]),
                    "label": periods["current"]["label"],
                },
                "previous": {
                    "start": iso_ms_or_none(periods["previous"]["start"]),
                    "end": iso_ms_or_none(periods["previous"]["end"]),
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
    return naive_utc(when)


def _full_event_row(event_log: EventLog) -> dict[str, Any]:
    return {
        "id": event_log.id,
        "entityId": event_log.entity_id,
        "oldState": _load_json(event_log.old_state),
        "newState": _load_json(event_log.new_state),
        "stateDiff": event_log.state_diff,
        "createdAt": iso_ms_or_none(event_log.created_at),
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


def _to_hours_series(rows: list[tuple[str, float]], period) -> list[dict[str, Any]]:
    mapping = {day: _round_hundredths(ms / 3_600_000) for day, ms in rows}
    return [
        {"date": date, "label": _format_short_label(date), "value": mapping.get(date, 0)}
        for date in _build_day_labels(period["start"], period["end"])
    ]


def _build_insights(metric, cur_series, by_entity) -> dict[str, Any]:
    avg_round = round if metric == "events" else (_round_tenths if metric == "environment" else _round_hundredths)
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
