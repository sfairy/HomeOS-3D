from __future__ import annotations

from typing import Any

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
    """是否演练事件。

    ``try_fire_simulated_alert`` 用 ``event_id="test_<ts>"`` + ``source="test"``，
    坐标取 ``家庭坐标 + 0.15°``（约 20km），震级固定 6.0。

    **两个都判**是刻意的：eventId 前缀是约定，``source`` 是数据本身自带的标记。
    只看前缀的话，将来若改成别的 id 生成方式（或第三方回放数据）就漏了；
    只看 source 的话，老版本发出去的 ``test_`` 事件仍可能从历史/重放里进来。
    """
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
    countdown = compute_s_wave_countdown(hypocentral_distance_km(distance, eew.depth), eew.origin_time, _now_ms())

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


def _now_ms() -> float:
    from datetime import UTC, datetime

    return datetime.now(UTC).timestamp() * 1000


__all__ = [
    "CROSS_SOURCE_DIST_KM",
    "CROSS_SOURCE_TIME_WINDOW_SEC",
    "LATE_DATA_CUTOFF_SEC",
    "MAGNITUDE_MERGE_THRESHOLD",
    "RECENT_FINGERPRINT_MAX",
    "STRONG_LOCAL_INTENSITY",
    "evaluate_eew_for_alert",
]
