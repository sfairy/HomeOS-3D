"""访问日志降噪（商店侧）。

两层过滤器：
1. HttpAccessLogFilter（shared_python.http.http_access_log）：丢掉 2xx/3xx 只留 4xx/5xx，同一来源重复请求折叠。详略由 STORE_LOG_HTTP_ACCESS 选择（errors 默认 / off 全静默 / all 不过滤）。与主应用 LOG_HTTP_ACCESS 共用同一份实现。
2. AccessLogNoiseFilter：丢掉已知无信息量的路径（/sm/ 浏览器 source map 等）。

另有 WebSocketHandshakeLogFilter（同真源）挂在 uvicorn.error 上，按来源 IP + 路径 + 结果折叠。
两层都 fail-open：取不到状态码/文案时保留记录，宁可多打也不静默吞日志。
"""
from __future__ import annotations

import logging
import re

from shared_python.http.http_access_log import MODE_OFF, HttpAccessLogFilter
from shared_python.http.http_access_log import (
    install_http_access_log_filter as _install_http_access_log_filter,
)
from shared_python.http.http_access_log import (
    install_websocket_handshake_log_filter as _install_websocket_handshake_log_filter,
)

# 相对导入：`api/` 下的模块在镜像里被编译进 `api` 包（绝对 `src.` 导入在产物中不存在，会被 ops/build/docker/compile_python.py 的 import 门禁挡下）。migrations/ 不受此限。
from ..runtime.console_log import STATUS_DEDUPE_ENV_VAR

#: 商店这一侧的访问日志详略变量（主应用侧是 ``LOG_HTTP_ACCESS``）
HTTP_ACCESS_ENV_VAR = "STORE_LOG_HTTP_ACCESS"

NOISY_ACCESS_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(r'"[A-Z]+ /sm/'),
        (
            '浏览器侧第三方脚本按内容哈希取 source map（/sm/<sha256>.map）；'
            '本项目没有 /sm/ 路由，对它的响应是一条未知路径 404'
        ),
    ),
)

_FILTER_NAME = 'homeos-access-noise'


class AccessLogNoiseFilter(logging.Filter):
    """把命中 ``NOISY_ACCESS_PATTERNS`` 的访问日志丢掉，并在首次命中时说明一次。"""

    def __init__(self, patterns: tuple[tuple[re.Pattern[str], str], ...] = NOISY_ACCESS_PATTERNS) -> None:
        super().__init__(_FILTER_NAME)
        self._patterns = patterns
        self._suppressed = 0
        self._announced = False

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:
            return True
        for pattern, reason in self._patterns:
            if not pattern.search(message):
                continue
            self._suppressed += 1
            if not self._announced:
                self._announced = True
                logging.getLogger('uvicorn.error').info(
                    '访问日志已开始过滤已知的第三方噪音（累计 %d 条）。首个命中：%s\n  原因：%s',
                    self._suppressed,
                    message.strip(),
                    reason,
                )
            return False
        return True


def install_access_log_noise_filter() -> AccessLogNoiseFilter:
    """把「已知第三方噪音」过滤器挂到 ``uvicorn.access`` 上（幂等，可在每次 lifespan 启动时调用）。"""
    logger = logging.getLogger('uvicorn.access')
    for existing in logger.filters:
        if isinstance(existing, AccessLogNoiseFilter):
            return existing
    installed = AccessLogNoiseFilter()
    logger.addFilter(installed)
    return installed


def install_access_log_filters() -> HttpAccessLogFilter:
    """挂上全部访问日志过滤器，返回状态码过滤器。

    off 模式顺手把 uvicorn.access 提到 WARNING（全静默下连格式化都省掉）。说明日志挂 uvicorn.error（有自己的 handler），默认 errors 模式不播报避免顶走启动横幅。
    """
    installed = _install_http_access_log_filter(
        env_var=HTTP_ACCESS_ENV_VAR,
        announce_logger="uvicorn.error",
        dedupe_env_var=STATUS_DEDUPE_ENV_VAR,
    )
    # WebSocket 握手行挂在 uvicorn.error 上：按「来源 IP + 路径 + 结果」折叠重复重连
    _install_websocket_handshake_log_filter(
        env_var=HTTP_ACCESS_ENV_VAR,
        dedupe_env_var=STATUS_DEDUPE_ENV_VAR,
    )
    install_access_log_noise_filter()
    if installed.mode == MODE_OFF:
        # 全静默：顺手抬高访问日志器级别，连格式化都省掉（与主应用一致）。
        logging.getLogger('uvicorn.access').setLevel(logging.WARNING)
    return installed


__all__ = [
    "HTTP_ACCESS_ENV_VAR",
    "AccessLogNoiseFilter",
    "HttpAccessLogFilter",
    "install_access_log_filters",
    "install_access_log_noise_filter",
]
