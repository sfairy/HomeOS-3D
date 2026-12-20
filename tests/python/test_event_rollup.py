from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from homeos.backend.src.domains.logs import event_stats_rollup
from homeos.backend.src.platform.core.db.models import EventLog, EventLogStat, LogBase


def _session() -> Session:
    engine = create_engine("sqlite://")
    LogBase.metadata.create_all(engine)
    return Session(engine)


def test_backfill_missing_bucket_utc_is_set_based() -> None:
    session = _session()
    session.add_all(
        [
            EventLogStat(bucket_key="2026-01-02 03", bucket_utc="", domain="light", entity_id="light.a", count=2),
            EventLogStat(bucket_key="bad", bucket_utc="", domain="light", entity_id="light.b", count=1),
            EventLogStat(bucket_key="2026-01-02 04", bucket_utc="2026-01-02 04", domain="light", entity_id="light.c", count=1),
        ]
    )
    session.commit()
    changed = event_stats_rollup.backfill_missing_bucket_utc(session)
    session.commit()
    assert changed == 1
    rows = {row.bucket_key: row.bucket_utc for row in session.scalars(select(EventLogStat)).all()}
    assert rows["2026-01-02 03"] == "2026-01-02 03"
    assert rows["bad"] == ""
    assert rows["2026-01-02 04"] == "2026-01-02 04"


def test_history_backfill_aggregates_by_hour_domain_entity() -> None:
    session = _session()
    hour = datetime(2026, 1, 2, 3, 0, tzinfo=UTC)
    session.add_all(
        [
            EventLog(entity_id="light.a", domain="light", created_at=hour + timedelta(minutes=1)),
            EventLog(entity_id="light.a", domain="light", created_at=hour + timedelta(minutes=2)),
            EventLog(entity_id="light.a", domain="light", created_at=hour + timedelta(hours=1, minutes=2)),
        ]
    )
    session.commit()
    session.close()

    factory = sessionmaker(bind=session.bind, expire_on_commit=False, future=True)
    event_stats_rollup._backfill_history(factory, timezone(timedelta(hours=8), "UTC+8"))
    with Session(session.bind) as verify:
        rows = verify.scalars(select(EventLogStat)).all()
        assert len(rows) == 2
        counts = {row.bucket_key: row.count for row in rows}
        assert counts["2026-01-02 11"] == 2
        assert counts["2026-01-02 12"] == 1
