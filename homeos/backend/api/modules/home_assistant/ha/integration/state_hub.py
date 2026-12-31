"""Home Assistant 实体状态的内存中枢与订阅分发。 连接器把 HA 推来的原始状态归一成前端约定的 camelCase 结构后存在这里，再由 WebSocket / SSE 端点 通过订阅队列实时取走，避免每个前端连接各自去 HA 拉一次状态。"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
from collections.abc import Callable, Iterable
from contextlib import asynccontextmanager
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, cast

from .....platform.contracts.momentary_switch import MomentarySwitchGuard
from .....platform.runtime.observability import record_ha_counter

LOGGER = logging.getLogger(__name__)

#: 是否恢复「发布时深拷贝整份载荷」的旧行为（默认关闭 = 共享同一份只读快照）。共享后订阅方必须只读：队列里的 dict 就是 hub 内存里的同一对象；要回滚就设该 env。
STATE_HUB_COPY_PAYLOAD_ENV = "HOMEOS_HA_STATE_HUB_COPY_PAYLOAD"
_TRUTHY = frozenset({"1", "true", "yes", "on"})


def resolve_state_hub_copy_payload() -> bool:
    """读取回滚开关：``HOMEOS_HA_STATE_HUB_COPY_PAYLOAD=1`` 时恢复逐事件深拷贝。"""
    raw = os.getenv(STATE_HUB_COPY_PAYLOAD_ENV)
    return raw is not None and raw.strip().lower() in _TRUTHY


#: 状态值本身没有语义的"服务型实体"：常态 ``unknown`` 不等于掉线。
STATELESS_DOMAINS = frozenset(
    {"stt", "tts", "cover", "notify", "ai_task", "infrared", "wake_word", "conversation", "radio_frequency"}
)

#: 按 ``entityId`` 过滤订阅的事件类型：``cover_memory_changed`` 只带实体号，墙屏按订阅的实体集合决定要不要重取姿态历史。
ENTITY_SCOPED_EVENT_TYPES = frozenset({"state_changed", "state_removed", "cover_memory_changed"})


def runtime_source_identity(connection: Any) -> str:
    """An opaque identity for browser state, stable across transport reconnects.

    对齐上游 ``ha.state_hub.runtime_source_identity``：由连接主键、去掉尾部斜杠的
    base_url 与加密凭据派生完整 sha256 十六进制串；非活跃或字段不全时返回空串。
    """
    identity = [
        getattr(connection, "id", None),
        str(getattr(connection, "base_url", "") or "").strip().rstrip("/"),
        getattr(connection, "encrypted_access_token", None),
    ]
    if not getattr(connection, "is_active", False) or not all(identity):
        return ""
    value = json.dumps(["ha-browser-source-v1", *identity], separators=(",", ":"))
    return hashlib.sha256(value.encode()).hexdigest()


def _is_older(incoming: dict[str, Any], previous: dict[str, Any] | None) -> bool:
    """``incoming`` 的时间戳是否严格早于 ``previous``（解析不出来时视为「不更旧」）。

    解析失败按「不更旧」处理是保守选择：宁可让一次异常帧通过，也不要把正常更新永久挡在外面。
    """
    if previous is None:
        return False
    incoming_ts = _parse_ts(incoming.get("updatedAt") or incoming.get("lastChanged"))
    previous_ts = _parse_ts(previous.get("updatedAt") or previous.get("lastChanged"))
    if incoming_ts is None or previous_ts is None:
        return False
    return incoming_ts < previous_ts


def _parse_ts(raw: Any) -> float | None:
    """ISO8601 → epoch 秒；无法解析返回 ``None``。"""
    text = str(raw or "").strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text).timestamp()
    except (TypeError, ValueError):  # fmt: skip
        LOGGER.debug("状态时间戳无法解析，按「不更新」处理: %r", raw)
        return None


def _newer_hydration(existing: dict[str, Any] | None, incoming: dict[str, Any]) -> bool:
    """缺失补拉模式下，判断 ``incoming`` 是否比内存里已有的记录更新。"""
    if existing is None:
        return True
    incoming_ts = _parse_ts(incoming.get("updatedAt") or incoming.get("lastChanged"))
    existing_ts = _parse_ts(existing.get("updatedAt") or existing.get("lastChanged"))
    if incoming_ts is None:
        return False
    if existing_ts is None:
        return True
    return incoming_ts > existing_ts


@dataclass
class StateFetchChanges:
    """批量取状态窗口内的并发变更记录。

    ``requested`` 是本次批量请求涉及的实体（None 表示不限）；``changed`` 是窗口内被实时事件
    改写过的实体；``replaced`` 表示窗口内已发生整表替换，之后所有实体都按「已变更」处理。
    """

    requested: set[str] | None
    changed: set[str] = field(default_factory=set)
    replaced: bool = False

    def preserves(self, entity_id: str) -> bool:
        """写回这份快照时，该实体是否应保留内存里的现有值。"""
        return self.replaced or entity_id in self.changed


class StateHub:
    def __init__(self, *, observe: Callable[[Iterable[dict[str, Any]]], None] | None = None) -> None:
        #: 观察回调（同步）：每次状态写入后把规范化后的状态交给它（窗帘姿态历史用）。刻意不是协程：它只做内存更新 + 节流写盘，不参与状态分发链路。
        self._observe = observe
        #: 当前状态来源的标识（连接作用域）。``CoverMemory.observe`` 用它丢弃上一轮连接迟到的状态 —— 换了 HA 之后旧连接的事件不该写进新连接的历史。
        self.source_key = ""
        #: 面向浏览器的「HA 连接身份」：由 base_url + 凭据指纹派生，跨传输重连保持稳定 —— 前端据此判断「还连着我以为的那台 HA 吗」。换 HA 后这个值必然变化，于是旧页面里的写操作会被 409 挡住。
        self._runtime_source_identity = ""
        #: 身份变化计数（单调递增）。前端缓存按它整体失效；后端日志用它把「第几次换连接之后出的问题」串起来。
        self._runtime_epoch = 0
        #: 运行时是否在线（HA 连接是否可用）。与「有状态」不是一回事：断连期间旧状态仍在内存里，但不能据此接受新操作。
        self._runtime_online = False
        #: 可选的「窗帘行程学习」查询回调：``entity_id -> {'open': 秒, 'close': 秒}``。
        self.cover_profile: Callable[[str], dict[str, Any]] | None = None
        self._states = {}
        self._subscribers = set()
        self._subscriber_entities = {}
        self._subscriber_hydration: set[asyncio.Queue[dict[str, Any]]] = set()
        self._lock = asyncio.Lock()
        # 进行中的「批量取状态」窗口；key 是 StateFetchChanges 的 id()（生命周期只在窗口内），value 是该窗口的变更记录，见 track_fetch_changes / _mark_fetch_changes。
        self._fetch_changes = {}
        #: 发布载荷是否逐事件深拷贝（B20 回滚开关）：默认共享同一份只读快照，一次状态更新只保留 normalize 里 attributes 的那一次深拷贝。
        self._copy_payload = resolve_state_hub_copy_payload()
        #: 点动开关的防重发闸门：按实体 id 维护「发了但没看到回报」的等待态。状态写入路径顺手喂给它 —— 不需要额外订阅，观察点就是 `update` / `replace` / `merge`。
        self.momentary_switches = MomentarySwitchGuard()

    @asynccontextmanager
    async def track_fetch_changes(self, entity_ids: set[str] | None = None):
        """开一个「批量取状态」窗口，退出时自动注销。

        ``entity_ids`` 为空表示不限范围（整表替换用）；窗口对象本身作为「本次取数的结果是否
        该写回」的凭据，传给 ``replace`` / ``merge``。
        """
        changes = StateFetchChanges(set(entity_ids) if entity_ids is not None else None)
        async with self._lock:
            self._fetch_changes[id(changes)] = changes
        try:
            yield changes
        finally:
            # 用 id() 而不是对象本身：这个对象只在本窗口内有意义。
            self._fetch_changes.pop(id(changes), None)

    def invalidate_pending_read(self, entity_id: str) -> None:
        """登记一个 pending read 实体已由事件或目录变化改写，避免旧补拉覆盖新值。"""
        key = str(entity_id or "")
        if key:
            self._mark_fetch_changes({key})

    def _mark_fetch_changes(self, entity_ids: set[str]) -> None:
        """把一批实体的变更登记到所有进行中的取数窗口里。
        每个窗口有自己的 ``requested`` 范围，只登记它关心的那部分：否则补拉 A 状态的结果
        会把正在整表替换的窗口也标脏，导致那次替换白做。
        """
        for changes in self._fetch_changes.values():
            changes.changed.update(entity_ids if changes.requested is None else changes.requested & entity_ids)

    # ── HA 连接身份

    @property
    def runtime_source_identity(self) -> str:
        """面向浏览器的 HA 连接身份（空串表示尚未连接）。"""
        return self._runtime_source_identity

    @property
    def runtime_epoch(self) -> int:
        """身份变化计数：换 HA 时自增，前端据此丢弃旧页面里的缓存与操作。"""
        return self._runtime_epoch

    @property
    def runtime_online(self) -> bool:
        return self._runtime_online

    def source_changed(self, expected: str) -> bool:
        """``expected`` 是否与当前身份不一致。

        空串的 ``expected`` 视为「未声明」，一律放行 —— 旧客户端不发这个字段，
        不能因此把它们全部 409 掉。
        """
        if not expected:
            return False
        return bool(self._runtime_source_identity) and expected != self._runtime_source_identity

    def set_runtime_online(self, online: bool, identity: str = "") -> bool:
        previous = self._runtime_source_identity
        if identity:
            self._runtime_source_identity = identity
            if previous and identity != previous:
                self._runtime_epoch += 1
        self._runtime_online = bool(online)
        identity_changed = bool(previous) and self._runtime_source_identity != previous
        # 换 HA：闸门里所有「发了没回报」的等待态都属于旧连接，必须清掉，否则新连接下第一次点动开关会立刻被拒。
        if identity_changed:
            self.momentary_switches.clear()
        return identity_changed


    @staticmethod
    def normalize(raw: dict[str, Any]) -> dict[str, Any]:
        entity_id = str(raw.get("entity_id", ""))
        state = str(raw.get("state", "unknown"))
        domain = entity_id.partition(".")[0]
        # unknown 要分域看：按钮/场景/输入按钮空闲时常态就是 unknown，仍算可用。但同时要求原始 state 真的是字符串 "unknown" —— 字段整个缺失时也归一成unknown，那种情况说明状态还没到齐，仍按不可用处理。
        available = state != "unavailable" and (
            state != "unknown" or (domain in {"scene", "button", "input_button"} and raw.get("state") == "unknown")
        )
        normalized = {
            "type": "state_changed",
            "entityId": entity_id,
            "domain": domain,
            "state": state,
            "attributes": deepcopy(raw.get("attributes") or {}),
            "available": available,
            "lastChanged": raw.get("last_changed"),
            "updatedAt": raw.get("last_updated") or raw.get("last_changed"),
        }
        # 服务型实体（tts / notify / conversation …）常态就是 unknown：available 仍为False，但用 availabilityReason 标记「这是空闲，不是掉线」，前端据此仍可操作。
        if domain in STATELESS_DOMAINS and raw.get("state") == "unknown" and raw.get("available") is not False:
            normalized["availabilityReason"] = "unknown"
        attributes = normalized["attributes"]
        # event.* 无最新事件时 HA 也是 unknown；只有声明了 event_types 且当前没有event_type 才算「事件空闲」，否则仍按真不可用处理。
        if (
            domain == "event"
            and raw.get("state") == "unknown"
            and raw.get("available") is not False
            and isinstance(attributes.get("event_types"), list)
            and attributes["event_types"]
            and attributes.get("event_type") is None
        ):
            normalized["availabilityReason"] = "event-idle"
        return normalized

    def prepare_replace_states(self, states: Iterable[dict[str, Any]]) -> dict[str, dict[str, Any]]:
        """在线程池中预构建快照替换字典（normalize + deepcopy），避免大快照卡住事件循环。"""
        return {
            item["entityId"]: item
            for item in (self.normalize(raw) for raw in states)
            if item["entityId"]
        }

    async def replace(self, states: Iterable[dict[str, Any]], *, invalidated: StateFetchChanges | None = None) -> None:
        """用一份完整快照整体替换内存状态，并通知被移除的实体。

        ``invalidated`` 给了就保住窗口内被实时事件改写过的实体，不让这份可能已过期的快照
        把它们覆盖掉。
        """
        await self.replace_normalized(self.prepare_replace_states(states), invalidated=invalidated)

    async def replace_normalized(
        self,
        normalized: dict[str, dict[str, Any]],
        *,
        invalidated: StateFetchChanges | None = None,
    ) -> None:
        """用已归一化的快照字典整体替换；由调用方在后台线程准备，锁内只做 O(N) 合并。"""
        async with self._lock:
            if invalidated is not None:
                # 先剔除「窗口内被改写」的实体，再把内存里这些实体的最新值补回去。
                normalized = {key: value for key, value in normalized.items() if not invalidated.preserves(key)}
                normalized.update({key: value for key, value in self._states.items() if invalidated.preserves(key)})
            removed = sorted(set(self._states) - set(normalized))
            # 整表替换是权威数据：正在取数的窗口不必再纠结谁更新，全部按已变更处理。
            for changes in self._fetch_changes.values():
                changes.replaced = True
            self._states = normalized
        self._notify_observe(normalized.values())
        for entity_id in removed:
            await self.publish({"type": "state_removed", "entityId": entity_id})

    async def merge(
        self,
        states: Iterable[dict[str, Any]],
        *,
        invalidated: StateFetchChanges | None = None,
        missing_only: bool = False,
    ) -> set[str]:
        """把若干状态合并进内存表，不删除任何已有实体，也不发通知。

        返回本次实际写入的实体集合，供补全调用方只针对变化项构造增量帧。

        ``invalidated`` 里被改写过的实体会被跳过，只写回没被别人改过的值。
        ``missing_only=True`` 时只补齐内存里缺少的实体，或时间戳更新的补水记录，
        避免重连/部分快照的增量把已有状态回退成旧值。
        """
        normalized = {item["entityId"]: item for item in (self.normalize(raw) for raw in states) if item["entityId"]}
        async with self._lock:
            if invalidated is not None:
                normalized = {key: value for key, value in normalized.items() if not invalidated.preserves(key)}
                # 这批量取回来的值是 HA 直接给的，比任何窗口内已有的记录都权威，登记给其它窗口，避免它们随后用更旧的值覆盖。
                self._mark_fetch_changes(set(normalized))
            if missing_only:
                normalized = {
                    key: value
                    for key, value in normalized.items()
                    if _newer_hydration(self._states.get(key), value)
                }
            applied = set(normalized)
            if not applied:
                return set()
            self._states.update(normalized)
        self._notify_observe(normalized.values())
        return applied

    async def update(self, raw: dict[str, Any]) -> dict[str, Any] | None:
        normalized = self.normalize(raw)
        if not normalized["entityId"]:
            return None
        async with self._lock:
            previous = self._states.get(normalized["entityId"])
            if _is_older(normalized, previous):
                record_ha_counter("state_hub_stale_rejected")
                return None
            # 登记这次写入，让进行中的取数窗口不要用更旧的返回值盖掉它。
            self._mark_fetch_changes({normalized["entityId"]})
            self._states[normalized["entityId"]] = normalized
        # 点动开关：把这次回报交给闸门。只有它关心的实体才会被记录。
        self.momentary_switches.observe(normalized["entityId"], normalized.get("state"))
        self._notify_observe((normalized,))
        await self.publish(normalized)
        return normalized

    def _notify_observe(self, states: Iterable[dict[str, Any]]) -> None:
        """把状态交给观察回调；回调异常绝不能影响状态分发主链路。"""
        observe = self._observe
        if observe is None:
            return
        try:
            observe(states)
        except Exception:
            LOGGER.warning("状态观察回调失败（忽略，不影响状态分发）", exc_info=True)

    def _travel_state(self, state: dict[str, Any]) -> dict[str, Any]:
        """为 cover 状态附加学习到的方向行程时长（`coverTravel`）。"""
        if self.cover_profile and state.get("domain") == "cover":
            values = self.cover_profile(state["entityId"])
            if values:
                return {**state, "coverTravel": values}
        return state

    async def refresh_cover_travel(self, entity_id: str) -> None:
        """行程学习更新后，向订阅者重推该实体当前状态（带最新 `coverTravel`）。"""
        async with self._lock:
            if not self._runtime_online:
                return
            state = self._states.get(entity_id)
            if not state:
                return
            await self.publish(self._travel_state(state))

    async def state_pairs(self) -> dict[str, str]:
        """``{entityId: state}`` 的轻量投影，供与 L1 做漂移比对。"""
        async with self._lock:
            return {key: str(value.get("state")) for key, value in self._states.items()}

    async def state_pairs_with_updates(self) -> tuple[dict[str, str], dict[str, str]]:
        """同 :meth:`state_pairs`，另带每个实体的 ``updatedAt``/``lastChanged`` 原始字符串。

        返回原始字符串而非解析后毫秒是为了不在锁内做解析。
        """
        async with self._lock:
            states = {key: str(value.get("state")) for key, value in self._states.items()}
            # 键名必须是 ``normalize()`` 的输出（驼峰 ``updatedAt`` / ``lastChanged``），不是 HA 原始的 ``last_updated`` —— 内存里存的是归一化后的 dict，读原始键会恒得空串，让漂移判定静默退化成「全是真差异」。
            updates = {
                key: str(value.get("updatedAt") or value.get("lastChanged") or "")
                for key, value in self._states.items()
            }
            return states, updates

    async def snapshot(self, entity_ids: set[str] | None = None) -> list[dict[str, Any]]:
        """返回内存状态的只读视图列表。

        默认与 hub 共享同一批 dict（不深拷贝）：调用方只允许读取/序列化，不得原地修改
        ``attributes`` 等嵌套字段。需要旧行为时设 ``HOMEOS_HA_STATE_HUB_COPY_PAYLOAD=1``。
        """
        async with self._lock:
            if entity_ids is None:
                values = self._states.values()
            else:
                values = (self._states[key] for key in entity_ids if key in self._states)
            states = list(values)
        epoch = self._runtime_epoch
        source = self._runtime_source_identity
        if epoch or source:
            # 与 0.9.6 对齐：每条状态都带连接身份与纪元，前端据此丢弃换 HA 后的旧缓存。
            decorated = []
            for state in states:
                row = dict(self._travel_state(state))
                if epoch:
                    row["haEpoch"] = epoch
                if source:
                    row["haSource"] = source
                decorated.append(row)
            states = decorated
        return deepcopy(states) if self._copy_payload else states

    async def entity_ids(self) -> set[str]:
        async with self._lock:
            return set(self._states)

    async def retain(self, entity_ids: set[str]) -> None:
        async with self._lock:
            # 被丢弃的实体里，包含「正在取数窗口里被请求、但已不在保留集合中」的那些：它们已经从内存删掉，若取数窗口随后写回，就会把一个已被遗忘的实体带回来。
            removed = set(self._states) - entity_ids
            for changes in self._fetch_changes.values():
                if changes.requested is None:
                    continue
                removed.update(changes.requested - entity_ids)
            self._mark_fetch_changes(removed)
            self._states = {key: value for key, value in self._states.items() if key in entity_ids}

    async def remove(self, entity_id: str) -> None:
        normalized = str(entity_id or "")
        if not normalized:
            return
        async with self._lock:
            self._mark_fetch_changes({normalized})
            self._states.pop(normalized, None)
        await self.publish({"type": "state_removed", "entityId": normalized})

    def subscribe(self) -> asyncio.Queue[dict[str, Any]]:
        queue = asyncio.Queue(maxsize=512)
        self._subscribers.add(queue)
        self._subscriber_entities[queue] = None
        return queue

    def unsubscribe(self, queue: asyncio.Queue[dict[str, Any]]) -> None:
        self._subscribers.discard(queue)
        self._subscriber_entities.pop(queue, None)
        self._subscriber_hydration.discard(queue)

    def set_subscription_hydration(self, queue: asyncio.Queue[dict[str, Any]], enabled: bool) -> None:
        """登记订阅方是否协商了 ``stateHydration``（1.0.2 补取契约）。"""
        if queue not in self._subscribers:
            return
        if enabled:
            self._subscriber_hydration.add(queue)
        else:
            self._subscriber_hydration.discard(queue)

    def hydration_aware(self, queue: asyncio.Queue[dict[str, Any]]) -> bool:
        return queue in self._subscriber_hydration

    def pending_ids(self, states: Iterable[dict[str, Any]], entity_ids: set[str]) -> list[str]:
        """快照下发时仍未拿到状态、且 HA 在线的实体（按字典序）。"""
        if not self._runtime_online:
            return []
        present = {str(item.get("entityId") or "") for item in states if isinstance(item, dict)}
        return sorted(entity_id for entity_id in entity_ids if entity_id and entity_id not in present)

    def finish_hydration(
        self,
        queue: asyncio.Queue[dict[str, Any]],
        requested: Iterable[str],
        missing: Iterable[str] | Any,
        failed: Iterable[str] | None = None,
    ) -> dict[str, Any]:
        """下发补取完成帧：将未解析实体分为明确不存在（missing）与读取失败（failed）。

        ``missing`` 可以是实体 id 集合，也可以是带 ``missing`` / ``failed`` 属性的
        ``StateBatch``/``StateReadOutcome``。
        """
        requested_ids = {str(value) for value in requested if str(value)}
        if failed is None and hasattr(missing, "missing") and hasattr(missing, "failed"):
            missing_state = cast(Any, missing)
            missing_ids = {str(value) for value in missing_state.missing if str(value)}
            failed_ids = {str(value) for value in missing_state.failed if str(value)}
        else:
            missing_ids = {str(value) for value in (missing or ()) if str(value)}
            failed_ids = {
                str(value) for value in (failed if failed is not None else (requested_ids - missing_ids)) if str(value)
            }
        missing_ids &= requested_ids
        failed_ids = (failed_ids & requested_ids) - missing_ids
        frame = {
            "type": "state_hydration",
            "missingEntityIds": sorted(missing_ids),
            "failedEntityIds": sorted(failed_ids),
        }
        if queue in self._subscribers:
            self._put_frame(queue, frame)
        return frame

    @staticmethod
    def _put_frame(queue: asyncio.Queue[dict[str, Any]], frame: dict[str, Any]) -> None:
        if queue.full():
            while True:
                try:
                    queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
        try:
            queue.put_nowait(frame)
        except asyncio.QueueFull:
            pass

    def set_subscription_entities(self, queue: asyncio.Queue[dict[str, Any]], entity_ids: set[str]) -> None:
        """限制投递给单个订阅者的增量状态事件。

        订阅校验完成之前排队的事件属于握手窗口期。随后的快照才是权威数据，
        因此在运行时处理开始前会丢弃这些过期事件。
        """
        if queue not in self._subscribers:
            return
        self._subscriber_entities[queue] = set(entity_ids)
        try:
            while True:
                queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
        return

    async def publish(self, event: dict[str, Any]) -> None:
        """把一次状态事件投递给所有订阅队列（默认共享同一份只读载荷）。

        normalize 已为 attributes 深拷贝过一次，再整份深拷贝等于每事件拷两遍。
        回滚：设 ``HOMEOS_HA_STATE_HUB_COPY_PAYLOAD=1`` 恢复旧行为。
        """
        payload = deepcopy(event) if self._copy_payload else event
        event_type = payload.get("type")
        if event_type == "state_changed":
            payload = self._travel_state(payload)
        if event_type == "state_changed" and (
            self._runtime_epoch or self._runtime_source_identity
        ):
            payload = dict(payload)
            if self._runtime_epoch:
                payload["haEpoch"] = self._runtime_epoch
            if self._runtime_source_identity:
                payload["haSource"] = self._runtime_source_identity
        entity_id = payload.get("entityId")
        for queue in tuple(self._subscribers):
            if event_type in ENTITY_SCOPED_EVENT_TYPES:
                subscribed_entities = self._subscriber_entities.get(queue)
                if subscribed_entities is not None and entity_id not in subscribed_entities:
                    continue
            if queue.full():
                record_ha_counter("ws_runtime_compacted")
                self._compact_queue(queue, payload)
                continue
            queue.put_nowait(payload)

    @staticmethod
    def _compact_queue(queue: asyncio.Queue[dict[str, Any]], incoming: dict[str, Any]) -> None:
        """队列溢出时的合并降级：按实体保留最后一条，避免「清空 + 全量重拉」的抖动。"""
        buffered: list[dict[str, Any]] = []
        while True:
            try:
                buffered.append(queue.get_nowait())
            except asyncio.QueueEmpty:
                break
        buffered.append(incoming)
        merged: list[dict[str, Any]] = []
        positions: dict[str, int] = {}
        for event in buffered:
            if event.get("type") == "state_changed" and event.get("entityId"):
                entity_id = str(event["entityId"])
                if entity_id in positions:
                    merged[positions[entity_id]] = event
                    continue
                positions[entity_id] = len(merged)
            merged.append(event)
        for event in merged:
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                # 合并后仍装不下（订阅实体数接近上限）：清空并让前端做一次软重同步。
                while True:
                    try:
                        queue.get_nowait()
                    except asyncio.QueueEmpty:
                        break
                queue.put_nowait({"type": "resync_required"})
                record_ha_counter("resync")
                return
