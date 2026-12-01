from __future__ import annotations

import asyncio
import logging
import math
import time
from collections.abc import Awaitable, Callable
from typing import Any

import httpx

from .eew_diagnostics import EewDiagnosticsBuffer
from .eval_parts import (
    EarthquakeStatusMixin,
    PlaceLocalizeDeps,
    enrich_usgs_places_with_chinese,
    evaluate_eew_for_alert,
)
from .feeds import (
    WOLFX_CENC_EQ_LIST_URL,
    is_valid_home_coordinate,
    is_wolfx_cancelled,
    normalize_global_period,
    normalize_global_source,
    parse_ceic_speedsearch,
    parse_ceic_speedsearch_text,
    parse_cenc_wolfx_eqlist,
    parse_usgs_feature_as_eew,
    parse_usgs_geojson,
    parse_wolfx_eew_http_json,
    parse_wolfx_message,
    resolve_ceic_speedsearch_url,
    resolve_usgs_feed_url,
)
from .geo import (
    compute_s_wave_countdown,
    haversine_distance_km,
    is_eew_simulation_event_id,
    normalize_eew_countdown_lead,
)
from .state import (
    append_alert_history_prisma,
    delete_simulation_history_prisma,
    format_catalog_notify_message,
    is_simulation_alert_record,
    load_alert_history_prisma,
    parse_earthquake_layout,
    resolve_catalog_notify_level,
    should_notify_catalog_event,
)
from .threshold import evaluate_local_quake_thresholds
from .types import (
    EEW_EVENTS,
    EarthquakeAlertPayload,
    EarthquakeRuntimeConfig,
    EewDedupeState,
    EewEventFingerprint,
    EewRawMessage,
    eew_catalog_cooldown_key,
)
from .wolfx_ws import WolfxWsClient
from ..ha.config.ha_config import load_active_ha_endpoints
from ..security.layout import load_active_project_layout
from ...platform.core.http.errors import BusinessException, ErrorCode
from ...platform.core.runtime.config_events import subscribe as subscribe_config_updates

logger = logging.getLogger("homeos.earthquake.service")

# ===== catalog_notify.py =====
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
    ) -> None:
        self._earthquake = earthquake_service
        self._global = global_service
        self._leader = leader
        self._notification = notification_service
        self._cooldown = cooldown_service
        self._jobs = jobs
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
            new_ids.append(item_id)
            if not should_notify_catalog_event(item, notify_opts):
                continue

            level = resolve_catalog_notify_level(item)
            delivered = await self._notification.notify(
                level,
                format_catalog_notify_message(item),
                "earthquake-catalog",
                item_id,
                {
                    "channels": ["in_app", "socket", "webpush"],
                    # 目录事件为台网正式测定结果，与实时预警标题分流
                    "title": "地震速报(官方已确认)",
                },
            )

            # 目录轮询已直投：占位与确认通报共用的冷却键，避免随后 CONFIRMATION 双发
            if delivered:
                self._cooldown.set_cooldown("notify", eew_catalog_cooldown_key(item_id), CATALOG_NOTIFY_COOLDOWN_MIN)

            # 启用 EEW 时：达标目录事件同步写入本地预警，与设置阈值一致
            if notify_opts["mode"] == "aligned":
                try:
                    await self._earthquake.record_catalog_local_alert(item)
                except Exception as exc:
                    logger.debug("目录震情写入本地预警失败: %s", exc)

        if new_ids:
            await self._save_seen_ids([*seen, *new_ids])
            logger.info("CENC 震情通知: 发现 %s 条新事件", len(new_ids))

    # 已通知 ID 集合
    async def _load_seen_ids(self) -> set[str]:
        return set(self._seen_ids)

    async def _save_seen_ids(self, ids: Any) -> None:
        unique = list(dict.fromkeys([str(item) for item in ids if item]))
        self._seen_ids = unique[-SEEN_MAX:]


# ===== eew_poll.py =====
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


#: 复用的 HTTP 客户端。每轮都新建 AsyncClient 等于每 18 秒重新握手 TLS，连接池完全用不上
#: （两个 EEW 源 + USGS 兜底每分钟要建好几条新连接）。懒加载：不在模块导入时绑定事件循环，
#: 单测 / 多事件循环场景也不会踩到「client 属于另一个 loop」。
_shared: httpx.AsyncClient | None = None


def _shared_client() -> httpx.AsyncClient:
    global _shared
    if _shared is None or _shared.is_closed:
        _shared = httpx.AsyncClient(timeout=12.0)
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
        self._last_sc_report: tuple[str, float, float] | None = None
        self._last_cenc_report: tuple[str, float, float] | None = None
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

    async def _dual_loop(self) -> None:
        try:
            await asyncio.sleep(EEW_BOOT_DELAY_MS / 1000)
        except asyncio.CancelledError:
            raise
        while not self._stopped:
            try:
                await self._run_job(
                    "earthquake-eew-dual-poll",
                    "SC EEW + CENC EEW 主动查询",
                    DUAL_POLL_MS,
                    self.poll_dual_sources,
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("EEW 双源轮询任务异常: %s", exc)
            try:
                await asyncio.sleep(DUAL_POLL_MS / 1000)
            except asyncio.CancelledError:
                raise

    async def _usgs_loop(self) -> None:
        try:
            await asyncio.sleep(EEW_BOOT_DELAY_MS / 1000)
        except asyncio.CancelledError:
            raise
        while not self._stopped:
            try:
                await self._run_job(
                    "earthquake-usgs-backup-poll",
                    "USGS EEW 兜底轮询",
                    USGS_POLL_MS,
                    self.poll_usgs_backup,
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("USGS 兜底轮询任务异常: %s", exc)
            try:
                await asyncio.sleep(USGS_POLL_MS / 1000)
            except asyncio.CancelledError:
                raise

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
        await asyncio.gather(self._poll_sc_eew(), self._poll_cenc_eew())

    async def _poll_sc_eew(self) -> None:
        try:
            body = await _fetch_json(SC_EEW_URL)
            self._earthquake.record_source_poll("sc_eew", {"ok": True})
            eew = parse_wolfx_eew_http_json(body, "sc_eew")
            if eew is None:
                return
            # 以 (event_id, report_id, 震级) 去重：同一事件的震级升级（新报告）必须放行。
            key = (eew.event_id, eew.report_id, round(float(eew.magnitude or 0.0), 1))
            if key == self._last_sc_report:
                return
            self._last_sc_report = key
            self._earthquake.ingest_eew(eew)
        except Exception as exc:
            message = poll_failure_text(exc)
            self._earthquake.record_source_poll("sc_eew", {"ok": False, "error": message})
            logger.warning("四川局 EEW 数据拉取失败：%s（每 18 秒自动重试）", message)

    async def _poll_cenc_eew(self) -> None:
        try:
            body = await _fetch_json(CENC_EEW_URL)
            self._earthquake.record_source_poll("cenc_eew", {"ok": True})
            eew = parse_wolfx_eew_http_json(body, "cenc_eew")
            if eew is None:
                return
            # 以 (event_id, report_id, 震级) 去重：同一事件的震级升级（新报告）必须放行。
            key = (eew.event_id, eew.report_id, round(float(eew.magnitude or 0.0), 1))
            if key == self._last_cenc_report:
                return
            self._last_cenc_report = key
            self._earthquake.ingest_eew(eew)
        except Exception as exc:
            message = poll_failure_text(exc)
            self._earthquake.record_source_poll("cenc_eew", {"ok": False, "error": message})
            logger.warning("中国地震台网 EEW 数据拉取失败：%s（每 18 秒自动重试）", message)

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


# ===== global_service.py =====
#: 新鲜缓存窗口：命中则跳过外源拉取
CACHE_FRESH_SEC = 300
#: 缓存保留时长：过期后仍可作为 stale 回退
CACHE_STALE_SEC = 86_400


def _now_ms() -> float:
    return time.time() * 1000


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
    async with httpx.AsyncClient(timeout=timeout_ms / 1000, follow_redirects=True) as client:
        response = await client.get(url, headers=headers or {}, params=params or {})
        response.raise_for_status()
        return response.json()


async def _place_localize_get(url: str, config: dict[str, Any]) -> dict[str, Any]:
    """适配 ``PlaceLocalizeDeps.get``：``config`` 支持 timeout(ms) / headers / params。"""
    timeout_ms = int(config.get("timeout", 4000))
    async with httpx.AsyncClient(timeout=timeout_ms / 1000, follow_redirects=True) as client:
        response = await client.get(url, headers=config.get("headers") or {}, params=config.get("params") or {})
        response.raise_for_status()
        return {"data": response.json()}


class EarthquakeGlobalService:
    """全球 / 区域地震目录服务。"""

    def __init__(self, earthquake_service: Any) -> None:
        self._earthquake = earthquake_service
        #: 进程内缓存：缓存键 → {"payload": dict, "fetchedAt": float}
        self._cache: dict[str, dict[str, Any]] = {}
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
            "fetchedAt": _now_ms(),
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
            async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
                response = await client.get(
                    url,
                    headers={
                        "Accept": "*/*",
                        "User-Agent": "Mozilla/5.0 (compatible; HomeOS/1.0)",
                    },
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
            return None
        fetched_at = _to_number(entry.get("fetchedAt"), 0)
        if not fetched_at:
            return None
        age_sec = (_now_ms() - fetched_at) / 1000
        if age_sec < 0:
            return None
        if not allow_stale and age_sec > CACHE_FRESH_SEC:
            return None
        if allow_stale and age_sec > CACHE_STALE_SEC:
            return None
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
        # 顺带清理过期条目，避免长跑进程缓存无界增长
        now = _now_ms()
        stale_keys = [
            cache_key
            for cache_key, entry in self._cache.items()
            if (now - _to_number(entry.get("fetchedAt"), 0)) / 1000 > CACHE_STALE_SEC
        ]
        for cache_key in stale_keys:
            self._cache.pop(cache_key, None)


def _to_number(value: Any, fallback: float = float("nan")) -> float:
    if value is None or value == "":
        return fallback
    if isinstance(value, bool):
        return fallback
    try:
        return float(value)
    except (TypeError, ValueError):  # fmt: skip
        return fallback


# ===== leader.py =====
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


# ===== service.py =====
#: 本地去重状态清除延迟（与去重窗口语义对齐）
DEDUPE_CLEAR_DELAY_MS = 120_000
LATEST_ALERT_TTL_MS = 5 * 60 * 1000
CONFIG_CACHE_MS = 5_000
#: 已关闭预警事件 id 的保留条数。id 来自外部推送且无上限，只需要记住「最近关掉的那些」
#: ——更早的预警连 payload 都过了 TTL，不可能再被展示。
DISMISSED_EVENT_IDS_MAX = 200
#: 后台补任务的在途上限：同一秒里连来几次配置变更只需补一次，堆积起来只是白烧 CPU。
SPAWN_INFLIGHT_MAX = 8
#: layout.config.updated 事件名
LAYOUT_CONFIG_UPDATED_EVENT = "layout.config.updated"


class EarthquakeService(EarthquakeStatusMixin):
    """地震预警核心服务：EEW 接入 / 去重 / 阈值评估 / 分发。"""

    def __init__(
        self,
        *,
        event_bus: Any,
        session_factory: Any,
        leader: Any,
        jobs: Any = None,
        get_ha_rest_config: Any = None,
        cipher: Any = None,
    ) -> None:
        self._bus = event_bus
        self._session_factory = session_factory
        self._leader = leader
        self._jobs = jobs
        #: 可选的 HA 端点解析回调（走主/备故障转移选择器，返回 ``{haUrl, token}``）
        self._get_ha_rest_config = get_ha_rest_config
        #: 凭证解密器：兜底路径要直接读连接记录，必须能解开密文令牌。
        self._cipher = cipher
        self._destroyed = False

        self._active_event_id = ""
        self._last_event_time = 0.0
        self._last_magnitude = 0.0
        self._dedupe_clear_handle: asyncio.TimerHandle | None = None

        self._latest_alert_payload: EarthquakeAlertPayload | None = None
        self._latest_alert_time = 0.0
        #: 已关闭（用户确认过）的预警事件 id，插入序即新旧序；超上限丢最旧的。
        self._dismissed_event_ids: dict[str, None] = {}
        #: 后台补任务的强引用集合：丢掉引用会让任务在执行途中被 GC 回收（asyncio 官方警告）。
        self._background_tasks: set[asyncio.Task[Any]] = set()

        self._runtime = EarthquakeRuntimeConfig()
        self._config_loaded_at = 0.0
        self._eew_config_status_key = ""
        self._process_chain: asyncio.Task[None] | None = None
        self._diagnostics = EewDiagnosticsBuffer()
        self._recent_fingerprints: list[EewEventFingerprint] = []
        self._wolfx_disconnected_since = _now_ms()

        self._wolfx = WolfxWsClient(
            on_message=self.handle_message,
            touch_leader_active=self._touch_leader_active,
            can_connect=self._can_connect,
        )

    # 生命周期
    async def start(self) -> None:
        if self._bus is not None:
            subscribe_config_updates(self._bus, self._on_system_config_updated)
            self._bus.on(LAYOUT_CONFIG_UPDATED_EVENT, self._on_layout_config_updated)
        if self._leader is not None:
            self._leader.set_callbacks(
                on_leader=self.sync_wolfx_connection,
                on_follower=lambda: self._spawn(self._wolfx.disconnect()),
            )

        async def _background_runtime_boot() -> None:
            await self.ensure_runtime_config(force=True)
            if (
                not self._destroyed
                and self._runtime.enabled
                and self._leader is not None
                and self._leader.is_eew_leader()
                and not self._wolfx.is_connected()
            ):
                self.sync_wolfx_connection()

        self._spawn(_background_runtime_boot())

    async def stop(self) -> None:
        self._destroyed = True
        if self._dedupe_clear_handle is not None:
            self._dedupe_clear_handle.cancel()
            self._dedupe_clear_handle = None
        # 在途的后台补任务一并取消：它们持有强引用，留着会在停机后继续跑（并可能再次写状态）。
        for task in list(self._background_tasks):
            task.cancel()
        self._background_tasks.clear()
        self._wolfx.mark_destroyed()
        await self._wolfx.disconnect()

    def has_home_coordinates(self) -> bool:
        return is_valid_home_coordinate(self._runtime.home_lat, self._runtime.home_lon)

    def _can_connect(self) -> bool:
        # 无有效家庭坐标时绝不连 Wolfx：连上只会全量 skip，却把状态刷成「在线可预警」。
        return (
            not self._destroyed
            and self._leader is not None
            and self._leader.is_eew_leader()
            and self._runtime.enabled
            and self.has_home_coordinates()
        )

    def _on_system_config_updated(self, _payload: Any = None) -> None:
        self._config_loaded_at = 0.0
        self._spawn(self.ensure_runtime_config(force=True))

    def _on_layout_config_updated(self, _payload: Any = None) -> None:
        self._config_loaded_at = 0.0
        self._spawn(self.ensure_runtime_config(force=True))

    def _spawn(self, coro: Any) -> None:
        """把协程挂到事件循环上，**持有引用并回收异常**，且在途数量有上限。

        `create_task(coro)` 后必须保留返回值：没有强引用时任务可能在执行途中被 GC 回收
        （asyncio 官方文档专门警告过），任务里的异常也没人取 —— 配置探测失败只剩一句
        `Task exception was never retrieved` 的噪声，看不出是哪次配置变更挂的。
        """
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if len(self._background_tasks) >= SPAWN_INFLIGHT_MAX:
            # 丢弃前必须 close，否则会多一条 "coroutine ... was never awaited" 警告。
            logger.warning("后台补任务已达在途上限 %s，丢弃本次", SPAWN_INFLIGHT_MAX)
            close = getattr(coro, "close", None)
            if callable(close):
                close()
            return
        task = loop.create_task(coro)
        self._background_tasks.add(task)
        task.add_done_callback(self._reap_background)

    def _reap_background(self, task: asyncio.Task[Any]) -> None:
        """任务收尾：解除引用并取走异常（不取会让 asyncio 在 GC 时告警且丢失原因）。"""
        self._background_tasks.discard(task)
        if task.cancelled():
            return
        error = task.exception()
        if error is not None:
            logger.warning("后台补任务失败：%s", error)

    def _touch_leader_active(self) -> None:
        self._diagnostics.touch_wolfx_activity(True)
        self._wolfx_disconnected_since = 0

    # 运行时配置
    async def ensure_runtime_config(self, force: bool = False) -> EarthquakeRuntimeConfig:
        now = _now_ms()
        prev_enabled = self._runtime.enabled
        prev_coords_ok = self.has_home_coordinates()
        if not force and now - self._config_loaded_at < CONFIG_CACHE_MS:
            return self._runtime

        try:
            _, layout = await asyncio.to_thread(load_active_project_layout, self._session_factory)
            nxt = parse_earthquake_layout(layout)
            if nxt.home_lat is None or nxt.home_lon is None:
                ha_coords = await self.fetch_ha_coordinates()
                if ha_coords:
                    nxt = EarthquakeRuntimeConfig(
                        enabled=nxt.enabled,
                        home_lat=ha_coords["lat"],
                        home_lon=ha_coords["lon"],
                        max_distance=nxt.max_distance,
                        min_magnitude=nxt.min_magnitude,
                        min_local_intensity=nxt.min_local_intensity,
                        countdown_lead_sec=nxt.countdown_lead_sec,
                    )

            self._runtime = nxt
            self._config_loaded_at = now

            if nxt.home_lat is not None and nxt.home_lon is not None:
                status_key = f"{nxt.home_lat},{nxt.home_lon},{1 if nxt.enabled else 0}"
            else:
                status_key = f"unset:{1 if nxt.enabled else 0}"
            if status_key != self._eew_config_status_key:
                self._eew_config_status_key = status_key
                if nxt.home_lat is not None and nxt.home_lon is not None:
                    # 保留 5 位小数（约 1 米精度）：15 位的双精度原样打出来只是噪音。
                    logger.info(
                        "📍 EEW 家庭坐标: (%.5f, %.5f) %s",
                        nxt.home_lat,
                        nxt.home_lon,
                        "已启用" if nxt.enabled else "未启用",
                    )
                elif nxt.enabled:
                    logger.warning(
                        "EEW 已启用但未配置家庭坐标，无法按距离/烈度筛选地震；请在「警报规则 → 地震预警」中设置"
                    )
                else:
                    logger.debug("EEW 未启用，跳过家庭坐标检查")
        except Exception as exc:
            logger.error("加载 EEW 配置失败: %s", exc)

        # 启用开关或坐标可用性变化都要重同步：无坐标时必须立刻断开，避免伪「在线」。
        if prev_enabled != self._runtime.enabled or prev_coords_ok != self.has_home_coordinates():
            self.sync_wolfx_connection()

        return self._runtime

    def get_runtime_config(self) -> EarthquakeRuntimeConfig:
        return EarthquakeRuntimeConfig(
            enabled=self._runtime.enabled,
            home_lat=self._runtime.home_lat,
            home_lon=self._runtime.home_lon,
            max_distance=self._runtime.max_distance,
            min_magnitude=self._runtime.min_magnitude,
            min_local_intensity=self._runtime.min_local_intensity,
            countdown_lead_sec=self._runtime.countdown_lead_sec,
        )

    def get_home_coordinates(self) -> dict[str, float | None]:
        return {"lat": self._runtime.home_lat, "lon": self._runtime.home_lon}

    def sync_wolfx_connection(self) -> None:
        if self._destroyed:
            return
        if not self._runtime.enabled or not self.has_home_coordinates():
            self._spawn(self._wolfx.disconnect())
            if not self._wolfx_disconnected_since:
                self._wolfx_disconnected_since = _now_ms()
            return
        if self._leader is not None and self._leader.is_eew_leader():
            was_connected = self._wolfx.is_connected()
            self._spawn(self._wolfx.connect())
            if not was_connected and not self._wolfx.is_connected() and not self._wolfx_disconnected_since:
                self._wolfx_disconnected_since = _now_ms()

    # HA 坐标
    async def resolve_ha_credentials(self) -> dict[str, str]:
        # 优先走故障转移选择器：HA 已在局域网失败后切外网时，EEW 坐标抓取也要打到当前 active 地址
        if self._get_ha_rest_config is not None:
            try:
                resolved = self._get_ha_rest_config()
                if asyncio.iscoroutine(resolved):
                    resolved = await resolved
                ha_url = str((resolved or {}).get("haUrl") or "").strip()
                token = str((resolved or {}).get("token") or "").strip()
                if ha_url and token:
                    return {"haUrl": ha_url.rstrip("/"), "token": token}
            except Exception as exc:
                logger.error("读取 HA 配置失败: %s", exc)
        # 兜底与其余旁路消费者共用同一解析：单源 ha_connections 表（无记录时环境变量引导）。
        try:
            endpoints = await asyncio.to_thread(self._load_ha_endpoints)
        except Exception as exc:
            logger.error("读取 HA 连接记录失败: %s", exc)
            endpoints = None
        if endpoints is None:
            return {"haUrl": "", "token": ""}
        return {
            "haUrl": endpoints.ha_url_primary.rstrip("/"),
            "token": endpoints.token,
        }

    def _load_ha_endpoints(self):
        """在自有 session 里解析 HA 端点（跟随连接器当前活跃地址）。"""
        with self._session_factory() as database:
            return load_active_ha_endpoints(database, cipher=self._cipher)

    async def fetch_ha_coordinates(self) -> dict[str, float] | None:
        credentials = await self.resolve_ha_credentials()
        ha_url = credentials.get("haUrl")
        token = credentials.get("token")
        if not ha_url or not token:
            return None
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                response = await client.get(
                    f"{ha_url}/api/config",
                    headers={
                        "Authorization": f"Bearer {token}",
                        "Content-Type": "application/json",
                    },
                )
                response.raise_for_status()
                data = response.json()
            if isinstance(data, dict) and data.get("latitude") is not None and data.get("longitude") is not None:
                return {"lat": float(data["latitude"]), "lon": float(data["longitude"])}
        except Exception as exc:
            logger.error("获取 HA 坐标失败: %s", exc)
        return None

    async def get_ha_coordinates_only(self) -> dict[str, float | None]:
        await self.ensure_runtime_config()
        coords = self.get_home_coordinates()
        if is_valid_home_coordinate(coords["lat"], coords["lon"]):
            return {"latitude": coords["lat"], "longitude": coords["lon"]}
        ha_coords = await self.fetch_ha_coordinates()
        if ha_coords and is_valid_home_coordinate(ha_coords["lat"], ha_coords["lon"]):
            return {"latitude": ha_coords["lat"], "longitude": ha_coords["lon"]}
        return {"latitude": None, "longitude": None}

    # Wolfx 报文入口
    async def handle_message(self, msg: dict[str, Any]) -> None:
        type_ = str(msg.get("type") or "").lower()
        if type_ == "heartbeat":
            try:
                await self._wolfx.send_ping()
            except Exception as exc:
                logger.warning("Wolfx 心跳 ping 失败: %s", exc)
            return
        if type_ == "pong":
            return

        event_id = str(msg.get("eventId") or msg.get("event_id") or msg.get("EventID") or "").strip()
        if event_id and is_wolfx_cancelled(msg):
            logger.info("[取消报] 忽略并关闭 eventId=%s", event_id)
            await self.acknowledge_alert(event_id)
            return

        eew = parse_wolfx_message(msg)
        if eew is None:
            return

        logger.info(
            "🌊 收到 EEW: eventId=%s M%s (%s,%s) 震中=%s",
            eew.event_id,
            eew.magnitude,
            eew.latitude,
            eew.longitude,
            eew.epicenter,
        )
        self._diagnostics.touch_wolfx_activity(True)
        self._wolfx_disconnected_since = 0
        self.enqueue_process_eew(eew)

    def ingest_eew(self, eew: EewRawMessage) -> None:
        """HTTP 轮询入口：将拉取到的报文送入同一处理链（与 Wolfx WS 共用）。"""
        self.enqueue_process_eew(eew)

    def record_source_poll(self, source_id: str, result: dict[str, Any]) -> None:
        self._diagnostics.record_poll(source_id, result)

    def enqueue_process_eew(self, eew: EewRawMessage, opts: dict[str, Any] | None = None) -> None:
        prev = self._process_chain

        async def _run() -> None:
            if prev is not None:
                try:
                    await prev
                except Exception:  # 等待上一轮轮询任务收尾属尽力而为（其失败已在自身处记录）
                    logger.debug("_run 忽略异常", exc_info=True)
            try:
                await self.process_eew(eew, opts)
            except Exception as exc:
                logger.warning("处理 EEW 失败: %s", exc)

        try:
            self._process_chain = asyncio.get_running_loop().create_task(_run())
        except RuntimeError:
            self._process_chain = None

    async def process_eew(self, eew: EewRawMessage, opts: dict[str, Any] | None = None) -> None:
        opts = opts or {}
        cfg = await self.ensure_runtime_config()
        if not cfg.enabled and not opts.get("skipEnabledCheck"):
            return

        source_label = eew.source or eew.type or "unknown"

        if eew.event_id in self._dismissed_event_ids:
            logger.info("[已关闭] 忽略 eventId=%s", eew.event_id)
            self._diagnostics.record_filter({"source": source_label, "reason": "事件已关闭", "eventId": eew.event_id})
            return

        dedupe = await self._load_dedupe_state()
        eval_result = evaluate_eew_for_alert(eew, cfg, dedupe)
        kind = eval_result.get("kind")

        if kind == "skip":
            message = str(eval_result.get("message") or "")
            self._diagnostics.record_filter({"source": source_label, "reason": message, "eventId": eew.event_id})
            if message.startswith("⚠️"):
                logger.warning("%s", message)
            else:
                # 「距离 1540km 超过上限」「震级不够」这类过滤是每个事件都会走一遍的常规判定，
                # 详情已进诊断面板；打 INFO 会让控制台被远震刷满。
                logger.debug("%s", message)
            return

        if kind == "suppress_duplicate":
            await self._update_dedupe_state(eval_result["nextDedupe"])
            message = str(eval_result.get("message") or "")
            self._diagnostics.record_filter({"source": source_label, "reason": message, "eventId": eew.event_id})
            logger.info("%s", message)
            return

        for line in str(eval_result.get("message") or "").split("\n"):
            if line:
                logger.info("%s", line)

        await self._update_dedupe_state(eval_result["nextDedupe"])

        alert_payload: EarthquakeAlertPayload = eval_result["alert"]
        is_confirmation = alert_payload.alertKind == "confirmation"
        logger.info(
            "%s: %s M%s | %skm | %ss | 来源=%s",
            "📢 确认通报" if is_confirmation else "🚨 地震预警",
            eew.epicenter,
            eew.magnitude,
            alert_payload.distance,
            alert_payload.countdown,
            alert_payload.source or "?",
        )

        self._latest_alert_payload = alert_payload
        self._latest_alert_time = _now_ms()
        try:
            await asyncio.to_thread(append_alert_history_prisma, self._session_factory, alert_payload)
        except Exception as exc:
            logger.warning("EEW 历史写入数据库失败: %s", exc)

        if is_confirmation:
            # 确认通报：仅通知，不全屏推送
            await self._emit(EEW_EVENTS["CONFIRMATION"], alert_payload)
        else:
            await self._emit(EEW_EVENTS["ALERT"], alert_payload)

    async def _emit(self, event: str, payload: EarthquakeAlertPayload) -> None:
        if self._bus is None:
            return
        try:
            await self._bus.emit(event, payload.to_dict())
        except Exception as exc:
            logger.warning("EEW 领域事件广播失败 [%s]: %s", event, exc)

    # 去重状态
    async def _load_dedupe_state(self) -> EewDedupeState:
        return EewDedupeState(
            activeEventId=self._active_event_id,
            lastMagnitude=self._last_magnitude,
            recent=self._recent_fingerprints,
        )

    async def _update_dedupe_state(self, state: EewDedupeState) -> None:
        self._active_event_id = state.activeEventId
        self._last_magnitude = state.lastMagnitude
        self._last_event_time = _now_ms()
        if state.recent:
            self._recent_fingerprints = state.recent
        self._reset_dedupe_clear_timer()

    def _reset_dedupe_clear_timer(self) -> None:
        if self._dedupe_clear_handle is not None:
            self._dedupe_clear_handle.cancel()
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._dedupe_clear_handle = loop.call_later(DEDUPE_CLEAR_DELAY_MS / 1000, self._clear_dedupe_state)

    def _clear_dedupe_state(self) -> None:
        logger.info("[去重] 已清除 activeEventId=%s", self._active_event_id)
        self._dedupe_clear_handle = None
        self._active_event_id = ""
        self._last_event_time = 0.0
        self._last_magnitude = 0.0

    # 模拟演练
    async def try_fire_simulated_alert(self) -> dict[str, Any]:
        await self.ensure_runtime_config(force=True)
        home_lat = self._runtime.home_lat
        home_lon = self._runtime.home_lon
        if not is_valid_home_coordinate(home_lat, home_lon):
            return {"ok": False, "message": "未配置有效的家庭坐标，无法触发模拟演练"}

        now = _now_ms()
        assert home_lat is not None and home_lon is not None
        lat = home_lat + 0.15
        lon = home_lon + 0.15
        distance = haversine_distance_km(home_lat, home_lon, lat, lon)
        travel_time_sec = distance / 3.4
        lead_sec = normalize_eew_countdown_lead(self._runtime.countdown_lead_sec)
        initial_countdown_sec = lead_sec
        origin_time = now - (travel_time_sec - initial_countdown_sec) * 1000

        await self.process_eew(
            EewRawMessage(
                type="eew",
                source="test",
                event_id=f"test_{int(now)}",
                report_id=1,
                origin_time=origin_time,
                latitude=lat,
                longitude=lon,
                magnitude=6.0,
                depth=10,
                epicenter="本地周边地震模拟测试",
                max_intensity="7",
            ),
            {"skipEnabledCheck": True},
        )
        return {"ok": True}

    # 最新预警 / 关闭 / 历史
    def get_latest_alert(self) -> dict[str, Any] | None:
        if self._latest_alert_payload is None:
            return None
        return self._latest_alert_payload.to_dict()

    async def resolve_latest_alert(self) -> dict[str, Any]:
        if self._latest_alert_payload is None:
            return {"isActive": False, "payload": None}
        event_id = self._latest_alert_payload.eventId
        if event_id and event_id in self._dismissed_event_ids:
            return {"isActive": False, "payload": None}
        age = _now_ms() - self._latest_alert_time
        is_active = age < LATEST_ALERT_TTL_MS
        return {
            "isActive": is_active,
            "payload": self._latest_alert_payload.to_dict() if is_active else None,
        }

    async def acknowledge_alert(self, event_id: str) -> dict[str, Any]:
        normalized = str(event_id or "").strip()
        if not normalized:
            return {"success": False, "message": "缺少 eventId"}
        dismissed = self._dismissed_event_ids
        dismissed[normalized] = None
        # 只保留最近关掉的那些：id 由外部推送，无上界就会随进程寿命一直涨。
        while len(dismissed) > DISMISSED_EVENT_IDS_MAX:
            dismissed.pop(next(iter(dismissed)), None)
        if self._latest_alert_payload is not None and self._latest_alert_payload.eventId == normalized:
            self._latest_alert_payload = None
            self._latest_alert_time = 0.0
        if self._active_event_id == normalized:
            self._active_event_id = ""
            self._last_event_time = 0.0
            self._last_magnitude = 0.0
        return {"success": True}

    async def record_catalog_local_alert(self, item: dict[str, Any]) -> bool:
        """将通过本地阈值的 CENC 目录事件写入「本地预警」历史（确认通报，不全屏）。"""
        cfg = await self.ensure_runtime_config()
        if not cfg.enabled or cfg.home_lat is None or cfg.home_lon is None:
            return False

        event_id = str(item.get("id") or "").strip()
        if not event_id:
            return False

        gate = evaluate_local_quake_thresholds(
            {
                "magnitude": item.get("magnitude"),
                "latitude": item.get("latitude"),
                "longitude": item.get("longitude"),
                "distanceKm": item.get("distanceKm"),
                "depthKm": item.get("depth"),
            },
            {
                "minMagnitude": cfg.min_magnitude,
                "maxDistanceKm": cfg.max_distance,
                "minLocalIntensity": cfg.min_local_intensity,
                "homeLat": cfg.home_lat,
                "homeLon": cfg.home_lon,
            },
        )
        if not gate["pass"]:
            self._diagnostics.record_filter(
                {"source": "cenc", "reason": f"目录震情未达阈值：{gate['reason']}", "eventId": event_id}
            )
            return False

        try:
            existing = await asyncio.to_thread(self._find_catalog_history, event_id)
            if existing:
                return False
        except Exception as exc:
            logger.warning("目录震情去重查询失败,继续写入: %s", exc)

        distance = round(gate["distanceKm"] * 10) / 10
        countdown = round(compute_s_wave_countdown(distance, float(item.get("originTime") or 0), _now_ms()) * 10) / 10
        intensity = item.get("intensity")
        payload = EarthquakeAlertPayload(
            eventId=event_id,
            latitude=float(item.get("latitude") or 0),
            longitude=float(item.get("longitude") or 0),
            originTime=float(item.get("originTime") or 0),
            magnitude=float(item.get("magnitude") or 0),
            depth=float(item.get("depth") or 0),
            epicenter=str(item.get("place") or "未知震中"),
            distance=distance,
            countdown=countdown,
            localIntensity=gate["localIntensity"],
            maxIntensity=str(intensity) if intensity is not None else None,
            alertKind="confirmation",
            source="cenc",
        )

        try:
            await asyncio.to_thread(append_alert_history_prisma, self._session_factory, payload)
        except Exception as exc:
            logger.warning("目录震情写入本地预警失败: %s", exc)
            return False

        # 推送确认通报：前端以平静公报弹层展示（不全屏）
        await self._emit(EEW_EVENTS["CONFIRMATION"], payload)

        # 不写入 EEW 跨源去重指纹，避免目录先到时抑制后续真正的早期预警
        logger.info(
            "📢 目录震情记入本地预警: %s M%s | %skm | 烈度 %s",
            payload.epicenter,
            payload.magnitude,
            distance,
            payload.localIntensity,
        )
        return True

    def _find_catalog_history(self, event_id: str) -> bool:
        from sqlalchemy import select as _select

        from ...platform.core.db.models import EarthquakeAlertHistory

        with self._session_factory() as session:
            row = session.execute(
                _select(EarthquakeAlertHistory.id).where(EarthquakeAlertHistory.event_id == event_id)
            ).scalar_one_or_none()
            return row is not None

    async def get_alert_history(self, limit: int = 30) -> dict[str, Any]:
        try:
            pg_items = await asyncio.to_thread(load_alert_history_prisma, self._session_factory, limit)
            return {"items": pg_items, "total": len(pg_items), "source": "postgres"}
        except Exception as exc:
            logger.warning("EEW 历史读取数据库失败: %s", exc)
            return {"items": [], "total": 0, "source": "postgres"}

    async def delete_simulation_history(self, event_id: str | None = None) -> dict[str, int]:
        target_id = str(event_id or "").strip()
        if target_id and not is_eew_simulation_event_id(target_id):
            return {"deleted": 0}

        pg_deleted = 0
        try:
            pg_deleted = await asyncio.to_thread(
                delete_simulation_history_prisma,
                self._session_factory,
                target_id or None,
            )
        except Exception as exc:
            logger.warning("删除演练历史(DB)失败: %s", exc)
        deleted = pg_deleted

        clear_ids: list[str] = []
        if target_id:
            clear_ids = [target_id]
        else:
            if self._latest_alert_payload is not None and is_simulation_alert_record(
                self._latest_alert_payload.to_dict()
            ):
                clear_ids.append(self._latest_alert_payload.eventId)
            if self._active_event_id and is_eew_simulation_event_id(self._active_event_id):
                clear_ids.append(self._active_event_id)

        for cid in dict.fromkeys([cid for cid in clear_ids if cid]):
            self._dismissed_event_ids.pop(cid, None)
            if self._latest_alert_payload is not None and self._latest_alert_payload.eventId == cid:
                self._latest_alert_payload = None
                self._latest_alert_time = 0.0
            if self._active_event_id == cid:
                self._active_event_id = ""
                self._last_event_time = 0.0
                self._last_magnitude = 0.0

        if (
            not target_id
            and self._latest_alert_payload is not None
            and is_simulation_alert_record(self._latest_alert_payload.to_dict())
        ):
            self._latest_alert_payload = None
            self._latest_alert_time = 0.0

        return {"deleted": deleted}
