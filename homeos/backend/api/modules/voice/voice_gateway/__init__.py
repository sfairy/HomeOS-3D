"""语音网关：最小 announce 队列 / 长轮询 / 回执协议实现。"""

from .service import (
    ANNOUNCE_CAPABILITY,
    DEFAULT_ACCEPT_TIMEOUT_MS,
    DEFAULT_ANNOUNCE_TTL_MS,
    DEFAULT_FINAL_TIMEOUT_MS,
    MAX_ANNOUNCE_QUEUE,
    MAX_COMMANDS_PER_POLL,
    MAX_LONG_POLL_MS,
    VoiceGatewayError,
    VoiceGatewayService,
)

__all__ = [
    "ANNOUNCE_CAPABILITY",
    "DEFAULT_ACCEPT_TIMEOUT_MS",
    "DEFAULT_ANNOUNCE_TTL_MS",
    "DEFAULT_FINAL_TIMEOUT_MS",
    "MAX_ANNOUNCE_QUEUE",
    "MAX_COMMANDS_PER_POLL",
    "MAX_LONG_POLL_MS",
    "VoiceGatewayError",
    "VoiceGatewayService",
]
