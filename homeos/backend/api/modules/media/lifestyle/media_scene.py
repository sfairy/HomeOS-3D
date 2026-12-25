"""影音场景服务（对齐 ``MediaSceneService``）。"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

from ....platform.runtime.concurrency import gather_map

logger = logging.getLogger("homeos.system.lifestyle.media")

#: 场景预设 ID → 是否自动打开播放器
PRESETS: list[dict[str, Any]] = [
    {"id": "movie", "label": "观影", "opensPlayer": True},
    {"id": "music", "label": "音乐", "opensPlayer": True},
    {"id": "party", "label": "派对", "opensPlayer": True},
    {"id": "gaming", "label": "游戏", "opensPlayer": True},
    {"id": "morning", "label": "晨间", "opensPlayer": False},
    {"id": "sleep", "label": "睡眠", "opensPlayer": False},
    {"id": "off", "label": "关闭", "opensPlayer": False},
]

#: 一次场景下发里同时最多几个 HA 调用在飞。与 ``HA_ENTITY_FETCH_CONCURRENCY`` 同档：再高不会更快（HA 的 control_pool 与 httpx 连接池都会排队），只会挤占其它实时请求。
MEDIA_SCENE_CONCURRENCY = 8


@dataclass(frozen=True)
class _ServiceStep:
    """「对一组设备下发同一个服务调用」——场景表的最小单位。"""

    domain: str
    #: "lights"（灯光）或 "players"（媒体播放器）
    targets: str
    service: str
    data: dict[str, Any]


@dataclass(frozen=True)
class _PresetPlan:
    """一个预设 = 一串顺序确定的步骤 + 尾部可选的多房间同步 + 面向用户的动作摘要。"""

    steps: tuple[_ServiceStep, ...]
    actions: tuple[str, ...]
    group_sync: bool = False


#: 预设 ID → 下发计划。顺序即语义（睡眠先暂停媒体再关灯），不要按领域重排。
PRESET_PLANS: dict[str, _PresetPlan] = {
    "movie": _PresetPlan(
        steps=(
            _ServiceStep("light", "lights", "turn_on", {"brightness_pct": 10}),
            _ServiceStep("media_player", "players", "volume_set", {"volume_level": 0.5}),
        ),
        actions=("灯光调暗至10%", "媒体音量50%"),
    ),
    "music": _PresetPlan(
        steps=(
            _ServiceStep("light", "lights", "turn_on", {"brightness_pct": 60}),
            _ServiceStep("media_player", "players", "volume_set", {"volume_level": 0.4}),
        ),
        actions=("灯光60%", "媒体音量40%"),
    ),
    "party": _PresetPlan(
        steps=(
            _ServiceStep(
                "light",
                "lights",
                "turn_on",
                {"brightness_pct": 100, "effect": "colorloop"},
            ),
            _ServiceStep("media_player", "players", "volume_set", {"volume_level": 0.7}),
        ),
        actions=("灯光全亮+流光", "媒体音量70%", "多房间同步"),
        group_sync=True,
    ),
    "gaming": _PresetPlan(
        steps=(
            _ServiceStep(
                "light",
                "lights",
                "turn_on",
                {"brightness_pct": 80, "rgb_color": [120, 90, 220]},
            ),
            _ServiceStep("media_player", "players", "volume_set", {"volume_level": 0.6}),
        ),
        actions=("灯光80%+冷色氛围", "媒体音量60%"),
    ),
    "morning": _PresetPlan(
        steps=(
            _ServiceStep(
                "light",
                "lights",
                "turn_on",
                {"brightness_pct": 100, "color_temp": 400},
            ),
            _ServiceStep("media_player", "players", "volume_set", {"volume_level": 0.3}),
        ),
        actions=("灯光全亮暖白", "媒体音量30%"),
    ),
    "sleep": _PresetPlan(
        steps=(
            _ServiceStep("media_player", "players", "media_pause", {}),
            _ServiceStep("light", "lights", "turn_off", {}),
        ),
        actions=("暂停媒体", "关闭灯光"),
    ),
    "off": _PresetPlan(
        steps=(_ServiceStep("media_player", "players", "turn_off", {}),),
        actions=("关闭所有媒体设备",),
    ),
}


class MediaSceneService:
    """影音场景编排：灯光 / 媒体播放器统一入口。"""

    def __init__(self, ha_connector: Any, app_config: Any) -> None:
        self._ha_connector = ha_connector
        self._app_config = app_config
        #: 播放器 entity_id → { items, index }
        self._playlists: dict[str, dict[str, Any]] = {}

    # 生命周期
    def start(self) -> None:
        """对齐 ``onModuleInit``：从 appConfig.mediaPlaylists 恢复播放列表。"""
        stored = self._app_config.get("mediaPlaylists") or {}
        if not isinstance(stored, dict):
            return
        for player, playlist in stored.items():
            items = (playlist or {}).get("items") if isinstance(playlist, dict) else None
            if (
                isinstance(items, list)
                and items
                and all(isinstance(item, dict) for item in items)
            ):
                index = playlist.get("index", 0)
                if not isinstance(index, int) or isinstance(index, bool) or not 0 <= index < len(items):
                    index = 0
                self._playlists[str(player)] = {"items": items, "index": index}

    async def _persist_playlists(self) -> None:
        out = {
            player: {"items": pl["items"], "index": pl["index"]}
            for player, pl in self._playlists.items()
        }
        try:
            await _maybe_await(self._app_config.update({"mediaPlaylists": out}))
        except Exception as err:
            logger.warning("播放列表持久化失败: %s", err)

    # 场景
    def list_presets(self) -> list[dict[str, Any]]:
        return [dict(preset) for preset in PRESETS]

    async def apply_scene(
        self, preset: str, opts: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        options = opts or {}
        players = options.get("mediaPlayers") or await self._all_players()
        lights: list[str] = options.get("lights") or []
        errors: list[dict[str, Any]] = []

        # 预设 = 表项，不再是一条条 for 循环：步骤本身按「灯光先、播放器后」等语义排列，单步内部对同组设备并发下发（串行会让延迟随设备数线性增长）。
        plan = PRESET_PLANS.get(preset)
        if plan is not None:
            for step in plan.steps:
                errors += await self._apply_step(step, lights, players)
            if plan.group_sync:
                sync = await self.group_sync(players)
                if not sync.get("ok") and sync.get("errors"):
                    errors += sync["errors"]
        # 未知 preset 保持旧行为：不下发、不报错，仍返回播放器快照。
        actions = list(plan.actions) if plan is not None else []

        player_states = await self._snapshot_players(players)
        logger.info("影音场景[%s]已应用: %s", preset, ",".join(actions))
        # ``ok`` 与 playlist API 同口径：有任一步 HA 失败即诚实标 false，不假装全成功。
        result: dict[str, Any] = {
            "ok": not errors,
            "preset": preset,
            "players": players,
            "lights": lights,
            "actions": actions,
            "playerStates": player_states,
        }
        if errors:
            result["errors"] = errors
        return result

    async def _apply_step(
        self, step: _ServiceStep, lights: list[str], players: list[str]
    ) -> list[dict[str, Any]]:
        """对一组设备并发下发同一个服务调用；失败项按设备顺序返回。"""
        targets = lights if step.targets == "lights" else players
        if not targets:
            return []

        async def call(entity_id: str, _index: int) -> dict[str, Any]:
            return await self._safe(step.domain, step.service, entity_id, step.data)

        results = await gather_map(targets, call, limit=MEDIA_SCENE_CONCURRENCY)
        errors: list[dict[str, Any]] = []
        for result in results:
            errors += _collect(result)
        return errors

    async def _snapshot_players(self, players: list[str]) -> list[dict[str, Any]]:
        """并发拉取播放器状态；结果顺序与 ``players`` 一致，失败/无状态的跳过。"""

        async def fetch(entity_id: str, _index: int) -> dict[str, Any] | None:
            entity = await self._ha_connector.fetch_entity_state(entity_id)
            if not entity:
                return None
            attrs = entity.get("attributes") or {}
            state_entry: dict[str, Any] = {
                "entity_id": entity_id,
                "state": entity.get("state"),
            }
            if attrs.get("media_title") is not None:
                state_entry["media_title"] = attrs.get("media_title")
            if attrs.get("volume_level") is not None:
                state_entry["volume_level"] = attrs.get("volume_level")
            return state_entry

        rows = await gather_map(
            players, fetch, limit=MEDIA_SCENE_CONCURRENCY, return_exceptions=True
        )
        states: list[dict[str, Any]] = []
        for row in rows:
            if isinstance(row, dict):
                states.append(row)
            elif isinstance(row, BaseException):
                logger.debug("媒体播放器状态拉取跳过: %s", row)
        return states

    # 播放列表
    async def start_playlist(self, player: str, items: list[dict[str, Any]]) -> dict[str, Any]:
        if not items:
            return {"ok": False, "reason": "播放列表为空"}
        self._playlists[player] = {"items": items, "index": 0}
        await self._persist_playlists()
        play_result = await self._play_current(player)
        result: dict[str, Any] = {
            "ok": play_result["ok"],
            "player": player,
            "total": len(items),
        }
        if play_result.get("error") is not None:
            result["error"] = play_result["error"]
        return result

    async def next_track(self, player: str) -> dict[str, Any]:
        playlist = self._playlists.get(player)
        if playlist is None:
            return {"ok": False, "reason": "没有活动的播放列表"}
        previous = playlist["index"]
        playlist["index"] = (playlist["index"] + 1) % len(playlist["items"])
        play_result = await self._play_current(player)
        if play_result.get("ok"):
            await self._persist_playlists()
        else:
            playlist["index"] = previous
        result: dict[str, Any] = {
            "ok": play_result["ok"],
            "index": playlist["index"],
            "current": playlist["items"][playlist["index"]],
        }
        if play_result.get("error") is not None:
            result["error"] = play_result["error"]
        return result

    def get_playlist(self, player: str) -> dict[str, Any] | None:
        return self._playlists.get(player)

    # 多房间同步
    async def group_sync(self, players: list[str]) -> dict[str, Any]:
        if len(players) < 2:
            return {"ok": False, "reason": "至少需要 2 个播放器"}
        master, slaves = players[0], players[1:]
        result = await self._safe("media_player", "join", master, {"group_members": slaves})
        out: dict[str, Any] = {"ok": result["ok"], "master": master, "slaves": slaves}
        if not result["ok"]:
            out["errors"] = [result]
        return out

    async def unjoin(self, players: list[str]) -> dict[str, Any]:
        async def call(entity_id: str, _index: int) -> dict[str, Any]:
            return await self._safe("media_player", "unjoin", entity_id, {})

        results = await gather_map(players, call, limit=MEDIA_SCENE_CONCURRENCY)
        errors: list[dict[str, Any]] = []
        for result in results:
            errors += _collect(result)
        out: dict[str, Any] = {"ok": not errors, "players": players}
        if errors:
            out["errors"] = errors
        return out

    # 内部
    async def _play_current(self, player: str) -> dict[str, Any]:
        playlist = self._playlists.get(player)
        if playlist is None:
            return {"ok": False, "error": "无播放列表"}
        items = playlist.get("items")
        index = playlist.get("index")
        if (
            not isinstance(items, list)
            or not items
            or not all(isinstance(item, dict) for item in items)
            or not isinstance(index, int)
            or isinstance(index, bool)
            or not 0 <= index < len(items)
        ):
            return {"ok": False, "error": "播放列表配置无效"}
        item = items[index]
        result = await self._safe(
            "media_player",
            "play_media",
            player,
            {
                "media_content_id": item.get("mediaContentId"),
                "media_content_type": item.get("mediaContentType"),
            },
        )
        if result["ok"]:
            logger.info(
                "播放列表 %s: %s (%s/%s)",
                player,
                item.get("title") or item.get("mediaContentId"),
                playlist["index"] + 1,
                len(playlist["items"]),
            )
        return {"ok": result["ok"], "error": result.get("error")}

    async def _all_players(self) -> list[str]:
        try:
            entities = await self._ha_connector.fetch_entities_by_domain("media_player")
            return [str(entity.get("entity_id")) for entity in entities]
        except Exception as err:
            logger.warning("获取 media_player 列表失败: %s", err)
            return []

    async def _safe(
        self, domain: str, service: str, entity_id: str, data: dict[str, Any]
    ) -> dict[str, Any]:
        """调用 HA 服务，异常转为 ``{ok: False, error}`` 由调用方聚合。"""
        try:
            await self._ha_connector.call_service(domain, service, entity_id, data)
            return {"ok": True, "domain": domain, "service": service, "entityId": entity_id}
        except Exception as err:
            logger.debug("媒体动作失败 [%s.%s %s]: %s", domain, service, entity_id, err)
            return {
                "ok": False,
                "domain": domain,
                "service": service,
                "entityId": entity_id,
                "error": str(err),
            }


def _collect(result: dict[str, Any]) -> list[dict[str, Any]]:
    """成功返回空列表，失败返回单元素列表（对齐 Nest ``if (!r.ok) errors.push(r)``）。"""
    return [] if result["ok"] else [result]


async def _maybe_await(value: Any) -> Any:
    if hasattr(value, "__await__"):
        return await value
    return value


__all__ = ["PRESETS", "MediaSceneService"]
