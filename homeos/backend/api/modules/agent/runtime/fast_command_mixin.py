"""智能管家快捷指令：工具调用、缓存命令、记忆与快速控制路径。"""
from __future__ import annotations

from typing import TYPE_CHECKING

from .service_shared import (
    CONTROL_TOOL_NAMES,
    TOOL_TIMEOUT_SECONDS,
    AgentChatResponse,
    Any,
    _build_control_fast_call,
    _ChatRunContext,
    _empty_usage,
    _sensor_value,
    agent_text,
    asyncio,
    logger,
    normalize_tool_result,
    now_ms,
    parse_choice_index,
    parse_memory_command,
)

if TYPE_CHECKING:

    class _AgentFastCommandHost:
        """宿主（AgentService）在兄弟混入类上提供的属性/方法；运行期由组合类提供。"""

        _L: Any = None
        _audit_control: Any = None
        _budget: Any = None
        _budget_owner: Any = None
        _cmd_cache: Any = None
        _describe_fast_action: Any = None
        _empty_system_reply: Any = None
        _evidence_for: Any = None
        _fast_path: Any = None
        _lang_code: Any = None
        _learning: Any = None
        _match_query_fast_path: Any = None
        _media: Any = None
        _media_choices: Any = None
        _memory: Any = None
        _negative: Any = None
        _observe_habit: Any = None
        _record_tool_result: Any = None
        _remember_targets: Any = None
        _sessions: Any = None
        _short_term: Any = None
        _stage_batch: Any = None
        _t: Any = None
        _tools: Any = None

else:
    _AgentFastCommandHost = object


class AgentFastCommandMixin(_AgentFastCommandHost):
    async def _call_tool(
        self,
        ctx: _ChatRunContext,
        name: str,
        args: dict[str, Any] | None,
    ) -> Any:
        """执行单个工具：带超时上限，并对控制类动作写审计。

        超时不抛异常而是返回``{"error": ...}``：缓存 / 快路径 / LLM 三条链路都把工具
        错误当作普通结果处理（删缓存、降级、回填给模型收尾），抛异常会变成 500。
        """
        payload = args if isinstance(args, dict) else {}
        # 自动化草案：用服务端作用域会话 key 补齐幂等/隔离字段。模型不知道真实 session_id，不注入的话所有草案都会落到 "default"，跨会话串味且无法按会话限流。
        if name == "automation_draft_create" and not payload.get("sessionKey") and not payload.get("session_key"):
            payload = {**payload, "sessionKey": ctx.session_id or "default"}
        # 意图门 enforce：控制类工具统一拒绝（LLM 可能仍会尝试调用）。
        if ctx.control_blocked and name in CONTROL_TOOL_NAMES:
            blocked = {
                "ok": False,
                "blocked": True,
                "error": self._t(
                    "这条指令看起来是一条规则或需要澄清，已暂停执行。"
                    "想立刻做一次就说「现在就执行」；想固定下来就说「每天几点…」。",
                    "This looks like a rule or needs clarification; execution is paused. "
                    'Say "do it now" to run it once, or state a schedule to automate it.',
                ),
                "reason": "intent_gate",
            }
            self._audit_control(ctx, name, payload, blocked, 0)
            return blocked
        started = now_ms()
        result: Any
        # 单次工具超时不能超过整轮剩余时间：否则一个卡住的 HA 调用会把整轮拖过 deadline
        remaining = ctx.remaining_seconds()
        timeout = TOOL_TIMEOUT_SECONDS if remaining is None else max(0.5, min(TOOL_TIMEOUT_SECONDS, remaining))
        try:
            result = await asyncio.wait_for(
                self._tools.execute(name, payload, ctx.actor),
                timeout=timeout,
            )
        except TimeoutError:
            result = {"error": agent_text("tool_timeout", self._lang_code(), seconds=timeout)}
            logger.warning("工具执行超时: %s", name)
        except Exception as exc:
            result = {"error": agent_text("tool_error", self._lang_code(), detail=str(exc) or "unknown")}
        elapsed = now_ms() - started
        # 契约统一：补 ``ok``（失败再补 ``error``），审计与后续消费方只认这一个真值
        result = normalize_tool_result(result)
        if self._negative is not None and not bool(result.get("ok", True)):
            try:
                self._negative.record_failure(payload.get("entity_id"), payload.get("service") or name)
            except Exception as exc:  # 负经验只是启发式，失败不得影响工具结果
                logger.debug("记录负经验失败: %s", exc)
        if bool(result.get("ok", True)) and name in CONTROL_TOOL_NAMES:
            await self._observe_habit(ctx, name, payload)
        self._remember_media_choices(ctx, name, payload, result)
        self._audit_control(ctx, name, payload, result, elapsed)
        return result

    def _remember_media_choices(
        self,
        ctx: _ChatRunContext,
        name: str,
        payload: dict[str, Any],
        result: dict[str, Any],
    ) -> None:
        """点歌多版本歧义：把候选存进槽，下一句「播放第二个版本」才有着落。

        只在 ``media_control`` 返回 ``reason=ambiguous`` 且带 ``candidates`` 时存；
        其它歧义（多台音箱）没有可播的 ``uri``，不该进这个槽。
        """
        slot = self._media_choices
        if slot is None or name != "media_control" or not ctx.session_id:
            return
        if str(result.get("reason") or "") != "ambiguous":
            return
        candidates = result.get("candidates")
        if not isinstance(candidates, list) or not candidates:
            return
        choices = [
            {"uri": str(item.get("uri") or ""), "name": str(item.get("name") or "")}
            for item in candidates
            if isinstance(item, dict) and str(item.get("uri") or "").strip()
        ]
        if not choices:
            return
        slot.set(ctx.session_id, choices, str(payload.get("area_id") or payload.get("areaId") or ""))

    async def _serve_budget_guard(self, ctx: _ChatRunContext) -> AgentChatResponse | None:
        """每日额度检查：超限时返回友好提示，不再调用 LLM。"""
        if self._budget is None:
            return None
        decision = await self._budget.check_async(self._budget_owner(ctx))
        if decision.allowed:
            return None
        if decision.reason == "cost":
            limit = f"¥{decision.cost_budget_cny:.2f}"
            used = f"已用约 ¥{decision.used_cost_cny:.2f}"
        else:
            limit = f"{decision.token_budget:,} token"
            used = f"已用 {decision.used_tokens:,} token"
        logger.warning(
            "智能管家日额度用尽: owner=%s 维度=%s %s / %s",
            self._budget_owner(ctx),
            decision.reason,
            used,
            limit,
        )
        return self._empty_system_reply(
            agent_text(
                "budget_exhausted",
                self._lang_code(),
                limit=limit,
                used=used,
            )
        )

    def _memory_scope(self, ctx: _ChatRunContext) -> str:
        """长期记忆作用域：登录用户优先，其次会话，最后匿名。"""
        actor = ctx.actor
        if actor is not None and (actor.user_id or actor.username):
            return f"user:{actor.user_id or actor.username}"
        if ctx.session_id:
            return f"session:{ctx.session_id}"
        return "anon"

    async def _serve_media_choice(self, ctx: _ChatRunContext) -> AgentChatResponse | None:
        """点歌候选槽：「播放第二个版本」按上一轮候选直接播。

        为什么放在快路径之前：这句话本身没有任何可解析的歌名，快路径一定会落空、
        LLM 也不知道 ``uri``（那在上一轮的工具结果里，早已滚出上下文）。
        没有这个槽时用户只能把歌名重说一遍，然后再次撞上同一个多版本歧义。
        """
        slot = self._media_choices
        if slot is None or not ctx.session_id:
            return None
        pending = slot.get(ctx.session_id)
        if pending is None:
            return None
        index = parse_choice_index(ctx.user_message)
        if index is None:
            return None
        choices = pending.get("choices") or []
        if index > len(choices):
            return self._empty_system_reply(
                self._t(
                    f"刚才有 {len(choices)} 个版本，请在这个范围内选一个。",
                    f"There were {len(choices)} versions; please pick one in that range.",
                )
            )
        chosen = choices[index - 1]
        media = self._media
        if media is None:
            return None
        # 选择槽位是上一轮点歌的延续（可能跨请求）：没有绑定身份时必须 fail-closed，否则任何未鉴权的通道都能借「播放第二个版本」直接控制音箱、绕开 ACL 与审计。
        if ctx.actor is None:
            slot.clear(ctx.session_id)
            return self._empty_system_reply(
                self._t(
                    "没有绑定执行身份，无法控制音箱。请在通道配置中绑定 HomeOS 用户。",
                    "No bound identity, so the speaker cannot be controlled. Bind a HomeOS user in the channel settings.",
                )
            )
        result = await media.play_uri(str(chosen.get("uri") or ""), str(pending.get("areaId") or ""))
        slot.clear(ctx.session_id)
        if not isinstance(result, dict) or not result.get("success"):
            message = str((result or {}).get("message") or "点歌失败，请再试一次。") if isinstance(result, dict) else "点歌失败"
            return AgentChatResponse(
                reply=message,
                speak=True,
                outcome="failed",
                earcon="error",
                provider="fast-path",
                rounds=0,
                timing={"llmMs": 0, "toolMs": 0, "totalMs": 0},
                usage=_empty_usage(),
            )
        name = str(chosen.get("name") or "")
        return AgentChatResponse(
            reply=self._t(f"好的，正在播放{name}。", f"Playing {name}."),
            speak=True,
            outcome="success",
            earcon="success",
            provider="fast-path",
            rounds=0,
            timing={"llmMs": 0, "toolMs": 0, "totalMs": 0},
            usage=_empty_usage(),
        )

    async def _handle_memory_command(self, ctx: _ChatRunContext) -> AgentChatResponse | None:
        """处理「记住 / 忘记 / 纠正 / 清除记忆」口令；返回 None 表示继续走后续流程。"""
        trimmed = ctx.user_message.strip()
        if self._memory is not None:
            parsed = parse_memory_command(trimmed)
            if parsed is not None:
                action, key, value = parsed
                scope = self._memory_scope(ctx)
                if action == "forget":
                    removed = await self._memory.forget_async(scope, key)
                    return self._empty_system_reply(
                        self._t(f"已经忘记「{key}」。", f"Forgotten: {key}.")
                        if removed
                        else self._t(f"我没有记住过「{key}」。", f"I don't have any memory named {key}.")
                    )
                kind = "preference" if action == "preference" else "alias"
                if not await self._memory.remember_async(scope, key, value, kind):
                    return self._empty_system_reply(agent_text("alias_too_short", self._lang_code()))
                if kind == "preference":
                    return self._empty_system_reply(
                        self._t("好的，我记住您的偏好了。", "Got it. I'll remember that preference.")
                    )
                return self._empty_system_reply(
                    self._t(f"记住了：「{key}」就是「{value}」。", f'Noted: "{key}" means "{value}".')
                )
        is_correction = bool(self._L.correction_commands.search(trimmed))
        is_clear = trimmed == self._L.clear_memory
        if not (is_correction or is_clear):
            return None
        if is_clear:
            await self._cmd_cache.clear_async(ctx.actor.user_id if ctx.actor else None)
            if self._memory is not None:
                await self._memory.clear_async(self._memory_scope(ctx))
            if ctx.session_id:
                await self._sessions.clear_async(ctx.session_id)
                # 短时记忆一并清空，避免遗留的反问语境在「忘掉一切」后继续生效
                if self._short_term is not None:
                    await self._short_term.clear_async(ctx.session_id)
            return self._empty_system_reply(agent_text("memory_cleared", self._lang_code()))
        # 纠正：删除最近一条缓存，用其原话作为新指令继续走后续流程
        last = await self._cmd_cache.correct_last_async(ctx.actor.user_id if ctx.actor else None)
        if last:
            self._cmd_cache.record_correction()
            ctx.user_message = last
            return None
        return self._empty_system_reply(self._t("没有需要纠正的指令哦。", "There is no command to correct."))

    async def _serve_cached_command(self, ctx: _ChatRunContext) -> AgentChatResponse | None:
        """命令缓存命中分支：待确认先提示用户，已确认则直接执行工具（跳过 LLM）。"""
        # 意图门 enforce：规则型表达不能命中「一次性指令」缓存，否则会立刻执行一次。
        if ctx.control_blocked:
            return None
        cached = await self._cmd_cache.get_async(ctx.user_message, ctx.actor.user_id if ctx.actor else None)
        if cached is None:
            return None
        # 待确认缓存（LLM 路径首次学习、尚未二次验证）
        if cached.confirmed is False:
            await self._cmd_cache.confirm_async(ctx.user_message, ctx.actor.user_id if ctx.actor else None)
            total_ms = now_ms() - ctx.start_ms
            logger.info("缓存待确认,提示用户确认: %s total=%sms", cached.tool_name, total_ms)
            # 刻意**不带** ``confirmation`` 载荷：确认机制是「再说一次即可执行」，而 ``confirmation`` 会让前端渲染「确认 / 取消」按钮 —— 点下去只是把「确认」当成一句新消息发给 LLM，什么也不会发生（``取消`` 同理，而且这里已经先 confirm 过了，取消也回不去）。没有按钮，提示文案才是唯一入口。
            return AgentChatResponse(
                reply=self._L.cache_confirm_prompt.replace("{tool}", cached.tool_name),
                speak=True,
                outcome="answer",
                earcon="confirm",
                provider="cache",
                rounds=0,
                tool_calls=[],
                timing={"llmMs": 0, "toolMs": 0, "totalMs": total_ms},
                usage=_empty_usage(),
            )
        # 已确认（confirmed === true）：直接执行工具，跳过 LLM
        s0 = now_ms()
        tool_result = await self._call_tool(ctx, cached.tool_name, cached.tool_args)
        ctx.tool_ms = now_ms() - s0
        outcome = self._record_tool_result(ctx, cached.tool_name, cached.tool_args, tool_result)
        if not outcome.applied:
            # 缓存执行失败：设备可能已变更，删除过期缓存后降级到快路径 / LLM
            logger.warning('缓存失败(设备可能已变更),删除过期缓存,降级→快路径/LLM: "%s"', ctx.user_message)
            await self._cmd_cache.delete_async(ctx.user_message, ctx.actor.user_id if ctx.actor else None)
            # 轨迹里已经写进了这次失败调用：回滚掉，避免响应里出现「没执行却报成功」的 chip。
            ctx.tool_trace.pop()
            return None
        total_ms = now_ms() - ctx.start_ms
        logger.info(
            "缓存命中: %s total=%sms hitCount=%s",
            cached.tool_name,
            total_ms,
            cached.hit_count,
        )
        # 独立完整的指令已执行完毕，重置短时记忆，杜绝跨意图污染
        if ctx.session_id and self._short_term is not None:
            await self._short_term.clear_async(ctx.session_id)
            ctx.state["short_term_reset"] = True
        await self._remember_targets(ctx, cached.tool_name, cached.tool_args, tool_result)
        return AgentChatResponse(
            reply="",
            speak=False,
            outcome="success",
            earcon="success",
            provider="cache",
            rounds=0,
            tool_calls=ctx.tool_trace,
            timing={"llmMs": 0, "toolMs": ctx.tool_ms, "totalMs": total_ms},
            usage=_empty_usage(),
        )

    def _ambiguous_fast_reply(self, ctx: _ChatRunContext, fast: dict[str, Any]) -> AgentChatResponse:
        """快路径歧义（房间内多盏灯 / 多台电视）：列候选，不执行任何控制。"""
        room = str(fast.get("roomName") or "").strip()
        candidates = [str(item) for item in (fast.get("candidates") or []) if str(item).strip()]
        if str(fast.get("reason") or "") == "tv_app_ambiguous":
            scope = f"{room}" if room else "家里"
            reply = f"{scope}有多台可控制的电视，请说明是哪一台：{'、'.join(candidates)}。"
        else:
            action = "打开" if fast.get("action") == "on" else "关闭"
            if candidates:
                reply = f"{room}有多盏灯，请说要{action}哪一盏：{'、'.join(candidates)}。"
            else:
                reply = f"{room}没有可用的灯，无法{action}。"
        return AgentChatResponse(
            reply=reply,
            speak=True,
            outcome="answer",
            earcon=None,
            provider="fast-path",
            rounds=0,
            tool_calls=ctx.tool_trace,
            timing={"llmMs": 0, "toolMs": 0, "totalMs": now_ms() - ctx.start_ms},
            usage=_empty_usage(),
        )

    async def _serve_query_fast_path(self, ctx: _ChatRunContext) -> AgentChatResponse | None:
        """查询快路径：温度 / 湿度询问直接读传感器回复；未命中返回 None。"""
        query_fast = self._match_query_fast_path(ctx.user_message)
        if not query_fast:
            return None
        s0 = now_ms()
        snap = await self._call_tool(ctx, "get_area_snapshot", {"area_id": query_fast["roomName"]})
        ctx.tool_ms = now_ms() - s0
        sensors = (snap or {}).get("sensors") or {}
        if query_fast["type"] == "temperature" and _sensor_value(sensors.get("temperature")):
            return self._build_sensor_query_reply(ctx, query_fast, "temperature", sensors)
        if query_fast["type"] == "humidity" and _sensor_value(sensors.get("humidity")):
            return self._build_sensor_query_reply(ctx, query_fast, "humidity", sensors)
        return None

    def _build_sensor_query_reply(
        self,
        ctx: _ChatRunContext,
        query_fast: dict[str, str],
        sensor_kind: str,
        sensors: dict[str, Any],
    ) -> AgentChatResponse:
        """构造温度 / 湿度查询的固定回复（provider=fast-query）。"""
        template = self._L.temp_reply_template if sensor_kind == "temperature" else self._L.humidity_reply_template
        return AgentChatResponse(
            reply=template.replace("{room}", query_fast["roomName"]).replace(
                "{value}", _sensor_value(sensors.get(sensor_kind))
            ),
            speak=True,
            outcome="answer",
            earcon=None,
            provider="fast-query",
            rounds=0,
            tool_calls=[
                {
                    "name": "get_area_snapshot",
                    "arguments": {"area_id": query_fast["roomName"]},
                    "resultPreview": "",
                }
            ],
            timing={"llmMs": 0, "toolMs": ctx.tool_ms, "totalMs": now_ms() - ctx.start_ms},
            usage=_empty_usage(),
        )

    async def _serve_control_fast_path(self, ctx: _ChatRunContext) -> AgentChatResponse | None:
        """控制快路径：规则解析为 control_device / control_room / activate_scene 直接执行。"""
        # 意图门 enforce：规则型表达交给 LLM（建计划 / 草案），不能在这里执行一次。
        if ctx.control_blocked:
            return None
        hints = (
            await self._short_term.get_last_targets_async(ctx.session_id)
            if ctx.session_id and self._short_term is not None
            else None
        )
        fast_text = ctx.user_message
        if self._memory is not None:
            fast_text = self._memory.expand(
                fast_text, await self._memory.alias_map_async(self._memory_scope(ctx))
            )
        if self._learning is not None:
            try:
                fast_text = self._learning.expand_aliases(fast_text)
            except Exception as exc:  # 学习表读取失败退回原句，不影响控制
                logger.debug("教学别名展开失败: %s", exc)
        fast = await self._fast_path.try_parse(fast_text, hints)
        if not fast:
            return None
        # 「开一盏灯」类歧义：房间内多盏可用灯，列候选让用户选，绝不静默全开。
        if fast.get("kind") == "ambiguous":
            return self._ambiguous_fast_reply(ctx, fast)
        s0 = now_ms()
        tool_name, tool_args = _build_control_fast_call(fast)
        # 整房间 / 全屋批量控制：先确认，避免「关灯」误关整屋
        if fast["kind"] == "room":
            summary = self._describe_fast_action(fast)
            return await self._stage_batch(ctx, [(tool_name, tool_args)], summary)
        tool_result = await self._call_tool(ctx, tool_name, tool_args)
        ctx.tool_ms = now_ms() - s0
        # 点歌多版本：不能只回一个空成功/失败 —— 用户看不到候选就没法说「第二个」。候选已由 `_call_tool` 存进候选槽，这里把名字念出来。
        if (
            tool_name == "media_control"
            and isinstance(tool_result, dict)
            and str(tool_result.get("reason") or "") == "ambiguous"
        ):
            names = [
                str(item.get("name") or "")
                for item in (tool_result.get("candidates") or [])
                if isinstance(item, dict) and str(item.get("name") or "").strip()
            ]
            reply = (
                self._t(
                    f"找到多首同名的，请说要第几个：{'、'.join(names)}。",
                    f"Found several matches; say which one: {', '.join(names)}.",
                )
                if names
                else str(tool_result.get("message") or "")
            )
            return AgentChatResponse(
                reply=reply,
                speak=True,
                outcome="answer",
                earcon=None,
                provider="fast-path",
                rounds=1,
                tool_calls=ctx.tool_trace,
                timing={"llmMs": 0, "toolMs": ctx.tool_ms, "totalMs": now_ms() - ctx.start_ms},
                usage=_empty_usage(),
            )
        outcome = self._record_tool_result(ctx, tool_name, tool_args, tool_result)
        evidence = self._evidence_for(ctx, tool_name, tool_args, tool_result)
        ok = outcome.applied
        blocked = outcome.blocked
        total_ms = now_ms() - ctx.start_ms
        logger.info("快路径: %s total=%sms ok=%s blocked=%s", tool_name, total_ms, ok, blocked)
        # 控制成功则回写缓存（快路径默认 confirmed）
        if ok:
            await self._cmd_cache.try_auto_correct_async(
                ctx.user_message, tool_name, tool_args, ctx.actor.user_id if ctx.actor else None
            )
            await self._cmd_cache.set_async(
                ctx.user_message,
                tool_name,
                tool_args,
                True,
                ctx.actor.user_id if ctx.actor else None,
                verified_evidence=evidence.verified,
            )
            # 快路径是独立完整的指令执行，成功后重置短时记忆，杜绝跨意图污染
            if ctx.session_id and self._short_term is not None:
                await self._short_term.clear_async(ctx.session_id)
                ctx.state["short_term_reset"] = True
            await self._remember_targets(ctx, tool_name, tool_args, tool_result)
        return AgentChatResponse(
            reply="",
            speak=False,
            outcome="success" if ok else ("blocked" if blocked else "failed"),
            earcon="success" if ok else "error",
            provider="fast-path",
            rounds=1,
            tool_calls=ctx.tool_trace,
            timing={"llmMs": 0, "toolMs": ctx.tool_ms, "totalMs": total_ms},
            usage=_empty_usage(),
        )
