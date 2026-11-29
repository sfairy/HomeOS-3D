#!/usr/bin/env python3
"""智能管家工具链准入与上下文一致性自检。

覆盖两条 P1：

1. ``media_control`` 的扩展动作（点歌 / 打开电视应用）在 ``_control_device`` 的
   ACL 校验**之前**就 return 了 —— 「未绑定执行身份」的 MCP 网关与受限房间账号
   都能点歌、开电视，且不留控制审计。
2. LLM 工具循环先把**全部** ``tool_calls`` 追加进上下文、再过滤执行。混合批里被过滤
   的 id 永远等不到 tool 回复，下一轮被上游判为「缺少 tool 结果」而 400，设备其实
   已经被控制过了。
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.domains.agent.providers.llm_provider_interface import LlmToolCall
from homeos.backend.src.domains.agent.runtime.service_support import _filter_effective_calls
from homeos.backend.src.domains.agent.tools.home_tools_entities import HomeToolsEntitiesMixin

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


class FakeMediaTools:
    """只实现准入闸门依赖的两个方法。"""

    def __init__(self, *, allow: bool = True, restrictions: list[str] | None = None) -> None:
        self.allow = allow
        self.restrictions = restrictions
        self.checked: list[dict[str, Any]] = []

    async def _assert_actor_may_control(self, _actor: Any, dto: dict[str, Any]) -> dict[str, Any]:
        self.checked.append(dict(dto))
        return {"ok": self.allow} if self.allow else {"ok": False, "message": "无权控制该设备"}

    def _read_restrictions(self, _actor: Any) -> list[str] | None:
        return self.restrictions


def gate(owner: Any, actor: Any, action: str, target: str = "") -> Any:
    """调用未绑定方法验证准入闸门；``owner`` 只提供闸门读到的两个方法。

    标 ``Any`` 是如实的：它既不是也不是一个 ``HomeToolsEntitiesMixin``（那需要整条
    工具依赖链）。把替身 cast 成 mixin 会让检查以为这里有真实的命令通道。
    """
    return asyncio.run(HomeToolsEntitiesMixin._assert_media_actor(owner, actor, action, target))


def test_media_requires_actor() -> None:
    owner = FakeMediaTools()
    result = gate(owner, None, "play_music", "media_player.living")
    check("无执行身份时点歌被拒绝", isinstance(result, dict) and result.get("blocked") is True, str(result))
    check("无执行身份时不发起 ACL 查询", owner.checked == [], str(owner.checked))

    tv = gate(owner, None, "open_tv_app", "media_player.tv")
    check("无执行身份时开电视应用被拒绝", isinstance(tv, dict) and tv.get("blocked") is True, str(tv))


def test_media_entity_target_goes_through_acl() -> None:
    owner = FakeMediaTools(allow=True)
    actor = SimpleNamespace(user_id="u1", username="alice")
    check("有身份且有权时放行", gate(owner, actor, "play_music", "media_player.living") is None)
    check(
        "ACL 查询带上了目标实体",
        bool(owner.checked) and owner.checked[0]["entity_id"] == "media_player.living",
        str(owner.checked),
    )
    check("ACL 查询按媒体域校验", owner.checked[0]["domain"] == "media_player", str(owner.checked))

    denied = FakeMediaTools(allow=False)
    result = gate(denied, actor, "open_tv_app", "media_player.other_room")
    check("ACL 拒绝时返回 blocked", isinstance(result, dict) and result.get("blocked") is True, str(result))
    check("拒绝结果带原始原因", result.get("message") == "无权控制该设备", str(result))


def test_media_area_scope_fails_closed_for_restricted_actor() -> None:
    actor = SimpleNamespace(user_id="u1", username="alice")
    restricted = FakeMediaTools(restrictions=["area:study"])
    result = gate(restricted, actor, "play_music", "")
    check("受限账号按房间点歌被拒绝", isinstance(result, dict) and result.get("blocked") is True, str(result))

    unrestricted = FakeMediaTools(restrictions=None)
    check("不受限账号按房间点歌放行", gate(unrestricted, actor, "play_music", "") is None)


def test_media_search_is_read_only() -> None:
    owner = FakeMediaTools()
    actor = SimpleNamespace(user_id="u1", username="alice")
    check("搜索不控制设备，有身份即可", gate(owner, actor, "search_music", "") is None)
    check("搜索不触发控制 ACL", owner.checked == [], str(owner.checked))


def test_filter_effective_calls_invariant() -> None:
    """追加进上下文的集合必须与真正执行/回填 tool 回复的集合一致。"""
    # 用 ``LlmToolCall`` 真实类型构造：只有三个字段，构造成本极低，且能保证替身与
    # 生产代码的字段名永远对齐（``SimpleNamespace`` 拼错字段不会报错）。
    mixed: list[Any] = [
        LlmToolCall(id="call-1", name="control_device", arguments={"entity_id": "light.a", "service": "turn_on"}),
        LlmToolCall(id="call-2", name="control_device", arguments={}),  # 缺 entity_id
        LlmToolCall(id="call-3", name="get_home_status", arguments={}),
    ]
    kept = _filter_effective_calls(mixed)
    ids = [call.id for call in kept]
    check("混合批丢掉缺参的控制调用", ids == ["call-1", "call-3"], str(ids))

    all_invalid: list[Any] = [LlmToolCall(id="call-9", name="control_room", arguments={})]
    fallback = _filter_effective_calls(all_invalid)
    check("全部被过滤时退回原列表（保证 id 都有回复）", [c.id for c in fallback] == ["call-9"])


def main() -> int:
    test_media_requires_actor()
    test_media_entity_target_goes_through_acl()
    test_media_area_scope_fails_closed_for_restricted_actor()
    test_media_search_is_read_only()
    test_filter_effective_calls_invariant()
    print(f"智能管家工具准入自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
