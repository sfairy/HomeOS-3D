"""3D 交互配置分区校验入口：按领域拆分为独立模块，统一从本包导出。"""

from __future__ import annotations

from .appearance import validate_appearance_sections
from .core import validate_core_sections, validate_navigation_defaults
from .devices import validate_devices_section
from .environment import validate_environment_section
from .lights import validate_light_combinations, validate_lights_section
from .security import validate_security_section

__all__ = [
    "validate_appearance_sections",
    "validate_core_sections",
    "validate_devices_section",
    "validate_environment_section",
    "validate_light_combinations",
    "validate_lights_section",
    "validate_navigation_defaults",
    "validate_security_section",
]
