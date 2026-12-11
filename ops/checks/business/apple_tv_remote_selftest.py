#!/usr/bin/env python3
"""Apple TV 遥控通道自检。

覆盖：
- 遥控实体定位：platform=apple_tv 且 device_id 相同的 ``remote.*``，唯一命中才用；
- 待机顺序：先 ``remote.send_command suspend`` 再 ``media_player.turn_off``；
- 遥控实体状态 ``on → off`` 才标记 verified，拿不到确认返回 sent_unconfirmed；
- 唤醒：先 ``remote.send_command wakeup`` 再 ``media_player.turn_on``；
- 普通电视的待机请求被拒（待机对非 Apple TV 等于断电）。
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

from homeos.backend.src.domains.device_profile.appletv import AppleTvMixin

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


class FakeTools(AppleTvMixin):
    def __init__(
        self,
        *,
        kind: str = "apple_tv",
        remote_state: str = "on",
        turn_off_state: str = "off",
        remote_confirm: bool = True,
    ) -> None:
        self.calls: list[tuple[str, str, str, dict]] = []
        self._kind = kind
        self._states = {"media_player.living": "on", "remote.living": remote_state}
        self._turn_off_state = turn_off_state
        self._remote_confirm = remote_confirm

    def _entity_of(self, entity_id: str) -> dict[str, Any] | None:
        state = self._states.get(entity_id)
        return {"entity_id": entity_id, "state": state, "attributes": {}} if state else None

    def _profile_of(self, _entity_id: str) -> Any:
        return SimpleNamespace(kind=self._kind, confirmed=True, confidence=1.0)

    async def _call(self, domain: str, service: str, entity_id: str, data: dict) -> dict[str, Any]:
        self.calls.append((domain, service, entity_id, data))
        if service == "turn_off":
            self._states[entity_id] = self._turn_off_state
        if service == "send_command" and data.get("command") == ["suspend"] and self._remote_confirm:
            self._states[entity_id] = "off"
        return {"success": True, "verified": False}

    async def _sleep(self, _seconds: float) -> None:
        return None

    async def _fetch_entity_registry(self) -> list[dict[str, Any]]:
        return [
            {"entity_id": "media_player.living", "platform": "apple_tv", "device_id": "dev-1"},
            {"entity_id": "remote.living", "platform": "apple_tv", "device_id": "dev-1"},
            {"entity_id": "remote.other", "platform": "apple_tv", "device_id": "dev-2"},
        ]


tools = FakeTools()
remote = asyncio.run(tools._find_apple_tv_remote("media_player.living"))
check("唯一遥控实体", remote == "remote.living")

# 两个遥控候选：不敢猜，返回空
class TwoRemotes(FakeTools):
    async def _fetch_entity_registry(self) -> list[dict[str, Any]]:
        return [
            {"entity_id": "media_player.living", "platform": "apple_tv", "device_id": "dev-1"},
            {"entity_id": "remote.a", "platform": "apple_tv", "device_id": "dev-1"},
            {"entity_id": "remote.b", "platform": "apple_tv", "device_id": "dev-1"},
        ]


check("多个遥控候选不猜", asyncio.run(TwoRemotes()._find_apple_tv_remote("media_player.living")) == "")
check("非本机 platform 不算", asyncio.run(FakeTools()._find_apple_tv_remote("media_player.other")) == "")

# 待机：先遥控 suspend 再 turn_off，且确认后 verified
tools = FakeTools(remote_state="on", turn_off_state="off")
result = asyncio.run(tools.suspend_tv("media_player.living"))
check("待机成功", result["success"] is True)
check("待机命令顺序", [call[1] for call in tools.calls] == ["send_command", "turn_off"])
check("遥控命令为 suspend", tools.calls[0][3]["command"] == ["suspend"])
check("待机已确认", result["verified"] is True)

# 遥控未掉电：仍返回 accepted 但标记未确认
tools = FakeTools(remote_state="on", turn_off_state="off", remote_confirm=False)
unconfirmed = asyncio.run(tools.suspend_tv("media_player.living"))
check("未确认时标记 phase", unconfirmed.get("phase") == "sent_unconfirmed")

# 普通电视：拒绝
plain = FakeTools(kind="tv")
rejected = asyncio.run(plain.suspend_tv("media_player.living"))
check("非 Apple TV 拒绝待机", rejected["success"] is False and not plain.calls)

# 唤醒：先 wakeup 再 turn_on
wake_tools = FakeTools(remote_state="off")
wake_tools._states["media_player.living"] = "off"


async def fast_ready(_seconds: float) -> None:
    wake_tools._states["media_player.living"] = "on"


wake_tools._sleep = fast_ready  # type: ignore[method-assign]
error = asyncio.run(wake_tools._wake_tv("media_player.living", "YouTube"))
check("唤醒成功", error is None)
check("唤醒命令顺序", [call[1] for call in wake_tools.calls] == ["send_command", "turn_on"])
check("遥控命令为 wakeup", wake_tools.calls[0][3]["command"] == ["wakeup"])

def main() -> int:
    print(f"Apple TV 遥控自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
