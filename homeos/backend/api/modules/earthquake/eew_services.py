from __future__ import annotations

import asyncio
import logging
import math
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from typing import Any

import httpx

from .eew_eval import (
    PlaceLocalizeDeps,
    enrich_usgs_places_with_chinese,
)
from .feeds import (
    WOLFX_CENC_EQ_LIST_URL,
    normalize_global_period,
    normalize_global_source,
    parse_ceic_speedsearch,
    parse_ceic_speedsearch_text,
    parse_cenc_wolfx_eqlist,
    parse_usgs_feature_as_eew,
    parse_usgs_geojson,
    parse_wolfx_eew_http_json,
    resolve_ceic_speedsearch_url,
    resolve_usgs_feed_url,
)
from .geo import (
    haversine_distance_km,
)
from .state import (
    format_catalog_notify_message,
    resolve_catalog_notify_level,
    should_notify_catalog_event,
)
from .types import (
    eew_catalog_cooldown_key,
)
from ..environment.weather.watch import resolve_weather_alert_channels
from ...platform.http.errors import BusinessException, ErrorCode
from ...platform.runtime.clock import now_ms_float

logger = logging.getLogger("homeos.earthquake.service")

POLL_MS = 5 * 60 * 1000
#: 目录速报首次拉取的启动延时（毫秒）
CATALOG_BOOT_DELAY_MS = 15_000
#: EEW (Wolfx/USGS) 首次轮询的启动延时（毫秒）
EEW_BOOT_DELAY_MS = 8_000
SEEN_MAX = 200
#: 目录速报的通知冷却（分钟）：与通知模块确认通报共用同一冷却键
CATALOG_NOTIFY_COOLDOWN_MIN = 10


class EarthquakeCatalogNotifyService:
    """CENC 震情目录新增事件定时通知服务。"""

    def __init__(
        self,
        earthquake_service: Any,
        global_service: Any,
        leader: Any,
        notification_service: Any,
        cooldown_service: Any,
        jobs: Any = None,
        app_config: Any = None,
    ) -> None:
        self._earthquake = earthquake_service
        self._global = global_service
        self._leader = leader
        self._notification = notification_service
        self._cooldown = cooldown_service
        self._jobs = jobs
        self._app_config = app_config
        self._task: asyncio.Task[None] | None = None
        self._stopped = False
        #: 进程内已通知 eventId 集合
        self._seen_ids: list[str] = []

    async def start(self) -> None:
        self._stopped = False
        self._task = asyncio.create_task(self._loop(), name="eew-catalog-notify")

    async def stop(self) -> None:
        self._stopped = True
        if self._task is not None and not self._task.done():
            self._task.cancel()
        if self._task is not None:
            try:
                await self._task
            except (asyncio.CancelledError, Exception):  # fmt: skip
                pass
        self._task = None

    async def _loop(self) -> None:
        try:
            await asyncio.sleep(CATALOG_BOOT_DELAY_MS / 1000)
        except asyncio.CancelledError:
            raise
        while not self._stopped:
            try:
                if self._jobs is not None:
                    await self._jobs.run(
                        "earthquake-catalog-notify",
                        {"description": "CENC 震情目录轮询通知", "intervalMs": POLL_MS},
                        self._tick,
                    )
                else:
                    await self._tick()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("CENC 震情通知轮询失败: %s", exc)
            try:
                await asyncio.sleep(POLL_MS / 1000)
            except asyncio.CancelledError:
                raise

    async def _tick(self) -> None:
        if not self._leader.is_eew_leader():
            return
        try:
            await self._check_new_cenc_events()
        except Exception as exc:
            logger.debug("CENC 震情通知轮询失败: %s", exc)

    async def _check_new_cenc_events(self) -> None:
        await self._earthquake.ensure_runtime_config()
        runtime = self._earthquake.get_runtime_config()
        home = self._earthquake.get_home_coordinates()
        home_configured = home.get("lat") is not None and home.get("lon") is not None

        feed = await self._global.get_recent_feed({"source": "cenc", "period": "day", "minMagnitude": 2, "limit": 50})
        items = [item for item in feed.get("items", []) if isinstance(item, dict)]

        ids = [str(item.get("id")) for item in items if item.get("id")]
        if not ids:
            return

        seen = await self._load_seen_ids()
        if not seen:
            await self._save_seen_ids(ids)
            logger.debug("CENC 震情通知: 已初始化 %s 条已知事件", len(ids))
            return

        if runtime.enabled and home.get("lat") is not None and home.get("lon") is not None:
            notify_opts: dict[str, Any] = {
                "mode": "aligned",
                "minMagnitude": runtime.min_magnitude,
                "maxDistanceKm": runtime.max_distance,
                "minLocalIntensity": runtime.min_local_intensity,
                "homeLat": home["lat"],
                "homeLon": home["lon"],
            }
        else:
            notify_opts = {
                "mode": "catalog_only",
                "minMagnitude": runtime.min_magnitude if runtime.enabled else 4,
                "maxDistanceKm": runtime.max_distance if runtime.enabled else None,
                "homeConfigured": home_configured,
            }

        new_ids: list[str] = []
        for item in items:
            item_id = str(item.get("id") or "")
            if not item_id or item_id in seen:
                continue
            if not should_notify_catalog_event(item, notify_opts):
                new_ids.append(item_id)
                continue

            level = resolve_catalog_notify_level(item)
            notify_opts: dict[str, Any] = {
                # 目录事件为台网正式测定结果，与实时预警标题分流
                "title": "地震速报(官方已确认)",
            }
            channels = resolve_weather_alert_channels(self._app_config)
            if channels is not None:
                notify_opts["channels"] = channels
            delivered = await self._notification.notify(
                level,
                format_catalog_notify_message(item),
                "earthquake-catalog",
                item_id,
                notify_opts,
            )

            # 目录轮询已直投：占位与确认通报共用的冷却键，避免随后 CONFIRMATION 双发
            if delivered:
                self._cooldown.set_cooldown("notify", eew_catalog_cooldown_key(item_id), CATALOG_NOTIFY_COOLDOWN_MIN)

            # 启用 EEW 时：达标目录事件同步写入本地预警，与设置阈值一致
            local_ok = True
            if notify_opts["mode"] == "aligned":
                try:
                    await self._earthquake.record_catalog_local_alert(item)
                except Exception as exc:
                    local_ok = False
                    logger.debug("目录震情写入本地预警失败: %s", exc)

            if delivered and local_ok:
                new_ids.append(item_id)

        if new_ids:
            await self._save_seen_ids([*seen, *new_ids])
            logger.info("CENC 震情通知: 发现 %s 条新事件", len(new_ids))

    # 已通知 ID 集合
    async def _load_seen_ids(self) -> set[str]:
        return set(self._seen_ids)

    async def _save_seen_ids(self, ids: Any) -> None:
        unique = list(dict.fromkeys([str(item) for item in ids if item]))
        self._seen_ids = unique[-SEEN_MAX:]


#: SC 地震局 EEW（Wolfx HTTP 镜像）
SC_EEW_URL = "https://api.wolfx.jp/sc_eew.json"
#: 中国地震台网中心 EEW（Wolfx HTTP 镜像）
CENC_EEW_URL = "https://api.wolfx.jp/cenc_eew.json"
DUAL_POLL_MS = 18_000
USGS_POLL_MS = 60_000
#: Wolfx WS 断开超过该时长才启用 USGS 兜底
WOLFX_DOWN_FOR_USGS_MS = 60_000
#: USGS 兜底每轮最多上报条数
USGS_MAX_INGEST_PER_ROUND = 3
#: USGS 已见事件 ID 上限（超出后保留最近 40 条）
USGS_SEEN_MAX = 80


#: 复用的 HTTP 客户端。
_shared: httpx.AsyncClient | None = None


def _shared_client() -> httpx.AsyncClient:
    global _shared
    if _shared is None or _shared.is_closed:
        _shared = httpx.AsyncClient(timeout=12.0, follow_redirects=True)
    return _shared


async def close_shared_client() -> None:
    """释放共享连接（随服务 stop 调用；没建过就是空操作）。"""
    global _shared
    client, _shared = _shared, None
    if client is not None and not client.is_closed:
        await client.aclose()


async def _fetch_json(url: str, timeout_ms: int = 12_000) -> Any:
    response = await _shared_client().get(url, headers={"Accept": "application/json"}, timeout=timeout_ms / 1000)
    response.raise_for_status()
    return response.json()


def poll_failure_text(error: Exception) -> str:
    """把轮询异常翻成一句能直接读的原因。

    ``str(httpx.ReadTimeout())`` 是空串 —— 直接 ``%s`` 会打出「CENC EEW 轮询失败: 」
    这种没有任何信息、看起来像程序坏了的行。这里按异常类型补一句人话，兜底用类型名，
    保证消息永远非空。
    """
    if isinstance(error, (TimeoutError, httpx.TimeoutException)):
        return "请求超时"
    if isinstance(error, httpx.ConnectError):
        return "无法连接数据源"
    if isinstance(error, httpx.HTTPStatusError):
        return f"数据源返回 HTTP {error.response.status_code}"
    text = str(error).strip()
    if text:
        return text
    return f"{type(error).__name__}（无详情）"


class EewPollService:
    """SC / CENC / USGS 主动轮询服务。"""

    def __init__(self, earthquake: Any, leader: Any, jobs: Any = None) -> None:
        self._earthquake = earthquake
        self._leader = leader
        self._jobs = jobs
        self._task: asyncio.Task[None] | None = None
        self._usgs_task: asyncio.Task[None] | None = None
        self._stopped = False
        #: 各 EEW 源最近一次入库报告的 (event_id, report_id, 震级)，用于跳过重复报告。
        self._last_eew_reports: dict[str, tuple[str, float, float] | None] = {}
        self._last_usgs_ids: list[str] = []

    # 生命周期
    async def start(self) -> None:
        self._stopped = False
        self._task = asyncio.create_task(self._dual_loop(), name="eew-dual-poll")
        self._usgs_task = asyncio.create_task(self._usgs_loop(), name="eew-usgs-poll")

    async def stop(self) -> None:
        self._stopped = True
        for task in (self._task, self._usgs_task):
            if task is not None and not task.done():
                task.cancel()
        for task in (self._task, self._usgs_task):
            if task is None:
                continue
            try:
                await task
            except (asyncio.CancelledError, Exception):  # fmt: skip
                pass
        self._task = None
        self._usgs_task = None
        # 共享连接随服务一起收掉：进程关停时不让 httpx 留下未关闭的 Socket
        await close_shared_client()

    async def _poll_loop(
        self,
        name: str,
        description: str,
        interval_ms: int,
        runner: Callable[[], Awaitable[Any]],
        error_label: str,
    ) -> None:
        """按固定间隔重复执行 ``runner``（启动延迟 → 跑一次 → 睡到下一个周期）。

        ``CancelledError`` 必须原样抛出：``stop()`` 靠取消这两个任务收尾，吞掉会让进程
        关停时卡在 ``await task`` 上。注入 ``jobs`` 时由它记账，诊断面板才能显示轮询节奏。
        """
        try:
            await asyncio.sleep(EEW_BOOT_DELAY_MS / 1000)
        except asyncio.CancelledError:
            raise
        while not self._stopped:
            try:
                await self._run_job(name, description, interval_ms, runner)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("%s任务异常: %s", error_label, exc)
            try:
                await asyncio.sleep(interval_ms / 1000)
            except asyncio.CancelledError:
                raise

    async def _dual_loop(self) -> None:
        await self._poll_loop(
            "earthquake-eew-dual-poll",
            "SC EEW + CENC EEW 主动查询",
            DUAL_POLL_MS,
            self.poll_dual_sources,
            "EEW 双源轮询",
        )

    async def _usgs_loop(self) -> None:
        await self._poll_loop(
            "earthquake-usgs-backup-poll",
            "USGS EEW 兜底轮询",
            USGS_POLL_MS,
            self.poll_usgs_backup,
            "USGS 兜底轮询",
        )

    async def _run_job(
        self, name: str, description: str, interval_ms: int, runner: Callable[[], Awaitable[Any]]
    ) -> Any:
        if self._jobs is None:
            return await runner()
        return await self._jobs.run(name, {"description": description, "intervalMs": interval_ms}, runner)

    async def poll_now(self) -> None:
        """状态面板刷新时立即拉一次（仅 Leader 且启用时真正请求）。"""
        await self.poll_dual_sources()
        await self.poll_usgs_backup()

    # 轮询实现
    async def poll_dual_sources(self) -> None:
        if not self._leader.is_eew_leader():
            return
        await self._earthquake.ensure_runtime_config()
        if not self._earthquake.get_runtime_config().enabled:
            return
        # 无家庭坐标时预警全 skip，继续轮询只会把诊断刷成「源活跃」的假象。
        if not self._earthquake.has_home_coordinates():
            return
        await asyncio.gather(
            self._poll_eew_source(SC_EEW_URL, "sc_eew", "四川局"),
            self._poll_eew_source(CENC_EEW_URL, "cenc_eew", "中国地震台网"),
        )

    async def _poll_eew_source(self, url: str, source_id: str, source_label: str) -> None:
        """拉取单个 Wolfx EEW 源并入库；两源只差 URL、来源标识与展示名。"""
        try:
            body = await _fetch_json(url)
            self._earthquake.record_source_poll(source_id, {"ok": True})
            eew = parse_wolfx_eew_http_json(body, source_id)
            if eew is None:
                return
            # 以 (event_id, report_id, 震级) 去重：同一事件的震级升级（新报告）必须放行。
            key = (eew.event_id, eew.report_id, round(float(eew.magnitude or 0.0), 1))
            if key == self._last_eew_reports.get(source_id):
                return
            self._last_eew_reports[source_id] = key
            self._earthquake.ingest_eew(eew)
        except Exception as exc:
            message = poll_failure_text(exc)
            self._earthquake.record_source_poll(source_id, {"ok": False, "error": message})
            logger.warning("%s EEW 数据拉取失败：%s（每 18 秒自动重试）", source_label, message)

    def _can_poll_usgs_backup(self) -> bool:
        if not self._leader.is_eew_leader():
            return False
        if not self._earthquake.get_runtime_config().enabled:
            return False
        if not self._earthquake.has_home_coordinates():
            return False
        return self._earthquake.should_use_usgs_backup(WOLFX_DOWN_FOR_USGS_MS)

    def _ingest_usgs_features(self, features: list[Any]) -> None:
        seen = set(self._last_usgs_ids)
        ingested = 0
        for feature in features[:15]:
            eew = parse_usgs_feature_as_eew(feature)
            if eew is None or eew.event_id in seen:
                continue
            seen.add(eew.event_id)
            self._last_usgs_ids.append(eew.event_id)
            self._earthquake.ingest_eew(eew)
            ingested += 1
            if ingested >= USGS_MAX_INGEST_PER_ROUND:
                break
        if len(self._last_usgs_ids) > USGS_SEEN_MAX:
            self._last_usgs_ids = self._last_usgs_ids[-40:]

    async def poll_usgs_backup(self) -> None:
        await self._earthquake.ensure_runtime_config()
        if not self._can_poll_usgs_backup():
            return
        try:
            body = await _fetch_json(resolve_usgs_feed_url("hour"))
            self._earthquake.record_source_poll("usgs", {"ok": True})
            features = body.get("features") if isinstance(body, dict) else None
            if isinstance(features, list):
                self._ingest_usgs_features(features)
        except Exception as exc:
            message = poll_failure_text(exc)
            self._earthquake.record_source_poll("usgs", {"ok": False, "error": message})
            logger.warning("USGS 地震数据兜底拉取失败：%s（每分钟自动重试）", message)


#: 新鲜缓存窗口：命中则跳过外源拉取
CACHE_FRESH_SEC = 300
#: 缓存保留时长：过期后仍可作为 stale 回退
CACHE_STALE_SEC = 86_400


def _clamp(value: float, minimum: float, maximum: float) -> float:
    if not math.isfinite(value):
        return minimum
    return min(maximum, max(minimum, value))


async def _http_get_json(
    url: str,
    *,
    timeout_ms: int = 15_000,
    headers: dict[str, str] | None = None,
    params: dict[str, Any] | None = None,
) -> Any:
    client = _shared_client()
    response = await client.get(url, headers=headers or {}, params=params or {}, timeout=timeout_ms / 1000)
    response.raise_for_status()
    return response.json()


async def _place_localize_get(url: str, config: dict[str, Any]) -> dict[str, Any]:
    """适配 ``PlaceLocalizeDeps.get``：``config`` 支持 timeout(ms) / headers / params。"""
    timeout_ms = int(config.get("timeout", 4000))
    response = await _shared_client().get(
        url,
        headers=config.get("headers") or {},
        params=config.get("params") or {},
        timeout=timeout_ms / 1000,
    )
    response.raise_for_status()
    return {"data": response.json()}


class EarthquakeGlobalService:
    """全球 / 区域地震目录服务。"""

    #: 查询参数组合有限但外部输入可枚举，缓存必须有硬容量上限。
    CACHE_MAX_ENTRIES = 64

    def __init__(self, earthquake_service: Any) -> None:
        self._earthquake = earthquake_service
        #: 进程内 LRU 缓存：缓存键 → {"payload": dict, "fetchedAt": float}
        self._cache: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._logger = logger

    async def get_recent_feed(self, query: dict[str, Any] | None = None) -> dict[str, Any]:
        query = query or {}
        source = normalize_global_source(query.get("source"))
        period = normalize_global_period(query.get("period"))
        default_min = 3 if source == "cenc" else 4
        min_magnitude = _clamp(_to_number(query.get("minMagnitude"), default_min), 2, 8)
        limit_raw = _to_number(query.get("limit"), 50)
        # 复刻 JS ``Math.floor``：NaN / ±Inf 参与 clamp 时退化为下限
        floored = math.floor(limit_raw) if math.isfinite(limit_raw) else float("nan")
        limit = int(_clamp(floored, 1, 100))

        await self._earthquake.ensure_runtime_config()
        coords = self._earthquake.get_home_coordinates()
        home_coordinates = (
            {"lat": coords["lat"], "lon": coords["lon"]}
            if coords.get("lat") is not None and coords.get("lon") is not None
            else None
        )

        cache_key = f"{source}:{period}:{min_magnitude:g}:{limit}"
        fresh = await self._load_cache(cache_key, allow_stale=False)
        if fresh is not None:
            return self._with_home(fresh, home_coordinates, cached=True, stale=False)

        items: list[dict[str, Any]]
        try:
            if source == "cenc":
                items = await self._fetch_cenc_items(period, min_magnitude, limit, home_coordinates)
            else:
                items = await self._fetch_usgs_items(period, min_magnitude, limit, home_coordinates)
        except Exception as exc:
            label = "中国地震台网" if source == "cenc" else "USGS"
            self._logger.warning("%s 震情拉取失败: %s", label, exc)
            stale = await self._load_cache(cache_key, allow_stale=True)
            if stale is not None:
                self._logger.warning("%s 使用过期缓存(fetchedAt=%s)", label, stale.get("fetchedAt"))
                return self._with_home(stale, home_coordinates, cached=True, stale=True)
            raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, f"{label} 数据源暂不可用，请稍后重试") from exc

        result: dict[str, Any] = {
            "source": source,
            "period": period,
            "minMagnitude": min_magnitude,
            "fetchedAt": now_ms_float(),
            "cached": False,
            "stale": False,
            "homeCoordinates": home_coordinates,
            "items": items,
        }
        await self._save_cache(cache_key, result)
        return result

    # 数据源拉取
    async def _fetch_usgs_items(
        self,
        period: str,
        min_magnitude: float,
        limit: int,
        home_coordinates: dict[str, float] | None,
    ) -> list[dict[str, Any]]:
        url = resolve_usgs_feed_url(period, min_magnitude)
        body = await _http_get_json(url, timeout_ms=15_000, headers={"Accept": "application/json"})
        items = parse_usgs_geojson(
            body,
            {
                "minMagnitude": min_magnitude,
                "limit": limit,
                "homeLat": home_coordinates["lat"] if home_coordinates else None,
                "homeLon": home_coordinates["lon"] if home_coordinates else None,
            },
        )
        deps = PlaceLocalizeDeps(get=_place_localize_get)
        return await enrich_usgs_places_with_chinese(items, deps)

    async def _fetch_cenc_items(
        self,
        period: str,
        min_magnitude: float,
        limit: int,
        home_coordinates: dict[str, float] | None,
    ) -> list[dict[str, Any]]:
        ceic_items = await self._try_fetch_ceic_direct(period, min_magnitude, limit, home_coordinates)
        if ceic_items:
            return ceic_items

        body = await _http_get_json(WOLFX_CENC_EQ_LIST_URL, timeout_ms=15_000, headers={"Accept": "application/json"})
        items = parse_cenc_wolfx_eqlist(
            body,
            {
                "period": period,
                "minMagnitude": min_magnitude,
                "limit": limit,
                "homeLat": home_coordinates["lat"] if home_coordinates else None,
                "homeLon": home_coordinates["lon"] if home_coordinates else None,
            },
        )
        # 过滤后为空属正常（如近 24h 无 M3+），勿当成数据源故障
        if not items:
            feed_keys = [key for key in body if key != "md5"] if isinstance(body, dict) else []
            if not feed_keys:
                raise BusinessException(ErrorCode.EXTERNAL_ERROR, "CENC 返回空列表")
        return items

    async def _try_fetch_ceic_direct(
        self,
        period: str,
        min_magnitude: float,
        limit: int,
        home_coordinates: dict[str, float] | None,
    ) -> list[dict[str, Any]]:
        url = resolve_ceic_speedsearch_url(period)
        try:
            response = await _shared_client().get(
                url,
                headers={
                    "Accept": "*/*",
                    "User-Agent": "Mozilla/5.0 (compatible; HomeOS/1.0)",
                },
                timeout=10.0,
            )
            if response.status_code >= 400:
                return []
            rows = parse_ceic_speedsearch_text(str(response.text or ""))
            if not rows:
                return []
            return parse_ceic_speedsearch(
                rows,
                {
                    "period": period,
                    "minMagnitude": min_magnitude,
                    "limit": limit,
                    "homeLat": home_coordinates["lat"] if home_coordinates else None,
                    "homeLon": home_coordinates["lon"] if home_coordinates else None,
                },
            )
        except Exception as exc:
            self._logger.debug("CEIC 直连不可用,回退 Wolfx CENC: %s", exc)
            return []

    # 距离 / 缓存
    def _with_home(
        self,
        payload: dict[str, Any],
        home_coordinates: dict[str, float] | None,
        *,
        cached: bool = True,
        stale: bool = False,
    ) -> dict[str, Any]:
        return {
            "source": payload.get("source"),
            "period": payload.get("period"),
            "minMagnitude": payload.get("minMagnitude"),
            "fetchedAt": payload.get("fetchedAt"),
            "cached": cached,
            "stale": stale,
            "homeCoordinates": home_coordinates,
            "items": self._enrich_distances(list(payload.get("items") or []), home_coordinates),
        }

    def _enrich_distances(self, items: list[dict[str, Any]], home: dict[str, float] | None) -> list[dict[str, Any]]:
        if home is None:
            return [{**item, "distanceKm": None} for item in items]
        return [
            {
                **item,
                "distanceKm": math.floor(
                    haversine_distance_km(home["lat"], home["lon"], item["latitude"], item["longitude"]) + 0.5
                ),
            }
            for item in items
        ]

    async def _load_cache(self, key: str, *, allow_stale: bool) -> dict[str, Any] | None:
        entry = self._cache.get(key)
        if entry is None:
            return None
        items = entry.get("items")
        if not isinstance(items, list):
            self._cache.pop(key, None)
            return None
        fetched_at = _to_number(entry.get("fetchedAt"), 0)
        if not fetched_at:
            self._cache.pop(key, None)
            return None
        age_sec = (now_ms_float() - fetched_at) / 1000
        if age_sec < 0 or age_sec > CACHE_STALE_SEC:
            self._cache.pop(key, None)
            return None
        if not allow_stale and age_sec > CACHE_FRESH_SEC:
            return None
        self._cache.move_to_end(key)
        return {
            "source": entry.get("source"),
            "period": entry.get("period"),
            "minMagnitude": entry.get("minMagnitude"),
            "fetchedAt": fetched_at,
            "items": items,
        }

    async def _save_cache(self, key: str, result: dict[str, Any]) -> None:
        self._cache[key] = {
            "source": result.get("source"),
            "period": result.get("period"),
            "minMagnitude": result.get("minMagnitude"),
            "fetchedAt": result.get("fetchedAt"),
            "items": result.get("items"),
        }
        self._cache.move_to_end(key)
        # 有界清理：先移除过期项，再按 LRU 淘汰到容量上限以内。
        now = now_ms_float()
        stale_keys = [
            cache_key
            for cache_key, entry in self._cache.items()
            if (now - _to_number(entry.get("fetchedAt"), 0)) / 1000 > CACHE_STALE_SEC
        ]
        for cache_key in stale_keys:
            self._cache.pop(cache_key, None)
        while len(self._cache) > self.CACHE_MAX_ENTRIES:
            self._cache.popitem(last=False)


def _to_number(value: Any, fallback: float = float("nan")) -> float:
    if value is None or value == "":
        return fallback
    if isinstance(value, bool):
        return fallback
    try:
        return float(value)
    except (TypeError, ValueError):  # fmt: skip
        return fallback


class EewLeaderService:
    """EEW 主节点服务（standalone：本实例即主节点）。"""

    def __init__(self) -> None:
        self._is_leader = False
        self._mode = "standalone"
        self._on_leader: Callable[[], None] | None = None
        self._on_follower: Callable[[], None] | None = None
        self._started = False

    def set_callbacks(
        self,
        on_leader: Callable[[], None] | None = None,
        on_follower: Callable[[], None] | None = None,
    ) -> None:
        self._on_leader = on_leader
        self._on_follower = on_follower

    async def start(self) -> None:
        if self._started:
            return
        self._started = True
        self._is_leader = True
        self._mode = "standalone"
        self._notify_leader()

    async def stop(self) -> None:
        self._started = False
        self._is_leader = False

    def _notify_leader(self) -> None:
        if self._on_leader is not None:
            try:
                self._on_leader()
            except Exception as exc:
                logger.debug("EEW onLeader 回调失败: %s", exc)

    def is_eew_leader(self) -> bool:
        return self._is_leader

    def get_status(self) -> dict[str, Any]:
        return {"isLeader": self._is_leader, "mode": self._mode}
