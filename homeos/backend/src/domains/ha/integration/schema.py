"""HA 连接的领域请求模型（供 API 与备份校验共用，不反向依赖 API 层）。"""
from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .client import HAClientError
from .connection_setup import validate_address_input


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
