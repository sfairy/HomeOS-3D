from __future__ import annotations

from sqlalchemy.engine import Engine
from sqlalchemy.schema import MetaData

# 域层表定义：谁的表归谁，装配点只负责 import（见模块说明）。
from .modules.agent.learning import schema as _agent_learning_schema
from .modules.automation import schema as _automation_schema
from .modules.devices.device_profile import schema as _device_profile_schema
from .modules.media import schema as _media_schema
from .modules.settings.ui_config import models as _ui_config_models
from .modules.studio.studio3d.projects import schema as _projects_schema

# 平台层的通用表（用户 / 会话 / 通知 / 系统配置 / 安全事件 / 能耗 / 项目 / HA 目录 / Agent）。
from .platform.database import models as _platform_models  # 注册到 Base.metadata
from .platform.database.database import Base
from .platform.database.log_base import LogBase

#: 显式消费各域模块的 import 副作用（把表注册进 ``Base.metadata``）：引用一次，
#: 防止死代码清理工具把这些「本模块内无人使用」的导入删掉。
_SCHEMA_IMPORTS = (
    _agent_learning_schema,
    _automation_schema,
    _device_profile_schema,
    _media_schema,
    _projects_schema,
    _ui_config_models,
    _platform_models,
)


def main_metadata() -> MetaData:
    """业务库的 metadata。表数由装配结果决定，不在文档里写死（写死的数字必然漂移）。"""
    assert _SCHEMA_IMPORTS  # 依赖上面的 import 副作用（各域表定义已注册进 metadata）。
    return Base.metadata


def log_metadata() -> MetaData:
    """日志 / 观测量库的 metadata（事件日志、小时汇总、设备时序）。

    依赖 ``main_metadata()``：``EventLog`` / ``EventLogStat`` / ``AgentContextTimeline``
    与业务表定义在同一个 ``models.py`` 里（它们继承 ``LogBase``），import 一次两个 metadata
    一起就绪。
    """
    main_metadata()
    return LogBase.metadata


def create_all_schemas(engine: Engine) -> None:
    """在**同一个** engine 上建两套表（源码态 / 自检 / 单文件部署用）。

    生产走 ``prepare_schema`` 的两个库；这里只服务「一个临时 SQLite 跑自检」的场景，
    让那些没有拆库的测试仍然拿得到日志表。
    """
    main_metadata().create_all(engine)
    log_metadata().create_all(engine)


__all__ = ["create_all_schemas", "log_metadata", "main_metadata"]
