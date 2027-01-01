"""智能管家对话核心：会话编排与语音/摘要附加。"""
from __future__ import annotations

import re
from typing import TYPE_CHECKING

from .service_shared import (
    TOOL_RESULT_PREVIEW_CHARS,
    TURN_TIMEOUT_SECONDS,
    AgentActor,
    AgentBudgetService,
    AgentChatOptions,
    AgentChatResponse,
    AgentConfigService,
    AgentMemoryService,
    AgentSessionStoreService,
    AgentShortTermMemoryService,
    Any,
    BatchOperationService,
    CommandCacheService,
    FastPathService,
    HomeToolsService,
    LangTemplateService,
    LlmProvider,
    MemoryStateStore,
    SharedStateStore,
    _ChatRunContext,
    _js_stringify,
    apply_device_allowlist,
    inspect,
    logger,
    now_ms,
    resolve_pricing,
    time,
    uuid4,
)


def _should_end_voice(
    patterns: tuple[re.Pattern[str], ...],
    user_message: str,
    options: AgentChatOptions | None,
    *,
    match_patterns: bool,
) -> bool:
    if options is None or not isinstance(options.voice_context, dict):
        return False
    capabilities = options.voice_context.get("capabilities")
    if not isinstance(capabilities, list) or "end_conversation" not in capabilities:
        return False
    text = (user_message or "").strip().strip("，,、。！!？? ")
    if match_patterns:
        return any(pattern.match(text) for pattern in patterns)
    return text == "晚安"


def _build_voice_end_response(options: AgentChatOptions) -> AgentChatResponse:
    voice = options.voice_context if isinstance(options.voice_context, dict) else {}
    return AgentChatResponse(
        reply="",
        speak=False,
        outcome="answer",
        provider="system",
        terminal_actions=[
            {
                "actionId": str(uuid4()),
                "type": "end_conversation",
                "speakerId": str(voice.get("speakerId") or ""),
                "conversationId": str(voice.get("conversationId") or ""),
                "turnId": str(voice.get("turnId") or ""),
                "parameters": {"acknowledgement": "earcon"},
            }
        ],
        timing={"llmMs": 0, "toolMs": 0, "totalMs": 0},
        usage={"promptTokens": 0, "completionTokens": 0, "cachedTokens": 0, "estimatedCostCNY": 0},
    )


def _append_voice_end_action(result: AgentChatResponse, options: AgentChatOptions) -> None:
    voice = options.voice_context if isinstance(options.voice_context, dict) else {}
    result.terminal_actions = [
        *result.terminal_actions,
        {
            "actionId": str(uuid4()),
            "type": "end_conversation",
            "speakerId": str(voice.get("speakerId") or ""),
            "conversationId": str(voice.get("conversationId") or ""),
            "turnId": str(voice.get("turnId") or ""),
            "parameters": {"acknowledgement": "earcon"},
        },
    ]


if TYPE_CHECKING:

    class _AgentChatHost:
        """宿主（AgentService）在兄弟混入类上提供的属性/方法；运行期由组合类提供。"""

        _apply_intent_gate: Any = None
        _finalize_llm_reply: Any = None
        _handle_memory_command: Any = None
        _run_llm_tool_loop: Any = None
        _serve_batch_flow: Any = None
        _serve_budget_guard: Any = None
        _serve_cached_command: Any = None
        _serve_control_fast_path: Any = None
        _serve_media_choice: Any = None
        _serve_query_fast_path: Any = None

else:
    _AgentChatHost = object


class AgentChatMixin(_AgentChatHost):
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

    def bind_diagnostics(self, diagnostics: Any) -> None:
        """后置注入诊断服务（装配顺序：对话服务先建、诊断服务后建）。"""
        self._diagnostics = diagnostics

    def bind_learning(self, learning: Any = None, negative: Any = None, habits: Any = None) -> None:
        """注入学习体系：教学别名参与快路径展开，负经验参与失败记录，习惯候选参与观察。"""
        self._learning = learning
        self._negative = negative
        self._habits = habits

    def bind_media(self, media: Any = None, choices: Any = None) -> None:
        """注入媒体服务与点歌候选槽（候选槽未注入时「播放第二个版本」不可用）。"""
        self._media = media
        self._media_choices = choices

    @property
    def _L(self) -> Any:
        """当前语言模板（口令、回复模板、系统提示）。"""
        return self._lang_templates.current

    def _lang_code(self) -> str:
        """当前语言代码；精简装配（测试 / 旧路径）没有模板时回退中文。"""
        templates = self._lang_templates
        if templates is None:
            return "zh"
        return str(getattr(templates.current, "lang", "zh") or "zh")

    def get_provider_info(self) -> dict[str, Any]:
        """返回当前 LLM 提供商信息（名称 / 模型 / 就绪状态 / 计价口径）。"""
        provider = str(self._llm.name or "")
        pricing = resolve_pricing(provider)
        return {
            "provider": provider,
            "model": str(getattr(self._llm, "model", "") or ""),
            "ready": self._llm.is_ready(),
            "pricing": pricing.to_dict(),
            "budget": (
                {
                    "dailyTokenBudget": self._budget.config.daily_token_budget,
                    "dailyCostBudgetCNY": self._budget.config.daily_cost_budget_cny,
                    "source": self._budget.config.source,
                }
                if self._budget is not None
                else None
            ),
        }

    async def ping_provider(self) -> dict[str, Any]:
        """重新读取配置并刷新 LLM，供 ping / 保存后检测使用。"""
        self._agent_config.invalidate_cache()
        refresh = getattr(self._llm, "refresh", None)
        if callable(refresh):
            result = refresh()
            if inspect.isawaitable(result):
                await result
        return self.get_provider_info()

    def _scope_session_id(self, options: AgentChatOptions | None) -> str | None:
        """把客户端自带的 session_id 收敛为「按登录身份隔离」的服务端会话 key。

        session_id 完全由调用方提供且不与用户绑定（HTTP 侧是前端生成的 UUID，
        MCP 侧直接是 ``mcp:<ip>``）。若不隔离，同一 NAT 出口下的两个账号或碰巧复用同一
        session_id 的两个账号会共享同一个上下文窗口，造成上下文串味。
        没有身份信息时退回 ``anon``：与隔离前的行为等价。
        """
        raw = (options.session_id or "").strip() if options else ""
        if not raw:
            return None
        actor = (options.actor if options else None) or None
        owner = (actor.user_id if actor else None) or (actor.username if actor else None) or "anon"
        return f"{owner}:{raw}"

    async def clear_conversation(self, session_id: str | None, actor: AgentActor | None) -> bool:
        """清空一段服务器端会话（前端「清空记录 / 删除对话」）。

        会话 key 与对话链路同一套身份隔离口径：先按登录身份作用域化，再清
        长会话、短时记忆与待确认的批量计划。否则前端清空了记录，下一句仍会
        带着服务端保存的上文回答，看起来像「清不掉」。
        """
        scoped = self._scope_session_id(AgentChatOptions(actor=actor, session_id=session_id))
        if not scoped:
            return False
        await self._sessions.clear_async(scoped)
        await self._short_term.clear_async(scoped)
        await self._batch_ops.clear_async(f"session:{scoped}")
        logger.info("已清空会话上下文: %s", scoped)
        return True

    async def _scope_actor(self, actor: AgentActor | None) -> AgentActor | None:
        """把 Agent 专属设备白名单叠加到执行身份上（与用户 ACL 取交集）。

        具体口径见 :func:`apply_device_allowlist`：计划任务与看门狗复用同一份，
        避免「聊天受白名单约束、定时任务不受」的两套权限。
        """
        return await apply_device_allowlist(self._agent_config, actor)

    async def chat(
        self,
        user_message: str,
        history: list[dict[str, str]] | None = None,
        options: AgentChatOptions | None = None,
    ) -> AgentChatResponse:
        """智能管家对话主入口（支持连续对话）。"""
        history = history or []
        # Agent 专属设备白名单先叠加到执行身份（与登录用户 ACL 取交集），后续工具读取 / 控制都走同一份 restrictions
        actor = await self._scope_actor(options.actor if options is not None else None)
        # 会话 key 先按登录身份隔离，再进入会话存储 / 短时记忆；后续所有读写（含 _chat_internal 里的 clear）都必须用这个作用域化后的 key
        session_id = self._scope_session_id(options)
        scoped_options = (
            AgentChatOptions(
                actor=actor,
                session_id=session_id,
                entry=options.entry,
                room=options.room,
                on_progress=options.on_progress,
                voice_grant_id=options.voice_grant_id,
                voice_context=options.voice_context,
            )
            if options is not None
            else None
        )
        # 语音「自然结束」先于一切处理：它既不该进 LLM，也不该消耗一次工具调用。语音授权 id 挂在执行身份上：工具层（`send_notification`）据此取音箱的默认接收人。
        if scoped_options is not None and actor is not None:
            voice = scoped_options.voice_context if isinstance(scoped_options.voice_context, dict) else {}
            speaker_id = str(voice.get("speakerId") or "").strip() or None
            entry_channel = str(scoped_options.entry or "").strip() or None
            if scoped_options.voice_grant_id or actor.voice_grant_id or speaker_id or entry_channel:
                actor = AgentActor(
                    restrictions=actor.restrictions,
                    user_id=actor.user_id,
                    username=actor.username,
                    voice_grant_id=scoped_options.voice_grant_id or actor.voice_grant_id,
                    role=actor.role,
                    voice_device_id=speaker_id or actor.voice_device_id,
                    channel=entry_channel or actor.channel,
                )
            scoped_options = AgentChatOptions(
                actor=actor,
                session_id=scoped_options.session_id,
                entry=scoped_options.entry,
                room=scoped_options.room,
                on_progress=scoped_options.on_progress,
                voice_grant_id=scoped_options.voice_grant_id,
                voice_context=scoped_options.voice_context,
            )
        # 语音「自然结束」先于一切处理：它既不该进 LLM，也不该消耗一次工具调用。
        ended = await self._voice_end_reply_async(user_message, scoped_options, session_id)
        if ended is not None:
            return ended
        # 连续对话：服务端会话优先；过期 / 空会话时回退前端 history
        effective_history = history
        if session_id:
            stored = await self._sessions.get_async(session_id)
            if stored:
                effective_history = [{"role": t.role, "content": t.content} for t in stored]
        # 短时记忆（90s / 2 轮）追加在末尾：保证上一轮管家的反问句紧邻当前输入
        effective_history = await self._merge_short_term_history(effective_history, session_id)
        state = {"short_term_reset": False}
        result = await self._chat_internal(user_message, effective_history, scoped_options, state)
        self._attach_tts(result)
        # 「晚安」是「先执行睡眠场景，再收麦」：场景要照常跑（不能像「退下」那样提前返回），但这一轮不该留在会话里 —— 音箱已经结束对话了。
        if await self._attach_voice_end_async(result, user_message, scoped_options, session_id):
            return result
        # 记录本轮上下文（清除记忆口令除外），供后续指令补全实体 / 意图
        if session_id and user_message.strip() != self._L.clear_memory:
            session_summary = self._build_session_summary(result)
            await self._sessions.push_turn_async(session_id, user_message, session_summary)
            # 短时记忆同样记录一轮；但确定性路径已重置上下文时跳过，避免把上一意图重新写回窗口
            if not state["short_term_reset"]:
                await self._short_term.append_turn_async(
                    session_id,
                    user_message,
                    session_summary or self._build_short_term_summary(result),
                )
        return result

    #: 语音「自然结束」口令（整句匹配；带「吧」这类语气词也接受）。
    _VOICE_END_PATTERNS = (
        re.compile(r"^(?:请)?(?:退下(?:吧)?|结束对话(?:吧)?|不需要你了|不用了[，,、\s]*(?:你)?退下(?:吧)?)$"),
    )

    def _voice_end_reply(
        self,
        user_message: str,
        options: AgentChatOptions | None,
        session_id: str | None,
    ) -> AgentChatResponse | None:
        """语音通道的「自然结束对话」（同步兼容路径，供测试/同步调用方使用）。

        只在音箱显式声明 ``end_conversation`` 能力时生效（声明了才说明它在等这个动作）；
        web 端说「退下」仍然是一句普通的话，不能把会话历史清掉。

        「晚安」也走这里：它既是结束口令，也顺带执行睡眠场景 —— 由 ``_chat_internal``
        处理场景，这里只负责收麦。
        """
        if not _should_end_voice(self._VOICE_END_PATTERNS, user_message, options, match_patterns=True):
            return None
        assert options is not None
        if session_id:
            self._sessions.clear(session_id)
            self._short_term.clear(session_id)
        return _build_voice_end_response(options)

    async def _voice_end_reply_async(
        self,
        user_message: str,
        options: AgentChatOptions | None,
        session_id: str | None,
    ) -> AgentChatResponse | None:
        """语音「自然结束」异步主路径：会话清理走不阻塞事件循环的异步包装。"""
        if not _should_end_voice(self._VOICE_END_PATTERNS, user_message, options, match_patterns=True):
            return None
        assert options is not None
        if session_id:
            await self._sessions.clear_async(session_id)
            await self._short_term.clear_async(session_id)
        return _build_voice_end_response(options)

    def _attach_voice_end(
        self,
        result: AgentChatResponse,
        user_message: str,
        options: AgentChatOptions | None,
        session_id: str | None,
    ) -> bool:
        """「晚安」这类**需要先执行动作**的结束口令（同步兼容路径）。"""
        if result is None or not _should_end_voice(
            self._VOICE_END_PATTERNS, user_message, options, match_patterns=False
        ):
            return False
        assert options is not None
        _append_voice_end_action(result, options)
        if session_id:
            self._sessions.clear(session_id)
            self._short_term.clear(session_id)
        return True

    async def _attach_voice_end_async(
        self,
        result: AgentChatResponse,
        user_message: str,
        options: AgentChatOptions | None,
        session_id: str | None,
    ) -> bool:
        """「晚安」异步主路径：给结果补上 ``end_conversation`` 并异步清理会话。"""
        if result is None or not _should_end_voice(
            self._VOICE_END_PATTERNS, user_message, options, match_patterns=False
        ):
            return False
        assert options is not None
        _append_voice_end_action(result, options)
        if session_id:
            await self._sessions.clear_async(session_id)
            await self._short_term.clear_async(session_id)
        return True

    def _attach_tts(self, result: AgentChatResponse) -> None:
        """给需要朗读的回复签一个音频 URL。

        TTS 是**锦上添花**：这里任何异常都只记日志。音频链路的任何问题都不该让
        一句已经执行成功的控制指令变成错误响应。
        """
        tts = self._tts
        if tts is None or not result.speak or not (result.reply or "").strip():
            return
        try:
            signed = tts.generate_signed_url(result.reply)
        except Exception:
            logger.debug("签发 TTS 音频 URL 失败", exc_info=True)
            return
        if signed is not None:
            result.tts_url = signed.tts_url

    async def _merge_short_term_history(
        self,
        history: list[dict[str, str]],
        session_id: str | None,
    ) -> list[dict[str, str]]:
        """合并「长会话历史」与「短时记忆」，避免最近两轮重复出现。"""
        if not session_id:
            return history
        recent = [
            {"role": t.role, "content": t.content}
            for t in await self._short_term.get_history_async(session_id)
        ]
        if not recent:
            return history
        # 短时记忆已是历史末尾连续后缀 → 无需重复追加
        offset = len(history) - len(recent)
        already_suffix = offset >= 0 and all(
            offset + i < len(history)
            and history[offset + i].get("role") == turn["role"]
            and history[offset + i].get("content") == turn["content"]
            for i, turn in enumerate(recent)
        )
        if already_suffix:
            return history
        return [*history, *recent]

    @staticmethod
    def _build_short_term_summary(res: AgentChatResponse) -> str:
        """构造写入短时记忆的 assistant **兜底**文本。"""
        if res.reply and res.reply.strip():
            return res.reply.strip()[:500]
        if res.outcome == "success":
            return "好的，已为您执行完成。"
        return ""

    @staticmethod
    def _build_session_summary(res: AgentChatResponse) -> str | None:
        """将一轮对话结果压缩为会话历史中的 assistant 摘要。"""
        if res.reply and res.reply.strip():
            return res.reply.strip()[:500]
        if res.tool_calls:
            summary = "；".join(
                f"{c['name']}({_js_stringify(c.get('arguments') or {})[:TOOL_RESULT_PREVIEW_CHARS]})"
                for c in res.tool_calls
            )
            return f"（已执行）{summary}" if summary else None
        return None

    async def _chat_internal(
        self,
        user_message: str,
        history: list[dict[str, str]] | None = None,
        options: AgentChatOptions | None = None,
        state: dict[str, bool] | None = None,
    ) -> AgentChatResponse:
        """智能管家对话主逻辑（内部实现，不处理会话上下文）。

        本方法只做「阶段编排」：每个阶段抽成独立 helper，命中即返回，未命中则继续。
        跨阶段共享的可变状态放在 :class:`_ChatRunContext` 里传递。
        """
        ctx = _ChatRunContext(
            user_message=user_message,
            history=history or [],
            options=options,
            state=state if state is not None else {"short_term_reset": False},
            actor=options.actor if options else None,
            start_ms=now_ms(),
            deadline_at=time.monotonic() + TURN_TIMEOUT_SECONDS,
            # 因果链 id：同一轮里的缓存命中、工具调用、时序事件、实证记录共用它。
            context_id=uuid4().hex,
        )
        # 纠正 / 清除记忆口令：命中则直接返回系统回复，不走后续流程
        memory_reply = await self._handle_memory_command(ctx)
        if memory_reply is not None:
            return memory_reply
        # 1.2) 意图门：判定并（enforce 时）禁用控制类执行路径；不产生回复
        await self._apply_intent_gate(ctx)
        # 1.5) 批量操作：撤销口令 / 上一轮待确认的确认与取消
        batch_reply = await self._serve_batch_flow(ctx)
        if batch_reply is not None:
            return batch_reply
        # 1.6) 点歌候选：上一轮搜到多首同名，这一句「播放第二个版本」
        choice_reply = await self._serve_media_choice(ctx)
        if choice_reply is not None:
            return choice_reply
        # 命令缓存命中：已确认直接执行工具；待确认则提示用户确认，不直接执行
        cached_reply = await self._serve_cached_command(ctx)
        if cached_reply is not None:
            return cached_reply
        # 查询快路径：温度 / 湿度询问直接读传感器回复
        query_reply = await self._serve_query_fast_path(ctx)
        if query_reply is not None:
            return query_reply
        # 控制快路径：规则解析为 control_device / control_room / activate_scene 直接执行
        control_reply = await self._serve_control_fast_path(ctx)
        if control_reply is not None:
            return control_reply
        # 兜底：构造 LLM 对话，进入 tool-calling 多轮循环额度用尽时不再请求上游：缓存 / 快路径已在上面先行，常用控制指令仍可用
        budget_reply = await self._serve_budget_guard(ctx)
        if budget_reply is not None:
            return budget_reply
        self._cmd_cache.record_llm_call()
        loop_outcome = await self._run_llm_tool_loop(ctx)
        return await self._finalize_llm_reply(ctx, loop_outcome)
