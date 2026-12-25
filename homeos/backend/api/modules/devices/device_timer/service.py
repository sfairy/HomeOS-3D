from __future__ import annotations

import asyncio
import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, select

from shared_py.runtime.clock import naive_utc, naive_utc_now

from ..commands.outcome import ControlOutcome, outcome_from_tool_result
from ....platform.database.models import DeviceTimer, User
from ....platform.security.auth_context import resolve_restrictions
from ....platform.security.entity_access import is_entity_allowed

logger = logging.getLogger("homeos.device_timer")

#: 单次倒计时上限（24 小时）：更长的需求应交给家庭模式 / HA 自动化。
MAX_SECONDS = 24 * 3600

#: 允许定时的服务：**成对的开/关**，且都是幂等的状态切换。锁/开锁、排风、布防这类动作一律不收 —— 它们要么是一次性副作用，要么必须有人确认。
ALLOWED_SERVICES: dict[str, frozenset[str]] = {
    "light": frozenset({"turn_off", "turn_on"}),
    "switch": frozenset({"turn_off", "turn_on"}),
    "fan": frozenset({"turn_off", "turn_on"}),
    "climate": frozenset({"turn_off", "turn_on"}),
    "media_player": frozenset({"turn_off", "turn_on", "media_pause", "media_play"}),
    "humidifier": frozenset({"turn_off", "turn_on"}),
    "cover": frozenset({"close_cover", "open_cover"}),
    "valve": frozenset({"close_valve", "open_valve"}),
    "water_heater": frozenset({"turn_off", "turn_on"}),
}

#: 「到点关闭」类服务（前端默认预设用）。
CLOSING_SERVICES: dict[str, str] = {
    "light": "turn_off",
    "switch": "turn_off",
    "fan": "turn_off",
    "climate": "turn_off",
    "media_player": "turn_off",
    "humidifier": "turn_off",
    "cover": "close_cover",
    "valve": "close_valve",
    "water_heater": "turn_off",
}

#: 「到点开启」类服务。
OPENING_SERVICES: dict[str, str] = {
    "light": "turn_on",
    "switch": "turn_on",
    "fan": "turn_on",
    "climate": "turn_on",
    "media_player": "turn_on",
    "humidifier": "turn_on",
    "cover": "open_cover",
    "valve": "open_valve",
    "water_heater": "turn_on",
}


def resolve_service(entity_id: str, action: str | None) -> str:
    """``action="on"|"off"`` → 该域对应的服务名；``None`` 时用关闭类。"""
    domain = str(entity_id or "").split(".", 1)[0]
    table = OPENING_SERVICES if action == "on" else CLOSING_SERVICES
    return table.get(domain) or CLOSING_SERVICES.get(domain) or "turn_off"


def iso_utc(moment: datetime) -> str:
    aware = moment.replace(tzinfo=UTC) if moment.tzinfo is None else moment.astimezone(UTC)
    return aware.strftime("%Y-%m-%dT%H:%M:%S.") + f"{aware.microsecond // 1000:03d}Z"


def validate_timer_request(entity_id: str, service: str, seconds: Any) -> tuple[str, str, int]:
    """校验并归一化一条倒计时请求；返回 ``(domain, service, seconds)``。"""
    entity = str(entity_id or "").strip()
    if "." not in entity:
        raise ValueError("entity_id 无效")
    domain = entity.split(".", 1)[0]
    allowed = ALLOWED_SERVICES.get(domain)
    if allowed is None:
        raise ValueError(f"不支持为 {domain} 域设置倒计时")
    name = str(service or "turn_off").strip() or "turn_off"
    if name not in allowed:
        raise ValueError(f"{domain} 域不支持倒计时服务 {name}")
    try:
        value = int(float(seconds))
    except (TypeError, ValueError):  # fmt: skip
        raise ValueError("倒计时秒数无效") from None
    if value <= 0:
        raise ValueError("倒计时秒数须大于 0")
    return domain, name, min(MAX_SECONDS, value)


MAX_FIRE_ATTEMPTS = 5
RETRY_DELAY_SECONDS = 30.0


class DeviceTimerService:
    """倒计时的增删查与到点执行（单进程内调度，数据库是唯一真源）。"""

    def __init__(
        self,
        *,
        database: Any,
        command_proxy: Any,
        notification: Any = None,
        event_bus: Any = None,
    ) -> None:
        self._database = database
        self._proxy = command_proxy
        self._notification = notification
        self._bus = event_bus
        #: 按 ``timer_id`` 索引：同一实体可能有多个 service 的行，用 entity 做键会互相覆盖。
        self._tasks: dict[str, asyncio.Task[Any]] = {}
        #: 实体 → 当前 task 的 ``timer_id``（取消 / 覆盖时用它找到要取消的那条）。
        self._entity_timer: dict[str, str] = {}

    # 生命周期
    async def start(self) -> None:
        """载入未过期的计时器；已过期的立即补发（不能静默丢）。"""
        rows = await asyncio.to_thread(self._load_rows)
        now = naive_utc_now()
        for row in rows:
            fire_at = row["fireAt"]
            if fire_at > now:
                self._schedule(row["id"], row["entityId"], row["service"], row["serviceData"], fire_at)
                continue
            # 过期条目：先同步补发一次（「启动即补发」是可观测语义），失败再转后台重试。
            outcome = await self._fire(
                row["id"], row["entityId"], row["service"], row["serviceData"], overdue=True
            )
            if outcome.applied or outcome.rejected:
                await asyncio.to_thread(self._delete, row["id"])
                continue
            self._entity_timer[row["entityId"]] = row["id"]
            self._tasks[row["id"]] = asyncio.create_task(
                self._retry_after_first_attempt(row["id"], row["entityId"], row["service"], row["serviceData"], outcome)
            )
        if rows:
            logger.info("已恢复 %s 条设备倒计时", len(rows))

    async def stop(self) -> None:
        for task in list(self._tasks.values()):
            task.cancel()
        self._tasks.clear()

    # 对外操作
    async def set_timer(
        self,
        *,
        entity_id: str,
        service: str = "turn_off",
        seconds: Any,
        service_data: dict[str, Any] | None = None,
        created_by: str | None = None,
    ) -> dict[str, Any]:
        domain, name, value = validate_timer_request(entity_id, service, seconds)
        entity = entity_id.strip()
        fire_at = naive_utc_now() + timedelta(seconds=value)
        payload = json.dumps(service_data or {}, ensure_ascii=False)
        timer_id = await asyncio.to_thread(self._upsert, entity, domain, name, payload, fire_at, created_by)
        previous_id = self._entity_timer.pop(entity, None)
        if previous_id is not None:
            previous = self._tasks.pop(previous_id, None)
            if previous is not None:
                previous.cancel()
        self._schedule(timer_id, entity, name, payload, fire_at)
        return {
            "id": timer_id,
            "entityId": entity,
            "service": f"{domain}.{name}",
            "fireAt": iso_utc(fire_at),
            "seconds": value,
        }

    async def cancel(self, entity_id: str) -> bool:
        entity = str(entity_id or "").strip()
        if not entity:
            return False
        timer_id = self._entity_timer.pop(entity, None)
        if timer_id is not None:
            task = self._tasks.pop(timer_id, None)
            if task is not None:
                task.cancel()
        return await asyncio.to_thread(self._delete_by_entity, entity)

    async def list_timers(self) -> list[dict[str, Any]]:
        rows = await asyncio.to_thread(self._load_rows)
        now = naive_utc_now()
        return [
            {
                "id": row["id"],
                "entityId": row["entityId"],
                "domain": row["domain"],
                "service": row["service"],
                "fireAt": iso_utc(row["fireAt"]),
                "remainingSeconds": max(0, int((row["fireAt"] - now).total_seconds())),
            }
            for row in rows
        ]

    # 调度
    def _schedule(
        self,
        timer_id: str,
        entity_id: str,
        service: str,
        service_data: str,
        fire_at: datetime,
        *,
        overdue: bool = False,
    ) -> None:
        delay = max(0.0, (fire_at - naive_utc_now()).total_seconds())
        self._entity_timer[entity_id] = timer_id
        self._tasks[timer_id] = asyncio.create_task(
            self._wait_and_fire(timer_id, entity_id, service, service_data, delay, overdue=overdue)
        )

    async def _wait_and_fire(
        self, timer_id: str, entity_id: str, service: str, service_data: str, delay: float, *, overdue: bool = False
    ) -> None:
        try:
            await asyncio.sleep(delay)
        except asyncio.CancelledError:
            raise
        await self._run_fire_loop(timer_id, entity_id, service, service_data, overdue=overdue)

    async def _retry_after_first_attempt(
        self, timer_id: str, entity_id: str, service: str, service_data: str, outcome: ControlOutcome
    ) -> None:
        """启动补发已失败一次：剩下的重试交给后台，不阻塞启动流程。"""
        await self._run_fire_loop(
            timer_id, entity_id, service, service_data, overdue=True, attempts_done=1, outcome=outcome
        )

    async def _run_fire_loop(
        self,
        timer_id: str,
        entity_id: str,
        service: str,
        service_data: str,
        *,
        overdue: bool = False,
        attempts_done: int = 0,
        outcome: ControlOutcome | None = None,
    ) -> None:
        """执行并重试，直到「已生效 / 被明确拒绝 / 次数用尽」。

        ``outcome`` 非空表示本次已经执行过一次（调用方给的结果），循环从失败分支继续。
        """
        attempts = attempts_done
        exhausted = False
        while True:
            if outcome is None:
                outcome = await self._fire(
                    timer_id, entity_id, service, service_data, overdue=overdue or attempts > 0
                )
            # 只有「已生效」或「被明确拒绝」才终结这条定时器；排队 / 未确认 / 异常都重试。
            if outcome.applied or outcome.rejected:
                break
            attempts += 1
            if attempts >= MAX_FIRE_ATTEMPTS:
                exhausted = True
                break
            logger.warning(
                "设备倒计时执行未生效，%s 秒后重试（第 %s/%s 次）：%s",
                int(RETRY_DELAY_SECONDS),
                attempts,
                MAX_FIRE_ATTEMPTS,
                entity_id,
            )
            try:
                await asyncio.sleep(RETRY_DELAY_SECONDS)
            except asyncio.CancelledError:
                raise
            outcome = None
        self._tasks.pop(timer_id, None)
        if self._entity_timer.get(entity_id) == timer_id:
            self._entity_timer.pop(entity_id, None)
        # 先落库删除再通知：通知一旦发出（用户看到失败），重启后不能再把同一行补发一遍。
        await asyncio.to_thread(self._delete, timer_id)
        if exhausted:
            reason = outcome.reason if outcome is not None else ""
            await self._notify(
                "error",
                f"设备倒计时多次重试仍未执行（{entity_id}）：{reason or '未知原因'}",
                entity_id,
            )

    async def _fire(
        self, timer_id: str, entity_id: str, service: str, service_data: str, *, overdue: bool = False
    ) -> ControlOutcome:
        domain = entity_id.split(".", 1)[0]
        if not await asyncio.to_thread(self._creator_may_control, timer_id, entity_id):
            return ControlOutcome(
                applied=False,
                verified=None,
                queued=False,
                rejected=True,
                reason="创建者已无权控制该实体",
            )
        try:
            data = json.loads(service_data) if service_data else {}
            if not isinstance(data, dict):
                data = {}
        except ValueError:
            logger.warning("倒计时服务参数不是合法 JSON，按空参数下发: %r", service_data)
            data = {}
        try:
            response = await self._proxy.call_service(
                {
                    "domain": domain,
                    "service": service,
                    "entity_id": entity_id,
                    "service_data": data,
                    # 幂等键用 timer_id：同一行只执行一次；重启补发时 id 不变，不会因为跨分钟而重复下发，也不会因为同分钟两次定时而少执行一次。
                    "idempotency_key": f"timer:{timer_id}",
                },
                policy="http",
            )
        except Exception as error:
            logger.warning("设备倒计时执行失败: %s.%s → %s", domain, service, entity_id, exc_info=True)
            return ControlOutcome(
                applied=False,
                verified=None,
                queued=False,
                rejected=False,
                reason=str(error) or "fire_failed",
            )
        outcome = outcome_from_tool_result(response)
        if outcome.applied:
            logger.info("设备倒计时已执行: %s.%s → %s%s", domain, service, entity_id, "（补发）" if overdue else "")
            if self._bus is not None:
                self._bus.emit_soon(
                    "deviceTimer.fired",
                    {"entityId": entity_id, "service": f"{domain}.{service}", "overdue": overdue},
                )
        elif not outcome.queued:
            logger.warning("设备倒计时未确认生效: %s.%s → %s（%s）", domain, service, entity_id, outcome.reason)
        return outcome

    async def _notify(self, level: str, message: str, entity_id: str) -> None:
        if self._notification is None:
            return
        try:
            await self._notification.notify(level, message, "device-timer", entity_id)
        except Exception:
            logger.debug("倒计时失败通知发送失败", exc_info=True)

    # 数据库
    def _load_rows(self) -> list[dict[str, Any]]:
        with self._database.session_factory() as session:
            rows = session.scalars(select(DeviceTimer).order_by(DeviceTimer.fire_at)).all()
            return [
                {
                    "id": row.id,
                    "entityId": row.entity_id,
                    "domain": row.domain,
                    "service": row.service,
                    "serviceData": row.service_data or "{}",
                    "fireAt": row.fire_at,
                    "createdBy": row.created_by,
                }
                for row in rows
            ]

    def _upsert(
        self,
        entity_id: str,
        domain: str,
        service: str,
        service_data: str,
        fire_at: datetime,
        created_by: str | None,
    ) -> str:
        with self._database.session_factory() as session:
            existing = session.scalars(
                select(DeviceTimer).where(DeviceTimer.entity_id == entity_id, DeviceTimer.service == service)
            ).first()
            # 同一实体只保留**一条**定时：``1h 后关 + 8h 后开`` 这种组合在设备上是「关掉又被打开」，用户真正要的是「切到某个状态」。新设定直接顶掉旧的，与前端「一个设备一个倒计时」的呈现一致。
            session.execute(
                delete(DeviceTimer).where(DeviceTimer.entity_id == entity_id, DeviceTimer.service != service)
            )
            if existing is not None:
                existing.fire_at = naive_utc(fire_at)
                existing.service_data = service_data
                existing.domain = domain
                existing.created_by = created_by
                session.commit()
                return existing.id
            row = DeviceTimer(
                entity_id=entity_id,
                domain=domain,
                service=service,
                service_data=service_data,
                fire_at=naive_utc(fire_at),
                created_by=created_by,
            )
            session.add(row)
            session.commit()
            return row.id

    def _creator_may_control(self, timer_id: str, entity_id: str) -> bool:
        """到点执行前再核一次创建者的实体 ACL；创建者缺失时按系统任务放行。"""
        with self._database.session_factory() as session:
            timer = session.get(DeviceTimer, timer_id)
            created_by = str(getattr(timer, "created_by", "") or "").strip() if timer is not None else ""
            if not created_by:
                return True
            user = session.scalars(select(User).where(User.username == created_by)).first()
            if user is None:
                user = session.get(User, created_by)
            if user is None or not bool(getattr(user, "is_active", True)):
                return False
            restrictions = resolve_restrictions(getattr(user, "preferences", None))
            return is_entity_allowed(entity_id, restrictions)

    def _delete(self, timer_id: str) -> None:
        with self._database.session_factory() as session:
            session.execute(delete(DeviceTimer).where(DeviceTimer.id == timer_id))
            session.commit()

    def _delete_by_entity(self, entity_id: str) -> bool:
        with self._database.session_factory() as session:
            result = session.execute(delete(DeviceTimer).where(DeviceTimer.entity_id == entity_id))
            session.commit()
            return bool(result.rowcount)


__all__ = [
    "ALLOWED_SERVICES",
    "CLOSING_SERVICES",
    "MAX_SECONDS",
    "OPENING_SERVICES",
    "DeviceTimerService",
    "resolve_service",
    "validate_timer_request",
]
