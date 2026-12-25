"""站点配置纯数据与无副作用序列化（叶子层）。

``modules.settings.site_settings`` 保留门面 re-export，调用方 import 路径不变。
"""

from __future__ import annotations

from ..config.support_email import DEFAULT_SUPPORT_EMAIL
from ..database.models import StoreSetting
from ..runtime.clock import iso
from ...config import StoreSettings

DEFAULT_LOGO_URL = "/store-static/images/homeos-mark.svg"
#: 旧默认值缺少 images/ 前缀，读取时归一到真实静态资源路径。
LEGACY_LOGO_URL = "/store-static/homeos-mark.svg"


def resolve_device_release_cooldown(setting: StoreSetting | None, settings: StoreSettings) -> int:
    """解绑冷却秒数的**唯一**取值口径：站点配置优先，未配置时回落到环境变量。"""
    raw = setting.device_release_cooldown_override if setting is not None else None
    if raw is None:
        raw = settings.device_release_cooldown_seconds
    return max(0, int(raw or 0))


def _deploy_base_url(setting: StoreSetting) -> str:
    """部署脚本地址的唯一口径：去空白、去结尾斜杠。"""
    return (setting.deploy_base_url or "").strip().rstrip("/")


#: 账号中心「一键部署」面板展示的指令：(标签, 托管目录下的文件名, 组装模板)。客户机侧的交付物就是仓库根那份 docker-compose.app.yml（自包含，值写死在文件里），托管在站点配置的 deployBaseUrl 指向的静态目录；指令下载它并直接起容器。
DEPLOY_SCRIPTS: tuple[tuple[str, str, str], ...] = (
    (
        "OFFICIAL-COMPOSE（官方源）",
        "docker-compose.app.yml",
        "curl -sSL {base}/{path} -o docker-compose.app.yml && docker compose -f docker-compose.app.yml up -d",
    ),
)


def store_configuration_payload(setting: StoreSetting) -> dict:
    deploy_base = _deploy_base_url(setting)
    return {
        "siteName": setting.site_name,
        "siteTitle": setting.site_title,
        "description": setting.description,
        "announcement": setting.announcement,
        "supportEmail": setting.support_email or DEFAULT_SUPPORT_EMAIL,
        "logoUrl": DEFAULT_LOGO_URL if setting.logo_url in (None, "", LEGACY_LOGO_URL) else setting.logo_url,
        "deployBaseUrl": deploy_base,
        "deployScripts": [
            {"label": label, "command": template.format(base=deploy_base, path=path)}
            for label, path, template in DEPLOY_SCRIPTS
        ]
        if deploy_base
        else [],
        "maintenanceMode": bool(setting.maintenance_mode),
        "maintenanceMessage": setting.maintenance_message,
        "updatedAt": iso(setting.updated_at),
    }


def referral_settings_payload(setting: StoreSetting) -> dict:
    return {
        "enabled": bool(setting.referral_enabled),
        "ratePercent": float(setting.referral_rate_percent or 0.0),
        "withdrawalFeePercent": float(setting.referral_withdrawal_fee_percent or 0.0),
        "withdrawalMinPoints": float(setting.referral_withdrawal_min_points or 0.0),
    }


__all__ = [
    "DEFAULT_LOGO_URL",
    "DEPLOY_SCRIPTS",
    "referral_settings_payload",
    "resolve_device_release_cooldown",
    "store_configuration_payload",
]