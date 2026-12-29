"""业务路由注册表：合并 ``main.py`` 与 ``studio3d_plane.mount`` 的 ``include_router`` 顺序。

顺序不可改：业务路由须在 SPA catch-all 之前；3D 数据面紧随 homeos ``/api/v1`` 路由之后。
"""

from __future__ import annotations

from fastapi import FastAPI

from ..modules.agent.routers.advisor_usage import router as advisor_usage_router
from ..modules.agent.routers.mcp import router as mcp_router
from ..modules.auth.routers.auth_account import router as auth_router
from ..modules.automation.routers.automation_rules import router as automation_router
from ..modules.automation.routers.home_mode import router as home_mode_router
from ..modules.backup.routers.backups import router as backups_router
from ..modules.backup.routers.system_backup import router as system_backup_router
from ..modules.dashboard.routers.dashboard_panels import router as projects_router
from ..modules.devices.commands.routers.service_call import router as command_proxy_router
from ..modules.devices.routers.client_power import router as client_power_router
from ..modules.devices.routers.device_profile import router as device_profile_router
from ..modules.devices.routers.device_timer import router as device_timer_router
from ..modules.earthquake.routers.earthquake_alerts import router as earthquake_router
from ..modules.entities.routers.entity_state import router as entities_router
from ..modules.events.routers.event_log import router as events_router
from ..modules.gateway.routers.embed_proxy import router as embed_proxy_router
from ..modules.gateway.routers.go2rtc import router as go2rtc_router
from ..modules.gateway.routers.moviepilot_proxy import router as moviepilot_proxy_router
from ..modules.gateway.routers.ws_proxy import router as ws_proxy_router
from ..modules.home_assistant.routers.proxy import router as ha_proxy_router
from ..modules.home_assistant.routers.routes import router as ha_router
from ..modules.home_assistant.routers.routes import runtime_router
from ..modules.home_assistant.routers.webrtc import router as ha_webrtc_router
from ..modules.license.routers.license_status import router as license_router
from ..modules.logs.routers.global_logs import router as global_logs_router
from ..modules.media.routers.lifestyle import router as system_lifestyle_router
from ..modules.media.routers.media_arrival import router as media_router
from ..modules.notifications.routers.channels import router as channels_router
from ..modules.notifications.routers.channels import wecom_router as channels_wecom_router
from ..modules.notifications.routers.notification_rules import router as notification_router
from ..modules.security.routers.security import router as security_router
from ..modules.security.routers.security_panel import router as security_panel_router
from ..modules.settings.routers.public_config import router as public_config_router
from ..modules.settings.routers.settings_lock import router as settings_lock_router
from ..modules.settings.routers.system_config import router as system_config_router
from ..modules.settings.routers.ui_config import router as ui_config_router
from ..modules.setup.routers.setup_discovery import router as setup_discovery_router
from ..modules.setup.routers.system_setup import router as system_setup_router
from ..modules.studio.routers.assets import router as assets_router
from ..modules.studio.routers.fonts import router as fonts_router
from ..modules.studio.routers.icons import router as icons_router
from ..modules.studio.routers.interaction3d import router as interaction3d_router
from ..modules.studio.routers.material_themes import router as material_themes_router
from ..modules.studio.routers.materials import router as materials_router
from ..modules.studio.routers.studio3d import router as studio3d_router
from ..modules.system.routers.core import router as system_core_router
from ..modules.system.routers.ops import router as system_ops_router
from ..modules.voice.ha_broadcast.router import router as ha_broadcast_router
from ..modules.voice.routers.voice_control import router as voice_router
from ..modules.voice.routers.voice_device import router as voice_device_router
from ..modules.water.routers.water_safety import router as water_router

API_PREFIX = "/api/v1"


def register_homeos_routers(app: FastAPI) -> None:
    """homeos ``/api/v1`` 业务路由（原 ``create_app`` 顺序）。"""
    # 智能管家路由最重（连带 modules.agent），在注册点导入以延迟 `import api.main`。
    from ..modules.agent.routers.agent_chat import router as agent_router
    from ..modules.agent.routers.agent_learning import router as agent_learning_router

    app.include_router(auth_router, prefix=API_PREFIX)
    app.include_router(agent_router, prefix=API_PREFIX)
    app.include_router(agent_learning_router, prefix=API_PREFIX)
    app.include_router(automation_router, prefix=API_PREFIX)
    app.include_router(embed_proxy_router, prefix=API_PREFIX)
    app.include_router(entities_router, prefix=API_PREFIX)
    app.include_router(events_router, prefix=API_PREFIX)
    app.include_router(command_proxy_router, prefix=API_PREFIX)
    app.include_router(channels_router, prefix=API_PREFIX)
    app.include_router(channels_wecom_router, prefix=API_PREFIX)
    app.include_router(client_power_router, prefix=API_PREFIX)
    app.include_router(device_profile_router, prefix=API_PREFIX)
    app.include_router(earthquake_router, prefix=API_PREFIX)
    app.include_router(home_mode_router, prefix=API_PREFIX)
    app.include_router(license_router, prefix=API_PREFIX)
    app.include_router(mcp_router, prefix=API_PREFIX)
    app.include_router(media_router, prefix=API_PREFIX)
    app.include_router(moviepilot_proxy_router, prefix=API_PREFIX)
    app.include_router(notification_router, prefix=API_PREFIX)
    app.include_router(security_router, prefix=API_PREFIX)
    app.include_router(security_panel_router, prefix=API_PREFIX)
    app.include_router(water_router, prefix=API_PREFIX)
    app.include_router(device_timer_router, prefix=API_PREFIX)
    app.include_router(system_backup_router, prefix=API_PREFIX)
    app.include_router(backups_router, prefix=API_PREFIX)
    app.include_router(system_config_router, prefix=API_PREFIX)
    app.include_router(system_core_router, prefix=API_PREFIX)
    app.include_router(system_lifestyle_router, prefix=API_PREFIX)
    app.include_router(system_ops_router, prefix=API_PREFIX)
    app.include_router(system_setup_router, prefix=API_PREFIX)
    app.include_router(settings_lock_router, prefix=API_PREFIX)
    app.include_router(setup_discovery_router, prefix=API_PREFIX)
    app.include_router(ui_config_router, prefix=API_PREFIX)
    app.include_router(voice_router, prefix=API_PREFIX)
    app.include_router(voice_device_router, prefix=API_PREFIX)
    app.include_router(ha_broadcast_router, prefix=API_PREFIX)
    app.include_router(advisor_usage_router, prefix=API_PREFIX)
    app.include_router(ws_proxy_router, prefix=API_PREFIX)
    app.include_router(go2rtc_router, prefix=API_PREFIX)
    app.include_router(ha_webrtc_router, prefix=API_PREFIX)


def register_studio3d_routers(app: FastAPI) -> None:
    """3D Studio 数据面路由（原 ``studio3d_plane.mount`` 顺序）。"""
    app.include_router(assets_router, prefix=API_PREFIX)
    app.include_router(materials_router, prefix=API_PREFIX)
    app.include_router(material_themes_router, prefix=API_PREFIX)
    app.include_router(fonts_router, prefix=API_PREFIX)
    app.include_router(ha_router, prefix=API_PREFIX)
    app.include_router(runtime_router, prefix=API_PREFIX)
    app.include_router(projects_router, prefix=API_PREFIX)
    app.include_router(public_config_router, prefix=API_PREFIX)
    app.include_router(studio3d_router, prefix=API_PREFIX)
    app.include_router(icons_router, prefix=API_PREFIX)
    app.include_router(interaction3d_router, prefix=API_PREFIX)
    app.include_router(global_logs_router, prefix=API_PREFIX)
    # ha_proxy 自带路径前缀（媒体代理），与 homeos-3d 一致不额外加前缀。
    app.include_router(ha_proxy_router)


def register_routers(app: FastAPI) -> None:
    """注册全部业务路由：homeos → 3D 数据面。"""
    register_homeos_routers(app)
    register_studio3d_routers(app)
