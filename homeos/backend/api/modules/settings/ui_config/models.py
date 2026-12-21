"""全局自定义弹窗的持久化模型。

表属于「界面配置」而非 3D 项目：它存的是全站共享的弹窗定义（`customPopups` 的全局副本），
与某个户型 / 项目无关。

此前这张表定义在 ``domains/studio3d/projects/schema.py``，导致
``ui_config.global_popups → studio3d.projects.schema`` 与
``studio3d.export_service → ui_config.global_popups`` 互相依赖成环。
移到这里后两侧都只依赖本模块，环消失。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, Text
from sqlalchemy.orm import Mapped, mapped_column

from ....platform.database.database import Base
from ....platform.database.models import utc_now


class GlobalCustomPopupState(Base):
    """全局自定义弹窗（单例行，``id`` 恒为 1）。"""

    __tablename__ = "global_custom_popup_state"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    popups_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    updated_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )


__all__ = ["GlobalCustomPopupState"]
