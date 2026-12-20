"""3D 交互控制调度入口（薄转发层）。

具体设备分支位于 ``interaction3d_control_handlers``；校验规则在 domain 层。
"""

from __future__ import annotations

from .interaction3d_control_handlers import (
    _control_computer_power,
    _control_environment_device,
    _control_extra_environment_entity,
    _control_game_console,
    _control_lock,
    _control_speaker,
    _control_television,
)
from ..domains.interaction3d.environment_command import (
    _bare_binding_id,
    _match_media_bindings,
)

__all__ = [
    "_bare_binding_id",
    "_control_computer_power",
    "_control_environment_device",
    "_control_extra_environment_entity",
    "_control_game_console",
    "_control_lock",
    "_control_speaker",
    "_control_television",
    "_match_media_bindings",
]
