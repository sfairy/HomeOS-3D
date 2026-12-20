# ruff: noqa: F401
"""快路径解析服务（免 LLM 直接控制）。"""

from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from typing import Any

from .area_service import AgentAreaService
from .config_service import AgentConfigService
from .lang_template_service import LangTemplateService
from ..tools.high_risk_denylist import SceneVoiceControlGate, is_scene_voice_allowed
from ....platform.core.entity.domain import get_entity_domain
from ....platform.core.runtime.config_events import CONFIG_UPDATED
from ....platform.core.runtime.text import normalize_app_name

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


_BRIGHTNESS_SET = re.compile(
    r"^(?P<target>.*?)(?:的)?(?:亮度)?(?:调到|设为|设置|调成|调至)\s*(?P<value>\d{1,3})\s*(?:%|百分比)?$"
)


_BRIGHTNESS_REL = re.compile(r"(调亮|亮一点|亮一些|太暗了|调暗|暗一点|暗一些|太亮了)")


_COLOR_TEMP_SET = re.compile(r"(?:色温)?(?:调到|设为|设置|调成|调至)\s*(?P<value>\d{3,5})\s*[kK]\s*$")


_COLOR_TEMP_REL = re.compile(r"(调暖|暖一点|暖一些|调冷|冷一点|冷一些)")


_COVER_POSITION = re.compile(
    r"^(?P<target>.*?)(?:窗帘|遮光帘|卷帘|百叶窗|帘子)?"
    r"(?:开到|调到|设为|设置|调成|调至|打开到)\s*(?P<value>\d{1,3})\s*%?$"
)


_COVER_HALF = re.compile(r"(一半|半开)")


_FAN_PERCENT = re.compile(r"(?:风速|风扇)(?:调到|设为|调成|调至|开到)?\s*(?P<value>\d{1,3})\s*%")


_FAN_LEVEL = re.compile(r"(?:风速|风扇)(?:调到|设为|调成|调至)?\s*(?P<level>[一二三四五1-5])\s*档")


_FAN_REL = re.compile(r"(风大一点|风小一点|风速调大|风速调小|风量大一点|风量小一点)")


_CLIMATE_MODES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"制冷|冷风"), "cool"),
    (re.compile(r"制热|加热|暖风"), "heat"),
    (re.compile(r"除湿"), "dry"),
    (re.compile(r"送风"), "fan_only"),
    (re.compile(r"自动"), "auto"),
)


_TEMP_REL = re.compile(
    r"(?:温度)?(调高|调低|升高|降低|高一点|低一点|高一些|低一些)\s*(?P<delta>\d+|[一二两三四五])?\s*[度°]?"
)


MEDIA_ACTIONS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"暂停(播放)?"), "pause"),
    (re.compile(r"(继续|恢复|接着)(播放)?"), "play"),
    (re.compile(r"停止(播放)?"), "stop"),
    (re.compile(r"(下一首|下一曲|下一集|切歌)"), "next"),
    (re.compile(r"(上一首|上一曲|上一集)"), "previous"),
)


MEDIA_VOLUME = re.compile(r"音量(?:调到|设为|设置|调成|调至|开到)?\s*(?P<value>\d{1,3})\s*%?")


MEDIA_VOLUME_REL = re.compile(r"音量(调大|大一点|大一些|调小|小一点|小一些)")


TV_APP_PATTERNS = (
    re.compile(r"^(?:在)?(?:电视|苹果电视|apple\s*tv)\s*上\s*(?:打开|开启|启动|播放)\s*(.+?)$", re.IGNORECASE),
    re.compile(r"^(?:打开|开启|启动|播放)\s*(?:电视|苹果电视|apple\s*tv)\s*上的?\s*(.+?)$", re.IGNORECASE),
)


TV_APP_BLOCKERS = re.compile(r"分钟|小时|稍后|明天|如果|以后|之后|然后|[,，;；]")


TV_APP_INVALID_NAMES = frozenset({"机", "的", "上", "一下", "吧", "谢谢"})


MUSIC_REQUEST = re.compile(r"^(?:点歌|点播|播放歌曲|播放音乐|播放一首)\s*[《<]?(?P<track>.+?)[》>]?$")


MUSIC_QUOTED = re.compile(r"^播放[《<](?P<track>.+?)[》>]$")


MUSIC_ROOM_REQUEST = re.compile(
    r"^(?:在)?(?P<room>[^，。,.!?《<]{1,12}?)(?:里|中|的)?\s*"
    r"(?:点歌|点播|播放歌曲|播放音乐|播放一首)\s*[《<]?(?P<track>.+?)[》>]?$"
)


_MUSIC_ROOM_STOPWORDS = ("给我", "帮我", "请", "麻烦", "替我", "来一首", "来首")


_MUSIC_BLOCKERS = ("每天", "每次", "如果", "分钟", "小时", "明天", "之后", "提醒")


_MEDIA_TV_WORDS = ("电视", "apple tv", "appletv", "苹果电视")


_MEDIA_SPEAKER_WORDS = ("音箱", "音响", "speaker", "homepod", "功放", "回音壁", "soundbar")


SCENE_WHOLE_PHRASES = re.compile(r"^(晚安|我睡了|出门了|我出门了)$")


SCENE_INTENT_WORDS = re.compile(r"(模式|场景|脚本)")


SCENE_INTENT_VERBS = re.compile(r"^(执行|激活|启动|运行|触发)")


SCENE_INTENT_PHRASES = re.compile(
    r"^(开启|打开|关闭|关掉|进入)(回家|离家|观影|睡眠|起床|会客|就餐|就寝|离开|晚安|上班|度假)"
)


SCENE_ACTION_PREFIX = re.compile(
    r"^(执行|激活|启动|运行|触发|开启|打开|关闭|关掉|进入|run|activate|start|execute|turn on)\s*"
)


SCENE_CATEGORY_SUFFIX = re.compile(r"(场景|模式|脚本|scene|script|mode)\s*$")


logger = logging.getLogger("homeos.agent.fast_path")


_AREA_CACHE_INVALIDATION_EVENTS = (
    CONFIG_UPDATED,
    "area.updated",
    "ha.entity_registry_updated",
    "ha.device_registry_updated",
    "ha.area_registry_updated",
)


_AREA_CACHE_TTL_SECONDS = 60.0


_FAST_PATH_ABORT = object()


_CN_DIGITS = {"一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5}


_PRONOUN_TARGETS = frozenset({"它", "他", "她", "这个", "那个", "它们", "这些", "那些"})


def strip_play_politeness(text: str) -> str:
    """点歌专用礼貌前缀：``请 / 帮我 / 麻烦 / 给我``（不影响其它快路径的既有前缀表）。"""
    return re.sub(r"^(?:请|帮我|麻烦|给我|替我)\s*", "", str(text or "").strip())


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
