from __future__ import annotations

import re
from typing import Any

from .core import (
    FieldError,
    is_entity_id,
    num_in,
    require_bool,
    validate_optional_entity_id,
)
from .sections import (
    _TTS_PITCH_PATTERN,
    _TTS_RATE_PATTERN,
    _TTS_WORKSPACE_PATTERN,
    _VOICE_DOMAIN_PATTERN,
)

#: 快捷指令条数上限：面板一行三条、四行封顶，再多就不是「快捷」而是一张清单。
AGENT_QUICK_PROMPT_MAX = 12
#: 按钮短文案上限（字）：超过会把 300px 停靠栏的 chip 挤到第三行。
AGENT_QUICK_PROMPT_LABEL_MAX = 12
#: 完整指令上限（字）：与前端输入框的 500 上限留足余量，只拦明显写错的粘贴。
AGENT_QUICK_PROMPT_TEXT_MAX = 120
#: 悬浮提示上限（字）。
AGENT_QUICK_PROMPT_HINT_MAX = 60


def _validate_agent_quick_prompt_item(
    section: str, index: int, item: Any, seen: set[str], errors: list[FieldError]
) -> None:
    """校验单条快捷指令；文本统一 strip 后判空 / 判长 / 判重。"""
    key = f"agentQuickPrompts[{index}]"
    if not isinstance(item, dict):
        errors.append({"section": section, "key": key, "message": "须为 { label, prompt, hint } 对象"})
        return
    label = str(item.get("label") or "").strip()
    prompt = str(item.get("prompt") or "").strip()
    hint = str(item.get("hint") or "").strip()
    if not label:
        errors.append({"section": section, "key": f"{key}.label", "message": "按钮文案不能为空"})
    elif len(label) > AGENT_QUICK_PROMPT_LABEL_MAX:
        errors.append(
            {"section": section, "key": f"{key}.label", "message": f"最多 {AGENT_QUICK_PROMPT_LABEL_MAX} 个字"}
        )
    if not prompt:
        errors.append({"section": section, "key": f"{key}.prompt", "message": "下发的指令不能为空"})
    elif len(prompt) > AGENT_QUICK_PROMPT_TEXT_MAX:
        errors.append(
            {"section": section, "key": f"{key}.prompt", "message": f"最多 {AGENT_QUICK_PROMPT_TEXT_MAX} 个字"}
        )
    elif prompt in seen:
        errors.append({"section": section, "key": f"{key}.prompt", "message": "同一条指令重复出现"})
    if hint and len(hint) > AGENT_QUICK_PROMPT_HINT_MAX:
        errors.append({"section": section, "key": f"{key}.hint", "message": f"最多 {AGENT_QUICK_PROMPT_HINT_MAX} 个字"})
    seen.add(prompt)


def _validate_agent_quick_prompts(section: str, payload: Any, errors: list[FieldError]) -> None:
    """校验智能管家快捷指令数组。

    ``[]`` 是合法值，语义是「不要这排快捷入口」（用户在设置里关掉），而不是「没配置」：
    字段缺省时才回落到内置默认，两者不能混为一谈。
    """
    if not isinstance(payload, list):
        errors.append({"section": section, "key": "agentQuickPrompts", "message": "须为数组"})
        return
    if len(payload) > AGENT_QUICK_PROMPT_MAX:
        errors.append({"section": section, "key": "agentQuickPrompts", "message": f"最多 {AGENT_QUICK_PROMPT_MAX} 条"})
    seen: set[str] = set()
    for index, item in enumerate(payload):
        _validate_agent_quick_prompt_item(section, index, item, seen, errors)


def _validate_ui(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "scaleBaseWidth" in payload:
        num_in(section, "scaleBaseWidth", payload["scaleBaseWidth"], 800, 7680, errors)
    if "scaleBaseHeight" in payload:
        num_in(section, "scaleBaseHeight", payload["scaleBaseHeight"], 600, 4320, errors)
    if "accentColor" in payload:
        val = payload["accentColor"]
        if not isinstance(val, str) or not re.match(r"^#[0-9a-fA-F]{6}$", val.strip()):
            errors.append({"section": section, "key": "accentColor", "message": "须为 #RRGGBB 格式十六进制颜色"})
    if "agentQuickPrompts" in payload:
        _validate_agent_quick_prompts(section, payload["agentQuickPrompts"], errors)


_SCREENSAVER_MODES = {"clock", "weather", "random"}
_SCREENSAVER_STYLES = {"classic", "simple", "silk", "flip", "arrival"}
_SCREENSAVER_PALETTES = {"dusk", "aurora", "dawn", "moon"}
_SCREENSAVER_SCENES = {"city", "cabin"}


def _validate_screensaver(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "screensaverEnabled" in payload:
        require_bool(section, "screensaverEnabled", payload["screensaverEnabled"], errors)
    if "screensaverIdleMs" in payload:
        num_in(section, "screensaverIdleMs", payload["screensaverIdleMs"], 10_000, 3_600_000, errors)
    if "style" in payload:
        style = payload["style"]
        if not isinstance(style, str) or style.strip() not in _SCREENSAVER_STYLES:
            errors.append(
                {"section": section, "key": "style", "message": "须为 classic / simple / silk / flip / arrival"}
            )
    if "palette" in payload:
        palette = payload["palette"]
        if not isinstance(palette, str) or palette.strip() not in _SCREENSAVER_PALETTES:
            errors.append({"section": section, "key": "palette", "message": "须为 dusk / aurora / dawn / moon"})
    if "scene" in payload:
        scene = payload["scene"]
        if not isinstance(scene, str) or scene.strip() not in _SCREENSAVER_SCENES:
            errors.append({"section": section, "key": "scene", "message": "须为 city / cabin"})
    if "scale" in payload:
        num_in(section, "scale", payload["scale"], 0.5, 5, errors)
    if "defaultMode" in payload:
        mode = payload["defaultMode"]
        if not isinstance(mode, str) or mode.strip() not in _SCREENSAVER_MODES:
            errors.append({"section": section, "key": "defaultMode", "message": "须为 clock / weather / random"})
    for k in (
        "enableWeatherMode",
        "motion",
        "instantEnter",
        "instantLeave",
        "showBrand",
        "showSeconds",
        "showGregorianDate",
        "showLunar",
        "showWeatherIcon",
        "showWeatherDesc",
        "showWeatherStats",
        "showWeatherMeta",
    ):
        if k in payload:
            require_bool(section, k, payload[k], errors)
    if "brightness" in payload:
        num_in(section, "brightness", payload["brightness"], 0.3, 1, errors)
    if "timeSizeVw" in payload:
        num_in(section, "timeSizeVw", payload["timeSizeVw"], 4, 60, errors)
    if "sepSizeVw" in payload:
        num_in(section, "sepSizeVw", payload["sepSizeVw"], 1, 40, errors)
    if "secSizeVw" in payload:
        num_in(section, "secSizeVw", payload["secSizeVw"], 2, 30, errors)
    if "metaSizeVw" in payload:
        num_in(section, "metaSizeVw", payload["metaSizeVw"], 1, 20, errors)
    if "subMetaSizeVw" in payload:
        num_in(section, "subMetaSizeVw", payload["subMetaSizeVw"], 1, 20, errors)
    if "brandSizePx" in payload:
        num_in(section, "brandSizePx", payload["brandSizePx"], 8, 120, errors)
    if "brandTopVh" in payload:
        num_in(section, "brandTopVh", payload["brandTopVh"], 0, 50, errors)
    if "contentShiftVh" in payload:
        num_in(section, "contentShiftVh", payload["contentShiftVh"], -30, 30, errors)
    if "weatherTempSizeVw" in payload:
        num_in(section, "weatherTempSizeVw", payload["weatherTempSizeVw"], 4, 60, errors)
    if "weatherIconSizeVw" in payload:
        num_in(section, "weatherIconSizeVw", payload["weatherIconSizeVw"], 2, 40, errors)
    if "weatherStatsSizePx" in payload:
        num_in(section, "weatherStatsSizePx", payload["weatherStatsSizePx"], 8, 48, errors)


def validate_voice_commands_array(commands: Any, errors: list[FieldError] | None = None) -> list[FieldError]:
    errors = errors if errors is not None else []
    if not isinstance(commands, list):
        errors.append({"section": "voiceCommands", "key": "*", "message": "须为数组"})
        return errors
    for index, cmd in enumerate(commands):
        prefix = f"[{index}]"
        if not isinstance(cmd, dict):
            errors.append({"section": "voiceCommands", "key": prefix, "message": "须为对象"})
            continue
        phrases = cmd.get("phrases")
        if not isinstance(phrases, list):
            errors.append({"section": "voiceCommands", "key": f"{prefix}.phrases", "message": "须为字符串数组"})
        elif len(phrases) == 0:
            errors.append({"section": "voiceCommands", "key": f"{prefix}.phrases", "message": "至少一条短语"})
        else:
            for pi, phrase in enumerate(phrases):
                if not isinstance(phrase, str) or not phrase.strip():
                    errors.append(
                        {"section": "voiceCommands", "key": f"{prefix}.phrases[{pi}]", "message": "须为非空字符串"}
                    )
        domain = cmd["domain"].strip() if isinstance(cmd.get("domain"), str) else ""
        if not domain or not _VOICE_DOMAIN_PATTERN.match(domain):
            errors.append({"section": "voiceCommands", "key": f"{prefix}.domain", "message": "须为有效 HA domain"})
        service = cmd["service"].strip() if isinstance(cmd.get("service"), str) else ""
        if not service or not _VOICE_DOMAIN_PATTERN.match(service):
            errors.append({"section": "voiceCommands", "key": f"{prefix}.service", "message": "须为有效 HA service"})
        if cmd.get("entityMatch") not in (None, "") and "entityMatch" in cmd:
            if not isinstance(cmd["entityMatch"], str):
                errors.append({"section": "voiceCommands", "key": f"{prefix}.entityMatch", "message": "须为字符串"})
        if cmd.get("serviceData") is not None and "serviceData" in cmd:
            if not isinstance(cmd["serviceData"], dict):
                errors.append({"section": "voiceCommands", "key": f"{prefix}.serviceData", "message": "须为对象"})
    return errors


def _validate_voice_server_tts(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    """服务端 TTS（智能管家播报）字段校验。

    这里只拦「明显写错」的值：语速/音调允许带或不带单位（``+10%`` / ``10``），
    因为设置页滑杆和历史数据两种形态都存在；真正解析时由后端归一。
    """
    if "ttsEngine" in payload and payload["ttsEngine"] not in ("edge", "openai", "aliyun"):
        errors.append({"section": section, "key": "ttsEngine", "message": "须为 edge | openai | aliyun"})
    if "ttsRate" in payload and not _TTS_RATE_PATTERN.match(str(payload["ttsRate"] or "").strip()):
        errors.append({"section": section, "key": "ttsRate", "message": "须形如 +10% 或 -5%"})
    if "ttsPitch" in payload and not _TTS_PITCH_PATTERN.match(str(payload["ttsPitch"] or "").strip()):
        errors.append({"section": section, "key": "ttsPitch", "message": "须形如 +2Hz 或 -2Hz"})
    if "ttsApiBase" in payload:
        base = str(payload["ttsApiBase"] or "").strip()
        if base and not base.startswith(("http://", "https://")):
            errors.append({"section": section, "key": "ttsApiBase", "message": "须为 http(s) 地址"})
    if "ttsWorkspaceId" in payload:
        workspace = str(payload["ttsWorkspaceId"] or "").strip()
        # 业务空间 ID 会被拼进请求域名：空值合法（未配置），非空必须是安全字符集
        if workspace and not _TTS_WORKSPACE_PATTERN.match(workspace):
            errors.append(
                {"section": section, "key": "ttsWorkspaceId", "message": "须为字母 / 数字 / 连字符，最长 63 位"}
            )
    if "ttsCircuitSeconds" in payload:
        raw = payload["ttsCircuitSeconds"]
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            errors.append({"section": section, "key": "ttsCircuitSeconds", "message": "须为数字（秒）"})
        elif not (5 <= float(raw) <= 1800):
            errors.append({"section": section, "key": "ttsCircuitSeconds", "message": "须在 5-1800 秒之间"})
    for key in ("ttsVoice", "ttsModel", "ttsApiKey"):
        if key in payload and not isinstance(payload[key], str):
            errors.append({"section": section, "key": key, "message": "须为字符串"})


def _validate_voice(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "sttMode" in payload and payload["sttMode"] not in ("browser", "ha", "auto"):
        errors.append({"section": section, "key": "sttMode", "message": "须为 browser | ha | auto"})
    if "ttsOutputMode" in payload and payload["ttsOutputMode"] not in ("local", "ha", "auto"):
        errors.append({"section": section, "key": "ttsOutputMode", "message": "须为 local | ha | auto"})
    _validate_voice_server_tts(section, payload, errors)
    if "dailyAdvisorSpeakHour" in payload:
        num_in(section, "dailyAdvisorSpeakHour", payload["dailyAdvisorSpeakHour"], 0, 23, errors)
    for k in ("ttsEnabled", "continuousConversation", "agentFallback"):
        if k in payload and not isinstance(payload[k], bool):
            errors.append({"section": section, "key": k, "message": "须为布尔值"})
    if "sttEntityId" in payload:
        validate_optional_entity_id(section, "sttEntityId", payload["sttEntityId"], errors)
    if "wakeWords" in payload:
        ww = payload["wakeWords"]
        if not isinstance(ww, list):
            errors.append({"section": section, "key": "wakeWords", "message": "必须为字符串数组"})
        else:
            for i, w in enumerate(ww):
                if not isinstance(w, str) or not w.strip():
                    errors.append({"section": section, "key": f"wakeWords[{i}]", "message": "唤醒词不能为空"})


def _validate_media_playlists(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    for player_id, val in payload.items():
        if not is_entity_id(player_id):
            errors.append({"section": section, "key": player_id, "message": "播放器键须为合法 entity_id"})
            break
        if not isinstance(val, dict):
            errors.append({"section": section, "key": player_id, "message": "须为 { items, index } 对象"})
            break
        if not isinstance(val.get("items"), list):
            errors.append({"section": section, "key": player_id, "message": "items 须为数组"})
            break
        if "index" in val:
            num_in(section, f"{player_id}.index", val["index"], 0, 10_000, errors)


def _validate_notification(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    for k in ("dndStart", "dndEnd"):
        if k in payload:
            num_in(section, k, payload[k], 0, 23, errors)
    if "maxNotifications" in payload:
        num_in(section, "maxNotifications", payload["maxNotifications"], 1, 10000, errors)
    if "offlineCooldownMin" in payload:
        num_in(section, "offlineCooldownMin", payload["offlineCooldownMin"], 1, 1440, errors)
    if "lowBatteryCooldownMin" in payload:
        num_in(section, "lowBatteryCooldownMin", payload["lowBatteryCooldownMin"], 1, 1440, errors)
    for k in (
        "globalNotifyEnabled",
        "importantNotifyEnabled",
        "offlineNotifyEnabled",
        "lowBatteryNotifyEnabled",
    ):
        if k in payload:
            require_bool(section, k, payload[k], errors)
    _validate_notification_mute(section, payload, errors)


def _validate_notification_mute(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    """按来源静音与免打扰星期（各自独立的分支，抽出来避免抬高 _validate_notification 圈复杂度）。"""
    if "mutedSources" in payload:
        raw = payload["mutedSources"]
        if not isinstance(raw, list) or any(not isinstance(item, str) for item in raw):
            errors.append({"section": section, "key": "mutedSources", "message": "须为字符串数组"})
    if "dndWeekdays" not in payload:
        return
    raw_days = payload["dndWeekdays"]
    bad = not isinstance(raw_days, list) or any(
        not isinstance(item, int) or isinstance(item, bool) or not 0 <= item <= 6 for item in raw_days
    )
    if bad:
        errors.append({"section": section, "key": "dndWeekdays", "message": "须为 0–6 的整数数组（0=周日）"})


def _validate_frigate_person_alarm_modes(section: str, patch: dict[str, Any], errors: list[FieldError]) -> None:
    raw = patch["frigatePersonAlarmModes"]
    if not isinstance(raw, str):
        errors.append(
            {
                "section": section,
                "key": "frigatePersonAlarmModes",
                "message": "须为逗号分隔的布防模式字符串",
            }
        )
        return
    allowed = {"disarmed", "armed_home", "armed_away", "armed_night"}
    if raw.strip() == "none":
        modes: list[str] = []
    else:
        modes = [mode.strip() for mode in raw.split(",") if mode.strip()]
    if any(mode not in allowed for mode in modes):
        errors.append(
            {
                "section": section,
                "key": "frigatePersonAlarmModes",
                "message": "须为 disarmed / armed_home / armed_away / armed_night 的逗号组合，或 none",
            }
        )


def _validate_presence_persons(section: str, patch: dict[str, Any], errors: list[FieldError]) -> None:
    persons = patch["presencePersons"]
    if not isinstance(persons, list):
        errors.append({"section": section, "key": "presencePersons", "message": "须为数组"})
        return
    for index, person_entry in enumerate(persons):
        if not isinstance(person_entry, dict):
            errors.append(
                {
                    "section": section,
                    "key": "presencePersons",
                    "message": f"第 {index + 1} 项须为对象",
                }
            )
            break
        person_name = person_entry.get("name")
        if not isinstance(person_name, str) or not person_name.strip():
            errors.append(
                {
                    "section": section,
                    "key": "presencePersons",
                    "message": f"第 {index + 1} 项 name 须为非空字符串",
                }
            )
            break
        entity_ids = person_entry.get("entityIds")
        if (
            not isinstance(entity_ids, list)
            or len(entity_ids) == 0
            or any(not isinstance(entity_id, str) or not entity_id.strip() for entity_id in entity_ids)
        ):
            errors.append(
                {
                    "section": section,
                    "key": "presencePersons",
                    "message": f"第 {index + 1} 项 entityIds 须为非空字符串数组",
                }
            )
            break


def _validate_away_sim_interval_minmax(
    section: str,
    patch: dict[str, Any],
    errors: list[FieldError],
    context: dict[str, Any] | None,
) -> None:
    interval = patch["awaySimIntervalMinMax"]
    if not isinstance(interval, dict):
        errors.append({"section": section, "key": "awaySimIntervalMinMax", "message": "必须为对象"})
        return
    if "min" in interval:
        num_in(section, "awaySimIntervalMinMax.min", interval["min"], 1, 120, errors)
    if "max" in interval:
        num_in(section, "awaySimIntervalMinMax.max", interval["max"], 1, 180, errors)
    ctx_sec = context.get("security") if isinstance(context, dict) else None
    ctx_interval = ctx_sec.get("awaySimIntervalMinMax") if isinstance(ctx_sec, dict) else None
    ctx_min_max = ctx_interval if isinstance(ctx_interval, dict) else None
    min_bound = interval.get("min") if "min" in interval else (ctx_min_max or {}).get("min")
    max_bound = interval.get("max") if "max" in interval else (ctx_min_max or {}).get("max")
    if min_bound is not None and max_bound is not None:
        try:
            min_num = float(min_bound)
            max_num = float(max_bound)
            if min_num > max_num:
                errors.append(
                    {
                        "section": section,
                        "key": "awaySimIntervalMinMax",
                        "message": "最小间隔须小于或等于最大间隔",
                    }
                )
        except (TypeError, ValueError):  # fmt: skip
            pass


def _validate_alert_channels(section: str, patch: dict[str, Any], errors: list[FieldError]) -> None:
    channels = patch["alertChannels"]
    if not isinstance(channels, list):
        errors.append({"section": section, "key": "alertChannels", "message": "须为数组"})
        return
    allowed_channels = {"in_app", "email", "webpush", "wecom"}
    for channel in channels:
        if not isinstance(channel, str) or channel not in allowed_channels:
            errors.append(
                {
                    "section": section,
                    "key": "alertChannels",
                    "message": "每项须为 in_app / email / webpush / wecom 之一",
                }
            )
            break


def _validate_security(
    section: str, payload: dict[str, Any], errors: list[FieldError], context: dict[str, Any] | None
) -> None:
    if "sensorAlertCooldownSec" in payload:
        num_in(section, "sensorAlertCooldownSec", payload["sensorAlertCooldownSec"], 0, 86400, errors)
    if "awayConfirmMin" in payload:
        num_in(section, "awayConfirmMin", payload["awayConfirmMin"], 1, 120, errors)
    if "homeConfirmMin" in payload:
        num_in(section, "homeConfirmMin", payload["homeConfirmMin"], 0, 120, errors)
    if "emergencyCooldownSec" in payload:
        num_in(section, "emergencyCooldownSec", payload["emergencyCooldownSec"], 0, 86400, errors)
    _validate_grace_seconds(section, payload, errors)
    if "hazardAutoActions" in payload:
        require_bool(section, "hazardAutoActions", payload["hazardAutoActions"], errors)
    if "configCacheTtlMs" in payload:
        num_in(section, "configCacheTtlMs", payload["configCacheTtlMs"], 1000, 3_600_000, errors)
    if "frigateMaxEvents" in payload:
        num_in(section, "frigateMaxEvents", payload["frigateMaxEvents"], 1, 500, errors)
    if "frigateDedupMs" in payload:
        num_in(section, "frigateDedupMs", payload["frigateDedupMs"], 1000, 600_000, errors)
    if "frigatePersonAlarmModes" in payload:
        _validate_frigate_person_alarm_modes(section, payload, errors)
    if "awaySimBrightnessMin" in payload:
        num_in(section, "awaySimBrightnessMin", payload["awaySimBrightnessMin"], 1, 100, errors)
    if "awaySimBrightnessRange" in payload:
        num_in(section, "awaySimBrightnessRange", payload["awaySimBrightnessRange"], 0, 100, errors)
    if "presencePersons" in payload:
        _validate_presence_persons(section, payload, errors)
    for k in (
        "requireConfiguredPersons",
        "mmWaveFusePresence",
        "autoArmOnEveryoneLeft",
        "autoUpgradeToAwayOnEveryoneLeft",
        "calendarArmOnAway",
        "calendarUpgradeToAway",
        "presenceRequireAllAway",
        "autoDisarmOnFirstHome",
        "linkAwaySimOnArmAway",
        "linkHomeModeOnSecurityChange",
    ):
        if k in payload:
            require_bool(section, k, payload[k], errors)
    if payload.get("awaySimIntervalMinMax") is not None and "awaySimIntervalMinMax" in payload:
        _validate_away_sim_interval_minmax(section, payload, errors, context)
    if "alertChannels" in payload:
        _validate_alert_channels(section, payload, errors)
    if "alertChannelsExplicit" in payload:
        require_bool(section, "alertChannelsExplicit", payload["alertChannelsExplicit"], errors)
    if "alertBypassDnd" in payload:
        require_bool(section, "alertBypassDnd", payload["alertBypassDnd"], errors)


def _validate_grace_seconds(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    """撤离宽限与进入延时：都是 0–600 秒，抽出来避免给 ``_validate_security`` 再添分支。"""
    for key in ("armExitGraceSeconds", "entryDelaySeconds"):
        if key in payload:
            num_in(section, key, payload[key], 0, 600, errors)


def _validate_water(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "anomalyCooldownMin" in payload:
        num_in(section, "anomalyCooldownMin", payload["anomalyCooldownMin"], 1, 1440, errors)
    for key in ("mainValveEntityId", "meterEntityId", "flowEntityId"):
        if key in payload:
            validate_optional_entity_id(section, key, payload[key], errors)
    if "longFlowMinutes" in payload:
        num_in(section, "longFlowMinutes", payload["longFlowMinutes"], 1, 720, errors)
    if "longFlowRateLpm" in payload:
        num_in(section, "longFlowRateLpm", payload["longFlowRateLpm"], 0.05, 100, errors)
    if "dailyAnomalyRatio" in payload:
        num_in(section, "dailyAnomalyRatio", payload["dailyAnomalyRatio"], 1.2, 20, errors)
    if "usageLearningDays" in payload:
        num_in(section, "usageLearningDays", payload["usageLearningDays"], 3, 30, errors)


def _validate_iaq(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "moldAlertCooldownMin" in payload:
        num_in(section, "moldAlertCooldownMin", payload["moldAlertCooldownMin"], 1, 1440, errors)
    if "moldHumidityThreshold" in payload:
        num_in(section, "moldHumidityThreshold", payload["moldHumidityThreshold"], 30, 95, errors)
    if "moldHoldMinutes" in payload:
        num_in(section, "moldHoldMinutes", payload["moldHoldMinutes"], 5, 1440, errors)
    if "pm25Threshold" in payload:
        num_in(section, "pm25Threshold", payload["pm25Threshold"], 1, 1000, errors)
    if "co2Threshold" in payload:
        num_in(section, "co2Threshold", payload["co2Threshold"], 400, 10000, errors)


def _validate_circadian(section: str, payload: dict[str, Any], errors: list[FieldError]) -> None:
    if "weatherEntityId" in payload:
        validate_optional_entity_id(section, "weatherEntityId", payload["weatherEntityId"], errors)
    if "enabled" in payload:
        require_bool(section, "enabled", payload["enabled"], errors)
    if "applyBrightness" in payload:
        require_bool(section, "applyBrightness", payload["applyBrightness"], errors)
    if "lightEntityIds" in payload:
        from .core import validate_entity_id_list

        validate_entity_id_list(section, "lightEntityIds", payload["lightEntityIds"], errors)
    if "dayKelvin" in payload:
        num_in(section, "dayKelvin", payload["dayKelvin"], 2000, 10000, errors)
    if "nightKelvin" in payload:
        num_in(section, "nightKelvin", payload["nightKelvin"], 1800, 6500, errors)
    if "nightBrightnessPct" in payload:
        num_in(section, "nightBrightnessPct", payload["nightBrightnessPct"], 1, 100, errors)
