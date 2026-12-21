# ruff: noqa: F401
"""智能管家核心编排服务。"""

from __future__ import annotations

import asyncio
import inspect
import logging
import re
import time
from collections.abc import Callable
from typing import Any
from uuid import uuid4

from starlette.exceptions import HTTPException as StarletteHTTPException

from . import intent_gate
from .audit import (
    CONTROL_TOOL_NAMES,
    OUTCOME_BLOCKED,
    OUTCOME_SUCCESS,
    audit_target,
    control_outcome,
    control_succeeded,
    describe_plan,
    is_blocked,
)
from .diagnostics import KIND_EVIDENCE, KIND_INTENT, KIND_LEARNING
from .fast_path import FastPathService
from .lang_template_service import LangTemplateService
from .tool_i18n import agent_text, localize_tool_schemas
from .tool_runtime import BatchOperationService, build_undo_calls, normalize_tool_result
from ..audit_outcome import audit_outcome_status
from ..config_service import AgentConfigService
from ..learning.habits import CANDIDATE_SCHEDULED_CONTROL, habit_observe_key
from ..memory.command_cache import CommandCacheService
from ..memory.memory_store import AgentMemoryService, parse_memory_command
from ..memory.session_store import AgentSessionStoreService
from ..memory.short_term_memory import AgentShortTermMemoryService
from ..policy.budget import AgentBudgetService
from ..policy.pricing import resolve_pricing
from ..policy.proactive import home_now
from ..providers.llm_provider_interface import (
    LlmChatOptions,
    LlmChatResult,
    LlmMessage,
    LlmProvider,
    LlmToolCall,
)
from ..state.store import MemoryStateStore, SharedStateStore
from ..tools.service import HomeToolsService
from ...media.choices import parse_choice_index
from ....platform.contracts.agent_actor import AgentActor
from ....platform.http.errors import BusinessException, ErrorCode, api_error

logger = logging.getLogger("homeos.agent.service")

#: 单次 LLM 请求的 prompt token 上限：工具 schema + 历史 + 回填超限时这一轮就不该再发。
MAX_PROMPT_TOKENS_PER_REQUEST = 48_000
#: 整轮对话累计 prompt token 兜底：防止单轮无限膨胀（成本保护，非上下文保护）。
MAX_SESSION_PROMPT_TOKENS = 240_000
#: 单轮对话内 messages 的字符预算（含 system / 历史 / 工具回填）。
MAX_SESSION_PROMPT_CHARS = 24_000
#: LLM tool-calling 最大轮数，避免无限循环
MAX_ROUNDS = 8


#: 意图门 enforce 的「立即执行」出口：被拦后用户可以用这些词表明「现在就做一次」。
_EXPLICIT_NOW = re.compile(r"(现在就|现在执行|立刻执行|马上执行|立即执行|就现在|right now|do it now)", re.IGNORECASE)

#: 审计时需要打码的参数字段（凭证类，绝不能进日志）
SENSITIVE_ARG_KEYS = frozenset({"code", "pin", "password", "passwd", "token", "secret", "apikey", "api_key", "key"})
#: 入口标识 → 中文标签（写入 global_log 便于人读）
ENTRY_LABELS = {
    "web": "网页",
    "voice": "语音",
    "wecom": "企业微信",
    "channels": "消息通道",
    "mcp": "MCP",
    "api": "API",
    "system": "系统",
}


from ..turn_budget import (
    MAX_HISTORY_MESSAGE_CHARS,
    MAX_HISTORY_MESSAGES,
    MAX_HISTORY_PROMPT_CHARS,
    MAX_TOOL_RESULT_CHARS,
    TOOL_RESULT_PREVIEW_CHARS,
    TOOL_TIMEOUT_SECONDS,
    TURN_TIMEOUT_SECONDS,
    AgentChatOptions,
    AgentChatResponse,
    _build_control_fast_call,
    _ChatRunContext,
    _emit_tool_progress,
    _empty_usage,
    _filter_effective_calls,
    _is_applied_result,
    _js_stringify,
    _LlmLoopResult,
    _needs_batch_confirmation,
    _result_uses_success_flag,
    _select_prior_history,
    _summarize_query_result,
    _ToolBatchOutcome,
    _ToolOutcome,
    _trim_messages,
    apply_device_allowlist,
    estimate_cost_cny,
    truncate_tool_result,
)
from ....platform.runtime.clock import now_ms


def _sensor_value(entry: Any) -> str:
    """从传感器对象中取出 value（对齐 JS ``sensors.temperature.value`` 真值判定）。"""
    if isinstance(entry, dict) and entry.get("value"):
        return str(entry["value"])
    return ""


def _strip_de(text: str) -> str:
    """去掉房间描述里的「的」等助词（对齐 ``replace(/[的]+/g, '')``）。"""
    import re

    return re.sub(r"[的]+", "", text or "").strip()


__all__ = [
    "MAX_HISTORY_MESSAGES",
    "MAX_HISTORY_MESSAGE_CHARS",
    "MAX_HISTORY_PROMPT_CHARS",
    "MAX_ROUNDS",
    "MAX_SESSION_PROMPT_CHARS",
    "MAX_SESSION_PROMPT_TOKENS",
    "MAX_TOOL_RESULT_CHARS",
    "AgentChatOptions",
    "AgentChatResponse",
    "estimate_cost_cny",
    "truncate_tool_result",
]
