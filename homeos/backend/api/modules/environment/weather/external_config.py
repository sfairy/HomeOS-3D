"""极端天气服务共用的外部配置段访问。"""

from __future__ import annotations

from typing import Any

from ....platform.config.config_sections import config_section


def external_config(app_config: Any) -> dict[str, Any]:
    return config_section(app_config, "external")


__all__ = ["external_config"]
