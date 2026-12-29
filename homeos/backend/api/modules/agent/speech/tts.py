from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import secrets
import time
import uuid
from collections.abc import Callable, Coroutine, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

from .drm import (
    CHROMIUM_MAJOR_VERSION,
    OBFUSCATED_GEC_VERSION,
    PLAIN_GEC_VERSION,
    TRUSTED_CLIENT_TOKEN,
    generate_muid,
    obfuscated_gec_token,
    plain_gec_token,
)
from .text_normalizer import build_ssml
from ..shared_http import shared_http_client
from ....platform.http.websockets_compat import install_connection_lost_guard
from ....platform.runtime.text import clean_text

logger = logging.getLogger("homeos.agent.speech.tts")

#: 参数 sidecar 子目录
PENDING_DIR_NAME = "pending"
#: 音频扩展名（与 URL 里的文件名后缀保持一致）
AUDIO_SUFFIX = ".mp3"
#: 缓存键版本：算法或格式变更时 +1，避免旧音频被当成新参数命中
KEY_VERSION = "v1"
#: 音频保留时间：只覆盖「同一次播放的多次请求」，不是长期缓存。
RETENTION_SECONDS = 30 * 60
#: 缓存体积硬上限（分钟级 TTL 下正常用不到，防的是突发并发一次性堆积）
MAX_BYTES = 32 * 1024 * 1024
#: 待合成参数保留时间（签名 URL 只有 10 分钟，留足重试余量）
PENDING_TTL_SECONDS = 30 * 60
#: 惰性清理的最小间隔
PRUNE_INTERVAL_SECONDS = 5 * 60
#: 后台定期清理的间隔（惰性清理只在写入时触发，长期不合成时靠它兜底）
BACKGROUND_PRUNE_INTERVAL_SECONDS = 12 * 60 * 60


def compute_cache_key(
    engine: str,
    voice: str,
    rate: int,
    pitch: int,
    text: str,
    audio_format: str = "mp3",
) -> str:
    """缓存键：相同参数 + 相同文本 → 相同音频。"""
    material = f"{engine}:{voice}:{rate}:{pitch}:{audio_format}:{KEY_VERSION}:{text}"
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


_MPEG1_LAYER3_BITRATES = (
    0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
)
_MPEG2_LAYER3_BITRATES = (
    0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
)
_MPEG_SAMPLE_RATES = {
    3: (44100, 48000, 32000),  # MPEG 1
    2: (22050, 24000, 16000),  # MPEG 2
    0: (11025, 12000, 8000),  # MPEG 2.5
}


def estimate_mp3_duration_ms(buffer: bytes, fallback_text_length: int = 0) -> int:
    """估算 mp3 时长（毫秒）：解析 MPEG Layer III 帧头，失败回退按体积/字数估算。

    跳过 ID3v2 标签；只统计完整帧（Layer III、合法码率/采样率），有效帧少于 3 或总时长
    不足 500ms 时回退。回退公式：``max(2500, round(len/6), chars*260)``。
    """
    size = len(buffer) if buffer else 0
    fallback = max(2500, round(size / 6), max(0, int(fallback_text_length)) * 260)
    if size < 4:
        return fallback
    offset = 0
    if buffer[:3] == b"ID3" and size >= 10:
        tag_size = (
            ((buffer[6] & 0x7F) << 21)
            | ((buffer[7] & 0x7F) << 14)
            | ((buffer[8] & 0x7F) << 7)
            | (buffer[9] & 0x7F)
        )
        offset = 10 + tag_size
        if buffer[5] & 0x10:
            offset += 10
    valid_frames = 0
    total_ms = 0.0
    cursor = offset
    while cursor + 4 <= size:
        b0 = buffer[cursor]
        b1 = buffer[cursor + 1]
        b2 = buffer[cursor + 2]
        if b0 != 0xFF or (b1 & 0xE0) != 0xE0:
            cursor += 1
            continue
        version_bits = (b1 >> 3) & 0x03
        layer_bits = (b1 >> 1) & 0x03
        bitrate_idx = (b2 >> 4) & 0x0F
        sample_rate_idx = (b2 >> 2) & 0x03
        if (
            version_bits == 1
            or layer_bits != 1
            or not 1 <= bitrate_idx <= 14
            or sample_rate_idx >= 3
        ):
            cursor += 1
            continue
        padding = (b2 >> 1) & 0x01
        is_mpeg1 = version_bits == 3
        bitrate = (_MPEG1_LAYER3_BITRATES if is_mpeg1 else _MPEG2_LAYER3_BITRATES)[bitrate_idx]
        sample_rate = _MPEG_SAMPLE_RATES[version_bits][sample_rate_idx]
        samples_per_frame = 1152 if is_mpeg1 else 576
        frame_length = (samples_per_frame // 8 * bitrate * 1000) // sample_rate + padding
        if frame_length <= 4 or cursor + frame_length > size:
            cursor += 1
            continue
        valid_frames += 1
        total_ms += samples_per_frame * 1000.0 / sample_rate
        cursor += frame_length
    if valid_frames >= 3 and total_ms >= 500:
        return round(total_ms)
    return fallback


class TtsCacheService:
    """磁盘缓存；``root`` 为空时退化为纯内存（单元测试 / 无数据目录的场景）。"""

    def __init__(
        self,
        root: Path | None,
        *,
        retention_seconds: int = RETENTION_SECONDS,
        max_bytes: int = MAX_BYTES,
    ) -> None:
        self._root = Path(root) if root is not None else None
        self._retention_seconds = max(1, int(retention_seconds))
        self._max_bytes = max(1, int(max_bytes))
        self._memory: dict[str, bytes] = {}
        self._pending_memory: dict[str, dict[str, Any]] = {}
        self._last_prune = 0.0

    # —— 路径 ——
    def _audio_path(self, cache_key: str) -> Path | None:
        return None if self._root is None else self._root / f"{cache_key}{AUDIO_SUFFIX}"

    def _pending_path(self, cache_key: str) -> Path | None:
        return None if self._root is None else self._root / PENDING_DIR_NAME / f"{cache_key}.json"

    # —— 音频 ——
    def has(self, cache_key: str) -> bool:
        if cache_key in self._memory:
            return True
        path = self._audio_path(cache_key)
        return path is not None and path.is_file()

    def size(self, cache_key: str) -> int:
        cached = self._memory.get(cache_key)
        if cached is not None:
            return len(cached)
        path = self._audio_path(cache_key)
        if path is None:
            return 0
        try:
            return path.stat().st_size
        except OSError as exc:
            logger.debug("读取 TTS 缓存大小失败 %s: %s", path, exc)
            return 0

    def read(self, cache_key: str) -> bytes:
        """整段读取；文件不存在时返回空字节串（调用方据此判断是否需要合成）。"""
        cached = self._memory.get(cache_key)
        if cached is not None:
            return cached
        path = self._audio_path(cache_key)
        if path is None:
            return b""
        try:
            return path.read_bytes()
        except OSError as exc:
            logger.debug("读取 TTS 缓存失败 %s: %s", cache_key, exc)
            return b""

    def save(self, cache_key: str, payload: bytes) -> None:
        """写入缓存；落盘失败只记日志，不影响本次播放。"""
        if not payload:
            return
        path = self._audio_path(cache_key)
        if path is None:
            self._memory[cache_key] = payload
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            # 先写临时文件再 replace：并发读取不会读到半截 mp3
            temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
            temporary.write_bytes(payload)
            temporary.replace(path)
        except OSError as exc:
            logger.warning("写入 TTS 缓存失败 %s: %s", cache_key, exc)
        self._maybe_prune()

    def touch(self, cache_key: str) -> None:
        """更新访问时间，供 LRU 淘汰使用。"""
        path = self._audio_path(cache_key)
        if path is None or not path.is_file():
            return
        try:
            os.utime(path, None)
        except OSError as exc:
            logger.debug("更新 TTS 缓存时间失败 %s: %s", cache_key, exc)

    # —— 待合成参数 ——
    def write_pending(self, cache_key: str, params: dict[str, Any]) -> None:
        payload = {**params, "createdAt": time.time()}
        path = self._pending_path(cache_key)
        if path is None:
            self._pending_memory[cache_key] = payload
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        except OSError as exc:
            logger.warning("写入 TTS 待合成参数失败 %s: %s", cache_key, exc)

    def read_pending(self, cache_key: str) -> dict[str, Any] | None:
        cached = self._pending_memory.get(cache_key)
        if isinstance(cached, dict):
            return cached
        path = self._pending_path(cache_key)
        if path is None:
            return None
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            logger.debug("读取 TTS 待合成参数失败 %s: %s", cache_key, exc)
            return None
        if not isinstance(raw, dict):
            return None
        created = raw.get("createdAt")
        if isinstance(created, (int, float)) and time.time() - float(created) > PENDING_TTL_SECONDS:
            return None
        return raw

    def discard_pending(self, cache_key: str) -> None:
        """合成成功后立即删除参数 sidecar：它含回复原文，且此时已无用（音频已落盘）。"""
        self._pending_memory.pop(cache_key, None)
        path = self._pending_path(cache_key)
        if path is None:
            return
        self._unlink(path)

    # —— 清理 ——
    def _maybe_prune(self) -> None:
        now = time.monotonic()
        if now - self._last_prune < PRUNE_INTERVAL_SECONDS:
            return
        self._last_prune = now
        self.prune()

    def prune(self, now: float | None = None) -> None:
        """删除过期音频与过期参数文件；目录不存在时静默返回。"""
        if self._root is None or not self._root.is_dir():
            return
        moment = time.time() if now is None else now
        survivors: list[tuple[float, int, Path]] = []
        total = 0
        for entry in self._root.iterdir():
            if entry.name == PENDING_DIR_NAME or not entry.is_file() or entry.suffix != AUDIO_SUFFIX:
                continue
            try:
                stat = entry.stat()
            except OSError as exc:
                logger.debug("清理 TTS 缓存时无法读取 %s: %s", entry, exc)
                continue
            if moment - stat.st_mtime > self._retention_seconds:
                self._unlink(entry)
                continue
            total += stat.st_size
            survivors.append((stat.st_mtime, stat.st_size, entry))
        self._evict(survivors, total)
        self._prune_pending(moment)

    def _evict(self, survivors: list[tuple[float, int, Path]], total: int) -> None:
        if total <= self._max_bytes:
            return
        for _mtime, size, entry in sorted(survivors):
            if total <= self._max_bytes:
                break
            self._unlink(entry)
            total -= size

    def _prune_pending(self, moment: float) -> None:
        pending_dir = self._root / PENDING_DIR_NAME if self._root is not None else None
        if pending_dir is None or not pending_dir.is_dir():
            return
        for entry in pending_dir.iterdir():
            if not entry.is_file():
                continue
            try:
                if moment - entry.stat().st_mtime > PENDING_TTL_SECONDS:
                    self._unlink(entry)
            except OSError as exc:
                logger.debug("清理 TTS 待合成参数时无法读取 %s: %s", entry, exc)
                continue

    async def run_prune_loop(self, interval_seconds: float = BACKGROUND_PRUNE_INTERVAL_SECONDS) -> None:
        """后台定期清理：首轮先扫一遍，之后每 ``interval_seconds`` 一次。

        惰性清理只在 ``save()`` 时触发，所以「进程重启后没人再合成语音」或「服务停用」
        这两种情况下，过期音频不会自己消失；常驻任务就是这一层的兜底（首轮扫描还会
        清掉上一个进程留下的残留）。扫描放线程池：目录里积累上千个文件时，
        ``iterdir + stat`` 不该占着事件循环。
        """
        interval = max(60.0, float(interval_seconds))
        while True:
            try:
                await asyncio.to_thread(self.prune)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # 清理失败只记日志：缓存是尽力而为，不能拖垮服务
                logger.warning("TTS 缓存定期清理失败: %s", exc)
            await asyncio.sleep(interval)

    @staticmethod
    def _unlink(path: Path) -> None:
        try:
            path.unlink()
        except OSError as exc:
            logger.debug("删除 TTS 缓存失败 %s: %s", path, exc)


#: 引擎枚举
ENGINE_EDGE = "edge"
ENGINE_OPENAI = "openai"
ENGINE_ALIYUN = "aliyun"
SUPPORTED_ENGINES = (ENGINE_EDGE, ENGINE_OPENAI, ENGINE_ALIYUN)

#: 默认音色（按引擎区分）
DEFAULT_VOICE = {
    ENGINE_EDGE: "zh-CN-XiaoxiaoNeural",
    ENGINE_OPENAI: "alloy",
    ENGINE_ALIYUN: "anyuqing_v3.1",
}

#: 默认模型（仅 openai 引擎使用）
DEFAULT_MODEL = "tts-1"

#: 百炼的默认模型：引擎切到 aliyun 但没改模型时用它替换 openai 的 ``tts-1``。
ALIYUN_DEFAULT_MODEL = "qwen-audio-3.1-tts-flash"

#: 掩码占位符（与 ``app_config.mask`` 保持一致）
_MASKED = ("********", "REDACTED_API_KEY")

#: ``+10%`` / ``-5%`` / ``10%`` / ``10``
_RE_RATE = re.compile(r"^[+-]?\d+(?:\.\d+)?\s*%?$")
#: ``+2Hz`` / ``-2Hz`` / ``2Hz`` / ``2``
_RE_PITCH = re.compile(r"^[+-]?\d+(?:\.\d+)?\s*(?:Hz)?$", re.IGNORECASE)

#: 结果文本最长朗读字数（规范化阶段已截断，这里只是兜底上限）
MAX_INPUT_CHARS = 600


def _is_masked(value: Any) -> bool:
    raw = clean_text(value)
    return not raw or raw in _MASKED


def _percent(value: Any, default: int = 0) -> int:
    """解析百分比参数（``"+10%"`` → ``10``）；非法值回落默认。"""
    raw = clean_text(value)
    if not raw or not _RE_RATE.match(raw):
        return default
    try:
        return round(float(raw.removesuffix("%").strip()))
    except ValueError as exc:
        logger.debug("语速参数无法解析，回落默认值 %s: %s（%s）", default, raw, exc)
        return default


def _hertz(value: Any, default: int = 0) -> int:
    """解析音调参数（``"+2Hz"`` → ``2``）。"""
    raw = clean_text(value).replace(" ", "")
    if not raw or not _RE_PITCH.match(raw):
        return default
    try:
        return round(float(raw[:-2] if raw.lower().endswith("hz") else raw))
    except ValueError as exc:
        logger.debug("音调参数无法解析，回落默认值 %s: %s（%s）", default, raw, exc)
        return default


@dataclass(frozen=True)
class TtsOptions:
    """一次合成所需的全部参数（不可变，便于缓存与签名）。"""

    enabled: bool = True
    engine: str = ENGINE_EDGE
    voice: str = DEFAULT_VOICE[ENGINE_EDGE]
    rate: int = 0
    pitch: int = 0
    model: str = DEFAULT_MODEL
    api_base: str = ""
    api_key: str = ""
    lang: str = "zh-CN"
    #: 百炼业务空间 ID（只有 aliyun 引擎使用；会拼进请求域名）。
    workspace_id: str = ""

    def cache_engine(self) -> str:
        """缓存键里的引擎段：同引擎不同模型 / 业务空间音色不同，不能共用音频。

        aliyun 的 scope 只含 workspace 与 model，**不含 API Key**：把密钥拌进缓存键
        材料没有任何收益（缓存键本身就是 sha256），反而多一处密钥流转。
        """
        if self.engine == ENGINE_OPENAI:
            return f"openai:{self.model}"
        if self.engine == ENGINE_ALIYUN:
            scope = hashlib.sha256(
                json.dumps([self.workspace_id.strip(), self.model.strip()]).encode("utf-8")
            ).hexdigest()
            return f"aliyun:{self.model.strip() or ALIYUN_DEFAULT_MODEL}:{scope}"
        return ENGINE_EDGE


def _pick(section: dict[str, Any], env: Any, key: str, env_key: str) -> Any:
    """配置优先、环境变量兜底、最后空串。"""
    value = section.get(key)
    if clean_text(value):
        return value
    return env.get(env_key, "") if env is not None else ""


def build_tts_options(section: Any = None, env: Any = None) -> TtsOptions:
    """把 ``voice`` 分区 + 环境变量归一成 :class:`TtsOptions`。"""
    voice_section = section if isinstance(section, dict) else {}
    engine = clean_text(_pick(voice_section, env, "ttsEngine", "AGENT_TTS_ENGINE")).lower() or ENGINE_EDGE
    if engine not in SUPPORTED_ENGINES:
        engine = ENGINE_EDGE
    default_voice = DEFAULT_VOICE[engine]
    voice = _pick(voice_section, env, "ttsVoice", "AGENT_TTS_VOICE")
    voice = clean_text(voice) or default_voice
    api_key = _pick(voice_section, env, "ttsApiKey", "AGENT_TTS_API_KEY")
    api_base = _pick(voice_section, env, "ttsApiBase", "AGENT_TTS_API_BASE")
    model = _pick(voice_section, env, "ttsModel", "AGENT_TTS_MODEL")
    workspace_id = _pick(voice_section, env, "ttsWorkspaceId", "AGENT_TTS_WORKSPACE_ID")
    enabled_raw = voice_section.get("ttsEnabled", True)
    # 引擎切到 aliyun 但模型还是 openai 的默认值时换成百炼默认模型：默认配置里``ttsModel = tts-1`` 是 OpenAI 口径，直接发给百炼会被拒。
    model_text = clean_text(model)
    if engine == ENGINE_ALIYUN and (not model_text or model_text == DEFAULT_MODEL):
        model_text = ALIYUN_DEFAULT_MODEL
    return TtsOptions(
        enabled=enabled_raw is not False,
        engine=engine,
        voice=voice,
        rate=_percent(_pick(voice_section, env, "ttsRate", "AGENT_TTS_RATE")),
        pitch=_hertz(_pick(voice_section, env, "ttsPitch", "AGENT_TTS_PITCH")),
        model=model_text or DEFAULT_MODEL,
        api_base=clean_text(api_base),
        api_key="" if _is_masked(api_key) else clean_text(api_key),
        lang=clean_text(voice_section.get("language")) or "zh-CN",
        workspace_id=clean_text(workspace_id),
    )


#: 首选端点（经典 Edge 朗读入口）；2026-11 实测唯一可握手的入口
ENDPOINT_PRIMARY = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1"

#: 端点覆盖入口（逗号分隔可覆盖整张候选表）
ENDPOINT_ENV = "AGENT_TTS_EDGE_ENDPOINT"
#: 令牌版本覆盖入口（逗号分隔；缺省只用服务端当前认可的版本 2）
VERSION_ENV = "AGENT_TTS_EDGE_GEC_VERSION"
#: 代理覆盖入口；留空时交给 ``websockets`` 按 ``HTTPS_PROXY`` / ``ALL_PROXY`` 自行判断
PROXY_ENV = "AGENT_TTS_EDGE_PROXY"

#: 浏览器扩展的 Origin：服务端会校验它，缺了直接 403
ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold"

#: 握手 UA：**主版本号 + ``Edg/``** 是关键。完整版本号（``143.0.3650.75``）或拼错的``Ed/`` 都会被判成非 Edge 浏览器而 403，即使 token 完全正确。
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    f"(KHTML, like Gecko) Chrome/{CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 "
    f"Edg/{CHROMIUM_MAJOR_VERSION}.0.0.0"
)

#: 输出格式：24kHz / 48kbps 单声道 mp3，体积与清晰度的常用折中
OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3"

#: 单次合成的整体超时（连接 + 合成）。参考实现用 6 秒
SYNTHESIS_TIMEOUT_SECONDS = 6.0
#: 握手超时
OPEN_TIMEOUT_SECONDS = 5.0
#: 首帧之前的静默兜底（防止云端不关闭连接也不发数据）
FIRST_FRAME_TIMEOUT_SECONDS = 4.0
#: 发帧超时：TLS 写同样会卡住，不能只靠外层兜底
SEND_TIMEOUT_SECONDS = 3.0
#: 单次合成的重试轮数。跨境链路偶发丢包时重试一次比让整轮对话失声划算
RETRY_ATTEMPTS = 2
#: 重试之间的退避（秒）；用户正在等这句话，只做短退避
RETRY_BACKOFF_SECONDS = 0.3
#: 对冲延迟：首发这么久还没结果，就并发补发一次，谁先回来用谁
HEDGE_DELAY_SECONDS = 2.5
#: 取消慢任务时的等待上限。取消握手本身也可能卡住，死等会把对冲省下的时间赔回去
CANCEL_GRACE_SECONDS = 0.5
#: 单次合成的总预算（跨候选 / 对冲 / 重试），保证接口不会挂着等几十秒
TOTAL_BUDGET_SECONDS = 14.0

#: 令牌版本 → 生成函数
_GEC_GENERATORS = {
    PLAIN_GEC_VERSION: plain_gec_token,
    OBFUSCATED_GEC_VERSION: obfuscated_gec_token,
}


class EdgeTtsError(RuntimeError):
    """edge-tts 合成失败（网络 / 403 / 空音频）。"""


def _consume_exception(task: asyncio.Task[Any]) -> None:
    """消费掉任务的异常，避免被丢弃的对冲任务刷 "Task exception was never retrieved"。"""
    if task.cancelled():
        return
    task.exception()


def _settle(task: asyncio.Task[bytes]) -> bytes | Exception:
    """从已完成的任务里取出音频；失败时把异常交回，由调用方决定要不要再来一次。"""
    if task.cancelled():
        return EdgeTtsError("尝试被取消")
    error = task.exception()
    if error is not None:
        # CancelledError 是 BaseException，换成普通异常，别让它穿透到 HTTP 层取消整个请求
        return error if isinstance(error, Exception) else EdgeTtsError(str(error))
    audio = task.result()
    if audio:
        return audio
    return EdgeTtsError("空音频")


async def _cancel_all(tasks: set[asyncio.Task[Any]]) -> None:
    """取消仍在跑的任务，但只做有限等待。

    取消时的 close 握手本身也可能卡住（实测把 6 秒的超时拖成 16 秒），死等它会把
    对冲省下的时间又赔回去。没能在宽限期内收尾的任务交给事件循环回收。
    """
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.wait(tasks, timeout=CANCEL_GRACE_SECONDS)


def default_endpoints() -> tuple[str, ...]:
    """候选端点：环境变量覆盖优先，否则只用首选端点。"""
    override = str(os.environ.get(ENDPOINT_ENV, "") or "").strip()
    if override:
        return tuple(item.strip() for item in override.split(",") if item.strip())
    return (ENDPOINT_PRIMARY,)


def default_versions() -> tuple[str, ...]:
    """候选令牌版本：只留版本 2（版本 1 已被服务端淘汰，试了也是白等一次 403）。"""
    override = str(os.environ.get(VERSION_ENV, "") or "").strip()
    if override:
        allowed = tuple(item.strip() for item in override.split(",") if item.strip() in _GEC_GENERATORS)
        if allowed:
            return allowed
    return (OBFUSCATED_GEC_VERSION,)


def _audio_payload(frame: bytes) -> bytes:
    """从二进制帧里取出音频负载；不是音频帧时返回空。"""
    if len(frame) < 2:
        return b""
    header_len = int.from_bytes(frame[:2], "big")
    if len(frame) < 2 + header_len:
        return b""
    header = frame[2 : 2 + header_len].decode("utf-8", "ignore")
    if "Path:audio" not in header:
        return b""
    return frame[2 + header_len :]


def _speech_config_message() -> str:
    payload = {
        "context": {
            "synthesis": {
                "audio": {
                    "metadataoptions": {"sentenceBoundaryEnabled": "false", "wordBoundaryEnabled": "false"},
                    "outputFormat": OUTPUT_FORMAT,
                }
            }
        }
    }
    return (
        "Content-Type:application/json;charset=utf-8\r\nPath:speech.config\r\n\r\n"
        f"{json.dumps(payload, ensure_ascii=False)}\r\n"
    )


def _ssml_message(ssml: str) -> str:
    request_id = uuid.uuid4().hex
    return f"X-RequestId:{request_id}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n{ssml}"


class EdgeTtsProvider:
    """无状态合成器；唯一的进程内状态是「上次成功的端点 + 令牌版本」。"""

    id = "edge"

    def __init__(self, *, env: Mapping[str, str] | None = None, timeout: float = SYNTHESIS_TIMEOUT_SECONDS) -> None:
        self._env = env if env is not None else os.environ
        self._timeout = max(1.0, float(timeout))
        self._preferred: tuple[str, str] | None = None

    # —— 候选组合 ——
    def _variants(self) -> list[tuple[str, str]]:
        variants = [(endpoint, version) for endpoint in default_endpoints() for version in default_versions()]
        if self._preferred in variants:
            variants.remove(self._preferred)
            variants.insert(0, self._preferred)
        return variants

    def _build_uri(self, endpoint: str, version: str) -> str:
        token = _GEC_GENERATORS[version]()
        connection_id = uuid.uuid4().hex
        separator = "&" if "?" in endpoint else "?"
        return (
            f"{endpoint}{separator}TrustedClientToken={TRUSTED_CLIENT_TOKEN}"
            f"&Sec-MS-GEC={token}&Sec-MS-GEC-Version={version}&ConnectionId={connection_id}"
        )

    @staticmethod
    def _headers() -> dict[str, str]:
        return {
            "Pragma": "no-cache",
            "Cache-Control": "no-cache",
            "User-Agent": USER_AGENT,
            "Accept-Encoding": "gzip, deflate, br, zstd",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            # 扩展每次握手都会带一个随机 MUID；缺了会被当成异常客户端
            "Cookie": f"muid={generate_muid()};",
        }

    # —— 合成 ——
    async def synthesize(
        self,
        text: str,
        *,
        voice: str,
        rate: int = 0,
        pitch: int = 0,
        lang: str = "zh-CN",
    ) -> bytes:
        """把文本合成为 mp3 字节；全部候选都失败时抛 :class:`EdgeTtsError`。"""
        from websockets.asyncio.client import connect
        from websockets.typing import Origin

        # 这条链路常走 ``HTTPS_PROXY``：握手超时 / 被取消时 uvloop 会在 connection_made之前回调 connection_lost，上游会抛 AttributeError（只脏日志，不影响本函数的失败结果）。安装幂等，放在真正用得着 websockets 的这里，不加重冷启动。
        install_connection_lost_guard()

        ssml = build_ssml(text, voice=voice, rate=rate, pitch=pitch, lang=lang)
        failures: list[str] = []
        try:
            # 总预算兜住「取消握手又卡 10 秒」这类连环等待：单次超时管不住整体时长
            async with asyncio.timeout(TOTAL_BUDGET_SECONDS):
                for attempt in range(RETRY_ATTEMPTS):
                    if attempt:
                        await asyncio.sleep(RETRY_BACKOFF_SECONDS * attempt)
                    for endpoint, version in self._variants():
                        try:
                            audio = await self._hedged(
                                # 默认参数绑定当轮的 endpoint/version：缺了会闭包捕获循环变量
                                lambda ep=endpoint, ver=version: self._attempt(connect, Origin, ep, ver, ssml)
                            )
                        except Exception as exc:
                            failures.append(f"{endpoint}@{version}: {type(exc).__name__} {exc}")
                            logger.debug("edge-tts 候选失败 %s@%s: %s", endpoint, version, exc)
                            continue
                        if audio:
                            self._preferred = (endpoint, version)
                            return audio
                        failures.append(f"{endpoint}@{version}: 空音频")
        except TimeoutError as exc:
            raise EdgeTtsError(f"edge-tts 合成超过总预算 {TOTAL_BUDGET_SECONDS}s") from exc
        # 重试会把同一条错误重复记下来，去重后再截断，别让 503 的文案自己刷屏
        raise EdgeTtsError("edge-tts 合成失败：" + "；".join(list(dict.fromkeys(failures))[:3]))

    async def _hedged(self, attempt: Callable[[], Coroutine[Any, Any, bytes]]) -> bytes:
        """先只发一次；``HEDGE_DELAY_SECONDS`` 内没有结果就并发补发一次，谁先回来用谁。

        这条链路的故障形态是「握手 / 首帧无响应」，不是「快速报错」：只做顺序重试的话，
        用户得先白等一整个超时（实测 16 秒）才轮到第二次。对冲把最坏等待压到
        「对冲延迟 + 一次正常合成」。

        快速报错（401/403）**不**对冲 —— 那是明确拒绝，同样的请求再发一次结果一样，
        交给上层重试循环决定要不要退避重来。

        ``attempt`` 的类型是 ``Callable[[], Coroutine[...]]`` 而不是更宽的 ``Awaitable``：
        内层用 ``asyncio.create_task()`` 派发，而它**只接受协程**（传 ``Future`` 或普通
        可等待对象会抛 ``TypeError``）。声明成 ``Awaitable`` 会让类型检查放过这类误用，
        等到运行期才发现。
        """
        in_flight: set[asyncio.Task[bytes]] = set()
        failures: list[Exception] = []

        def start() -> None:
            task = asyncio.create_task(attempt())
            task.add_done_callback(_consume_exception)
            in_flight.add(task)

        start()
        hedged = False
        try:
            while in_flight:
                done, _ = await asyncio.wait(
                    in_flight,
                    # 还没对冲过就只等一个对冲窗口，之后一直等到有人完成（由总预算兜底）
                    timeout=None if hedged else HEDGE_DELAY_SECONDS,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for task in done:
                    in_flight.discard(task)
                    outcome = _settle(task)
                    if isinstance(outcome, bytes):
                        return outcome
                    failures.append(outcome)
                if done:
                    continue
                if hedged:
                    # 两个都在冲且已过对冲窗口：不再干等，交给上层决定重试
                    failures.append(EdgeTtsError("合成超时"))
                    break
                hedged = True
                logger.debug("edge-tts 首发 %.1fs 无响应,并发补发一次", HEDGE_DELAY_SECONDS)
                start()
        finally:
            await _cancel_all(in_flight)
        if failures:
            raise failures[-1]
        raise EdgeTtsError("合成未产生结果")

    def _connect_extra(self) -> dict[str, Any]:
        """显式配置了代理才传 ``proxy``，否则交给 ``websockets`` 读标准代理环境变量。"""
        proxy = str(self._env.get(PROXY_ENV, "") or "").strip()
        return {"proxy": proxy} if proxy else {}

    async def _attempt(self, connect: Any, origin_type: Any, endpoint: str, version: str, ssml: str) -> bytes:
        """单次尝试：握手 → 发两帧 → 收音频。"""
        async with asyncio.timeout(self._timeout):
            async with connect(
                self._build_uri(endpoint, version),
                additional_headers=self._headers(),
                origin=origin_type(ORIGIN),
                open_timeout=OPEN_TIMEOUT_SECONDS,
                max_size=None,
                **self._connect_extra(),
            ) as socket:
                # TLS 写同样会卡住，单独设超时，别指望外层兜底能及时收场
                await asyncio.wait_for(socket.send(_speech_config_message()), SEND_TIMEOUT_SECONDS)
                await asyncio.wait_for(socket.send(_ssml_message(ssml)), SEND_TIMEOUT_SECONDS)
                return await self._collect(socket)

    async def _collect(self, socket: Any) -> bytes:
        """读到 ``Path:turn.end`` 为止，期间拼接所有音频帧。"""
        chunks: list[bytes] = []
        while True:
            try:
                message = await asyncio.wait_for(socket.recv(), timeout=FIRST_FRAME_TIMEOUT_SECONDS)
            except TimeoutError as exc:
                if chunks:
                    # 已经拿到音频但迟迟没有 turn.end：按成功处理，避免丢掉整段语音
                    break
                raise EdgeTtsError("等待首帧超时") from exc
            if isinstance(message, str):
                if "Path:turn.end" in message:
                    break
                continue
            payload = _audio_payload(bytes(message))
            if payload:
                chunks.append(payload)
        if not chunks:
            raise EdgeTtsError("未收到音频数据")
        return b"".join(chunks)


#: 默认 API Base（OpenAI 官方；自建网关填自己的，如 ``https://api.deepseek.com/v1`` 兼容网关）
DEFAULT_API_BASE = "https://api.openai.com/v1"

#: 默认模型与音色

#: 单次请求超时（秒）
REQUEST_TIMEOUT_SECONDS = 15.0

#: ``speed`` 的合法区间（OpenAI 文档口径）
MIN_SPEED = 0.25
MAX_SPEED = 4.0


class OpenAiTtsError(RuntimeError):
    """OpenAI 兼容接口合成失败。"""


def rate_to_speed(rate: int) -> float:
    """``+20%`` → ``1.2``；越界时夹到合法区间。"""
    speed = 1.0 + (int(rate) / 100.0)
    return max(MIN_SPEED, min(MAX_SPEED, speed))


def _endpoint(api_base: str) -> str:
    base = str(api_base or "").strip().rstrip("/") or DEFAULT_API_BASE
    return f"{base}/audio/speech"


class OpenAiTtsProvider:
    """OpenAI 兼容合成器。"""

    id = "openai"

    def __init__(self, env: Mapping[str, str] | None = None, timeout: float = REQUEST_TIMEOUT_SECONDS) -> None:
        self._env = env
        self._timeout = max(1.0, float(timeout))

    async def synthesize(
        self,
        text: str,
        *,
        voice: str,
        rate: int = 0,
        pitch: int = 0,
        model: str = DEFAULT_MODEL,
        api_base: str = DEFAULT_API_BASE,
        api_key: str = "",
    ) -> bytes:
        """请求合成；``pitch`` 仅用于对齐调用契约，OpenAI 侧忽略。"""
        del pitch
        key = str(api_key or "").strip()
        if not key:
            raise OpenAiTtsError("未配置 TTS API Key")
        payload = {
            "model": str(model or DEFAULT_MODEL).strip() or DEFAULT_MODEL,
            "input": text,
            "voice": str(voice or DEFAULT_VOICE[ENGINE_OPENAI]).strip() or DEFAULT_VOICE[ENGINE_OPENAI],
            "speed": rate_to_speed(rate),
            "response_format": "mp3",
        }
        url = _endpoint(api_base)
        # 复用进程级连接池；超时按请求传入，避免并发请求互相改超时。
        try:
            response = await shared_http_client().post(
                url,
                json=payload,
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                timeout=self._timeout,
            )
            response.raise_for_status()
            audio = response.content
        except httpx.HTTPStatusError as exc:
            raise OpenAiTtsError(f"OpenAI TTS 返回 {exc.response.status_code}") from exc
        except httpx.HTTPError as exc:
            raise OpenAiTtsError(f"OpenAI TTS 请求失败: {exc}") from exc
        if not audio:
            raise OpenAiTtsError("OpenAI TTS 返回空音频")
        return audio


#: 密钥长度（字节）。32 字节 = 256 bit，直接给 HMAC-SHA256 用
SECRET_BYTES = 32

#: 环境变量名
SECRET_ENV = "AGENT_TTS_SECRET"  # noqa: S105 — 环境变量名，非凭据

#: 落盘文件名（在 ``<data_dir>/secrets/`` 下）
SECRET_FILENAME = "agent_tts.key"  # noqa: S105 — 密钥落盘文件名，非凭据


class TtsSecretError(RuntimeError):
    """签名密钥不可用（目录不可写、文件损坏等）。"""


def _normalize(raw: str) -> str:
    return str(raw or "").strip()


def _read_key_file(path: Path) -> str:
    try:
        key = _normalize(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise TtsSecretError(f"读取 TTS 签名密钥失败: {exc}") from exc
    if not key:
        raise TtsSecretError("TTS 签名密钥文件为空")
    return key


def _create_key_file(path: Path) -> str:
    """原子创建密钥文件；并发下输的那一方重读赢家的内容。"""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        os.chmod(path.parent, 0o700)
    except OSError:
        # 非 POSIX 或权限不足时不必致命：目录归属已经是当前用户
        logger.debug("无法收紧 TTS 密钥目录权限: %s", path.parent)
    key = secrets.token_hex(SECRET_BYTES)
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        # 并发启动时另一个进程先创建了密钥：读赢家的那份，别覆盖
        logger.debug("TTS 签名密钥已存在，复用现有文件: %s", path)
        return _read_key_file(path)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        handle.write(f"{key}\n")
    return key


def load_signing_secret(secrets_dir: Path | None, env: Mapping[str, str] | None = None) -> str:
    """解析签名密钥；``secrets_dir`` 为空且无环境变量时退化为进程内随机密钥。

    进程内随机密钥意味着「重启后旧 URL 全部失效」，只有在既没配环境变量、
    也没有数据目录（例如单元测试）时才走到这一步。
    """
    source = env if env is not None else os.environ
    from_env = _normalize(source.get(SECRET_ENV, ""))
    if from_env:
        return from_env
    if secrets_dir is None:
        logger.debug("TTS 未配置持久化密钥，使用进程内临时密钥")
        return secrets.token_hex(SECRET_BYTES)
    path = Path(secrets_dir) / SECRET_FILENAME
    if path.exists():
        return _read_key_file(path)
    return _create_key_file(path)
