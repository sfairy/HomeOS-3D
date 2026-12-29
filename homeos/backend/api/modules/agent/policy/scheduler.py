"""智能管家计划任务：一次性 / 周期（cron）执行工具动作。

对齐 Nest ``AgentSchedulerService``：

- 后台 10 秒 tick（通过 ``jobs`` 纳入作业监控）；
- ``ONCE`` 支持「延迟 N 分钟」或精确到点；``RECURRING`` 用 5 段 cron（按家庭时区），
  也接受 ``HH:MM`` 这种「每天这个点」的简写；
- 执行前校验前置条件（``entityId`` + ``expectedState``），已满足则跳过，避免重复下发；
- 动作统一走 ``HomeToolsService.execute``，即实体 ACL / 服务白名单 / 高危 denylist
  全部照常生效；任务只保存创建者快照，执行期还原身份
  （身份失效 / 权限被收回时按失败记录，不会静默提权）；
- 每次执行写一条 ``AgentTaskExecutionLog``，失败额外发一条通知。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, or_, select, update

from .notification_binding import NotificationBindingMixin
from .policy import actor_from_snapshot, actor_label, actor_snapshot, touch_editor
from .scheduler_action import run_action
from .scheduler_notify import (
    clean_reminder_body,
    format_condition_entity_name,
    format_condition_state_label,
    get_notification_i18n,
    is_beijing_quiet_hours,
    sanitize_notification_title,
)
from .scheduler_payload import apply_schedule, apply_task_fields
from .scheduler_result import task_result_ok
from .scheduler_schema import (
    ALLOWED_ACTION_TOOLS,
    DELAYED_REMINDER_LABEL_THRESHOLD_MS,
    LOG_RETENTION_DAYS,
    MAX_ACTIVE_SCHEDULED_TASKS,
    MAX_LOG_ROWS,
    MAX_NAME_CHARS,
    MAX_REMINDER_TTS_LENGTH,
    MAX_TASKS,
    MISSED_ONCE_DEVICE_THRESHOLD_MS,
    PRECISION_TIMER_WINDOW_MS,
    PRUNE_INTERVAL_SECONDS,
    STALE_RUNNING_RECOVERY_MS,
    TICK_SECONDS,
    json_dump,
    serialize_log,
    serialize_task,
)
from .scheduler_time import (
    cron_trigger,
    delay_minutes,
    next_cron_run,
    normalize_cron,
    now_naive,
    parse_iso,
    validate_recurring_interval,
)
from ..turn_budget import apply_device_allowlist
from ....platform.database.exec import run_db
from ....platform.database.json_field import read_json_object
from ....platform.database.models import (
    AgentScheduledTask,
    AgentTaskExecutionLog,
    SpeakerIntercomAudit,
    User,
)
from ....platform.runtime.background import spawn_background

logger = logging.getLogger("homeos.agent.scheduler")

#: 单条计划任务的执行上限（秒）。与聊天路径的工具超时保持一致：动作里可能调 HA，半开连接会把整轮 `tick()` 挂住，后面的任务全部顺延。
SCHEDULED_TASK_TIMEOUT_S = 30.0


def _task_result_ok(result: dict[str, Any]) -> bool:
    """计划任务的动作是否真的生效（判定口径见 ``scheduler_result``）。"""
    return task_result_ok(result)


class AgentSchedulerService(NotificationBindingMixin):
    """计划任务调度器（默认不启动后台循环，由装配层显式 ``start``）。"""

    def __init__(
        self,
        session_factory: Any = None,
        tools: Any = None,
        notification: Any = None,
        jobs: Any = None,
        timezone_provider: Any = None,
        agent_config: Any = None,
    ) -> None:
        self._session_factory = session_factory
        self._tools = tools
        self._notification = notification
        self._jobs = jobs
        self._timezone_provider = timezone_provider
        #: Agent 配置：执行前读取设备白名单，与对话链路同一份权限口径
        self._agent_config = agent_config
        self._task: asyncio.Task[None] | None = None
        self._stop_event: asyncio.Event | None = None
        self._running: set[str] = set()
        #: 上次清理执行日志的 monotonic 时间戳（0 = 还没清过，首轮就清）
        self._last_prune_at = 0.0
        #: 语音终端 / 语音网关 / HA 媒体音箱 / 区域服务（延迟绑定）
        self._voice_devices: Any = None
        self._voice_gateway: Any = None
        self._ha_media_announce: Any = None
        self._area_service: Any = None
        #: 60 秒精准定时器句柄（task_id -> TimerHandle）
        self._precision_timers: dict[str, asyncio.TimerHandle] = {}
        #: 到期任务的后台执行（精准定时器触发的任务）
        self._triggered_tasks: set[asyncio.Task[Any]] = set()

    # 装配
    def bind_tools(self, tools: Any) -> None:
        """延迟绑定工具服务（HomeToolsService 先于调度器构造，避免循环依赖）。"""
        self._tools = tools

    def bind_agent_config(self, agent_config: Any) -> None:
        """延迟绑定 Agent 配置：到期执行时据此叠加设备白名单。"""
        self._agent_config = agent_config

    def bind_voice_devices(self, service: Any = None) -> None:
        self._voice_devices = service

    def bind_voice_gateway(self, gateway: Any = None) -> None:
        self._voice_gateway = gateway

    def bind_ha_media_announce(self, service: Any = None) -> None:
        self._ha_media_announce = service

    def bind_area_service(self, service: Any = None) -> None:
        self._area_service = service

    async def _get_language(self) -> str:
        getter = getattr(self._agent_config, "get_language", None)
        if callable(getter):
            try:
                import inspect

                raw: Any = getter()
                if inspect.isawaitable(raw):
                    raw = await raw
                return str(raw or "zh-CN")
            except Exception:
                logger.debug("读取 Agent 语言失败，回退 zh-CN", exc_info=True)
        return "zh-CN"

    def _timezone(self) -> str:
        getter = self._timezone_provider
        if callable(getter):
            try:
                return str(getter() or "")
            except Exception as exc:
                logger.debug("读取家庭时区失败: %s", exc)
                return ""
        return ""

    # 生命周期
    async def start(self) -> None:
        if self._task is not None and not self._task.done():
            return
        self._stop_event = asyncio.Event()
        self._task = asyncio.create_task(self._loop(), name="agent-scheduler")

    async def stop(self) -> None:
        if self._stop_event is not None:
            self._stop_event.set()
        self._cancel_all_timers()
        task = self._task
        self._task = None
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):  # fmt: skip - 括号不能省，Cython 会把 PEP 758 形式误解析
                logger.debug("计划任务循环已退出", exc_info=True)
        for pending in list(self._triggered_tasks):
            pending.cancel()
        self._triggered_tasks.clear()

    def _cancel_all_timers(self) -> None:
        for handle in list(self._precision_timers.values()):
            handle.cancel()
        self._precision_timers.clear()

    def _cancel_precision_timer(self, task_id: str) -> None:
        handle = self._precision_timers.pop(str(task_id), None)
        if handle is not None:
            handle.cancel()

    def _arm_precision_timer(self, task_id: str, execute_at: datetime | None) -> None:
        """任务在 60 秒内到期时预武装一个精准定时器，避免 10 秒 tick 的抖动。"""
        self._cancel_precision_timer(task_id)
        if execute_at is None:
            return
        delay_s = (execute_at - now_naive()).total_seconds()
        if delay_s <= 0 or delay_s * 1000 > PRECISION_TIMER_WINDOW_MS:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        handle = loop.call_later(max(0.01, delay_s), self._on_precision_timer, task_id)
        self._precision_timers[str(task_id)] = handle

    def _on_precision_timer(self, task_id: str) -> None:
        self._precision_timers.pop(str(task_id), None)
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        pending = loop.create_task(self._run_precision_task(str(task_id)), name=f"agent-scheduler-{task_id}")
        self._triggered_tasks.add(pending)
        pending.add_done_callback(self._triggered_tasks.discard)

    async def _arm_upcoming_timers(self) -> None:
        """扫描 60 秒内将到期的启用任务并武装/清理精准定时器。"""
        if self._session_factory is None:
            return
        try:
            rows = await run_db(self._upcoming_tasks)
        except Exception as exc:
            logger.debug("扫描精准定时任务失败: %s", exc)
            return
        upcoming_ids: set[str] = set()
        for row in rows:
            task_id = str(row.get("id") or "")
            if not task_id:
                continue
            upcoming_ids.add(task_id)
            self._arm_precision_timer(task_id, row.get("nextRunAt"))
        for stale_id in list(self._precision_timers):
            if stale_id not in upcoming_ids:
                self._cancel_precision_timer(stale_id)

    def _upcoming_tasks(self) -> list[dict[str, Any]]:
        if self._session_factory is None:
            return []
        now = now_naive()
        horizon = now + timedelta(milliseconds=PRECISION_TIMER_WINDOW_MS)
        with self._session_factory() as session:
            rows = list(
                session.execute(
                    select(AgentScheduledTask).where(
                        AgentScheduledTask.enabled.is_(True),
                        AgentScheduledTask.next_run_at.is_not(None),
                        AgentScheduledTask.next_run_at > now,
                        AgentScheduledTask.next_run_at <= horizon,
                    )
                ).scalars()
            )
        return [{"id": row.id, "nextRunAt": row.next_run_at} for row in rows]

    async def _loop(self) -> None:
        # 启动时先把「遗留 RUNNING 租约恢复」与「已过期的一次性任务 / 缺失 nextRunAt 的周期任务」补齐
        try:
            await self.recover_stale_running_tasks()
        except Exception:
            logger.warning("计划任务遗留 RUNNING 恢复失败", exc_info=True)
        try:
            await self._recover_next_runs()
        except Exception:
            logger.warning("计划任务启动自检失败", exc_info=True)
        while True:
            stop_event = self._stop_event
            if stop_event is None:
                return
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.warning("计划任务 tick 失败", exc_info=True)
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=TICK_SECONDS)
            except TimeoutError:
                # 正常节拍：等满一个 tick 就进入下一轮扫描
                logger.debug("计划任务 tick 结束，进入下一轮")
                continue
            return

    # 查询
    def _load_tasks(self) -> list[AgentScheduledTask]:
        if self._session_factory is None:
            return []
        with self._session_factory() as session:
            return list(
                session.execute(select(AgentScheduledTask).order_by(AgentScheduledTask.created_at.desc())).scalars()
            )

    async def list_tasks(self) -> list[dict[str, Any]]:
        try:
            rows = await run_db(self._load_tasks)
        except Exception as exc:
            logger.warning("读取计划任务失败: %s", exc)
            return []
        return [serialize_task(row) for row in rows]

    async def list_logs(self, task_id: str = "", limit: int = 20) -> list[dict[str, Any]]:
        capped = max(1, min(MAX_LOG_ROWS, int(limit or 20)))
        try:
            rows = await run_db(self._load_logs, task_id, capped)
        except Exception as exc:
            logger.warning("读取任务执行日志失败: %s", exc)
            return []
        return [serialize_log(row) for row in rows]

    def _load_logs(self, task_id: str, limit: int) -> list[AgentTaskExecutionLog]:
        if self._session_factory is None:
            return []
        with self._session_factory() as session:
            query = select(AgentTaskExecutionLog)
            if task_id:
                query = query.where(AgentTaskExecutionLog.task_id == task_id)
            return list(session.execute(query.order_by(AgentTaskExecutionLog.started_at.desc()).limit(limit)).scalars())

    # 写入
    def _create_sync(self, payload: dict[str, Any], actor: Any) -> dict[str, Any]:
        if self._session_factory is None:
            return {"ok": False, "message": "数据库未就绪，无法创建计划任务"}
        action_tool = str(payload.get("actionTool") or "").strip()
        if not action_tool:
            return {"ok": False, "message": "缺少要执行的动作（actionTool）"}
        if action_tool not in ALLOWED_ACTION_TOOLS:
            return {"ok": False, "message": f"计划任务不支持动作: {action_tool}"}
        schedule_type = "RECURRING" if str(payload.get("scheduleType") or "").upper() == "RECURRING" else "ONCE"
        timezone_name = str(payload.get("timezone") or "").strip() or self._timezone()
        cron = ""
        run_at: datetime | None = None
        if schedule_type == "RECURRING":
            try:
                # 确保 runAt→cron 能读到家庭时区（normalize_cron 从 payload 取 timezone）
                cron = normalize_cron({**payload, "timezone": timezone_name})
                cron_trigger(cron, timezone_name)
            except Exception as exc:
                logger.info("周期任务表达式不合法: %s", exc)
                return {"ok": False, "message": str(exc)}
            # 最小间隔：`* * * * *` 语法合法但每分钟下发一次控制命令，属于误配置。
            interval_error = validate_recurring_interval(cron, timezone_name)
            if interval_error is not None:
                return {"ok": False, "message": interval_error}
            next_run = next_cron_run(cron, timezone_name, now_naive())
            if next_run is None:
                return {"ok": False, "message": "cron 表达式无法计算下次执行时间"}
        else:
            run_at = parse_iso(payload.get("runAt"))
            if run_at is None:
                delay = delay_minutes(payload.get("delayMinutes"))
                if delay is None:
                    logger.info("一次性任务缺少 runAt / delayMinutes: %r", payload.get("delayMinutes"))
                    return {"ok": False, "message": "一次性任务需要 runAt 或 delayMinutes"}
                run_at = now_naive() + timedelta(minutes=delay)
            next_run = run_at
        display_name = str(payload.get("name") or "").strip()[:MAX_NAME_CHARS] or action_tool
        actor_snap = actor_snapshot(actor)
        creator_key = str(actor_snap.get("userId") or actor_snap.get("username") or "")
        enabled = payload.get("enabled") is not False
        normalized_args = json.dumps(payload.get("actionArgs") or {}, ensure_ascii=False, sort_keys=True)
        with self._session_factory() as session:
            if enabled:
                active_count = len(
                    list(
                        session.execute(
                            select(AgentScheduledTask.id).where(AgentScheduledTask.enabled.is_(True))
                        ).scalars()
                    )
                )
                if active_count >= MAX_ACTIVE_SCHEDULED_TASKS:
                    return {
                        "ok": False,
                        "message": f"启用中的计划任务数量已达上限（{MAX_ACTIVE_SCHEDULED_TASKS} 条）",
                    }
            if schedule_type == "RECURRING":
                existing = list(
                    session.execute(
                        select(AgentScheduledTask).where(
                            AgentScheduledTask.enabled.is_(True),
                            AgentScheduledTask.schedule_type == "RECURRING",
                        )
                    ).scalars()
                )
                for item in existing:
                    item_actor = read_json_object(item.actor, {})
                    item_creator = str(item_actor.get("userId") or item_actor.get("username") or "")
                    item_args = json.dumps(read_json_object(item.action_args, {}), ensure_ascii=False, sort_keys=True)
                    if (
                        str(item.name or "").strip() == display_name
                        and item_creator == creator_key
                        and str(item.action_tool or "") == action_tool
                        and item_args == normalized_args
                        and str(item.cron or "").strip() == str(cron or "").strip()
                    ):
                        return {"ok": False, "message": f"已存在相同的周期任务「{display_name}」，无需重复创建"}
            count = len(list(session.execute(select(AgentScheduledTask.id)).scalars()))
            if count >= MAX_TASKS:
                return {"ok": False, "message": f"计划任务数量已达上限（{MAX_TASKS} 条）"}
            row = AgentScheduledTask(
                name=display_name,
                enabled=enabled,
                schedule_type=schedule_type,
                run_at=run_at,
                cron=cron,
                timezone=timezone_name,
                action_tool=action_tool,
                action_args=json_dump(payload.get("actionArgs")),
                precondition=json_dump(payload.get("precondition")),
                actor=json_dump(actor_snap),
                meta=json_dump(payload.get("meta") or {}),
                next_run_at=next_run if enabled else None,
            )
            session.add(row)
            session.commit()
            session.refresh(row)
            return {"ok": True, "task": serialize_task(row)}

    async def create_task(self, payload: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        try:
            result = await run_db(self._create_sync, payload, actor)
        except Exception as exc:
            logger.warning("创建计划任务失败: %s", exc)
            return {"ok": False, "message": f"创建计划任务失败: {exc}"}
        if result.get("ok"):
            await self._arm_upcoming_timers()
        return result

    def _update_sync(self, task_id: str, payload: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        if self._session_factory is None:
            return {"ok": False, "message": "数据库未就绪"}
        with self._session_factory() as session:
            row = session.execute(select(AgentScheduledTask).where(AgentScheduledTask.id == task_id)).scalars().first()
            if row is None:
                return {"ok": False, "message": "计划任务不存在"}
            fields_error = apply_task_fields(row, payload)
            if fields_error is not None:
                return fields_error
            timezone_name = str(payload.get("timezone") or row.timezone or "").strip() or self._timezone()
            row.timezone = timezone_name
            schedule_error = apply_schedule(row, payload, timezone_name)
            if schedule_error is not None:
                return schedule_error
            if "enabled" in payload:
                row.enabled = payload.get("enabled") is not False
                if not row.enabled:
                    row.next_run_at = None
                elif row.next_run_at is None:
                    row.next_run_at = self._compute_next(row, now_naive())
            touch_editor(row, actor)
            session.commit()
            session.refresh(row)
            return {"ok": True, "task": serialize_task(row)}

    async def update_task(self, task_id: str, payload: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        self._cancel_precision_timer(task_id)
        try:
            result = await run_db(self._update_sync, task_id, payload, actor)
        except Exception as exc:
            logger.warning("更新计划任务失败: %s", exc)
            return {"ok": False, "message": f"更新计划任务失败: {exc}"}
        if result.get("ok"):
            await self._arm_upcoming_timers()
        return result

    def _toggle_sync(self, task_id: str, enabled: bool | None, actor: Any = None) -> dict[str, Any]:
        if self._session_factory is None:
            return {"ok": False, "message": "数据库未就绪"}
        with self._session_factory() as session:
            row = session.execute(select(AgentScheduledTask).where(AgentScheduledTask.id == task_id)).scalars().first()
            if row is None:
                return {"ok": False, "message": "计划任务不存在"}
            row.enabled = (not bool(row.enabled)) if enabled is None else bool(enabled)
            if not row.enabled:
                row.next_run_at = None
            else:
                # 启用前再校验一次最小间隔：老任务可能是这条规则上线前建的（或由备份导入），只在创建时检查会让它们永久绕过限制、每分钟真的下发一次。
                if str(row.schedule_type or "").upper() == "RECURRING":
                    interval_error = validate_recurring_interval(
                        str(row.cron or ""), str(row.timezone or "") or self._timezone()
                    )
                    if interval_error is not None:
                        row.enabled = False
                        return {"ok": False, "message": interval_error}
                next_run = self._compute_next(row, now_naive())
                if next_run is None:
                    # 启用一个算不出下次触发的任务（cron 永不成立 / 一次性任务没有时间）只会得到一个永远不跑的「已启用」任务，这里直接拒绝并保持原状。
                    return {
                        "ok": False,
                        "message": "任务的下次执行时间无法计算（cron 表达式不成立或缺少 runAt），无法启用",
                    }
                row.next_run_at = next_run
            touch_editor(row, actor)
            session.commit()
            session.refresh(row)
            return {"ok": True, "task": serialize_task(row)}

    async def toggle_task(self, task_id: str, enabled: bool | None = None, actor: Any = None) -> dict[str, Any]:
        self._cancel_precision_timer(task_id)
        try:
            result = await run_db(self._toggle_sync, task_id, enabled, actor)
        except Exception as exc:
            logger.warning("切换计划任务状态失败: %s", exc)
            return {"ok": False, "message": f"切换计划任务状态失败: {exc}"}
        if result.get("ok"):
            await self._arm_upcoming_timers()
        return result

    def _delete_sync(self, task_id: str, actor: Any = None) -> dict[str, Any]:
        if self._session_factory is None:
            return {"ok": False, "message": "数据库未就绪"}
        with self._session_factory() as session:
            row = session.execute(select(AgentScheduledTask).where(AgentScheduledTask.id == task_id)).scalars().first()
            if row is None:
                return {"ok": False, "message": "计划任务不存在"}
            name = row.name
            session.delete(row)
            session.commit()
        # 记录已删，只能写日志留痕（表里不会再有这行）
        logger.info("删除计划任务 %s「%s」，操作者 %s", task_id, name, actor_label(actor))
        return {"ok": True}

    async def delete_task(self, task_id: str, actor: Any = None) -> dict[str, Any]:
        self._cancel_precision_timer(task_id)
        try:
            result = await run_db(self._delete_sync, task_id, actor)
        except Exception as exc:
            logger.warning("删除计划任务失败: %s", exc)
            return {"ok": False, "message": f"删除计划任务失败: {exc}"}
        if result.get("ok"):
            await self._arm_upcoming_timers()
        return result

    # 调度
    @staticmethod
    def _compute_next(row: AgentScheduledTask, after: datetime) -> datetime | None:
        if row.schedule_type == "RECURRING":
            return next_cron_run(row.cron or "", row.timezone or "", after)
        return row.run_at

    async def recover_stale_running_tasks(self) -> int:
        """清理超过 2 分钟仍处于 RUNNING 的遗留租约（进程崩溃 / 强杀后恢复）。"""
        if self._session_factory is None:
            return 0
        try:
            return await run_db(self._recover_stale_sync)
        except Exception as exc:
            logger.warning("恢复遗留 RUNNING 计划任务失败: %s", exc)
            return 0

    def _recover_stale_sync(self) -> int:
        if self._session_factory is None:
            return 0
        now = now_naive()
        cutoff = now - timedelta(milliseconds=STALE_RUNNING_RECOVERY_MS)
        with self._session_factory() as session:
            result = session.execute(
                update(AgentScheduledTask)
                .where(
                    AgentScheduledTask.running_since.is_not(None),
                    AgentScheduledTask.running_since < cutoff,
                )
                .values(running_since=None, updated_at=datetime.now(UTC))
            )
            session.commit()
            return int(result.rowcount or 0)

    async def _recover_next_runs(self) -> None:
        """启动自检：周期任务缺 nextRunAt 时补算；一次性任务保留原定时间（过期即立刻执行）。"""
        if self._session_factory is None:
            return
        await run_db(self._recover_sync)

    def _recover_sync(self) -> None:
        if self._session_factory is None:
            return
        now = now_naive()
        with self._session_factory() as session:
            rows = list(
                session.execute(select(AgentScheduledTask).where(AgentScheduledTask.enabled.is_(True))).scalars()
            )
            changed = False
            for row in rows:
                if row.next_run_at is not None:
                    continue
                nxt = self._compute_next(row, now)
                if nxt is not None:
                    row.next_run_at = nxt
                    changed = True
            if changed:
                session.commit()

    @staticmethod
    def _task_snapshot(row: AgentScheduledTask) -> dict[str, Any]:
        return {
            "id": row.id,
            "name": row.name,
            "scheduleType": row.schedule_type,
            "cron": row.cron,
            "timezone": row.timezone,
            "runAt": row.run_at,
            "nextRunAt": row.next_run_at,
            "scheduledAt": row.next_run_at or row.run_at,
            "actionTool": row.action_tool,
            "actionArgs": read_json_object(row.action_args, {}),
            "precondition": read_json_object(row.precondition, {}),
            "actor": read_json_object(row.actor, {}),
            "meta": read_json_object(getattr(row, "meta", None), {}),
        }

    async def tick(self) -> list[dict[str, Any]]:
        """执行所有到期任务；返回本轮执行结果（供测试与手动触发复用）。"""
        if self._session_factory is None:
            return []
        await self._maybe_prune_logs()
        try:
            await self.recover_stale_running_tasks()
        except Exception:
            logger.debug("tick 恢复遗留 RUNNING 失败", exc_info=True)
        try:
            await self._arm_upcoming_timers()
        except Exception:
            logger.debug("tick 武装精准定时器失败", exc_info=True)
        due = await run_db(self._due_tasks, now_naive())
        results: list[dict[str, Any]] = []
        batch: list[dict[str, Any]] = []
        for task in due:
            task_id = str(task.get("id") or "")
            if not task_id or task_id in self._running:
                continue
            self._running.add(task_id)
            try:
                results.append(
                    await asyncio.wait_for(
                        self._execute_task(task, batch=batch), timeout=SCHEDULED_TASK_TIMEOUT_S
                    )
                )
            except TimeoutError:
                logger.warning("计划任务执行超时（%ss），本轮跳过: %s", SCHEDULED_TASK_TIMEOUT_S, task_id)
                results.append({"taskId": task_id, "name": task.get("name"), "ok": False, "error": "timeout", "status": "failed"})
            except Exception as exc:  # 单条任务失败不能拖垮整轮调度
                logger.warning("计划任务执行失败: %s (%s)", task_id, exc)
                results.append({"taskId": task_id, "name": task.get("name"), "ok": False, "error": str(exc), "status": "failed"})
            finally:
                self._running.discard(task_id)
        if batch:
            # 同一轮 tick 触发多条任务时合并分发通知（同组任务报告合并成一条，对齐上游 dispatchBatchNotifications）。
            try:
                await self._dispatch_batch_notifications(batch)
            except Exception as exc:
                logger.warning("计划任务通知分发失败: %s", exc)
            for item in batch:
                await self._finalize_item(item)
        return results

    async def _run_precision_task(self, task_id: str) -> dict[str, Any] | None:
        if not task_id or task_id in self._running:
            return None
        self._running.add(task_id)
        try:
            task = await self._claim_task(task_id)
            if task is None:
                return None
            try:
                result = await asyncio.wait_for(self._execute_claimed(task), timeout=SCHEDULED_TASK_TIMEOUT_S)
            except TimeoutError:
                logger.warning("精准定时任务执行超时（%ss）: %s", SCHEDULED_TASK_TIMEOUT_S, task_id)
                return {"taskId": task_id, "name": task.get("name"), "status": "failed", "error": "timeout"}
            await self._arm_upcoming_timers()
            return result
        except Exception as exc:
            logger.warning("精准定时任务执行失败: %s (%s)", task_id, exc)
            return {"taskId": task_id, "name": task_id, "status": "failed", "error": str(exc)}
        finally:
            self._running.discard(task_id)

    def _claim_sync(self, task_id: str, now: datetime) -> dict[str, Any] | None:
        """原子领取到期任务（CAS）：仅当 enabled、到期且无有效 RUNNING 租约时写入 runningSince。"""
        if self._session_factory is None:
            return None
        stale_cutoff = now - timedelta(milliseconds=STALE_RUNNING_RECOVERY_MS)
        with self._session_factory() as session:
            claim = session.execute(
                update(AgentScheduledTask)
                .where(
                    AgentScheduledTask.id == task_id,
                    AgentScheduledTask.enabled.is_(True),
                    AgentScheduledTask.next_run_at.is_not(None),
                    AgentScheduledTask.next_run_at <= now,
                    or_(
                        AgentScheduledTask.running_since.is_(None),
                        AgentScheduledTask.running_since < stale_cutoff,
                    ),
                )
                .values(running_since=now, updated_at=datetime.now(UTC))
            )
            session.commit()
            if not claim.rowcount:
                return None
            row = session.execute(select(AgentScheduledTask).where(AgentScheduledTask.id == task_id)).scalars().first()
            if row is None:
                return None
            return self._task_snapshot(row)

    async def _claim_task(self, task_id: str) -> dict[str, Any] | None:
        try:
            return await run_db(self._claim_sync, task_id, now_naive())
        except Exception as exc:
            logger.warning("领取计划任务失败: %s", exc)
            return None

    def _release_claim_sync(self, task_id: str) -> None:
        if self._session_factory is None:
            return
        with self._session_factory() as session:
            session.execute(
                update(AgentScheduledTask)
                .where(AgentScheduledTask.id == task_id)
                .values(running_since=None)
            )
            session.commit()

    # 日志保留
    async def _maybe_prune_logs(self) -> None:
        """每小时最多清理一次过期执行日志（首轮启动即清）。"""
        now = time.monotonic()
        if self._last_prune_at and now - self._last_prune_at < PRUNE_INTERVAL_SECONDS:
            return
        self._last_prune_at = now
        cutoff = now_naive() - timedelta(days=LOG_RETENTION_DAYS)
        try:
            removed = await run_db(self._prune_logs_sync, cutoff)
        except Exception:
            logger.warning("清理计划任务执行日志失败", exc_info=True)
            return
        if removed:
            logger.info("已清理 %s 条过期计划任务执行日志（保留 %s 天）", removed, LOG_RETENTION_DAYS)

    def _prune_logs_sync(self, cutoff: datetime) -> int:
        if self._session_factory is None:
            return 0
        with self._session_factory() as session:
            result = session.execute(delete(AgentTaskExecutionLog).where(AgentTaskExecutionLog.started_at < cutoff))
            session.commit()
            return int(result.rowcount or 0)

    def _due_tasks(self, now: datetime) -> list[dict[str, Any]]:
        if self._session_factory is None:
            return []
        with self._session_factory() as session:
            rows = list(
                session.execute(select(AgentScheduledTask).where(AgentScheduledTask.enabled.is_(True))).scalars()
            )
        out: list[dict[str, Any]] = []
        for row in rows:
            if row.next_run_at is None:
                continue
            if row.next_run_at > now:
                continue
            out.append(
                {
                    "id": row.id,
                    "name": row.name,
                    "scheduleType": row.schedule_type,
                    "cron": row.cron,
                    "timezone": row.timezone,
                    "runAt": row.run_at,
                    "nextRunAt": row.next_run_at,
                    "scheduledAt": row.next_run_at or row.run_at,
                    "actionTool": row.action_tool,
                    "actionArgs": read_json_object(row.action_args, {}),
                    "precondition": read_json_object(row.precondition, {}),
                    "actor": read_json_object(row.actor, {}),
                    "meta": read_json_object(getattr(row, "meta", None), {}),
                }
            )
        return out

    async def _perform_action(
        self,
        task: dict[str, Any],
        actor: Any,
    ) -> tuple[str, str, dict[str, Any]]:
        """执行任务动作，返回 ``(outcome, message, result)``（不含落库 / 排程推进）。"""
        action_tool = str(task.get("actionTool") or "")
        raw_args = task.get("actionArgs")
        action_args = raw_args if isinstance(raw_args, dict) else {}
        outcome = "success"
        message = ""
        result: dict[str, Any] = {}
        try:
            unmet = await self._evaluate_precondition(task.get("precondition"))
            if unmet is not None:
                explanation = (
                    f"前置条件未满足：{unmet['friendlyName']} 当前为 {unmet['actualState']}，"
                    f"需为 {unmet['expectedState']}"
                )
                return "skipped_condition_unmet", explanation, {"conditionUnmet": unmet}

            scheduled_at = task.get("scheduledAt") or task.get("nextRunAt") or now_naive()
            executed_at = task.get("executedAt") or now_naive()
            if not isinstance(scheduled_at, datetime):
                scheduled_at = now_naive()
            if not isinstance(executed_at, datetime):
                executed_at = now_naive()
            delay_ms = max(0, int((executed_at - scheduled_at).total_seconds() * 1000))
            is_reminder = action_tool == "send_notification"
            is_intercom = action_tool == "announce_to_speakers"
            if (
                str(task.get("scheduleType") or "ONCE").upper() == "ONCE"
                and not is_reminder
                and not is_intercom
                and delay_ms > MISSED_ONCE_DEVICE_THRESHOLD_MS
            ):
                minutes = max(1, round(delay_ms / 60000))
                return (
                    "skipped_missed",
                    f"一次性设备动作已超过预定时间 {minutes} 分钟，出于安全考虑未补执行",
                    {"missedByMs": delay_ms, "missedMinutes": minutes},
                )

            if is_intercom or is_reminder:
                # 提醒与定时传话由调度器在通知阶段直接投递（不依赖创建者身份是否仍绑定）。
                return "success", "", {}

            if self._tools is None:
                return "failed", "工具服务未就绪", {}
            if actor is None:
                return "failed", "创建者身份已失效，无法执行控制类动作", {}
            raw = await run_action(self._tools, action_tool, action_args, actor)
            result = raw if isinstance(raw, dict) else {"raw": raw}
            outcome = "success" if _task_result_ok(result) else "failed"
            message = str(result.get("message") or result.get("error") or "")[:500]
        except Exception as exc:
            logger.warning("执行计划任务失败: %s", task.get("name"), exc_info=True)
            return "failed", f"执行异常: {exc}"[:500], {}
        return outcome, message, result

    async def _evaluate_precondition(self, raw: Any) -> dict[str, Any] | None:
        """校验前置条件：不满足返回详情（由报告通知说明原因），满足或无前置条件返回 None。"""
        data = raw if isinstance(raw, dict) else {}
        entity_id = str(data.get("entityId") or "").strip()
        expected = str(data.get("expectedState") or "").strip()
        if not entity_id or not expected or self._tools is None:
            return None
        try:
            current = await self._tools.execute("get_entity_state", {"entity_id": entity_id}, None)
        except Exception as exc:
            logger.debug("读取前置状态失败，按条件未满足处理: %s (%s)", entity_id, exc)
            current = {}
        payload = current if isinstance(current, dict) else {}
        state_raw = str(payload.get("state") or payload.get("value") or "unknown").strip()
        raw_attrs = payload.get("attributes")
        attrs: dict[str, Any] = raw_attrs if isinstance(raw_attrs, dict) else {}
        friendly = (
            payload.get("friendly_name")
            or payload.get("name")
            or attrs.get("friendly_name")
            or attrs.get("friendlyName")
        )
        if state_raw.strip().lower() == expected.strip().lower():
            return None
        return {
            "entityId": entity_id,
            "friendlyName": format_condition_entity_name(entity_id, friendly),
            "actualState": state_raw or "unknown",
            "expectedState": expected,
            "rawFriendlyName": str(friendly or ""),
        }

    async def _execute_task(
        self, task: dict[str, Any], *, batch: list[dict[str, Any]] | None = None
    ) -> dict[str, Any]:
        task_id = str(task.get("id") or "")
        claimed = await self._claim_task(task_id)
        if claimed is None:
            logger.info("计划任务 %s 已停用、已删除、已改期或正在执行，跳过本轮", task_id)
            return {
                "taskId": task_id,
                "name": task.get("name"),
                "status": "skipped",
                "message": "任务已停用、已删除、已改期或正在执行，跳过本次执行",
            }
        return await self._execute_claimed(claimed, batch=batch)

    async def _execute_claimed(
        self, task: dict[str, Any], *, batch: list[dict[str, Any]] | None = None
    ) -> dict[str, Any]:
        task_id = str(task.get("id") or "")
        started_at = now_naive()
        task = {**task, "executedAt": started_at}
        actor = actor_from_snapshot(task.get("actor"))
        actor = await apply_device_allowlist(self._agent_config, actor)
        outcome, message, result = await self._perform_action(task, actor)
        finished_at = now_naive()
        scheduled_at = task.get("scheduledAt")
        if not isinstance(scheduled_at, datetime):
            scheduled_at = task.get("nextRunAt") if isinstance(task.get("nextRunAt"), datetime) else started_at
        item: dict[str, Any] = {
            "task": task,
            "outcome": outcome,
            "message": message,
            "result": result if isinstance(result, dict) else {},
            "startedAt": started_at,
            "finishedAt": finished_at,
            "scheduledAt": scheduled_at,
            "notifiedUser": False,
        }
        if batch is not None:
            # 由 tick 汇总后统一分发与落库（同组通知才能合并）。
            batch.append(item)
        else:
            try:
                await self._dispatch_batch_notifications([item])
            except Exception as exc:
                logger.warning("计划任务通知分发失败: %s (%s)", task_id, exc)
            await self._finalize_item(item)
        return {
            "taskId": task_id,
            "name": task.get("name"),
            "status": outcome,
            "message": message,
        }

    async def _finalize_item(self, item: dict[str, Any]) -> None:
        task = item["task"]
        task_id = str(task.get("id") or "")
        try:
            await run_db(
                self._finish_sync,
                task_id,
                {
                    "started_at": item["startedAt"],
                    "finished_at": item["finishedAt"],
                    "scheduled_at": item.get("scheduledAt") or item["startedAt"],
                    "status": item["outcome"],
                    "message": item["message"],
                    "result": item.get("result") or {},
                },
            )
        except Exception as exc:
            logger.warning("记录任务执行结果失败（租约已推进，不会重跑）: %s", exc)
            await self._notify_failure(task, f"执行结果落库失败（不会自动重跑）: {exc}")

    async def _safe_notify(
        self,
        opts: dict[str, Any],
        body: str,
        *,
        level: str = "info",
        source: str = "agent-scheduler",
        entity_id: str | None = None,
    ) -> bool:
        if self._notification is None:
            return False
        clean_opts = {key: value for key, value in opts.items() if value is not None}
        try:
            await self._notification.notify(level, body, source, entity_id, clean_opts)
            return True
        except Exception:
            logger.debug("计划任务通知发送失败", exc_info=True)
            return False

    async def _dispatch_reminder(self, item: dict[str, Any], lang: str) -> None:
        task = item["task"]
        meta = task.get("meta") if isinstance(task.get("meta"), dict) else {}
        action_args = task.get("actionArgs") if isinstance(task.get("actionArgs"), dict) else {}
        i18n = get_notification_i18n(lang)
        from ..intercom_i18n import get_speaker_announce_i18n

        speaker_i18n = get_speaker_announce_i18n(lang)
        priority = "critical" if str(meta.get("priority") or "").lower() == "critical" else "normal"
        raw_message = clean_reminder_body(
            meta.get("message") or action_args.get("message") or meta.get("body") or task.get("name"),
            task.get("name"),
        )
        clean_name = sanitize_notification_title(task.get("name"))
        if not raw_message:
            raw_message = clean_name or "提醒"
        scheduled_at = item.get("scheduledAt") or item.get("startedAt") or now_naive()
        executed_at = item.get("startedAt") or now_naive()
        delay_ms = max(0, int((executed_at - scheduled_at).total_seconds() * 1000))
        delayed_prefix = ""
        if (
            str(task.get("scheduleType") or "ONCE").upper() == "ONCE"
            and delay_ms > DELAYED_REMINDER_LABEL_THRESHOLD_MS
        ):
            delayed_prefix = i18n["delayedPrefix"](max(1, round(delay_ms / 60000)))
        body = f"{delayed_prefix}{raw_message}"
        title = i18n["reminderTitle"]()
        idempotency_key = f"task_{task.get('id')}_{int(scheduled_at.timestamp() * 1000)}"
        actor = task.get("actor") if isinstance(task.get("actor"), dict) else {}
        creator_id = str(actor.get("userId") or "").strip()
        scope = str(meta.get("notifyScope") or "SELF").upper()
        opts: dict[str, Any] = {
            "title": title,
            "action": "reminder",
            "taskId": task.get("id"),
            "sound": "alarm_critical.caf" if priority == "critical" else "default",
            "priority": priority,
            "idempotencyKey": idempotency_key,
            "excludeChannel": meta.get("excludeChannel"),
            "excludeChatId": meta.get("excludeChatId"),
        }
        if scope != "ALL" and creator_id:
            opts["targetUserIds"] = [creator_id]
        if priority == "critical" or action_args.get("bypass_dnd") is True:
            opts["bypassDnd"] = True
        fallback_opts = dict(opts)

        origin_voice_device_id = str(meta.get("originVoiceDeviceId") or "").strip()
        if scope != "ALL" and origin_voice_device_id and self._voice_devices is not None:
            try:
                grant = await asyncio.to_thread(
                    self._voice_devices.find_active_grant_by_voice_device_id,
                    origin_voice_device_id,
                )
            except Exception:
                grant = None
            if isinstance(grant, dict):
                member_ids = [str(mid) for mid in (grant.get("notifyMemberIds") or []) if str(mid).strip()]
                if member_ids:
                    creator_device_count = (
                        self._notification.push_device_count([creator_id])
                        if self._notification is not None and creator_id
                        else -1
                    )
                    if creator_device_count == 0 or bool(grant.get("isSharedDevice")):
                        fallback_opts = dict(opts)
                        fallback_opts["targetUserIds"] = member_ids

        async def send_phone_alert() -> None:
            level = "danger" if priority == "critical" else "info"
            ok = await self._safe_notify(fallback_opts, body, level=level)
            if ok:
                item["notifiedUser"] = True

        target_speaker_id = (
            str(meta.get("targetVoiceDeviceId") or "").strip() or origin_voice_device_id
        )
        should_speak = bool(meta.get("speakOnTrigger") and target_speaker_id)
        if not should_speak:
            await send_phone_alert()
            return

        speaker_text = f"{delayed_prefix}{raw_message}"[:MAX_REMINDER_TTS_LENGTH]
        gateway_active = None
        if self._voice_gateway is not None:
            try:
                gateway_active = self._voice_gateway.active()
            except Exception:
                gateway_active = None

        if priority == "critical":
            # 最高优先级提醒：除音箱播报外，同步推送手机告警，避免音箱离线漏掉。
            await send_phone_alert()
        if gateway_active is None or self._voice_gateway is None:
            if priority != "critical":
                await send_phone_alert()
            return

        def on_result(outcome: Any) -> None:
            if priority == "critical":
                return
            data = outcome if isinstance(outcome, dict) else {}
            delivered = {str(x) for x in (data.get("delivered") or [])}
            if target_speaker_id not in delivered:
                spawn_background(
                    self._safe_notify(fallback_opts, body, level="info")
                )

        payload = {
            "gatewayId": (
                gateway_active.id
                if hasattr(gateway_active, "id")
                else gateway_active.get("id")
                if isinstance(gateway_active, dict)
                else gateway_active
            ),
            "purpose": "reminder",
            "targetDeviceIds": [target_speaker_id],
            "text": speaker_text,
            "prefix": speaker_i18n.reminder_prefix,
            "earcon": "alert" if priority == "critical" else "reminder",
            "priority": priority,
            "expectReply": False,
            "lang": speaker_i18n.wire_lang,
            "ttlMs": 45_000,
            "finalTimeoutMs": 40_000,
        }
        enqueued = self._voice_gateway.enqueue_announce(payload, on_result)
        queued = bool(enqueued.get("queued")) if isinstance(enqueued, dict) else bool(enqueued)
        if not queued:
            if priority != "critical":
                await send_phone_alert()

    async def _dispatch_intercom(self, item: dict[str, Any], lang: str) -> None:
        task = item["task"]
        meta = task.get("meta") if isinstance(task.get("meta"), dict) else {}
        action_args = task.get("actionArgs") if isinstance(task.get("actionArgs"), dict) else {}
        raw_scope = str(meta.get("intercomScope") or action_args.get("target_scope") or "others").strip().lower()
        scope = raw_scope if raw_scope in ("room", "member", "all", "others") else "others"
        voice_scope = "others" if scope == "all" else scope
        room = meta.get("intercomRoom") or action_args.get("target_room")
        member = meta.get("intercomMember") or action_args.get("target_member")
        raw_message = str(meta.get("message") or action_args.get("message") or task.get("name") or "").strip()
        if not raw_message:
            return
        scheduled_at = item.get("scheduledAt") or item.get("startedAt") or now_naive()
        executed_at = item.get("startedAt") or now_naive()
        actor = task.get("actor") if isinstance(task.get("actor"), dict) else {}
        origin_member_id = str(actor.get("userId") or "").strip() or None
        origin_voice_device_id = str(meta.get("originVoiceDeviceId") or "").strip() or None
        origin_channel = str(meta.get("originChannel") or "schedule")
        target_scope = raw_scope if raw_scope in ("room", "member", "all") else "others"

        areas = await self._load_area_list()
        area_names = {a["area_id"]: a["name"] for a in areas}
        origin_area_id: str | None = None
        origin_label: str | None = None
        if origin_voice_device_id and self._voice_devices is not None:
            try:
                grant = None
                if meta.get("originVoiceGrantId"):
                    grant = await asyncio.to_thread(
                        self._voice_devices.find_active_grant_by_id, str(meta.get("originVoiceGrantId"))
                    )
                if grant is None:
                    grant = await asyncio.to_thread(
                        self._voice_devices.find_active_grant_by_voice_device_id, origin_voice_device_id
                    )
                if isinstance(grant, dict):
                    origin_area_id = str(grant.get("areaId") or "").strip() or None
                    if origin_area_id and origin_area_id in area_names:
                        origin_label = area_names[origin_area_id]
                    elif grant.get("roomLabel"):
                        origin_label = str(grant.get("roomLabel"))
            except Exception:
                logger.debug("读取传话来源音箱信息失败", exc_info=True)
        if not origin_label and origin_member_id and self._session_factory is not None:
            def _load_actor_name() -> str | None:
                with self._session_factory() as session:
                    user = session.get(User, origin_member_id)
                    if user is None:
                        return None
                    return (
                        str(getattr(user, "display_name", None) or getattr(user, "username", None) or "").strip()
                        or None
                    )

            try:
                origin_label = await run_db(_load_actor_name)
            except Exception:
                origin_label = None

        voice_targets: list[dict[str, Any]] = []
        if self._voice_devices is not None:
            try:
                resolution = await asyncio.to_thread(
                    self._voice_devices.resolve_announce_targets,
                    {
                        "originVoiceDeviceId": origin_voice_device_id,
                        "targetScope": voice_scope,
                        "targetRoom": room,
                        "targetMember": member,
                        "originAreaId": origin_area_id,
                        "areas": areas,
                    },
                )
                if isinstance(resolution, dict) and resolution.get("status") == "ok":
                    voice_targets = list(resolution.get("targets") or [])
            except Exception as exc:
                logger.warning("解析定时传话语音目标失败: %s", exc)

        ha_targets: list[dict[str, Any]] = []
        if self._ha_media_announce is not None:
            try:
                ha_targets = list(
                    await self._ha_media_announce.resolve_targets(
                        {
                            "targetScope": scope,
                            "targetRoom": room,
                            "originAreaId": origin_area_id,
                            "originRoomName": origin_label,
                            "areas": areas,
                        }
                    )
                    or []
                )
            except Exception as exc:
                logger.warning("解析定时传话 HA 音箱目标失败: %s", exc)

        target_summary = room or member or scope
        if not voice_targets and not ha_targets:
            logger.info("定时传话未找到目标音箱: scope=%s room=%s member=%s", scope, room, member)
            return

        if scope != "member" and is_beijing_quiet_hours(executed_at):
            voice_targets = [t for t in voice_targets if not t.get("quietHoursMuted")]
            ha_targets = [t for t in ha_targets if not t.get("quietHoursMuted")]
            if not voice_targets and not ha_targets:
                logger.warning("定时跨房传话 task=#%s 因夜间免打扰过滤跳过播报", task.get("id"))
                return

        from ..intercom_i18n import get_speaker_announce_i18n

        speaker_i18n = get_speaker_announce_i18n(lang)
        prefix = speaker_i18n.intercom_prefix(origin_label)
        speaker_text = raw_message[:80]
        target_ids = [str(t.get("voiceDeviceId") or "") for t in voice_targets]
        all_resolved_ids = target_ids + [str(t.get("entityId") or "") for t in ha_targets]
        target_by_id = {str(t.get("voiceDeviceId") or ""): t for t in voice_targets}

        async def write_audit(outcome: str) -> None:
            await self._write_intercom_audit(
                origin_voice_device_id=origin_voice_device_id,
                origin_member_id=origin_member_id,
                origin_channel=origin_channel,
                target_scope=target_scope,
                target_summary=target_summary,
                resolved_device_ids=all_resolved_ids,
                outcome=outcome,
                message=raw_message,
            )

        def fallback_non_shared(failed_ids: list[str]) -> None:
            for device_id in failed_ids:
                target = target_by_id.get(device_id)
                if not target or target.get("isSharedDevice"):
                    continue
                member_id = str(target.get("memberId") or "").strip()
                if not member_id:
                    continue
                opts = {
                    "title": prefix,
                    "targetUserIds": [member_id],
                    "action": "notify",
                    "priority": "normal",
                    "idempotencyKey": (
                        f"sched_intercom_{task.get('id')}_{device_id}_"
                        f"{int(scheduled_at.timestamp() * 1000)}"
                    ),
                }
                spawn_background(self._safe_notify(opts, speaker_text, source="agent-intercom"))

        if ha_targets and self._ha_media_announce is not None:
            async def broadcast_ha() -> None:
                try:
                    res = await self._ha_media_announce.broadcast(
                        {"targets": ha_targets, "text": speaker_text, "prefix": prefix}
                    )
                    delivered = list(res.get("delivered") or [])
                    offline = list(res.get("offline") or [])
                    failed = list(res.get("failed") or [])
                    if delivered and not offline and not failed:
                        audit_outcome = "delivered"
                    elif delivered:
                        audit_outcome = "partial"
                    elif offline and not failed:
                        audit_outcome = "offline"
                    else:
                        audit_outcome = "failed"
                    if not voice_targets:
                        await write_audit(audit_outcome)
                except Exception as exc:
                    logger.warning("定时传话 HA 广播失败: %s", exc)
                    if not voice_targets:
                        await write_audit("failed")

            spawn_background(broadcast_ha())

        if voice_targets:
            gateway_active = None
            if self._voice_gateway is not None:
                try:
                    gateway_active = self._voice_gateway.active()
                except Exception:
                    gateway_active = None
            if gateway_active is not None and self._voice_gateway is not None:
                def on_result(outcome: Any) -> None:
                    data = outcome if isinstance(outcome, dict) else {}
                    delivered = {str(x) for x in (data.get("delivered") or [])}
                    missing = [device_id for device_id in target_ids if device_id not in delivered]
                    if missing:
                        fallback_non_shared(missing)
                    offline = [device_id for device_id in target_ids if device_id in {str(x) for x in (data.get("offline") or [])}]
                    busy = [device_id for device_id in target_ids if device_id in {str(x) for x in (data.get("busy") or [])}]
                    if delivered and not missing:
                        audit_outcome = "delivered"
                    elif delivered:
                        audit_outcome = "partial"
                    elif offline:
                        audit_outcome = "offline"
                    elif busy:
                        audit_outcome = "busy"
                    else:
                        audit_outcome = "failed"
                    spawn_background(write_audit(audit_outcome))

                payload = {
                    "gatewayId": (
                        gateway_active.id
                        if hasattr(gateway_active, "id")
                        else gateway_active.get("id")
                        if isinstance(gateway_active, dict)
                        else gateway_active
                    ),
                    "purpose": "intercom",
                    "targetDeviceIds": target_ids,
                    "text": speaker_text,
                    "prefix": prefix,
                    "earcon": "intercom",
                    "priority": "normal",
                    "expectReply": False,
                    "lang": speaker_i18n.wire_lang,
                    "ttlMs": 30_000,
                }
                enqueued = self._voice_gateway.enqueue_announce(payload, on_result)
                queued = bool(enqueued.get("queued")) if isinstance(enqueued, dict) else bool(enqueued)
                if not queued:
                    reason = str(enqueued.get("reason") or "") if isinstance(enqueued, dict) else ""
                    fallback_non_shared(target_ids)
                    spawn_background(
                        write_audit("offline" if "offline" in reason else "failed")
                    )
            else:
                fallback_non_shared(target_ids)
                spawn_background(write_audit("offline"))
        item["notifiedUser"] = True

    async def _write_intercom_audit(
        self,
        *,
        origin_voice_device_id: str | None,
        origin_member_id: str | None,
        origin_channel: str,
        target_scope: str,
        target_summary: str | None,
        resolved_device_ids: list[str] | None,
        outcome: str,
        message: str,
    ) -> None:
        if self._session_factory is None:
            return

        def _write() -> None:
            with self._session_factory() as session:
                session.add(
                    SpeakerIntercomAudit(
                        origin_voice_device_id=origin_voice_device_id,
                        origin_member_id=origin_member_id,
                        origin_channel=origin_channel,
                        target_scope=target_scope,
                        target_summary=target_summary,
                        resolved_device_ids=(
                            json.dumps(resolved_device_ids, ensure_ascii=False)
                            if resolved_device_ids
                            else None
                        ),
                        outcome=outcome,
                        text_digest=f"{message[:16]}#{hashlib.sha256(message.encode('utf-8')).hexdigest()[:12]}",
                    )
                )
                session.commit()

        try:
            await run_db(_write)
        except Exception as exc:
            logger.warning("写入定时传话审计失败: %s", exc)

    async def _load_area_list(self) -> list[dict[str, str]]:
        if self._area_service is None:
            return []
        try:
            rows = await self._area_service.find_all()
        except Exception:
            return []
        out: list[dict[str, str]] = []
        for row in rows or []:
            if isinstance(row, dict):
                area_id = str(row.get("id") or row.get("area_id") or "").strip()
                name = str(row.get("name") or "").strip()
            else:
                area_id = str(getattr(row, "id", None) or getattr(row, "area_id", None) or "").strip()
                name = str(getattr(row, "name", None) or "").strip()
            if area_id and name:
                out.append({"area_id": area_id, "name": name})
        return out

    async def _dispatch_batch_notifications(self, items: list[dict[str, Any]]) -> None:
        if not items:
            return
        lang = await self._get_language()
        i18n = get_notification_i18n(lang)
        groups: dict[tuple[Any, ...], list[dict[str, Any]]] = {}
        for item in items:
            task = item["task"]
            meta = task.get("meta") if isinstance(task.get("meta"), dict) else {}
            outcome = str(item.get("outcome") or "")
            action_tool = str(task.get("actionTool") or "")
            if action_tool == "announce_to_speakers":
                if outcome != "success":
                    continue
                try:
                    await self._dispatch_intercom(item, lang)
                except Exception as exc:
                    logger.error("定时传话通知分发失败: %s", exc)
                    item["notifiedUser"] = False
                continue
            if action_tool == "send_notification":
                if outcome != "success":
                    continue
                try:
                    await self._dispatch_reminder(item, lang)
                except Exception as exc:
                    logger.error("定时提醒通知分发失败: %s", exc)
                    item["notifiedUser"] = False
                continue
            is_unmet_or_failed = outcome in ("skipped_condition_unmet", "failed", "skipped_missed")
            if not is_unmet_or_failed and meta.get("notifyOnComplete") is not True:
                continue
            actor = task.get("actor") if isinstance(task.get("actor"), dict) else {}
            creator_id = str(actor.get("userId") or actor.get("user_id") or "").strip()
            scope = str(meta.get("notifyScope") or "SELF").upper()
            priority = "critical" if str(meta.get("priority") or "").lower() == "critical" else "normal"
            precondition = task.get("precondition") if isinstance(task.get("precondition"), dict) else {}
            key = (
                creator_id,
                scope,
                outcome,
                json.dumps(precondition, ensure_ascii=False, sort_keys=True),
                str(meta.get("message") or ""),
                priority,
                str(meta.get("excludeChannel") or ""),
            )
            groups.setdefault(key, []).append(item)

        for group_items in groups.values():
            first = group_items[0]
            task = first["task"]
            meta = task.get("meta") if isinstance(task.get("meta"), dict) else {}
            action_args = task.get("actionArgs") if isinstance(task.get("actionArgs"), dict) else {}
            outcome = str(first.get("outcome") or "success")
            titles = [
                str(it["task"].get("name") or it["task"].get("actionTool") or "计划任务")
                for it in group_items
            ]
            scheduled_at = first.get("scheduledAt") or first.get("startedAt") or now_naive()
            executed_at = first.get("startedAt") or scheduled_at
            if not isinstance(scheduled_at, datetime):
                scheduled_at = now_naive()
            if not isinstance(executed_at, datetime):
                executed_at = scheduled_at
            delay_ms = max(0, int((executed_at - scheduled_at).total_seconds() * 1000))
            raw_result = first.get("result")
            result: dict[str, Any] = raw_result if isinstance(raw_result, dict) else {}
            explanation = str(first.get("message") or "")
            if outcome == "success":
                title = i18n["taskSuccessTitle"]()
                body = str(meta.get("message") or "").strip() or i18n["taskSuccessBody"](titles)
            elif outcome == "failed":
                title = i18n["taskFailedTitle"]()
                body = i18n["taskFailedBody"](titles, explanation)
            elif outcome == "skipped_condition_unmet":
                title = i18n["taskSkippedTitle"]()
                raw_unmet = result.get("conditionUnmet")
                unmet: dict[str, Any] = raw_unmet if isinstance(raw_unmet, dict) else {}
                if unmet:
                    sensor = str(unmet.get("friendlyName") or format_condition_entity_name(unmet.get("entityId")))
                    entity_id = str(unmet.get("entityId") or "")
                    raw_friendly = str(unmet.get("rawFriendlyName") or sensor)
                    actual_label = format_condition_state_label(
                        entity_id, raw_friendly, unmet.get("actualState") or "unknown", lang
                    )
                    expected_label = format_condition_state_label(
                        entity_id, raw_friendly, unmet.get("expectedState") or "", lang
                    )
                    body = i18n["conditionUnmetBody"](sensor, actual_label, expected_label, titles)
                else:
                    body = explanation
            elif outcome == "skipped_missed":
                title = i18n["taskSkippedTitle"]()
                minutes = result.get("missedMinutes")
                if not isinstance(minutes, (int, float)) or isinstance(minutes, bool):
                    minutes = max(1, round(delay_ms / 60000))
                body = i18n["taskMissedBody"](titles, max(1, int(minutes)))
            else:
                title = i18n["taskSkippedTitle"]()
                body = explanation

            actor = task.get("actor") if isinstance(task.get("actor"), dict) else {}
            creator_id = str(actor.get("userId") or actor.get("user_id") or "").strip()
            scope = str(meta.get("notifyScope") or "SELF").upper()
            priority = "critical" if str(meta.get("priority") or "").lower() == "critical" else "normal"
            opts: dict[str, Any] = {
                "title": title,
                "action": "task_report",
                "priority": priority,
                "taskId": task.get("id"),
                "idempotencyKey": f"task_{task.get('id')}_{int(scheduled_at.timestamp() * 1000)}",
                "excludeChannel": meta.get("excludeChannel"),
                "excludeChatId": meta.get("excludeChatId"),
            }
            if scope != "ALL" and creator_id:
                opts["targetUserIds"] = [creator_id]
            level = "warning" if outcome == "failed" else "info"
            if priority == "critical":
                opts["priority"] = "critical"
                opts["bypassDnd"] = True
                level = "danger"
            entity_id = None
            if len(group_items) == 1:
                entity_id = (
                    str(action_args.get("entity_id") or action_args.get("entityId") or "").strip() or None
                )
            ok = await self._safe_notify(opts, body, level=level, entity_id=entity_id)
            if ok:
                for item in group_items:
                    item["notifiedUser"] = True

    async def run_task_now(self, task_id: str, actor: Any = None) -> dict[str, Any]:
        """手动执行一次任务（不改排程）。

        用于「设置 → 计划任务 → 执行一次」验证动作是否可用：与到点执行走同一套
        权限 / 服务白名单 / 高危拦截，并以**操作者**身份执行（比创建者更严），
        执行结果照常写执行日志，但不推进 next_run_at，也不影响一次性任务的启用状态。
        """
        task = await run_db(self._load_task_payload, task_id)
        if task is None:
            return {"ok": False, "message": "计划任务不存在"}
        # 与 tick 共用 ``_running``：手动「执行一次」和到点执行撞在一起时，把同一条任务的设备动作连发两遍（门锁/阀门/场景都是不可幂等的）。
        if task_id in self._running:
            return {"ok": False, "message": "任务正在执行中，请稍后再试"}
        self._running.add(task_id)
        try:
            run_actor = actor if actor is not None else actor_from_snapshot(task.get("actor"))
            run_actor = await apply_device_allowlist(self._agent_config, run_actor)
            started_at = now_naive()
            task = {**task, "executedAt": started_at}
            outcome, message, result = await self._perform_action(task, run_actor)
            finished_at = now_naive()
        finally:
            self._running.discard(task_id)
        try:
            await run_db(
                self._record_manual_sync,
                task_id,
                {
                    "started_at": started_at,
                    "finished_at": finished_at,
                    "status": outcome,
                    "message": message,
                    "result": result,
                },
            )
        except Exception as exc:
            logger.warning("记录手动执行结果失败: %s", exc)
        if outcome == "failed":
            await self._notify_failure(task, message)
        return {"ok": outcome == "success", "status": outcome, "message": message, "result": result}

    def _load_task_payload(self, task_id: str) -> dict[str, Any] | None:
        """读取单条任务的可执行快照（与 ``_due_tasks`` 同形状）。"""
        if self._session_factory is None:
            return None
        with self._session_factory() as session:
            row = session.execute(select(AgentScheduledTask).where(AgentScheduledTask.id == task_id)).scalars().first()
            if row is None:
                return None
            return {
                "id": row.id,
                "name": row.name,
                "scheduleType": row.schedule_type,
                "cron": row.cron,
                "timezone": row.timezone,
                "runAt": row.run_at,
                "nextRunAt": row.next_run_at,
                "scheduledAt": row.next_run_at or row.run_at,
                "actionTool": row.action_tool,
                "actionArgs": read_json_object(row.action_args, {}),
                "precondition": read_json_object(row.precondition, {}),
                "actor": read_json_object(row.actor, {}),
                "meta": read_json_object(getattr(row, "meta", None), {}),
            }

    def _record_manual_sync(self, task_id: str, info: dict[str, Any]) -> None:
        """手动执行的落库：只更新 last_* 与日志，**不动** next_run_at / enabled。"""
        if self._session_factory is None:
            return
        with self._session_factory() as session:
            row = session.execute(select(AgentScheduledTask).where(AgentScheduledTask.id == task_id)).scalars().first()
            if row is None:
                return
            row.last_run_at = info["finished_at"]
            row.last_status = info["status"]
            row.last_error = info["message"] if info["status"] == "failed" else ""
            row.run_count = int(row.run_count or 0) + 1
            row.updated_at = datetime.now(UTC)
            session.add(
                AgentTaskExecutionLog(
                    task_id=task_id,
                    started_at=info["started_at"],
                    finished_at=info["finished_at"],
                    status=info["status"],
                    message=f"手动执行：{info['message']}" if info["message"] else "手动执行",
                    result=json_dump(info["result"]),
                )
            )
            session.commit()

    def _finish_sync(self, task_id: str, info: dict[str, Any]) -> None:
        if self._session_factory is None:
            return
        with self._session_factory() as session:
            row = session.execute(select(AgentScheduledTask).where(AgentScheduledTask.id == task_id)).scalars().first()
            if row is None:
                return
            row.running_since = None
            row.last_run_at = info["finished_at"]
            row.last_status = info["status"]
            row.last_error = info["message"] if info["status"] == "failed" else ""
            row.run_count = int(row.run_count or 0) + 1
            if not bool(row.enabled):
                row.next_run_at = None
            elif row.schedule_type == "RECURRING":
                scheduled_at = info.get("scheduled_at")
                base = max(scheduled_at, info["finished_at"]) if isinstance(scheduled_at, datetime) else info["finished_at"]
                next_run = next_cron_run(row.cron or "", row.timezone or "", base)
                if next_run is None:
                    logger.warning("周期任务 %s 的 cron 无法计算下次执行时间: %r", task_id, row.cron)
                    row.enabled = False
                    row.next_run_at = None
                else:
                    row.next_run_at = next_run
            else:
                row.enabled = False
                row.next_run_at = None
            session.add(
                AgentTaskExecutionLog(
                    task_id=task_id,
                    started_at=info["started_at"],
                    finished_at=info["finished_at"],
                    status=info["status"],
                    message=info["message"],
                    result=json_dump(info["result"]),
                )
            )
            row.updated_at = datetime.now(UTC)
            session.commit()

    async def _notify_failure(self, task: dict[str, Any], message: str) -> None:
        if self._notification is None:
            return
        name = str(task.get("name") or task.get("id") or "计划任务")
        try:
            await self._notification.notify(
                "warning", f"计划任务「{name}」执行失败：{message or '未知原因'}", "agent-scheduler"
            )
        except Exception:
            logger.debug("计划任务失败通知发送失败", exc_info=True)

    def run_due_soon(self) -> None:
        """手动触发一轮 tick（API / 工具用，不阻塞调用方）。"""
        spawn_background(self.tick())


__all__ = [
    "MAX_TASKS",
    "TICK_SECONDS",
    "AgentSchedulerService",
    "serialize_log",
    "serialize_task",
]
