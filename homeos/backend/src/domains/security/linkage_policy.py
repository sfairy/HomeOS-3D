from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

from ...platform.core.entity.domain import get_entity_domain

logger = logging.getLogger("homeos.security.linkage_policy")

#: 属于「有人进门」的 ``device_class``（门窗类）。
_ENTRY_DEVICE_CLASSES = frozenset({"door", "garage_door", "opening", "window"})

#: 待触发事件（前端据此显示倒计时与「立即撤防」）。
EVENT_ENTRY_PENDING = "security.entryPending"
#: 待触发结束（撤防取消 / 到点派发）。没有它前端倒计时会永久停留。
EVENT_ENTRY_RESOLVED = "security.entryResolved"


class EntryDelayController:
    """进入延时的状态机（每个安防面板一份）。"""

    def __init__(
        self,
        *,
        config_reader: Callable[[], dict[str, Any]],
        get_current_mode: Callable[[], str],
        dispatch: Callable[[str, dict[str, Any], list[dict[str, Any]], int], Awaitable[None]],
        event_bus: Any = None,
    ) -> None:
        self._config_reader = config_reader
        self._get_current_mode = get_current_mode
        self._dispatch = dispatch
        self._bus = event_bus
        self._pending: dict[str, Any] | None = None
        self._timer: Any = None
        self._tasks: set[Any] = set()

    # ---- 判定 ----
    def delay_seconds(self) -> int:
        try:
            return max(0, int(self._config_reader().get("entryDelaySeconds") or 0))
        except (TypeError, ValueError):  # fmt: skip
            logger.debug("entryDelaySeconds 非法，按不启用处理: %r", self._config_reader().get("entryDelaySeconds"))
            return 0

    @staticmethod
    def is_entry_trigger(entity_id: str, new_state_obj: dict[str, Any], new_state: Any) -> bool:
        """是否属于「有人进门」类触发（门窗磁 / 车库门 / 门锁解锁）。"""
        if entity_id.startswith("lock."):
            return new_state == "unlocked"
        if not entity_id.startswith("binary_sensor."):
            return False
        attrs = new_state_obj.get("attributes") or {}
        device_class = str(attrs.get("device_class") or "").strip().lower()
        return device_class in _ENTRY_DEVICE_CLASSES

    # ---- 生命周期 ----
    def begin(
        self,
        entity_id: str,
        new_state_obj: dict[str, Any],
        new_state: Any,
        zones: list[dict[str, Any]],
        cooldown_sec: int,
    ) -> bool:
        """启动进入延时；返回 ``True`` 表示本次告警被挂起。

        窗口内再来一次进门触发**不是**新窗口：合并实体与防区后继续用原截止时刻，
        否则「前门先进、后窗再被砸开」会因为早先那次触发而丢掉后窗对应的防区，
        到点只按第一个实体告警。只有同一个实体重复上报才什么都不改。
        """
        seconds = self.delay_seconds()
        if seconds <= 0:
            return False
        if not self.is_entry_trigger(entity_id, new_state_obj, new_state):
            return False
        pending = self._pending
        if pending is not None:
            if self._merge_pending(pending, entity_id, new_state_obj, zones, cooldown_sec):
                self._emit_pending(pending, updated=True)
            return True
        started_at = time.time()
        deadline = started_at + seconds
        friendly_name = (new_state_obj.get("attributes") or {}).get("friendly_name") or entity_id
        self._pending = {
            "entityId": entity_id,
            "entityIds": [entity_id],
            "friendlyName": friendly_name,
            "friendlyNames": [str(friendly_name)],
            #: 合并时按 ``id`` 去重；派发前只投影成 dict 列表。
            "zones": [dict(zone) for zone in zones],
            "zoneIds": [str(zone.get("id")) for zone in zones if zone.get("id")],
            "cooldownSec": cooldown_sec,
            "startedAt": started_at,
            "deadline": deadline,
        }
        loop = asyncio.get_running_loop()
        self._timer = loop.call_later(seconds, self._on_deadline)
        logger.info("安防进入延时：%s 触发，%s 秒内可撤防", entity_id, seconds)
        self._emit_pending(self._pending, updated=False)
        return True

    def _merge_pending(
        self,
        pending: dict[str, Any],
        entity_id: str,
        new_state_obj: dict[str, Any],
        zones: list[dict[str, Any]],
        cooldown_sec: int,
    ) -> bool:
        """把窗口内后续触发合并进 pending；返回是否真的有变化。"""
        changed = False
        if entity_id not in pending["entityIds"]:
            pending["entityIds"].append(entity_id)
            friendly_name = (new_state_obj.get("attributes") or {}).get("friendly_name") or entity_id
            pending["friendlyNames"].append(str(friendly_name))
            logger.info("安防进入延时：窗口内追加触发 %s", entity_id)
            changed = True
        merged = {str(zone.get("id")): zone for zone in pending["zones"] if zone.get("id")}
        extras = [zone for zone in pending["zones"] if not zone.get("id")]
        for zone in zones:
            zone_id = str(zone.get("id") or "")
            if zone_id:
                if zone_id not in merged:
                    merged[zone_id] = dict(zone)
                    changed = True
            elif zone not in extras:
                extras.append(dict(zone))
                changed = True
        if changed:
            pending["zones"] = list(merged.values()) + extras
            pending["zoneIds"] = list(merged)
        # 冷却取窗口内最大值：同一配置下相同，配置热更新时不给后用更短的值。
        pending["cooldownSec"] = max(int(pending.get("cooldownSec") or 0), int(cooldown_sec or 0))
        return changed

    def is_pending(self) -> bool:
        return self._pending is not None

    def absorb(
        self,
        entity_id: str,
        new_state_obj: dict[str, Any],
        zones: list[dict[str, Any]],
        cooldown_sec: int,
    ) -> bool:
        pending = self._pending
        if pending is None:
            return False
        if self._merge_pending(pending, entity_id, new_state_obj, zones, cooldown_sec):
            self._emit_pending(pending, updated=True)
        return True

    def cancel(self, reason: str = "") -> bool:
        """撤防 / 解除时取消待触发的告警；返回是否确实取消了。"""
        if self._pending is None:
            return False
        pending = self._pending
        if self._timer is not None:
            self._timer.cancel()
        self._timer = None
        self._pending = None
        logger.info("安防进入延时已取消%s", f"（{reason}）" if reason else "")
        self._emit_resolved(pending, reason="cancelled", alarmed=False)
        return True

    def status(self) -> dict[str, Any]:
        pending = self._pending
        if pending is None:
            return {"pending": False}
        deadline = float(pending["deadline"])
        return {
            "pending": True,
            "entityId": pending["entityId"],
            "entityIds": list(pending["entityIds"]),
            "friendlyName": pending["friendlyName"],
            "friendlyNames": list(pending["friendlyNames"]),
            "zoneIds": list(pending["zoneIds"]),
            "zoneNames": [str(zone.get("name") or zone.get("id") or "") for zone in pending["zones"]],
            "delaySeconds": max(0, round(deadline - time.time())),
            "startedAt": int(float(pending["startedAt"]) * 1000),
            "deadlineAt": int(deadline * 1000),
        }

    # ---- 到点 ----
    def _on_deadline(self) -> None:
        """到点：仍在布防态才真的告警（期间撤防已被 :meth:`cancel` 清掉）。"""
        pending = self._pending
        self._pending = None
        self._timer = None
        if pending is None:
            return
        if self._get_current_mode() == "disarmed":
            logger.info("安防进入延时到点，但已撤防，不告警")
            self._emit_resolved(pending, reason="expired", alarmed=False)
            return
        # 先发 resolved 再派发：告警联动可能耗时数十秒，倒计时要立刻收起；
        # ``alarmed`` 让前端知道这次窗口是以告警收尾的。
        self._emit_resolved(pending, reason="expired", alarmed=True)
        task = asyncio.ensure_future(
            self._dispatch(
                str(pending["entityId"]),
                {"attributes": {"friendly_name": pending["friendlyName"]}},
                list(pending["zones"]),
                int(pending["cooldownSec"]),
            )
        )
        # 强引用：到点任务被 GC 回收会让这次告警凭空消失。
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    # ---- 广播 ----
    def _emit_pending(self, pending: dict[str, Any], *, updated: bool) -> None:
        if self._bus is None:
            return
        deadline = float(pending["deadline"])
        self._bus.emit_soon(
            EVENT_ENTRY_PENDING,
            {
                "pending": True,
                "entityId": pending["entityId"],
                "entityIds": list(pending["entityIds"]),
                "friendlyName": pending["friendlyName"],
                "friendlyNames": list(pending["friendlyNames"]),
                "zoneIds": list(pending["zoneIds"]),
                "zoneNames": [str(zone.get("name") or zone.get("id") or "") for zone in pending["zones"]],
                # 合并事件是「当前还剩多少秒」，不是新窗口的时长。
                "delaySeconds": max(0, round(deadline - time.time())),
                "startedAt": int(float(pending["startedAt"]) * 1000),
                "deadlineAt": int(deadline * 1000),
                "merged": updated,
                "timestamp": int(time.time() * 1000),
            },
        )

    def _emit_resolved(self, pending: dict[str, Any], *, reason: str, alarmed: bool) -> None:
        if self._bus is None:
            return
        self._bus.emit_soon(
            EVENT_ENTRY_RESOLVED,
            {
                "pending": False,
                "entityId": pending["entityId"],
                "entityIds": list(pending["entityIds"]),
                "friendlyName": pending["friendlyName"],
                "friendlyNames": list(pending["friendlyNames"]),
                "zoneIds": list(pending["zoneIds"]),
                "reason": reason,
                "alarmed": alarmed,
                "timestamp": int(time.time() * 1000),
            },
        )


#: 联动动作的幂等逆操作。只收「不需要知道原状态就能安全撤销」的成对服务：
#: 布防时关了水阀就开回来、开了摄像头就关掉、锁了门就解锁。
INVERSE_SERVICES: dict[str, str] = {
    "turn_on": "turn_off",
    "turn_off": "turn_on",
    "open_cover": "close_cover",
    "close_cover": "open_cover",
    "open_valve": "close_valve",
    "close_valve": "open_valve",
    "lock": "unlock",
    "unlock": "lock",
}

#: 没有逆操作的域：scene/script/automation 的 turn_on 是「执行」而不是「打开状态」，
#: button/notify/tts 更没有反方向。它们一旦执行就无法撤销，只能如实列进 irreversibleItems。
IRREVERSIBLE_DOMAINS = frozenset(
    {"scene", "script", "automation", "button", "input_button", "notify", "tts", "shell_command"}
)


def build_inverse_action(domain: str, service: str, entity_id: str) -> dict[str, Any] | None:
    """构造一条联动动作的逆操作；不可逆时返回 ``None``。"""
    if domain in IRREVERSIBLE_DOMAINS:
        return None
    inverse = INVERSE_SERVICES.get(service)
    if inverse is None:
        return None
    return {"domain": domain, "service": inverse, "entity_id": entity_id, "data": {}}


def is_replayable_action(action: dict[str, Any]) -> bool:
    """该联动动作是否可以在「HA 重连」时安全重放。

    判据与「能不能撤销」一致：只有成对的**状态型**服务（开/关、锁/解锁、开阀/关阀）
    重放是幂等的。``scene`` / ``script`` / ``notify`` / ``tts`` / ``shell_command``
    重放会再执行一次副作用（再跑脚本、再发通知），所以只在进程启动时执行一次。
    """
    entity_id = str(action.get("entity_id") or "")
    domain = str(action.get("domain") or get_entity_domain(entity_id)).strip().lower()
    if domain in IRREVERSIBLE_DOMAINS:
        return False
    return str(action.get("service") or "") in INVERSE_SERVICES


#: 按域放行的服务（并集：任一条命中即允许）。
#:
#: 只列「目标态明确、可逆、可后置校验」的动作。``toggle`` 刻意不在列：
#: 它的结果取决于执行瞬间的状态，无人值守时无法预测，也无法做三态校验。
ALLOWED_LINKAGE_SERVICES: dict[str, frozenset[str]] = {
    "light": frozenset({"turn_on", "turn_off"}),
    "switch": frozenset({"turn_on", "turn_off"}),
    "fan": frozenset({"turn_on", "turn_off"}),
    "cover": frozenset({"open_cover", "close_cover", "stop_cover"}),
    "valve": frozenset({"open_valve", "close_valve"}),
    "lock": frozenset({"lock"}),  # 只允许「上锁」：开门是人工动作
    "climate": frozenset({"turn_on", "turn_off", "set_hvac_mode"}),
    "media_player": frozenset({"turn_on", "turn_off"}),
    "humidifier": frozenset({"turn_on", "turn_off"}),
    "siren": frozenset({"turn_on", "turn_off"}),
    "input_boolean": frozenset({"turn_on", "turn_off"}),
    "automation": frozenset({"turn_on", "turn_off"}),  # 启停自动化，不是触发
}

#: 任何情况下都不允许联动执行的域（即使同名服务在别处合法）。
DENIED_LINKAGE_DOMAINS: frozenset[str] = frozenset(
    {
        "scene",
        "script",
        "shell_command",
        "python_script",
        "notify",
        "persistent_notification",
        "homeassistant",
    }
)


def linkage_service_allowed(domain: str | None, service: str | None) -> bool:
    """联动动作是否允许执行。未知域 / 未知服务一律拒绝（fail-closed）。

    ``None`` 是合法输入（配置里字段缺失时调用方会原样传进来）：函数体用
    ``str(x or "")`` 归一，类型上也必须允许，否则这个「空值即拒绝」的契约说不出口。
    """
    domain_text = str(domain or "").strip().lower()
    service_text = str(service or "").strip().lower()
    if not domain_text or not service_text:
        return False
    if domain_text in DENIED_LINKAGE_DOMAINS:
        return False
    return service_text in ALLOWED_LINKAGE_SERVICES.get(domain_text, frozenset())
