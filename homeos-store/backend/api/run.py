"""启动授权商店服务。

源码布局用 ``python -m api.run``，发行产物里包名是 ``app``，
入口都是 ``python -m <包>.run``。
"""

from __future__ import annotations

import os

import uvicorn

from shared_python.runtime.logging_noise import install_reload_noise_filter

from .config import STORE_ROOT, load_settings
from .main import create_app
from .platform.runtime.console_log import configure_console_logging

_TRUTHY = frozenset({'1', 'true', 'yes', 'on'})


def reload_enabled() -> bool:
    return os.getenv('STORE_RELOAD', '').strip().lower() in _TRUTHY


def main() -> None:
    configure_console_logging()
    settings = load_settings()
    if reload_enabled():
        install_reload_noise_filter()
        uvicorn.run(
            f"{__package__}.main:create_app",
            factory=True,
            host=settings.host,
            port=settings.port,
            log_level="info",
            reload=True,
            reload_dirs=[str(STORE_ROOT)],
            log_config=None,
        )
        return
    uvicorn.run(
        create_app(settings),
        host=settings.host,
        port=settings.port,
        log_level="info",
        log_config=None,
    )


if __name__ == "__main__":
    main()
