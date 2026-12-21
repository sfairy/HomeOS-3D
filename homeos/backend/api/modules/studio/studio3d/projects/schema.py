"""兼容出口：Studio ORM 模型已迁至 ``platform.core.db.models``（保持表注册与旧导入路径）。"""
from __future__ import annotations

from .....platform.database.models import (
    DiagramSaveReceipt,
    Project,
    ProjectDraft,
    ProjectDraftAssetRef,
    ProjectDraftBindingRef,
    ProjectDraftEntityRef,
    ProjectDraftRefIndexState,
    ProjectDraftSceneRef,
    StudioDraft,
    StudioInteractionSync,
)

__all__ = [
    "DiagramSaveReceipt",
    "Project",
    "ProjectDraft",
    "ProjectDraftAssetRef",
    "ProjectDraftBindingRef",
    "ProjectDraftEntityRef",
    "ProjectDraftRefIndexState",
    "ProjectDraftSceneRef",
    "StudioDraft",
    "StudioInteractionSync",
]
