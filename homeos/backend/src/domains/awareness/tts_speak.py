"""统一 HA TTS 播报服务（对齐 ``ha-connector/tts-speak.service.ts``）。

智能顾问 / 告警 / 手动触发共用，按音箱类型选择最佳 TTS 路径并逐级降级：

1. Xiaomi Home 官方集成（``media_player`` stem 以 ``xiaomi_cn_`` 开头）→ ``notify``/``text`` 的
   ``play_text`` 实体（参数为 ``["文本"]`` JSON 字符串）；
2. HA ``tts.speak`` 服务（需解析可用 tts 实体，优先非 cloud）；
3. Xiaomi Miot Auto 集成（``xiaomi_miot.intelligent_speaker``）；
4. 默认 tts 引擎（不指定 entity_id 的 ``tts.speak``，仅当不是 Xiaomi Home 音箱时）。

任一路径成功即返回；全部失败时返回汇总错误。配置变更（``external`` / ``voice`` 段）失效缓存。
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any

from ...platform.core.http.errors import api_error, bad_request

logger = logging.getLogger("homeos.awareness.tts")

#: 播报去重表上限：超过后先清过期项，仍然超限就丢最早的一条
_COOLDOWN_MAX_ENTRIES = 500


def _cooldown_key(text: str) -> str:
    """把播报文本归一成去重键：忽略空白与标点差异，同义内容不重复出声。"""
    return "".join(
        ch for ch in str(text or "") if not ch.isspace() and ch not in "，。！？、,.!?;；:："
    )[:120]



class TtsSpeakService:
    """统一 TTS 播报服务。"""

    def __init__(self, app_config: Any, ha_connector: Any) -> None:
        self._app_config = app_config
        self._ha_connector = ha_connector
        #: 缓存的 TTS 实体 ID（None=未查询，False=无可用，str=已找到）
        self._cached_tts_entity: str | bool | None = None
        #: Xiaomi Home play_text 实体缓存：mediaPlayer stem → entity_id / None
        self._cached_xiaomi_home_play_text: dict[str, str | None] = {}
        #: 自动播报去重：归一化文本 → 上次播报的 monotonic 时刻
        self._spoken_at: dict[str, float] = {}

    # 配置
    def _external(self) -> dict[str, Any]:
        value = self._app_config.get("external")
        return value if isinstance(value, dict) else {}

    def _voice(self) -> dict[str, Any]:
        value = self._app_config.get("voice")
        return value if isinstance(value, dict) else {}

    def _other(self) -> dict[str, Any]:
        value = self._app_config.get("other")
        return value if isinstance(value, dict) else {}

    def enabled(self) -> bool:
        """播报总开关：``voice.ttsEnabled`` 缺省开启（与前端 ``ttsEnabled !== false`` 同口径）。

        这里必须由后端也判一次：前端的对话链路会自己看开关，但**后端发起**的
        建议 / 告警播报（``advisor_usage._queue_speak`` → ``tts.speak`` 事件）绕开了前端，
        不判就会出现「关掉总开关，音箱照样说话」。
        """
        return self._voice().get("ttsEnabled") is not False

    def output_mode(self) -> str:
        """播报输出方式：``local`` 本机 / ``ha`` 音箱 / ``auto`` 有终端在线时本机优先。"""
        raw = str(self._voice().get("ttsOutputMode") or "ha").strip().lower()
        return raw if raw in ("local", "ha", "auto") else "ha"

    def speak_cooldown_min(self) -> float:
        """自动播报去重窗口（分钟）；0 表示不限制。"""
        raw = self._other().get("speakCooldownMin")
        # 未配置（``None``）就是「不去重」，直接返回 0：让它落到 ``float(None)`` 再靠
        # except 兜住，会让「没配这一项」和「配错了」共用同一条 WARNING —— 前者是常态，
        # 天天告警只会把真正的脏配置埋掉。
        if raw is None:
            return 0.0
        try:
            return max(0.0, float(raw))
        except (TypeError, ValueError):
            # 配置里写成 "5分钟" 之类的脏值：按「不去重」处理，并留一条可排查的日志，
            # 否则用户会以为去重开关失效而没有线索。
            logger.warning("播报去重窗口配置非法，按 0（不去重）处理: %r", raw, exc_info=True)
            return 0.0

    def should_announce(self, text: str) -> tuple[bool, str]:
        """自动播报去重：同一内容在 ``other.speakCooldownMin`` 分钟内只播一次。

        返回 ``(是否放行, 跳过原因)``。计时是**进程内**的（多 worker 部署各自计时），
        与既有的事件冷却（``notification`` 的 ``is_in_cooldown``）同级别精度 —— 目标是
        「同一句建议不连珠炮」，不是严格的全局配额。
        """
        minutes = self.speak_cooldown_min()
        key = _cooldown_key(text)
        if minutes <= 0 or not key:
            return True, ""
        now = time.monotonic()
        window = minutes * 60
        last = self._spoken_at.get(key)
        if last is not None and now - last < window:
            return False, "cooldown"
        if len(self._spoken_at) >= _COOLDOWN_MAX_ENTRIES:
            for stale_key, at in list(self._spoken_at.items()):
                if now - at >= window:
                    self._spoken_at.pop(stale_key, None)
            if len(self._spoken_at) >= _COOLDOWN_MAX_ENTRIES:
                self._spoken_at.pop(next(iter(self._spoken_at)), None)
        self._spoken_at[key] = now
        return True, ""

    def release_announce(self, text: str) -> None:
        """播报失败时归还去重名额，避免一次失败把整个窗口的机会吃掉。"""
        self._spoken_at.pop(_cooldown_key(text), None)

    def get_configured_media_player(self) -> str:
        """配置的默认 TTS 播报实体 ID（单个，可能为空字符串）。"""
        return str(self._external().get("ttsMediaPlayerId") or "").strip()

    def get_configured_media_players(self) -> list[str]:
        """配置的 TTS 播报实体 ID 列表（优先数组，回退单个，元素 trim）。"""
        external = self._external()
        ids = external.get("ttsMediaPlayerIds")
        ids = ids if isinstance(ids, list) else []
        fallback = str(external.get("ttsMediaPlayerId") or "").strip()
        if ids:
            return [str(item) for item in ids if str(item or "").strip()]
        return [fallback] if fallback else []

    def clear_cache(self) -> None:
        """失效 TTS 实体与 Xiaomi Home play_text 实体缓存。"""
        self._cached_tts_entity = None
        self._cached_xiaomi_home_play_text.clear()

    def on_config_updated(self, sections: Any) -> None:
        """配置变更事件处理：``external`` 或 ``voice`` 段变更时失效缓存。"""
        if isinstance(sections, list) and any(s in ("external", "voice") for s in sections):
            self.clear_cache()

    # 播报入口
    async def speak(self, message: str, opts: dict[str, Any] | None = None) -> dict[str, Any]:
        """向单个默认音箱播报文本。"""
        text = str(message or "").strip()
        if not text:
            return {"success": False, "message": "播报内容为空"}
        media_player = str((opts or {}).get("mediaPlayer") or "").strip() or self.get_configured_media_player()
        if not media_player:
            # 结果里已经带了「去设置里填写音箱」的提示，日志再刷 WARNING 只是重复；
            # 真正排查没声音时开 DEBUG 即可。
            logger.debug("TTS 跳过播报：未配置播报音箱（%s）", text[:24])
            return {
                "success": False,
                "message": "未配置 TTS 播报音箱，请在设置 → 语音中填写默认播报音箱",
            }
        return await self._speak_to_single(media_player, text)

    async def speak_to_multiple(
        self, message: str, opts: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        """向多个音箱并行播报文本（部分成功时 message 描述成功数量）。"""
        text = str(message or "").strip()
        if not text:
            return {"success": False, "message": "播报内容为空"}
        players_opt = (opts or {}).get("mediaPlayers")
        if isinstance(players_opt, list):
            media_players = [str(p) for p in players_opt if str(p or "").strip()]
        else:
            media_players = self.get_configured_media_players()
        if not media_players:
            # 结果里已经带了「去设置里填写音箱」的提示，日志再刷 WARNING 只是重复；
            # 真正排查没声音时开 DEBUG 即可。
            logger.debug("TTS 跳过播报：未配置播报音箱（%s）", text[:24])
            return {
                "success": False,
                "message": "未配置 TTS 播报音箱，请在设置 → 语音中填写默认播报音箱",
            }

        # 逐音箱隔离失败：一个音箱或 HA 抖动不该让整场广播变成 500，也不该留下没人 await
        # 的兄弟协程（它们会在接口已经返回失败之后继续出声）。
        results = await asyncio.gather(
            *(self._speak_to_single(player_id, text) for player_id in media_players),
            return_exceptions=True,
        )
        normalised: list[dict[str, Any]] = []
        for item in results:
            # 必须用 ``BaseException`` 而不是 ``Exception``：``gather(return_exceptions=True)``
            # 在子任务被取消时返回 ``CancelledError``，它不是 ``Exception`` 的子类，
            # 漏判会让下面的 ``r.get(...)`` 对异常对象调用而抛 AttributeError。
            if isinstance(item, BaseException):
                logger.warning("TTS 单音箱播报异常: %s", item)
                normalised.append({"success": False, "message": str(item)})
                continue
            normalised.append(item)
        results = normalised
        success_count = sum(1 for r in results if r.get("success"))
        if success_count == 0:
            errors = "；".join(str(r.get("message")) for r in results if r.get("message"))
            return {"success": False, "message": errors or "TTS 播报失败"}
        if success_count < len(media_players):
            logger.warning("TTS 部分成功:%s/%s", success_count, len(media_players))
        return {"success": True, "message": f"已播报到 {success_count} 个音箱"}

    async def _speak_to_single(self, media_player: str, text: str) -> dict[str, Any]:
        voice_lang = str(self._voice().get("language") or "zh-CN").strip()
        service_data: dict[str, Any] = {
            "message": text,
            "media_player_entity_id": media_player,
        }
        if voice_lang:
            service_data["language"] = voice_lang
        errors: list[str] = []

        # 路径 1：Xiaomi Home 官方集成
        if self._is_xiaomi_home_speaker(media_player):
            try:
                await self._speak_via_xiaomi_home(media_player, text)
                logger.info("TTS 已播报 [Xiaomi Home → %s]", media_player)
                return {"success": True, "message": "已播报"}
            except Exception as exc:
                errors.append(f"小米官方集成: {exc}")

        # 路径 2：HA tts 域 speak 服务
        try:
            tts_entity = await self._resolve_tts_entity()
        except Exception as exc:
            # 解析失败（HA 不可达）必须落在这个音箱自己的失败里：抛出去会让整个
            # gather 中断，其它音箱的协程变成没人 await 的孤儿。
            errors.append(f"tts 实体解析失败: {exc}")
            tts_entity = ""
        if tts_entity:
            try:
                await self._ha_connector.call_service_via_rest(
                    "tts", "speak", tts_entity, service_data, 30_000
                )
                logger.info("TTS 已播报 [%s → %s]", tts_entity, media_player)
                return {"success": True, "message": "已播报"}
            except Exception as exc:
                errors.append(f"tts 实体 {tts_entity}: {exc}")

        # 路径 3：Xiaomi Miot Auto 集成
        if self._is_xiaomi_miot_speaker(media_player):
            try:
                await self._speak_via_xiaomi_miot(media_player, text)
                logger.info("TTS 已播报 [Xiaomi Miot → %s]", media_player)
                return {"success": True, "message": "已播报"}
            except Exception as exc:
                errors.append(f"Xiaomi Miot: {exc}")

        # 路径 4：默认 tts 引擎（仅当不是 Xiaomi Home 音箱时，避免重复尝试）
        if not self._is_xiaomi_home_speaker(media_player):
            try:
                await self._ha_connector.call_service_via_rest(
                    "tts", "speak", None, service_data, 30_000
                )
                logger.info("TTS 已播报 [默认引擎 → %s]", media_player)
                return {"success": True, "message": "已播报"}
            except Exception as exc:
                errors.append(f"默认 TTS → {media_player}: {exc}")

        detail = "；".join(errors)
        logger.warning("TTS 播报失败: %s", detail)
        return {"success": False, "message": detail or "TTS 播报失败"}

    # 音箱类型判定
    @staticmethod
    def _media_player_stem(media_player: str) -> str:
        stem = str(media_player or "")
        if stem.lower().startswith("media_player."):
            stem = stem[len("media_player.") :]
        return stem.lower()

    def _is_xiaomi_home_speaker(self, media_player: str) -> bool:
        return self._media_player_stem(media_player).startswith("xiaomi_cn_")

    def _is_xiaomi_miot_speaker(self, media_player: str) -> bool:
        stem = self._media_player_stem(media_player)
        if stem.startswith("xiaomi_cn_"):
            return False
        return "xiaomi" in stem or "xiaoai" in stem

    # 各路径实现
    async def _speak_via_xiaomi_home(self, media_player: str, text: str) -> None:
        """小米官方集成播报：notify/text 域 ``play_text`` 实体，参数为 ``["文本"]``。"""
        payload = json.dumps([text], ensure_ascii=False)
        play_text_entity = await self._resolve_xiaomi_home_play_text_entity(media_player)
        if not play_text_entity:
            bad_request(api_error("TTS_XIAOMI_PLAY_TEXT_NOT_FOUND"))
        if play_text_entity.startswith("notify."):
            await self._ha_connector.call_service_via_rest(
                "notify", "send_message", play_text_entity, {"message": payload}, 30_000
            )
            return
        await self._ha_connector.call_service_via_rest(
            "text", "set_value", play_text_entity, {"value": payload}, 30_000
        )

    async def _resolve_xiaomi_home_play_text_entity(self, media_player: str) -> str | None:
        """在 notify / text 域匹配同时含 stem 与 ``play_text`` 的实体（带缓存）。"""
        stem = self._media_player_stem(media_player)
        if stem in self._cached_xiaomi_home_play_text:
            return self._cached_xiaomi_home_play_text.get(stem)

        def _match_play_text(entity_id: str) -> bool:
            lowered = str(entity_id).lower()
            return stem in lowered and "play_text" in lowered

        notifies = await self._ha_connector.fetch_entities_by_domain("notify")
        notify_entity = next(
            (e.get("entity_id") for e in notifies if _match_play_text(str(e.get("entity_id") or ""))),
            None,
        )
        if notify_entity:
            self._cached_xiaomi_home_play_text[stem] = notify_entity
            return notify_entity

        texts = await self._ha_connector.fetch_entities_by_domain("text")
        text_entity = next(
            (e.get("entity_id") for e in texts if _match_play_text(str(e.get("entity_id") or ""))),
            None,
        )
        self._cached_xiaomi_home_play_text[stem] = text_entity
        return text_entity

    async def _speak_via_xiaomi_miot(self, media_player: str, text: str) -> None:
        await self._ha_connector.call_service_via_rest(
            "xiaomi_miot",
            "intelligent_speaker",
            None,
            {"entity_id": media_player, "text": text, "execute": False},
            30_000,
        )

    async def _resolve_tts_entity(self) -> str | None:
        """解析可用 tts 实体（优先非 cloud），带缓存。"""
        if self._cached_tts_entity is not None:
            return self._cached_tts_entity if isinstance(self._cached_tts_entity, str) else None
        entities = await self._ha_connector.fetch_entities_by_domain("tts")
        preferred = next(
            (e for e in entities if "cloud" not in str(e.get("entity_id") or "")), None
        ) or next((e for e in entities if e.get("entity_id")), None)
        entity_id = str(preferred.get("entity_id")) if preferred else None
        self._cached_tts_entity = entity_id or False
        return entity_id


__all__ = ["TtsSpeakService"]
