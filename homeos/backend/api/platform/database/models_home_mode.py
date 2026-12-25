"""家庭模式域 ORM 模型：互斥模式组。

从 ``models.py`` 按业务子域拆出（对齐 homeos-store/backend 的 ``models_<domain>.py``
先例）；``models.py`` 统一 re-export 本模块符号，既有 ``from ...database.models import X``
导入保持不变。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, Index, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from shared_py.runtime.clock import utc_now

from .database import Base, new_uuid
from .model_mixins import HomeModeExtraMixin


class HomeMode(HomeModeExtraMixin, Base):
    __tablename__ = "home_modes"
    __table_args__ = (
        Index("home_modes_isActive_idx", "isActive"),
        # 同互斥组仅允许一条 isActive=true（SQLite 部分唯一索引，等价 Prisma init SQL）。
        Index(
            "home_modes_exclusive_active_uidx",
            "exclusiveGroup",
            unique=True,
            sqlite_where=text("isActive = 1"),
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    icon: Mapped[str] = mapped_column(String(64), nullable=False, default="home")
    config: Mapped[str] = mapped_column(Text, nullable=False)
    triggers: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column("isActive", Boolean, nullable=False, default=False)
    device_snapshot: Mapped[str | None] = mapped_column("deviceSnapshot", Text, nullable=True)
    sort_order: Mapped[int] = mapped_column("sortOrder", Integer, nullable=False, default=0)
    exclusive_group: Mapped[str | None] = mapped_column("exclusiveGroup", String(64), nullable=True, default="default")
    priority: Mapped[int] = mapped_column(Integer, nullable=False, default=50)
    #: 自动回落分钟数（0 = 不回落）：「回家」这类过渡模式到期退回「日常」。
    settle_minutes: Mapped[int] = mapped_column(
        "settleMinutes", Integer, nullable=False, default=0, server_default=text("0")
    )
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )