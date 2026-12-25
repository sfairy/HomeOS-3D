"""天气预警后台监听（对齐 ``weather/weather-watch.service.ts``）。

启动延迟后按配置间隔轮询 OpenWeather 预警（复用 ``ExternalApiService``）：

- 已通知预警「级别 + 类型 + 生效时间」进程内去重（cap 200）；
- 新预警按等级阈值（默认 ≥ 橙色）经 ``NotificationService`` 推送；
- 广播 ``weather.alert`` 领域事件供天气联动服务消费。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from .external_config import external_config
from ....platform.runtime.task_control import cancel_task

logger = logging.getLogger("homeos.weather.watch")

#: 事件名（对齐 ``HOMEOS_EVENTS.WEATHER_ALERT``）
WEATHER_ALERT_EVENT = "weather.alert"

#: 启动延迟（对齐 ``BOOT_DELAY_MS``）
BOOT_DELAY_MS = 20_000
#: 已通知预警 key 集合容量上限
SEEN_MAX = 200

#: 预警等级优先级
LEVEL_PRIORITY: dict[str, int] = {"yellow": 1, "orange": 2, "red": 3}
#: 预警等级 → 通知级别
ALERT_LEVEL_TO_NOTIFY: dict[str, str] = {"yellow": "info", "orange": "warn", "red": "danger"}
#: 与安防告警同一套可外发渠道；``socket`` 由 ``in_app`` 派生。
_WEATHER_ALERT_CHANNELS = ("in_app", "email", "webpush", "wecom")


def resolve_weather_alert_channels(app_config: Any, external_cfg: dict[str, Any] | None = None) -> list[str] | None:
    """天气/目录类通知跟随已配置告警渠道。

    返回 ``None`` 表示走通知中心默认通道（出厂 ``alertChannels=["in_app"]`` 且用户未显式改过）。
    """
    cfg = external_cfg if isinstance(external_cfg, dict) else {}
    raw = cfg.get("alertChannels")
    security: dict[str, Any] = {}
    try:
        loaded = app_config.get("security") if app_config is not None else {}
        security = loaded if isinstance(loaded, dict) else {}
    except Exception:
        security = {}
    external_explicit = isinstance(raw, list) and bool(raw)
    if not external_explicit:
        raw = security.get("alertChannels")
    if not isinstance(raw, list) or not raw:
        return None
    forced: list[str] = []
    for channel in raw:
        name = str(channel).strip()
        if name in _WEATHER_ALERT_CHANNELS and name not in forced:
            forced.append(name)
    if not forced:
        return None
    if not external_explicit and security.get("alertChannelsExplicit") is not True and forced == ["in_app"]:
        return None
    if "in_app" in forced:
        forced.append("socket")
    return forced


def alert_dedup_key(alert: dict[str, Any]) -> str:
    """预警去重键：级别 + 类型/标题 + 生效起始时间（去除空白，截断 120 字符）。"""
    import re

    base = f"{alert.get('level')}:{alert.get('type') or alert.get('title')}:{alert.get('effectiveFrom') or ''}"
    return re.sub(r"\s+", "", base)[:120]


class WeatherWatchService:
    """天气预警轮询监听服务。"""

    def __init__(
        self,
        *,
        external_api: Any,
        notification: Any,
        jobs: Any,
        app_config: Any,
        event_bus: Any,
    ) -> None:
        self._external_api = external_api
        self._notification = notification
        self._jobs = jobs
        self._app_config = app_config
        self._event_bus = event_bus
        self._stop = False
        self._task: asyncio.Task[Any] | None = None
        #: 已通知预警去重集合（进程内，避免每轮轮询把同一条预警重复推送并重复触发天气联动：空调/关窗等）。
        self._memory_seen: list[str] = []

    # 生命周期
    def _external_cfg(self) -> dict[str, Any]:
        return external_config(self._app_config)

    def poll_ms(self) -> int:
        """轮询间隔（毫秒），下限 60s 防止误配置过频请求 OpenWeather。"""
        try:
            configured = int(self._external_cfg().get("weatherAlertRefreshMs") or 0)
        except (TypeError, ValueError):
            configured = 0
        return max(60_000, configured or 30 * 60_000)

    async def start(self) -> None:
        self._stop = False
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        self._stop = True
        await cancel_task(self._task)
        self._task = None

    async def _loop(self) -> None:
        # 启动延迟：避开应用启动高峰
        try:
            await asyncio.sleep(BOOT_DELAY_MS / 1000)
        except asyncio.CancelledError:
            return
        if self._stop:
            return
        await self._tick()
        while not self._stop:
            interval = self.poll_ms() / 1000
            try:
                await asyncio.sleep(interval)
            except asyncio.CancelledError:
                return
            if self._stop:
                return
            try:
                await self._jobs.run(
                    "weather-watch",
                    {"description": "天气预警轮询监听", "intervalMs": self.poll_ms()},
                    self._tick,
                )
            except Exception as exc:
                logger.debug("天气预警轮询任务调度失败: %s", exc)

    async def _tick(self) -> None:
        try:
            await self.check_new_alerts()
        except Exception as exc:
            logger.debug("天气预警轮询失败: %s", exc)

    # 核心
    async def check_new_alerts(self) -> None:
        """拉取 → 去重 → 阈值过滤 → 通知 + 广播 ``weather.alert``。"""
        cfg = self._external_cfg()
        if cfg.get("weatherAlertEnabled") is False:
            return
        lat = cfg.get("weatherLat")
        lon = cfg.get("weatherLon")
        api_key = cfg.get("openWeatherApiKey")
        # 0 是合法坐标（赤道 / 本初子午线），不能当「未配置」。
        if lat is None or lon is None or lat == "" or lon == "" or not api_key:
            return

        result = await self._external_api.fetch_open_weather_alerts(lat, lon, api_key)
        alerts = result.get("alerts") if isinstance(result, dict) else None
        alerts = alerts if isinstance(alerts, list) else []
        if not alerts:
            return

        seen = await self.load_seen_ids()
        threshold_priority = LEVEL_PRIORITY.get(
            str(cfg.get("weatherAlertNotifyLevel") or ""), LEVEL_PRIORITY["orange"]
        )

        new_keys: list[str] = []
        channels = resolve_weather_alert_channels(self._app_config, cfg)
        notify_opts: dict[str, Any] = {}
        if channels is not None:
            notify_opts["channels"] = channels
        for alert in alerts:
            key = alert_dedup_key(alert)
            if key in seen:
                # 通知已经成功过，但红色联动可能上一轮失败：预警仍在生效时再广播一次，由联动侧冷却决定是否重试。
                await self._emit_alert(alert)
                continue

            priority = LEVEL_PRIORITY.get(str(alert.get("level") or ""), LEVEL_PRIORITY["yellow"])
            if priority < threshold_priority:
                new_keys.append(key)
                continue

            description = alert.get("description")
            message = f"{alert.get('title')}{f'：{description}' if description else ''}"
            delivered = await self._notification.notify(
                ALERT_LEVEL_TO_NOTIFY.get(str(alert.get("level") or ""), "warn"),
                message,
                "weather-alert",
                None,
                # 去重键走 ``idempotencyKey``，不是 ``entityId``：天气预警不属于任何实体，把键塞进 entityId 会让通知行带一个不存在的实体（受限账号看不到、界面上显示不可解析的实体标签），而且 24h 幂等完全失效 —— 内存去重集合一重启就没了，同一条仍在生效的预警会被反复推送。
                {**notify_opts, "idempotencyKey": key},
            )
            if not delivered:
                continue
            new_keys.append(key)
            await self._emit_alert(alert)
            logger.info("天气预警推送:%s %s", alert.get("level"), alert.get("title"))

        if new_keys:
            await self.save_seen_ids([*seen, *new_keys])
            logger.info("天气预警监听:发现 %s 条新预警", len(new_keys))

    async def _emit_alert(self, alert: dict[str, Any]) -> None:
        if self._event_bus is None:
            return
        await self._event_bus.emit(WEATHER_ALERT_EVENT, {"alert": alert, "level": alert.get("level")})

    # 去重集合
    async def load_seen_ids(self) -> set[str]:
        return set(self._memory_seen)

    async def save_seen_ids(self, ids: Any) -> None:
        unique: list[str] = []
        for item in ids or []:
            if item and item not in unique:
                unique.append(item)
        self._memory_seen = unique[-SEEN_MAX:]


__all__ = [
    "ALERT_LEVEL_TO_NOTIFY",
    "BOOT_DELAY_MS",
    "LEVEL_PRIORITY",
    "SEEN_MAX",
    "WEATHER_ALERT_EVENT",
    "WeatherWatchService",
    "alert_dedup_key",
    "resolve_weather_alert_channels",
]
