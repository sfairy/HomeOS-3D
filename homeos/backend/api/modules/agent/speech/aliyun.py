"""阿里云百炼（DashScope）语音合成。

对齐参考实现 ``aliyun-tts.provider.ts``：百炼的 TTS 是 **SSE 流式**接口，每行
``data: {json}``，音频按句返回（base64 mp3 分片），直到 ``output.finish_reason == "stop"``。
拿到分片不能立刻当成功 —— 没有音频就 ``stop`` 说明上游拒绝了这次合成（例如音色不支持），
必须报错让上层熔断，而不是把空文件写进缓存。

URL 由业务空间（workspace）拼出来：``https://{workspaceId}.cn-beijing.maas.aliyuncs.com``。
workspace 是管理台里的业务空间 ID，格式固定（字母 / 数字 / 连字符，<=63），
在这里做严格校验 —— 它会被直接拼进域名，接受任意字符串等于把请求发到任意主机。
"""

from __future__ import annotations

import base64
import binascii
import json
import logging
import re
from collections.abc import AsyncIterator
from typing import Any

import httpx

from ..shared_http import shared_http_client

logger = logging.getLogger("homeos.agent.speech.aliyun")

#: 默认模型（百炼 TTS Flash）
ALIYUN_TTS_MODEL = "qwen-audio-3.1-tts-flash"
#: 默认音色
ALIYUN_TTS_VOICE = "anyuqing_v3.1"

#: 请求超时：SSE 合成比一次性接口慢，参考实现用 60s
REQUEST_TIMEOUT_SECONDS = 60.0

#: 业务空间 ID 的白名单形状（直接拼进域名，必须严格）
_WORKSPACE_RE = re.compile(r"^[A-Za-z0-9-]{1,63}$")

#: 掩码占位符：与本项目其它密钥字段一致
_MASKED_KEYS = frozenset({"********", "REDACTED_API_KEY"})


class AliyunTtsError(RuntimeError):
    """百炼合成失败（业务空间 / 密钥缺失、上游拒绝、无音频）。"""


def build_endpoint(workspace_id: str) -> str:
    """按业务空间拼合成端点；非法 workspace 直接抛错（不拼半个域名出去）。"""
    workspace = str(workspace_id or "").strip()
    if not _WORKSPACE_RE.match(workspace):
        raise AliyunTtsError("百炼 TTS 需要合法的北京地域业务空间 ID")
    return f"https://{workspace}.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer"


def _decode_audio(encoded: Any) -> bytes:
    """分片音频解码；坏 base64 视为上游错误（静默丢弃会得到残缺音频）。"""
    try:
        return base64.b64decode(str(encoded or ""), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise AliyunTtsError("百炼 TTS 返回的音频分片无法解码") from exc


def _parse_event(line: str) -> dict[str, Any] | None:
    """解析一行 SSE；非 ``data:`` 行返回 ``None``。"""
    if not line.startswith("data:"):
        return None
    raw = line[5:].strip()
    if not raw:
        return None
    try:
        payload = json.loads(raw)
    except ValueError as exc:  # fmt: skip
        raise AliyunTtsError("百炼 TTS 返回了无法解析的事件") from exc
    if not isinstance(payload, dict):
        raise AliyunTtsError("百炼 TTS 返回了无法解析的事件")
    return payload


class AliyunTtsProvider:
    """百炼流式合成器。"""

    id = "aliyun"

    def __init__(self, timeout: float = REQUEST_TIMEOUT_SECONDS) -> None:
        self._timeout = max(1.0, float(timeout))

    async def synthesize(
        self,
        text: str,
        *,
        voice: str = ALIYUN_TTS_VOICE,
        model: str = ALIYUN_TTS_MODEL,
        workspace_id: str = "",
        api_key: str = "",
        rate: int = 0,
        pitch: int = 0,
    ) -> bytes:
        """请求合成并拼出完整 mp3。

        ``rate`` / ``pitch`` 只为对齐统一调用契约保留：百炼接口当前不接受语速 / 音调参数，
        传了也不会生效（与参考实现相同）。
        """
        del rate, pitch
        workspace = str(workspace_id or "").strip()
        key = str(api_key or "").strip()
        if not key or key in _MASKED_KEYS:
            raise AliyunTtsError("未配置百炼 TTS API Key")
        url = build_endpoint(workspace)
        payload = {
            "model": str(model or ALIYUN_TTS_MODEL).strip() or ALIYUN_TTS_MODEL,
            "input": {
                "text": text,
                "voice": str(voice or ALIYUN_TTS_VOICE).strip() or ALIYUN_TTS_VOICE,
                "format": "mp3",
            },
        }
        headers = {
            "Authorization": f"Bearer {key}",
            "X-DashScope-SSE": "enable",
            "Content-Type": "application/json",
        }
        chunks: list[bytes] = []
        finished = False
        try:
            async with shared_http_client().stream(
                "POST", url, json=payload, headers=headers, timeout=self._timeout
            ) as response:
                if response.status_code >= 400:
                    raise AliyunTtsError(f"百炼 TTS 返回 HTTP {response.status_code}")
                async for event in self._iter_events(response):
                    output = event.get("output")
                    if event.get("code"):
                        logger.warning("百炼 TTS 拒绝了合成请求: %s", event.get("code"))
                        raise AliyunTtsError("百炼 TTS 拒绝了这次合成请求")
                    if not isinstance(output, dict):
                        continue
                    audio = output.get("audio")
                    if isinstance(audio, dict) and audio.get("data"):
                        decoded = _decode_audio(audio.get("data"))
                        if decoded:
                            chunks.append(decoded)
                    if output.get("finish_reason") == "stop":
                        finished = True
                        break
        except httpx.HTTPError as exc:
            raise AliyunTtsError("百炼 TTS 请求失败") from exc
        if not finished:
            raise AliyunTtsError("百炼 TTS 音频流在合成完成前结束")
        if not chunks:
            raise AliyunTtsError("百炼 TTS 未返回音频")
        return b"".join(chunks)

    async def _iter_events(self, response: httpx.Response) -> AsyncIterator[dict[str, Any]]:
        """逐行解析 SSE：``aiter_lines`` 只负责切行，语义在这里收敛。"""
        async for line in response.aiter_lines():
            event = _parse_event(line)
            if event is not None:
                yield event


__all__ = [
    "ALIYUN_TTS_MODEL",
    "ALIYUN_TTS_VOICE",
    "REQUEST_TIMEOUT_SECONDS",
    "AliyunTtsError",
    "AliyunTtsProvider",
    "build_endpoint",
]
