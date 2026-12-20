"""接口的请求 / 响应模型（pydantic）。"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .domains.ha.integration.client import HAClientError
from .domains.ha.integration.connection_setup import validate_address_input


class HAConnectionInput(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    base_url: str = Field(alias="baseUrl", min_length=1, max_length=512)
    external_base_url: str | None = Field(default=None, alias="externalBaseUrl", max_length=512)
    access_token: str | None = Field(default=None, alias="accessToken", max_length=4096)
    verify_tls: bool = Field(default=True, alias="verifyTls")
    external_verify_tls: bool = Field(default=True, alias="externalVerifyTls")
    name: str = Field(default="Home Assistant", min_length=1, max_length=128)
    reuse_token_for_new_url: bool = Field(default=False, alias="reuseTokenForNewUrl")

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value: str) -> str:
        try:
            return validate_address_input(value)
        except HAClientError as error:
            raise ValueError(str(error)) from error

    @field_validator("external_base_url")
    @classmethod
    def validate_external_base_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if not value:
            return None
        try:
            return validate_address_input(value)
        except HAClientError as error:
            raise ValueError(str(error)) from error

    @field_validator("access_token")
    @classmethod
    def trim_token(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if value and (
            not value.isascii() or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in value)
        ):
            raise ValueError("访问令牌格式不正确，请粘贴完整令牌，不要包含中文、空格或换行。")
        return value or None


class HATestRequest(HAConnectionInput):
    pass


class CoverControlRef(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    project_id: str = Field(alias="projectId", min_length=1, max_length=255)
    id: str = Field(min_length=1, max_length=255)
    popup_id: str | None = Field(default=None, alias="popupId", min_length=1, max_length=255)


class HAServiceCallRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    domain: str = Field(min_length=1, max_length=64, pattern="^[a-z0-9_]+$")
    service: str = Field(min_length=1, max_length=64, pattern="^[a-z0-9_]+$")
    entity_id: str = Field(alias="entityId", min_length=3, max_length=255, pattern="^[a-z0-9_]+\\.[a-z0-9_]+$")
    data: dict[str, Any] = Field(default_factory=dict)
    #: 0.9.6：窗帘控件位置（梦幻帘/普通轨道判定用）；其它域可省略。
    cover_binding: CoverControlRef | None = Field(default=None, alias="coverBinding")
    dream_blades: bool = Field(default=False, alias="dreamBlades")
    #: 同一用户手势的幂等键（前端生成，自动重试时复用）。缺省时不去重 ——「连按两次更亮」是两次独立手势，不该被服务端窗口合并掉。
    idempotency_key: str | None = Field(default=None, alias="idempotencyKey", max_length=128)
    expected_ha_source: str | None = Field(default=None, alias="expectedHaSource", max_length=128)


class HABrowseMediaRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    entity_id: str = Field(alias="entityId", min_length=3, max_length=255, pattern="^[a-z0-9_]+\\.[a-z0-9_]+$")
    media_content_id: str = Field(default="media-source://", alias="mediaContentId", max_length=2048)
    media_content_type: str = Field(default="", alias="mediaContentType", max_length=128)
    player_library: bool = Field(default=False, alias="playerLibrary")


class ProjectCreateRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    name: str = Field(min_length=1, max_length=128)
    description: str = Field(default="", max_length=2000)
    canvas_width: int = Field(default=2778, alias="canvasWidth", ge=320, le=7680)
    canvas_height: int = Field(default=1940, alias="canvasHeight", ge=240, le=4320)

    @field_validator("name")
    @classmethod
    def trim_project_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("项目名称不能为空。")
        return value


class ProjectDraftUpdate(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    revision: int = Field(ge=1)
    global_popup_revision: int | None = Field(default=None, alias="globalPopupRevision", ge=1)
    global_popups_dirty: bool = Field(default=True, alias="globalPopupsDirty")
    document: dict[str, Any]
    #: 撤销删除全局弹窗时，带回其它仪表盘被清空引用的撤销回执。
    popup_undo: list[dict[str, Any]] = Field(default_factory=list, alias="popupUndo")
    #: 调用方「以为自己连的是哪台 HA」。换 HA 后旧页面保存会 409，而不是把旧页面里的实体绑定悄悄写进新机器的项目。
    expected_ha_source: str | None = Field(default=None, alias="expectedHaSource", max_length=128)


class DraftPreviewLease(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    history_assets: list[str] | None = Field(default=None, alias="historyAssets", max_length=1000)
    scenes: list[str] = Field(default_factory=list, max_length=1000)
    exports: list[str] = Field(default_factory=list, max_length=1000)


class ProjectBindingCheckRequest(BaseModel):

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    document: dict[str, Any]
    component_ids: list[str] = Field(default_factory=list, alias="componentIds", max_length=1000)
    diagnostics: bool = False
    expected_ha_source: str | None = Field(default=None, alias="expectedHaSource", max_length=128)


class ProjectDuplicateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=128)

    @field_validator("name")
    @classmethod
    def trim_project_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("项目名称不能为空。")
        return value


class ProjectDeleteRequest(BaseModel):
    confirmation: str = Field(min_length=1, max_length=128)


class HAAreaCreateRequest(BaseModel):
    """新建 HA 区域（房间）。"""

    model_config = ConfigDict(populate_by_name=True)

    name: str = Field(min_length=1, max_length=128)
    icon: str = Field(default="", max_length=128)
    aliases: list[str] = Field(default_factory=list)


class HAAreaUpdateRequest(BaseModel):
    """修改 HA 区域：未提供的字段不改。"""

    model_config = ConfigDict(populate_by_name=True)

    name: str | None = Field(default=None, min_length=1, max_length=128)
    icon: str | None = Field(default=None, max_length=128)


class HAAreaSortRequest(BaseModel):
    """房间排序：按数组顺序写入本地 sortOrder。"""

    model_config = ConfigDict(populate_by_name=True)

    area_ids: list[str] = Field(alias="areaIds", default_factory=list)


class HAAreaEntitiesRequest(BaseModel):
    """把实体批量归入某个房间。

    ``max_length=200``：每个实体都要开一次 HA WebSocket 做 registry update，
    无上限的列表等于一条请求打爆 HA 连接表（也拖住请求到分钟级）。200 已远超
    单个房间的真实实体数。
    """

    model_config = ConfigDict(populate_by_name=True)

    entity_ids: list[str] = Field(alias="entityIds", default_factory=list, max_length=200)


class HAAreaEntitySortRequest(BaseModel):
    """房间内实体排序：按数组顺序写本地覆盖。"""

    model_config = ConfigDict(populate_by_name=True)

    entity_ids: list[str] = Field(alias="entityIds", default_factory=list)
