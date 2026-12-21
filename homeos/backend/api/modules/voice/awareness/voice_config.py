"""语音配置段访问（TTS 播报与语音识别共用）。"""

from __future__ import annotations

from typing import Any

from ....platform.config.config_sections import config_section


def voice_config(app_config: Any) -> dict[str, Any]:
    return config_section(app_config, "voice")


__all__ = ["voice_config"]
