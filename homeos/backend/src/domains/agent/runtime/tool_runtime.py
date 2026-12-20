from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass, field
from typing import Any

from ..state.store import MemoryStateStore, SharedStateStore
from ....platform.core.runtime.clock import now_ms

logger = logging.getLogger("homeos.agent.runtime.tool_runtime")

#: 确认口令：只接受短句，避免「好的，那再打开客厅灯」被误当成确认
CONFIRM_PATTERN = re.compile(
    r"^(确认|确定|执行|好的|好|可以|行|嗯|是的|对|yes|ok|okay|confirm|do it|go ahead)[。.!！]?$",
    re.IGNORECASE,
)
#: 取消口令
CANCEL_PATTERN = re.compile(
    r"^(取消|算了|不用了|不要了|别了|no|cancel|stop)[。.!！]?$",
    re.IGNORECASE,
)
#: 撤销口令：允许「撤销刚才的操作 / 撤回 / 恢复原样」
UNDO_PATTERN = re.compile(
    r"^(撤销|撤回|恢复原样|撤销刚才的(操作|指令)|undo|undo that|revert)[。.!！]?$",
    re.IGNORECASE,
)

#: 待确认计划有效期：1 分钟内的回复才算确认
PENDING_TTL_MS = 60_000
#: 撤销快照有效期：2 分钟内可撤销
UNDO_TTL_MS = 120_000
#: 同时保留的会话数上限（防止长期运行内存膨胀）
MAX_SESSIONS = 100
#: 可撤销的实体域（先覆盖开关 / 亮度 / 窗帘位置）
UNDOABLE_DOMAINS = frozenset({"light", "switch", "fan", "media_player", "water_heater", "cover"})
#: 共享状态命名空间
PENDING_NAMESPACE = "agent.batch.pending"
UNDO_NAMESPACE = "agent.batch.undo"


@dataclass
class PendingBatch:
    """等待用户确认的一批控制调用。"""

    calls: list[tuple[str, dict[str, Any]]]
    summary: str
    created_at: int = field(default_factory=now_ms)

    def to_payload(self) -> dict[str, Any]:
        return {
            "calls": [[name, dict(args or {})] for name, args in self.calls],
            "summary": self.summary,
            "createdAt": self.created_at,
        }

    @classmethod
    def from_payload(cls, payload: Any) -> PendingBatch | None:
        if not isinstance(payload, dict):
            return None
        calls: list[tuple[str, dict[str, Any]]] = []
        for item in payload.get("calls") or []:
            if isinstance(item, (list, tuple)) and len(item) == 2:
                name, args = item
                calls.append((str(name), dict(args) if isinstance(args, dict) else {}))
        if not calls:
            return None
        created_at = payload.get("createdAt")
        return cls(
            calls=calls,
            summary=str(payload.get("summary") or ""),
            created_at=int(created_at) if isinstance(created_at, (int, float)) else now_ms(),
        )


@dataclass
class UndoRecord:
    """最近一次批量操作的执行前快照。"""

    snapshot: list[dict[str, Any]]
    summary: str
    created_at: int = field(default_factory=now_ms)

    def to_payload(self) -> dict[str, Any]:
        return {
            "snapshot": [dict(item) for item in self.snapshot],
            "summary": self.summary,
            "createdAt": self.created_at,
        }

    @classmethod
    def from_payload(cls, payload: Any) -> UndoRecord | None:
        if not isinstance(payload, dict):
            return None
        snapshot = [dict(item) for item in payload.get("snapshot") or [] if isinstance(item, dict)]
        if not snapshot:
            return None
        created_at = payload.get("createdAt")
        return cls(
            snapshot=snapshot,
            summary=str(payload.get("summary") or ""),
            created_at=int(created_at) if isinstance(created_at, (int, float)) else now_ms(),
        )


class BatchOperationService:
    """批量操作暂存 / 确认 / 撤销。"""

    def __init__(self, store: SharedStateStore | None = None) -> None:
        self._store = store or MemoryStateStore()

    @property
    def shared(self) -> bool:
        return bool(getattr(self._store, "shared", False))

    # 口令判定
    @staticmethod
    def is_confirm(text: str) -> bool:
        return bool(CONFIRM_PATTERN.match(str(text or "").strip()))

    @staticmethod
    def is_cancel(text: str) -> bool:
        return bool(CANCEL_PATTERN.match(str(text or "").strip()))

    @staticmethod
    def is_undo(text: str) -> bool:
        return bool(UNDO_PATTERN.match(str(text or "").strip()))

    def _make_room(self, namespace: str) -> None:
        if self._store.count(namespace) >= MAX_SESSIONS:
            self._store.prune(namespace, MAX_SESSIONS - 1)

    # 待确认计划
    def stage(self, key: str, calls: list[tuple[str, dict[str, Any]]], summary: str) -> None:
        """暂存一批调用，等下一句确认。超过上限时淘汰最旧会话。"""
        if not key or not calls:
            return
        self._make_room(PENDING_NAMESPACE)
        batch = PendingBatch(calls=list(calls), summary=summary)
        self._store.set(PENDING_NAMESPACE, key, batch.to_payload(), ttl_seconds=PENDING_TTL_MS / 1000)
        logger.info("批量操作待确认: key=%s summary=%s calls=%s", key, summary, len(calls))

    def _load_pending(self, key: str) -> PendingBatch | None:
        batch = PendingBatch.from_payload(self._store.get(PENDING_NAMESPACE, key))
        if batch is None:
            return None
        if now_ms() - batch.created_at > PENDING_TTL_MS:
            self._store.delete(PENDING_NAMESPACE, key)
            logger.info("批量操作确认超时,已丢弃: key=%s", key)
            return None
        return batch

    def peek_pending(self, key: str) -> PendingBatch | None:
        """读取待确认计划（不删除）；过期自动清理。"""
        return self._load_pending(key)

    def pop_pending(self, key: str) -> PendingBatch | None:
        """取出待确认计划（一次性，跨进程原子）。"""
        payload = self._store.mutate(
            PENDING_NAMESPACE,
            key,
            lambda old: (None, old),
            ttl_seconds=PENDING_TTL_MS / 1000,
        )
        batch = PendingBatch.from_payload(payload)
        if batch is not None and now_ms() - batch.created_at > PENDING_TTL_MS:
            logger.info("批量操作确认超时,已丢弃: key=%s", key)
            return None
        return batch

    def clear_pending(self, key: str) -> None:
        self._store.delete(PENDING_NAMESPACE, key)

    # 撤销快照
    def remember_undo(
        self,
        key: str,
        snapshot: list[dict[str, Any]],
        summary: str = "",
    ) -> None:
        """记录批量执行前的实体状态快照（只保留可撤销域）。"""
        cleaned = [item for item in snapshot if item.get("domain") in UNDOABLE_DOMAINS]
        if not key or not cleaned:
            return
        self._make_room(UNDO_NAMESPACE)
        record = UndoRecord(snapshot=cleaned, summary=summary)
        self._store.set(UNDO_NAMESPACE, key, record.to_payload(), ttl_seconds=UNDO_TTL_MS / 1000)
        logger.info("已记录撤销快照: key=%s entities=%s", key, len(cleaned))

    def pop_undo(self, key: str) -> UndoRecord | None:
        """取出撤销快照（一次性，跨进程原子）；过期自动清理。"""
        payload = self._store.mutate(
            UNDO_NAMESPACE,
            key,
            lambda old: (None, old),
            ttl_seconds=UNDO_TTL_MS / 1000,
        )
        record = UndoRecord.from_payload(payload)
        if record is None:
            return None
        if now_ms() - record.created_at > UNDO_TTL_MS:
            logger.info("撤销快照已过期: key=%s", key)
            return None
        return record

    def clear(self, key: str) -> None:
        self._store.delete(PENDING_NAMESPACE, key)
        self._store.delete(UNDO_NAMESPACE, key)

    # 异步包装：共享状态库跨进程 SQLite 读写放到线程池。
    async def stage_async(self, key: str, calls: list[tuple[str, dict[str, Any]]], summary: str) -> None:
        await asyncio.to_thread(self.stage, key, calls, summary)

    async def clear_pending_async(self, key: str) -> None:
        await asyncio.to_thread(self.clear_pending, key)

    async def pop_undo_async(self, key: str) -> UndoRecord | None:
        return await asyncio.to_thread(self.pop_undo, key)

    async def pop_pending_async(self, key: str) -> PendingBatch | None:
        return await asyncio.to_thread(self.pop_pending, key)

    async def remember_undo_async(self, key: str, snapshot: list[dict[str, Any]], summary: str = "") -> None:
        await asyncio.to_thread(self.remember_undo, key, snapshot, summary)

    async def clear_async(self, key: str) -> None:
        await asyncio.to_thread(self.clear, key)


def build_undo_calls(snapshot: list[dict[str, Any]]) -> list[tuple[str, dict[str, Any]]]:
    """把执行前快照转成反向调用列表。

    只恢复「开 / 关 + 灯光亮度 + 窗帘位置」；空调温度 / 媒体音量等暂不撤销，
    避免依赖不完整的属性快照。
    """
    calls: list[tuple[str, dict[str, Any]]] = []
    for item in snapshot:
        entity_id = str(item.get("entity_id") or "")
        domain = str(item.get("domain") or "")
        if not entity_id or domain not in UNDOABLE_DOMAINS:
            continue
        state = str(item.get("state") or "").strip().lower()
        if domain == "cover":
            position = item.get("current_position")
            if isinstance(position, (int, float)) and 0 <= float(position) <= 100:
                calls.append(
                    (
                        "set_cover_position",
                        {"entity_id": entity_id, "position": int(float(position))},
                    )
                )
            continue
        if domain == "light" and state == "on":
            args: dict[str, Any] = {
                "domain": "light",
                "service": "turn_on",
                "entity_id": entity_id,
            }
            brightness = item.get("brightness")
            if isinstance(brightness, (int, float)) and 0 <= float(brightness) <= 255:
                args["service_data"] = {"brightness": int(float(brightness))}
            calls.append(("control_device", args))
            continue
        service = "turn_on" if state == "on" else "turn_off"
        calls.append(
            (
                "control_device",
                {"domain": domain, "service": service, "entity_id": entity_id},
            )
        )
    return calls


VERIFIED = "VERIFIED"
ACCEPTED = "ACCEPTED"
FAILED = "FAILED"

#: 观察窗口（毫秒）：命令通道的 ``verification`` 是同步返回的，这里只用于记录语义。
OBSERVATION_WINDOW_MS = 1500
#: 纠错引用窗口（秒）：纠正上一句时，只认这个窗口内的执行记录。
CORRECTION_WINDOW_SECONDS = 300

_ACCEPTED_REASONS = {
    "already_at_target_state",
    "observation_timeout",
    "unlinkedObservation",
    "no_derivable_target",
    "entity_not_in_response",
}


@dataclass(frozen=True)
class EvidenceResult:
    """一次工具的实证结论。``verified`` 为 True 时才允许写「可命中」缓存。"""

    status: str
    reason: str

    @property
    def verified(self) -> bool:
        return self.status == VERIFIED

    def to_dict(self) -> dict[str, Any]:
        return {"status": self.status, "reason": self.reason, "verified": self.verified}


def _reason(result: dict[str, Any]) -> str:
    verification = result.get("verification")
    if isinstance(verification, dict):
        return str(verification.get("reason") or "").strip()
    return str(result.get("reason") or "").strip()


def _from_verification(verification: dict[str, Any], *, already_at_target: bool) -> EvidenceResult:
    """``command_proxy`` 的 verification 三态 → 实证结论。"""
    verified = verification.get("verified")
    reason = str(verification.get("reason") or "").strip()
    if verified is True:
        return EvidenceResult(VERIFIED, reason or "state_confirmed")
    if verified is False:
        return EvidenceResult(FAILED, reason or "state_mismatch")
    if already_at_target:
        return EvidenceResult(ACCEPTED, "already_at_target_state")
    if verification.get("supported") is False:
        return EvidenceResult(ACCEPTED, reason or "no_derivable_target")
    return EvidenceResult(ACCEPTED, reason or "observation_timeout")


def evaluate_tool_result(
    result: Any, *, already_at_target: bool = False, context_linked: bool = True
) -> EvidenceResult:
    """从工具结果推断实证结论（纯函数）。"""
    if not isinstance(result, dict):
        return EvidenceResult(ACCEPTED, "unlinkedObservation")
    if result.get("ok") is False or result.get("error"):
        return EvidenceResult(FAILED, _reason(result) or "tool_failed")

    verification = result.get("verification")
    if isinstance(verification, dict):
        outcome = _from_verification(verification, already_at_target=already_at_target)
        if not context_linked and outcome.status == ACCEPTED:
            return EvidenceResult(ACCEPTED, "unlinkedObservation")
        return outcome

    # 没有 verification 包装时看顶层 verified。
    verified = result.get("verified")
    if verified is True:
        return EvidenceResult(VERIFIED, _reason(result) or "state_confirmed")
    if verified is False:
        return EvidenceResult(FAILED, _reason(result) or "state_mismatch")
    if already_at_target:
        return EvidenceResult(ACCEPTED, "already_at_target_state")
    reason = _reason(result)
    if reason in _ACCEPTED_REASONS:
        return EvidenceResult(ACCEPTED, reason)
    return EvidenceResult(ACCEPTED, "observation_timeout")


#: 失败时可以用作 ``error`` 文案的备选字段（按优先级）
_MESSAGE_KEYS = ("message", "detail", "reason")


def _has_text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def is_failed(result: Any) -> bool:
    """工具结果是否失败（三种标记归一）。被拦截也算失败，另见 :func:`is_blocked`。"""
    if not isinstance(result, dict) or not result:
        return False
    if result.get("ok") is False or result.get("success") is False:
        return True
    if result.get("blocked") is True:
        return True
    return bool(result.get("error"))


def normalize_tool_result(result: Any) -> Any:
    """给工具结果补 ``ok``（失败时再补 ``error``），返回新的 dict，不改原对象。

    非 dict 结果（字符串 / 列表，如搜索摘要）原样返回：它们没有成功语义可言。
    """
    if not isinstance(result, dict) or not result:
        return result
    normalized = dict(result)
    failed = is_failed(normalized)
    normalized["ok"] = not failed
    if failed and not _has_text(normalized.get("error")) and normalized.get("blocked") is not True:
        for key in _MESSAGE_KEYS:
            text = normalized.get(key)
            if _has_text(text):
                normalized["error"] = str(text).strip()
                break
    return normalized
