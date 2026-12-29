"""外部 API 集成服务（对齐 ``上游 external-api.service.ts``）。

整合两类外部数据源：
 1. 天气预警（OpenWeatherMap Alerts，内存缓存 + 熔断器）与当前天气 / 预报；
 2. CalDAV 日历同步（ICS URL 拉取 + 增量 ETag + 外出状态事件）。

配置热更新：订阅 ``app.config.updated``（等价 Nest ``@OnEvent(APP_CONFIG_UPDATED)``）。
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
from collections.abc import Awaitable, Callable
from contextlib import suppress
from datetime import UTC, datetime
from typing import Any

from .calendar_sync import CalendarSyncDeps, sync_calendar_from_url
from .upstream import DEFAULT_TIMEOUT, UpstreamResponse, fetch_raw
from .weather_alerts import fetch_open_weather_alerts_with_cache
from ...settings.app_config.service import APP_CONFIG_UPDATED
from ....platform.runtime.circuit_breaker import CircuitBreaker
from ....platform.runtime.clock import iso_now_ms, now_ms_float
from ....platform.runtime.icalendar import (
    get_upcoming_away_events,
    is_away_during_calendar,
    parse_icalendar,
)

logger = logging.getLogger("homeos.system.ops.external_api")

#: 当前天气内存缓存 TTL（毫秒）
WEATHER_SNAPSHOT_TTL_MS = 30 * 60_000
#: 预报内存缓存 TTL（毫秒）
FORECAST_TTL_MS = 30 * 60_000


class ExternalApiService:
    """外部数据源聚合服务。"""

    def __init__(
        self,
        app_config: Any,
        event_bus: Any = None,
        jobs: Any = None,
        state_store: Any = None,
        *,
        http_fetch: Callable[..., Awaitable[UpstreamResponse]] | None = None,
    ) -> None:
        self._app_config = app_config
        self._event_bus = event_bus
        self._jobs = jobs
        self._state_store = state_store
        self._http_fetch = http_fetch or fetch_raw
        #: 日历同步熔断器：3 次失败开路，60s 后半开试探
        self._calendar_breaker = CircuitBreaker(
            "external-calendar", failure_threshold=3, recovery_timeout_ms=60_000
        )
        #: 天气预警熔断器：3 次失败开路，120s 后半开试探
        self._weather_breaker = CircuitBreaker(
            "external-weather", failure_threshold=3, recovery_timeout_ms=120_000
        )
        self._calendar_events: list[dict[str, Any]] = []
        self._calendar_cache_meta: dict[str, str] = {}
        self._calendar_sync_task: asyncio.Task[None] | None = None
        self._calendar_sync_stopped = False
        self._last_away_state = False
        self._calendar_sync_extra: dict[str, Any] = {}
        self._weather_alerts: list[dict[str, Any]] = []
        self._last_alert_check = 0.0
        self._weather_snapshot: dict[str, Any] | None = None
        self._forecast_cache: dict[int, dict[str, Any]] = {}
    # 生命周期
    def start(self) -> None:
        """模块初始化：启动日历同步并订阅配置热更新。"""
        self.bind_config_events()
        self._schedule_calendar_sync()

    async def stop(self) -> None:
        """模块销毁：清理定时任务（取消并等待收尾，不无限等待不协作任务）。"""
        self._calendar_sync_stopped = True
        task = self._calendar_sync_task
        if task is not None and not task.done():
            task.cancel()
            with suppress(asyncio.TimeoutError):
                await asyncio.wait({task}, timeout=2)
        self._calendar_sync_task = None

    def bind_config_events(self) -> None:
        """订阅配置变更事件（external → 重启日历定时器）。"""
        if self._event_bus is None:
            return
        try:
            self._event_bus.on(APP_CONFIG_UPDATED, self.on_config_updated)
        except Exception as exc:
            logger.debug("订阅配置变更失败: %s", exc)

    def on_config_updated(self, keys: Any = None) -> None:
        """配置变更回调（对齐 Nest ``@OnEvent(APP_CONFIG_UPDATED)``）。"""
        changed = [str(key) for key in (keys or [])]
        if "external" in changed:
            self._schedule_calendar_sync()

    # 配置读取
    def _section(self, name: str) -> dict[str, Any]:
        value = self._app_config.get(name)
        return value if isinstance(value, dict) else {}

    async def _upstream(
        self,
        url: str,
        *,
        method: str = "GET",
        params: dict[str, Any] | None = None,
        headers: dict[str, Any] | None = None,
        json_body: Any = None,
        timeout: float = DEFAULT_TIMEOUT,
        follow_redirects: bool = False,
    ) -> UpstreamResponse:
        """统一出口：经注入的 ``http_fetch``（默认 httpx）请求上游。"""
        request_headers = dict(headers or {})
        content: bytes | None = None
        if json_body is not None:
            content = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
            request_headers.setdefault("Content-Type", "application/json")
        return await self._http_fetch(
            url,
            method=method,
            params=params,
            headers=request_headers,
            content=content,
            timeout=timeout,
            follow_redirects=follow_redirects,
        )

    @property
    def external_cfg(self) -> dict[str, Any]:
        return self._section("external")

    def _home_timezone(self) -> str | None:
        getter = getattr(self._app_config, "get_home_timezone", None)
        if not callable(getter):
            return None
        try:
            timezone_value = getter()
        except Exception:
            logger.debug("_home_timezone 忽略异常", exc_info=True)
            return None
        # 上游可能返回任意值（如 None/数字）：只有非空字符串才是合法时区名。
        return timezone_value if isinstance(timezone_value, str) and timezone_value else None

    # 日历同步
    def _schedule_calendar_sync(self) -> None:
        self._calendar_sync_stopped = False
        if self._calendar_sync_task is not None and not self._calendar_sync_task.done():
            self._calendar_sync_task.cancel()
        try:
            self._calendar_sync_task = asyncio.create_task(self._calendar_sync_loop())
        except RuntimeError as exc:
            logger.debug("日历同步定时器未启动: %s", exc)

    async def _calendar_sync_loop(self) -> None:
        """立即同步一次，之后按自适应间隔循环（临近外出/外出中 → 短轮询）。"""
        await asyncio.sleep(1)
        while not self._calendar_sync_stopped:
            delay_ms = self.next_calendar_delay_ms()
            try:
                await self._run_job(
                    "calendar-sync",
                    "外部日历周期同步",
                    delay_ms,
                    self.sync_calendar_from_config,
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("日历同步任务异常: %s", exc)
            try:
                await asyncio.sleep(max(1.0, delay_ms / 1000))
            except asyncio.CancelledError:
                raise

    async def _run_job(
        self, name: str, description: str, interval_ms: float, runner: Callable[[], Awaitable[Any]]
    ) -> Any:
        """经 ``JobRegistryService`` 记录一次周期任务（对齐 ``jobs.run``）。"""
        if self._jobs is None:
            return await runner()
        try:
            return await self._jobs.run(
                name, {"description": description, "intervalMs": interval_ms}, runner
            )
        except TypeError:
            # 兼容仅接受 (name, runner) 的注册表实现
            return await self._jobs.run(name, runner)

    def next_calendar_delay_ms(self) -> float:
        """下次日历同步延迟：外出中或 30 分钟内将外出 → 短轮询，否则常规间隔。"""
        cfg = self.external_cfg
        normal_ms = max(1, int(cfg.get("calendarSyncMin") or 60)) * 60_000
        short_ms = max(1, int(cfg.get("calendarSyncShortMin") or 5)) * 60_000
        if is_away_during_calendar(self._calendar_events):
            return float(short_ms)
        if get_upcoming_away_events(self._calendar_events, 0.5):
            return float(short_ms)
        return float(normal_ms)

    async def sync_calendar_from_config(self) -> dict[str, Any]:
        """从配置的 ``calendarUrl`` 同步日历（增量 + 自适应短轮询）。"""
        url = self.external_cfg.get("calendarUrl")
        incremental = self.external_cfg.get("calendarIncrementalEnabled") is not False
        result = await sync_calendar_from_url(
            url if isinstance(url, str) else None,
            CalendarSyncDeps(
                fetch_ics=lambda calendar_url: self._fetch_ics(calendar_url, incremental),
                parse_icalendar=parse_icalendar,
                on_away_changed=self._on_away_changed,
                get_last_away_state=lambda: self._last_away_state,
                set_last_away_state=self._set_last_away_state,
                get_last_events=lambda: self._calendar_events,
                set_last_events=self._set_last_events,
                extra=self._calendar_sync_extra,
            ),
        )
        if result.get("events"):
            self._calendar_events = result["events"]
        if not result.get("synced") and result.get("error"):
            logger.warning("日历同步失败: %s", result["error"])
        elif result.get("notModified"):
            logger.debug("日历同步:服务端 304 未变更,复用上次解析结果")
        return result

    async def _fetch_ics(self, calendar_url: str, incremental: bool) -> str | None:
        """经熔断器拉取 ICS（304 返回 ``None`` 表示复用上次解析结果）。"""

        async def _do_fetch() -> UpstreamResponse:
            headers: dict[str, str] = {}
            if incremental:
                if self._calendar_cache_meta.get("etag"):
                    headers["If-None-Match"] = self._calendar_cache_meta["etag"]
                if self._calendar_cache_meta.get("lastModified"):
                    headers["If-Modified-Since"] = self._calendar_cache_meta["lastModified"]
            return await self._http_fetch(
                calendar_url, headers=headers, timeout=15.0, follow_redirects=False
            )

        response = await self._calendar_breaker.fire(_do_fetch)
        if response.status == 304:
            return None
        etag = response.header("etag")
        last_modified = response.header("last-modified")
        if etag:
            self._calendar_cache_meta["etag"] = etag
        if last_modified:
            self._calendar_cache_meta["lastModified"] = last_modified
        return response.text()

    def _set_last_events(self, events: list[dict[str, Any]]) -> None:
        self._calendar_events = events

    def _set_last_away_state(self, away: bool) -> None:
        self._last_away_state = away

    def _on_away_changed(self, away: bool, away_events: list[dict[str, Any]]) -> None:
        """外出状态切换时通知上层（安防 / 自动化引擎可订阅）。"""
        if self._event_bus is None:
            return
        try:
            self._event_bus.emit_soon("calendar.awayChanged", {"away": away, "events": away_events})
        except Exception as exc:
            logger.debug("广播外出状态失败: %s", exc)

    def get_calendar_events(self) -> dict[str, Any]:
        """日历事件列表 + 当前是否外出 + 即将到来的外出事件。"""
        return {
            "events": self._calendar_events,
            "awayNow": is_away_during_calendar(self._calendar_events),
            "upcomingAway": get_upcoming_away_events(self._calendar_events),
        }

    def get_calendar_summary(self) -> dict[str, Any]:
        """日历摘要：当前是否外出 + 即将到来的外出事件（最多 3 条）。"""
        data = self.get_calendar_events()
        return {
            "away_now": data["awayNow"],
            "upcoming_away": data["upcomingAway"][:3],
            "total_events": len(data["events"]),
        }

    # 天气预警 / 当前天气 / 预报
    def _alert_refresh_ms(self) -> float:
        try:
            value = float(self.external_cfg.get("weatherAlertRefreshMs") or 0)
        except (TypeError, ValueError):
            value = 0.0
        return value or 30 * 60_000

    async def fetch_open_weather_alerts(
        self, lat: float, lon: float, api_key: str
    ) -> dict[str, Any]:
        """拉取 OpenWeather 天气预警（内存缓存 + 熔断器 + 失败降级）。"""

        async def _fetch_one_call(fetch_lat: float, fetch_lon: float, key: str) -> dict[str, Any]:
            async def _do_fetch() -> UpstreamResponse:
                return await self._upstream(
                    "https://api.openweathermap.org/data/3.0/onecall",
                    params={
                        "lat": fetch_lat,
                        "lon": fetch_lon,
                        "appid": key,
                        "exclude": "minutely,hourly,daily",
                        "lang": "zh_cn",
                    },
                    timeout=10.0,
                )

            response = await self._weather_breaker.fire(_do_fetch)
            data = response.json()
            return data if isinstance(data, dict) else {}

        return await fetch_open_weather_alerts_with_cache(
            lat,
            lon,
            api_key,
            fetch_one_call=_fetch_one_call,
            get_cached_alerts=lambda: self._weather_alerts,
            set_cached_alerts=self._set_weather_alerts,
            get_last_alert_check=lambda: self._last_alert_check,
            set_last_alert_check=self._set_last_alert_check,
            alert_refresh_ms=self._alert_refresh_ms,
            on_fetch_error=lambda err: logger.warning("天气预警获取失败: %s", err),
        )

    def _set_weather_alerts(self, alerts: list[dict[str, Any]]) -> None:
        self._weather_alerts = alerts

    def _set_last_alert_check(self, timestamp: float) -> None:
        self._last_alert_check = timestamp

    def get_cached_alerts(self) -> list[dict[str, Any]]:
        """返回内存中缓存的天气预警列表（不触发 HTTP）。"""
        return self._weather_alerts

    async def get_current_weather(self) -> dict[str, Any]:
        """当前室外天气（OpenWeather → HA weather 实体降级链）。"""
        cfg = self.external_cfg
        api_key = str(cfg.get("openWeatherApiKey") or "").strip()
        if not api_key:
            return self._get_ha_fallback_weather()
        now = now_ms_float()
        if self._weather_snapshot and now - self._weather_snapshot["fetchedAt"] < WEATHER_SNAPSHOT_TTL_MS:
            return {
                "source": "openweather",
                **self._weather_snapshot,
                "fetchedAt": datetime.fromtimestamp(
                    self._weather_snapshot["fetchedAt"] / 1000, tz=UTC
                )
                .isoformat(timespec="milliseconds")
                .replace("+00:00", "Z"),
            }
        try:

            async def _do_fetch() -> UpstreamResponse:
                return await self._upstream(
                    "https://api.openweathermap.org/data/2.5/weather",
                    params={
                        "lat": cfg.get("weatherLat"),
                        "lon": cfg.get("weatherLon"),
                        "appid": api_key,
                        "units": "metric",
                        "lang": "zh_cn",
                    },
                    timeout=10.0,
                )

            response = await self._weather_breaker.fire(_do_fetch)
            data = response.json()
            data = data if isinstance(data, dict) else {}
            main_source = data.get("main")
            main: dict[str, Any] = main_source if isinstance(main_source, dict) else {}
            temp_source = main.get("temp")
            temperature = temp_source if isinstance(temp_source, (int, float)) else None
            weather_source = data.get("weather")
            weather_list = weather_source if isinstance(weather_source, list) else []
            first = weather_list[0] if weather_list and isinstance(weather_list[0], dict) else {}
            condition = str(first.get("description") or "")
            if temperature is None:
                # OpenWeather 返回但缺温度：降级到 HA 实体
                return self._get_ha_fallback_weather()
            self._weather_snapshot = {
                "temperature": temperature,
                "condition": condition,
                "fetchedAt": now,
            }
            return {
                "source": "openweather",
                "temperature": temperature,
                "condition": condition,
                "fetchedAt": iso_now_ms(),
            }
        except Exception as err:
            logger.debug("当前天气获取失败,降级 HA 实体: %s", err)
            return self._get_ha_fallback_weather()

    async def fetch_forecast(self, cnt: int | None = None) -> dict[str, Any]:
        """拉取 OpenWeather ``/data/2.5/forecast``（熔断器 + 30 分钟内存缓存）。"""
        cfg = self.external_cfg
        api_key = str(cfg.get("openWeatherApiKey") or "").strip()
        if not api_key:
            return {"list": [], "cached": False}
        size = min(40, max(1, int(cnt if cnt is not None else 8)))
        now = now_ms_float()
        hit = self._forecast_cache.get(size)
        if hit and now - hit["fetchedAt"] < FORECAST_TTL_MS:
            return {"list": hit["list"], "cached": True}
        try:

            async def _do_fetch() -> UpstreamResponse:
                return await self._upstream(
                    "https://api.openweathermap.org/data/2.5/forecast",
                    params={
                        "lat": cfg.get("weatherLat"),
                        "lon": cfg.get("weatherLon"),
                        "appid": api_key,
                        "units": "metric",
                        "cnt": size,
                    },
                    timeout=10.0,
                )

            response = await self._weather_breaker.fire(_do_fetch)
            data = response.json()
            data = data if isinstance(data, dict) else {}
            raw_list = data.get("list")
            forecast_list = raw_list if isinstance(raw_list, list) else []
            self._forecast_cache[size] = {"fetchedAt": now, "list": forecast_list}
            return {"list": forecast_list, "cached": False}
        except Exception as err:
            logger.debug("OpenWeather 预报获取失败: %s", err)
            if hit:
                return {"list": hit["list"], "cached": True}
            return {"list": [], "cached": False}

    def _resolve_ha_weather_entity_id(self) -> str | None:
        """HA weather 备用源实体（配置优先，其次自动识别 weather 域）。"""
        if self._state_store is None:
            return None
        configured = str(self.external_cfg.get("weatherFallbackEntityId") or "").strip()
        if configured and self._state_store.get(configured):
            return configured
        for entity in self._state_store.get_all():
            if str(entity.get("entity_id") or "").startswith("weather."):
                return str(entity["entity_id"])
        return None

    def _get_ha_fallback_weather(self) -> dict[str, Any]:
        """从 HA weather 实体读取当前天气（无外部依赖兜底）。"""
        entity_id = self._resolve_ha_weather_entity_id()
        if not entity_id or self._state_store is None:
            return {"source": None, "temperature": None, "condition": "", "fetchedAt": ""}
        entity = self._state_store.get(entity_id) or {}
        attributes_source = entity.get("attributes")
        attributes: dict[str, Any] = attributes_source if isinstance(attributes_source, dict) else {}
        try:
            temperature = float(str(entity.get("state") if entity.get("state") is not None else ""))
        except (TypeError, ValueError):
            temperature = float("nan")
        return {
            "source": "ha",
            "entityId": entity_id,
            "temperature": temperature if not math.isnan(temperature) else None,
            "condition": str(attributes.get("condition") or ""),
            "fetchedAt": iso_now_ms(),
        }

    # 委托工具（保持 Nest 服务同日历工具方法）
    def parse_icalendar(self, ics_content: str) -> list[dict[str, Any]]:
        return parse_icalendar(ics_content)

    def is_away_during_calendar(self, events: list[dict[str, Any]]) -> bool:
        return is_away_during_calendar(events)

    def get_upcoming_away_events(
        self, events: list[dict[str, Any]], within_hours: float = 2
    ) -> list[dict[str, Any]]:
        return get_upcoming_away_events(events, within_hours)


__all__ = [
    "ExternalApiService",
]
