"""快路径解析服务（免 LLM 直接控制）。"""

from __future__ import annotations

import asyncio
import logging
import math
import re
import time
import unicodedata
from typing import Any

from .area_service import AgentAreaService
from .config_service import AgentConfigService
from .lang_template_service import LangTemplateService
from ..tools.high_risk_denylist import SceneVoiceControlGate, is_scene_voice_allowed
from ....platform.core.entity.entity_domain import get_entity_domain
from ....platform.core.runtime.config_events import CONFIG_UPDATED

# ===== fast_path_attributes.py =====
#: 中文数字 → 阿拉伯数字（只覆盖常见调整幅度）

#: 灯光亮度绝对值：「客厅灯亮度调到 50%」
_BRIGHTNESS_SET = re.compile(
    r"^(?P<target>.*?)(?:的)?(?:亮度)?(?:调到|设为|设置|调成|调至)\s*(?P<value>\d{1,3})\s*(?:%|百分比)?$"
)
#: 灯光亮度相对调整：「调亮一点 / 太暗了」
_BRIGHTNESS_REL = re.compile(r"(调亮|亮一点|亮一些|太暗了|调暗|暗一点|暗一些|太亮了)")
#: 色温绝对值：「色温调到 4000K」
_COLOR_TEMP_SET = re.compile(r"(?:色温)?(?:调到|设为|设置|调成|调至)\s*(?P<value>\d{3,5})\s*[kK]\s*$")
#: 色温相对调整：「暖一点 / 冷一点」
_COLOR_TEMP_REL = re.compile(r"(调暖|暖一点|暖一些|调冷|冷一点|冷一些)")
#: 窗帘位置：「窗帘开到 30% / 打开一半」
_COVER_POSITION = re.compile(
    r"^(?P<target>.*?)(?:窗帘|遮光帘|卷帘|百叶窗|帘子)?"
    r"(?:开到|调到|设为|设置|调成|调至|打开到)\s*(?P<value>\d{1,3})\s*%?$"
)
#: 窗帘半开
_COVER_HALF = re.compile(r"(一半|半开)")
#: 风扇百分比：「风扇调到 60%」
_FAN_PERCENT = re.compile(r"(?:风速|风扇)(?:调到|设为|调成|调至|开到)?\s*(?P<value>\d{1,3})\s*%")
#: 风扇档位：「风速调到 3 档」
_FAN_LEVEL = re.compile(r"(?:风速|风扇)(?:调到|设为|调成|调至)?\s*(?P<level>[一二三四五1-5])\s*档")
#: 风扇相对调整：「风大一点 / 调小」
_FAN_REL = re.compile(r"(风大一点|风小一点|风速调大|风速调小|风量大一点|风量小一点)")
#: 空调模式
_CLIMATE_MODES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"制冷|冷风"), "cool"),
    (re.compile(r"制热|加热|暖风"), "heat"),
    (re.compile(r"除湿"), "dry"),
    (re.compile(r"送风"), "fan_only"),
    (re.compile(r"自动"), "auto"),
)
#: 温度相对调整：「调高两度 / 低一点」
_TEMP_REL = re.compile(
    r"(?:温度)?(调高|调低|升高|降低|高一点|低一点|高一些|低一些)\s*(?P<delta>\d+|[一二两三四五])?\s*[度°]?"
)


class AttributeFastPathMixin:
    """确定性属性控制（宿主需提供 ``_resolve_single_device`` / ``_entity_attributes`` 等）。"""

    _state_store: Any = None
    _strip_target_prefix: Any = None
    _resolve_single_device: Any = None
    _entity_attributes: Any = None
    _entity_state: Any = None

    async def _try_parse_light_brightness(
        self, cleaned: str, original_text: str, hints: list[str] | None
    ) -> dict[str, Any] | None:
        """灯光亮度（绝对值 / 相对调整）。"""
        has_light = "灯" in cleaned or "亮度" in cleaned
        hinted_light = any(str(eid).startswith("light.") for eid in (hints or []))
        if not (has_light or hinted_light):
            return None

        match = _BRIGHTNESS_SET.search(cleaned)
        if match:
            value = int(match.group("value"))
            if not 1 <= value <= 100:
                return None
            target = self._strip_target_prefix(match.group("target"))
            entity_id = await self._resolve_single_device(target, "light", hints)
            if not entity_id:
                return None
            logger.info('快路径命中(亮度): "%s" → %s %s%%', original_text, entity_id, value)
            return {
                "kind": "tool",
                "tool": "set_light_brightness",
                "args": {"entity_id": entity_id, "brightness": value},
                "summary": f"把亮度调到 {value}%",
            }

        match = _BRIGHTNESS_REL.search(cleaned)
        if match:
            target = self._strip_target_prefix(cleaned[: match.start()])
            entity_id = await self._resolve_single_device(target, "light", hints)
            if not entity_id:
                return None
            attributes = self._entity_attributes(entity_id)
            raw = attributes.get("brightness")
            if isinstance(raw, (int, float)):
                current = round(float(raw) / 255 * 100)
            else:
                current = 100 if self._entity_state(entity_id) == "on" else 0
            step = 20
            up = match.group(0) in ("调亮", "亮一点", "亮一些", "太暗了")
            value = max(1, min(100, current + step if up else current - step))
            logger.info('快路径命中(相对亮度): "%s" → %s %s%%', original_text, entity_id, value)
            return {
                "kind": "tool",
                "tool": "set_light_brightness",
                "args": {"entity_id": entity_id, "brightness": value},
                "summary": f"把亮度调到 {value}%",
            }
        return None

    async def _try_parse_color_temp(
        self, cleaned: str, original_text: str, hints: list[str] | None
    ) -> dict[str, Any] | None:
        """灯光色温（K 绝对值 / 暖冷相对调整）。"""
        if "色温" not in cleaned and not _COLOR_TEMP_REL.search(cleaned):
            return None

        match = _COLOR_TEMP_SET.search(cleaned)
        if match:
            kelvin = int(match.group("value"))
            if not 2000 <= kelvin <= 6500:
                return None
            target = self._strip_target_prefix(
                cleaned[: cleaned.find("色温")] if "色温" in cleaned else cleaned[: match.start()]
            )
            entity_id = await self._resolve_single_device(target, "light", hints)
            if not entity_id:
                return None
            logger.info('快路径命中(色温): "%s" → %s %sK', original_text, entity_id, kelvin)
            return {
                "kind": "device",
                "service": "turn_on",
                "entityId": entity_id,
                "serviceData": {"color_temp_kelvin": kelvin},
                "summary": f"把色温调到 {kelvin}K",
            }

        match = _COLOR_TEMP_REL.search(cleaned)
        if not match:
            return None
        target = self._strip_target_prefix(cleaned[: match.start()])
        entity_id = await self._resolve_single_device(target, "light", hints)
        if not entity_id:
            return None
        attributes = self._entity_attributes(entity_id)
        kelvin = attributes.get("color_temp_kelvin")
        if not isinstance(kelvin, (int, float)):
            mired = attributes.get("color_temp")
            kelvin = 1_000_000 / float(mired) if isinstance(mired, (int, float)) and mired else 3500
        warm = match.group(0) in ("调暖", "暖一点", "暖一些")
        value = max(2000, min(6500, int(kelvin) - 500 if warm else int(kelvin) + 500))
        logger.info('快路径命中(相对色温): "%s" → %s %sK', original_text, entity_id, value)
        return {
            "kind": "device",
            "service": "turn_on",
            "entityId": entity_id,
            "serviceData": {"color_temp_kelvin": value},
            "summary": f"把色温调到 {value}K",
        }

    async def _try_parse_cover_position(
        self, cleaned: str, original_text: str, hints: list[str] | None
    ) -> dict[str, Any] | None:
        """窗帘位置（0-100），支持「打开一半」。"""
        if not ("窗帘" in cleaned or "帘" in cleaned):
            return None

        match = _COVER_POSITION.search(cleaned)
        if match:
            position = int(match.group("value"))
        else:
            half = _COVER_HALF.search(cleaned)
            if not half:
                return None
            position = 50
            match = half
        if not 0 <= position <= 100:
            return None
        target = self._strip_target_prefix(cleaned[: match.start()])
        entity_id = await self._resolve_single_device(target, "cover", hints)
        if not entity_id:
            return None
        logger.info('快路径命中(窗帘位置): "%s" → %s %s%%', original_text, entity_id, position)
        return {
            "kind": "tool",
            "tool": "set_cover_position",
            "args": {"entity_id": entity_id, "position": position},
            "summary": f"把窗帘调到 {position}%",
        }

    async def _try_parse_fan(self, cleaned: str, original_text: str, hints: list[str] | None) -> dict[str, Any] | None:
        """风扇风速（百分比 / 档位 / 相对调整）。"""
        if "风扇" not in cleaned and "风速" not in cleaned and "风量" not in cleaned:
            return None

        match = _FAN_PERCENT.search(cleaned) or _FAN_LEVEL.search(cleaned)
        if match:
            if match.re is _FAN_LEVEL:
                level = match.group("level")
                value = (_CN_DIGITS.get(level) or int(level)) * 20
            else:
                value = int(match.group("value"))
            if not 1 <= value <= 100:
                return None
            target = self._strip_target_prefix(cleaned[: match.start()])
            entity_id = await self._resolve_single_device(target, "fan", hints)
            if not entity_id:
                return None
            logger.info('快路径命中(风速): "%s" → %s %s%%', original_text, entity_id, value)
            return {
                "kind": "device",
                "service": "set_percentage",
                "entityId": entity_id,
                "serviceData": {"percentage": value},
                "summary": f"把风速调到 {value}%",
            }

        match = _FAN_REL.search(cleaned)
        if not match:
            return None
        target = self._strip_target_prefix(cleaned[: match.start()])
        entity_id = await self._resolve_single_device(target, "fan", hints)
        if not entity_id:
            return None
        raw = self._entity_attributes(entity_id).get("percentage")
        current = int(raw) if isinstance(raw, (int, float)) else (50 if self._entity_state(entity_id) == "on" else 0)
        up = "大" in match.group(0)
        value = max(1, min(100, current + (20 if up else -20)))
        logger.info('快路径命中(相对风速): "%s" → %s %s%%', original_text, entity_id, value)
        return {
            "kind": "device",
            "service": "set_percentage",
            "entityId": entity_id,
            "serviceData": {"percentage": value},
            "summary": f"把风速调到 {value}%",
        }

    async def _try_parse_climate_mode(
        self, cleaned: str, original_text: str, hints: list[str] | None
    ) -> dict[str, Any] | None:
        """空调模式：制冷 / 制热 / 除湿 / 送风 / 自动。"""
        climate_keywords = ("空调", "冷气", "暖气", "hvac")
        if not any(word in cleaned for word in climate_keywords):
            return None
        for pattern, mode in _CLIMATE_MODES:
            match = pattern.search(cleaned)
            if not match:
                continue
            # 模式词必须落在句尾（允许「制冷模式」），避免「自动打开…」被误判
            tail = cleaned[match.end() :].strip()
            if tail not in ("", "模式"):
                continue
            target = self._strip_target_prefix(cleaned[: match.start()])
            target = target.replace("空调", "").replace("的", "").strip()
            entity_id = await self._resolve_single_device(target, "climate", hints)
            if not entity_id:
                return None
            logger.info('快路径命中(空调模式): "%s" → %s %s', original_text, entity_id, mode)
            return {
                "kind": "device",
                "service": "set_hvac_mode",
                "entityId": entity_id,
                "serviceData": {"hvac_mode": mode},
                "summary": f"切换到 {mode} 模式",
            }
        return None

    async def _try_parse_relative_temperature(
        self, cleaned: str, original_text: str, hints: list[str] | None
    ) -> dict[str, Any] | None:
        """温度相对调整：「调高两度 / 低一点」。"""
        match = _TEMP_REL.search(cleaned)
        if not match:
            return None
        if "音量" in cleaned:
            return None
        if not ("空调" in cleaned or "温度" in cleaned or "冷气" in cleaned or "暖气" in cleaned):
            return None
        target = self._strip_target_prefix(cleaned[: match.start()])
        target = target.replace("空调", "").replace("温度", "").strip()
        entity_id = await self._resolve_single_device(target, "climate", hints)
        if not entity_id:
            return None
        attributes = self._entity_attributes(entity_id)
        current = attributes.get("temperature")
        if not isinstance(current, (int, float)):
            return None
        raw_delta = match.group("delta")
        delta = _CN_DIGITS.get(raw_delta or "", 0) or (int(raw_delta) if raw_delta and raw_delta.isdigit() else 1)
        up = match.group(1) in ("调高", "升高", "高一点", "高一些")
        value = max(10, min(35, round(float(current) + (delta if up else -delta))))
        logger.info('快路径命中(相对温度): "%s" → %s %s°C', original_text, entity_id, value)
        return {
            "kind": "device",
            "service": "set_temperature",
            "entityId": entity_id,
            "serviceData": {"temperature": value},
            "summary": f"温度调到 {value}°C",
        }


# ===== fast_path_media.py =====
#: 媒体动作（顺序敏感：先匹配「暂停播放」再匹配「播放」）
MEDIA_ACTIONS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"暂停(播放)?"), "pause"),
    (re.compile(r"(继续|恢复|接着)(播放)?"), "play"),
    (re.compile(r"停止(播放)?"), "stop"),
    (re.compile(r"(下一首|下一曲|下一集|切歌)"), "next"),
    (re.compile(r"(上一首|上一曲|上一集)"), "previous"),
)
#: 媒体音量绝对值：「音量调到 40%」
MEDIA_VOLUME = re.compile(r"音量(?:调到|设为|设置|调成|调至|开到)?\s*(?P<value>\d{1,3})\s*%?")
#: 媒体音量相对调整：「音量调大 / 小一点」
MEDIA_VOLUME_REL = re.compile(r"音量(调大|大一点|大一些|调小|小一点|小一些)")

#: 电视应用：「打开电视上的 Netflix」/「在电视上打开 B站」
TV_APP_PATTERNS = (
    re.compile(r"^(?:在)?(?:电视|苹果电视|apple\s*tv)\s*上\s*(?:打开|开启|启动|播放)\s*(.+?)$", re.IGNORECASE),
    re.compile(r"^(?:打开|开启|启动|播放)\s*(?:电视|苹果电视|apple\s*tv)\s*上的?\s*(.+?)$", re.IGNORECASE),
)
#: 含这些词的句子属于规则 / 延时，不是「现在打开应用」
TV_APP_BLOCKERS = re.compile(r"分钟|小时|稍后|明天|如果|以后|之后|然后|[,，;；]")
TV_APP_INVALID_NAMES = frozenset({"机", "的", "上", "一下", "吧", "谢谢"})

#: 点歌口令
MUSIC_REQUEST = re.compile(r"^(?:点歌|点播|播放歌曲|播放音乐|播放一首)\s*[《<]?(?P<track>.+?)[》>]?$")
MUSIC_QUOTED = re.compile(r"^播放[《<](?P<track>.+?)[》>]$")
#: 带房间限定的点歌：「在客厅点歌 稻香」「卧室播放歌曲 晴天」
MUSIC_ROOM_REQUEST = re.compile(
    r"^(?:在)?(?P<room>[^，。,.!?《<]{1,12}?)(?:里|中|的)?\s*"
    r"(?:点歌|点播|播放歌曲|播放音乐|播放一首)\s*[《<]?(?P<track>.+?)[》>]?$"
)
#: 房间词里常见的非房间前缀（避免把「给我」当成房间）
_MUSIC_ROOM_STOPWORDS = ("给我", "帮我", "请", "麻烦", "替我", "来一首", "来首")
#: 点歌时排除的规则 / 延时词
_MUSIC_BLOCKERS = ("每天", "每次", "如果", "分钟", "小时", "明天", "之后", "提醒")

#: 媒体 kind 推断：说「电视」时优先 tv / apple_tv；说「音箱」时优先 speaker / receiver
_MEDIA_TV_WORDS = ("电视", "apple tv", "appletv", "苹果电视")
_MEDIA_SPEAKER_WORDS = ("音箱", "音响", "speaker", "homepod", "功放", "回音壁", "soundbar")


def normalize_app_name(value: str) -> str:
    """应用名归一：NFKC + 去空白 + 小写（与设备画像的 app 比较口径一致）。"""
    return unicodedata.normalize("NFKC", str(value or "")).replace(" ", "").strip().lower()


def strip_play_politeness(text: str) -> str:
    """点歌专用礼貌前缀：``请 / 帮我 / 麻烦 / 给我``（不影响其它快路径的既有前缀表）。"""
    return re.sub(r"^(?:请|帮我|麻烦|给我|替我)\s*", "", str(text or "").strip())


class MediaFastPathMixin:
    """媒体相关解析器（宿主需提供 ``_resolve_single_device`` / ``_entity_attributes`` 等）。"""

    _state_store: Any = None
    _device_profiles: Any = None
    _strip_target_prefix: Any = None
    _resolve_single_device: Any = None
    _entity_attributes: Any = None
    _get_areas: Any = None

    @staticmethod
    def _media_kinds_of(text: str) -> tuple[str, ...] | None:
        """从用户措辞推断媒体 kind（电视 vs 音箱）；都没有提及时返回 None（不收窄）。"""
        lowered = str(text or "").lower()
        if any(word in lowered for word in _MEDIA_TV_WORDS):
            return ("tv", "apple_tv")
        if any(word in lowered for word in _MEDIA_SPEAKER_WORDS):
            return ("speaker", "receiver")
        return None

    async def _try_parse_media(
        self, cleaned: str, original_text: str, hints: list[str] | None
    ) -> dict[str, Any] | None:
        """媒体控制：播放 / 暂停 / 切歌 / 音量。"""
        media_words = ("电视", "音响", "音箱", "播放器", "媒体", "音乐")
        hinted_media = any(str(eid).startswith("media_player.") for eid in (hints or []))
        if not (any(word in cleaned for word in media_words) or hinted_media):
            return None
        kinds = self._media_kinds_of(cleaned)

        for pattern, action in MEDIA_ACTIONS:
            match = pattern.search(cleaned)
            if not match:
                continue
            target = self._strip_target_prefix(cleaned[: match.start()])
            entity_id = await self._resolve_single_device(target, "media_player", hints, kinds=kinds)
            if not entity_id:
                return None
            logger.info('快路径命中(媒体): "%s" → %s %s', original_text, entity_id, action)
            return {
                "kind": "tool",
                "tool": "media_control",
                "args": {"entity_id": entity_id, "action": action},
                "summary": f"媒体 {action}",
            }

        match = MEDIA_VOLUME_REL.search(cleaned)
        if match:
            target = self._strip_target_prefix(cleaned[: match.start()])
            entity_id = await self._resolve_single_device(target, "media_player", hints, kinds=kinds)
            if not entity_id:
                return None
            raw = self._entity_attributes(entity_id).get("volume_level")
            current = float(raw) if isinstance(raw, (int, float)) else 0.3
            up = "大" in match.group(0)
            volume = max(0.0, min(1.0, current + (0.1 if up else -0.1)))
            logger.info('快路径命中(相对音量): "%s" → %s %.0f%%', original_text, entity_id, volume * 100)
            return {
                "kind": "tool",
                "tool": "media_control",
                "args": {"entity_id": entity_id, "action": "volume", "volume": round(volume, 2)},
                "summary": f"音量调到 {round(volume * 100)}%",
            }

        match = MEDIA_VOLUME.search(cleaned)
        if match:
            value = int(match.group("value"))
            if not 0 <= value <= 100:
                return None
            target = self._strip_target_prefix(cleaned[: match.start()])
            entity_id = await self._resolve_single_device(target, "media_player", hints, kinds=kinds)
            if not entity_id:
                return None
            logger.info('快路径命中(音量): "%s" → %s %s%%', original_text, entity_id, value)
            return {
                "kind": "tool",
                "tool": "media_control",
                "args": {"entity_id": entity_id, "action": "volume", "volume": round(value / 100, 2)},
                "summary": f"音量调到 {value}%",
            }
        return None

    async def _try_parse_tv_app(self, text: str, hints: list[str] | None = None) -> dict[str, Any] | None:
        """打开电视上的某个应用：``打开电视上的 Netflix`` / ``在电视上打开 B站``。

        目标优先级：会话临时选择 → 房间默认 → ``source_list`` 唯一含该 app 的画像 → 唯一画像。
        含时间 / 条件词（``分钟``、``以后``…）一律跳过，避免把规则当动作。
        """
        if self._device_profiles is None:
            return None
        room_name, cleaned = await self._split_tv_app_room(text)
        match = self._match_tv_app_text(cleaned)
        if match is None:
            return None
        app = match.strip(" 《》<>\"'")
        if not app or len(app) > 80 or app in TV_APP_INVALID_NAMES:
            return None
        candidates = await self._tv_app_candidates(app, hints, room_name)
        if isinstance(candidates, list):
            if len(candidates) == 1:
                entity_id, name = candidates[0]
                logger.info('快路径命中(电视应用): "%s" → %s/%s', text, name, app)
                return {
                    "kind": "tool",
                    "tool": "media_control",
                    "args": {"action": "open_tv_app", "entity_id": entity_id, "app": app},
                }
            return {
                "kind": "ambiguous",
                "reason": "tv_app_ambiguous",
                "roomName": room_name or "",
                "action": "on",
                "candidates": [name for _, name in candidates[:5]],
            }
        # 无可用目标（画像为空 / 读取失败 / 指定房间没有电视）：交给 LLM，不猜
        return None

    async def _split_tv_app_room(self, text: str) -> tuple[str | None, str]:
        """剥离房间限定：「在客厅的电视上打开 Netflix」「打开卧室电视上的 Netflix」。

        房间名来自 HA 区域名（长名优先），只认「紧挨着电视」的那一次出现 —— 否则
        「打开小客厅灯」这类句子里的房间名会把无关指令改写掉。
        """
        raw = str(text or "").strip()
        try:
            areas = await self._get_areas()
        except Exception as exc:
            logger.debug("读取房间失败: %s", exc)
            return None, raw
        for area in sorted(areas, key=lambda item: -len(str(item.get("name") or ""))):
            name = str(area.get("name") or "").strip()
            if not name:
                continue
            identifier = str(area.get("id") or name)
            index = raw.find(name)
            while index != -1:
                rest = raw[index + len(name) :].lstrip("的")
                if rest.lower().startswith(("电视", "苹果电视", "apple tv", "appletv")):
                    stripped = (raw[:index] + rest).strip()
                    return identifier, stripped
                index = raw.find(name, index + 1)
        return None, raw

    @staticmethod
    def _match_tv_app_text(text: str) -> str | None:
        cleaned = str(text or "").strip()
        if not cleaned or TV_APP_BLOCKERS.search(cleaned):
            return None
        for pattern in TV_APP_PATTERNS:
            match = pattern.match(cleaned)
            if match:
                return match.group(1).strip()
        return None

    async def _tv_app_candidates(
        self, app: str, hints: list[str] | None, room: str | None = None
    ) -> list[tuple[str, str]] | dict[str, Any]:
        """返回候选 ``[(entityId, name)]``；无可用目标时返回带 ``error`` 的字典。"""
        try:
            profiles = await asyncio.to_thread(self._device_profiles.list)
        except Exception as exc:
            logger.debug("读取设备画像失败: %s", exc)
            return {"error": "profile_unavailable"}
        tv_like = [
            item
            for item in (profiles or [])
            if isinstance(item, dict) and item.get("kind") in ("apple_tv", "tv") and item.get("usable")
        ]
        if room:
            # 指定了房间就只在该房间内选：跨房间兜底等于控制错设备。
            tv_like = [
                item
                for item in tv_like
                if str(item.get("areaId") or "") == room or str(item.get("areaName") or "") == room
            ]
            if not tv_like:
                logger.info("电视应用: 房间 %s 内没有可用电视，交回 LLM", room)
                return {"error": "room_no_tv"}
        hinted = [eid for eid in (hints or []) if str(eid).startswith("media_player.")]
        if len(hinted) == 1:
            hit = next((item for item in tv_like if item.get("entityId") == hinted[0]), None)
            if hit is not None:
                return [(str(hit["entityId"]), str(hit.get("name") or hit["entityId"]))]
        # 只有一台电视明确列出了这个应用时，它比「房间默认」更精确。
        with_source = [item for item in tv_like if self._source_list_has(item.get("entityId"), app)]
        if len(with_source) == 1:
            return [(str(with_source[0]["entityId"]), str(with_source[0].get("name") or with_source[0]["entityId"]))]
        default_target = await self._tv_default_target(tv_like)
        if default_target is not None:
            return [(str(default_target["entityId"]), str(default_target.get("name") or default_target["entityId"]))]
        chosen = with_source or tv_like
        return [(str(item["entityId"]), str(item.get("name") or item["entityId"])) for item in chosen]

    async def _tv_default_target(self, tv_like: list[dict[str, Any]]) -> dict[str, Any] | None:
        """房间默认设备里唯一的电视 / Apple TV；多条默认时不擅自替用户选。"""
        try:
            defaults = await asyncio.to_thread(self._device_profiles.defaults)
        except Exception as exc:
            logger.debug("读取房间默认设备失败: %s", exc)
            return None
        ids = {
            str(row.get("entityId"))
            for row in (defaults or [])
            if isinstance(row, dict) and row.get("kind") in ("tv", "apple_tv") and row.get("entityId")
        }
        matched = [item for item in tv_like if str(item.get("entityId")) in ids]
        return matched[0] if len(matched) == 1 else None

    def _source_list_has(self, entity_id: Any, app: str) -> bool:
        sources = self._entity_attributes(str(entity_id or "")).get("source_list")
        if not isinstance(sources, list):
            return False
        target = normalize_app_name(app)
        return any(normalize_app_name(str(item)) == target for item in sources)

    async def _try_parse_music_request(self, text: str) -> dict[str, Any] | None:
        """点歌：「点歌 稻香」「在客厅点歌 稻香」「播放歌曲 周杰伦的稻香」。

        动态意图（「每天」「分钟后」）在 ``try_parse`` 入口已由 IntentGate / 长度约束挡住；
        这里再排一次时间/条件词，避免把规则当成点歌。房间限定会解析成 ``area_id``，
        多房间各配了默认音箱时不再反问「在哪个房间」。
        """
        cleaned = strip_play_politeness(text)
        if any(word in cleaned for word in _MUSIC_BLOCKERS):
            return None
        matched = self._match_music_case(cleaned)
        if matched is None:
            return None
        body, room_text = matched
        parts = self._split_music_body(body)
        if parts is None:
            return None
        artist, track = parts
        args: dict[str, Any] = {"action": "play_music", "artist": artist, "track": track}
        if room_text:
            area_id = await self._resolve_area_id(room_text)
            if area_id:
                args["area_id"] = area_id
        return {"kind": "tool", "tool": "media_control", "args": args}

    @staticmethod
    def _match_music_case(cleaned: str) -> tuple[str, str] | None:
        """返回 ``(曲目片段, 房间词)``；不是点歌口令返回 ``None``。"""
        match = MUSIC_QUOTED.match(cleaned)
        if match is not None:
            return match.group("track").strip(), ""
        room_match = MUSIC_ROOM_REQUEST.match(cleaned)
        if room_match is not None:
            room_text = room_match.group("room").strip()
            if any(word in room_text for word in _MUSIC_ROOM_STOPWORDS):
                room_text = ""
            return room_match.group("track").strip(), room_text
        plain = MUSIC_REQUEST.match(cleaned)
        return (plain.group("track").strip(), "") if plain is not None else None

    @staticmethod
    def _split_music_body(body: str) -> tuple[str, str] | None:
        """把「周杰伦的稻香」拆成 ``(artist, track)``；空曲目或过长返回 ``None``。"""
        if not body or len(body) > 80:
            return None
        artist = ""
        track = body
        for separator in ("的《", "的", " - ", "—"):
            if separator in body:
                artist, track = body.split(separator, 1)
                track = track.strip(" 《》<>")
                break
        track = track.strip()
        return (artist.strip(), track) if track else None

    async def _resolve_area_id(self, text: str) -> str:
        """房间名 → area id（长名优先；识别不到返回空串，由后端给「请说明房间」）。"""
        try:
            areas = await self._get_areas()
        except Exception as exc:
            logger.debug("点歌解析房间失败: %s", exc)
            return ""
        lowered = str(text or "").lower()
        for area in sorted(areas, key=lambda item: -len(str(item.get("name") or ""))):
            name = str(area.get("name") or "").strip()
            if name and (name.lower() == lowered or name.lower() in lowered or lowered in name.lower()):
                return str(area.get("id") or name)
        return ""


# ===== fast_path_profile.py =====
def _normalize_target(value: str) -> str:
    """设备名 / 别名比较口径：小写并去掉空白、下划线、连字符。"""
    return re.sub(r"[\s_-]+", "", str(value or "").lower())


def _name_hit(name: str, text: str) -> bool:
    """设备名是否与描述互相包含（归一后比较；短名不参与避免误判）。"""
    needle = _normalize_target(text)
    target = _normalize_target(name)
    if len(target) < 2 or len(needle) < 2:
        return False
    return target in needle or needle in target


def _as_number(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):  # fmt: skip
        logger.debug("温度属性不是数字: %r", value)
        return None
    return number if math.isfinite(number) else None


def _temperature_in_range(attributes: dict[str, Any], value: int) -> bool:
    """温度是否落在实体的 min_temp / max_temp 内；属性缺失时 fail-open。"""
    minimum = _as_number(attributes.get("min_temp"))
    maximum = _as_number(attributes.get("max_temp"))
    if minimum is not None and value < minimum:
        return False
    return not (maximum is not None and value > maximum)


class ProfileFastPathMixin:
    """宿主需提供房间 / 实体查询与画像、状态库。"""

    _device_profiles: Any = None
    _state_store: Any = None
    _get_areas: Any = None
    _get_areas_with_entities: Any = None
    _resolve_room: Any = None
    _get_room_devices: Any = None
    _entity_attributes: Any = None
    #: 语言模板（``_L`` 由宿主提供为 property）
    _L: Any = None

    async def _room_alias_hit(self, hint: str, devices: list[dict[str, Any]]) -> bool:
        """hint 是否指向房间内某台设备 —— 别名或设备名任一命中即可。

        「客厅地暖调到 26 度」不含「空调」关键词，但「地暖」既是设备名也可能是用户教的别名，
        两种都该认为是气候意图；都不命中才交回后续解析。
        """
        if not hint:
            return False
        needle = _normalize_target(hint)
        if any(needle and needle in _normalize_target(str(device.get("name") or "")) for device in devices):
            return True
        matched = set(await self._profile_alias_targets(hint, None))
        return any(str(device.get("entityId")) in matched for device in devices)

    async def _temperature_devices(self, room: dict[str, Any] | None) -> list[dict[str, Any]]:
        """房间内（或全屋）可调温的设备：``climate`` + ``water_heater``。"""
        if room is not None:
            return [
                *await self._get_room_devices(room["id"], "climate"),
                *await self._get_room_devices(room["id"], "water_heater"),
            ]
        devices: list[dict[str, Any]] = []
        for area in await self._get_areas_with_entities():
            devices.extend(await self._get_room_devices(area.id, "climate"))
            devices.extend(await self._get_room_devices(area.id, "water_heater"))
        return devices

    def _temperature_keywords(self) -> list[str]:
        """可用于「调温度」的设备关键词（空调 + 热水器）。"""
        words: list[str] = []
        for domain in ("climate", "water_heater"):
            keyword = next((item for item in self._L.domain_keywords if item.domain == domain), None)
            if keyword is not None:
                words.extend(str(item) for item in keyword.keywords)
        return words

    async def _profile_alias_targets(
        self, description: str, domain: str | None = None, kinds: tuple[str, ...] | None = None
    ) -> list[str]:
        """命中「已确认画像别名」的实体 ID 列表（去重保序）。"""
        if self._device_profiles is None or not str(description or "").strip():
            return []
        try:
            hits = await asyncio.to_thread(self._device_profiles.match_aliases, description, domain, kinds)
        except Exception as exc:
            logger.debug("读取设备画像别名失败: %s", exc)
            return []
        return list(dict.fromkeys(str(item) for item in (hits or [])))

    async def _profile_alias_target(
        self, description: str, domain: str, kinds: tuple[str, ...] | None = None
    ) -> str | None:
        """按别名解析唯一目标；多台命中时返回 None，交给房间 / 名称匹配消歧。"""
        unique = await self._profile_alias_targets(description, domain, kinds)
        return unique[0] if len(unique) == 1 else None

    def _climate_hint(self, before: str, room: dict[str, Any] | None, keywords: Any) -> str:
        """从「客厅空调」里剥掉房间名与领域关键词，得到用于别名匹配的修饰词。"""
        hint = str(before or "").strip()
        marker = self._L.object_marker
        if marker and hint.startswith(marker):
            hint = hint[len(marker) :].strip()
        room_name = str((room or {}).get("name") or "").strip()
        if room_name:
            hint = hint.replace(room_name, "")
        for keyword in keywords or ():
            if str(keyword).lower() in hint.lower():
                hint = re.sub(re.escape(str(keyword)), "", hint, flags=re.IGNORECASE)
        return self._L.strip_pattern.sub("", hint).strip()

    async def _narrow_climate_devices(
        self, devices: list[dict[str, Any]], hint: str, temperature: int, before: str = ""
    ) -> list[dict[str, Any]]:
        """多台可调温设备消歧：画像别名 → 设备名 → 温度是否落在 min/max 内。

        ``hint`` 是剥掉房间 / 关键词后的修饰词；它为空时（「客厅空调」整句就是设备名）
        再用整段描述比设备名，否则两台空调都会被当成候选。
        """
        target = hint or before
        if target:
            alias_ids = set(await self._profile_alias_targets(target, None))
            named = [device for device in devices if device["entityId"] in alias_ids] or [
                device for device in devices if _name_hit(device["name"], target)
            ]
            if named:
                devices = named
        if len(devices) <= 1:
            return devices
        in_range = [
            device
            for device in devices
            if _temperature_in_range(self._entity_attributes(device["entityId"]), temperature)
        ]
        return in_range or devices

    async def _profile_filtered(self, devices: Any, kinds: tuple[str, ...] | None) -> list[dict[str, Any]]:
        """按设备画像的 kind / 可用性收窄候选。

        只有「完全没有画像」时才 fail-open 回退原列表；一旦有画像但都不自动可用
        （类型未确认 / 离线），就返回空列表，让调用方反问，而不是靠名字瞎选一台。
        """
        items = await devices if asyncio.iscoroutine(devices) else devices
        rows = [item for item in (items or []) if isinstance(item, dict)]
        if not kinds or self._device_profiles is None:
            return rows
        try:
            profiles = await asyncio.to_thread(self._device_profiles.list)
        except Exception as exc:
            logger.debug("读取设备画像失败，按全部候选处理: %s", exc)
            return rows
        by_entity = {
            str(item.get("entityId")): (str(item.get("kind") or ""), bool(item.get("usable")))
            for item in (profiles or [])
            if isinstance(item, dict)
        }
        if not any(str(item.get("entityId")) in by_entity for item in rows):
            # 完全没有画像（新装机）：保持原候选，让名称 / 房间匹配正常工作。
            return rows
        narrowed = [item for item in rows if by_entity.get(str(item.get("entityId")), ("", False))[0] in kinds]
        usable = [item for item in narrowed if by_entity.get(str(item.get("entityId")), ("", False))[1]]
        # 有画像但都不可用 / 类型未确认：**不再**退回全部候选 —— 那正是画像要拦住的误控
        # （房间两台空调都没确认时，靠名字瞎选一台比反问更糟）。空列表让调用方走歧义/反问。
        return usable


# ===== fast_path_scene.py =====
#: 整句为「晚安」等纯口令
SCENE_WHOLE_PHRASES = re.compile(r"^(晚安|我睡了|出门了|我出门了)$")
#: 出现「模式 / 场景 / 脚本」字样
SCENE_INTENT_WORDS = re.compile(r"(模式|场景|脚本)")
#: 以执行类动词开头
SCENE_INTENT_VERBS = re.compile(r"^(执行|激活|启动|运行|触发)")
#: 动作词 + 常见场景口令词
SCENE_INTENT_PHRASES = re.compile(
    r"^(开启|打开|关闭|关掉|进入)(回家|离家|观影|睡眠|起床|会客|就餐|就寝|离开|晚安|上班|度假)"
)
#: 词干提取：剥离句首动作词
SCENE_ACTION_PREFIX = re.compile(
    r"^(执行|激活|启动|运行|触发|开启|打开|关闭|关掉|进入|run|activate|start|execute|turn on)\s*"
)
#: 词干提取：剥离句尾「场景 / 模式 / 脚本」等类别后缀
SCENE_CATEGORY_SUFFIX = re.compile(r"(场景|模式|脚本|scene|script|mode)\s*$")


def looks_like_scene_intent(text: str) -> bool:
    """判断是否像场景 / 脚本触发指令（避免对普通开关做场景匹配）。"""
    cleaned = str(text or "").strip()
    if not cleaned:
        return False
    if SCENE_WHOLE_PHRASES.match(cleaned):
        return True
    if SCENE_INTENT_VERBS.match(cleaned):
        return True
    if SCENE_INTENT_PHRASES.match(cleaned):
        return True
    return bool(SCENE_INTENT_WORDS.search(cleaned))


class SceneFastPathMixin:
    """场景 / 脚本快路径（宿主需提供 ``_state_store`` / ``_agent_config``）。"""

    _state_store: Any = None
    _agent_config: Any = None

    async def _match_scene_fast_path(self, text: str) -> dict[str, Any] | None:
        """场景 / 脚本快路径：把「执行回家模式」这类指令直接解析为 activate_scene 调用。

        安全约束（fail-closed）：候选实体必须同时满足总开关启用且实体 ID 在允许清单内。
        """
        if not looks_like_scene_intent(text):
            return None
        candidates = [
            e for e in self._state_store.get_all() if str(e.get("entity_id") or "").startswith(("scene.", "script."))
        ]
        if not candidates:
            return None

        cfg = None
        if self._agent_config is not None:
            try:
                cfg = await self._agent_config.get_scene_voice_control()
            except Exception as exc:  # 配置读取失败按全禁处理（fail-closed）
                logger.debug("读取场景语音控制配置失败，按全禁处理: %s", exc)
                cfg = None
        if cfg is None or not cfg.enabled or not cfg.allow:
            return None
        gate = SceneVoiceControlGate(
            enabled=True,
            allow=frozenset(ident for ident in (id_.strip().lower() for id_ in cfg.allow) if ident),
        )

        allowed = [
            e
            for e in candidates
            if is_scene_voice_allowed(
                get_entity_domain(str(e.get("entity_id") or "")), str(e.get("entity_id") or ""), gate
            )
        ]
        if not allowed:
            return None

        hit = self._match_scene_by_text(allowed, text)
        if hit is None:
            return None
        entity_id = str(hit.get("entity_id") or "")
        domain = get_entity_domain(entity_id) or "scene"
        if not is_scene_voice_allowed(domain, entity_id, gate):
            return None
        logger.info('快路径命中(场景): "%s" → %s', text, entity_id)
        attributes = hit.get("attributes")
        friendly = (attributes or {}).get("friendly_name") if isinstance(attributes, dict) else None
        return {
            "kind": "scene",
            "entityId": entity_id,
            "sceneName": str(friendly if friendly is not None else entity_id),
            "domain": domain,
        }

    @staticmethod
    def _match_scene_by_text(allowed: list[dict[str, Any]], text: str) -> dict[str, Any] | None:
        """在允许清单内的场景 / 脚本中按名称匹配用户意图。

        逐级放宽：整句精确 → 词干精确 → friendly_name 后缀 → friendly_name 包含。
        每一级抽成独立小函数，便于单独读与单独改。
        """
        lower = text.lower()
        exact = _first_by(allowed, lambda entity: _name_of(entity) == lower)
        if exact is not None:
            return exact

        stem = _stem_of(lower)
        if stem is None:
            return None
        for probe in (
            lambda entity: _name_of(entity) == stem,
            lambda entity: str(entity.get("entity_id") or "").lower() == stem,
            lambda entity: _name_of(entity).endswith(stem),
            lambda entity: stem.endswith(_name_of(entity)) and len(_name_of(entity)) >= 2,
            lambda entity: stem in _name_of(entity),
        ):
            hit = _first_by(allowed, probe)
            if hit is not None:
                return hit
        return None


def _name_of(entity: dict[str, Any]) -> str:
    """场景实体的展示名（friendly_name 优先，回落 entity_id），小写。"""
    attributes = entity.get("attributes")
    friendly = (attributes or {}).get("friendly_name") if isinstance(attributes, dict) else None
    return str(friendly if friendly is not None else entity.get("entity_id") or "").lower()


def _stem_of(lower: str) -> str | None:
    """剥离动作词与类别后缀得到词干；过短（<2 字）视为无法匹配。"""
    stem = SCENE_ACTION_PREFIX.sub("", lower, count=1)
    stem = SCENE_CATEGORY_SUFFIX.sub("", stem, count=1).strip()
    return stem if len(stem) >= 2 else None


def _first_by(allowed: list[dict[str, Any]], predicate: Any) -> dict[str, Any] | None:
    return next((entity for entity in allowed if predicate(entity)), None)


logger = logging.getLogger("homeos.agent.fast_path")

_AREA_CACHE_INVALIDATION_EVENTS = (
    CONFIG_UPDATED,
    "area.updated",
    "ha.entity_registry_updated",
    "ha.device_registry_updated",
    "ha.area_registry_updated",
)

#: 房间 / 实体缓存 TTL（秒）：事件丢失时（老版本后端不发事件、事件总线异常）
#: 也必须保证新增房间 / 实体在 60s 内对语音快路径可见。
_AREA_CACHE_TTL_SECONDS = 60.0

#: 设温度分支内显式中止（如多空调消歧），与「未命中、继续开 / 关」区分。
_FAST_PATH_ABORT = object()

#: 中文数字 → 阿拉伯数字（只覆盖常见调整幅度）
_CN_DIGITS = {"一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5}
#: 指代词：「把它关掉 / 打开它 / 调亮它」
_PRONOUN_TARGETS = frozenset({"它", "他", "她", "这个", "那个", "它们", "这些", "那些"})


class FastPathService(SceneFastPathMixin, MediaFastPathMixin, AttributeFastPathMixin, ProfileFastPathMixin):
    """快路径服务：订阅配置 / 实体注册表变更事件以清空房间缓存。

    三个族拆到独立 mixin：场景 / 脚本、媒体（动作 / 点歌 / 电视应用）、
    确定性属性（亮度 / 色温 / 窗帘 / 风速 / 空调模式 / 相对温度）。
    本模块只保留「设温度 + 开关与房间匹配」的主链路与房间缓存。
    """

    def __init__(
        self,
        area_service: AgentAreaService,
        state_store: Any,
        lang_templates: LangTemplateService,
        event_bus: Any = None,
        agent_config: AgentConfigService | None = None,
    ) -> None:
        self._area_service = area_service
        self._state_store = state_store
        self._lang_templates = lang_templates
        self._event_bus = event_bus
        self._agent_config = agent_config
        #: 房间列表缓存，事件触发后清空以便下次重新拉取
        self._area_cache: list[dict[str, str]] = []
        #: 带实体的房间缓存，避免 find_device_globally / get_room_devices 逐房 find_one
        self._area_entities_cache: list[Any] | None = None
        #: 缓存代际号：失效时 +1，避免失效前发出的查询在返回时把旧结果写回缓存
        self._area_cache_generation = 0
        #: 缓存写入时刻（monotonic），超过 TTL 视为过期
        self._area_cache_loaded_at = 0.0
        self._area_entities_cache_loaded_at = 0.0
        #: 设备画像（Apple TV / 电视 / 音箱）；未注入时电视应用类指令不解析
        self._device_profiles: Any = None
        #: 学习体系（房间默认设备）；未注入时不做默认目标消歧
        self._learning: Any = None

    def bind_learning(self, learning: Any = None) -> None:
        """注入学习体系：房间内多台同域设备时按学到的默认目标解析。"""
        self._learning = learning

    def bind_device_profiles(self, device_profiles: Any = None) -> None:
        """注入设备画像：用于「打开电视上的 Netflix」这类应用指令选目标。"""
        self._device_profiles = device_profiles

    def invalidate_area_cache(self) -> None:
        """房间 / 实体缓存失效：清空两份缓存并推进代际号。"""
        self._area_cache_generation += 1
        self._area_cache = []
        self._area_entities_cache = None
        self._area_cache_loaded_at = 0.0
        self._area_entities_cache_loaded_at = 0.0

    def bind_events(self) -> None:
        """模块初始化：订阅配置 / 实体注册表更新事件，清空房间缓存。"""

        def clear_area_cache(_payload: Any = None) -> None:
            self.invalidate_area_cache()

        if self._event_bus is None:
            return
        for event in _AREA_CACHE_INVALIDATION_EVENTS:
            self._event_bus.on(event, clear_area_cache)

    @property
    def _L(self) -> Any:
        """当前语言模板（正则、关键词等）。"""
        return self._lang_templates.current

    async def _try_parse_set_temperature(
        self, cleaned: str, original_text: str, temp_match: Any
    ) -> dict[str, Any] | object | None:
        """设温度快路径（调用方已确认 ``set_temperature`` 正则命中）。

        返回命中 dict、``_FAST_PATH_ABORT``（多空调等显式中止）、或 None（条件未满足，继续开 / 关）。
        """
        before = cleaned[: cleaned.index(temp_match.group(0))]
        before = self._L.strip_pattern.sub("", before).strip()
        temperature_celsius = int(temp_match.group(2))
        # 上限放到 80：热水器的目标温度常见 40–70，旧口径 10–35 会把它整条拒掉。
        if len(before) < 2 or not 5 <= temperature_celsius <= 80:
            return None
        candidates = await self._climate_candidates(before, temperature_celsius)
        if candidates is None:
            return None
        if len(candidates) > 1:
            logger.info('快路径跳过(多空调消歧): "%s" → %s 台', original_text, len(candidates))
            return _FAST_PATH_ABORT
        if not candidates:
            return None
        entity_id = candidates[0]["entityId"]
        logger.info('快路径命中(set_temp): "%s" → %s  %s°C', original_text, entity_id, temperature_celsius)
        return {
            "kind": "device",
            "service": "set_temperature",
            "entityId": entity_id,
            "serviceData": {"temperature": temperature_celsius},
        }

    def _climate_keyword(self) -> Any | None:
        """语言模板里的 climate 关键词（含开 / 关服务映射）。"""
        return next((item for item in self._L.domain_keywords if item.domain == "climate"), None)

    async def _climate_candidates(self, before: str, temperature: int) -> list[dict[str, Any]] | None:
        """取本次设温度的候选空调 / 热水器；不构成温控意图时返回 ``None``。

        说「空调 / 热水器」关键词、说中设备名或已确认画像的别名（如「冷气」）都算意图；
        提到的设备再按别名 / 设备名 / 温度范围消歧。没有房间限定时在全屋范围内找。
        """
        keywords = self._temperature_keywords()
        if not keywords:
            return None
        room = self._resolve_room(before, await self._get_areas())
        devices = await self._temperature_devices(room)
        if not devices:
            return None
        hint = self._climate_hint(before, room, keywords)
        has_keyword = any(word in before for word in keywords)
        if not has_keyword and not await self._room_alias_hit(hint, devices):
            return None
        if len(devices) > 1:
            devices = await self._narrow_climate_devices(devices, hint, temperature, before)
        return devices

    def _domain_keyword_for(self, domain: str) -> Any:
        """按设备域取语言模板里的开 / 关服务映射。"""
        return next(
            (dk for dk in self._L.domain_keywords if dk.domain == domain),
            None,
        )

    def _strip_target_prefix(self, target: str) -> str:
        """去掉宾语标记、动作词与语气词，得到「客厅灯」这类目标描述。"""
        text = str(target or "").strip()
        marker = self._L.object_marker
        if marker and text.startswith(marker):
            text = text[len(marker) :].strip()
        if text.startswith("把"):
            text = text[1:].strip()
        text = re.sub(r"(打开|开启|关闭|关掉)$", "", text).strip()
        return self._L.strip_pattern.sub("", text).strip()

    async def _resolve_single_device(
        self,
        description: str,
        domain: str,
        hints: list[str] | None = None,
        kinds: tuple[str, ...] | None = None,
    ) -> str | None:
        """在「房间 → 房间内设备 → 全局设备 → 指代提示」之间解析唯一目标。

        ``kinds`` 是设备画像的允许类型（如电视 → ``tv`` / ``apple_tv``）：
        给了就用画像收窄候选，避免「打开电视」在同时有音箱与 Apple TV 时被判成歧义。
        无法确定唯一设备时返回 None（交给 LLM 消歧），避免误控同房间多台设备。
        """
        text = str(description or "").strip()
        if text:
            # 用户提到房间时别名只在房间内生效，避免「卧室冷气」命中客厅的同名设备。
            room = self._resolve_room(text, await self._get_areas())
            resolved = await self._resolve_described_device(text, domain, kinds, room)
            if resolved is not None:
                return resolved
        hinted = [eid for eid in (hints or []) if str(eid).startswith(f"{domain}.")]
        if len(hinted) == 1:
            return hinted[0]
        if text:
            return None
        # 描述为空时允许「全屋唯一设备」兜底（如只有一台空调 / 一个窗帘）
        return await self._resolve_sole_device(domain)

    async def _resolve_described_device(
        self, text: str, domain: str, kinds: tuple[str, ...] | None, room: dict[str, Any] | None
    ) -> str | None:
        """有目标描述时：房间内别名 / 名称 → 全屋别名 / 名称。"""
        if room is None:
            alias_id = await self._profile_alias_target(text, domain, kinds)
            return alias_id or await self._find_device_globally(text, domain)
        devices = await self._profile_filtered(self._get_room_devices(room["id"], domain), kinds)
        if not devices:
            return None
        alias_id = await self._profile_alias_target(text, domain, kinds)
        if alias_id and any(device["entityId"] == alias_id for device in devices):
            return alias_id
        exact = [device for device in devices if device["name"] and device["name"] in text]
        if len(exact) == 1:
            return exact[0]["entityId"]
        if len(exact) > 1:
            ids = {device["entityId"] for device in exact}
            exact.sort(key=lambda device: -len(device["name"]))
            return exact[0]["entityId"] if len(ids) == 1 else None
        if len(devices) == 1:
            return devices[0]["entityId"]
        # 「客厅默认开这台空调」这类教学结果：房间内多台同域设备时按学到的默认目标命中。
        return await self._area_default_target(str(room["id"]), domain, devices)

    async def _area_default_target(
        self,
        area_id: str,
        domain: str,
        devices: list[dict[str, Any]],
    ) -> str | None:
        """房间内多台同域设备时的默认目标；不在候选里则视为没设过。

        先查设备画像的房间默认（电视 / Apple TV 由面板与 `teach_area_default` 共同写入），
        再退回学习表的通用默认（灯 / 窗帘等其它域）。
        """
        if not area_id:
            return None
        target = await self._profile_default_target(area_id, devices)
        if target:
            return target
        learning = self._learning
        if learning is None:
            return None
        try:
            entity_id = await asyncio.to_thread(learning.resolve_area_default, area_id, domain)
        except Exception as exc:  # 学习表读取失败退回「交给 LLM」
            logger.debug("读取房间默认设备失败: %s (%s)", area_id, exc)
            return None
        target = str(entity_id or "").strip()
        if not target:
            return None
        return target if any(device["entityId"] == target for device in devices) else None

    async def _profile_default_target(self, area_id: str, devices: list[dict[str, Any]]) -> str | None:
        """设备画像里的房间默认实体（``speaker`` 走 MA 播放器 id，不参与实体匹配）。"""
        profiles = self._device_profiles
        lister = getattr(profiles, "defaults", None)
        if not callable(lister):
            return None
        rows: Any = []
        try:
            rows = await asyncio.to_thread(lister, area_id)
        except Exception as exc:
            logger.debug("读取画像默认设备失败: %s", exc)
            return None
        ids = {str(row.get("entityId")) for row in (rows or []) if isinstance(row, dict) and row.get("entityId")}
        matched = [device for device in devices if device["entityId"] in ids]
        return matched[0]["entityId"] if len(matched) == 1 else None

    async def _resolve_sole_device(self, domain: str) -> str | None:
        """描述为空：全屋恰好一台该域设备时才兜底（避免「开灯」误开乱灯）。"""
        all_devices: list[dict[str, str]] = []
        for area in await self._get_areas_with_entities():
            all_devices.extend(await self._get_room_devices(area.id, domain))
        return all_devices[0]["entityId"] if len(all_devices) == 1 else None

    def _entity_attributes(self, entity_id: str | None) -> dict[str, Any]:
        """读取实体 attributes（缺失时返回空 dict）。"""
        if not entity_id:
            return {}
        entity = self._state_store.get(entity_id)
        attributes = entity.get("attributes") if isinstance(entity, dict) else None
        return attributes if isinstance(attributes, dict) else {}

    def _entity_state(self, entity_id: str | None) -> str:
        if not entity_id:
            return ""
        entity = self._state_store.get(entity_id)
        return str(entity.get("state") or "").lower() if isinstance(entity, dict) else ""

    def _parse_pronoun_control(self, target: str, is_on: bool, hints: list[str] | None) -> dict[str, Any] | None:
        """「把它关掉」：用最近一次控制目标解析指代（仅唯一目标时命中）。"""
        cleaned = target.strip().strip("的").strip()
        if cleaned not in _PRONOUN_TARGETS:
            return None
        candidates = [str(eid) for eid in (hints or []) if str(eid).strip()]
        if len(candidates) != 1:
            return None
        entity_id = candidates[0]
        domain_keyword = self._domain_keyword_for(get_entity_domain(entity_id))
        if domain_keyword is None:
            return None
        return {
            "kind": "device",
            "service": domain_keyword.service_on if is_on else domain_keyword.service_off,
            "entityId": entity_id,
        }

    def _parse_on_off_rest(self, cleaned: str) -> tuple[bool, str] | None:
        """开 / 关动作判定：优先匹配动作后缀，再匹配前缀；无法判定时返回 None。"""
        on_end = self._L.turn_on_end.search(cleaned)
        off_end = self._L.turn_off_end.search(cleaned)
        if on_end:
            return True, cleaned[: cleaned.rindex(on_end.group(0))].strip()
        if off_end:
            return False, cleaned[: cleaned.rindex(off_end.group(0))].strip()
        if self._L.turn_on_start.search(cleaned):
            return True, self._L.turn_on_start.sub("", cleaned, count=1)
        if self._L.turn_off_start.search(cleaned):
            return False, self._L.turn_off_start.sub("", cleaned, count=1)
        return None

    async def _resolve_control_without_room(
        self,
        *,
        original_text: str,
        rest: str,
        target: str,
        service: str,
        domain: str,
        explicit_all: bool,
    ) -> dict[str, Any] | None:
        """房间未匹配时：全屋兜底或全局精确设备名。"""
        if explicit_all or self._L.whole_home.search(rest):
            logger.info('快路径命中(全屋fallback): "%s" → 全屋/%s/%s', original_text, domain, service)
            return {"kind": "room", "service": service, "roomName": "全屋", "domain": domain}
        if len(target) >= 3:
            global_exact = await self._find_device_globally(target, domain)
            if global_exact:
                logger.info('快路径命中(全局设备): "%s" → %s/%s', original_text, global_exact, service)
                return {"kind": "device", "service": service, "entityId": global_exact}
        return None

    #: 「一盏灯」语义：无房间不命中，房间内恰好 1 盏可用灯才下发
    _SINGLE_LIGHT_RE = re.compile(r"一[盏盞][灯燈]")

    @classmethod
    def _requests_single_light(cls, text: str) -> bool:
        return bool(cls._SINGLE_LIGHT_RE.search(str(text or "")))

    async def _resolve_single_light(
        self,
        *,
        original_text: str,
        target: str,
        service: str,
        explicit_all: bool,
        is_on: bool,
    ) -> dict[str, Any] | None:
        """「开一盏灯」：点了房间才处理，房间内可用灯恰好 1 盏才下发。

        没有房间 → 返回 ``None`` 交给 LLM（多房间无从判断）；
        「所有灯」与「一盏灯」语义冲突 → 同样交给 LLM；
        房间内多于 1 盏 → 返回 ``ambiguous`` + 候选，绝不静默全开。
        """
        if explicit_all:
            return None
        stripped = self._SINGLE_LIGHT_RE.sub("", target).strip()
        areas = await self._get_areas()
        room = self._resolve_room(stripped, areas) if stripped else None
        if room is None:
            return None
        devices = await self._get_room_devices(room["id"], "light")
        available = [device for device in devices if self._is_available_device(device)]
        if len(available) == 1:
            logger.info('快路径命中(单盏灯): "%s" → %s/%s', original_text, available[0]["name"], service)
            return {"kind": "device", "service": service, "entityId": available[0]["entityId"]}
        names = [device["name"] for device in available[:5]]
        logger.info('快路径跳过(单盏灯歧义): "%s" → %s 盏', original_text, len(available))
        return {
            "kind": "ambiguous",
            "reason": "single_light_ambiguous",
            "roomName": room["name"],
            "action": "on" if is_on else "off",
            "candidates": names,
        }

    def _is_available_device(self, device: dict[str, Any]) -> bool:
        """实体是否可用（state 非空且非 unavailable/unknown）。"""
        state = self._entity_state(device.get("entityId"))
        return bool(state) and state not in ("unavailable", "unknown")

    async def _resolve_control_in_room(
        self,
        *,
        original_text: str,
        room: dict[str, str],
        target: str,
        service: str,
        domain: str,
        explicit_all: bool,
    ) -> dict[str, Any] | None:
        """房间内查找该域设备；非「所有」时优先精确匹配设备名。"""
        devices = await self._get_room_devices(room["id"], domain)
        if not devices:
            return None

        if not explicit_all:
            exact_hits = [device for device in devices if device["name"] and device["name"] == target]
            if len(exact_hits) == 1:
                logger.info(
                    '快路径命中(精确设备): "%s" → %s/%s',
                    original_text,
                    exact_hits[0]["name"],
                    service,
                )
                return {
                    "kind": "device",
                    "service": service,
                    "entityId": exact_hits[0]["entityId"],
                }
            if len(exact_hits) > 1:
                return None

        # 兜底：整房间该域设备批量控制
        logger.info(
            '快路径命中(整房间): "%s" → %s/%s/%s',
            original_text,
            room["name"],
            domain,
            service,
        )
        return {
            "kind": "room",
            "service": service,
            "roomName": room["name"],
            "domain": domain,
        }

    async def _try_parse_device_control(
        self, cleaned: str, original_text: str, hints: list[str] | None = None
    ) -> dict[str, Any] | None:
        """开 / 关类指令：房间 / 全屋 / 全局设备匹配。"""
        parsed = self._parse_on_off_rest(cleaned)
        if parsed is None:
            return None
        is_on, rest = parsed

        # 去掉"把"字宾语标记
        if self._L.object_marker and rest.startswith(self._L.object_marker):
            rest = rest[len(self._L.object_marker) :].strip()

        explicit_all = bool(self._L.all_keywords.search(rest))
        # 复合指令（含"和/然后"等连词）或第二动作交给 LLM，避免误判
        if self._L.conjunctions.search(rest):
            return None
        if self._L.second_action.search(rest):
            return None

        # 指代消解：「把它关掉」按最近一次控制目标还原（仅唯一目标）
        pronoun_hit = self._pronoun_control_hit(rest, is_on, hints, original_text)
        if pronoun_hit is not None:
            return pronoun_hit

        # 按关键词匹配设备域；多域命中（"灯和空调"这种）交给 LLM
        hit_domains = [
            domain_kw for domain_kw in self._L.domain_keywords if any(kw in rest for kw in domain_kw.keywords)
        ]
        distinct = {domain_kw.domain for domain_kw in hit_domains}
        if len(distinct) == 0:
            return None
        if len(distinct) > 1:
            return None

        domain_kw = hit_domains[0]
        service = domain_kw.service_on if is_on else domain_kw.service_off
        target = self._L.strip_pattern.sub("", rest).strip()

        # 显式"所有"且无具体目标 → 全屋控制
        whole_house = self._whole_house_control(explicit_all, target, service, domain_kw.domain, original_text)
        if whole_house is not None:
            return whole_house

        if len(target) < 1:
            return None

        return await self._resolve_domain_target(
            original_text=original_text,
            rest=rest,
            target=target,
            service=service,
            domain=domain_kw.domain,
            explicit_all=explicit_all,
            is_on=is_on,
        )

    async def _resolve_domain_target(
        self,
        *,
        original_text: str,
        rest: str,
        target: str,
        service: str,
        domain: str,
        explicit_all: bool,
        is_on: bool,
    ) -> dict[str, Any] | None:
        """按域定位目标：单盏灯语义 → 房间内 → 全屋 / 全局设备。"""
        # 「开一盏灯」：必须点明房间，且房间内恰好 1 盏可用灯才下发；
        # 无房间直接交给 LLM（多房间无从判断），房间内多盏时返回候选而不是全开。
        if domain == "light" and self._requests_single_light(target):
            return await self._resolve_single_light(
                original_text=original_text,
                target=target,
                service=service,
                explicit_all=explicit_all,
                is_on=is_on,
            )

        areas = await self._get_areas()
        room = self._resolve_room(target, areas)
        if room is None:
            return await self._resolve_control_without_room(
                original_text=original_text,
                rest=rest,
                target=target,
                service=service,
                domain=domain,
                explicit_all=explicit_all,
            )
        return await self._resolve_control_in_room(
            original_text=original_text,
            room=room,
            target=target,
            service=service,
            domain=domain,
            explicit_all=explicit_all,
        )

    @staticmethod
    def _whole_house_control(
        explicit_all: bool,
        target: str,
        service: str,
        domain: str,
        original_text: str,
    ) -> dict[str, Any] | None:
        """「把灯全关了」这种无具体目标的全屋指令；有目标时返回 ``None`` 继续解析。"""
        if not explicit_all or target:
            return None
        logger.info('快路径命中(全屋): "%s" → 全屋/%s/%s', original_text, domain, service)
        return {"kind": "room", "service": service, "roomName": "全屋", "domain": domain}

    def _pronoun_control_hit(
        self, rest: str, is_on: bool, hints: list[str] | None, original_text: str
    ) -> dict[str, Any] | None:
        """指代消解结果与命中日志（「把它关掉」只看最近一次控制目标）。"""
        pronoun_target = self._L.strip_pattern.sub("", rest).strip()
        hit = self._parse_pronoun_control(pronoun_target, is_on, hints)
        if hit is None:
            return None
        logger.info(
            '快路径命中(指代): "%s" → %s/%s',
            original_text,
            hit["entityId"],
            hit["service"],
        )
        return hit

    async def _try_parse_attribute_control(
        self, cleaned: str, text: str, hints: list[str] | None
    ) -> dict[str, Any] | None:
        """确定性属性控制（亮度 / 色温 / 窗帘 / 媒体 / 风速 / 模式），按固定顺序命中即返回。"""
        for parser in (
            self._try_parse_relative_temperature,
            self._try_parse_light_brightness,
            self._try_parse_color_temp,
            self._try_parse_cover_position,
            self._try_parse_media,
            self._try_parse_fan,
            self._try_parse_climate_mode,
        ):
            hit = await parser(cleaned, text, hints)
            if hit is not None:
                return hit
        return None

    async def try_parse(self, text: str, hints: list[str] | None = None) -> dict[str, Any] | None:
        """尝试用规则解析用户文本为工具调用。

        解析顺序：场景 / 脚本（白名单内）→ 设温度 / 温度相对调整 → 灯光亮度 / 色温
        → 窗帘位置 → 媒体 → 风速 → 空调模式 → 开 / 关动作 → 房间 / 全屋 / 全局设备匹配。
        ``hints`` 为最近一次控制命中的实体 ID，用于「把它关掉」这类指代消解。
        无法确定时返回 None（交由 LLM 兜底）。
        """
        cleaned = str(text or "").strip()
        # 过短 / 过长的文本不进快路径，避免误匹配
        if not cleaned or len(cleaned) < 2 or len(cleaned) > 80:
            return None
        # 去掉"帮我 / 请 / 麻烦"等礼貌前缀
        cleaned = self._L.polite_prefix.sub("", cleaned, count=1).strip()
        if not cleaned or len(cleaned) < 2:
            return None

        # 0) 场景 / 脚本 / 温度 / 点歌 / 电视应用：命中即返回
        early = await self._preparse_hit(cleaned, text, hints)
        if early is not None:
            return early

        # 2) 确定性属性控制：相对温度 / 亮度 / 色温 / 窗帘位置 / 媒体 / 风速 / 空调模式
        attribute_hit = await self._try_parse_attribute_control(cleaned, text, hints)
        if attribute_hit is not None:
            return attribute_hit

        # 3) 开 / 关与房间 / 设备匹配（含指代消解）
        return await self._try_parse_device_control(cleaned, text, hints)

    async def _preparse_hit(self, cleaned: str, text: str, hints: list[str] | None) -> dict[str, Any] | None:
        """精确匹配族：场景 / 脚本、设温度、点歌、电视应用（顺序即优先级）。"""
        scene_hit = await self._match_scene_fast_path(cleaned)
        if scene_hit:
            return scene_hit
        temp_hit = await self._try_parse_temperature(cleaned, text)
        if temp_hit is not None:
            return temp_hit
        music_hit = await self._try_parse_music_request(cleaned)
        if music_hit is not None:
            return music_hit
        return await self._try_parse_tv_app(cleaned, hints)

    async def _try_parse_temperature(self, cleaned: str, text: str) -> dict[str, Any] | None:
        """设温度：「调到 24 度」；无匹配或条件不足（多台空调）时返回 ``None`` 继续后续解析。"""
        temp_match = self._L.set_temperature.search(cleaned)
        if not temp_match:
            return None
        temp_hit = await self._try_parse_set_temperature(cleaned, text, temp_match)
        if temp_hit is _FAST_PATH_ABORT:
            return None
        return temp_hit  # pyright: ignore[reportReturnType]

    # 场景 / 脚本
    async def _get_areas(self) -> list[dict[str, str]]:
        """获取房间列表（带缓存 + TTL）。"""
        if len(self._area_cache) == 0 or self._area_cache_expired(self._area_cache_loaded_at):
            generation = self._area_cache_generation
            areas = (await self._get_areas_with_entities()) or []
            # 失效发生在查询途中时不写回，避免旧结果覆盖新缓存
            if generation == self._area_cache_generation:
                self._area_cache = [{"id": a.id, "name": str(a.name or "")} for a in areas]
                self._area_cache_loaded_at = time.monotonic()
        return self._area_cache

    async def _get_areas_with_entities(self) -> list[Any]:
        """带实体的房间缓存（事件失效 + 60s TTL 双保险）。"""
        if self._area_entities_cache is None or self._area_cache_expired(self._area_entities_cache_loaded_at):
            generation = self._area_cache_generation
            try:
                loaded = await self._area_service.find_all()
            except Exception:
                loaded = []
            if generation != self._area_cache_generation:
                # 期间收到注册表变更事件：本次结果可能已过期，只返回不写缓存
                return loaded
            self._area_entities_cache = loaded
            self._area_entities_cache_loaded_at = time.monotonic()
        return self._area_entities_cache

    @staticmethod
    def _area_cache_expired(loaded_at: float) -> bool:
        return loaded_at <= 0.0 or (time.monotonic() - loaded_at) >= _AREA_CACHE_TTL_SECONDS

    @staticmethod
    def _resolve_room(target: str, areas: list[dict[str, str]]) -> dict[str, str] | None:
        """在房间列表中匹配目标房间。按名称长度倒序，优先匹配长名（避免"卧"误匹配"卧室"）。"""
        t = target.lower()
        for area in sorted(areas, key=lambda a: -len(a["name"])):
            name = area["name"].lower()
            if name == t or name in t:
                return area
        return None

    async def _get_room_devices(self, room_id: str, domain: str) -> list[dict[str, str]]:
        """获取某房间内指定域的设备列表（含 friendly_name）。"""
        areas = await self._get_areas_with_entities()
        full = next((a for a in areas if a.id == room_id), None)
        entities = (full.entities if full is not None else None) or []
        ids = [str(ae.entity_id) for ae in entities if str(ae.entity_id).startswith(f"{domain}.")]
        out: list[dict[str, str]] = []
        for entity_id in ids:
            entity = self._state_store.get(entity_id)
            attributes = entity.get("attributes") if isinstance(entity, dict) else None
            friendly = (attributes or {}).get("friendly_name") if isinstance(attributes, dict) else None
            out.append({"entityId": entity_id, "name": str(friendly if friendly is not None else "")})
        return out

    async def _find_device_globally(self, name: str, domain: str) -> str | None:
        """在所有房间中按名称查找某域的设备（精确 → 包含匹配）。"""
        areas = await self._get_areas_with_entities()
        exact: list[str] = []
        fuzzy: list[str] = []
        for area in areas:
            devices = await self._get_room_devices(area.id, domain)
            for device in devices:
                if device["name"] == name:
                    exact.append(device["entityId"])
                elif device["name"] and (name in device["name"] or device["name"] in name):
                    fuzzy.append(device["entityId"])
        if len(exact) == 1:
            return exact[0]
        if len(exact) > 1:
            return None
        if len(fuzzy) == 1:
            return fuzzy[0]
        return None


__all__ = ["FastPathService", "looks_like_scene_intent"]
