"""3D Studio 后端平面的装配入口。

把 3D 专有装配收敛成**一次调用**，避免大段逻辑散落进 ``app.py``：

- 数据面服务：``GlobalLogStore``（全局日志）、``AssetCatalog``（素材目录）；
- HA 平面：以 ``src.ha.service.HAConnectorService`` 作为**唯一 HA 连接**与状态事实源。它把全量快照与全量增量直接交给 homeos 状态监听（``bootstrap.lifespan`` 的
  ``_make_state_listener``）写入 ``StateStore`` 读模型并广播，而 ``StateHub`` 只承载
  3D 侧 watched 子集供 ``/ws/runtime`` 用 —— 单连接、单事实源，homeos 消费者不改动；
- 路由：挂载 ``/api/v1`` 数据面路由（ha / ha_proxy / projects / studio3d / assets /
  assets / icons / global_logs / public_config / interaction3d）与 ``/ws/runtime``。

homeos 原有的 2D 画布业务消费者仍按其既有接口工作；其与 3D 的重叠能力（HA 控制、
项目/素材、中控设备）以 3D 实现为准。
"""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import FastAPI

from .router_registry import register_studio3d_routers
from ..api.assets import AssetCatalog
from ..domains.ha.integration.service import HAConnectorService as StudioHAConnectorService
from ..domains.logs.global_log import GlobalLogStore
from ..domains.studio3d.material_themes import MaterialThemeStore
from ..domains.studio3d.materials import MaterialStore
from ..domains.studio3d.models import ModelLibrary
from ..platform.core.http.display_images import DisplayImageCache
from ..platform.security.login_limiter import LoginAttemptLimiter


async def install(
    app: FastAPI,
    settings: Any,
    database: Any = None,
    *,
    global_log: GlobalLogStore | None = None,
) -> None:
    """在 lifespan 内初始化 3D 平面服务（路由挂载见 ``mount``，须在 app 装配期完成）。

    显式依赖注入：``database``（会话工厂所有者）与可选的 ``global_log`` 由调用方传入，
    不隐式读取 ``app.state``，便于在装配顺序调整时立刻暴露缺失依赖。

    调用点须在 ``database`` / ``app.state.license_service`` /
    ``app.state.settings`` 就绪之后、且 homeos 既有 HA 读模型（``StateStore``）已建立之后。
    """
    app.state.settings = settings
    if database is None:
        database = getattr(app.state, "database", None)
    if database is None:
        raise RuntimeError("studio3d_plane.install 缺少 database 依赖")
    # 全局日志：3D 的数据面与页面守卫、/api/v1/logs 都依赖它。
    app.state.global_log = global_log or GlobalLogStore(settings.data_dir)
    # 数据面目录（对齐 homeos-3d ``main.py`` 的 lifespan 建目录；缺目录会让素材/导出接口报错）。
    for directory in (
        settings.data_dir,
        settings.user_assets_dir,
        settings.user_assets_dir / "materials",
        settings.user_assets_dir / "material-themes",
        settings.studio3d_dir,
        settings.studio3d_exports_dir,
        settings.effect_variants_dir,
        settings.studio3d_models_dir,
        settings.display_images_cache_dir,
    ):
        try:
            directory.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            app.state.global_log.append("warning", "系统后台", "系统", f"目录创建失败：{directory}（{exc}）")
    # 素材目录：内置素材 / 用户上传 / Studio 导出 / 特效变体。
    app.state.asset_catalog = AssetCatalog(
        settings.built_in_assets_dir,
        settings.user_assets_dir,
        settings.studio3d_exports_dir,
        settings.effect_variants_dir,
        settings.fonts_dir,
    )
    # 材质纹理库 + 材质主题库：文件型存储（目录 + 一把写锁），不进数据库。
    # 内置材质直接读前端产物里的 `catalog.json`，所以 store 需要 frontend_dir。
    app.state.material_store = MaterialStore(settings.user_assets_dir / "materials", settings.frontend_dir)
    app.state.material_themes = MaterialThemeStore(
        settings.user_assets_dir / "material-themes", app.state.material_store
    )
    for label, recover in (
        ("材质库", app.state.material_store.recover),
        ("材质主题", app.state.material_themes.recover),
    ):
        stats = await asyncio.to_thread(recover)
        if any(stats.values()):
            app.state.global_log.append(
                "warning",
                "3D户型图编辑器",
                "配置",
                f"{label}已自愈：清理临时 {stats.get('temporary', 0)} 个，"
                f"丢弃异常 {stats.get('incomplete', 0) + stats.get('invalid', 0)} 个。",
            )
    # 装饰模型库（「自定义」）：目录 + JSON 索引 + 一把写锁。    # 启动自愈：清临时文件、摘掉「索引有但文件丢了」的条目、补登记「文件有但索引没记」的。
    app.state.studio_models = ModelLibrary(settings.studio3d_models_dir)
    # 目录扫描 + JSON 索引对账是**同步**文件 IO：模型多时（数百个 GLB）要几十到几百毫秒。
    # 这是启动路径上的事件循环，直接跑会把所有并发请求（含 /health）一起卡住。
    recovery = await asyncio.to_thread(app.state.studio_models.recover)
    if any(recovery.values()):
        app.state.global_log.append(
            "warning",
            "3D户型图编辑器",
            "配置",
            "装饰模型库已自愈："
            f"清理临时文件 {recovery['temporary']} 个，"
            f"摘除缺失条目 {recovery['missing']} 条，"
            f"补登记文件 {recovery['orphan']} 个。",
        )
    # 按显示尺寸派生的图片缓存：纯派生数据，不进备份，可随时清空重算。
    app.state.display_images = DisplayImageCache(settings.display_images_cache_dir)
    # 单用户注册下「是否已注册」直接查 ``users`` 表，无需外置文件。
    # 3D 登录限流器（配对码 / 授权激活等端点使用）。
    # 登录桶开启指数退避：反复被封的键从 600s 起翻倍，避免「每天试几次」的慢速爆破。
    app.state.login_limiter = LoginAttemptLimiter(escalate=True)
    #: 跨 IP 聚合的账号桶：阈值比 IP 桶宽得多（20 次 / 10 分钟），
    #: 既能让分布式爆破唯一管理员口令的成本变高，又不会 5 次失败就锁死全家唯一账号。
    app.state.login_account_limiter = LoginAttemptLimiter(
        max_failures=20, window_seconds=600, block_seconds=600, escalate=True
    )

    # HA 平面：HAConnectorService 是唯一连接与 StateHub 事实源；3D 读 ``app.state.studio_ha``。
    studio_ha = StudioHAConnectorService(settings, database, event_log=app.state.global_log)
    app.state.studio_ha = studio_ha
    app.state.state_hub = studio_ha.state_hub
    studio_ha.start()


async def shutdown(app: FastAPI) -> None:
    """停掉 3D 平面服务（幂等）。"""
    connector = getattr(app.state, "studio_ha", None)
    if connector is not None:
        await connector.stop()


def mount(app: FastAPI, settings: Any) -> None:
    """挂载 3D 数据面路由（须在应用装配期调用，不能在 lifespan 内）。

    授权路由用 homeos 侧现成实现，不重复挂载。中控设备配对（displays 路由）
    已随配对码机制移除。路由注册已收敛到 ``bootstrap.router_registry``。
    """
    del settings  # 目前路由挂载不需要 settings，保留形参以便后续扩展。
    register_studio3d_routers(app)
