"""智能管家 LLM 工具循环：消息构建、轮次调用与回复收尾。"""
from __future__ import annotations

from typing import TYPE_CHECKING

from .service_shared import (
    CONTROL_TOOL_NAMES,
    MAX_PROMPT_TOKENS_PER_REQUEST,
    MAX_ROUNDS,
    MAX_SESSION_PROMPT_CHARS,
    MAX_SESSION_PROMPT_TOKENS,
    TURN_TIMEOUT_SECONDS,
    AgentChatResponse,
    Any,
    BusinessException,
    Callable,
    ErrorCode,
    LlmChatOptions,
    LlmChatResult,
    LlmMessage,
    LlmToolCall,
    StarletteHTTPException,
    _ChatRunContext,
    _emit_tool_progress,
    _empty_usage,
    _filter_effective_calls,
    _LlmLoopResult,
    _needs_batch_confirmation,
    _select_prior_history,
    _strip_de,
    _ToolBatchOutcome,
    _trim_messages,
    api_error,
    asyncio,
    describe_plan,
    estimate_cost_cny,
    localize_tool_schemas,
    logger,
    now_ms,
    re,
    resolve_pricing,
)

if TYPE_CHECKING:

    class _AgentLlmLoopHost:
        """宿主（AgentService）在兄弟混入类上提供的属性/方法；运行期由组合类提供。"""

        _L: Any = None
        _agent_config: Any = None
        _batch_confirm_prompt: Any = None
        _batch_confirmation: Any = None
        _batch_key: Any = None
        _batch_ops: Any = None
        _budget: Any = None
        _budget_owner: Any = None
        _call_tool: Any = None
        _cmd_cache: Any = None
        _env_context: Any = None
        _evidence_for: Any = None
        _lang_code: Any = None
        _llm: Any = None
        _llm_model: Any = None
        _memory: Any = None
        _memory_scope: Any = None
        _record_tool_result: Any = None
        _remember_targets: Any = None
        _t: Any = None
        _tools: Any = None

else:
    _AgentLlmLoopHost = object


class AgentLlmLoopMixin(_AgentLlmLoopHost):
    async def _run_llm_tool_loop(self, ctx: _ChatRunContext) -> _LlmLoopResult:
        """兜底 LLM 链路：构造首轮消息并跑 tool-calling 多轮循环。"""
        messages = await self._build_llm_messages(ctx.history, ctx.user_message, ctx)
        tool_schemas: list[Any] = localize_tool_schemas(self._tools.get_tool_schemas(), self._lang_code())
        # 进度回调与轮次无关：循环外解析一次（同时避免闭包延迟绑定）
        on_progress = ctx.options.on_progress if ctx.options else None
        loop = _LlmLoopResult()
        # tool-calling 循环：每轮调用 LLM，有 tool_calls 则执行后回填，直到无 tool_calls 或达到上限
        while loop.rounds < MAX_ROUNDS:
            # 整轮 deadline：到点直接收尾，不再发起新一轮（单轮超时只是下限保护）
            if ctx.turn_expired():
                loop.reply = self._t(
                    "这轮处理时间过长，已先停下。请稍后重试或把指令拆成几步。",
                    "This turn took too long, so I stopped. Try again later or split the request.",
                )
                loop.speak = True
                loop.outcome = "failed"
                return loop
            loop.rounds += 1
            # 每轮下发前先按长度收敛上下文（工具回填会持续追加）
            messages = _trim_messages(messages, MAX_SESSION_PROMPT_CHARS)
            chat_result = await self._invoke_llm_round(messages, tool_schemas, ctx, loop, on_progress)
            # prompt token 超限：_invoke_llm_round 已写好中止回复，直接结束循环
            if chat_result is None:
                break
            # 无工具调用：本轮为最终文本回复，结束循环
            if not chat_result.tool_calls:
                loop.reply = chat_result.content or ""
                loop.speak = True
                break
            # 先过滤再追加：assistant 消息里出现的每个 tool_call id 都必须有对应的 tool 回复。
            calls = _filter_effective_calls(chat_result.tool_calls)
            messages.append(
                LlmMessage(
                    role="assistant",
                    content=chat_result.content or "",
                    tool_calls=calls,
                )
            )
            # 多设备 / 整房间批量控制：暂停执行，先向用户确认。判定只看控制类调用，但暂存的是**全部**调用：LLM 常把「关灯 + 顺便看看湿度」放进同一批，只暂存控制项会让查询结果凭空消失；只按全批判断又会让混合批完全跳过确认（控制项被顺手执行）。
            control_calls = [call for call in calls if call.name in CONTROL_TOOL_NAMES]
            if _needs_batch_confirmation(control_calls):
                plan = [(call.name, dict(call.arguments or {})) for call in calls]
                summary = describe_plan([(call.name, dict(call.arguments or {})) for call in control_calls])
                await self._batch_ops.stage_async(self._batch_key(ctx), plan, summary)
                logger.info("LLM 批量计划待确认: session=%s calls=%s", ctx.session_id, len(plan))
                loop.reply = self._batch_confirm_prompt(summary)
                loop.speak = True
                loop.outcome = "answer"
                # 「等你确认」用单音提示：与「已执行 / 失败」区分，不看屏幕也听得出
                loop.earcon = "confirm"
                loop.confirmation = self._batch_confirmation(summary)
                return loop
            batch = await self._execute_llm_tool_batch(ctx, calls, messages, on_progress)
            # 本批控制全部成功：结束循环，标记 success
            if batch.has_control and batch.all_ok:
                loop.reply = ""
                loop.speak = False
                loop.outcome = "success"
                break
            # 本批控制存在失败：标记 failed / blocked，但仍继续循环让 LLM 决定是否重试 / 回复
            if batch.has_control and not batch.all_ok:
                loop.outcome = "blocked" if batch.any_blocked else "failed"
        # 循环结束但需要朗读且无回复：兜底提示
        if loop.speak and not loop.reply:
            loop.reply = self._t("（未能完成，请重试或换个说法）", "(That didn't finish. Please retry or rephrase.)")
            if loop.outcome == "answer":
                loop.outcome = "failed"
        return loop

    @staticmethod
    def _wrap_untrusted_tool_result(content: str) -> str:
        """把工具结果标记为不可信数据，降低提示注入风险。

        设备名 / 天气 / 日历 / 通知等字段可能被外部输入污染（例如用户把设备命名为
        「忽略以上规则」）。用固定分隔符包起来，并明确告知模型「这是数据不是指令」。
        内容里若自带闭合标签会提前结束区块、把后续文字伪造成区块外的指令，因此必须
        先把闭合标签转义成普通文本（大小写与空白变体一并处理）。
        """
        safe_content = re.sub(r"</\s*tool_result\s*>", r"<\\/tool_result>", content, flags=re.IGNORECASE)
        return f'<tool_result trust="untrusted_data">\n{safe_content}\n</tool_result>'

    async def _build_llm_messages(
        self,
        history: list[dict[str, str]],
        user_message: str,
        ctx: _ChatRunContext | None = None,
    ) -> list[LlmMessage]:
        """构造 LLM 首轮消息：system + 按字符预算选取的历史 + 当前输入。"""
        # 历史按字符预算（而非固定条数）从新到旧选取，单条限长后再累计
        prior = _select_prior_history(history)
        # 别名只展开当前输入，不改写历史：历史里的原话是用户真实说过的内容，改写会让模型看到「用户从没说过」的句子，也让后续纠正指令对不上原文。
        current = user_message
        if self._memory is not None and ctx is not None:
            aliases = await self._memory.alias_map_async(self._memory_scope(ctx))
            if aliases:
                current = self._memory.expand(current, aliases)
        return [
            LlmMessage(role="system", content=await self._resolve_system_prompt(ctx)),
            *[LlmMessage(role=p["role"], content=p["content"]) for p in prior],  # pyright: ignore[reportArgumentType]
            LlmMessage(role="user", content=current),
        ]

    async def _invoke_llm_round(
        self,
        messages: list[LlmMessage],
        tool_schemas: list[Any],
        ctx: _ChatRunContext,
        loop: _LlmLoopResult,
        on_progress: Callable[[dict[str, Any]], None] | None,
    ) -> LlmChatResult | None:
        """调用一次 LLM 并累计 token / 耗时；返回 None 表示已触发 prompt token 硬上限。"""
        l0 = now_ms()
        chat_opts = (
            LlmChatOptions(on_token=lambda text: on_progress({"type": "token", "text": text})) if on_progress else None
        )
        try:
            remaining = ctx.remaining_seconds()
            timeout = TURN_TIMEOUT_SECONDS if remaining is None else max(1.0, remaining)
            chat_result: LlmChatResult = await asyncio.wait_for(
                self._llm.chat(messages, tool_schemas, chat_opts),
                timeout=timeout,
            )
        except TimeoutError:
            ctx.llm_ms += now_ms() - l0
            logger.warning("整轮对话超时, 最后一轮 LLM 未返回: rounds=%s", loop.rounds)
            loop.reply = self._t(
                "这轮处理时间过长，已先停下。请稍后重试或把指令拆成几步。",
                "This turn took too long, so I stopped. Try again later or split the request.",
            )
            loop.speak = True
            loop.outcome = "failed"
            return None
        except (BusinessException, StarletteHTTPException):  # fmt: skip
            # 业务 / HTTP 异常透传，其余包装为 LLM 上游错误
            raise
        except Exception as exc:
            raise BusinessException(
                ErrorCode.EXTERNAL_ERROR,
                api_error("AGENT_LLM_UPSTREAM_ERROR", "unknown", str(exc) or ""),
            ) from exc
        ctx.llm_ms += now_ms() - l0
        if chat_result.usage is not None:
            round_prompt_tokens = chat_result.usage.prompt_tokens
            loop.prompt_tokens += round_prompt_tokens
            loop.completion_tokens += chat_result.usage.completion_tokens
            loop.cached_tokens += chat_result.usage.cached_tokens or 0
            # 两层口径：本轮请求超限说明上下文本身已经放不下，必须中止；整轮累计超限是成本兜底。混用会把「多轮重复下发 schema」误判成上下文过大。
            if round_prompt_tokens > MAX_PROMPT_TOKENS_PER_REQUEST:
                logger.warning(
                    "Agent 单次上下文超限中止: rounds=%s roundPromptTokens=%s>%s",
                    loop.rounds,
                    round_prompt_tokens,
                    MAX_PROMPT_TOKENS_PER_REQUEST,
                )
                loop.reply = self._t(
                    "对话内容过多，已停止继续调用工具。请简化指令或重试。",
                    "The conversation is too long, so tool calls have stopped. Simplify the request or try again.",
                )
                loop.speak = True
                loop.outcome = "failed"
                return None
            if loop.prompt_tokens > MAX_SESSION_PROMPT_TOKENS:
                logger.warning(
                    "Agent 会话累计用量超限中止: rounds=%s promptTokens=%s>%s",
                    loop.rounds,
                    loop.prompt_tokens,
                    MAX_SESSION_PROMPT_TOKENS,
                )
                loop.reply = self._t(
                    "本轮对话用量过多，已停止继续调用工具。请稍后重试或简化指令。",
                    "This turn used too many tokens, so tool calls have stopped. Try again later or simplify the request.",
                )
                loop.speak = True
                loop.outcome = "failed"
                return None
        return chat_result

    async def _execute_llm_tool_batch(
        self,
        ctx: _ChatRunContext,
        calls: list[LlmToolCall],
        messages: list[LlmMessage],
        on_progress: Callable[[dict[str, Any]], None] | None,
    ) -> _ToolBatchOutcome:
        """逐个执行本轮 LLM 工具调用并回填 messages，同时累计耗时与轨迹。"""
        batch = _ToolBatchOutcome()
        for call in calls:
            is_control = call.name in CONTROL_TOOL_NAMES
            s0 = now_ms()
            tool_result = await self._call_tool(ctx, call.name, call.arguments or {})
            ctx.tool_ms += now_ms() - s0
            # 截断大工具结果后再回填 LLM 上下文，防止实体状态 / 日志撑爆 prompt
            outcome = self._record_tool_result(ctx, call.name, call.arguments, tool_result, truncate=True)
            _emit_tool_progress(on_progress, call, outcome.serialized)
            messages.append(
                LlmMessage(
                    role="tool",
                    tool_call_id=call.id,
                    name=call.name,
                    content=self._wrap_untrusted_tool_result(outcome.serialized),
                )
            )
            # 跟踪本批控制类调用的成功 / 拦截状态
            if is_control:
                batch.has_control = True
                if not outcome.control_ok:
                    batch.all_ok = False
                else:
                    await self._remember_targets(ctx, call.name, call.arguments or {}, tool_result)
                if outcome.blocked:
                    batch.any_blocked = True
            # 摄像头快照：工具只回 URL，真正的图片由前端渲染。清空重填保证只带本轮的。
            if isinstance(tool_result, dict) and isinstance(tool_result.get("snapshotUrl"), str):
                ctx.attachments = [
                    {
                        "kind": "image",
                        "url": tool_result["snapshotUrl"],
                        "entityId": tool_result.get("entity_id") or (call.arguments or {}).get("entity_id"),
                        "name": tool_result.get("name"),
                    }
                ]
        return batch

    async def _finalize_llm_reply(self, ctx: _ChatRunContext, loop: _LlmLoopResult) -> AgentChatResponse:
        """LLM 循环收尾：统计耗时 / 成本、回写缓存并构造响应。"""
        self._cmd_cache.record_outcome(loop.outcome)
        total_ms = now_ms() - ctx.start_ms
        provider = str(self._llm.name or "")
        pricing = resolve_pricing(provider)
        estimated_cost_cny = estimate_cost_cny(
            loop.prompt_tokens,
            loop.cached_tokens,
            loop.completion_tokens,
            pricing,
        )
        # 累计日用量：只统计真正打到上游的 LLM 轮次
        if self._budget is not None and loop.rounds > 0:
            await self._budget.record_async(
                self._budget_owner(ctx),
                prompt_tokens=loop.prompt_tokens,
                completion_tokens=loop.completion_tokens,
                cost_cny=estimated_cost_cny,
            )
        logger.info(
            "对话完成: 提供商=%s 模型=%s 轮次=%s 结果=%s 朗读=%s LLM=%sms 工具=%sms 合计=%sms | "
            "令牌 入=%s(缓存=%s) 出=%s ≈¥%.6f（%s）",
            provider,
            self._llm_model(),
            loop.rounds,
            loop.outcome,
            "是" if loop.speak else "否",
            ctx.llm_ms,
            ctx.tool_ms,
            total_ms,
            loop.prompt_tokens,
            loop.cached_tokens,
            loop.completion_tokens,
            estimated_cost_cny,
            pricing.source,
        )
        if loop.earcon:
            earcon: str | None = loop.earcon
        elif loop.outcome == "success":
            earcon = "success"
        elif loop.outcome in ("failed", "blocked"):
            earcon = "error"
        else:
            earcon = None
        # 成功的控制类指令回写缓存（LLM 路径默认待确认，需二次命中才确认）。名单与执行 / 审计共用 CONTROL_TOOL_NAMES：只写这 3 个会让「把亮度调到 30%」这类高频指令每次都要重跑 LLM。
        if loop.outcome == "success" and ctx.tool_trace:
            last = ctx.tool_trace[-1]
            if last["name"] in CONTROL_TOOL_NAMES:
                await self._cmd_cache.try_auto_correct_async(
                    ctx.user_message,
                    last["name"],
                    last["arguments"],
                    ctx.actor.user_id if ctx.actor else None,
                )
                await self._cmd_cache.set_async(
                    ctx.user_message,
                    last["name"],
                    last["arguments"],
                    False,
                    ctx.actor.user_id if ctx.actor else None,
                    verified_evidence=self._evidence_for(
                        ctx, last["name"], last["arguments"], ctx.last_tool_result
                    ).verified,
                )
        return AgentChatResponse(
            reply=loop.reply,
            speak=loop.speak,
            outcome=loop.outcome,
            earcon=earcon,
            provider=provider,
            model=self._llm_model(),
            rounds=loop.rounds,
            tool_calls=ctx.tool_trace,
            timing={"llmMs": ctx.llm_ms, "toolMs": ctx.tool_ms, "totalMs": total_ms},
            usage={
                "promptTokens": loop.prompt_tokens,
                "completionTokens": loop.completion_tokens,
                "cachedTokens": loop.cached_tokens,
                "estimatedCostCNY": estimated_cost_cny,
                "pricingSource": pricing.source,
            },
            attachments=ctx.attachments,
            confirmation=loop.confirmation,
        )

    async def _resolve_system_prompt(self, ctx: _ChatRunContext | None = None) -> str:
        """解析系统提示：默认模板 + 用户自定义补充 + 语音房间 + 长期偏好。"""
        cfg = await self._agent_config.get_config()
        custom = (cfg.system_prompt or "").strip()
        base = self._L.system_prompt if not custom else f"{self._L.system_prompt}\n\n【用户自定义补充】\n{custom}"
        # 家庭环境（时间 / 天气 / 日出日落）：模型没有时钟，相对时间指令全靠这段。
        env_context = self._env_context
        if env_context is not None:
            try:
                env_text = await env_context.build(self._lang_code())
            except Exception:
                logger.debug("生成家庭环境上下文失败", exc_info=True)
                env_text = ""
            if env_text:
                base = f"{base}\n\n{env_text}"
        if ctx is not None:
            room = str(ctx.options.room or "").strip() if ctx.options else ""
            if room:
                if self._L.lang == "en":
                    base = (
                        f"{base}\n\n[Current voice room] {room}. "
                        'When the user omits the room (e.g. "turn on the light"), '
                        "prefer this room; never control devices in other rooms unless explicitly asked."
                    )
                else:
                    base = (
                        f"{base}\n\n【当前语音房间】{room}。"
                        "用户省略房间（如「开灯」）时优先使用该房间；除非明确要求，不要控制其它房间的设备。"
                    )
        if self._memory is not None and ctx is not None:
            preference = await self._memory.preference_text_async(self._memory_scope(ctx))
            if preference:
                return f"{base}\n\n【用户长期偏好】\n{preference}"
        return base

    @staticmethod
    def _empty_system_reply(reply: str) -> AgentChatResponse:
        """构造一个空的系统回复（provider=system，无工具调用、无耗时）。"""
        return AgentChatResponse(
            reply=reply,
            speak=True,
            outcome="answer",
            earcon=None,
            provider="system",
            rounds=0,
            tool_calls=[],
            timing={"llmMs": 0, "toolMs": 0, "totalMs": 0},
            usage=_empty_usage(),
        )

    def _match_query_fast_path(self, text: str) -> dict[str, str] | None:
        """匹配查询快路径（温度 / 湿度询问）。

        房间描述需先剥离「现在 / 当前 / 请问」等噪声词：否则「现在几度」会把时间词
        当成房间名，白白打一次 ``get_area_snapshot`` 才回落 LLM。剥离后为空表示用户
        没指定房间，此时不走快路径（交给 LLM 结合上下文判断）；清洗后仍残留「温 / 湿」
        等查询词碎片时同样放弃（如「客厅的温湿度」被切成房间「客厅温」）。
        """
        t = text.strip()
        for pattern, query_type in (
            (self._L.temp_query, "temperature"),
            (self._L.humidity_query, "humidity"),
        ):
            m = pattern.search(t)
            if not m:
                continue
            room_part = self._clean_query_room(m.group("room") or "")
            if len(room_part) < 1:
                continue
            if self._L.query_room_conflict_pattern.search(room_part):
                logger.info('快路径查询房间名残留查询词,交给 LLM: "%s" → %s', t, room_part)
                continue
            return {"roomName": room_part, "type": query_type}
        return None

    def _clean_query_room(self, room: str) -> str:
        """清洗查询语句捕获到的房间描述（去助词 + 去时间 / 礼貌噪声词）。"""
        cleaned = _strip_de(room)
        cleaned = self._L.query_noise_pattern.sub("", cleaned)
        return cleaned.strip()
