"""日志统计与环境读数域 ORM 模型（业务库侧）：设备使用统计 / 环境读数历史。

HA 状态事件日志三表（``EventLog`` / ``EventLogStat`` / ``AgentContextTimeline``）
分别在 ``models.py`` 与 ``models_agent.py``（``LogBase`` 基类体系）。
从 ``models.py`` 按业务子域拆出（对齐 homeos-store/backend 的 ``models_<domain>.py``
先例）；``models.py`` 统一 re-export 本模块符号。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, Float, Index, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from shared_py.runtime.clock import utc_now

from .database import Base, new_uuid


class DeviceUsageStat(Base):
    __tablename__ = "device_usage_stats"
    __table_args__ = (
        UniqueConstraint("entityId", "day", name="device_usage_stats_entityId_day_key"),
        Index("device_usage_stats_day_idx", "day"),
        Index("device_usage_stats_entityId_idx", "entityId"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    entity_id: Mapped[str] = mapped_column("entityId", String(255), nullable=False)
    day: Mapped[str] = mapped_column(String(16), nullable=False)
    on_count: Mapped[int] = mapped_column("onCount", Integer, nullable=False, default=0)
    total_runtime_ms: Mapped[int] = mapped_column("totalRuntimeMs", Integer, nullable=False, default=0)
    last_on: Mapped[datetime | None] = mapped_column("lastOn", DateTime, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class EnvironmentRecord(Base):
    """环境读数历史（温湿度 / IAQ），供周期对比报表按天均值统计。

    ``EnvironmentRecord`` 以原生 SQL 引用，
    这里显式建模，保证 environment 指标可用。
    """

    __tablename__ = "environment_records"
    __table_args__ = (
        Index("environment_records_room_recordedAt_idx", "room", "recordedAt"),
        Index("environment_records_recordedAt_idx", "recordedAt"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    room: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    temperature: Mapped[float | None] = mapped_column(Float, nullable=True)
    humidity: Mapped[float | None] = mapped_column(Float, nullable=True)
    iaq_score: Mapped[float | None] = mapped_column("iaqScore", Float, nullable=True)
    recorded_at: Mapped[datetime] = mapped_column("recordedAt", DateTime, nullable=False, default=utc_now)