"""ORM 模型：HomeOS 全部业务表（SQLite）。

- JSON 字段存为 ``Text``，读取时 ``json.loads``；
- ``EventLog`` 用自增主键 + 三个 B-tree 复合索引，由保留策略任务按 ``createdAt`` 删除；
- ``HomeMode`` 用 ``sqlite_where`` 部分索引保证「同组仅一条 isActive」。

表名为 snake_case 复数，列名保持 camelCase（如 ``createdAt`` / ``entityId``）。

按业务子域拆分后本模块只保留核心/通用表（用户与鉴权、配置、HA 事件日志），
其余域模型见 ``models_agent.py`` / ``models_energy.py`` / ``models_environment.py`` /
``models_ha.py`` / ``models_home_mode.py`` / ``models_license.py`` /
``models_notifications.py`` / ``models_security.py`` / ``models_studio.py``
（水用量与设备倒计时早有独立的 ``water_usage_model.py`` / ``device_timer_model.py``），
并在此统一 re-export，既有 ``from ...database.models import X`` 导入无需改动。
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from shared_py.runtime.clock import utc_now

from .database import Base, new_uuid

# 设备倒计时表在独立模块：import 只为把表注册进 metadata（create_all 依赖它）。
from .device_timer_model import DeviceTimer  # noqa: F401  # pyright: ignore[reportUnusedImport]
from .log_base import LogBase
from .models_agent import (  # noqa: F401  # pyright: ignore[reportUnusedImport]
    AgentCommandCacheRow,
    AgentContextTimeline,
    AgentMemoryRow,
    AgentPolicyRule,
    AgentScheduledTask,
    AgentSessionRow,
    AgentTaskExecutionLog,
)
from .models_energy import (  # noqa: F401  # pyright: ignore[reportUnusedImport]
    EnergyCandidateEntity,
    EnergyUsageColumnsMixin,
    EnergyUsageDaily,
    EnergyUsageHourly,
    EnergyUsageMonthly,
)
from .models_environment import (  # noqa: F401  # pyright: ignore[reportUnusedImport]
    DeviceUsageStat,
    EnvironmentRecord,
)
from .models_ha import (  # noqa: F401  # pyright: ignore[reportUnusedImport]
    HAArea,
    HAAreaEntityOrder,
    HAConnection,
    HADevice,
    HAEntity,
    HASyncState,
)
from .models_home_mode import HomeMode  # noqa: F401  # pyright: ignore[reportUnusedImport]
from .models_license import LicenseState  # noqa: F401  # pyright: ignore[reportUnusedImport]
from .models_notifications import (  # noqa: F401  # pyright: ignore[reportUnusedImport]
    AlertRule,
    Notification,
    SpeakerIntercomAudit,
    VoiceDeviceGrant,
    WebPushSubscription,
)
from .models_security import (  # noqa: F401  # pyright: ignore[reportUnusedImport]
    AwayPatternBucket,
    EarthquakeAlertHistory,
    SecurityEvent,
)
from .models_studio import (  # noqa: F401  # pyright: ignore[reportUnusedImport]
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
from .water_usage_model import WaterUsageDaily  # noqa: F401  # pyright: ignore[reportUnusedImport]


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
    #: 账号角色：``ADMIN``（唯一可登录账号，可改系统级配置）/ ``MEMBER``（家庭成员档案，仅作语音终端归属、传话点名与推送收件人，不可登录）。本项目是单用户登录授权：注册即创建唯一 ADMIN；成员管理只创建 MEMBER 档案，登录与会话解析都只放行 ADMIN。
    role: Mapped[str] = mapped_column(String(16), nullable=False, default="ADMIN", server_default="ADMIN")
    #: 显示名（成员列表 / 推送收件人展示用）；空时回退 ``username``。
    display_name: Mapped[str | None] = mapped_column("displayName", String(64), nullable=True)
    #: 成员称呼别名（JSON 字符串数组，最多 10 个、每个 1–20 字）；仅用于传话成员点名与成员展示。
    aliases: Mapped[str | None] = mapped_column(Text, nullable=True)
    #: 是否允许通过 App/网页发起音箱广播（管理员恒为 1，不可关闭）。
    allow_app_intercom: Mapped[bool] = mapped_column(
        "allowAppIntercom", Boolean, nullable=False, default=True, server_default=text("1")
    )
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