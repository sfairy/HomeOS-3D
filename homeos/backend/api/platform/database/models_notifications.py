"""通知与语音触达域 ORM 模型：站内通知 / 告警规则 / WebPush 订阅 / 音箱配对授权。

从 ``models.py`` 按业务子域拆出（对齐 homeos-store/backend 的 ``models_<domain>.py``
先例）；``models.py`` 统一 re-export 本模块符号，既有 ``from ...database.models import X``
导入保持不变。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from shared_py.runtime.clock import utc_now

from .database import Base, new_uuid
from .model_mixins import AlertRuleStructuredMixin, AlertRuleTimingMixin


class Notification(Base):
    __tablename__ = "notifications"
    __table_args__ = (
        Index("notifications_createdAt_idx", "createdAt"),
        Index("notifications_read_createdAt_idx", "read", "createdAt"),
        # 索引名必须与 15 号迁移建出的一致：老库的 ``notifications`` 表早已存在，``create_all`` 不会给已存在的表补索引，名字对不上就会在启动自检里被判成「缺索引」而拒绝启动（``index=True`` 的默认名 ``ix_notifications_targetUserId``在迁移库里并不存在）。
        Index("notifications_target_user_idx", "targetUserId"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    level: Mapped[str] = mapped_column(String(16), nullable=False, default="info")
    #: 收件人：``NULL`` = 全屋可见（系统级），否则只有该用户可见。没有这一列时「发到手机」只能靠 WebPush 的收件人参数，站内列表是全员共享的 ——任何账号都能读到别人的个人提醒、并一键清空全部历史。
    target_user_id: Mapped[str | None] = mapped_column(
        "targetUserId", String(36), nullable=True
    )
    message: Mapped[str] = mapped_column(Text, nullable=False)
    entity_id: Mapped[str | None] = mapped_column("entityId", String(255), nullable=True)
    source: Mapped[str] = mapped_column(String(64), nullable=False, default="system")
    read: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    delivered_at: Mapped[datetime | None] = mapped_column("deliveredAt", DateTime, nullable=True)
    #: 主动提醒携带的可执行指令（「让管家处理」按钮用）：只由系统提醒写入，不接受用户输入或外部通道注入
    action_prompt: Mapped[str | None] = mapped_column("actionPrompt", Text, nullable=True)
    delivery_channels: Mapped[str] = mapped_column("deliveryChannels", Text, nullable=False, default="[]")
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)


class AlertRule(AlertRuleTimingMixin, AlertRuleStructuredMixin, Base):
    __tablename__ = "alert_rules"
    __table_args__ = (
        Index("alert_rules_enabled_idx", "enabled"),
        Index("alert_rules_entityId_idx", "entityId"),
        Index("alert_rules_createdAt_idx", "createdAt"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    entity_id: Mapped[str | None] = mapped_column("entityId", String(255), nullable=True)
    condition: Mapped[str] = mapped_column(Text, nullable=False)
    level: Mapped[str] = mapped_column(String(16), nullable=False, default="warn")
    channels: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    cooldown_minutes: Mapped[int] = mapped_column("cooldownMinutes", Integer, nullable=False, default=60)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    message_template: Mapped[str | None] = mapped_column("messageTemplate", Text, nullable=True)
    title: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class WebPushSubscription(Base):
    """WebPush 订阅设备。

    ``user_id`` 是本轮新增的归属列：设备订阅记在「谁在手机上开的推送」名下，
    ``send_notification`` 的「发到手机上」才能只推目标账号的设备。历史行没有归属
    （NULL）→ 推送时按「无归属即全局」回退全量，保证老数据不丢推送。
    """

    __tablename__ = "web_push_subscriptions"
    __table_args__ = (
        Index("web_push_subscriptions_createdAt_idx", "createdAt"),
        Index("web_push_subscriptions_userId_idx", "userId"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    endpoint: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    p256dh: Mapped[str] = mapped_column(Text, nullable=False)
    auth: Mapped[str] = mapped_column(Text, nullable=False)
    #: 订阅归属账号；NULL = 老数据 / 未登录注册，推送时视作全局设备。
    user_id: Mapped[str | None] = mapped_column("userId", ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    user_agent: Mapped[str | None] = mapped_column("userAgent", Text, nullable=True)
    label: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class VoiceDeviceGrant(Base):
    """智能音箱配对授权（对齐参考 ``VoiceDeviceGrant``）。

    生命周期：管理端生成一次性**配对码**（10 分钟）→ 音箱用它换**设备凭证**
    （长期，落 ``credential_hash``）→ 每次对话前用凭证换 15 分钟的**访问令牌**
    （``access_hash`` + ``access_expires``）。三把凭据都只存 sha256，库泄露也拿不到明文。

    ``pairing_hash`` 在配对成功后被清空（置 NULL），所以它不能是 UNIQUE 约束的一部分
    宽限 —— 用**部分唯一索引**（``WHERE pairingHash IS NOT NULL``）表达「同一时刻只有
    一支未消费的配对码」，NULL 行彼此不冲突。
    """

    __tablename__ = "voice_device_grants"
    __table_args__ = (
        Index(
            "voice_device_grants_pairing_uq",
            "pairingHash",
            unique=True,
            sqlite_where=text("pairingHash IS NOT NULL"),
        ),
        Index("voice_device_grants_member_idx", "memberId"),
        Index("voice_device_grants_device_idx", "voiceGatewayId", "voiceDeviceId"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    #: 音箱代言的账号（当前部署恒为管理员本人）。
    member_id: Mapped[str] = mapped_column("memberId", ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    #: 未消费配对码的 sha256；配对成功后置 NULL。
    pairing_hash: Mapped[str | None] = mapped_column("pairingHash", String(64), nullable=True)
    pairing_expires: Mapped[datetime | None] = mapped_column("pairingExpires", DateTime, nullable=True)
    #: 设备凭证的 sha256（长期，只有 renew 时校验）。
    credential_hash: Mapped[str | None] = mapped_column("credentialHash", String(64), nullable=True)
    #: 访问令牌的 sha256（15 分钟）。
    access_hash: Mapped[str | None] = mapped_column("accessHash", String(64), nullable=True)
    access_expires: Mapped[datetime | None] = mapped_column("accessExpires", DateTime, nullable=True)
    voice_gateway_id: Mapped[str | None] = mapped_column("voiceGatewayId", String(96), nullable=True)
    voice_device_id: Mapped[str | None] = mapped_column("voiceDeviceId", String(96), nullable=True)
    #: 是否允许这台音箱通过语音添加唤醒词（默认关闭，需管理端逐台打开）。
    allow_voice_wake_word_add: Mapped[bool] = mapped_column(
        "allowVoiceWakeWordAdd", Boolean, nullable=False, default=False, server_default=text("0")
    )
    #: legacy：单用户模型时代「发到手机」未点名时的默认接收人（JSON 字符串数组）。运行时逻辑已移除，仅保留列以兼容存量数据。
    notify_member_ids: Mapped[str | None] = mapped_column("notifyMemberIds", Text, nullable=True)
    #: 房间位置（所属区域 ID / 自定义房间名，≤96 / ≤32 字符）。
    area_id: Mapped[str | None] = mapped_column("areaId", String(96), nullable=True)
    room_label: Mapped[str | None] = mapped_column("roomLabel", String(32), nullable=True)
    #: 是否为公共/共享音箱（不归属具体成员，不参与成员点名）。
    is_shared_device: Mapped[bool] = mapped_column(
        "isSharedDevice", Boolean, nullable=False, default=False, server_default=text("0")
    )
    #: 跨房传话权限：允许发起（默认关闭）、允许接收（默认开启）、夜间免打扰静音（默认关闭）。
    allow_speaker_intercom: Mapped[bool] = mapped_column(
        "allowSpeakerIntercom", Boolean, nullable=False, default=False, server_default=text("0")
    )
    allow_receive_intercom: Mapped[bool] = mapped_column(
        "allowReceiveIntercom", Boolean, nullable=False, default=True, server_default=text("1")
    )
    quiet_hours_muted: Mapped[bool] = mapped_column(
        "quietHoursMuted", Boolean, nullable=False, default=False, server_default=text("0")
    )
    last_used_at: Mapped[datetime | None] = mapped_column("lastUsedAt", DateTime, nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column("revokedAt", DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)


class SpeakerIntercomAudit(Base):
    """音箱跨房传话审计：每次传话尝试的来源、目标摘要与结果。"""

    __tablename__ = "speaker_intercom_audits"
    __table_args__ = (Index("speaker_intercom_audits_createdAt_idx", "createdAt"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    origin_voice_device_id: Mapped[str | None] = mapped_column("originVoiceDeviceId", String(96), nullable=True)
    origin_member_id: Mapped[str | None] = mapped_column("originMemberId", String(36), nullable=True)
    origin_channel: Mapped[str] = mapped_column("originChannel", String(32), nullable=False, default="web")
    target_scope: Mapped[str] = mapped_column("targetScope", String(16), nullable=False, default="others")
    target_summary: Mapped[str | None] = mapped_column("targetSummary", String(128), nullable=True)
    #: 解析到的目标设备 ID 列表（JSON 字符串数组）。
    resolved_device_ids: Mapped[str | None] = mapped_column("resolvedDeviceIds", Text, nullable=True)
    outcome: Mapped[str] = mapped_column(String(32), nullable=False, default="failed")
    #: ``正文前16字#sha256(正文)前12位``，不落明文正文。
    text_digest: Mapped[str] = mapped_column("textDigest", String(96), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)