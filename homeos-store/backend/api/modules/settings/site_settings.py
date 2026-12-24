"""门面 re-export：实现已下沉 ``platform/contracts/site_settings.py``（叶子层）。

保留本模块路径是为了让既有调用方零改动；新代码请直接用 contracts 层的真源。
"""

from __future__ import annotations

from ...platform.contracts.site_settings import (
    DEFAULT_LOGO_URL,
    DEPLOY_SCRIPTS,
    referral_settings_payload,
    resolve_device_release_cooldown,
    store_configuration_payload,
)

__all__ = [
    "DEFAULT_LOGO_URL",
    "DEPLOY_SCRIPTS",
    "referral_settings_payload",
    "resolve_device_release_cooldown",
    "store_configuration_payload",
]