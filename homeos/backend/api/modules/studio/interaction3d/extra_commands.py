"""附加控件命令校验的分发入口。

各域校验器已按设备类目拆到单文件（与 ``climate`` / ``purifier`` / ``lock`` 同风格）：

- ``extra_services``：语音 / 通知 / AI / 遥控类（stt/tts/notify/remote/…）；
- ``extra_lists``：``calendar`` / ``todo`` / ``weather`` / ``update``；
- ``extra_devices``：复合设备（siren/valve/vacuum/humidifier/lawn_mower/alarm + climate 湿度）；
- ``extra_light``：灯实体颜色 / 亮度 / 特效；
- ``extra_inputs``：``text`` / ``date`` / ``time`` / ``datetime`` / ``number``；
- ``extra_sources``：``extraDevices`` / ``extraControls`` 来源关联。

本模块只做 re-export，既有 ``from .extra_commands import …`` 导入保持不变。

**``extra_types`` 不并入**：它的文件头写明「单独立文件是为了断掉一条导入环」——
``config_ctx`` 与 ``device`` 在模块级要 ``EXTRA_TYPES``，而 ``purifier`` 在
``validate_extra_command`` 里延迟导入各域校验器；把类型表挪进来会让那条环复现。
"""

from __future__ import annotations

from .extra_devices import validate_device_extra
from .extra_inputs import validate_input_command
from .extra_light import validate_light_extra
from .extra_lists import validate_list_extra
from .extra_services import validate_service_extra
from .extra_sources import validate_extra_sources

__all__ = [
    "validate_device_extra",
    "validate_extra_sources",
    "validate_input_command",
    "validate_light_extra",
    "validate_list_extra",
    "validate_service_extra",
]