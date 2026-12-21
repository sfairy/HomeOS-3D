"""Agent 工具审计结论 → 日志级别 / 中文状态（runtime 与 MCP 共用，叶子模块避免依赖链）。"""

from __future__ import annotations

#: 结论四态。写审计 ``status``，也是日志里区分「下发 ≠ 生效」的唯一依据。
OUTCOME_SUCCESS = "success"
OUTCOME_UNVERIFIED = "unverified"
OUTCOME_FAILED = "failed"
OUTCOME_BLOCKED = "blocked"

AUDIT_OUTCOME_STATUS: dict[str, tuple[str, str]] = {
    OUTCOME_SUCCESS: ("success", "成功"),
    OUTCOME_UNVERIFIED: ("warning", "已下发未确认"),
    OUTCOME_FAILED: ("error", "失败"),
    OUTCOME_BLOCKED: ("warning", "已拦截"),
}


def audit_outcome_status(outcome: str) -> tuple[str, str]:
    return AUDIT_OUTCOME_STATUS.get(outcome, ("info", "已完成"))


__all__ = ["AUDIT_OUTCOME_STATUS", "OUTCOME_BLOCKED", "OUTCOME_FAILED", "OUTCOME_SUCCESS", "OUTCOME_UNVERIFIED", "audit_outcome_status"]
