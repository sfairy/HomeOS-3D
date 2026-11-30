#!/usr/bin/env python3
"""控制结果判据（``ControlOutcome``）自检。

回归背景：响应里有 ``success`` / ``ok`` / ``pending`` / ``queued`` / ``verified`` 多个
字段，六个消费方各读各的 —— 于是同一次下发在快路径被判「已执行」、在审计里是「失败」，
用户听到「好的，已关灯」而灯还亮着。

这里钉住唯一定义：**只有 ``applied`` 才算生效**；``queued`` / ``verified is False`` /
``rejected`` 都不算；工具结果若没有 ``verified`` 字段（场景 / 家庭模式）则退回 ``success``。
"""

from __future__ import annotations

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.proxy.outcome import (
    outcome_from_envelope,
    outcome_from_tool_result,
)


def test_envelope_confirmed() -> None:
    o = outcome_from_envelope(
        {"success": True, "verified": True, "verification": {"reason": "state_confirmed"}}
    )
    check('已确认 → applied', o.applied and o.verified is True)
    check('已确认 → 文案「已执行」', o.user_message() == "已执行")


def test_envelope_queued_not_applied() -> None:
    o = outcome_from_envelope({"success": True, "queued": True, "pending": True, "verified": None})
    check('排队 → 不算 applied', not o.applied)
    check('排队 → needs_retry', o.needs_retry)
    check('排队 → 文案含排队', "排队" in o.user_message())


def test_envelope_verified_false_not_applied() -> None:
    o = outcome_from_envelope(
        {"success": True, "verified": False, "verification": {"reason": "state_mismatch"}}
    )
    check('明确未生效 → 不算 applied', not o.applied)
    check('明确未生效 → 原因透传', o.reason == "state_mismatch")
    check('明确未生效 → 文案说明未变化', "未变化" in o.user_message())


def test_envelope_unverified_not_applied() -> None:
    o = outcome_from_envelope({"success": True, "verified": None})
    check('未确认 → 不算 applied', not o.applied)
    check('未确认 → 文案「等待确认」', "等待" in o.user_message())


def test_tool_result_without_verified_falls_back_to_success() -> None:
    """场景 / 家庭模式类工具只回 success：不能一律判失败。"""
    check('无 verified + success → applied', outcome_from_tool_result({"success": True}).applied)
    check('无 verified + 失败 → 不 applied', not outcome_from_tool_result({"success": False}).applied)


def test_tool_result_with_verified_is_strict() -> None:
    check('verified=None → 不 applied', not outcome_from_tool_result({"success": True, "verified": None}).applied)
    check('verified=False → 不 applied', not outcome_from_tool_result({"success": True, "verified": False}).applied)
    check('verified=True → applied', outcome_from_tool_result({"success": True, "verified": True}).applied)


def test_invalid_payloads() -> None:
    check('非 dict → 不 applied', not outcome_from_envelope(None).applied)
    check('非 dict 工具结果 → 不 applied', not outcome_from_tool_result(None).applied)


def main() -> int:
    test_envelope_confirmed()
    test_envelope_queued_not_applied()
    test_envelope_verified_false_not_applied()
    test_envelope_unverified_not_applied()
    test_tool_result_without_verified_falls_back_to_success()
    test_tool_result_with_verified_is_strict()
    test_invalid_payloads()
    report('控制结果判据')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
