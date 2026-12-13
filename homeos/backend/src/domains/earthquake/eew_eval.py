from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from .geo import (
    compute_s_wave_countdown,
    haversine_distance_km,
    hypocentral_distance_km,
    is_eew_simulation_event_id,
)
from .threshold import evaluate_local_quake_thresholds
from .types import (
    EarthquakeAlertPayload,
    EarthquakeRuntimeConfig,
    EewDedupeState,
    EewEventFingerprint,
    EewRawMessage,
)
from ...platform.core.runtime.clock import now_ms_float
from ...platform.core.runtime.numbers import number_or_zero

logger = logging.getLogger("homeos.earthquake.eval_parts")

#: 同一事件两次预警之间震级变化的最小阈值（M）
MAGNITUDE_MERGE_THRESHOLD = 0.5
#: 跨源指纹：发震时刻窗口（秒）。取 10 分钟——台网与 EEW 的发布延迟常达数分钟，
#: 120s 会把「同一个地震的两次通报」当成两次独立事件。
CROSS_SOURCE_TIME_WINDOW_SEC = 600
#: 跨源指纹：震中距上限（km）。150km 覆盖不同机构定位偏差。
CROSS_SOURCE_DIST_KM = 150
#: 保留的最近指纹条数（10 分钟窗口内可能有多条不同事件）
RECENT_FINGERPRINT_MAX = 32
#: 本地烈度达到该值即为「强预警」（对齐参考实现的 strong 档位）
STRONG_LOCAL_INTENSITY = 4.0
#: 迟到台网数据的倒计时截止（秒）：更晚仍下发「确认通报」而不是丢弃。
LATE_DATA_CUTOFF_SEC = -120


def _is_simulation_eew(eew: EewRawMessage) -> bool:
    return is_eew_simulation_event_id(eew.event_id) or str(eew.source or "").strip().lower() == "test"


def _matches_cross_source_fingerprint(eew: EewRawMessage, fingerprint: EewEventFingerprint) -> bool:
    if fingerprint.eventId == eew.event_id:
        return False
    dt_sec = abs(eew.origin_time - fingerprint.originTime) / 1000
    if dt_sec > CROSS_SOURCE_TIME_WINDOW_SEC:
        return False
    if abs(eew.magnitude - fingerprint.magnitude) > MAGNITUDE_MERGE_THRESHOLD:
        return False
    dist = haversine_distance_km(eew.latitude, eew.longitude, fingerprint.latitude, fingerprint.longitude)
    return dist <= CROSS_SOURCE_DIST_KM


def _push_fingerprint(
    recent: list[EewEventFingerprint] | None, fingerprint: EewEventFingerprint
) -> list[EewEventFingerprint]:
    next_list = [row for row in (recent or []) if row.eventId != fingerprint.eventId]
    next_list.append(fingerprint)
    return next_list[-RECENT_FINGERPRINT_MAX:]


def _fingerprint_of(eew: EewRawMessage) -> EewEventFingerprint:
    return EewEventFingerprint(
        eventId=eew.event_id,
        originTime=eew.origin_time,
        latitude=eew.latitude,
        longitude=eew.longitude,
        magnitude=eew.magnitude,
    )


def _eew_suppress_duplicate(
    eew: EewRawMessage,
    dedupe: EewDedupeState,
    *,
    magnitude_merge_threshold: float,
) -> dict[str, Any] | None:
    """同事件震级未升或跨源指纹命中时返回抑制结果，否则 None。"""
    prev_magnitude = dedupe.lastMagnitude
    # 同事件必须用**有符号**增量：旧实现用 abs()，于是震级下调（M5.6 → M4.9，EEW 常态）
    # 也会被当成升级，再触发一次全屏预警，属于重复告警 + 误导性升级。
    if eew.event_id == dedupe.activeEventId:
        if eew.magnitude - prev_magnitude <= magnitude_merge_threshold:
            # 保留既有 activeEventId 与「上次预警震级」：抑制上报不得污染震级升级基线。
            return {
                "kind": "suppress_duplicate",
                "message": "[去重] 震级变化 <= 0.5,抑制重复预警",
                "nextDedupe": dedupe,
            }

    for fingerprint in dedupe.recent or []:
        if _matches_cross_source_fingerprint(eew, fingerprint):
            return {
                "kind": "suppress_duplicate",
                "message": (
                    f"[跨源去重] 与 {fingerprint.eventId} 时空相近,抑制重复预警(source={eew.source or eew.type or '?'})"
                ),
                # 保留原事件为 activeEventId（不把去重状态改绑到重复源），仅并入本事件指纹。
                "nextDedupe": EewDedupeState(
                    activeEventId=dedupe.activeEventId,
                    lastMagnitude=dedupe.lastMagnitude,
                    recent=_push_fingerprint(dedupe.recent, _fingerprint_of(eew)),
                ),
            }
    return None


def _build_eew_alert_decision(
    eew: EewRawMessage,
    cfg: EarthquakeRuntimeConfig,
    dedupe: EewDedupeState,
    *,
    magnitude_merge_threshold: float,
    record_dedupe: bool = True,
) -> dict[str, Any]:
    """阈值门控通过后的预警构造（early / confirmation）。

    ``record_dedupe=False`` 时返回的 ``nextDedupe`` 就是传入的那份（原样不动），
    供演练事件使用 —— 见 :func:`evaluate_eew_for_alert` 里的说明。
    """
    gate = evaluate_local_quake_thresholds(
        {
            "magnitude": eew.magnitude,
            "latitude": eew.latitude,
            "longitude": eew.longitude,
            "depthKm": eew.depth,
        },
        {
            "minMagnitude": cfg.min_magnitude,
            "maxDistanceKm": cfg.max_distance,
            "minLocalIntensity": cfg.min_local_intensity,
            "homeLat": cfg.home_lat,
            "homeLon": cfg.home_lon,
        },
    )
    distance = gate["distanceKm"]
    local_intensity = gate["localIntensity"]
    # 倒计时按震源距（含深度）：忽略深度会低估传播距离、倒计时偏短。
    countdown = compute_s_wave_countdown(hypocentral_distance_km(distance, eew.depth), eew.origin_time, now_ms_float())

    analysis_log = f"📊 EEW 分析:距离={distance:.1f}km 倒计时={countdown:.1f}s 烈度={local_intensity}"

    if not gate["pass"]:
        return {"kind": "skip", "message": f"{gate['reason']},已跳过"}

    alert_kind = "confirmation" if countdown < LATE_DATA_CUTOFF_SEC else "early"
    late_log = (
        f"确认通报:倒计时 {countdown:.1f}s 已过 {LATE_DATA_CUTOFF_SEC}s(台网延迟到达)"
        if alert_kind == "confirmation"
        else ""
    )

    source = eew.source or (
        "cenc_eew" if eew.type and "cenc" in eew.type else "sc_eew" if eew.type and "sc" in eew.type else "wolfx"
    )

    alert = EarthquakeAlertPayload(
        eventId=eew.event_id,
        latitude=eew.latitude,
        longitude=eew.longitude,
        originTime=eew.origin_time,
        magnitude=eew.magnitude,
        depth=eew.depth,
        epicenter=eew.epicenter,
        distance=round(distance * 10) / 10,
        countdown=round(countdown * 10) / 10,
        localIntensity=local_intensity,
        maxIntensity=eew.max_intensity or None,
        alertKind=alert_kind,
        source=source,
        # 档位由本地烈度决定：前端据 strong 拉高视觉与提示音强度。
        alertLevel="strong" if local_intensity >= STRONG_LOCAL_INTENSITY else "weak",
    )

    prev_magnitude = dedupe.lastMagnitude
    # 日志只描述「升级」这一支：下调（差值为负）不会走到这里，用绝对值会让文案说谎。
    magnitude_delta = eew.magnitude - prev_magnitude
    dedupe_log = (
        f"[去重] 震级变化 > 0.5({prev_magnitude} → {eew.magnitude}),重新触发预警"
        if eew.event_id == dedupe.activeEventId and magnitude_delta > magnitude_merge_threshold
        else ""
    )

    message = "\n".join(part for part in (dedupe_log, late_log, analysis_log) if part)

    return {
        "kind": "alert",
        "message": message,
        "alert": alert,
        "nextDedupe": (
            EewDedupeState(
                activeEventId=eew.event_id,
                lastMagnitude=eew.magnitude,
                recent=_push_fingerprint(dedupe.recent, _fingerprint_of(eew)),
            )
            if record_dedupe
            else dedupe
        ),
    }


def evaluate_eew_for_alert(
    eew: EewRawMessage,
    cfg: EarthquakeRuntimeConfig,
    dedupe: EewDedupeState,
    magnitude_merge_threshold: float = MAGNITUDE_MERGE_THRESHOLD,
) -> dict[str, Any]:
    """评估 EEW 是否应触发预警（不含已关闭事件等外部状态）。"""
    if not (eew.origin_time > 0):
        return {"kind": "skip", "message": f"⚠️ EEW originTime 无效 eventId={eew.event_id}"}

    if cfg.home_lat is None or cfg.home_lon is None:
        return {"kind": "skip", "message": "⚠️ 收到 EEW 但未设置家庭坐标"}

    # 演练事件：**永远触发**，且**绝不写去重表**。
    #
    # 曾经的实现让演练走完整条去重链路。后果不是「演练不准」而是**真实地震不响**：
    # 演练用「家庭坐标 + 0.15°」（约 20km）、震级固定 6.0，正好落在跨源指纹窗口
    # （150km / 10 分钟 / 震级差 ≤0.5）里。于是演练结束后 10 分钟内，附近任何
    # 震级相近的真实地震都会被判「跨源去重」而静默丢弃 —— 一条 M6 的演练把
    # 之后 10 分钟的真实预警关掉了。
    #
    # 两个方向都要挡：
    #   1. 不查重（演练是用户手动触发的，不该被任何真实事件抑制）；
    #   2. 不记指纹、不动 activeEventId（否则反过来污染真实事件）。
    if _is_simulation_eew(eew):
        return _build_eew_alert_decision(
            eew,
            cfg,
            dedupe,
            magnitude_merge_threshold=magnitude_merge_threshold,
            record_dedupe=False,
        )

    suppressed = _eew_suppress_duplicate(eew, dedupe, magnitude_merge_threshold=magnitude_merge_threshold)
    if suppressed is not None:
        return suppressed

    return _build_eew_alert_decision(eew, cfg, dedupe, magnitude_merge_threshold=magnitude_merge_threshold)


#: 单次反向地理编码请求超时（毫秒）
PLACE_ZH_LOOKUP_TIMEOUT_MS = 4_000
#: 单次批量查询最多处理的坐标数
PLACE_ZH_MAX_LOOKUPS = 40
#: 并发查询数
PLACE_ZH_CONCURRENCY = 4
#: 进程内地名缓存上限（LRU）
PLACE_ZH_CACHE_MAX_ENTRIES = 512
#: 正向结果缓存 24h；负向结果（无中文/上游失败）只缓存 5min，给网络恢复留余地
PLACE_ZH_POSITIVE_TTL_SECONDS = 24 * 60 * 60
PLACE_ZH_NEGATIVE_TTL_SECONDS = 5 * 60

#: BigDataCloud 反向地理编码 API 地址（首选）
BIGDATACLOUD_REVERSE_URL = "https://api.bigdatacloud.net/data/reverse-geocode-client"
#: Nominatim 反向地理编码 API 地址（备选）
NOMINATIM_REVERSE_URL = "https://nominatim.openstreetmap.org/reverse"

_CJK_RE = re.compile(r"[\u3400-\u9fff]")

# 进程级反向地理编码缓存：结果与无结果都缓存，避免每轮震情刷新重复打上游。
# 事件循环内只做同步 dict 操作，无 await，因此无需额外锁。
_PLACE_ZH_CACHE: OrderedDict[str, tuple[str | None, float]] = OrderedDict()


def _place_cache_get(key: str) -> tuple[str | None, bool]:
    entry = _PLACE_ZH_CACHE.get(key)
    if entry is None:
        return None, False
    value, expires_at = entry
    if expires_at <= time.monotonic():
        _PLACE_ZH_CACHE.pop(key, None)
        return None, False
    _PLACE_ZH_CACHE.move_to_end(key)
    return value, True


def _place_cache_set(key: str, value: str | None) -> None:
    ttl = PLACE_ZH_POSITIVE_TTL_SECONDS if value else PLACE_ZH_NEGATIVE_TTL_SECONDS
    _PLACE_ZH_CACHE[key] = (value, time.monotonic() + ttl)
    _PLACE_ZH_CACHE.move_to_end(key)
    while len(_PLACE_ZH_CACHE) > PLACE_ZH_CACHE_MAX_ENTRIES:
        _PLACE_ZH_CACHE.popitem(last=False)


@dataclass
class PlaceLocalizeDeps:
    """地点本地化依赖注入（HTTP GET）。"""

    get: Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]


def _coord_text(value: float) -> str:
    """坐标转两位小数的文本（同一位置的不同浮点写法要落到同一个 key）。"""
    return f"{float(value):.2f}"


def coord_key(latitude: float, longitude: float) -> str:
    return f"{_coord_text(latitude)}:{_coord_text(longitude)}"


def _push(parts: list[str], value: Any) -> None:
    text = str(value if value is not None else "").strip()
    if not text or text in parts:
        return
    parts.append(text)


def format_place_zh_from_bigdatacloud(body: Any) -> str | None:
    """将 BigDataCloud 响应格式化为中文地名。"""
    if not isinstance(body, dict):
        return None
    parts: list[str] = []
    _push(parts, body.get("countryName"))
    _push(parts, body.get("principalSubdivision"))
    _push(parts, body.get("city"))
    _push(parts, body.get("locality"))

    if not parts:
        locality_info = body.get("localityInfo")
        admin = locality_info.get("administrative") if isinstance(locality_info, dict) else None
        if isinstance(admin, list):
            rows = [row for row in admin if isinstance(row, dict) and row.get("name")]
            rows.sort(key=lambda row: number_or_zero(row.get("order")), reverse=True)
            for row in rows[:4]:
                _push(parts, row.get("name"))

    return "".join(parts) if parts else None


def format_place_zh_from_nominatim(body: Any) -> str | None:
    """将 Nominatim 响应格式化为中文地名。"""
    if not isinstance(body, dict):
        return None
    addr = body.get("address")
    if not isinstance(addr, dict):
        display = str(body.get("display_name") or "").strip()
        return display or None

    parts: list[str] = []
    _push(parts, addr.get("country"))
    _push(parts, addr.get("state") or addr.get("province") or addr.get("region"))
    _push(
        parts,
        addr.get("county") or addr.get("city") or addr.get("town") or addr.get("village") or addr.get("hamlet"),
    )
    _push(parts, addr.get("suburb") or addr.get("neighbourhood") or addr.get("isolated_dwelling"))

    if not parts:
        display = str(body.get("display_name") or "").strip()
        return display or None
    return "".join(parts)


def has_cjk_text(text: str) -> bool:
    """文本是否包含 CJK 字符（用于过滤无效翻译结果）。"""
    return bool(_CJK_RE.search(text or ""))


async def lookup_place_zh_remote(deps: PlaceLocalizeDeps, latitude: float, longitude: float) -> str | None:
    """远程反向地理编码；BigDataCloud 优先，无 CJK 时回退 Nominatim。"""
    try:
        result = await deps.get(
            BIGDATACLOUD_REVERSE_URL,
            {
                "timeout": PLACE_ZH_LOOKUP_TIMEOUT_MS,
                "params": {
                    "latitude": latitude,
                    "longitude": longitude,
                    "localityLanguage": "zh",
                },
            },
        )
        from_bdc = format_place_zh_from_bigdatacloud(result.get("data"))
        if from_bdc and has_cjk_text(from_bdc):
            return from_bdc
    except Exception:  # 地名多源级联：本来源失败即换下一个来源
        logger.debug("lookup_place_zh_remote 忽略异常", exc_info=True)

    try:
        result = await deps.get(
            NOMINATIM_REVERSE_URL,
            {
                "timeout": PLACE_ZH_LOOKUP_TIMEOUT_MS,
                "headers": {
                    "Accept": "application/json",
                    "User-Agent": "HomeOS/1.0 (earthquake-place-localize)",
                },
                "params": {
                    "lat": latitude,
                    "lon": longitude,
                    "format": "json",
                    "accept-language": "zh-CN",
                    "zoom": 8,
                },
            },
        )
        from_nom = format_place_zh_from_nominatim(result.get("data"))
        if from_nom and has_cjk_text(from_nom):
            return from_nom
    except Exception:
        logger.debug("lookup_place_zh_remote 忽略异常", exc_info=True)
        return None

    return None


async def _resolve_place_zh(
    deps: PlaceLocalizeDeps,
    latitude: float,
    longitude: float,
    memory_cache: dict[str, str | None],
) -> str | None:
    key = coord_key(latitude, longitude)
    if key in memory_cache:
        return memory_cache[key]

    cached, found = _place_cache_get(key)
    if found:
        memory_cache[key] = cached
        return cached

    remote = await lookup_place_zh_remote(deps, latitude, longitude)
    memory_cache[key] = remote
    _place_cache_set(key, remote)
    return remote


async def map_with_concurrency(
    items: list[Any],
    concurrency: int,
    worker: Callable[[Any, int], Awaitable[Any]],
) -> list[Any]:
    """并发执行 worker（顺序与 items 一致）。"""
    if not items:
        return []
    results: list[Any] = [None] * len(items)
    cursor = 0
    lock = asyncio.Lock()

    async def run_worker() -> None:
        nonlocal cursor
        while True:
            async with lock:
                if cursor >= len(items):
                    return
                index = cursor
                cursor += 1
            results[index] = await worker(items[index], index)

    await asyncio.gather(*[run_worker() for _ in range(min(concurrency, len(items)))])
    return results


async def enrich_usgs_places_with_chinese(items: list[dict[str, Any]], deps: PlaceLocalizeDeps) -> list[dict[str, Any]]:
    """批量为 USGS 地震事件补充中文地名（``place`` 中文、``placeEn`` 保留原英文）。"""
    if not items:
        return items

    unique_coords: dict[str, tuple[float, float]] = {}
    for item in items:
        latitude = _finite(item.get("latitude"))
        longitude = _finite(item.get("longitude"))
        if latitude is None or longitude is None:
            continue
        key = coord_key(latitude, longitude)
        if key not in unique_coords:
            unique_coords[key] = (latitude, longitude)

    memory_cache: dict[str, str | None] = {}
    coord_list = list(unique_coords.items())[:PLACE_ZH_MAX_LOOKUPS]

    async def _worker(entry: tuple[str, tuple[float, float]], _index: int) -> Any:
        key, (latitude, longitude) = entry
        await _resolve_place_zh(deps, latitude, longitude, memory_cache)
        return key

    await map_with_concurrency(coord_list, PLACE_ZH_CONCURRENCY, _worker)

    out: list[dict[str, Any]] = []
    for item in items:
        latitude = _finite(item.get("latitude"))
        longitude = _finite(item.get("longitude"))
        if latitude is None or longitude is None:
            out.append(item)
            continue
        place_en = item.get("place")
        place_zh = memory_cache.get(coord_key(latitude, longitude))
        if not place_zh or place_zh == place_en:
            out.append(item)
            continue
        out.append({**item, "place": place_zh, "placeEn": place_en})
    return out


def _finite(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):  # fmt: skip
        return None
    if not math.isfinite(number):  # NaN / Inf
        return None
    return number


def compute_usgs_backup_gate(
    *,
    wolfx_connected: bool,
    disconnected_since: float,
    down_for_ms: int,
) -> tuple[bool, float]:
    """判断是否启用 USGS 兜底；返回 ``(use_backup, disconnected_since)``。"""
    if wolfx_connected:
        return False, 0.0
    since = disconnected_since or now_ms_float()
    return now_ms_float() - since >= down_for_ms, since


def sync_diagnostics_connection(
    *,
    wolfx_connected: bool,
    coords_ok: bool,
    disconnected_since: float,
) -> tuple[bool, float]:
    """结合坐标可用性校正 Wolfx「在线」观感，并维护断开计时。"""
    # 无坐标时即便套接字仍开着，也不得对外宣称源「活跃 / 在线」——预警路径会全 skip。
    effective = wolfx_connected and coords_ok
    if effective:
        return True, 0.0
    return False, disconnected_since or now_ms_float()


def build_cluster_connection_status(
    local: dict[str, Any],
    leader: dict[str, Any],
    *,
    coords_ok: bool,
) -> dict[str, Any]:
    """合并本机连接与 Leader 信息；无家庭坐标时对外标为 misconfigured。"""
    if not coords_ok:
        # 无坐标 = 配置未就绪：对外一律 offline / misconfigured，避免 UI 显示「在线可预警」。
        return {
            **local,
            "connected": False,
            "state": "misconfigured",
            "readyState": 3,
            "isLeader": bool(leader.get("isLeader")),
            "mode": leader.get("mode"),
            "clusterConnected": False,
            "misconfigured": True,
            "reason": "missing_home_coordinates",
        }
    return {
        **local,
        "isLeader": bool(leader.get("isLeader")),
        "mode": leader.get("mode"),
        "clusterConnected": bool(local.get("connected")),
        "misconfigured": False,
    }


def build_diagnostics_source_flags(
    *,
    wolfx_connected: bool,
    sources_active: bool,
    usgs_active: bool,
) -> dict[str, Any]:
    """诊断快照里各 EEW 源是否「活跃」的对外字段。"""
    return {
        "wolfxConnected": wolfx_connected,
        "scActive": sources_active,
        "cencActive": sources_active,
        "usgsActive": usgs_active,
    }


class EarthquakeStatusMixin:
    """状态 / 诊断方法：挂到 ``EarthquakeService``，对外 API 不变。"""

    if TYPE_CHECKING:
        # 宿主契约：这些属性由 ``EarthquakeService.__init__`` 初始化。写成
        # ``TYPE_CHECKING`` 下的属性声明，静态检查据此收窄，运行期不会多出任何东西
        # （类体属性声明会触发「未初始化实例变量」，属性则不会，且宿主仍可正常赋值）。
        from .eew_diagnostics import EewDiagnosticsBuffer
        from .wolfx_ws import WolfxWsClient

        @property
        def _wolfx(self) -> WolfxWsClient: ...
        @_wolfx.setter
        def _wolfx(self, value: WolfxWsClient) -> None: ...

        @property
        def _diagnostics(self) -> EewDiagnosticsBuffer: ...
        @_diagnostics.setter
        def _diagnostics(self, value: EewDiagnosticsBuffer) -> None: ...

        @property
        def _runtime(self) -> EarthquakeRuntimeConfig: ...
        @_runtime.setter
        def _runtime(self, value: EarthquakeRuntimeConfig) -> None: ...

        @property
        def _leader(self) -> Any: ...
        @_leader.setter
        def _leader(self, value: Any) -> None: ...

        @property
        def _active_event_id(self) -> str: ...
        @_active_event_id.setter
        def _active_event_id(self, value: str) -> None: ...

        @property
        def _wolfx_disconnected_since(self) -> float: ...
        @_wolfx_disconnected_since.setter
        def _wolfx_disconnected_since(self, value: float) -> None: ...

        def has_home_coordinates(self) -> bool: ...

    def should_use_usgs_backup(self, down_for_ms: int) -> bool:
        use, since = compute_usgs_backup_gate(
            wolfx_connected=self._wolfx.is_connected(),
            disconnected_since=self._wolfx_disconnected_since,
            down_for_ms=down_for_ms,
        )
        self._wolfx_disconnected_since = since
        return use

    def get_diagnostics_snapshot(self) -> dict[str, Any]:
        coords_ok = self.has_home_coordinates()
        wolfx_connected, self._wolfx_disconnected_since = sync_diagnostics_connection(
            wolfx_connected=self._wolfx.is_connected(),
            coords_ok=coords_ok,
            disconnected_since=self._wolfx_disconnected_since,
        )
        self._diagnostics.sync_wolfx_from_connection(self._wolfx.get_connection_status())
        is_leader = bool(self._leader is not None and self._leader.is_eew_leader())
        sources_active = self._runtime.enabled and is_leader and coords_ok
        return self._diagnostics.snapshot(
            build_diagnostics_source_flags(
                wolfx_connected=wolfx_connected,
                sources_active=sources_active,
                usgs_active=sources_active and self.should_use_usgs_backup(60_000),
            )
        )

    def get_active_event_id(self) -> str:
        return self._active_event_id

    def is_connected(self) -> bool:
        return self._wolfx.is_connected()

    def get_connection_status(self) -> dict[str, Any]:
        return self._wolfx.get_connection_status()

    def get_leader_status(self) -> dict[str, Any]:
        if self._leader is None:
            return {"isLeader": False, "mode": "standalone"}
        return self._leader.get_status()

    async def get_cluster_connection_status(self) -> dict[str, Any]:
        return build_cluster_connection_status(
            self.get_connection_status(),
            self.get_leader_status(),
            coords_ok=self.has_home_coordinates(),
        )
