"""智能管家核心编排服务：组合对话、快速路径、快捷指令与 LLM 循环能力。"""

from __future__ import annotations

from typing import Any

from .chat_mixin import AgentChatMixin
from .fast_command_mixin import AgentFastCommandMixin
from .fast_path_mixin import AgentFastPathMixin
from .llm_loop_mixin import AgentLlmLoopMixin
from .service_shared import (
    AgentBudgetService,
    AgentConfigService,
    AgentMemoryService,
    AgentSessionStoreService,
    AgentShortTermMemoryService,
    BatchOperationService,
    CommandCacheService,
    FastPathService,
    HomeToolsService,
    LangTemplateService,
    LlmProvider,
    MemoryStateStore,
    SharedStateStore,
)

__all__ = ["AgentService"]


class AgentService(
    AgentChatMixin,
    AgentFastPathMixin,
    AgentFastCommandMixin,
    AgentLlmLoopMixin,
):
    def __init__(
        self,
        llm: LlmProvider,
        tools: HomeToolsService,
        fast_path: FastPathService,
        cmd_cache: CommandCacheService,
        lang_templates: LangTemplateService,
        agent_config: AgentConfigService,
        sessions: AgentSessionStoreService,
        short_term: AgentShortTermMemoryService,
        budget: AgentBudgetService | None = None,
        audit_log: Any | None = None,
        memory: AgentMemoryService | None = None,
        env_context: Any | None = None,
        tts: Any | None = None,
        state_store: SharedStateStore | None = None,
        diagnostics: Any | None = None,
    ) -> None:
        self._llm = llm
        self._tools = tools
        self._fast_path = fast_path
        self._cmd_cache = cmd_cache
        self._lang_templates = lang_templates
        self._agent_config = agent_config
        self._sessions = sessions
        self._short_term = short_term
        #: 每日 token / 成本预算；None 表示不限制（测试或旧装配路径）
        self._budget = budget
        #: global_log 存储；None 表示不做审计（测试 / 精简装配）
        self._audit_log = audit_log
        #: 长期记忆（别名 / 偏好）；None 表示未启用
        self._memory = memory
        #: 家庭环境上下文（当前时间 / 天气 / 日出日落）；None 表示不注入
        self._env_context = env_context
        #: 服务端 TTS（签发签名 URL）；None 表示不提供音频，前端走本机 / HA 播报
        self._tts = tts
        #: 状态后端：短时记忆 / 预算共用一份，批量确认也复用（多 worker 时一致）
        self._state_store = state_store or MemoryStateStore()
        #: 诊断日志（意图门影子回放 / 执行实证）；None 表示只写 DEBUG
        self._diagnostics = diagnostics
        #: 点歌候选槽（多版本同名时的「播放第二个版本」）：装配层 bind_media 注入
        self._media_choices: Any = None
        #: 媒体服务：候选槽选中后按 uri 直接播放
        self._media: Any = None
        #: 学习体系（教学别名 / 房间默认 / 负经验）
        self._learning: Any = None
        self._negative: Any = None
        #: 习惯候选（同一设备同一动作反复出现时提示固化）
        self._habits: Any = None
        #: 批量操作确认 / 撤销（按会话隔离，状态走共享后端）
        self._batch_ops = BatchOperationService(self._state_store)
