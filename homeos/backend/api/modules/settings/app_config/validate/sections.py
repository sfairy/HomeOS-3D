from __future__ import annotations

import re
from typing import Any

from .core import (
    FieldError,
    num_in,
    require_bool,
    validate_entity_id_list,
    validate_optional_entity_id,
)
from ..constants import (
    REBUILD_DEBOUNCE_MS_MAX,
    REBUILD_DEBOUNCE_MS_MIN,
)
from .....platform.runtime.zoned_time import normalize_home_mode_time_at


def _clock_to_minutes(raw: str) -> int | None:
    normalized = normalize_home_mode_time_at(raw)
    if not normalized:
        return None
    hour, minute = (int(x) for x in normalized.split(":"))
    return hour * 60 + minute


def _range_to_segments(start_min: int, end_min: int) -> list[tuple[int, int]]:
    if start_min == end_min:
        return []
    if end_min > start_min:
        return [(start_min, end_min)]
    return [(start_min, 1440), (0, end_min)]


def _segments_overlap(left: list[tuple[int, int]], right: list[tuple[int, int]]) -> bool:
    for a0, a1 in left:
        for b0, b1 in right:
            if a0 < b1 and b0 < a1:
                return True
    return False


def clock_ranges_overlap(a_start: str, a_end: str, b_start: str, b_end: str) -> bool:
    a0 = _clock_to_minutes(a_start)
    a1 = _clock_to_minutes(a_end)
    b0 = _clock_to_minutes(b_start)
    b1 = _clock_to_minutes(b_end)
    if a0 is None or a1 is None or b0 is None or b1 is None:
        return False
    return _segments_overlap(_range_to_segments(a0, a1), _range_to_segments(b0, b1))


def validate_tou_windows(input_: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    windows = [
        (input_.get("peakStart1"), input_.get("peakEnd1"), "峰段1"),
        (input_.get("peakStart2"), input_.get("peakEnd2"), "峰段2"),
        (input_.get("valleyStart"), input_.get("valleyEnd"), "谷段"),
    ]
    parsed: list[tuple[str, str, str]] = []
    for start_raw, end_raw, label in windows:
        start_s = str(start_raw or "").strip()
        end_s = str(end_raw or "").strip()
        if not start_s and not end_s:
            continue
        ns = normalize_home_mode_time_at(start_s)
        ne = normalize_home_mode_time_at(end_s)
        if not ns or not ne:
            errors.append(f"{label}须为 HH:MM（如 08:00）")
            continue
        if ns == ne:
            errors.append(f"{label}起止不能相同")
            continue
        parsed.append((label, ns, ne))
    for i in range(len(parsed)):
        for j in range(i + 1, len(parsed)):
            if clock_ranges_overlap(parsed[i][1], parsed[i][2], parsed[j][1], parsed[j][2]):
                errors.append(f"{parsed[i][0]}与{parsed[j][0]}时段重叠")
    return errors


#: 用能监测的数值字段（键 → 允许区间）。
_GUARD_NUMBERS: dict[str, tuple[float, float]] = {
    "monthlyBudgetKwh": (0, 100000),
    "budgetWarnRatio": (0.5, 2),
    "anomalyRatio": (1.2, 20),
    "balanceLowThreshold": (0, 100000),
}


def _validate_energy_guard_numbers(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    for key, (low, high) in _GUARD_NUMBERS.items():
        if key in payload:
            num_in(section, key, payload[key], low, high, errors)


# 分区校验函数


def _validate_energy(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "learningPeriodDays" in payload:
        num_in(section, "learningPeriodDays", payload["learningPeriodDays"], 0, 90, errors)
    if "budgetAlertCooldownMin" in payload:
        num_in(section, "budgetAlertCooldownMin", payload["budgetAlertCooldownMin"], 30, 10080, errors)
    if "anomalyCooldownMin" in payload:
        num_in(section, "anomalyCooldownMin", payload["anomalyCooldownMin"], 1, 1440, errors)
    _validate_energy_guard_numbers(section, payload, errors)
    for key in (
        "meterEntityId",
        "mainPowerEntityId",
        "monthMeterEntityId",
        "dayMeterEntityId",
        "balanceEntityId",
    ):
        if key in payload:
            validate_optional_entity_id(section, key, payload[key], errors)
    if "meterScope" in payload:
        # 口径常量在 platform：从 client_power 取会让 app_config → client_power → …形成包级循环（后端分层约定）
        from .....platform.contracts.energy_roles import METER_SCOPES

        scope = payload["meterScope"]
        if scope not in METER_SCOPES:
            errors.append({"section": section, "key": "meterScope", "message": "须为 total/year/month/day"})
    if "circuitEntityIds" in payload:
        validate_entity_id_list(section, "circuitEntityIds", payload["circuitEntityIds"], errors)


_CLOCK_RE = re.compile(r"^(\d{1,2}):(\d{2})$")


def _validate_clock_time(section: str, key: str, val: Any, errors: list[FieldError]) -> None:
    if not isinstance(val, str):
        errors.append({"section": section, "key": key, "message": "须为 HH:MM 时刻字符串"})
        return
    m = _CLOCK_RE.match(val.strip())
    if not m:
        errors.append({"section": section, "key": key, "message": "格式须为 HH:MM（如 08:00）"})
        return
    hour = int(m.group(1))
    minute = int(m.group(2))
    if hour > 23 or minute > 59:
        errors.append({"section": section, "key": key, "message": "小时须 0–23，分钟须 0–59"})


def _is_fixed_pricing_mode(payload: dict[str, Any], context: dict[str, Any] | None) -> bool:
    mode = payload.get("pricingMode")
    if mode is None and isinstance(context, dict):
        ctx_pricing = context.get("pricing")
        if isinstance(ctx_pricing, dict):
            mode = ctx_pricing.get("pricingMode")
    return mode == "fixed"


def _validate_pricing(
    section: str, payload: dict[str, Any], errors: list[FieldError], context: dict[str, Any] | None
) -> None:
    for key in ("peakStart1", "peakEnd1", "peakStart2", "peakEnd2", "valleyStart", "valleyEnd"):
        if key in payload:
            _validate_clock_time(section, key, payload[key], errors)
    if "timeOfUseEnabled" in payload and not isinstance(payload["timeOfUseEnabled"], bool):
        errors.append({"section": section, "key": "timeOfUseEnabled", "message": "须为布尔值"})
    if "pricingMode" in payload:
        mode = payload["pricingMode"]
        if mode not in ("tiered", "fixed"):
            errors.append({"section": section, "key": "pricingMode", "message": "须为 tiered 或 fixed"})
    if "fixedPrice" in payload:
        num_in(section, "fixedPrice", payload["fixedPrice"], 0, 10, errors)
    if "regionLabel" in payload and payload["regionLabel"] is not None and not isinstance(payload["regionLabel"], str):
        errors.append({"section": section, "key": "regionLabel", "message": "须为字符串"})
    fixed_mode = _is_fixed_pricing_mode(payload, context)

    def merged_value(key: str) -> Any:
        if key in payload:
            return payload[key]
        if isinstance(context, dict):
            ctx_pricing = context.get("pricing")
            if isinstance(ctx_pricing, dict):
                return ctx_pricing.get(key)
        return None

    if fixed_mode and "fixedPrice" in payload:
        try:
            if float(payload["fixedPrice"]) <= 0:
                errors.append({"section": section, "key": "fixedPrice", "message": "固定单价须大于 0"})
        except (TypeError, ValueError):  # fmt: skip
            pass
    if "tier1Kwh" in payload:
        num_in(section, "tier1Kwh", payload["tier1Kwh"], 0, 100_000, errors)
    if "tier1Price" in payload:
        num_in(section, "tier1Price", payload["tier1Price"], 0, 10, errors)
    if "tier2Price" in payload:
        num_in(section, "tier2Price", payload["tier2Price"], 0, 10, errors)
    if "tier3Price" in payload:
        num_in(section, "tier3Price", payload["tier3Price"], 0, 10, errors)
    for key in ("peakPrice", "valleyPrice", "flatPrice"):
        if key in payload:
            num_in(section, key, payload[key], 0, 10, errors)
    tou_enabled = merged_value("timeOfUseEnabled") is not False
    tou_keys = (
        "peakStart1",
        "peakEnd1",
        "peakStart2",
        "peakEnd2",
        "valleyStart",
        "valleyEnd",
        "timeOfUseEnabled",
    )
    if tou_enabled and any(k in payload for k in tou_keys):
        for message in validate_tou_windows(
            {
                "peakStart1": str(merged_value("peakStart1") or ""),
                "peakEnd1": str(merged_value("peakEnd1") or ""),
                "peakStart2": str(merged_value("peakStart2") or ""),
                "peakEnd2": str(merged_value("peakEnd2") or ""),
                "valleyStart": str(merged_value("valleyStart") or ""),
                "valleyEnd": str(merged_value("valleyEnd") or ""),
            }
        ):
            errors.append({"section": section, "key": "peakStart1", "message": message})


def normalize_pricing_patch(partial: dict[str, Any]) -> dict[str, Any]:
    """切换为 fixed 且本次未指定分时时，默认关闭峰谷平。"""
    if partial.get("pricingMode") == "fixed" and "pricingMode" in partial and "timeOfUseEnabled" not in partial:
        return {**partial, "timeOfUseEnabled": False}
    return partial


#: 环境传感器映射里的实体/数值字段写法：``domain.object_id``（大小写不敏感）。
_ENV_SENSOR_ENTITY_PATTERN = re.compile(r"^[a-z][a-z0-9_]*\.[a-z0-9_]+$", re.IGNORECASE)


def _validate_home_mode(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "applyMaxRetries" in payload:
        num_in(section, "applyMaxRetries", payload["applyMaxRetries"], 0, 10, errors)
    if "triggerCooldownMs" in payload:
        num_in(section, "triggerCooldownMs", payload["triggerCooldownMs"], 0, 600_000, errors)
    if "maxTriggerLogs" in payload:
        num_in(section, "maxTriggerLogs", payload["maxTriggerLogs"], 1, 500, errors)
    if "maxExecHistory" in payload:
        num_in(section, "maxExecHistory", payload["maxExecHistory"], 1, 500, errors)
    for k in ("showAwayButton", "showHomeMode"):
        if k in payload:
            require_bool(section, k, payload[k], errors)
    if "manualLockTtlMin" in payload:
        num_in(section, "manualLockTtlMin", payload["manualLockTtlMin"], 0, 1440, errors)
    if "linkageClaimTtlMin" in payload:
        num_in(section, "linkageClaimTtlMin", payload["linkageClaimTtlMin"], 1, 1440, errors)


def _validate_ops(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "retentionCleanupIntervalHours" in payload:
        num_in(section, "retentionCleanupIntervalHours", payload["retentionCleanupIntervalHours"], 1, 168, errors)
    if "eventLogTierCSampleRate" in payload:
        num_in(section, "eventLogTierCSampleRate", payload["eventLogTierCSampleRate"], 0, 1, errors)
    if "configAuditMaxEntries" in payload:
        num_in(section, "configAuditMaxEntries", payload["configAuditMaxEntries"], 10, 1000, errors)
    if "configAuditPersistEnabled" in payload:
        require_bool(section, "configAuditPersistEnabled", payload["configAuditPersistEnabled"], errors)
    if "eventLogTimelineMax" in payload:
        num_in(section, "eventLogTimelineMax", payload["eventLogTimelineMax"], 1, 5000, errors)
    if "eventLogTimelineHours" in payload:
        num_in(section, "eventLogTimelineHours", payload["eventLogTimelineHours"], 1, 168, errors)
    if "eventLogOverlayHours" in payload:
        num_in(section, "eventLogOverlayHours", payload["eventLogOverlayHours"], 1, 72, errors)
    if "eventLogMaxBuffer" in payload:
        num_in(section, "eventLogMaxBuffer", payload["eventLogMaxBuffer"], 1, 5000, errors)
    if "eventLogFlushIntervalMs" in payload:
        num_in(section, "eventLogFlushIntervalMs", payload["eventLogFlushIntervalMs"], 500, 120_000, errors)
    if "retentionDeleteBatchSize" in payload:
        num_in(section, "retentionDeleteBatchSize", payload["retentionDeleteBatchSize"], 100, 50_000, errors)
    if "retentionFirstDelaySec" in payload:
        num_in(section, "retentionFirstDelaySec", payload["retentionFirstDelaySec"], 0, 3600, errors)
    if "eventLogMaxRequeueBuffer" in payload:
        num_in(section, "eventLogMaxRequeueBuffer", payload["eventLogMaxRequeueBuffer"], 1, 10_000, errors)
    if "autoBackupEnabled" in payload:
        require_bool(section, "autoBackupEnabled", payload["autoBackupEnabled"], errors)
    if "autoBackupRetainDays" in payload:
        num_in(section, "autoBackupRetainDays", payload["autoBackupRetainDays"], 1, 365, errors)
    for k in ("eventLogTierEnabled", "eventLogSkipSensorTimeline", "eventLogRecordFilterEnabled"):
        if k in payload:
            require_bool(section, k, payload[k], errors)
    if "eventLogRecordFilterMode" in payload:
        mode = payload["eventLogRecordFilterMode"]
        if mode not in ("block", "allow_domains"):
            errors.append(
                {
                    "section": section,
                    "key": "eventLogRecordFilterMode",
                    "message": "须为 block 或 allow_domains",
                }
            )
    for key in ("eventLogRecordBlockDomains", "eventLogRecordAllowDomains"):
        if key not in payload:
            continue
        domains = payload[key]
        if not isinstance(domains, list):
            errors.append({"section": section, "key": key, "message": "须为字符串数组"})
        elif any(not isinstance(d, str) or not re.match(r"^[a-z0-9_]+$", str(d).strip()) for d in domains):
            errors.append({"section": section, "key": key, "message": "每项须为合法 HA domain 名称"})
    if "eventLogRecordBlockEntityIds" in payload:
        ids = payload["eventLogRecordBlockEntityIds"]
        if not isinstance(ids, list):
            errors.append({"section": section, "key": "eventLogRecordBlockEntityIds", "message": "须为字符串数组"})
        elif any(not isinstance(i, str) or "." not in str(i).strip() for i in ids):
            errors.append(
                {
                    "section": section,
                    "key": "eventLogRecordBlockEntityIds",
                    "message": "每项须为合法 entity_id（含 domain.）",
                }
            )
    if "homeTimezone" in payload:
        tz = payload["homeTimezone"]
        if not isinstance(tz, str) or not tz.strip():
            errors.append({"section": section, "key": "homeTimezone", "message": "必须为非空 IANA 时区字符串"})
        else:
            try:
                from zoneinfo import ZoneInfo

                ZoneInfo(tz.strip())
            except Exception:
                errors.append({"section": section, "key": "homeTimezone", "message": f"无效时区: {tz}"})


def _validate_ha_connector(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    bound_checks = {
        "reconnectBaseMs": (100, 60000),
        "maxReconnectDelayMs": (1000, 300000),
        "historyCacheMaxSize": (1, 10_000),
        "ingressCoalesceWindowMs": (0, 500),
        "wsPingIntervalMs": (5_000, 300_000),
        "wsPongTimeoutMs": (1_000, 120_000),
        "wsHeartbeatMaxMisses": (1, 10),
        "fastReconnectWindowMs": (5_000, 3_600_000),
    }
    for key, (lo, hi) in bound_checks.items():
        if key in payload:
            num_in(section, key, payload[key], lo, hi, errors)
    for k in (
        "ingressCoalesceEnabled",
        "syncOnlyEnabledEntities",
        "useSubscribeEntities",
        "subscribeEntitiesShadow",
        "fastReconnectEnabled",
    ):
        if k in payload:
            require_bool(section, k, payload[k], errors)
    if "ingressCoalesceDomains" in payload:
        domains = payload["ingressCoalesceDomains"]
        if not isinstance(domains, list):
            errors.append({"section": section, "key": "ingressCoalesceDomains", "message": "须为字符串数组"})
        elif any(
            not isinstance(d, str) or not re.match(r"^[a-z_][a-z0-9_]*$", str(d).strip(), re.IGNORECASE)
            for d in domains
        ):
            errors.append(
                {"section": section, "key": "ingressCoalesceDomains", "message": "每项须为合法 HA domain 名称"}
            )


def _validate_state_store(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "maxRecentChanges" in payload:
        num_in(section, "maxRecentChanges", payload["maxRecentChanges"], 100, 50_000, errors)
    if "staleThresholdMs" in payload:
        num_in(section, "staleThresholdMs", payload["staleThresholdMs"], 10_000, 3_600_000, errors)
    if "initialStatesPriorityEnabled" in payload:
        require_bool(section, "initialStatesPriorityEnabled", payload["initialStatesPriorityEnabled"], errors)


def _validate_command_proxy(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "idempotencyTtlMs" in payload:
        num_in(section, "idempotencyTtlMs", payload["idempotencyTtlMs"], 100, 60_000, errors)
    if "idempotencyCleanupIntervalMs" in payload:
        num_in(
            section,
            "idempotencyCleanupIntervalMs",
            payload["idempotencyCleanupIntervalMs"],
            1_000,
            600_000,
            errors,
        )


def _validate_ws_push(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    # 只校验**真有消费者**的键（见 defaults.py 的 wsPush 注释）。
    if "haSyncWaitMs" in payload:
        num_in(section, "haSyncWaitMs", payload["haSyncWaitMs"], 1_000, 600_000, errors)
    if "replayChunkSize" in payload:
        num_in(section, "replayChunkSize", payload["replayChunkSize"], 10, 5_000, errors)
    if "coldEntityOnDemand" in payload:
        require_bool(section, "coldEntityOnDemand", payload["coldEntityOnDemand"], errors)
    if "criticalDomains" in payload:
        domains = payload["criticalDomains"]
        if not isinstance(domains, list):
            errors.append({"section": section, "key": "criticalDomains", "message": "须为字符串数组"})
        elif any(
            not isinstance(d, str) or not re.match(r"^[a-z_][a-z0-9_]*$", str(d).strip(), re.IGNORECASE)
            for d in domains
        ):
            errors.append({"section": section, "key": "criticalDomains", "message": "每项须为合法 HA domain 名称"})


def _validate_webrtc(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    for key in ("iceUrls", "iceUsername", "iceCredential"):
        if key in payload and payload[key] is not None and not isinstance(payload[key], str):
            errors.append({"section": section, "key": key, "message": "须为字符串"})


def _validate_other(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "haHistoryCacheMin" in payload:
        num_in(section, "haHistoryCacheMin", payload["haHistoryCacheMin"], 1, 1440, errors)
    if "speakCooldownMin" in payload:
        num_in(section, "speakCooldownMin", payload["speakCooldownMin"], 0, 1440, errors)
    if "tipCooldownHours" in payload:
        num_in(section, "tipCooldownHours", payload["tipCooldownHours"], 0, 72, errors)
    if payload.get("advisorTipActions") is not None and "advisorTipActions" in payload:
        aa = payload["advisorTipActions"]
        if not isinstance(aa, dict):
            errors.append({"section": section, "key": "advisorTipActions", "message": "须为对象"})
        else:
            for cat, val in aa.items():
                if not str(cat).strip():
                    errors.append({"section": section, "key": "advisorTipActions", "message": "分类键须为非空字符串"})
                    break
                if not isinstance(val, dict):
                    errors.append(
                        {
                            "section": section,
                            "key": "advisorTipActions",
                            "message": f"「{cat}」须为 {{ type, id }} 对象",
                        }
                    )
                    break
                if val.get("type") not in ("home_mode", "scene"):
                    errors.append(
                        {
                            "section": section,
                            "key": "advisorTipActions",
                            "message": f"「{cat}」type 须为 home_mode 或 scene",
                        }
                    )
                    break
                if not isinstance(val.get("id"), str) or not str(val["id"]).strip():
                    errors.append(
                        {
                            "section": section,
                            "key": "advisorTipActions",
                            "message": f"「{cat}」id 须为非空字符串",
                        }
                    )
                    break


def _validate_retention(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    from .....platform.database.retention import RETENTION_DAYS_MAX, RETENTION_DAYS_MIN, RETENTION_TABLE_KEYS

    for key in RETENTION_TABLE_KEYS:
        if key in payload:
            num_in(section, key, payload[key], RETENTION_DAYS_MIN, RETENTION_DAYS_MAX, errors)


def _validate_external(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "calendarSyncMin" in payload:
        num_in(section, "calendarSyncMin", payload["calendarSyncMin"], 1, 1440, errors)
    if "calendarSyncShortMin" in payload:
        num_in(section, "calendarSyncShortMin", payload["calendarSyncShortMin"], 1, 60, errors)
    if "calendarIncrementalEnabled" in payload and not isinstance(payload["calendarIncrementalEnabled"], bool):
        errors.append({"section": section, "key": "calendarIncrementalEnabled", "message": "须为布尔值"})
    if payload.get("weatherFallbackEntityId") not in (None, "") and "weatherFallbackEntityId" in payload:
        if not re.match(r"^[a-z0-9_]+\.", str(payload["weatherFallbackEntityId"]).strip(), re.IGNORECASE):
            errors.append({"section": section, "key": "weatherFallbackEntityId", "message": "须为合法实体 ID 或留空"})
    if "dynamicPricingEnabled" in payload and not isinstance(payload["dynamicPricingEnabled"], bool):
        errors.append({"section": section, "key": "dynamicPricingEnabled", "message": "须为布尔值"})
    if "dynamicPricingRefreshHours" in payload:
        num_in(section, "dynamicPricingRefreshHours", payload["dynamicPricingRefreshHours"], 1, 168, errors)
    if payload.get("dynamicPricingUrl") not in (None, "") and "dynamicPricingUrl" in payload:
        if not re.match(r"^https?://.+", str(payload["dynamicPricingUrl"]).strip(), re.IGNORECASE):
            errors.append({"section": section, "key": "dynamicPricingUrl", "message": "须为 http(s) URL 或留空"})
    if "weatherAlertRefreshMs" in payload:
        num_in(section, "weatherAlertRefreshMs", payload["weatherAlertRefreshMs"], 60_000, 3_600_000, errors)
    if "weatherAlertEnabled" in payload and not isinstance(payload["weatherAlertEnabled"], bool):
        errors.append({"section": section, "key": "weatherAlertEnabled", "message": "须为布尔值"})
    if "weatherAlertNotifyLevel" in payload and str(payload["weatherAlertNotifyLevel"]) not in (
        "red",
        "orange",
        "yellow",
    ):
        errors.append({"section": section, "key": "weatherAlertNotifyLevel", "message": "须为 red / orange / yellow"})
    if "weatherAlertCooldownMin" in payload:
        num_in(section, "weatherAlertCooldownMin", payload["weatherAlertCooldownMin"], 1, 1440, errors)
    if payload.get("weatherAlertSceneId") not in (None, "") and "weatherAlertSceneId" in payload:
        if not isinstance(payload["weatherAlertSceneId"], str):
            errors.append({"section": section, "key": "weatherAlertSceneId", "message": "须为字符串或留空"})
    if payload.get("weatherAlertModeId") not in (None, "") and "weatherAlertModeId" in payload:
        if not isinstance(payload["weatherAlertModeId"], str):
            errors.append({"section": section, "key": "weatherAlertModeId", "message": "须为字符串或留空"})
    if "weatherLat" in payload:
        num_in(section, "weatherLat", payload["weatherLat"], -90, 90, errors)
    if "weatherLon" in payload:
        num_in(section, "weatherLon", payload["weatherLon"], -180, 180, errors)
    if payload.get("openWeatherApiKey") not in (None, "") and "openWeatherApiKey" in payload:
        if not isinstance(payload["openWeatherApiKey"], str) or not payload["openWeatherApiKey"].strip():
            errors.append({"section": section, "key": "openWeatherApiKey", "message": "须为非空字符串或留空"})
    if "ttsMediaPlayerIds" in payload:
        validate_entity_id_list(section, "ttsMediaPlayerIds", payload["ttsMediaPlayerIds"], errors)
    if payload.get("calendarUrl") not in (None, "") and "calendarUrl" in payload:
        if not re.match(r"^https?://.+", str(payload["calendarUrl"]).strip(), re.IGNORECASE):
            errors.append({"section": section, "key": "calendarUrl", "message": "须为 http(s) URL 或留空"})


def _validate_client_power(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "enabled" in payload:
        require_bool(section, "enabled", payload["enabled"], errors)
    if "reportIntervalSec" in payload:
        num_in(section, "reportIntervalSec", payload["reportIntervalSec"], 5, 600, errors)
    if "staleTimeoutSec" in payload:
        num_in(section, "staleTimeoutSec", payload["staleTimeoutSec"], 60, 3600, errors)
    if "cooldownMin" in payload:
        num_in(section, "cooldownMin", payload["cooldownMin"], 1, 120, errors)
    if "clients" in payload:
        clients = payload["clients"]
        if not isinstance(clients, list):
            errors.append({"section": section, "key": "clients", "message": "须为数组"})
        else:
            for i, item in enumerate(clients):
                if not isinstance(item, dict):
                    errors.append({"section": section, "key": "clients", "message": f"第 {i + 1} 项须为对象"})
                    break
                if not isinstance(item.get("id"), str) or not str(item["id"]).strip():
                    errors.append({"section": section, "key": "clients", "message": f"第 {i + 1} 项 id 须为非空字符串"})
                    break
                if not isinstance(item.get("label"), str) or not str(item["label"]).strip():
                    errors.append(
                        {"section": section, "key": "clients", "message": f"第 {i + 1} 项 label 须为非空字符串"}
                    )
                    break
                if "enabled" in item:
                    require_bool(section, "clients", item["enabled"], errors)
                if "presenceWakeEnabled" in item:
                    require_bool(section, "clients", item["presenceWakeEnabled"], errors)
                validate_optional_entity_id(section, "clients", item.get("chargerSwitchEntityId"), errors)
                sc = item.get("selfCharge")
                if sc is not None:
                    if not isinstance(sc, dict):
                        errors.append(
                            {"section": section, "key": "clients", "message": f"第 {i + 1} 项 selfCharge 须为对象"}
                        )
                        break
                    if "enabled" in sc:
                        require_bool(section, "clients", sc["enabled"], errors)
                    if "touEnabled" in sc:
                        require_bool(section, "clients", sc["touEnabled"], errors)
                    low = num_in(section, "clients", sc["lowPercent"], 0, 100, errors) if "lowPercent" in sc else None
                    high = (
                        num_in(section, "clients", sc["highPercent"], 0, 100, errors) if "highPercent" in sc else None
                    )
                    if low is not None and high is not None and low >= high:
                        errors.append(
                            {
                                "section": section,
                                "key": "clients",
                                "message": f"第 {i + 1} 项 lowPercent 须小于 highPercent",
                            }
                        )
                        break
                    critical = (
                        num_in(section, "clients", sc["criticalPercent"], 0, 100, errors)
                        if "criticalPercent" in sc
                        else None
                    )
                    if critical is not None and low is not None and critical >= low:
                        errors.append(
                            {
                                "section": section,
                                "key": "clients",
                                "message": f"第 {i + 1} 项 criticalPercent 须小于 lowPercent",
                            }
                        )
                        break


def _validate_env_sensor_map(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    for room_id, entry_raw in payload.items():
        if not str(room_id).strip():
            errors.append({"section": section, "key": room_id, "message": "房间 ID 不能为空"})
            continue
        if not isinstance(entry_raw, dict):
            errors.append({"section": section, "key": room_id, "message": "须为对象"})
            continue
        hidden = entry_raw.get("_hidden")
        if hidden is not None and not isinstance(hidden, bool):
            errors.append({"section": section, "key": f"{room_id}._hidden", "message": "须为布尔值"})
        for field in ("label", "temperature", "humidity", "pm25", "co2", "tvoc"):
            val = entry_raw.get(field)
            if val is None or val == "":
                continue
            if not isinstance(val, str):
                errors.append({"section": section, "key": f"{room_id}.{field}", "message": "须为字符串"})
                continue
            if field != "label" and not _ENV_SENSOR_ENTITY_PATTERN.match(val.strip()):
                errors.append({"section": section, "key": f"{room_id}.{field}", "message": "须为合法 entity_id"})


_NEW_TERMINAL_DEFAULTS = {"activeProfile", "default"}


def _validate_profiles(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "activeProfileId" in payload:
        if not isinstance(payload["activeProfileId"], str) or not payload["activeProfileId"].strip():
            errors.append({"section": section, "key": "activeProfileId", "message": "须为非空字符串"})
    if "newTerminalDefault" in payload:
        val = str(payload["newTerminalDefault"] or "")
        if val not in _NEW_TERMINAL_DEFAULTS:
            errors.append({"section": section, "key": "newTerminalDefault", "message": "须为 activeProfile 或 default"})
    if "terminalBindings" in payload:
        bindings = payload["terminalBindings"]
        if not isinstance(bindings, list):
            errors.append({"section": section, "key": "terminalBindings", "message": "须为数组"})
            return
        for i, item in enumerate(bindings):
            if not isinstance(item, dict):
                errors.append({"section": section, "key": "terminalBindings", "message": f"第 {i + 1} 项须为对象"})
                break
            if not isinstance(item.get("clientId"), str) or not str(item["clientId"]).strip():
                errors.append(
                    {
                        "section": section,
                        "key": "terminalBindings",
                        "message": f"第 {i + 1} 项 clientId 须为非空字符串",
                    }
                )
                break
            if not isinstance(item.get("profileId"), str) or not str(item["profileId"]).strip():
                errors.append(
                    {
                        "section": section,
                        "key": "terminalBindings",
                        "message": f"第 {i + 1} 项 profileId 须为非空字符串",
                    }
                )
                break
            if item.get("label") is not None and "label" in item and not isinstance(item["label"], str):
                errors.append(
                    {"section": section, "key": "terminalBindings", "message": f"第 {i + 1} 项 label 须为字符串"}
                )
                break
            if item.get("updatedAt") is not None and "updatedAt" in item and not isinstance(item["updatedAt"], str):
                errors.append(
                    {
                        "section": section,
                        "key": "terminalBindings",
                        "message": f"第 {i + 1} 项 updatedAt 须为 ISO 字符串",
                    }
                )
                break


#: 语音命令里的 domain / service 词法：``^[a-z_][a-z0-9_]*$``（大小写不敏感）。
_VOICE_DOMAIN_PATTERN = re.compile(r"^[a-z_][a-z0-9_]*$", re.IGNORECASE)

#: 服务端 TTS 的语速 / 音调：``+10%`` / ``-5%`` / ``10``；音调同理，单位 Hz。
_TTS_RATE_PATTERN = re.compile(r"^[+-]?\d+(?:\.\d+)?\s*%?$")
_TTS_PITCH_PATTERN = re.compile(r"^[+-]?\d+(?:\.\d+)?\s*(?:Hz)?$", re.IGNORECASE)

#: 百炼业务空间 ID：会被拼进请求域名，只允许安全字符集（与 provider 侧校验同源）。
_TTS_WORKSPACE_PATTERN = re.compile(r"^[A-Za-z0-9-]{1,63}$")


def _validate_frontend(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "apiTimeoutMs" in payload:
        num_in(section, "apiTimeoutMs", payload["apiTimeoutMs"], 1000, 120000, errors)
    if "apiRetryMax" in payload:
        num_in(section, "apiRetryMax", payload["apiRetryMax"], 0, 10, errors)
    if "apiRetryDelayMs" in payload:
        num_in(section, "apiRetryDelayMs", payload["apiRetryDelayMs"], 100, 30_000, errors)
    if "haDisconnectDebounceMs" in payload:
        num_in(section, "haDisconnectDebounceMs", payload["haDisconnectDebounceMs"], 0, 60_000, errors)
    if "initialStatesWaitMs" in payload:
        num_in(section, "initialStatesWaitMs", payload["initialStatesWaitMs"], 1000, 300_000, errors)
    if "entityCacheEnabled" in payload:
        require_bool(section, "entityCacheEnabled", payload["entityCacheEnabled"], errors)
    if "entityCacheMaxAgeMs" in payload:
        num_in(section, "entityCacheMaxAgeMs", payload["entityCacheMaxAgeMs"], 60_000, 7 * 86400_000, errors)
    if "entityCacheSaveDebounceMs" in payload:
        num_in(
            section,
            "entityCacheSaveDebounceMs",
            payload["entityCacheSaveDebounceMs"],
            1000,
            120_000,
            errors,
        )
    if "rebuildChunkSize" in payload:
        num_in(section, "rebuildChunkSize", payload["rebuildChunkSize"], 50, 5000, errors)
    if "largeEntityThreshold" in payload:
        num_in(section, "largeEntityThreshold", payload["largeEntityThreshold"], 100, 50000, errors)
    if "workerDerivedThreshold" in payload:
        num_in(section, "workerDerivedThreshold", payload["workerDerivedThreshold"], 500, 100000, errors)
    if "rebuildDebounceMs" in payload:
        num_in(
            section,
            "rebuildDebounceMs",
            payload["rebuildDebounceMs"],
            REBUILD_DEBOUNCE_MS_MIN,
            REBUILD_DEBOUNCE_MS_MAX,
            errors,
        )
    if "maxListeners" in payload:
        num_in(section, "maxListeners", payload["maxListeners"], 10, 500, errors)
    if "callDedupWindowMs" in payload:
        num_in(section, "callDedupWindowMs", payload["callDedupWindowMs"], 0, 10_000, errors)
    if "maxRemoteNotifications" in payload:
        num_in(section, "maxRemoteNotifications", payload["maxRemoteNotifications"], 1, 1000, errors)
    if "sessionRefreshHours" in payload:
        num_in(section, "sessionRefreshHours", payload["sessionRefreshHours"], 1, 168, errors)
    if "optimisticTtlMs" in payload:
        num_in(section, "optimisticTtlMs", payload["optimisticTtlMs"], 500, 30_000, errors)
    if "initStatesBatchSize" in payload:
        num_in(section, "initStatesBatchSize", payload["initStatesBatchSize"], 10, 5000, errors)
    if payload.get("widgetPollIntervals") is not None and "widgetPollIntervals" in payload:
        wpi = payload["widgetPollIntervals"]
        if not isinstance(wpi, dict):
            errors.append({"section": section, "key": "widgetPollIntervals", "message": "必须为对象"})
        else:
            for wk, wv in wpi.items():
                num_in(section, f"widgetPollIntervals.{wk}", wv, 1000, 600000, errors)
