"""控制结果的**唯一**判据。

## 为什么

``command_proxy`` 的响应里同时有 ``success`` / ``ok`` / ``pending`` / ``queued`` /
``skipped`` / ``verified`` / ``controlSuccess`` 七个字段，含义并不一致：

- ``success`` 只表示「HA 没有报错」。设备离线、状态没变、命令排队等情况下它**仍然为真**；
- ``pending`` / ``queued`` 表示「没有真正下发」；
- ``verified`` 为 ``False`` 表示「明确没到达目标态」，为 ``None`` 表示「无法确认」。

六个消费方（快路径 / 批量 / 审计 / 家庭模式 / 安防 / LLM 工具）此前各读各的：
同一个结果在快路径被判"已执行"，在审计里却是"失败"。用户听到"好的，已关灯"，
灯还亮着。

这里把判定收成一处：**只有 ``applied`` 才算生效**。``success`` 保留给"没有异常"，
不再被任何业务分支当成成功。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ControlOutcome:
    """一次控制尝试的业务结论。"""

    #: 设备状态已确认变化（唯一可当作"成功"的字段）。
    applied: bool
    #: ``True`` 已确认；``False`` 明确未生效；``None`` 无法确认。
    verified: bool | None
    #: 未下发，已排队等 HA 重连。
    queued: bool
    #: 被策略/白名单拒绝。
    rejected: bool
    #: 机器可读原因（``state_confirmed`` / ``state_mismatch`` / ``ha_disconnected_queued`` …）。
    reason: str

    @property
    def needs_retry(self) -> bool:
        return self.queued or self.verified is False

    def to_fields(self) -> dict[str, Any]:
        """给响应体用的扁平字段（前端按这五个判断）。"""
        return {
            "applied": self.applied,
            "verified": self.verified,
            "queued": self.queued,
            "rejected": self.rejected,
            "reason": self.reason,
        }

    def user_message(self) -> str:
        """面向用户的统一文案。三档语义必须可区分。"""
        if self.applied:
            return "已执行"
        if self.queued:
            return "HA 未连接，已排队，恢复后自动执行"
        if self.rejected:
            return "该操作未被允许"
        if self.verified is False:
            return "已下发，但设备状态未变化"
        return "已下发，等待设备确认"


def outcome_from_envelope(envelope: Any) -> ControlOutcome:
    """从 ``command_proxy`` 的响应信封派生结论。非 dict 一律按失败处理。"""
    if not isinstance(envelope, dict):
        return ControlOutcome(False, None, False, False, "invalid_envelope")
    verified = envelope.get("verified")
    if verified is not None and not isinstance(verified, bool):
        verified = None
    queued = bool(envelope.get("queued")) or bool(envelope.get("pending"))
    rejected = bool(envelope.get("rejected")) or bool(envelope.get("skipped"))
    verification = envelope.get("verification")
    reason = ""
    if isinstance(verification, dict):
        reason = str(verification.get("reason") or "")
    if not reason:
        reason = str(envelope.get("reason") or "")
    if queued:
        reason = reason or "ha_disconnected_queued"
    applied = bool(verified is True) and not queued and not rejected
    return ControlOutcome(
        applied=applied,
        verified=verified,
        queued=queued,
        rejected=rejected,
        reason=reason,
    )


def outcome_from_tool_result(result: Any) -> ControlOutcome:
    """从**工具结果**派生结论（与 ``command_proxy`` 信封的字段略有不同）。

    关键区别是「有没有带 ``verified``」：

    - 带了 ``verified``（真正的设备控制）：按三态严格判定，``None`` 不算生效 ——
      否则「HA 回了 200 但状态没变」会被当成成功；
    - 没带 ``verified``（场景 / 家庭模式这类工具只回 ``success``）：退回 ``success``，
      否则会把本来能用的功能全判成失败。
    """
    if not isinstance(result, dict):
        return ControlOutcome(False, None, False, True, "invalid_result")
    queued = bool(result.get("queued")) or bool(result.get("pending"))
    rejected = bool(result.get("rejected")) or bool(result.get("skipped"))
    if "verified" in result:
        raw_verified = result.get("verified")
        verified = raw_verified if isinstance(raw_verified, bool) else None
        applied = verified is True and not queued and not rejected
    else:
        verified = None
        applied = result.get("success") is True and not queued and not rejected
    verification = result.get("verification")
    reason = ""
    if isinstance(verification, dict):
        reason = str(verification.get("reason") or "")
    if not reason:
        reason = str(result.get("reason") or ("" if applied else "not_confirmed"))
    return ControlOutcome(
        applied=applied,
        verified=verified,
        queued=queued,
        rejected=rejected,
        reason=reason,
    )


__all__ = ["ControlOutcome", "outcome_from_envelope", "outcome_from_tool_result"]
