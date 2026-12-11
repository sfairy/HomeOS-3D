"""智能管家路由（``/api/v1/agent/*``），对齐 Nest ``AgentController``。"""

from __future__ import annotations

import asyncio
import inspect
import ipaddress
import json
import logging
import re
from typing import Any
from urllib.parse import urlsplit

from fastapi import Depends, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, model_validator

from .router import NestRouter
from ..dependencies import license_feature, owner_only_user
from ..domains.agent.memory.memory_store import MAX_PREFERENCES
from ..domains.agent.providers.implementations import DeepseekLlmProvider
from ..domains.agent.runtime.agent_actor import AgentActor
from ..domains.license import features as feature_codes
from ..platform.core.http.errors import BusinessException, ErrorCode
from ..platform.security.auth_context import require_user
from ..platform.security.limiter import rate_limit_authenticated

logger = logging.getLogger("homeos.api.agent")

router = NestRouter(
    prefix="/agent",
    tags=["agent"],
    dependencies=[license_feature(feature_codes.FEATURE_AGENT)],
)

#: 对话限流：单用户单 IP 每 60 秒最多 N 次。
#: 一次请求最坏会跑满 MAX_ROUNDS 轮 tool-calling，按分钟级的宽松上限即可拦住
#: 「误触发唤醒词 / 客户端重试风暴」，正常对话（几秒一句）远不会命中。
_CHAT_RATE_LIMIT = 20
_CHAT_RATE_WINDOW_SECONDS = 60.0

#: 对话历史单条上限
_HISTORY_MAX = 16
#: message 最长字符数
_MESSAGE_MAX = 500
#: history[].content 最长字符数
_CONTENT_MAX = 2000
#: sessionId 最长字符数
_SESSION_ID_MAX = 64
#: 语音上下文字段长度上限（对齐参考 ``VoiceContextDto``）
_VOICE_ID_MAX = 96
#: 语音能力声明上限
_VOICE_CAPABILITIES_MAX = 16
#: 单个能力名长度上限
_VOICE_CAPABILITY_MAX = 64


class ChatDto(BaseModel):
    """``/agent/chat`` 请求体（校验文案与 Nest ``chat.dto.ts`` 逐字一致）。"""

    model_config = ConfigDict(extra="forbid")

    message: Any = None
    history: Any = None
    sessionId: Any = None
    #: 语音上下文（只有音箱端携带）：``protocolVersion`` / ``gatewayId`` / ``speakerId`` /
    #: ``conversationId`` / ``turnId`` / ``capabilities``。web 对话不传。
    voiceContext: Any = None

    @model_validator(mode="before")
    @classmethod
    def _validate_like_nest(cls, data: Any) -> Any:
        """复刻 Nest ValidationPipe 的字段校验与失败文案（首个失败即 400）。

        采用「模型级」校验，使 Pydantic 错误 ``loc`` 为空，
        从而由全局异常处理器输出与 Nest 完全一致的 message（不带 ``字段:`` 前缀）。
        """
        if not isinstance(data, dict):
            return data
        message = data.get("message")
        if not isinstance(message, str):
            raise ValueError("message 须为字符串")
        if message == "":
            raise ValueError("message 不能为空")
        if len(message) > _MESSAGE_MAX:
            raise ValueError(f"message 最长 {_MESSAGE_MAX} 字符")

        history = data.get("history")
        if history is not None:
            if not isinstance(history, list):
                raise ValueError("history 须为数组")
            if len(history) > _HISTORY_MAX:
                raise ValueError(f"history 最多 {_HISTORY_MAX} 条")
            for item in history:
                role = item.get("role") if isinstance(item, dict) else None
                content = item.get("content") if isinstance(item, dict) else None
                if role not in ("user", "assistant"):
                    raise ValueError("role 须为 user 或 assistant")
                if not isinstance(content, str):
                    raise ValueError("content 须为字符串")
                if content == "":
                    raise ValueError("content 不能为空")
                if len(content) > _CONTENT_MAX:
                    raise ValueError(f"content 最长 {_CONTENT_MAX} 字符")

        session_id = data.get("sessionId")
        if session_id is not None:
            if not isinstance(session_id, str):
                raise ValueError("sessionId 须为字符串")
            if len(session_id) > _SESSION_ID_MAX:
                raise ValueError(f"sessionId 最长 {_SESSION_ID_MAX} 字符")

        voice = data.get("voiceContext")
        if voice is not None:
            _validate_voice_context(voice)
        return data


def _validate_voice_context(voice: Any) -> dict[str, Any]:
    """校验语音上下文（对齐参考 ``VoiceContextDto``）。

    字段长度上限与参考一致（96 / 16 / 64）：这些值是音箱侧生成的，超长只可能是伪造或
    编码错误，早拒比拿去拼会话 key 安全。
    """
    if not isinstance(voice, dict):
        raise ValueError("voiceContext 须为对象")
    if voice.get("protocolVersion") != 1:
        raise ValueError("voiceContext.protocolVersion 须为 1")
    for field in ("gatewayId", "speakerId", "conversationId", "turnId"):
        value = voice.get(field)
        if not isinstance(value, str) or not value:
            raise ValueError(f"voiceContext.{field} 须为非空字符串")
        if len(value) > _VOICE_ID_MAX:
            raise ValueError(f"voiceContext.{field} 最长 {_VOICE_ID_MAX} 字符")
    request_id = voice.get("requestId")
    if request_id is not None:
        if not isinstance(request_id, str) or len(request_id) > _VOICE_ID_MAX:
            raise ValueError(f"voiceContext.requestId 最长 {_VOICE_ID_MAX} 字符")
    capabilities = voice.get("capabilities")
    if capabilities is not None:
        if not isinstance(capabilities, list):
            raise ValueError("voiceContext.capabilities 须为数组")
        if len(capabilities) > _VOICE_CAPABILITIES_MAX:
            raise ValueError(f"voiceContext.capabilities 最多 {_VOICE_CAPABILITIES_MAX} 项")
        for item in capabilities:
            if not isinstance(item, str):
                raise ValueError("voiceContext.capabilities 每项须为字符串")
            if len(item) > _VOICE_CAPABILITY_MAX:
                raise ValueError(f"voiceContext.capabilities 每项最长 {_VOICE_CAPABILITY_MAX} 字符")
    return voice


def _service(request: Request):
    return request.app.state.agent_service


def _actor_from_user(user: dict[str, Any]) -> AgentActor:
    """把鉴权用户字典转为 Agent 执行身份（携带实体级 restrictions）。"""
    return AgentActor(
        restrictions=user.get("restrictions"),
        user_id=user.get("userId"),
        username=user.get("username"),
        role=str(user.get("role") or "") or None,
    )


def _normalized_history(dto: ChatDto) -> list[dict[str, str]]:
    history = dto.history if isinstance(dto.history, list) else []
    return [
        {"role": str(item.get("role")), "content": str(item.get("content"))}
        for item in history
        if isinstance(item, dict)
    ]


def _error_message(exc: BaseException) -> str:
    """对齐 Nest ``getErrorMessage``：取异常 message，空则用类名兜底。"""
    text = str(exc or "").strip()
    if not text:
        message = getattr(exc, "message", None)
        text = str(message or "").strip()
    return text or type(exc).__name__


class MemoryDto(BaseModel):
    """长期记忆写入请求（别名 / 偏好）。"""

    model_config = ConfigDict(extra="forbid")

    alias: Any = None
    value: Any = None
    kind: str = "alias"


class SessionClearDto(BaseModel):
    """清空一段服务端会话上下文（前端「清空记录 / 删除对话」）。"""

    model_config = ConfigDict(extra="forbid")

    sessionId: Any = None


def _memory_scope(user: dict[str, Any]) -> str:
    return f"user:{user.get('userId') or user.get('username') or 'anon'}"


@router.get("/memories")
async def list_memories(
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """列出当前用户的长期记忆（设置页管理入口）。"""
    memory = getattr(request.app.state, "agent_memory", None)
    if memory is None:
        return {"items": []}
    return {"items": memory.list_memories(_memory_scope(user))}


@router.post("/memories")
async def remember(
    dto: MemoryDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """新增 / 覆盖一条别名或偏好。"""
    memory = getattr(request.app.state, "agent_memory", None)
    if memory is None:
        raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, "长期记忆未启用")
    alias = str(dto.alias or "").strip()
    value = str(dto.value or "").strip()
    kind = "preference" if dto.kind == "preference" else "alias"
    if kind == "preference" and not alias:
        # 偏好不需要用户自己想 key：取内容前 40 字生成稳定 key，重复表达覆盖而不是堆叠
        alias = f"pref:{value.lower()[:40]}"
    if len(alias) < 2 or len(alias) > 80 or not value or len(value) > 200:
        raise BusinessException(ErrorCode.VALIDATION_FAILED, "别名或记忆内容不合法")
    if kind == "preference":
        # 与工具层同一份上限：系统提示逐条拼接，设置页也不能无限堆
        existing = [item for item in memory.list_memories(_memory_scope(user)) if item.get("kind") == "preference"]
        if len(existing) >= MAX_PREFERENCES and all(item.get("key") != alias.lower() for item in existing):
            raise BusinessException(
                ErrorCode.VALIDATION_FAILED,
                f"偏好记忆已满（最多 {MAX_PREFERENCES} 条），请先删除一些再记新的",
            )
    memory.remember(_memory_scope(user), alias, value, kind)
    return {"ok": True, "items": memory.list_memories(_memory_scope(user))}


@router.delete("/memories")
async def clear_memories(
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """清空当前用户的全部长期记忆（设置页「清空全部」）。"""
    memory = getattr(request.app.state, "agent_memory", None)
    if memory is not None:
        memory.clear(_memory_scope(user))
    return {"ok": True, "items": []}


@router.delete("/memories/{alias}")
async def forget(
    alias: str,
    request: Request,
    kind: str = "alias",
    user: dict[str, Any] = Depends(require_user),
):
    """忘记一条记忆。"""
    memory = getattr(request.app.state, "agent_memory", None)
    if memory is None:
        return {"ok": True}
    removed = memory.forget(_memory_scope(user), alias, "preference" if kind == "preference" else "alias")
    return {"ok": removed}


# --- 模型连接自检 -------------------------------------------------------------
# 对齐上游 ``POST /agent/model/test``：允许「先测后存」—— 设置页改了 base / model / key
# 但还没保存时就能验证。密钥回传掩码占位符时按「沿用已保存密钥」处理，且必须 base
# 与已保存一致；否则等于让管理员拿已存密钥去探任意服务器（SSRF + 凭据外泄）。


class ModelTestDto(BaseModel):
    """``/agent/model/test`` 请求体（字段全部可选，缺失即 ``invalidInput``）。"""

    model_config = ConfigDict(extra="ignore")

    apiBase: Any = None
    model: Any = None
    apiKey: Any = None
    provider: Any = None


def _parse_model_base(raw: Any) -> str | None:
    """只接受 http(s)、无凭据 / 查询串 / 片段的 base；其余返回 ``None``。"""
    text = str(raw or "").strip()
    if not text:
        return None
    try:
        parsed = urlsplit(text)
    except ValueError:  # fmt: skip
        return None
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return None
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        return None
    return text.rstrip("/")


def _is_private_or_local_host(base: str) -> bool:
    """内网 / 本机地址判定：这些地址允许不填密钥（Ollama / LM Studio 常见）。"""
    host = (urlsplit(base).hostname or "").strip().lower()
    if not host:
        return False
    if host == "localhost" or host.endswith(".local"):
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:  # fmt: skip
        return False
    return address.is_private or address.is_loopback or address.is_link_local


async def _saved_model_credentials(request: Request) -> tuple[str, str]:
    """已保存的 ``(apiBase, apiKey)``；读不到时返回空串（调用方按 missingKey 处理）。"""
    config_service = getattr(request.app.state, "agent_config", None)
    getter = getattr(config_service, "get_config", None)
    if not callable(getter):
        return "", ""
    try:
        config = getter()
        if inspect.isawaitable(config):
            config = await config
    except Exception as exc:
        logger.debug("读取已保存模型配置失败: %s", exc)
        return "", ""
    return str(getattr(config, "api_base", "") or ""), str(getattr(config, "api_key", "") or "")


@router.post("/model/test")
async def test_model_connection(
    dto: ModelTestDto,
    request: Request,
    response: Response,
    user: Any = Depends(owner_only_user),
):
    """模型连接自检（先测后存）：返回 ``{"status": ...}``，不落库、不缓存。"""
    del user
    # 结果与凭据相关，任何中间层都不许缓存。
    response.headers["Cache-Control"] = "no-store"
    base = _parse_model_base(dto.apiBase)
    model = str(dto.model or "").strip()
    if not base or not model:
        return {"status": "invalidInput"}
    provider = str(dto.provider or "").strip().lower()
    api_key = str(dto.apiKey or "").strip()
    if api_key in _MASKED_API_KEYS:
        saved_base, saved_key = await _saved_model_credentials(request)
        if not saved_base or saved_base.rstrip("/") != base:
            return {"status": "missingKey"}
        api_key = saved_key
        if not api_key or api_key in _MASKED_API_KEYS:
            return {"status": "missingKey"}
    if not api_key and provider != "custom" and not _is_private_or_local_host(base):
        return {"status": "missingKey"}
    probe = DeepseekLlmProvider(
        {"provider": provider or "custom", "baseUrl": base, "apiKey": api_key or "ollama", "model": model}
    )
    return {"status": await probe.test_connection()}


@router.get("/ping")
async def ping(
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """健康检查：返回 LLM 提供商 / 模型 / 计价口径与今日用量。"""
    info = await _service(request).ping_provider()
    budget = getattr(request.app.state, "agent_budget", None)
    owner = str(user.get("userId") or user.get("username") or "anon")
    return {
        "ok": True,
        **info,
        "usageToday": budget.snapshot(owner) if budget is not None else None,
    }


@router.post("/chat")
async def chat(
    dto: ChatDto,
    request: Request,
    user: dict[str, Any] = Depends(rate_limit_authenticated(_CHAT_RATE_LIMIT, _CHAT_RATE_WINDOW_SECONDS)),
):
    """自然语言对话 / 控制（支持 sessionId 实现连续对话）。"""
    from ..domains.agent.runtime.service import AgentChatOptions

    result = await _service(request).chat(
        dto.message,
        _normalized_history(dto),
        AgentChatOptions(actor=_actor_from_user(user), session_id=dto.sessionId),
    )
    return result.to_dict()


@router.post("/session/clear")
async def clear_session(
    dto: SessionClearDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """清空服务端会话上下文（前端清空记录 / 删除对话时调用）。"""
    session_id = str(dto.sessionId or "").strip()
    if not session_id or len(session_id) > _SESSION_ID_MAX:
        raise BusinessException(ErrorCode.VALIDATION_FAILED, "sessionId 不合法")
    cleared = _service(request).clear_conversation(session_id, _actor_from_user(user))
    return {"ok": cleared}


@router.post("/chat/stream")
async def chat_stream(
    dto: ChatDto,
    request: Request,
    user: dict[str, Any] = Depends(rate_limit_authenticated(_CHAT_RATE_LIMIT, _CHAT_RATE_WINDOW_SECONDS)),
):
    """流式对话（SSE：token / tool / done / error）。"""
    from ..domains.agent.runtime.service import AgentChatOptions

    actor = _actor_from_user(user)
    history = _normalized_history(dto)
    service = _service(request)

    def _frame(event: str, data: Any) -> str:
        return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"

    async def event_stream():
        # 事件序列：token 增量（实时）→ tool 轨迹 → done（最终结果）/ error
        queue: asyncio.Queue[str | None] = asyncio.Queue()

        def on_progress(progress_event: dict[str, Any]) -> None:
            queue.put_nowait(_frame(str(progress_event.get("type") or "token"), progress_event))

        async def run() -> None:
            try:
                result = await service.chat(
                    dto.message,
                    history,
                    AgentChatOptions(actor=actor, session_id=dto.sessionId, on_progress=on_progress),
                )
                queue.put_nowait(_frame("done", result.to_dict()))
            except Exception as exc:
                queue.put_nowait(_frame("error", {"message": _error_message(exc)}))
            finally:
                queue.put_nowait(None)

        task = asyncio.create_task(run())
        try:
            while True:
                frame = await queue.get()
                if frame is None:
                    break
                yield frame
        finally:
            if not task.done():
                task.cancel()

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
        },
    )


# --- 服务端 TTS：试听签发 + 音频下发 -------------------------------------------
# 音频 URL 由签名的 cacheKey + 过期时间自证（``<audio src>`` 带不了自定义头），
# 所以 GET 音频这条路由**不做用户鉴权**，只验签；签发（preview / 对话响应）仍然要登录。

#: 音频文件名：64 位十六进制 cacheKey + .mp3
_AUDIO_FILENAME_RE = re.compile(r"^[a-f0-9]{64}\.mp3$", re.IGNORECASE)
#: 试听文本上限（与对话 message 口径一致）
_TTS_TEXT_MAX = 500
#: 试听默认文本
_TTS_PREVIEW_TEXT = "你好，我是您的智能管家，很高兴为您服务。"
#: 配置里回传的密钥掩码占位符：拿到它们等于「用户没改」
_MASKED_API_KEYS = frozenset({"********", "REDACTED_API_KEY"})


class TtsPreviewDto(BaseModel):
    """``/agent/tts/preview`` 请求体（字段全部可选，缺省走当前语音配置）。

    ``apiBase / apiKey / model`` 是为「改了 OpenAI 参数还没保存就想试听」准备的：
    它们只参与本次合成，不落库；回传掩码占位符时按「未修改」处理。
    """

    model_config = ConfigDict(extra="forbid")

    text: Any = None
    engine: Any = None
    voice: Any = None
    rate: Any = None
    pitch: Any = None
    apiBase: Any = None
    apiKey: Any = None
    model: Any = None
    workspaceId: Any = None


class TtsPreviewResult(BaseModel):
    """试听签发结果。"""

    ok: bool = True
    ttsUrl: str
    cacheKey: str
    exp: int


def _tts_service(request: Request):
    service = getattr(request.app.state, "agent_tts", None)
    if service is None:
        raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, "语音合成未启用")
    return service


def _preview_options(service, dto: TtsPreviewDto):
    """把请求体里显式给出的字段覆盖到当前配置上（未给字段保持配置值）。

    ``enabled`` 强制为 ``True``：试听是「调音色」的工具，总开关关着也要能试 ——
    否则用户永远没法在静音状态下确认音色改对了没有。
    """
    from dataclasses import replace

    options = service.options()
    engine = str(dto.engine or "").strip().lower()
    changes: dict[str, Any] = {"enabled": True}
    if engine in ("edge", "openai", "aliyun"):
        changes["engine"] = engine
    voice = str(dto.voice or "").strip()
    if voice:
        changes["voice"] = voice
    for key in ("rate", "pitch"):
        raw = getattr(dto, key)
        if isinstance(raw, (int, float)) and not isinstance(raw, bool):
            changes[key] = int(raw)
    api_base = str(dto.apiBase or "").strip()
    if api_base:
        changes["api_base"] = api_base
    # 回传掩码占位符等于「未修改」：不能拿它去请求上游
    api_key = str(dto.apiKey or "").strip()
    if api_key and api_key not in _MASKED_API_KEYS:
        changes["api_key"] = api_key
    model = str(dto.model or "").strip()
    if model:
        changes["model"] = model
    # 业务空间 ID 不是凭据，但仍只在显式给出时覆盖（空串表示沿用配置）
    workspace = str(dto.workspaceId or "").strip()
    if workspace:
        changes["workspace_id"] = workspace
    return replace(options, **changes)


@router.post("/tts/preview", response_model=TtsPreviewResult, status_code=200)
async def preview_tts(
    dto: TtsPreviewDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """签发一段试听音频 URL（设置页「试听」按钮）。"""
    del user
    service = _tts_service(request)
    text = str(dto.text or "").strip() or _TTS_PREVIEW_TEXT
    if len(text) > _TTS_TEXT_MAX:
        raise BusinessException(ErrorCode.VALIDATION_FAILED, f"试听文本最长 {_TTS_TEXT_MAX} 字符")
    signed = service.generate_signed_url(text, _preview_options(service, dto))
    if signed is None:
        raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, "语音合成暂不可用（已熔断或未启用）")
    return TtsPreviewResult(**signed.to_dict())


def _parse_range(raw: str, total: int) -> tuple[int, int] | None:
    """解析单段 ``Range: bytes=a-b``；越界或非法返回 ``None``（回 416）。"""
    spec = raw.split("=", 1)[-1]
    first, _, last = spec.partition("-")
    try:
        start = int(first) if first.strip() else 0
        end = int(last) if last.strip() else total - 1
    except ValueError:
        logger.debug("Range 头里的字节区间无法解析: %r", raw)
        return None
    if start < 0 or start >= total or end >= total or end < start:
        return None
    return start, end


def _audio_response(request: Request, audio: bytes):
    """正常 200 或 ``Range`` 206；签名已验过，这里只管字节切片。"""
    total = len(audio)
    common = {"Accept-Ranges": "bytes", "Content-Type": "audio/mpeg", "Cache-Control": "private, max-age=86400"}
    range_header = str(request.headers.get("range") or "").strip()
    if not range_header:
        return Response(content=audio, headers={**common, "Content-Length": str(total)})
    span = _parse_range(range_header, total)
    if span is None:
        return Response(
            status_code=416,
            headers={"Content-Range": f"bytes */{total}", "Accept-Ranges": "bytes"},
        )
    start, end = span
    chunk = audio[start : end + 1]
    return Response(
        content=chunk,
        status_code=206,
        headers={
            **common,
            "Content-Range": f"bytes {start}-{end}/{total}",
            "Content-Length": str(len(chunk)),
        },
    )


@router.get("/tts/audio/{filename}", response_class=Response)
async def tts_audio(
    filename: str,
    request: Request,
    exp: str = "",
    sign: str = "",
):
    """下发合成音频（验签 + ``Range`` 支持）；首次访问时才真正合成。"""
    from ..domains.agent.speech import TtsSynthesisError

    service = _tts_service(request)
    if not _AUDIO_FILENAME_RE.match(filename):
        raise BusinessException(ErrorCode.VALIDATION_FAILED, "音频文件名不合法")
    cache_key = filename[:64].lower()
    if not service.verify(cache_key, exp, sign):
        raise BusinessException(ErrorCode.FORBIDDEN, "音频签名无效或已过期")
    audio = service.cached_audio(cache_key)
    if not audio:
        try:
            audio = await service.get_audio(cache_key)
        except TtsSynthesisError as exc:
            raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, f"语音合成失败：{exc}") from exc
    return _audio_response(request, audio)


# --- 自动化：家规 / 计划任务 / 巡检 / 诊断 -------------------------------------
# 这些表由设置页直接 CRUD（不进布局保存），与对话里 LLM 调用的工具共用同一套服务，
# 因此两边的冲突检测、权限与执行日志天然一致。


class PolicyDto(BaseModel):
    """家规写入请求（字段与 ``AgentPolicyService`` 的 payload 对齐）。"""

    model_config = ConfigDict(extra="forbid")

    name: Any = None
    description: Any = None
    enabled: Any = None
    areaId: Any = None
    areaName: Any = None
    targetDomains: Any = None
    idleMinutes: Any = None
    autoClose: Any = None
    forceOverride: Any = None


class ScheduleDto(BaseModel):
    """计划任务写入请求。"""

    model_config = ConfigDict(extra="forbid")

    name: Any = None
    enabled: Any = None
    scheduleType: Any = None
    runAt: Any = None
    delayMinutes: Any = None
    time: Any = None
    cron: Any = None
    timezone: Any = None
    actionTool: Any = None
    actionArgs: Any = None
    precondition: Any = None


class ToggleDto(BaseModel):
    """启停请求：``enabled`` 省略表示取反。"""

    model_config = ConfigDict(extra="forbid")

    enabled: Any = None


def _policy(request: Request) -> Any:
    service = getattr(request.app.state, "agent_policy", None)
    if service is None:
        raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, "家规服务未启用")
    return service


def _scheduler(request: Request) -> Any:
    service = getattr(request.app.state, "agent_scheduler", None)
    if service is None:
        raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, "计划任务未启用")
    return service


def _writable_fields(dto: BaseModel) -> dict[str, Any]:
    """只取显式传入的字段，避免未填字段被当成「清空」。"""
    return {key: value for key, value in dto.model_dump().items() if value is not None}


@router.get("/policies")
async def list_policies(
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """列出家规（最新在前）。"""
    del user
    return {"items": await _policy(request).list_rules()}


@router.post("/policies")
async def create_policy(
    dto: PolicyDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """创建家规；与既有规则冲突且未强制覆盖时返回 ``ok=false`` + ``conflicts``。"""
    payload = _writable_fields(dto)
    force_override = bool(payload.pop("forceOverride", False))
    return await _policy(request).create_rule(payload, _actor_from_user(user), force_override=force_override)


@router.put("/policies/{policy_id}")
async def update_policy(
    policy_id: str,
    dto: PolicyDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """更新家规（只改传入字段）。"""
    payload = _writable_fields(dto)
    force_override = bool(payload.pop("forceOverride", False))
    return await _policy(request).update_rule(
        policy_id, payload, force_override=force_override, actor=_actor_from_user(user)
    )


@router.post("/policies/{policy_id}/toggle")
async def toggle_policy(
    policy_id: str,
    request: Request,
    dto: ToggleDto | None = None,
    user: dict[str, Any] = Depends(require_user),
):
    """启用 / 停用家规。"""
    enabled = None if dto is None or dto.enabled is None else bool(dto.enabled)
    return await _policy(request).toggle_rule(policy_id, enabled, actor=_actor_from_user(user))


@router.delete("/policies/{policy_id}")
async def delete_policy(
    policy_id: str,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """删除家规。"""
    return await _policy(request).delete_rule(policy_id, actor=_actor_from_user(user))


@router.get("/schedules")
async def list_schedules(
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """列出计划任务。"""
    del user
    return {"items": await _scheduler(request).list_tasks()}


@router.get("/schedules/logs")
async def list_schedule_logs(
    request: Request,
    taskId: str = "",
    limit: int = 20,
    user: dict[str, Any] = Depends(require_user),
):
    """查询计划任务执行日志（最新在前）。"""
    del user
    return {"items": await _scheduler(request).list_logs(taskId, limit)}


@router.post("/schedules")
async def create_schedule(
    dto: ScheduleDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """创建计划任务（一次性 / 周期）。"""
    return await _scheduler(request).create_task(_writable_fields(dto), _actor_from_user(user))


@router.put("/schedules/{task_id}")
async def update_schedule(
    task_id: str,
    dto: ScheduleDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """更新计划任务（只改传入字段，会重算下次执行时间）。"""
    return await _scheduler(request).update_task(task_id, _writable_fields(dto), actor=_actor_from_user(user))


@router.post("/schedules/{task_id}/toggle")
async def toggle_schedule(
    task_id: str,
    request: Request,
    dto: ToggleDto | None = None,
    user: dict[str, Any] = Depends(require_user),
):
    """启用 / 停用计划任务。"""
    enabled = None if dto is None or dto.enabled is None else bool(dto.enabled)
    return await _scheduler(request).toggle_task(task_id, enabled, actor=_actor_from_user(user))


@router.post("/schedules/{task_id}/run")
async def run_schedule_now(
    task_id: str,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """立即执行一次计划任务（不改排程）。

    用于保存后验证动作：与到点执行同一套权限 / 服务白名单 / 高危拦截，
    以当前操作者身份执行，结果照常写入执行日志。
    """
    return await _scheduler(request).run_task_now(task_id, actor=_actor_from_user(user))


@router.delete("/schedules/{task_id}")
async def delete_schedule(
    task_id: str,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """删除计划任务。"""
    return await _scheduler(request).delete_task(task_id, actor=_actor_from_user(user))


@router.post("/patrol/run")
async def run_patrol(
    request: Request,
    autoClose: bool | None = None,
    user: dict[str, Any] = Depends(require_user),
):
    """手动执行一次主动巡检（返回检测信号与自动关停结果）。

    ``autoClose`` 省略表示跟随「主动管家」里的自动关停总开关；
    显式传 ``false`` 表示本次只检查不动设备。
    """
    watchdog = getattr(request.app.state, "agent_watchdog", None)
    if watchdog is None:
        raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, "看门狗未启用")
    return await watchdog.run_once(actor=_actor_from_user(user), auto_close=autoClose)


@router.post("/proactive/run")
async def run_proactive(
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """手动执行一次主动巡检（设备离线 / 能耗 / 天气），便于验证通知链路。

    返回 ``skipped`` 表示未启用 / 免打扰 / 冷却中；不会绕过用户配置强行推送。
    """
    del user
    proactive = getattr(request.app.state, "agent_proactive", None)
    if proactive is None:
        raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, "主动管家未启用")
    return await proactive.run_once()


@router.get("/diagnostics")
async def list_diagnostics(
    request: Request,
    category: str = "",
    level: str = "",
    kind: str = "",
    search: str = "",
    limit: int = 50,
    user: dict[str, Any] = Depends(require_user),
):
    """查询诊断日志（离线 / 恢复 / 低电量 / 连接），按实体可见性过滤。"""
    diagnostics = getattr(request.app.state, "agent_diagnostics", None)
    if diagnostics is None:
        raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, "诊断日志未启用")
    actor = _actor_from_user(user)
    tools = getattr(request.app.state, "home_tools", None)
    may_read = getattr(tools, "may_read_entity", None)
    items = diagnostics.query(
        level=level,
        category=category,
        kind=kind,
        search=search,
        limit=limit,
        may_read=(lambda entity_id: may_read(entity_id, actor)) if callable(may_read) else None,
    )
    return {"items": items}
