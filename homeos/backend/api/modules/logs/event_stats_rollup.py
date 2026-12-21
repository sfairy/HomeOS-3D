from __future__ import annotations

import logging
import threading
import time
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from typing import Any, cast

from sqlalchemy import Table, func, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from ...platform.database.models import EventLog, EventLogStat

LOGGER = logging.getLogger("homeos.event_stats_rollup")


def utc_hour_key(moment: datetime) -> str:
    """``YYYY-MM-DD HH``（UTC）。用于保留期清理的字符串比较。"""
    aware = moment if moment.tzinfo is not None else moment.replace(tzinfo=UTC)
    return aware.astimezone(UTC).strftime("%Y-%m-%d %H")


def local_hour_key(moment: datetime, timezone: Any) -> str:
    """``YYYY-MM-DD HH``（家庭时区）。报表按它分日/分时。"""
    aware = moment if moment.tzinfo is not None else moment.replace(tzinfo=UTC)
    return aware.astimezone(timezone).strftime("%Y-%m-%d %H")


def upsert_counts(session: Any, counts: dict[tuple[str, str, str, str], int]) -> None:
    """把 ``(bucketKey, bucketUtc, domain, entityId) → 次数`` 累加进汇总表。

    用 ``executemany``（一次 ``execute`` + 参数列表）而不是逐条执行：一批 500 行会在
    一小时内产生最多 500 个不同的 (domain, entityId) 组合，逐条发送意味着 500 次
    SQL 编译 + 500 次往返。SQLAlchemy 对带 ``on_conflict_do_update`` 的 insert 支持
    参数列表，语句只编译一次。
    """
    if not counts:
        return
    statement = sqlite_insert(EventLogStat).on_conflict_do_update(
        index_elements=["bucketKey", "domain", "entityId"],
        set_={"count": EventLogStat.__table__.c.count + sqlite_insert(EventLogStat).excluded.count},
    )
    payload = [
        {
            "bucket_key": bucket_key,
            "bucket_utc": bucket_utc,
            "domain": domain,
            "entity_id": entity_id,
            "count": int(count),
        }
        for (bucket_key, bucket_utc, domain, entity_id), count in counts.items()
    ]
    session.execute(statement, payload)


def build_counts(
    rows: Iterable[tuple[datetime, str, str]],
    timezone: Any,
) -> dict[tuple[str, str, str, str], int]:
    """把 ``(created_at, domain, entity_id)`` 聚合成 upsert 需要的字典。"""
    counts: dict[tuple[str, str, str, str], int] = {}
    for created_at, domain, entity_id in rows:
        key = (local_hour_key(created_at, timezone), utc_hour_key(created_at), domain or "", entity_id)
        counts[key] = counts.get(key, 0) + 1
    return counts


def query_totals(
    session: Any,
    *,
    since_bucket: str,
    entity_id: str | None = None,
    domain: str | None = None,
    entity_prefixes: list[str] | None = None,
) -> tuple[list[tuple[str, int]], list[tuple[str, int]], list[tuple[str, int]]]:
    """返回 ``(按 domain, 按 entity top10, 按 bucketKey)`` 三组计数。

    ``entity_prefixes`` 是实体级白名单（当前恒为空，保留给将来的成员模型）。
    """
    conditions = [EventLogStat.bucket_key >= since_bucket]
    if entity_id:
        conditions.append(EventLogStat.entity_id == entity_id)
    if domain:
        conditions.append(EventLogStat.domain == domain)
    if entity_prefixes:
        conditions.append(EventLogStat.entity_id.startswith(tuple(entity_prefixes)))

    count_column = func.sum(EventLogStat.count)
    domain_rows = [
        (str(row[0] or ""), int(row[1] or 0))
        for row in session.execute(
            select(EventLogStat.domain, count_column).where(*conditions).group_by(EventLogStat.domain)
        ).all()
    ]
    entity_rows = [
        (str(row[0] or ""), int(row[1] or 0))
        for row in session.execute(
            select(EventLogStat.entity_id, count_column)
            .where(*conditions)
            .group_by(EventLogStat.entity_id)
            .order_by(count_column.desc())
            .limit(10)
        ).all()
    ]
    bucket_rows = [
        (str(row[0] or ""), int(row[1] or 0))
        for row in session.execute(
            select(EventLogStat.bucket_key, count_column)
            .where(*conditions)
            .group_by(EventLogStat.bucket_key)
            .order_by(EventLogStat.bucket_key.asc())
        ).all()
    ]
    return domain_rows, entity_rows, bucket_rows


def series_by_day(session: Any, *, start_key: str, end_key: str) -> list[tuple[str, int]]:
    """按家庭时区「日」汇总，返回 ``(YYYY-MM-DD, count)``（升序）。

    ``bucketKey`` 是写入时按**当时生效的时区偏移**算出来的墙钟文本，所以这里既不需要
    ``datetime()`` 包裹索引列，也不会在夏令时切换日把数据算进相邻日期（F-14）。
    """
    day_key = func.substr(EventLogStat.bucket_key, 1, 10)
    count_column = func.sum(EventLogStat.count)
    rows = session.execute(
        select(day_key, count_column)
        .where(EventLogStat.bucket_key >= start_key, EventLogStat.bucket_key <= end_key)
        .group_by(day_key)
        .order_by(day_key.asc())
    ).all()
    return [(str(row[0] or ""), int(row[1] or 0)) for row in rows]


def entity_totals(
    session: Any,
    *,
    start_key: str,
    end_key: str,
    entity_ids: list[str] | None = None,
    entity_prefixes: list[str] | None = None,
    limit: int = 10,
) -> list[tuple[str, int]]:
    """按实体汇总（次数降序，最多 ``limit`` 条）。"""
    conditions = [EventLogStat.bucket_key >= start_key, EventLogStat.bucket_key <= end_key]
    if entity_ids:
        conditions.append(EventLogStat.entity_id.in_(entity_ids))
    if entity_prefixes is not None:
        conditions.append(EventLogStat.entity_id.startswith(tuple(entity_prefixes or [""])))
    count_column = func.sum(EventLogStat.count)
    rows = session.execute(
        select(EventLogStat.entity_id, count_column)
        .where(*conditions)
        .group_by(EventLogStat.entity_id)
        .order_by(count_column.desc())
        .limit(max(1, limit))
    ).all()
    return [(str(row[0] or ""), int(row[1] or 0)) for row in rows]


def clear_all(session: Any) -> int:
    """清空汇总表（与事件日志清空同步）。"""
    result = session.execute(cast(Table, EventLogStat.__table__).delete())
    return int(result.rowcount or 0)


def prune_before(session: Any, cutoff_utc_hour: str) -> int:
    """删除 ``bucketUtc`` 早于给定小时的汇总行（保留期清理调用）。

    ⚠ ``bucketUtc`` 列默认是空串：历史行（该列后加）全是 ``""``，而字符串比较下
    ``"" < "2026-11-01 00"`` 恒为真 —— 第一轮清理就会把它们全部删掉，且
    ``ensure_backfilled`` 只在整表为空时才回填，部分误删后无法自愈。

    因此这里**显式跳过空值**，把「未知 UTC 小时」交给调用方按 ``bucketKey`` 兜底，
    绝不用空串参与时间比较。
    """
    result = session.execute(
        cast(Table, EventLogStat.__table__).delete().where(
            EventLogStat.bucket_utc != "",
            EventLogStat.bucket_utc < cutoff_utc_hour,
        )
    )
    return int(result.rowcount or 0)


def backfill_missing_bucket_utc(session: Any, *, batch_size: int = 5000) -> int:
    """把 ``bucketUtc`` 为空的历史行补成 ``bucketKey`` 对应的 UTC 小时文本。

    ``bucketKey`` 是家庭时区的墙钟小时，转换需要时区；这里用「与 ``bucketKey`` 同小时的
    UTC 文本」近似补值（等价于把历史行当 UTC 桶），只为让它们**不再被空串比较误删**。
    真实的 UTC 偏移差异交给后续按 ``bucketKey`` 的报表口径，不影响小时级趋势。
    """
    table = cast(Table, EventLogStat.__table__)
    bucket_key = table.c.bucketKey
    result = session.execute(
        table.update()
        .where(
            table.c.bucketUtc == "",
            func.length(bucket_key) == 13,
            func.substr(bucket_key, 5, 1) == "-",
            func.substr(bucket_key, 8, 1) == "-",
            func.substr(bucket_key, 11, 1) == " ",
        )
        .values(bucketUtc=func.substr(bucket_key, 1, 13))
    )
    return int(result.rowcount or 0)


#: 首次回填状态：失败后允许冷却重试；回填在后台线程执行，报表请求不再扫描原始表。
_BACKFILL_RETRY_SECONDS = 30.0
_backfill_lock = threading.Lock()
_backfill_done = False
_backfill_inflight = False
_backfill_retry_at = 0.0
_backfill_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="homeos-event-backfill")


def _needs_backfill(session_factory: Any) -> bool:
    with session_factory() as session:
        if session.scalar(select(EventLogStat.id).limit(1)) is not None:
            return False
        return session.scalar(select(EventLog.id).limit(1)) is not None


def _backfill_history(session_factory: Any, timezone: Any, *, batch_size: int = 20000) -> None:
    """按 (UTC 小时, domain, entity) 在 SQL 侧聚合后批量写入汇总表。"""
    started = time.monotonic()
    hour_text = func.substr(EventLog.created_at, 1, 13)
    statement = (
        select(hour_text, EventLog.domain, EventLog.entity_id, func.count())
        .group_by(hour_text, EventLog.domain, EventLog.entity_id)
        .order_by(hour_text)
    )
    total_rows = 0
    with session_factory() as read_session, session_factory() as write_session:
        result = read_session.execute(statement)
        counts: dict[tuple[str, str, str, str], int] = {}
        while True:
            chunk = result.fetchmany(5000)
            if not chunk:
                break
            for raw_hour, domain, entity_id, count in chunk:
                text = str(raw_hour or "").strip()[:13]
                try:
                    moment = datetime.strptime(text, "%Y-%m-%d %H").replace(tzinfo=UTC)
                except ValueError:
                    continue
                key = (
                    local_hour_key(moment, timezone),
                    utc_hour_key(moment),
                    str(domain or ""),
                    str(entity_id or ""),
                )
                counts[key] = counts.get(key, 0) + int(count or 0)
                total_rows += int(count or 0)
                if len(counts) >= batch_size:
                    upsert_counts(write_session, counts)
                    write_session.commit()
                    counts.clear()
        if counts:
            upsert_counts(write_session, counts)
            write_session.commit()
    LOGGER.info("事件汇总回填完成：聚合 %s 行，用时 %.1fs", total_rows, time.monotonic() - started)


def _run_backfill(session_factory: Any, timezone: Any, batch_size: int) -> None:
    global _backfill_done, _backfill_inflight, _backfill_retry_at
    ok = False
    try:
        if _needs_backfill(session_factory):
            LOGGER.info("事件汇总表为空，后台开始一次性历史回填…")
            _backfill_history(session_factory, timezone, batch_size=batch_size)
            ok = True
        else:
            ok = True
    except Exception:
        LOGGER.warning("事件汇总首次回填失败，稍后重试；也可手工运行 rebuild-event-stats.py", exc_info=True)
    finally:
        with _backfill_lock:
            _backfill_inflight = False
            if ok:
                _backfill_done = True
            else:
                _backfill_retry_at = time.monotonic() + _BACKFILL_RETRY_SECONDS


def ensure_backfilled(session_factory: Any, timezone: Any, *, batch_size: int = 20000) -> None:
    """**首次升级自愈**：后台线程聚合历史日志并回填汇总表（失败后冷却重试）。"""
    global _backfill_inflight
    now = time.monotonic()
    with _backfill_lock:
        if _backfill_done or _backfill_inflight or now < _backfill_retry_at:
            return
        _backfill_inflight = True
    try:
        _backfill_executor.submit(_run_backfill, session_factory, timezone, batch_size)
    except Exception:
        with _backfill_lock:
            _backfill_inflight = False
        raise


__all__ = [
    "build_counts",
    "clear_all",
    "ensure_backfilled",
    "entity_totals",
    "local_hour_key",
    "prune_before",
    "query_totals",
    "series_by_day",
    "upsert_counts",
    "utc_hour_key",
]
