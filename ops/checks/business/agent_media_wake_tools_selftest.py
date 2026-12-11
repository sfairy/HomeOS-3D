#!/usr/bin/env python3
"""智能管家新增工具自检：按房间的媒体传输 / 最近入库 / 唤醒词管理。

覆盖：
- 房间内唯一「正在播放」的音乐设备才会被选中；多台要求澄清、零台明确失败、
  电视（``media_content_type=video``）不参与、读路径 ACL 过滤；
- 最近入库按 movie / tv 过滤，limit 夹取；
- 唤醒词写操作仅管理员，读操作在网关缺失时回退本机镜像。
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

from homeos.backend.src.domains.agent.tools.entities import HomeToolsEntitiesMixin
from homeos.backend.src.domains.agent.tools.voice import HomeToolsVoiceMixin

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


class FakeStore:
    def __init__(self, entities: dict[str, dict[str, Any]]) -> None:
        self._entities = entities

    def get(self, entity_id: str):
        return self._entities.get(entity_id)

    def get_all(self):
        return list(self._entities.values())


class FakeAreas:
    def __init__(self, areas: list[Any]) -> None:
        self._areas = areas

    async def find_all(self):
        return list(self._areas)


def media_tools(entities: dict[str, dict[str, Any]], areas: list[Any], restrictions=None) -> Any:
    tools = HomeToolsEntitiesMixin()
    tools._state_store = FakeStore(entities)
    tools._area_service = FakeAreas(areas)
    tools._read_restrictions = lambda _actor: restrictions  # type: ignore[method-assign]
    return tools


def area(id_: str, name: str, entity_ids: list[str]) -> Any:
    return SimpleNamespace(id=id_, name=name, entities=[SimpleNamespace(entity_id=eid) for eid in entity_ids])


def state(entity_id: str, value: str, content_type: str = "music") -> dict[str, Any]:
    return {"entity_id": entity_id, "state": value, "attributes": {"media_content_type": content_type}}


# ── 房间音乐定位 ────────────────────────────────────────────
playing = {"media_player.living": state("media_player.living", "playing")}
tools = media_tools(playing, [area("living", "客厅", ["media_player.living"])])
entity_id, error = asyncio.run(tools._room_media_entity("pause", {"area_name": "客厅"}, None))
check("唯一播放中的设备被选中", error is None and entity_id == "media_player.living")

idle = {"media_player.living": state("media_player.living", "idle")}
tools = media_tools(idle, [area("living", "客厅", ["media_player.living"])])
_entity_id, error = asyncio.run(tools._room_media_entity("pause", {"area_name": "客厅"}, None))
check("无播放中设备时明确失败", error is not None and "没有检测到" in str(error.get("message")))

two = {
    "media_player.a": state("media_player.a", "playing"),
    "media_player.b": state("media_player.b", "paused"),
}
tools = media_tools(two, [area("living", "客厅", ["media_player.a", "media_player.b"])])
_entity_id, error = asyncio.run(tools._room_media_entity("stop", {"area_id": "living"}, None))
check("多台要求澄清", error is not None and error.get("clarification") is True)

video = {"media_player.tv": state("media_player.tv", "playing", "video")}
tools = media_tools(video, [area("living", "客厅", ["media_player.tv"])])
_entity_id, error = asyncio.run(tools._room_media_entity("pause", {"area_id": "living"}, None))
check("电视不当作音乐设备", error is not None and "没有检测到" in str(error.get("message")))

restricted = media_tools(playing, [area("living", "客厅", ["media_player.living"])], restrictions=["light."])
_entity_id, error = asyncio.run(restricted._room_media_entity("pause", {"area_id": "living"}, None))
check("读路径 ACL 过滤", error is not None)

# ── 最近入库 ───────────────────────────────────────────────
class FakeMedia:
    def list_arrivals(self, limit: int = 50):
        return [
            {"title": "沙丘", "season": "", "tmdbId": 1, "posterUrl": "", "arrivedAt": "2026-01-01"},
            {"title": "三体", "season": "S1", "tmdbId": 2, "posterUrl": "", "arrivedAt": "2026-01-02"},
        ][:limit]


tools = media_tools({}, [])
tools._media_service = FakeMedia()
movies = tools._media_list_recent_arrivals({"media_type": "movie"})
check("按电影过滤", movies["count"] == 1 and movies["items"][0]["title"] == "沙丘")
tvs = tools._media_list_recent_arrivals({"media_type": "tv"})
check("按剧集过滤", tvs["count"] == 1 and tvs["items"][0]["mediaType"] == "tv")
tools._media_service = None
check("媒体服务缺失时明确失败", tools._media_list_recent_arrivals({}).get("success") is False)

# ── 唤醒词管理 ─────────────────────────────────────────────
class FakeGateway:
    def __init__(self) -> None:
        self.calls: list[tuple[str, Any]] = []
        self.snapshot = {"words": ["小智"], "version": 3, "gatewayId": "gw-1"}

    def read(self):
        return dict(self.snapshot)

    def update(self, action: str, words: Any):
        self.calls.append((action, words))
        merged = list(words) if action == "replace" else [*self.snapshot["words"], *words]
        self.snapshot = {**self.snapshot, "words": merged, "version": self.snapshot["version"] + 1}
        return dict(self.snapshot)


class FakeAppConfig:
    def get(self, section: str):
        return {"wakeWords": ["本机词"], "wakeWordsVersion": 9} if section == "voice" else {}


gateway = FakeGateway()
voice = HomeToolsVoiceMixin()
voice._wake_words = gateway
voice._app_config = FakeAppConfig()

admin = SimpleNamespace(role="ADMIN")
member = SimpleNamespace(role="MEMBER")

listed = asyncio.run(voice._manage_wake_words({"action": "list"}, member))
check("读唤醒词所有人可用", listed["success"] and listed["words"] == ["小智"])

blocked = asyncio.run(voice._manage_wake_words({"action": "add", "words": ["小爱"]}, member))
check("非管理员不能改词表", blocked.get("blocked") is True and not gateway.calls)

unbound = asyncio.run(voice._manage_wake_words({"action": "add", "words": ["小爱"]}, None))
check("未绑定执行身份不能改词表", unbound.get("blocked") is True and not gateway.calls)

added = asyncio.run(voice._manage_wake_words({"action": "add", "words": ["小爱"]}, admin))
check("管理员追加词表", added["success"] and gateway.calls == [("add", ["小爱"])])

# 网关缺失：读操作回退本机镜像
offline = HomeToolsVoiceMixin()
offline._wake_words = None
offline._app_config = FakeAppConfig()
snapshot = asyncio.run(offline._manage_wake_words({"action": "list"}, admin))
check("网关缺失回退本机镜像", snapshot["success"] and snapshot["source"] == "local")
missing_gateway = asyncio.run(offline._manage_wake_words({"action": "replace", "words": ["小智"]}, admin))
check("网关缺失时拒绝写入", missing_gateway["success"] is False)

def main() -> int:
    print(f"管家媒体与唤醒词自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
