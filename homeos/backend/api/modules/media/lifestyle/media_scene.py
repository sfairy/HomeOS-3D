"""影音播放列表服务（``MediaSceneService``）。"""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger("homeos.system.lifestyle.media")


class MediaSceneService:
    """影音播放列表管理：持久化每个播放器的队列与当前曲目。"""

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


async def _maybe_await(value: Any) -> Any:
    if hasattr(value, "__await__"):
        return await value
    return value


__all__ = ["MediaSceneService"]
