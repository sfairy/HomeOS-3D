"""能耗域 ORM 模型：候选实体白名单 + 小时/日/月聚合三表。

从 ``models.py`` 按业务子域拆出（对齐 homeos-store/backend 的 ``models_<domain>.py``
先例）；``models.py`` 统一 re-export 本模块符号，既有 ``from ...database.models import X``
导入保持不变。水用量表仍在 ``water_usage_model.py``。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, Float, Index, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from shared_py.runtime.clock import utc_now

from .database import Base, new_uuid


def _energy_unit_column():
    """用能单位列（电 kWh / 燃气、水 m³）。日表与月表必须**同形**，故共用一份定义。"""
    return mapped_column(String(8), nullable=False, default="kWh", server_default="kWh")


class EnergyCandidateEntity(Base):
    """能耗计量候选实体白名单（只增不删），供能耗排名/基线精确筛选。"""

    __tablename__ = "energy_candidate_entities"

    entity_id: Mapped[str] = mapped_column("entityId", String(255), primary_key=True)
    first_seen_at: Mapped[datetime] = mapped_column("firstSeenAt", DateTime, nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class EnergyUsageColumnsMixin:
    """能耗日/月聚合的公共列（两张表结构刻意同形，只有时间粒度列不同）。

    抽成 mixin 而不是各写一遍：它们不只是「长得像」，而是**必须**同形 ——
    报表、保留期清理、回填与 Agent 洞察都按同一组列名读写；两处定义漂移会先在
    某条路径上抛 ``no such column``，再表现为「报表某天开始全是 0」。
    """

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    entity_id: Mapped[str] = mapped_column("entityId", String(255), nullable=False)
    kwh: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    #: 用能单位：电 ``kWh``，燃气/水 ``m³``。由 :mod:`domains.logs.energy_units` 按实体推导，不是写入参数 —— 让每条写入路径各自记得传单位，漏一处就会静默产生混单位的行。
    unit: Mapped[str] = _energy_unit_column()
    sample_count: Mapped[int] = mapped_column("sampleCount", Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class EnergyUsageHourly(EnergyUsageColumnsMixin, Base):
    """能耗小时聚合（**峰谷计价的唯一精确来源**）。

    为什么必须单独一张表：``EnergyUsageDaily`` 只有日粒度，而峰谷电价的前提是
    「这一小时属于峰段还是谷段」。按日总量 × 时长占比去拆只是估算（误差可达 20%+，
    因为家庭负荷集中在峰段），账单级可信度必须来自真实的逐小时电量。

    保留期与日表同步（7 天 / 配置值）：小时行是 24 倍数量，历史只需要日/月两种粒度。
    """

    __tablename__ = "energy_usage_hourly"
    __table_args__ = (
        UniqueConstraint("entityId", "hour", name="energy_usage_hourly_key"),
        Index("energy_usage_hourly_hour_idx", "hour"),
    )

    hour: Mapped[str] = mapped_column(String(16), nullable=False)


class EnergyUsageDaily(EnergyUsageColumnsMixin, Base):
    """能耗日聚合（能耗趋势查询的数据源）。"""

    __tablename__ = "energy_usage_daily"
    __table_args__ = (UniqueConstraint("entityId", "day", name="energy_usage_daily_key"),)

    day: Mapped[str] = mapped_column(String(16), nullable=False)


class EnergyUsageMonthly(EnergyUsageColumnsMixin, Base):
    """能耗月聚合（能耗趋势查询的数据源）。"""

    __tablename__ = "energy_usage_monthly"
    __table_args__ = (UniqueConstraint("entityId", "month", name="energy_usage_monthly_key"),)

    month: Mapped[str] = mapped_column(String(16), nullable=False)