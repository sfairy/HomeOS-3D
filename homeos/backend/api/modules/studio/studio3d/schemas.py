"""3D 户型草稿的请求模型（路由与领域服务共用）。"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class Studio3DDraftUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: int = Field(ge=0)
    scene: dict[str, Any]
    interactionConfirmation: str = Field(default="", max_length=64)


class StudioLightRangesUpdate(BaseModel):
    """只改柔光范围的局部更新（与上游 ``PATCH /studio3d/light-ranges`` 同契约）。

    ``base`` 是客户端上次看到的范围快照，用于乐观冲突判断；``changes`` 只包含本次
    改动的灯具键（值 ``null`` 表示恢复模型默认）。
    """

    model_config = ConfigDict(extra="forbid")

    sceneId: str = Field(default="", max_length=32)
    base: dict[str, dict[str, Any] | None] = Field(default_factory=dict, max_length=1024)
    changes: dict[str, dict[str, Any] | None] = Field(min_length=1, max_length=1024)
