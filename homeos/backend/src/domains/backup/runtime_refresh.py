"""还原后运行时刷新。"""
from __future__ import annotations

import inspect
import logging
from collections.abc import Awaitable, Callable
from typing import Any, cast

from ...platform.security.auth_context import invalidate_session_cache

logger = logging.getLogger("homeos.backup.business")

async def refresh_runtime_after_restore(app: Any) -> None:
    """整库还原后重建内存态：会话缓存、系统配置、素材目录、HA 连接与授权缓存。

    会话缓存最先清：sessions 已是空表，旧 Cookie 在 TTL 内命中缓存仍算已登录，会被弹回首页。"""
    invalidate_session_cache(None)
    app_config = getattr(app.state, "app_config", None)
    reload_config = getattr(app_config, "reload_from_db", None)
    if callable(reload_config):
        try:
            reload_config()
        except Exception:
            logger.warning("还原后重载系统配置失败", exc_info=True)

    catalog = getattr(app.state, "asset_catalog", None)
    if catalog is not None and hasattr(catalog, "reload_user"):
        try:
            catalog.reload_user()
            # 内置目录也要重扫：还原可能换掉了 built_in_assets_dir 背后的内容，而单向 latch 会让旧目录一直生效（新增不出现、已删的仍解析得到）。
            reload_builtin = getattr(catalog, "reload_builtin", None)
            if callable(reload_builtin):
                reload_builtin()
        except Exception:
            logger.warning("还原后重载素材目录失败", exc_info=True)

    connector = getattr(app.state, "ha_connector", None)
    restart = getattr(connector, "restart", None)
    if inspect.iscoroutinefunction(restart):
        try:
            await cast(Callable[[], Awaitable[Any]], restart)()
        except Exception:
            logger.warning("还原后重连 Home Assistant 失败", exc_info=True)
    # 订阅集合按**旧库**算出来的：`restart` 只重连，不会摘掉旧实体。这里显式重置，否则恢复后仍在推旧设备的 state / 相机快照（「恢复后沿用旧内容」）。
    reset_ids = getattr(connector, "reset_persistent_entity_ids", None)
    if inspect.iscoroutinefunction(reset_ids):
        try:
            await cast(Callable[[], Awaitable[Any]], reset_ids)()
        except Exception:
            logger.warning("还原后重建关注实体集合失败", exc_info=True)
    # 相机快照是进程内缓存：库换了、HA 目标也可能换了，留着就是「新库配旧画面」。
    # 由组合根注入 ``app.state.media_runtime.reset_async``，避免领域层反向导入 api。
    media_runtime = getattr(app.state, "media_runtime", None)
    reset_media = getattr(media_runtime, "reset_async", None)
    if callable(reset_media):
        try:
            await cast(Callable[[], Awaitable[Any]], reset_media)()
        except Exception:
            logger.warning("还原后清理相机快照缓存失败", exc_info=True)
    else:
        logger.warning("未注入媒体运行时，跳过还原后的相机快照缓存清理")

    # 授权缓存也必须丢：整库换掉后进程内还留着还原前的 ``allows()`` 判定结果，直到2 秒 TTL 才自然过期。授权行本身已按「本机原样」写回（见 ``_apply_local_license``），这里只是让新库里的授权立刻生效，不需要重新激活。
    license_service = getattr(app.state, "license_service", None)
    invalidate_license = getattr(license_service, "invalidate_allow_cache", None)
    if callable(invalidate_license):
        try:
            invalidate_license()
        except Exception:
            logger.warning("还原后清理授权判定缓存失败", exc_info=True)


