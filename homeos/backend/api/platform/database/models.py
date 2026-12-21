"""ORM 模型：HomeOS 全部业务表（SQLite）。

- JSON 字段存为 ``Text``，读取时 ``json.loads``；
- ``EventLog`` 用自增主键 + 三个 B-tree 复合索引，由保留策略任务按 ``createdAt`` 删除；
- ``HomeMode`` 用 ``sqlite_where`` 部分索引保证「同组仅一条 isActive」。

表名为 snake_case 复数，列名保持 camelCase（如 ``createdAt`` / ``entityId``）。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from shared_python.runtime.clock import utc_now

from .database import Base, new_uuid

# 设备倒计时表在独立模块：import 只为把表注册进 metadata（create_all 依赖它）。
from .device_timer_model import DeviceTimer  # noqa: F401  # pyright: ignore[reportUnusedImport]
from .log_base import LogBase
from .model_mixins import AlertRuleStructuredMixin, AlertRuleTimingMixin, HomeModeExtraMixin
from .water_usage_model import WaterUsageDaily  # noqa: F401  # pyright: ignore[reportUnusedImport]


def _energy_unit_column():
    """用能单位列（电 kWh / 燃气、水 m³）。日表与月表必须**同形**，故共用一份定义。"""
    return mapped_column(String(8), nullable=False, default="kWh", server_default="kWh")


# 用户与鉴权
class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        # email 的唯一性用**具名唯一索引**表达，而不是列级 ``unique=True``：后者会让 ``create_all`` 生成一个匿名 UNIQUE 约束，两者结构不等价。
        Index("users_email_idx", "email", unique=True),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    username: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    #: 注册邮箱（唯一）；注册流程必填，备份导入的无凭据账号可缺省。勿写 unique=True。
    email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    #: 邮箱验证码校验通过的时间；未验证为 NULL。
    email_verified_at: Mapped[datetime | None] = mapped_column(
        "emailVerifiedAt", DateTime(timezone=True), nullable=True
    )
    password: Mapped[str] = mapped_column(String(512), nullable=False)
    #: 账号角色：``ADMIN``（唯一管理员，可改系统级配置）/ ``MEMBER``（普通成员）。当前仍是单账号部署（注册即管理员，没有建号入口），这一列只为把「谁能改系统级配置」这条边界先立起来：``dependencies.OwnerOnlyUser`` 按它判定，后续加成员时鉴权层零改动。
    role: Mapped[str] = mapped_column(String(16), nullable=False, default="ADMIN", server_default="ADMIN")
    #: 显示名（成员列表 / 推送收件人展示用）；空时回退 ``username``。
    display_name: Mapped[str | None] = mapped_column("displayName", String(64), nullable=True)
    #: 头像预设（无头像 UI 时恒为空；保留列以对齐参考实现的契约）。
    avatar_preset: Mapped[str | None] = mapped_column("avatarPreset", String(32), nullable=True)
    #: 自定义头像（JPEG data URI，256×256，≤128KB）。``avatarPreset == 'custom'`` 时有值。
    avatar_image: Mapped[str | None] = mapped_column("avatarImage", Text, nullable=True)
    #: 带 server_default，保证 ORM 建库与直接 INSERT 时的默认值一致。
    is_active: Mapped[bool] = mapped_column("isActive", Boolean, nullable=False, default=True, server_default=text("1"))
    preferences: Mapped[str | None] = mapped_column(Text, nullable=True)
    token_version: Mapped[int] = mapped_column("tokenVersion", Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )

    sessions: Mapped[list[LoginSession]] = relationship(back_populates="user")


class LoginSession(Base):
    """DB 会话（LoginSession）。

    ``id_hash`` 是会话令牌的 sha256（令牌本身绝不落库），作为主键，因而会话**可服务端
    吊销**，也便于审计最后活跃时间与来源 IP/UA。

    属性名沿用 homeos-3d 的 snake_case（便于移植来的 ``dependencies.py`` 等代码逐字通用），
    列名按 homeos 既有惯例走 camelCase。
    """

    __tablename__ = "sessions"
    __table_args__ = (Index("sessions_expiresAt_idx", "expiresAt"),)

    id_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        "userId", ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    expires_at: Mapped[datetime] = mapped_column("expiresAt", DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime(timezone=True), nullable=False, default=utc_now)
    last_seen_at: Mapped[datetime] = mapped_column(
        "lastSeenAt", DateTime(timezone=True), nullable=False, default=utc_now
    )
    ip_address: Mapped[str] = mapped_column("ipAddress", String(64), nullable=False, default="")
    user_agent: Mapped[str] = mapped_column("userAgent", String(512), nullable=False, default="")

    user: Mapped[User] = relationship(back_populates="sessions")


# 配置与审计
class ProjectConfig(Base):
    __tablename__ = "project_configs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    project_id: Mapped[str] = mapped_column("projectId", String(128), unique=True, nullable=False, default="default")
    layout: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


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


class SecurityEvent(Base):
    """安防审计事件。

    刻意**留在业务库**：它是每天个位数量级的低写入表，且写入点分散在安防面板、首装向导、
    联动审计等多条链路（各自只持有主库会话）。为它引入第二个会话工厂，收益为零、
    改动面却覆盖整个审计面 —— 拆库的判据是「高频写入 + 大体积」，它两条都不满足。
    """

    __tablename__ = "security_events"
    __table_args__ = (
        Index("security_events_type_idx", "type"),
        Index("security_events_createdAt_idx", "createdAt"),
        Index("security_events_type_createdAt_idx", "type", "createdAt"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    mode: Mapped[str | None] = mapped_column(String(32), nullable=True)
    entity_id: Mapped[str | None] = mapped_column("entityId", String(255), nullable=True)
    detail: Mapped[str] = mapped_column(Text, nullable=False)
    zones: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    #: 事件来源：manual / home-mode / presence / calendar / sensor / frigate / drill / linkage
    source: Mapped[str | None] = mapped_column(String(32), nullable=True)
    #: 操作者标识（手动操作时为 username，自动化为 NULL）
    actor: Mapped[str | None] = mapped_column(String(255), nullable=True)
    #: 确认时间：NULL 表示未确认。确认是审计语义，不代表告警已解除。
    ack_at: Mapped[datetime | None] = mapped_column("ackAt", DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)


class EarthquakeAlertHistory(Base):
    __tablename__ = "earthquake_alert_history"
    __table_args__ = (
        Index("earthquake_alert_history_savedAt_idx", "savedAt"),
        Index("earthquake_alert_history_eventId_idx", "eventId"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    event_id: Mapped[str] = mapped_column("eventId", String(128), nullable=False)
    epicenter: Mapped[str] = mapped_column(String(255), nullable=False)
    magnitude: Mapped[float] = mapped_column(Float, nullable=False)
    depth: Mapped[float] = mapped_column(Float, nullable=False)
    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)
    origin_time: Mapped[int] = mapped_column("originTime", Integer, nullable=False)
    distance: Mapped[float] = mapped_column(Float, nullable=False)
    countdown: Mapped[int] = mapped_column(Integer, nullable=False)
    local_intensity: Mapped[float] = mapped_column("localIntensity", Float, nullable=False)
    max_intensity: Mapped[str | None] = mapped_column("maxIntensity", String(32), nullable=True)
    alert_kind: Mapped[str | None] = mapped_column("alertKind", String(32), nullable=True)
    source: Mapped[str | None] = mapped_column(String(32), nullable=True)
    saved_at: Mapped[datetime] = mapped_column("savedAt", DateTime, nullable=False, default=utc_now)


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


class SystemConfig(Base):
    __tablename__ = "system_configs"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default="default")
    data: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class RuntimeKv(Base):
    __tablename__ = "runtime_kv"

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    data: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class AwayPatternBucket(Base):
    __tablename__ = "away_pattern_buckets"
    __table_args__ = (UniqueConstraint("dow", "hour", name="away_pattern_buckets_dow_hour_key"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    dow: Mapped[int] = mapped_column(Integer, nullable=False)
    hour: Mapped[int] = mapped_column(Integer, nullable=False)
    light_on_prob: Mapped[float] = mapped_column("lightOnProb", Float, nullable=False, default=0.0)
    sample_count: Mapped[int] = mapped_column("sampleCount", Integer, nullable=False, default=0)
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
    #: 「发到手机」未点名时的默认接收人（JSON 字符串数组；空 = 发言人本人）。
    notify_member_ids: Mapped[str | None] = mapped_column("notifyMemberIds", Text, nullable=True)
    last_used_at: Mapped[datetime | None] = mapped_column("lastUsedAt", DateTime, nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column("revokedAt", DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)


class EventLog(LogBase):
    """HA 状态事件日志。

    相对 Prisma 的分区表：SQLite 用自增主键 + 复合索引；保留策略按 ``createdAt``
    定期清理（替代按整月 DROP 分区）。
    """

    __tablename__ = "event_logs"
    __table_args__ = (
        Index("event_logs_domain_createdAt_idx", "domain", "createdAt"),
        Index("event_logs_createdAt_idx", "createdAt"),
        Index(
            "event_logs_entity_created_diff_uq",
            "entityId",
            "createdAt",
            "stateDiff",
            unique=True,
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entity_id: Mapped[str] = mapped_column("entityId", String(255), nullable=False)
    domain: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    old_state: Mapped[str | None] = mapped_column("oldState", Text, nullable=True)
    new_state: Mapped[str | None] = mapped_column("newState", Text, nullable=True)
    state_diff: Mapped[str | None] = mapped_column("stateDiff", String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)


class EventLogStat(LogBase):

    __tablename__ = "event_log_stats_hourly"
    __table_args__ = (
        UniqueConstraint("bucketKey", "domain", "entityId", name="event_log_stats_hourly_key"),
        Index("event_log_stats_hourly_bucket_idx", "bucketKey"),
        Index("event_log_stats_hourly_utc_idx", "bucketUtc"),
        Index("event_log_stats_hourly_entity_idx", "entityId", "bucketKey"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    #: 家庭时区的「YYYY-MM-DD HH」；``daily``/``hourly`` 都从它截取。
    bucket_key: Mapped[str] = mapped_column("bucketKey", String(13), nullable=False)
    #: 同一时刻的 UTC 小时文本，只用于保留期清理（与家庭时区无关，可直接字符串比较）。
    bucket_utc: Mapped[str] = mapped_column("bucketUtc", String(13), nullable=False, default="")
    domain: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    entity_id: Mapped[str] = mapped_column("entityId", String(255), nullable=False)
    count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class DeviceUsageStat(Base):
    __tablename__ = "device_usage_stats"
    __table_args__ = (
        UniqueConstraint("entityId", "day", name="device_usage_stats_entityId_day_key"),
        Index("device_usage_stats_day_idx", "day"),
        Index("device_usage_stats_entityId_idx", "entityId"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    entity_id: Mapped[str] = mapped_column("entityId", String(255), nullable=False)
    day: Mapped[str] = mapped_column(String(16), nullable=False)
    on_count: Mapped[int] = mapped_column("onCount", Integer, nullable=False, default=0)
    total_runtime_ms: Mapped[int] = mapped_column("totalRuntimeMs", Integer, nullable=False, default=0)
    last_on: Mapped[datetime | None] = mapped_column("lastOn", DateTime, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class EnvironmentRecord(Base):
    """环境读数历史（温湿度 / IAQ），供周期对比报表按天均值统计。

    ``EnvironmentRecord`` 以原生 SQL 引用，
    这里显式建模，保证 environment 指标可用。
    """

    __tablename__ = "environment_records"
    __table_args__ = (
        Index("environment_records_room_recordedAt_idx", "room", "recordedAt"),
        Index("environment_records_recordedAt_idx", "recordedAt"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    room: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    temperature: Mapped[float | None] = mapped_column(Float, nullable=True)
    humidity: Mapped[float | None] = mapped_column(Float, nullable=True)
    iaq_score: Mapped[float | None] = mapped_column("iaqScore", Float, nullable=True)
    recorded_at: Mapped[datetime] = mapped_column("recordedAt", DateTime, nullable=False, default=utc_now)


class EnergyCandidateEntity(Base):
    """能耗计量候选实体白名单（只增不删），供能耗排名/基线精确筛选。"""

    __tablename__ = "energy_candidate_entities"

    entity_id: Mapped[str] = mapped_column("entityId", String(255), primary_key=True)
    first_seen_at: Mapped[datetime] = mapped_column("firstSeenAt", DateTime, nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class EnergyUsageColumnsMixin:
    """能耗日/月聚合的公共列（两张表结构刻意同形，只有时间粒度列不同）。

    抽成 mixin 而不是各写一遍：它们不只是「长得像」，而是**必须**同形 ——
    报表、保留期清理、回填与 Agent 洞察都按同一组列名读写；两处定义漂移会先在
    某条路径上抛 ``no such column``，再表现为「报表某天开始全是 0」。
    """

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    entity_id: Mapped[str] = mapped_column("entityId", String(255), nullable=False)
    kwh: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    #: 用能单位：电 ``kWh``，燃气/水 ``m³``。由 :mod:`domains.logs.energy_units` 按实体推导，不是写入参数 —— 让每条写入路径各自记得传单位，漏一处就会静默产生混单位的行。
    unit: Mapped[str] = _energy_unit_column()
    sample_count: Mapped[int] = mapped_column("sampleCount", Integer, nullable=False, default=0)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class EnergyUsageHourly(EnergyUsageColumnsMixin, Base):
    """能耗小时聚合（**峰谷计价的唯一精确来源**）。

    为什么必须单独一张表：``EnergyUsageDaily`` 只有日粒度，而峰谷电价的前提是
    「这一小时属于峰段还是谷段」。按日总量 × 时长占比去拆只是估算（误差可达 20%+，
    因为家庭负荷集中在峰段），账单级可信度必须来自真实的逐小时电量。

    保留期与日表同步（7 天 / 配置值）：小时行是 24 倍数量，历史只需要日/月两种粒度。
    """

    __tablename__ = "energy_usage_hourly"
    __table_args__ = (
        UniqueConstraint("entityId", "hour", name="energy_usage_hourly_key"),
        Index("energy_usage_hourly_hour_idx", "hour"),
    )

    hour: Mapped[str] = mapped_column(String(16), nullable=False)


class EnergyUsageDaily(EnergyUsageColumnsMixin, Base):
    """能耗日聚合（能耗趋势查询的数据源）。"""

    __tablename__ = "energy_usage_daily"
    __table_args__ = (UniqueConstraint("entityId", "day", name="energy_usage_daily_key"),)

    day: Mapped[str] = mapped_column(String(16), nullable=False)


class EnergyUsageMonthly(EnergyUsageColumnsMixin, Base):
    """能耗月聚合（能耗趋势查询的数据源）。"""

    __tablename__ = "energy_usage_monthly"
    __table_args__ = (UniqueConstraint("entityId", "month", name="energy_usage_monthly_key"),)

    month: Mapped[str] = mapped_column(String(16), nullable=False)


# 商业授权
class LicenseState(Base):
    """授权单例状态行（``id`` 恒为 1），与 homeos-3d 的 license_state 表逐列对齐。

    表名与列名刻意保持 homeos-3d 的 snake_case：数据库状态字段可被改写，真正的门禁
    依据是 ``signed_lease`` 的 Ed25519 签名（离线验签，见 services/license/crypto.py）。
    同名列也便于一次性把 homeos-3d 的 app.db 数据原样导入（Phase 5）。
    """

    __tablename__ = "license_state"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    instance_id: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    license_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    lease_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    session_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    lease_sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    activation_code_hint: Mapped[str | None] = mapped_column(String(16), nullable=True)
    encrypted_activation_code: Mapped[str | None] = mapped_column(Text, nullable=True)
    activation_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    signed_lease: Mapped[str | None] = mapped_column(Text, nullable=True)
    encrypted_session_token: Mapped[str | None] = mapped_column(Text, nullable=True)
    encrypted_recovery_token: Mapped[str | None] = mapped_column(Text, nullable=True)
    encrypted_recovery_attempt: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="UNACTIVATED", index=True)
    lease_issued_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    product_edition: Mapped[str | None] = mapped_column(String(64), nullable=True)
    feature_set: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    heartbeat_interval_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=300)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    activated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    deactivated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    #: 激活时本机账号名（「授权用户增设账户名」）：激活需登录态，写入当前用户名。
    activated_by: Mapped[str | None] = mapped_column(String(255), nullable=True)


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


class AgentCommandCacheRow(Base):
    """Agent 学到的「原话 → 工具调用」缓存（跨重启保留）。"""

    __tablename__ = "agent_command_cache"
    __table_args__ = (
        UniqueConstraint("scope", "cacheKey", name="uq_agent_command_cache_scope_key"),
        Index("agent_command_cache_updatedAt_idx", "updatedAt"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    scope: Mapped[str] = mapped_column(String(128), nullable=False)
    cache_key: Mapped[str] = mapped_column("cacheKey", String(512), nullable=False)
    tool_name: Mapped[str] = mapped_column("toolName", String(64), nullable=False)
    tool_args: Mapped[str] = mapped_column("toolArgs", Text, nullable=False, default="{}")
    hit_count: Mapped[int] = mapped_column("hitCount", Integer, nullable=False, default=0)
    confirmed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )


class AgentSessionRow(Base):
    """Agent 长会话历史（跨 worker / 重启可读）。"""

    __tablename__ = "agent_sessions"
    __table_args__ = (
        Index("agent_sessions_sessionId_createdAt_idx", "sessionId", "createdAt"),
        Index("agent_sessions_createdAt_idx", "createdAt"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column("sessionId", String(128), nullable=False)
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime(timezone=True), nullable=False, default=utc_now)


class AgentMemoryRow(Base):
    """Agent 长期记忆：设备 / 房间别名、用户偏好。"""

    __tablename__ = "agent_memories"
    __table_args__ = (
        UniqueConstraint("scope", "kind", "memoryKey", name="uq_agent_memories_scope_kind_key"),
        Index("agent_memories_scope_kind_idx", "scope", "kind"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    scope: Mapped[str] = mapped_column(String(128), nullable=False)
    kind: Mapped[str] = mapped_column(String(32), nullable=False, default="alias")
    memory_key: Mapped[str] = mapped_column("memoryKey", String(255), nullable=False)
    value: Mapped[str] = mapped_column(Text, nullable=False, default="")
    confidence: Mapped[float] = mapped_column(Float, nullable=False, default=1.0)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )


# 智能管家自动化（家规 / 计划任务 / 执行日志 / 设备时序）
class AgentPolicyRule(Base):
    """智能管家「家规」：房间/设备长期无人时提醒或自动关停。

    ``action_tool`` / ``action_args`` 与计划任务共用同一套工具执行入口，
    执行期仍走实体 ACL 与高危 denylist，规则本身不携带任何绕过能力。
    """

    __tablename__ = "agent_policy_rules"
    __table_args__ = (
        Index("agent_policy_rules_enabled_idx", "enabled"),
        Index("agent_policy_rules_area_idx", "areaId"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    name: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    #: watchdog（无人空转）是目前唯一类型，保留字段便于后续扩展
    kind: Mapped[str] = mapped_column(String(32), nullable=False, default="watchdog")
    area_id: Mapped[str | None] = mapped_column("areaId", String(128), nullable=True)
    area_name: Mapped[str] = mapped_column("areaName", String(128), nullable=False, default="")
    target_domains: Mapped[str] = mapped_column("targetDomains", Text, nullable=False, default="[]")
    #: 无人多少分钟后命中；0 表示沿用全局配置
    idle_minutes: Mapped[int] = mapped_column("idleMinutes", Integer, nullable=False, default=0)
    auto_close: Mapped[bool] = mapped_column("autoClose", Boolean, nullable=False, default=False)
    action_tool: Mapped[str] = mapped_column("actionTool", String(64), nullable=False, default="")
    action_args: Mapped[str] = mapped_column("actionArgs", Text, nullable=False, default="{}")
    #: 创建者快照（userId / username / restrictions），执行期用于 ACL
    actor: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    #: 最后一次修改者快照（userId / username），仅用于审计展示；执行权限仍取创建者
    updated_by: Mapped[str] = mapped_column("updatedBy", Text, nullable=False, default="{}")
    last_triggered_at: Mapped[datetime | None] = mapped_column("lastTriggeredAt", DateTime, nullable=True)
    trigger_count: Mapped[int] = mapped_column("triggerCount", Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class AgentScheduledTask(Base):
    """智能管家计划任务：一次性延迟 / 周期 cron，到点执行一个白名单动作。"""

    __tablename__ = "agent_scheduled_tasks"
    __table_args__ = (
        Index("agent_scheduled_tasks_enabled_idx", "enabled"),
        Index("agent_scheduled_tasks_nextRunAt_idx", "nextRunAt"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    name: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    #: ONCE / RECURRING
    schedule_type: Mapped[str] = mapped_column("scheduleType", String(16), nullable=False, default="ONCE")
    run_at: Mapped[datetime | None] = mapped_column("runAt", DateTime, nullable=True)
    cron: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    timezone: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    action_tool: Mapped[str] = mapped_column("actionTool", String(64), nullable=False, default="")
    action_args: Mapped[str] = mapped_column("actionArgs", Text, nullable=False, default="{}")
    #: 前置条件：{"entityId": "...", "expectedState": "on"}，已满足则跳过本次
    precondition: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    actor: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    #: 最后一次修改者快照（userId / username），仅用于审计展示；执行权限仍取创建者
    updated_by: Mapped[str] = mapped_column("updatedBy", Text, nullable=False, default="{}")
    last_run_at: Mapped[datetime | None] = mapped_column("lastRunAt", DateTime, nullable=True)
    next_run_at: Mapped[datetime | None] = mapped_column("nextRunAt", DateTime, nullable=True)
    last_status: Mapped[str] = mapped_column("lastStatus", String(16), nullable=False, default="")
    last_error: Mapped[str] = mapped_column("lastError", Text, nullable=False, default="")
    run_count: Mapped[int] = mapped_column("runCount", Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime, nullable=False, default=utc_now, onupdate=utc_now
    )


class AgentTaskExecutionLog(Base):
    """计划任务执行日志：每次 tick 的结果，保留期由调度服务清理。"""

    __tablename__ = "agent_task_execution_logs"
    __table_args__ = (
        Index("agent_task_execution_logs_task_idx", "taskId", "startedAt"),
        Index("agent_task_execution_logs_startedAt_idx", "startedAt"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    task_id: Mapped[str] = mapped_column("taskId", String(36), nullable=False)
    started_at: Mapped[datetime] = mapped_column("startedAt", DateTime, nullable=False, default=utc_now)
    finished_at: Mapped[datetime | None] = mapped_column("finishedAt", DateTime, nullable=True)
    #: success / skipped / failed
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="")
    message: Mapped[str] = mapped_column(Text, nullable=False, default="")
    result: Mapped[str] = mapped_column(Text, nullable=False, default="{}")


class AgentContextTimeline(LogBase):
    """设备状态翻转时序：用于「这段时间为什么变了」的归因与时长统计。"""

    __tablename__ = "agent_context_timeline"
    __table_args__ = (
        Index("agent_context_timeline_entity_idx", "entityId", "changedAt"),
        Index("agent_context_timeline_area_idx", "areaId", "changedAt"),
        Index("agent_context_timeline_changedAt_idx", "changedAt"),
        # 写入路径每次都要找「同实体最后一条未结束记录」，没有这条索引时会沿实体索引反向扫全部历史（实测单实体 6.6 万行）。升级路径见 migrations.py 的 2 号迁移。
        Index("agent_context_timeline_open_idx", "entityId", "endedAt"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entity_id: Mapped[str] = mapped_column("entityId", String(255), nullable=False)
    domain: Mapped[str] = mapped_column(String(64), nullable=False)
    area_id: Mapped[str] = mapped_column("areaId", String(128), nullable=False, default="")
    area_name: Mapped[str] = mapped_column("areaName", String(128), nullable=False, default="")
    old_state: Mapped[str | None] = mapped_column("oldState", Text, nullable=True)
    new_state: Mapped[str | None] = mapped_column("newState", Text, nullable=True)
    changed_at: Mapped[datetime] = mapped_column("changedAt", DateTime, nullable=False)
    #: 下一次翻转时结算；为空表示该状态仍在持续
    ended_at: Mapped[datetime | None] = mapped_column("endedAt", DateTime, nullable=True)
    duration_seconds: Mapped[int | None] = mapped_column("durationSeconds", Integer, nullable=True)
    #: 触发来源：MANUAL_APP / HA_AUTOMATION / EXTERNAL_DEVICE
    trigger_source: Mapped[str] = mapped_column("triggerSource", String(32), nullable=False, default="")
    actor: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    context: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    peer_snapshot: Mapped[str] = mapped_column("peerSnapshot", Text, nullable=False, default="{}")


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

