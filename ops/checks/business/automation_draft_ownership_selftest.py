#!/usr/bin/env python3
"""自动化草案归属校验自检（内存 SQLite）。

草案是「待确认的家规」：确认后会把设备动作写进计划任务。没有归属校验时，任何已登录
账号只要拿到 draft id（或枚举 ``GET /automation/drafts?sessionKey=…``，其中 sessionKey
由调用方自己给）就能**读取、改写、导出到 HA、拆分**别人创建的规则。

上一轮只补了 get / list / discard / prepare_apply，遗漏了 revise / set_targets /
export / split —— 这里把四条路径一起钉住，避免「不能读、但能改」这种半开口子。
"""

from __future__ import annotations

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

import json
from datetime import UTC, datetime, timedelta

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from homeos.backend.src.domains.automation.drafts import AutomationDraftService
from homeos.backend.src.domains.automation.schema import AutomationDraft, AutomationDraftRevision
from homeos.backend.src.platform.core.db.database import Base

OWNER = "user-owner"
OTHER = "user-other"

_SPEC = {
    "targets": [{"entityId": "light.kitchen", "name": "厨房灯"}],
    "action": {"service": "light.turn_on"},
    "triggers": [{"type": "time", "at": "22:30"}],
    "intentSummary": "每天 22:30 开厨房灯",
}


def make_service() -> tuple[AutomationDraftService, Session]:
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    session = Session(engine)
    # service 自己开 session；这里只用一个长期 session 造数据。
    return AutomationDraftService(lambda: Session(engine)), session


def seed(session: Session, *, principal: str | None, draft_id: str = "draft-1") -> str:
    session.add(
        AutomationDraft(
            id=draft_id,
            status="READY",
            raw_prompt="每天22:30开厨房灯",
            origin_session_key="sess-1",
            origin_principal_id=principal,
            identity_strength="STRONG" if principal else "NONE",
            expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=1),
        )
    )
    session.add(
        AutomationDraftRevision(
            draft_id=draft_id,
            rev_seq=1,
            spec_json=json.dumps(_SPEC, ensure_ascii=False),
            spec_hash="x" * 64,
            preview_json=json.dumps({"intentSummary": _SPEC["intentSummary"]}, ensure_ascii=False),
        )
    )
    session.commit()
    return draft_id


def test_read_paths_reject_other_principal() -> None:
    service, session = make_service()
    seed(session, principal=OWNER)

    check("get：别人读不到", service.get_draft("draft-1", OTHER) is None)
    check("get：本人能读到", service.get_draft("draft-1", OWNER) is not None)
    check("list：别人看不到", service.list_drafts(None, 50, OTHER) == [])
    check("list：本人能看到", len(service.list_drafts(None, 50, OWNER)) == 1)


def test_mutation_paths_reject_other_principal() -> None:
    """revise / set_targets 必须同样拒绝：只堵读路径等于「不能读、但能改」。"""
    service, session = make_service()
    seed(session, principal=OWNER)

    other = service.revise_draft("draft-1", {"intentSummary": "被改掉了"}, principal_id=OTHER)
    check("revise：别人改不了", other.get("success") is False, str(other))

    targets = service.set_targets("draft-1", ["light.study"], principal_id=OTHER)
    check("set_targets：别人改不了目标", targets.get("success") is False, str(targets))

    # 本人能改，且确实落库（证明拒绝的是归属而不是「功能坏了」）。
    mine = service.revise_draft("draft-1", {"intentSummary": "本人改的"}, principal_id=OWNER)
    check("revise：本人可以改", mine.get("success") is True, str(mine))


def test_discard_rejects_other_principal() -> None:
    service, session = make_service()
    seed(session, principal=OWNER)
    result = service.discard("draft-1", OTHER)
    check("discard：别人删不掉", result.get("success") is False, str(result))
    check("discard 后草案仍在", service.get_draft("draft-1", OWNER) is not None)


def test_export_and_split_reject_other_principal() -> None:
    service, session = make_service()
    seed(session, principal=OWNER)

    exported = service.prepare_ha_export("draft-1", OTHER)
    check("export-ha：别人导不出", exported.get("ok") is False, str(exported))
    check("export-ha：原因为 not_found", exported.get("reason") == "not_found", str(exported))

    split = service.split_draft("draft-1", OTHER)
    check("split：别人拆不了", split.get("ok") is False, str(split))

    check("export-ha：本人可以导出", service.prepare_ha_export("draft-1", OWNER).get("ok") is True)


def test_apply_rejects_other_principal() -> None:
    service, session = make_service()
    seed(session, principal=OWNER)
    prepared = service.prepare_apply("draft-1", OTHER)
    check("apply：别人落不了地", prepared.get("ok") is False, str(prepared))
    check("apply：原因为 not_found（不泄露草案存在）", prepared.get("reason") == "not_found", str(prepared))


def test_legacy_draft_without_owner_stays_accessible() -> None:
    """历史草案（``origin_principal_id`` 为空）不能被新校验锁死。

    升级前创建的草案没有归属字段；如果一律拒绝，老用户的待确认草案会在升级后
    全部消失且无法清理。
    """
    service, session = make_service()
    seed(session, principal=None)
    check("无主草案仍可读", service.get_draft("draft-1", OTHER) is not None)
    check("无主草案仍出现在列表", len(service.list_drafts(None, 50, OTHER)) == 1)


def test_internal_calls_without_principal_unrestricted() -> None:
    """内部调用（不传 principal）不受限：后台扫描、清理、Agent 未绑定身份等路径。"""
    service, session = make_service()
    seed(session, principal=OWNER)
    check("不传 principal 时不限制", service.get_draft("draft-1") is not None)


def main() -> int:
    test_read_paths_reject_other_principal()
    test_mutation_paths_reject_other_principal()
    test_discard_rejects_other_principal()
    test_export_and_split_reject_other_principal()
    test_apply_rejects_other_principal()
    test_legacy_draft_without_owner_stays_accessible()
    test_internal_calls_without_principal_unrestricted()
    report("自动化草案归属")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
