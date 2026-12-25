"""安防域 ORM 模型：审计事件 / 地震预警历史 / 离家行为画像。

从 ``models.py`` 按业务子域拆出（对齐 homeos-store/backend 的 ``models_<domain>.py``
先例）；``models.py`` 统一 re-export 本模块符号，既有 ``from ...database.models import X``
导入保持不变。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, Float, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from shared_py.runtime.clock import utc_now

from .database import Base, new_uuid


class SecurityEvent(Base):
    """安防审计事件。

    刻意**留在业务库**：它是每天个位数量级的低写入表，且写入点分散在安防面板、首装向导、
    联动审计等多条链路（各自只持有主库会话）。为它引入第二个会话工厂，收益为零、
    改动面却覆盖整个审计面 —— 拆库的判据是「高频写入 + 大体积」，它两条都不满足。
    """

    __tablename__ = "security_events"
    __table_args__ = (
        Index("security_events_type_idx", "type"),
        Index("security_events_createdAt_idx", "createdAt"),
        Index("security_events_type_createdAt_idx", "type", "createdAt"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    mode: Mapped[str | None] = mapped_column(String(32), nullable=True)
    entity_id: Mapped[str | None] = mapped_column("entityId", String(255), nullable=True)
    detail: Mapped[str] = mapped_column(Text, nullable=False)
    zones: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    #: 事件来源：manual / home-mode / presence / calendar / sensor / frigate / drill / linkage
    source: Mapped[str | None] = mapped_column(String(32), nullable=True)
    #: 操作者标识（手动操作时为 username，自动化为 NULL）
    actor: Mapped[str | None] = mapped_column(String(255), nullable=True)
    #: 确认时间：NULL 表示未确认。确认是审计语义，不代表告警已解除。
    ack_at: Mapped[datetime | None] = mapped_column("ackAt", DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)


class EarthquakeAlertHistory(Base):
    __tablename__ = "earthquake_alert_history"
    __table_args__ = (
        Index("earthquake_alert_history_savedAt_idx", "savedAt"),
        Index("earthquake_alert_history_eventId_idx", "eventId"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    event_id: Mapped[str] = mapped_column("eventId", String(128), nullable=False)
    epicenter: Mapped[str] = mapped_column(String(255), nullable=False)
    magnitude: Mapped[float] = mapped_column(Float, nullable=False)
    depth: Mapped[float] = mapped_column(Float, nullable=False)
    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)
    origin_time: Mapped[int] = mapped_column("originTime", Integer, nullable=False)
    distance: Mapped[float] = mapped_column(Float, nullable=False)
    countdown: Mapped[int] = mapped_column(Integer, nullable=False)
    local_intensity: Mapped[float] = mapped_column("localIntensity", Float, nullable=False)
    max_intensity: Mapped[str | None] = mapped_column("maxIntensity", String(32), nullable=True)
    alert_kind: Mapped[str | None] = mapped_column("alertKind", String(32), nullable=True)
    source: Mapped[str | None] = mapped_column(String(32), nullable=True)
    saved_at: Mapped[datetime] = mapped_column("savedAt", DateTime, nullable=False, default=utc_now)


class AwayPatternBucket(Base):
    __tablename__ = "away_pattern_buckets"
    __table_args__ = (UniqueConstraint("dow", "hour", name="away_pattern_buckets_dow_hour_key"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    dow: Mapped[int] = mapped_column(Integer, nullable=False)
    hour: Mapped[int] = mapped_column(Integer, nullable=False)
    light_on_prob: Mapped[float] = mapped_column("lightOnProb", Float, nullable=False, default=0.0)
    sample_count: Mapped[int] = mapped_column("sampleCount", Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )