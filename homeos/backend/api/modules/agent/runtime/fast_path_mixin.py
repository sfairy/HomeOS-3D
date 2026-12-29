"""智能管家快速路径辅助：意图门、诊断观察、批量执行与审计。"""
from __future__ import annotations

from typing import TYPE_CHECKING

from .service_shared import (
    _EXPLICIT_NOW,
    CANDIDATE_SCHEDULED_CONTROL,
    CONTROL_TOOL_NAMES,
    ENTRY_LABELS,
    KIND_EVIDENCE,
    KIND_INTENT,
    KIND_LEARNING,
    OUTCOME_BLOCKED,
    OUTCOME_SUCCESS,
    SENSITIVE_ARG_KEYS,
    TOOL_RESULT_PREVIEW_CHARS,
    AgentChatResponse,
    Any,
    BatchOperationService,
    _ChatRunContext,
    _empty_usage,
    _is_applied_result,
    _js_stringify,
    _result_uses_success_flag,
    _summarize_query_result,
    _ToolOutcome,
    asyncio,
    audit_outcome_status,
    audit_target,
    build_undo_calls,
    control_outcome,
    control_succeeded,
    habit_observe_key,
    home_now,
    intent_gate,
    is_blocked,
    logger,
    now_ms,
    truncate_tool_result,
)
from ..audit_outcome import OUTCOME_FAILED

if TYPE_CHECKING:

    class _AgentFastPathHost:
        """宿主（AgentService）在兄弟混入类上提供的属性/方法；运行期由组合类提供。"""

        _L: Any = None
        _agent_config: Any = None
        _audit_log: Any = None
        _batch_ops: Any = None
        _call_tool: Any = None
        _diagnostics: Any = None
        _empty_system_reply: Any = None
        _env_context: Any = None
        _habits: Any = None
        _llm: Any = None
        _short_term: Any = None
        _tools: Any = None

else:
    _AgentFastPathHost = object


class AgentFastPathMixin(_AgentFastPathHost):
    def _batch_key(self, ctx: _ChatRunContext) -> str:
        """批量确认 / 撤销的隔离 key：优先会话，其次登录用户。"""
        if ctx.session_id:
            return f"session:{ctx.session_id}"
        actor = ctx.actor
        if actor is not None and (actor.user_id or actor.username):
            return f"user:{actor.user_id or actor.username}"
        return "anon"

    async def _apply_intent_gate(self, ctx: _ChatRunContext) -> None:
        """判定意图并设置本轮门控位；**不产生回复**（问答与闲聊照常走后续阶段）。"""
        try:
            mode = await self._agent_config.get_intent_gate_mode()
        except Exception as exc:  # 配置读取失败不得阻断对话
            logger.debug("意图门模式读取失败，按 shadow 处理: %s", exc)
            mode = intent_gate.DEFAULT_MODE
        ctx.intent_mode = mode
        if mode == intent_gate.MODE_OFF:
            return
        verdict = intent_gate.classify(ctx.user_message)
        ctx.intent_verdict = verdict.verdict
        # enforce：RULE / AMBIGUOUS 一律禁用控制类快路径、缓存与工具；NONE（问答）不受影响，否则「今天天气」也会被拦。用户明确说「现在就执行」时视为一次性指令：这是被拦后给出的出口，否则「每天晚上关灯…现在就执行一次」这类补充说明仍会被同一条规则拦住。
        explicit_now = bool(_EXPLICIT_NOW.search(ctx.user_message))
        ctx.control_blocked = mode == intent_gate.MODE_ENFORCE and verdict.is_rule_like and not explicit_now
        if verdict.verdict != intent_gate.NONE:
            self._record_diagnostic(
                KIND_INTENT,
                f"意图判定 {verdict.verdict}（{verdict.reason or '无原因'}）",
                {
                    "mode": mode,
                    "verdict": verdict.verdict,
                    "reason": verdict.reason,
                    "blocked": ctx.control_blocked,
                    "explicitNow": explicit_now,
                    "utterance": ctx.user_message[:120],
                },
            )

    def _record_diagnostic(self, kind: str, message: str, context: dict[str, Any], *, level: str = "info") -> None:
        """写一条诊断；未注入诊断服务时静默（不改变主流程）。"""
        diagnostics = self._diagnostics
        if diagnostics is None:
            return
        try:
            diagnostics.record(kind, message, level=level, context=context)
        except Exception as exc:  # 日志失败绝不能影响对话
            logger.debug("写入诊断失败: %s (%s)", message, exc)

    def _evidence_for(self, ctx: _ChatRunContext, tool_name: str, tool_args: dict[str, Any], result: Any) -> Any:
        """计算一次工具的实证结论，并把结论写进诊断（含本轮 contextId）。"""
        from .tool_runtime import evaluate_tool_result

        outcome = evaluate_tool_result(result)
        self._record_diagnostic(
            KIND_EVIDENCE,
            f"执行实证 {outcome.status}（{outcome.reason}）",
            {
                "contextId": ctx.context_id,
                "tool": tool_name,
                "entityId": tool_args.get("entity_id"),
                "status": outcome.status,
                "reason": outcome.reason,
                "verified": outcome.verified,
            },
            level="info" if outcome.status != "FAILED" else "warning",
        )
        return outcome

    def _t(self, zh_text: str, en_text: str) -> str:
        """按当前语言模板选择文案。"""
        return zh_text if self._L.lang == "zh" else en_text

    async def _serve_batch_flow(self, ctx: _ChatRunContext) -> AgentChatResponse | None:
        """批量操作：撤销口令 / 上一轮待确认计划的确认与取消。"""
        key = self._batch_key(ctx)
        if BatchOperationService.is_undo(ctx.user_message):
            await self._batch_ops.clear_pending_async(key)
            record = await self._batch_ops.pop_undo_async(key)
            if record is None:
                return self._empty_system_reply(self._t("没有可撤销的批量操作。", "There is no batch action to undo."))
            return await self._restore_undo(ctx, record.snapshot, record.summary)

        pending = await self._batch_ops.pop_pending_async(key)
        if pending is None:
            return None
        if BatchOperationService.is_cancel(ctx.user_message):
            logger.info("批量操作已取消: key=%s summary=%s", key, pending.summary)
            return self._empty_system_reply(
                self._t("好的，已取消，不会执行这次批量操作。", "Cancelled. Nothing was changed.")
            )
        if not BatchOperationService.is_confirm(ctx.user_message):
            # 用户没有确认，视为新指令：丢弃待确认计划后继续正常流程
            logger.info("批量操作未确认,转为新指令: key=%s", key)
            return None
        return await self._execute_batch_calls(ctx, key, pending.calls, pending.summary)

    def _batch_confirm_prompt(self, summary: str) -> str:
        """批量操作确认提示（语音可朗读）。

        英文模式必须给出英文口令：确认 / 取消的解析是双语的，但提示如果还写
        「回复确认」，英文用户会照着中文说。
        """
        if self._L.lang == "zh":
            return f"这是批量操作：{summary}。确定执行吗？回复「确认」执行，或回复「取消」。"
        return f"This is a batch action: {summary}. Reply “confirm” to proceed or “cancel” to cancel."

    def _batch_confirmation(self, summary: str) -> dict[str, Any]:
        """结构化确认信息：前端据此渲染按钮，渠道侧仍用文本。"""
        return {
            "kind": "batch",
            "summary": summary,
            "confirmText": "确认" if self._L.lang == "zh" else "confirm",
            "cancelText": "取消" if self._L.lang == "zh" else "cancel",
            "expiresInSeconds": 60,
        }

    def _describe_fast_action(self, fast: dict[str, Any]) -> str:
        """把快路径结果压缩成一句可朗读的批量描述。"""
        if fast.get("summary"):
            return str(fast["summary"])
        if fast["kind"] == "room":
            return f"{fast.get('roomName') or '房间'}的{fast.get('domain') or '设备'}（{fast.get('service')}）"
        if fast["kind"] == "device":
            return f"{fast.get('entityId')}（{fast.get('service')}）"
        if fast["kind"] == "scene":
            return f"场景 {fast.get('sceneName')}"
        return "控制多台设备"

    async def _stage_batch(
        self, ctx: _ChatRunContext, calls: list[tuple[str, dict[str, Any]]], summary: str
    ) -> AgentChatResponse:
        """暂存批量计划并返回确认提示。"""
        await self._batch_ops.stage_async(self._batch_key(ctx), calls, summary)
        total_ms = now_ms() - ctx.start_ms
        return AgentChatResponse(
            reply=self._batch_confirm_prompt(summary),
            speak=True,
            # 「等你确认」与「做完了 / 失败了」是三种不同反馈：确认提示用单音，用户不看屏幕也能听出这一句是在等回复，而不是已经执行完。
            outcome="answer",
            earcon="confirm",
            provider="fast-path",
            rounds=1,
            tool_calls=[],
            timing={"llmMs": 0, "toolMs": 0, "totalMs": total_ms},
            usage=_empty_usage(),
            confirmation=self._batch_confirmation(summary),
        )

    async def _execute_batch_calls(
        self,
        ctx: _ChatRunContext,
        key: str,
        calls: list[tuple[str, dict[str, Any]]],
        summary: str,
    ) -> AgentChatResponse:
        """执行已确认的批量计划，并记录执行前快照供撤销。

        计划里可能混有查询类调用（LLM 会把「关灯 + 看湿度」放进同一批）。批量成败、
        撤销快照与短时记忆目标只按控制类调用记账：查询失败不该说成「批量操作失败」，
        更不该把查询结果写进撤销快照。查询结果摘要补在回复末尾，避免用户看不到答案。
        """
        s0 = now_ms()
        snapshot: list[dict[str, Any]] = []
        all_ok = True
        any_blocked = False
        query_notes: list[str] = []
        for tool_name, tool_args in calls:
            is_control = tool_name in CONTROL_TOOL_NAMES
            entity_id = tool_args.get("entity_id")
            if is_control and tool_name == "control_device" and isinstance(entity_id, str) and entity_id:
                snapshot.extend(self._tools.snapshot_entities([entity_id]))
            tool_result = await self._call_tool(ctx, tool_name, tool_args)
            if isinstance(tool_result, dict):
                snapshot.extend(tool_result.get("snapshot") or [])
                # 摄像头查询可能和批量控制同批暂存：确认后执行时也要把快照带回去，否则用户点了「确认」，图片却凭空消失。
                snapshot_url = tool_result.get("snapshotUrl")
                if isinstance(snapshot_url, str) and snapshot_url:
                    ctx.attachments = [
                        {
                            "kind": "image",
                            "url": snapshot_url,
                            "entityId": tool_args.get("entity_id"),
                        }
                    ]
            outcome = self._record_tool_result(ctx, tool_name, tool_args, tool_result)
            if not is_control:
                note = _summarize_query_result(tool_result)
                if note:
                    query_notes.append(note)
                continue
            all_ok = all_ok and outcome.applied
            any_blocked = any_blocked or outcome.blocked
            if outcome.applied:
                await self._remember_targets(ctx, tool_name, tool_args, tool_result)
        ctx.tool_ms += now_ms() - s0
        # 去重：同一实体只保留第一次（最早）的执行前状态
        deduped: dict[str, dict[str, Any]] = {}
        for item in snapshot:
            if isinstance(item, dict) and item.get("entity_id"):
                deduped.setdefault(str(item["entity_id"]), item)
        await self._batch_ops.remember_undo_async(key, list(deduped.values()), summary)
        total_ms = now_ms() - ctx.start_ms
        outcome = "success" if all_ok else ("blocked" if any_blocked else "failed")
        logger.info(
            "批量操作执行完成: key=%s calls=%s ok=%s outcome=%s total=%sms",
            key,
            len(calls),
            all_ok,
            outcome,
            total_ms,
        )
        return AgentChatResponse(
            reply=self._batch_result_reply(all_ok, query_notes),
            speak=True,
            outcome=outcome,
            earcon="success" if all_ok else "error",
            provider="fast-path",
            rounds=1,
            tool_calls=ctx.tool_trace,
            timing={"llmMs": 0, "toolMs": ctx.tool_ms, "totalMs": total_ms},
            usage=_empty_usage(),
            attachments=ctx.attachments,
        )

    def _batch_result_reply(self, all_ok: bool, query_notes: list[str]) -> str:
        """批量执行结果文案：控制项结论 + 同批查询项的结果摘要。"""
        if all_ok:
            base = self._t("好的，已执行。", "Done.")
        else:
            base = self._t("批量操作部分失败，请查看设备状态。", "Some batch actions failed.")
        if not query_notes:
            return base
        # 最多补 3 条，避免一次批量把整段 JSON 塞回用户
        joined = "；".join(query_notes[:3]) if self._L.lang == "zh" else "; ".join(query_notes[:3])
        return f"{base}\n{joined}"

    async def _restore_undo(
        self,
        ctx: _ChatRunContext,
        snapshot: list[dict[str, Any]],
        summary: str,
    ) -> AgentChatResponse:
        """按执行前快照反向恢复（一次性）。"""
        calls = build_undo_calls(snapshot)
        if not calls:
            return self._empty_system_reply(self._t("这批操作没有可恢复的开关或亮度状态。", "Nothing can be restored."))
        s0 = now_ms()
        ok_count = 0
        for tool_name, tool_args in calls:
            tool_result = await self._call_tool(ctx, tool_name, tool_args)
            if self._record_tool_result(ctx, tool_name, tool_args, tool_result).applied:
                ok_count += 1
        ctx.tool_ms += now_ms() - s0
        total_ms = now_ms() - ctx.start_ms
        logger.info(
            "撤销批量操作: summary=%s restored=%s/%s total=%sms",
            summary,
            ok_count,
            len(calls),
            total_ms,
        )
        all_ok = ok_count == len(calls)
        return AgentChatResponse(
            reply=(
                self._t("已经撤销刚才的批量操作。", "The last batch action was undone.")
                if all_ok
                else self._t(
                    f"已恢复 {ok_count}/{len(calls)} 台设备，其余请手动确认。",
                    f"Restored {ok_count}/{len(calls)} devices; please check the rest manually.",
                )
            ),
            speak=True,
            outcome="success" if all_ok else "failed",
            earcon="success" if all_ok else "error",
            provider="fast-path",
            rounds=1,
            tool_calls=ctx.tool_trace,
            timing={"llmMs": 0, "toolMs": ctx.tool_ms, "totalMs": total_ms},
            usage=_empty_usage(),
        )

    def _record_tool_result(
        self,
        ctx: _ChatRunContext,
        name: str,
        args: dict[str, Any] | None,
        result: Any,
        *,
        truncate: bool = False,
    ) -> _ToolOutcome:
        serialized = _js_stringify(result)
        if truncate:
            serialized = truncate_tool_result(serialized)
        payload = result if isinstance(result, dict) else {}
        ctx.last_tool_result = result
        ctx.tool_trace.append(
            {
                "name": name,
                "arguments": args,
                "resultPreview": serialized[:TOOL_RESULT_PREVIEW_CHARS],
            }
        )
        return _ToolOutcome(
            serialized=serialized,
            applied=_is_applied_result(payload, by_success_flag=_result_uses_success_flag(name)),
            control_ok=control_succeeded(name, payload),
            blocked=is_blocked(payload),
        )

    async def _remember_targets(
        self,
        ctx: _ChatRunContext,
        tool_name: str,
        tool_args: dict[str, Any],
        tool_result: Any,
    ) -> None:
        """记录本轮控制目标，供下一句「把它关掉」快速消解。"""
        if not ctx.session_id or self._short_term is None:
            return
        ids: list[str] = []
        entity_id = tool_args.get("entity_id")
        if isinstance(entity_id, str) and entity_id:
            ids.append(entity_id)
        if isinstance(tool_result, dict):
            for item in tool_result.get("snapshot") or []:
                if isinstance(item, dict) and item.get("entity_id"):
                    ids.append(str(item["entity_id"]))
        if ids or tool_name in CONTROL_TOOL_NAMES:
            await self._short_term.remember_targets_async(ctx.session_id, ids)

    async def _observe_habit(self, ctx: _ChatRunContext, name: str, args: dict[str, Any]) -> None:
        """把一次成功的单设备控制记进习惯候选（同一设备 + 动作 + 小时反复出现）。

        只统计**用户手动**下发的控制：调度器 / 看门狗直接调工具层，不经过这里，
        所以「定时任务每天关灯」不会被当成新的习惯再提示一次。
        """
        habits = self._habits
        if habits is None or name != "control_device":
            return
        entity_id = str(args.get("entity_id") or "").strip()
        service = str(args.get("service") or "").strip()
        if "." not in entity_id or not service:
            return
        key = habit_observe_key(entity_id, service, self._home_hour())
        try:
            candidate = await asyncio.to_thread(
                habits.observe,
                scope="household",
                candidate_type=CANDIDATE_SCHEDULED_CONTROL,
                context_key=key,
                entity_id=entity_id,
                step_id=f"{ctx.context_id}:{entity_id}:{service}",
            )
        except Exception as exc:  # 习惯只是启发式，失败不得影响控制结果
            logger.debug("记录习惯候选失败: %s", exc)
            return
        if candidate:
            self._record_diagnostic(
                KIND_LEARNING,
                f"习惯候选达到提示门槛：{key}",
                {"candidateId": candidate.get("id"), "entityId": entity_id, "service": service},
            )

    def _home_hour(self) -> int:
        """家庭当地小时（习惯按小时分桶；容器默认 UTC 时必须换算）。"""
        name = ""
        env = self._env_context
        if env is not None:
            try:
                name = str(env.timezone_name() or "")
            except Exception as exc:  # 时区读取失败按服务器本地时间
                logger.debug("读取家庭时区失败，按服务器本地时间取小时: %s", exc)
                name = ""
        return home_now(lambda: name).hour

    def _budget_owner(self, ctx: _ChatRunContext) -> str:
        """预算归属 key：优先登录用户，未绑定身份时归入 ``anon``。"""
        actor = ctx.actor
        if actor is None:
            return "anon"
        return str(actor.user_id or actor.username or "anon")

    def _llm_model(self) -> str:
        """当前 provider 使用的模型名（mock / unavailable 为空串）。"""
        return str(getattr(self._llm, "model", "") or "")

    def _redact(self, value: Any) -> Any:
        """递归给凭证字段打码（覆盖 service_data 内嵌 ``code`` 等情况）。"""
        if isinstance(value, dict):
            return {
                str(key): ("***" if str(key).strip().lower() in SENSITIVE_ARG_KEYS else self._redact(item))
                for key, item in value.items()
            }
        if isinstance(value, list):
            return [self._redact(item) for item in value]
        return value

    def _audit_control(
        self,
        ctx: _ChatRunContext,
        name: str,
        args: dict[str, Any],
        result: Any,
        elapsed_ms: int,
    ) -> None:
        """把控制类动作写入 global_log（best-effort，失败不影响主流程）。

        结论用 :func:`control_outcome` 的四态，而不是「成功 / 失败」两态：
        HA 收下请求但没回该实体状态时（``verified is None``）记作「已下发未确认」，
        既不冤枉成失败，也不把「没执行」写成成功。
        """
        if self._audit_log is None or name not in CONTROL_TOOL_NAMES:
            return
        try:
            outcome = control_outcome(name, result)
            level, status = audit_outcome_status(outcome)
            entry = (ctx.options.entry if ctx.options else "web") or "web"
            label = ENTRY_LABELS.get(entry, entry)
            target = audit_target(name, args)
            actor = ctx.actor
            who = str(actor.username or actor.user_id or "未绑定身份") if actor else "未绑定身份"
            context: dict[str, Any] = {
                "entry": entry,
                "tool": name,
                "target": target,
                "user": who,
                "ok": outcome == OUTCOME_SUCCESS,
                "blocked": outcome == OUTCOME_BLOCKED,
                "outcome": outcome,
                "elapsedMs": elapsed_ms,
                # 同一轮对话的因果链 id：与实证 / 时序表可对齐
                "contextId": ctx.context_id,
                # 凭证字段已打码；其余参数保留，便于复盘误控
                "arguments": self._redact(args or {}),
            }
            # 仅真正失败且非「已下发未确认」时记录错误：上游 1.9.31 修复把
            # sentWithoutConfirmation 的成功步骤误写成失败步骤的问题。
            if outcome == OUTCOME_FAILED and isinstance(result, dict):
                error_text = str(result.get("error") or result.get("reason") or result.get("message") or "").strip()
                if error_text:
                    context["error"] = error_text[:500]
            self._audit_log.append(
                level,
                "智能管家",
                "设备操作",
                f"{label} · {target or name} · {status}（{elapsed_ms}ms）",
                context=context,
            )
        except Exception:
            logger.warning("智能管家审计写入失败", exc_info=True)
