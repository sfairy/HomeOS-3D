"""3D Studio 数据面 ORM 模型：项目 / 草稿及派生引用 / 导图回执 / 户型图草稿。

从 ``models.py`` 按业务子域拆出（对齐 homeos-store/backend 的 ``models_<domain>.py``
先例）；``models.py`` 统一 re-export 本模块符号，既有 ``from ...database.models import X``
导入保持不变。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column

from shared_py.runtime.clock import utc_now

from .database import Base, new_uuid


# 3D Studio 数据面（项目 / 草稿 / 导图回执 / 户型图草稿）
# 3D Studio 数据面（项目 / HA 目录 / 全局弹窗）
class Project(Base):
    """Studio 项目（一个项目对应一套可编辑 / 可展示的 3D 仪表盘）。"""

    __tablename__ = "projects"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    name: Mapped[str] = mapped_column(String(128), nullable=False, unique=True, index=True)
    slug: Mapped[str] = mapped_column(String(128), nullable=False, unique=True, index=True)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )


class ProjectDraft(Base):
    """项目草稿（Studio 文档 JSON + 修订号），一行一项目。"""

    __tablename__ = "project_drafts"

    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    document_json: Mapped[str] = mapped_column(Text, nullable=False)
    updated_by: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False, index=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )


class ProjectDraftEntityRef(Base):
    __tablename__ = "project_draft_entity_refs"

    project_id: Mapped[str] = mapped_column(
        ForeignKey("project_drafts.project_id", ondelete="CASCADE"), primary_key=True
    )
    entity_id: Mapped[str] = mapped_column(String(255), primary_key=True, index=True)


class ProjectDraftSceneRef(Base):
    """项目草稿引用的 3D 场景快照 id（派生索引，主数据仍是 ``document_json``）。"""

    __tablename__ = "project_draft_scene_refs"

    project_id: Mapped[str] = mapped_column(
        ForeignKey("project_drafts.project_id", ondelete="CASCADE"), primary_key=True
    )
    scene_id: Mapped[str] = mapped_column(String(255), primary_key=True, index=True)


class ProjectDraftAssetRef(Base):
    """项目草稿引用的素材 id（含内置 / 用户 / 导图 / 字体）。"""

    __tablename__ = "project_draft_asset_refs"

    project_id: Mapped[str] = mapped_column(
        ForeignKey("project_drafts.project_id", ondelete="CASCADE"), primary_key=True
    )
    asset_id: Mapped[str] = mapped_column(String(512), primary_key=True, index=True)


class ProjectDraftBindingRef(Base):
    """项目草稿里交互配置绑定的户型目标身份 ``(scene, floor, kind, id)``。"""

    __tablename__ = "project_draft_binding_refs"
    __table_args__ = (
        Index("ix_project_draft_binding_refs_identity", "floor_id", "kind", "ref_id"),
    )

    project_id: Mapped[str] = mapped_column(
        ForeignKey("project_drafts.project_id", ondelete="CASCADE"), primary_key=True
    )
    scene_id: Mapped[str] = mapped_column(String(255), primary_key=True, default="")
    floor_id: Mapped[str] = mapped_column(String(255), primary_key=True, default="")
    kind: Mapped[str] = mapped_column(String(32), primary_key=True, default="")
    ref_id: Mapped[str] = mapped_column(String(255), primary_key=True, default="")


class ProjectDraftRefIndexState(Base):
    """派生引用索引的回填标记（只允许单行 ``id=1``）。"""

    __tablename__ = "project_draft_ref_index_state"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)


class StudioInteractionSync(Base):
    """Studio ↔ interaction3d 的同步文档（单例行，``id`` 恒为 1）。"""

    __tablename__ = "studio_interaction_sync"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    document_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")


class DiagramSaveReceipt(Base):
    """自动导图保存回执：记录一次草稿保存发布的导图预览批次。"""

    __tablename__ = "diagram_save_receipts"

    transaction_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="published")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)


class StudioDraft(Base):
    """3D 户型图工作台草稿（单例行，id 恒为 1；全局一份 + 每项目快照）。

    运行期读写由 :mod:`domains.studio3d.draft_repository` 的 raw SQL 完成；本 ORM 声明保留用于
    新库 ``create_all`` 与启动期结构自检，删除它会让全新安装缺少 ``studio_drafts`` 表。
    """

    __tablename__ = "studio_drafts"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_studio_drafts_singleton"),
        CheckConstraint("json_valid(scene_json)", name="ck_studio_drafts_scene_json"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=8)
    scene_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )
    updated_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )