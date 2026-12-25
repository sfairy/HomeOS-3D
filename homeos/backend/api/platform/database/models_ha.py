"""HA 集成域 ORM 模型：连接、实体/设备/区域目录、同步游标与本地排序覆盖。

从 ``models.py`` 按业务子域拆出（对齐 homeos-store/backend 的 ``models_<domain>.py``
先例）；``models.py`` 统一 re-export 本模块符号，既有 ``from ...database.models import X``
导入保持不变。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from shared_py.runtime.clock import utc_now

from .database import Base, new_uuid


class HAConnection(Base):
    """Home Assistant 连接（access token 加密落库）。"""

    __tablename__ = "ha_connections"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    name: Mapped[str] = mapped_column(String(128), nullable=False, default="Home Assistant")
    base_url: Mapped[str] = mapped_column(String(512), nullable=False)
    external_base_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    encrypted_access_token: Mapped[str] = mapped_column(Text, nullable=False)
    verify_tls: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    external_verify_tls: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    active_endpoint: Mapped[str | None] = mapped_column(String(16), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, index=True)
    ha_version: Mapped[str | None] = mapped_column(String(64), nullable=True)
    last_connected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )


class HAEntity(Base):
    """HA 实体目录（连接 × 实体唯一）。"""

    __tablename__ = "ha_entities"
    __table_args__ = (UniqueConstraint("connection_id", "entity_id", name="uq_ha_entities_connection_entity"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    connection_id: Mapped[str] = mapped_column(
        ForeignKey("ha_connections.id", ondelete="CASCADE"), nullable=False, index=True
    )
    entity_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    domain: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    platform: Mapped[str | None] = mapped_column(String(128), nullable=True)
    translation_key: Mapped[str | None] = mapped_column(String(255), nullable=True)
    has_entity_name: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    unique_id: Mapped[str | None] = mapped_column(String(512), nullable=True)
    device_id: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    area_id: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    original_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    icon: Mapped[str | None] = mapped_column(String(255), nullable=True)
    disabled_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    #: HA 侧为该传感器显式设定的显示精度（``options.sensor.display_precision``）。只有 ``sensor.`` 域才会写入；未设置或非法值一律为 ``None``，前端据此回落。
    display_precision: Mapped[int | None] = mapped_column(Integer, nullable=True)
    #: HA 侧建议的显示精度（``options.sensor.suggested_display_precision``），仅作呈现参考。
    suggested_display_precision: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sync_status: Mapped[str] = mapped_column(String(32), nullable=False, default="active", index=True)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    missing_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class HADevice(Base):
    """HA 设备目录（连接 × 设备唯一）。"""

    __tablename__ = "ha_devices"
    __table_args__ = (UniqueConstraint("connection_id", "device_id", name="uq_ha_devices_connection_device"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    connection_id: Mapped[str] = mapped_column(
        ForeignKey("ha_connections.id", ondelete="CASCADE"), nullable=False, index=True
    )
    device_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    name_by_user: Mapped[str | None] = mapped_column(String(255), nullable=True)
    manufacturer: Mapped[str | None] = mapped_column(String(255), nullable=True)
    model: Mapped[str | None] = mapped_column(String(255), nullable=True)
    area_id: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    registry_metadata_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    disabled_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    sync_status: Mapped[str] = mapped_column(String(32), nullable=False, default="active", index=True)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    missing_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class HAArea(Base):
    """HA 区域目录（连接 × 区域唯一）。"""

    __tablename__ = "ha_areas"
    __table_args__ = (UniqueConstraint("connection_id", "area_id", name="uq_ha_areas_connection_area"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    connection_id: Mapped[str] = mapped_column(
        ForeignKey("ha_connections.id", ondelete="CASCADE"), nullable=False, index=True
    )
    area_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    aliases_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    #: HA 区域图标（mdi:xxx）；由同步写入，编辑时回推到 HA。
    icon: Mapped[str | None] = mapped_column(String(128), nullable=True)
    #: 本地排序覆盖（HA 区域 registry 没有顺序字段）；同步不会覆盖这一列。
    sort_order: Mapped[int] = mapped_column("sortOrder", Integer, nullable=False, default=0)
    sync_status: Mapped[str] = mapped_column(String(32), nullable=False, default="active", index=True)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    missing_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class HAAreaEntityOrder(Base):
    """房间内实体的本地顺序覆盖（HA 实体注册表没有顺序字段）。

    只存「顺序」，不存归属：实体属于哪个房间仍以 HA 的 ``area_id`` 为真源。
    实体被移出房间后这里会留下孤儿行，读取时按 HA 的现成员过滤，因此不会串房；
    孤儿行在写排序时惰性清理。
    """

    __tablename__ = "ha_area_entity_order"
    __table_args__ = (UniqueConstraint("connection_id", "area_id", "entity_id", name="uq_ha_area_entity_order"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    connection_id: Mapped[str] = mapped_column(
        ForeignKey("ha_connections.id", ondelete="CASCADE"), nullable=False, index=True
    )
    area_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    entity_id: Mapped[str] = mapped_column(String(255), nullable=False)
    sort_order: Mapped[int] = mapped_column("sortOrder", Integer, nullable=False, default=0)


class HASyncState(Base):
    """HA 目录同步游标（一行一连接）。"""

    __tablename__ = "ha_sync_state"

    connection_id: Mapped[str] = mapped_column(ForeignKey("ha_connections.id", ondelete="CASCADE"), primary_key=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="idle")
    phase: Mapped[str | None] = mapped_column(String(64), nullable=True)
    last_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_full_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_incremental_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_reconciled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    catalog_revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    entity_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    device_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    area_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)