from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from shared_py.security.password_policy import (
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
    PASSWORD_POLICY_MESSAGE,
    is_password_policy_compliant,
)

CONTROL_CHARACTERS = re.compile("[\\x00-\\x1f\\x7f]")
EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

def _check_password_policy(value: str) -> str:
    """请求解析期就挡下弱口令（早于任何「消费验证码」的副作用）。

    长度上下界与判据都来自 ``shared_py.security.password_policy``：这里若再抄一份字面量,
    共享实现一改就会变成「Field 放行、校验器拒绝」的自相矛盾。"""
    if not is_password_policy_compliant(value):
        raise ValueError(PASSWORD_POLICY_MESSAGE)
    return value


def _clean_username(value: str) -> str:
    cleaned = value.strip()
    if len(cleaned) < 3 or CONTROL_CHARACTERS.search(cleaned):
        raise ValueError("账号长度至少为3个字符，且不能包含控制字符。")
    # 登录框一个输入框兼容「账号或邮箱」：账号里出现 `@` 或空格会让这行输入产生歧义（到底是账号还是邮箱），所以在注册这一步就挡住。
    if "@" in cleaned or re.search(r"\s", cleaned):
        raise ValueError("账号不能包含 @ 或空格（@ 保留给邮箱登录）。")
    return cleaned


class RegisterRequest(BaseModel):
    """注册请求体：账号 + 邮箱 + 密码 + 邮箱验证码。"""

    model_config = ConfigDict(populate_by_name=True)

    username: str = Field(min_length=3, max_length=64)
    email: str = Field(min_length=3, max_length=255)
    code: str = Field(min_length=4, max_length=12)
    password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)
    password_confirmation: str = Field(
        alias="passwordConfirmation",
        min_length=PASSWORD_MIN_LENGTH,
        max_length=PASSWORD_MAX_LENGTH,
    )

    @field_validator("password", "password_confirmation")
    @classmethod
    def validate_password_policy(cls, value: str) -> str:
        return _check_password_policy(value)

    @model_validator(mode="after")
    def validate_register(self) -> RegisterRequest:
        self.username = _clean_username(self.username)
        self.email = self.email.strip().lower()
        if not EMAIL_PATTERN.match(self.email):
            raise ValueError("请输入有效的邮箱地址。")
        if self.password != self.password_confirmation:
            raise ValueError("两次输入的密码不一致。")
        return self


class VerificationRequest(BaseModel):
    """发送邮箱验证码请求体。

    ``purpose`` 只接受两个语义：首装注册（``register``）与找回本机密码（``reset``）。
    服务端再把它们映射成商店侧的 ``homeos_register`` / ``homeos_reset`` —— 客户端永远
    拿不到「随便指定商店验证码用途」的能力。
    """

    email: str = Field(min_length=3, max_length=255)
    purpose: Literal["register", "reset"] = "register"

    @model_validator(mode="after")
    def validate_email(self) -> VerificationRequest:
        self.email = self.email.strip().lower()
        if not EMAIL_PATTERN.match(self.email):
            raise ValueError("请输入有效的邮箱地址。")
        return self


class PasswordResetRequest(BaseModel):
    """找回本机密码：注册邮箱 + 邮箱验证码 + 新密码。"""

    model_config = ConfigDict(populate_by_name=True)

    email: str = Field(min_length=3, max_length=255)
    code: str = Field(min_length=4, max_length=12)
    password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)
    password_confirmation: str = Field(
        alias="passwordConfirmation",
        min_length=PASSWORD_MIN_LENGTH,
        max_length=PASSWORD_MAX_LENGTH,
    )

    @field_validator("password", "password_confirmation")
    @classmethod
    def validate_password_policy(cls, value: str) -> str:
        return _check_password_policy(value)

    @model_validator(mode="after")
    def normalize(self) -> PasswordResetRequest:
        self.email = self.email.strip().lower()
        if not EMAIL_PATTERN.match(self.email):
            raise ValueError("请输入有效的邮箱地址。")
        if self.password != self.password_confirmation:
            raise ValueError("两次输入的密码不一致。")
        return self


class PasswordChangeRequest(BaseModel):
    """已登录管理员修改本机密码。"""

    model_config = ConfigDict(populate_by_name=True)

    current_password: str = Field(alias="currentPassword", min_length=1, max_length=256)
    new_password: str = Field(
        alias="newPassword", min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH
    )
    new_password_confirmation: str = Field(
        alias="newPasswordConfirmation",
        min_length=PASSWORD_MIN_LENGTH,
        max_length=PASSWORD_MAX_LENGTH,
    )

    @field_validator("new_password", "new_password_confirmation")
    @classmethod
    def validate_password_policy(cls, value: str) -> str:
        return _check_password_policy(value)

    @model_validator(mode="after")
    def validate_change(self) -> PasswordChangeRequest:
        if self.new_password != self.new_password_confirmation:
            raise ValueError("两次输入的新密码不一致。")
        return self


class LoginRequest(BaseModel):
    """登录请求体：``username`` 可填用户名或注册邮箱。"""

    username: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=1, max_length=256)


class UserResponse(BaseModel):
    id: str
    username: str
    email: str | None = None
    #: 账号角色（``ADMIN`` / ``MEMBER``）。单用户登录授权下登录响应恒为 ``ADMIN``。
    role: str = "ADMIN"
    #: 显示名；空时前端回退 ``username``。
    displayName: str | None = None
    #: 成员称呼别名（最多 10 个、每个 1–20 字），用于传话点名展示。
    aliases: list[str] = Field(default_factory=list)
    #: 是否允许通过 App/网页发起音箱广播（管理员恒为 true）。
    allowAppIntercom: bool = True
    #: 头像预设（``sun`` / ``moon`` / ``leaf`` / ``mountain`` / ``house`` / ``cat`` / ``custom``）
    avatarPreset: str | None = None
    #: 自定义头像（JPEG data URI）；只有 ``avatarPreset == 'custom'`` 时下发。
    avatarImage: str | None = None
    #: 实体访问白名单；空或缺失表示不额外限制。
    restrictions: list[str] | None = None


class EntityRestrictionsRequest(BaseModel):
    """``PUT /auth/restrictions``：管理员配置当前账号的实体白名单。"""

    model_config = ConfigDict(extra="forbid")

    restrictions: list[str] = Field(default_factory=list)


class ProfileUpdateRequest(BaseModel):
    """``PATCH /auth/profile``：本轮只允许改显示名（建号 / 改密 / 启停另开一期）。"""

    model_config = ConfigDict(extra="forbid")

    displayName: Any = None


class AvatarUpdateRequest(BaseModel):
    """``PATCH /auth/profile/avatar``：预设头像或自定义 JPEG。"""

    model_config = ConfigDict(extra="ignore")

    avatarPreset: Any = None
    avatarImage: Any = None


class PublicMemberResponse(BaseModel):
    """成员档案摘要（``GET /auth/users``）：**不含**邮箱与任何凭据字段。

    成员是不可登录的家庭档案（MEMBER），仅用于音箱归属、传话点名与推送收件人。
    """

    id: str
    username: str
    displayName: str | None = None
    aliases: list[str] = Field(default_factory=list)
    allowAppIntercom: bool = True
    role: str = "ADMIN"
    isActive: bool = True
    avatarPreset: str | None = None
    hasAvatarImage: bool = False


class MemberCreateRequest(BaseModel):
    """``POST /auth/users``：仅允许创建普通成员档案（成员不可登录，无口令）。"""

    model_config = ConfigDict(extra="ignore")

    username: Any = None
    displayName: Any = None
    role: Any = None
    aliases: Any = None
    allowAppIntercom: Any = None
    #: 仅为识别并明确拒绝：成员不可登录，不接受口令。
    password: Any = None


class MemberUpdateRequest(BaseModel):
    """``PATCH /auth/users/{id}``：局部更新成员资料/别名/广播权限/启停（不含登录口令）。"""

    model_config = ConfigDict(extra="ignore")

    displayName: Any = None
    allowAppIntercom: Any = None
    isActive: Any = None
    aliases: Any = None
    role: Any = None
    #: 仅为识别并明确拒绝：成员不可登录，不支持修改口令。
    password: Any = None


class StoreAdminSyncRequest(BaseModel):
    """商店首次初始化管理员时同步过来的账号（服务端内部调用）。

    只接收 argon2id 口令哈希（``passwordHash``），不再接收明文口令。
    """

    model_config = ConfigDict(extra="forbid")

    username: str = Field(min_length=3, max_length=64)
    email: str = Field(min_length=3, max_length=255)
    password_hash: str = Field(alias="passwordHash", min_length=20, max_length=512)

    @field_validator("password_hash")
    @classmethod
    def validate_password_hash(cls, value: str) -> str:
        if not value.startswith("$argon2"):
            raise ValueError("仅接受 argon2id 口令哈希。")
        return value

    @model_validator(mode="after")
    def normalize(self) -> StoreAdminSyncRequest:
        self.username = _clean_username(self.username)
        self.email = self.email.strip().lower()
        if not EMAIL_PATTERN.match(self.email):
            raise ValueError("请输入有效的邮箱地址。")
        return self


class SetupStatusResponse(BaseModel):
    initialized: bool


__all__ = [
    "AvatarUpdateRequest",
    "LoginRequest",
    "MemberCreateRequest",
    "MemberUpdateRequest",
    "PasswordChangeRequest",
    "PasswordResetRequest",
    "ProfileUpdateRequest",
    "PublicMemberResponse",
    "RegisterRequest",
    "SetupStatusResponse",
    "StoreAdminSyncRequest",
    "UserResponse",
    "VerificationRequest",
]
