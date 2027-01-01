"""能耗报表的「金额 + 分回路」扩展（从 ``event_log_report`` 拆出）。

拆出来的理由是两者没有共享口径：``event_log_report`` 已经很大，而这两件事
（按电价算钱、按回路排行）与「事件流报表」没有共享口径，放在一起只会让两种时间语义
继续糊在同一个模块里。

宿主需同时继承 ``EventLogReportMixin``（提供 ``_ops`` / ``_database``）与本 mixin。
"""

from __future__ import annotations

import json
import logging
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import func, select

from .cost import annotate_series, cost_from_hourly, resolve_prices
from .history import read_range_history, resolve_unit, select_energy_candidates
from ..logs.event_log_report import (
    BY_ENTITY_LIMIT,
    _build_compare_row,
    _build_day_labels,
    _empty_series,
    _format_day_label,
    _naive_utc,
    day_expr_value,
)
from ...platform.contracts.energy_meter import reading_to_kwh
from ...platform.contracts.energy_rules import format_short_label as _format_short_label
from ...platform.contracts.energy_rules import normalize_energy_range
from ...platform.contracts.energy_rules import round_hundredths as _round_hundredths
from ...platform.contracts.event_log import SNAPSHOT_METER_HINTS, resolve_ops_timezone_name
from ...platform.contracts.event_log import report_now as _report_now
from ...platform.contracts.event_log import timezone_offset_minutes as _timezone_offset_minutes
from ...platform.database.models import (
    EnergyCandidateEntity,
    EnergyUsageDaily,
    EnergyUsageHourly,
    EventLog,
)
from ...platform.runtime.app_config import load_raw_config
from ...platform.security.entity_access import is_entity_allowed

logger = logging.getLogger("homeos.event_log")


def _is_monthly_series(series: list[dict[str, Any]]) -> bool:
    """序列粒度：日期是 ``YYYY-MM`` 时按月计价（阶梯必须按月累计）。"""
    for point in series:
        date = str(point.get("date") or "")
        if date:
            return len(date) == 7
    return False


def _hour_cost(kwh: float, hour_key: str, cfg: dict[str, Any], prices: dict[str, Any]) -> float:
    """单个小时的金额（逐点金额用，与总量口径必须来自同一套价格）。"""
    from .cost import hour_period

    tou = prices["tou"]
    if tou is None:
        return kwh * prices["fixed"]
    return kwh * tou[hour_period(hour_key, cfg)]


class EnergyReportExtraMixin:
    """分回路排行 + 费用口径（依赖宿主的 ``_database`` / ``_ops`` / ``_report_now``）。"""

    if TYPE_CHECKING:
        # 宿主（``EventLogReportMixin``）提供的成员：写成 ``TYPE_CHECKING`` 下的属性声明，静态检查据此收窄，运行期类体里不会多出任何东西（声明成类体变量会命中「未初始化实例变量」，属性不会，且宿主仍可正常赋值）。
        @property
        def _database(self) -> Any: ...
        @_database.setter
        def _database(self, value: Any) -> None: ...

        @property
        def _ops(self) -> Any: ...
        @_ops.setter
        def _ops(self, value: Any) -> None: ...

        def circuit_entity_ids(self) -> list[str]: ...

        def _resolve_energy_primary_entities(self) -> set[str]: ...

        def _resolve_energy_bindings(self) -> dict[str, Any]: ...

        def _assemble_response(self, *args: Any, **kwargs: Any) -> dict[str, Any]: ...

    def query_energy_circuits(self, range_key: str | None, entity_ids: list[str] | None = None) -> dict[str, Any]:
        resolved = normalize_energy_range(range_key)
        ids = [str(item) for item in (entity_ids or []) if str(item).strip()]
        if not ids:
            ids = sorted(self.circuit_entity_ids())
        if not ids:
            return {"range": resolved, "unit": "kWh", "total": 0.0, "items": [], "source": "empty"}
        now = _report_now(self._ops)
        today = now.date()
        days = 7 if resolved == "W" else (30 if resolved == "M" else 365)
        start = today - timedelta(days=days - 1)
        with self._database.session_factory() as session:
            unit = resolve_unit(session, ids)
            rows = session.execute(
                select(EnergyUsageDaily.entity_id, func.sum(EnergyUsageDaily.kwh))
                .where(
                    EnergyUsageDaily.entity_id.in_(ids),
                    EnergyUsageDaily.day >= start.isoformat(),
                    EnergyUsageDaily.day <= today.isoformat(),
                    EnergyUsageDaily.unit == unit,
                )
                .group_by(EnergyUsageDaily.entity_id)
                .order_by(func.sum(EnergyUsageDaily.kwh).desc())
            ).all()
        total = round(sum(float(value or 0.0) for _eid, value in rows), 2)
        items = [
            {
                "entityId": str(entity_id),
                "value": round(float(value or 0.0), 2),
                "share": round(float(value or 0.0) / total, 4) if total > 0 else 0.0,
            }
            for entity_id, value in rows
        ]
        return {
            "range": resolved,
            "unit": unit,
            "total": total,
            "items": items,
            "source": "daily" if items else "empty",
        }

    def _pricing_config(self) -> dict[str, Any]:
        """读 ``pricing`` 分区（电价的唯一真源）。

        每次报表请求读一次单行配置：报表是用户触发的低频查询，而缓存的失效时机
        （改完电价要立刻生效）比那一次读库更值得。
        """
        try:
            with self._database.session_factory() as session:
                raw = load_raw_config(session)
        except Exception:
            logger.debug("读取电价配置失败，报表不带金额", exc_info=True)
            return {}
        section = raw.get("pricing")
        return section if isinstance(section, dict) else {}

    def _with_cost(self, payload: dict[str, Any], ids: list[str], *, monthly: bool | None = None) -> dict[str, Any]:
        """按电价给曲线补金额。

        **只对电**（``unit == kWh``）计价：燃气/水按电价算钱会得到一个看起来合理、
        实际完全错的数字。

        计价有两条路，按「小时数据是否覆盖完整」自动选择：

        - 有完整小时行 → 逐小时按真实时段计价（**精确**，``costEstimated: false``）；
        - 只有日行（本功能上线前的历史）→ 按段时长占比估算，并标 ``estimated``。

        ``monthly`` 只影响**阶梯**口径的计价粒度：``compare`` 报表的序列即使按「月」
        聚合也仍然是逐日点，光看日期长度判不出来，必须由调用方显式告知。
        """
        if str(payload.get("unit") or "") != "kWh":
            return {**payload, "cost": None, "costEstimated": False}
        cfg = self._pricing_config()
        series = list(payload.get("series") or [])
        exact = self._exact_cost(ids, series, cfg)
        if exact is not None:
            buckets = exact["buckets"]
            return {
                **payload,
                "series": [{**point, "cost": buckets.get(str(point.get("date")))} for point in series],
                "cost": exact["cost"],
                "costCurrency": "CNY",
                "costEstimated": False,
            }
        annotation = annotate_series(series, cfg, monthly=_is_monthly_series(series) if monthly is None else monthly)
        return {
            **payload,
            "series": annotation["series"],
            "cost": annotation["cost"],
            "costCurrency": annotation["currency"],
            "costEstimated": annotation["estimated"],
        }

    def _exact_cost(self, ids: list[str], series: list[dict[str, Any]], cfg: dict[str, Any]) -> dict[str, Any] | None:
        """用真实小时电量算精确峰谷费用；小时数据覆盖不足时返回 ``None``。

        覆盖判据是「小时行合计 ≥ 日行合计的 98%」：小时行是本功能上线后才开始累积的，
        老库的历史只有日行；直接拿小时行算钱会得到「本月电费 ¥12」这种明显错误的结果。
        阈值取 98% 而不是 100%，是因为当前这一小时的增量在日行里已入账、小时行可能还没写。
        """
        if not ids or not series:
            return None
        prices = resolve_prices(cfg)
        if prices["tou"] is None:
            # 固定单价 / 阶梯口径本来就是精确的（按总量算），不需要小时数据。
            return None
        dates = [str(point.get("date") or "") for point in series if point.get("date")]
        if not dates:
            return None
        start_key, end_key = min(dates), max(dates)
        month_bucket = len(start_key) == 7
        start_day = f"{start_key}-01" if month_bucket else start_key
        end_day = f"{end_key}-31" if month_bucket else end_key
        try:
            with self._database.session_factory() as session:
                hourly_rows = session.execute(
                    select(EnergyUsageHourly.hour, func.sum(EnergyUsageHourly.kwh))
                    .where(
                        EnergyUsageHourly.entity_id.in_(ids),
                        EnergyUsageHourly.hour >= f"{start_day} 00",
                        EnergyUsageHourly.hour <= f"{end_day} 23",
                    )
                    .group_by(EnergyUsageHourly.hour)
                ).all()
                daily_total = session.scalar(
                    select(func.sum(EnergyUsageDaily.kwh)).where(
                        EnergyUsageDaily.entity_id.in_(ids),
                        EnergyUsageDaily.day >= start_day,
                        EnergyUsageDaily.day <= end_day,
                    )
                )
        except Exception:
            logger.debug("读取小时能耗失败，费用回退到估算口径", exc_info=True)
            return None
        hourly = [(str(hour), float(kwh or 0.0)) for hour, kwh in hourly_rows]
        hourly_total = sum(kwh for _hour, kwh in hourly)
        daily_sum = float(daily_total or 0.0)
        if daily_sum <= 0 or hourly_total < daily_sum * 0.98:
            return None
        computed = cost_from_hourly(hourly, cfg, prices=prices)
        buckets: dict[str, float] = {}
        for hour, kwh in hourly:
            key = hour[:7] if month_bucket else hour[:10]
            buckets[key] = round(buckets.get(key, 0.0) + _hour_cost(kwh, hour, cfg, prices), 2)
        return {"cost": computed["cost"], "buckets": buckets}

    def _build_energy_report(self, periods, granularity, entity_ids, restrictions) -> dict[str, Any]:
        with self._database.session_factory() as session:
            ids = self._resolve_energy_entity_ids(session, entity_ids, restrictions)
            if not ids:
                empty_cur = _empty_series(periods["current"])
                empty_prev = _empty_series(periods["previous"])
                return self._assemble_response("energy", granularity, None, "kWh", periods, empty_cur, empty_prev, [])
            cur_rows, prev_rows = self._read_energy_deltas_pair(
                session, periods["current"], periods["previous"], ids
            )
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
        # 查询下推：显式实体白名单与账单快照类实体过滤放进 SQL，避免全表加载后在 Python 里筛。
        stmt = select(EnergyCandidateEntity.entity_id)
        if entity_ids:
            wanted = sorted({str(eid) for eid in entity_ids if str(eid).strip()})
            if not wanted:
                return []
            stmt = stmt.where(EnergyCandidateEntity.entity_id.in_(wanted))
        lowered = func.lower(EnergyCandidateEntity.entity_id)
        for hint in SNAPSHOT_METER_HINTS:
            stmt = stmt.where(~lowered.like(f"%{hint}%"))
        ids = [eid for (eid,) in session.execute(stmt).all()]
        # 未显式指定时只取主电表（全量求和会重复计费）；未绑定则按账户家族兜底。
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
        offset_minutes = _timezone_offset_minutes(resolve_ops_timezone_name(self._ops))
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
        # ``resolver`` 来自 ``getattr``（类型降级为 object），这里把形状收敛成字典：拿到别的东西就按「没有日口径表」处理，而不是在 ``.get`` 上抛 AttributeError。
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

    def _query_energy_rows(self, session, window_start, end, ids):
        return session.execute(
            select(
                EventLog.entity_id,
                EventLog.created_at,
                EventLog.state_diff,
                EventLog.new_state,
            )
            .where(
                EventLog.created_at >= _naive_utc(window_start),
                EventLog.created_at < _naive_utc(end),
                EventLog.entity_id.in_(ids),
                EventLog.state_diff.is_not(None),
                # SQL 层提前剔除属性变更与不含读数的行，避免把无关事件全量拉进 Python。
                EventLog.state_diff.notlike("attr:%"),
                EventLog.state_diff.like("%→%"),
            )
            .order_by(EventLog.entity_id.asc(), EventLog.created_at.asc())
        ).all()

    def _build_energy_day_deltas(self, rows) -> list[dict[str, Any]]:
        timezone_name = resolve_ops_timezone_name(self._ops)
        # 取每 (entity, day) 末次读数，再按日序 LAG 差分
        last_by_day: dict[tuple[str, str], float] = {}
        # 同一实体的单位属性通常恒定：只在 new_state 含单位字段时解析一次并复用，避免逐行 JSON 解析。
        unit_attrs_cache: dict[str, dict[str, Any] | None] = {}
        for entity_id, created_at, state_diff, new_state in rows:
            if not state_diff or state_diff.startswith("attr:") or "→" not in state_diff:
                continue
            new_part = state_diff.split("→")[-1]
            try:
                value = float(new_part)
            except (TypeError, ValueError):  # fmt: skip
                continue
            # Wh / MWh 口径统一折算成 kWh：否则 Wh 电表在图表里会大 1000 倍，与 agent（读 EnergyUsageDaily，已折算）对不上。
            attrs: dict[str, Any] | None = None
            if isinstance(new_state, str) and "unit_of_measurement" in new_state:
                if entity_id in unit_attrs_cache:
                    attrs = unit_attrs_cache[entity_id]
                else:
                    attrs = _state_attributes(new_state)
                    unit_attrs_cache[entity_id] = attrs
            value = reading_to_kwh(value, attrs)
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
                # 负跳变按表底重置处理：把重置后的读数作为本段用量（与``compute_meter_delta`` 同口径）。记成 0 会静默吞掉一段真实用电，而且月口径表在每月 1 日必然负跳变，那一天永远是 0。
                delta = value - previous if value >= previous else max(0.0, value)
                day_deltas.append({"entityId": entity_id, "date": day, "delta": delta})
                previous = value
        return day_deltas

    def _read_energy_deltas(self, session, period, ids) -> list[dict[str, Any]]:
        window_start = period["start"] - timedelta(days=7)
        rows = self._query_energy_rows(session, window_start, period["end"], ids)
        return self._build_energy_day_deltas(rows)

    def _read_energy_deltas_pair(self, session, current_period, previous_period, ids):
        """当前/上期共享一次 EventLog 窗口查询与一次差分计算（两周期的回看窗口高度重叠）。"""
        union_start = min(current_period["start"], previous_period["start"]) - timedelta(days=7)
        union_end = max(current_period["end"], previous_period["end"])
        rows = self._query_energy_rows(session, union_start, union_end, ids)
        all_deltas = self._build_energy_day_deltas(rows)
        timezone_name = resolve_ops_timezone_name(self._ops)

        def slice_period(period) -> list[dict[str, Any]]:
            start_day = str(day_expr_value(period["start"] - timedelta(days=7), timezone_name))[:10]
            end_day = str(day_expr_value(period["end"], timezone_name))[:10]
            return [
                row
                for row in all_deltas
                if start_day <= row["date"] <= end_day
            ]

        return slice_period(current_period), slice_period(previous_period)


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


def _to_energy_series(rows: list[dict[str, Any]], period) -> list[dict[str, Any]]:
    first_day = _format_day_label(period["start"])
    mapping: dict[str, float] = {}
    for delta_row in rows:
        if delta_row["date"] < first_day:
            continue
        mapping[delta_row["date"]] = mapping.get(delta_row["date"], 0.0) + delta_row["delta"]
    return [
        {"date": date, "label": _format_short_label(date), "value": _round_hundredths(mapping.get(date, 0.0))}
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
