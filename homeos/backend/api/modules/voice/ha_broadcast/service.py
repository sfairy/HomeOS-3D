"""HA 媒体音箱广播服务（对齐 ``ha-media-announce.service.js``）。

职责：配置文件持久化、LAN 音频直链解析、实体发现与日夜音量、TTS 缓存合成、
经命令代理向 ``media_player`` 下发播报并在播报后恢复原音量 / 原播放状态。
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import os
import re
import socket
import time
from datetime import UTC, datetime
from typing import Any

from .config_store import (
    DEFAULT_DAY_VOLUME,
    DEFAULT_NIGHT_VOLUME,
    BroadcastConfigError,
    BroadcastConfigStore,
    clamp_volume,
    normalize_origin,
)
from .target_resolver import resolve_targets as _resolve_targets
from ....platform.runtime.background import spawn_background

logger = logging.getLogger("homeos.voice.ha_broadcast")

DEFAULT_TEST_TEXT = "你好，这是一条来自 HomeOS 的广播试听测试。"
#: 播报后恢复的兜底等待（毫秒），以及最长等待（毫秒）。
MIN_RESTORE_DELAY_MS = 3500
MAX_RESTORE_DELAY_MS = 30_000
PLAY_MEDIA_TIMEOUT_MS = 45_000

_APPLE_APPS = ("tv", "facetime", "youtube", "infuse", "netflix", "app store")
_APPLE_TV_RE = re.compile(r"apple\s*tv|appletv")


def is_music_assistant_entity(entity: dict[str, Any] | None) -> bool:
    """Music Assistant 实体：``app_id == music_assistant`` 或带 ``mass_player_type``。"""
    if not isinstance(entity, dict):
        return False
    attrs = entity.get("attributes")
    if not isinstance(attrs, dict):
        return False
    return attrs.get("app_id") == "music_assistant" or bool(attrs.get("mass_player_type"))


def is_private_ipv4(host: str) -> bool:
    """仅接受 ``10.*`` / ``192.168.*`` / ``172.16–31.*`` 私网 IPv4。"""
    try:
        ip = ipaddress.ip_address(host.strip())
    except ValueError:
        return False
    if not isinstance(ip, ipaddress.IPv4Address):
        return False
    octets = ip.packed
    return octets[0] == 10 or (octets[0] == 192 and octets[1] == 168) or (
        octets[0] == 172 and 16 <= octets[1] <= 31
    )


def _format_broadcast_error(raw_message: str) -> str:
    if "failed to init decoder" in raw_message.lower():
        return "该原生 HA 音箱解码器不支持当前 TTS 音频格式，建议改用带「MA 推荐」标识的同类音箱实体。"
    return raw_message


def _local_ipv4_addresses() -> list[str]:
    """收集本机非回环 IPv4（psutil 可用时优先，否则回退 getaddrinfo / UDP 出口探测）。"""
    candidates: list[str] = []
    try:
        import psutil  # pyright: ignore[reportMissingModuleSource]  # 可选依赖

        for addrs in psutil.net_if_addrs().values():
            for addr in addrs:
                if addr.family == socket.AF_INET and not str(addr.address).startswith("127."):
                    if str(addr.address) not in candidates:
                        candidates.append(str(addr.address))
    except Exception:  # 可选依赖缺失 / 枚举失败即回退
        logger.debug("psutil 网卡枚举失败，回退 getaddrinfo", exc_info=True)
    if not candidates:
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
                raw = info[4][0]
                if isinstance(raw, str) and raw and not raw.startswith("127.") and raw not in candidates:
                    candidates.append(raw)
        except OSError:
            pass
    # UDP connect 不发包，只让内核选出口地址；补全 getaddrinfo 只返回回环的情况。
    try:
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            probe.connect(("8.8.8.8", 80))
            raw = probe.getsockname()[0]
            if isinstance(raw, str) and raw and not raw.startswith("127.") and raw not in candidates:
                candidates.append(raw)
        finally:
            probe.close()
    except OSError:
        pass
    return candidates


def _get(obj: Any, *names: str, default: Any = None) -> Any:
    for name in names:
        if isinstance(obj, dict) and name in obj:
            return obj[name]
        if hasattr(obj, name):
            return getattr(obj, name)
    return default


class HaMediaAnnounceService:
    """HA 媒体音箱广播服务。"""

    def __init__(
        self,
        state_store: Any = None,
        command_proxy: Any = None,
        tts_service: Any = None,
        data_dir: Any = None,
        *,
        device_profiles: Any = None,
        entity_area: Any = None,
        store: BroadcastConfigStore | None = None,
    ) -> None:
        self._state_store = state_store
        self._command_proxy = command_proxy
        self._tts_service = tts_service
        self._device_profiles = device_profiles
        self._entity_area = entity_area
        self._store = store or BroadcastConfigStore(data_dir)
        self._observed_lan_base_url: str | None = None
        self._restore_timers: dict[str, asyncio.Task[Any]] = {}
        self._saved_snapshots: dict[str, dict[str, Any]] = {}
        self._entity_gen: dict[str, int] = {}

    # ── 配置 / LAN 地址 ──
    def read_file_config(self) -> dict[str, Any]:
        return self._store.read()

    @property
    def config_file_path(self) -> Any:
        return self._store.file_path

    def observe_request_origin(self, request: Any) -> None:
        if request is None:
            return
        headers = getattr(request, "headers", None)
        try:
            proto_header = headers.get("x-forwarded-proto") if headers is not None else None
        except Exception:
            proto_header = None
        url = getattr(request, "url", None)
        fallback_proto = getattr(url, "scheme", None) or "http"
        proto = str(proto_header or fallback_proto).split(",")[0].strip().lower()
        if proto != "http":
            return
        try:
            host_header = headers.get("host") if headers is not None else None
        except Exception:
            host_header = None
        if not isinstance(host_header, str) or not host_header:
            return
        host_part = host_header.split(",")[0].strip()
        hostname = host_part.split(":")[0].strip()
        if hostname and is_private_ipv4(hostname):
            self._observed_lan_base_url = f"http://{host_part}"

    def resolve_lan_base_url(self) -> dict[str, Any]:
        cfg = self.read_file_config()
        # 每次重新读配置：PUT /settings 后立即生效。
        if cfg.get("lanBaseUrl"):
            url = str(cfg["lanBaseUrl"]).rstrip("/")
            return {"url": url, "source": "configured", "needsAttention": url.startswith("https://")}
        env_url = (os.environ.get("AURA_LAN_URL") or os.environ.get("LAN_BASE_URL") or "").strip().rstrip("/")
        if env_url:
            return {"url": env_url, "source": "env", "needsAttention": env_url.startswith("https://")}
        if self._observed_lan_base_url:
            return {"url": self._observed_lan_base_url, "source": "observed", "needsAttention": False}
        try:
            port = int(os.environ.get("PORT") or 8125)
        except ValueError:
            port = 8125
        if port <= 0:
            port = 8125
        candidates = _local_ipv4_addresses()
        preferred = (
            next((ip for ip in candidates if ip.startswith("192.168.")), None)
            or next((ip for ip in candidates if ip.startswith("10.")), None)
            or (candidates[0] if candidates else "127.0.0.1")
        )
        return {
            "url": f"http://{preferred}:{port}",
            "source": "auto",
            "needsAttention": preferred.startswith("172.") or preferred == "127.0.0.1",
        }

    def update_settings(self, input_data: Any) -> dict[str, Any]:
        if not isinstance(input_data, dict) or "lanBaseUrl" not in input_data:
            raise BroadcastConfigError("请提供有效的 lanBaseUrl")
        value = input_data.get("lanBaseUrl")
        cfg = self.read_file_config()
        if value is None or value == "":
            cfg["lanBaseUrl"] = None
        elif isinstance(value, str):
            cfg["lanBaseUrl"] = normalize_origin(value)
        else:
            raise BroadcastConfigError("请提供有效的 lanBaseUrl")
        self._store.write(cfg)
        resolved = self.resolve_lan_base_url()
        return {
            "lanBaseUrl": cfg.get("lanBaseUrl"),
            "resolvedLanBaseUrl": resolved["url"],
            "lanBaseUrlSource": resolved["source"],
            "lanBaseUrlNeedsAttention": resolved["needsAttention"],
        }

    # ── 区域 / 实体 ──
    async def _load_area_context(self) -> tuple[dict[str, str], dict[str, str]]:
        areas_by_id: dict[str, str] = {}
        entity_area_map: dict[str, str] = {}
        entity_area = self._entity_area
        if entity_area is None:
            return areas_by_id, entity_area_map
        try:
            ensure = getattr(entity_area, "ensure_loaded", None)
            if callable(ensure):
                import inspect

                result = ensure()
                if inspect.isawaitable(result):
                    await result
            getter = getattr(entity_area, "get_cached_ha_areas", None)
            raw_areas = getter() if callable(getter) else []
            for area in raw_areas if isinstance(raw_areas, list) else []:
                if not isinstance(area, dict):
                    continue
                area_id = str(area.get("area_id") or area.get("id") or "").strip()
                if not area_id:
                    continue
                name = str(area.get("name") or area_id).strip() or area_id
                areas_by_id[area_id] = name
            by_area = getattr(entity_area, "get_entity_ids_by_area_id", None)
            if callable(by_area):
                for area_id in list(areas_by_id):
                    raw_entities = by_area(area_id)
                    for entity_id in raw_entities if isinstance(raw_entities, list) else []:
                        text = str(entity_id or "")
                        if text.startswith("media_player."):
                            entity_area_map[text] = area_id
        except Exception as exc:
            logger.warning("Failed to load area mappings for media_player: %s", exc)
        return areas_by_id, entity_area_map

    async def load_area_context(self) -> tuple[dict[str, str], dict[str, str]]:
        return await self._load_area_context()

    def _get_entity(self, entity_id: str) -> dict[str, Any] | None:
        store = self._state_store
        if store is None:
            return None
        getter = getattr(store, "get", None)
        if callable(getter):
            value = getter(entity_id)
            return value if isinstance(value, dict) else None
        getter = getattr(store, "get_by_id", None)
        if callable(getter):
            value = getter(entity_id)
            return value if isinstance(value, dict) else None
        return None

    def _get_all_media_players(self) -> list[dict[str, Any]]:
        store = self._state_store
        if store is None:
            return []
        getter = getattr(store, "get_all", None)
        if not callable(getter):
            return []
        try:
            rows = getter("media_player")
            return list(rows) if isinstance(rows, list) else []
        except Exception:
            return []

    def _profile_kind(self, entity_id: str) -> str | None:
        profiles = self._device_profiles
        if profiles is None:
            return None
        getter = getattr(profiles, "getProfileKind", None) or getattr(profiles, "get_profile_kind", None) or getattr(profiles, "kind_of", None)
        if not callable(getter):
            return None
        try:
            value = getter(entity_id)
            return str(value) if isinstance(value, str) else None
        except Exception:
            return None

    def is_video_display_entity(self, entity: dict[str, Any] | None) -> bool:
        if not isinstance(entity, dict):
            return False
        if is_music_assistant_entity(entity):
            return False
        entity_id = str(entity.get("entity_id") or "")
        kind = self._profile_kind(entity_id)
        if kind in ("apple_tv", "tv"):
            return True
        if kind in ("speaker", "receiver"):
            return False
        raw_attrs = entity.get("attributes")
        attrs: dict[str, Any] = raw_attrs if isinstance(raw_attrs, dict) else {}
        if str(attrs.get("device_class") or "").strip().lower() == "tv":
            return True
        raw_sources = attrs.get("source_list")
        sources = (
            [str(value).strip().lower() for value in raw_sources] if isinstance(raw_sources, list) else []
        )
        if "app store" in sources:
            return True
        name = str(attrs.get("friendly_name") or entity_id).lower()
        matched = [app for app in _APPLE_APPS if app in sources]
        return bool(_APPLE_TV_RE.search(name)) and len(matched) >= 2

    def _tts_engine_voice(self) -> tuple[str, str]:
        tts = self._tts_service
        if tts is None:
            return "edge", ""
        options = None
        getter = getattr(tts, "options", None)
        if callable(getter):
            try:
                options = getter()
            except Exception:
                options = None
        engine = str(_get(options, "engine", default="edge") or "edge")
        voice = str(_get(options, "voice", default="") or "")
        return engine, voice

    async def list_config(self) -> dict[str, Any]:
        file_cfg = self.read_file_config()
        resolved = self.resolve_lan_base_url()
        areas_by_id, entity_area_map = await self._load_area_context()
        saved_by_id = {str(item["entityId"]): item for item in file_cfg.get("speakers") or []}
        seen: set[str] = set()
        speakers: list[dict[str, Any]] = []
        for entity in self._get_all_media_players():
            if not isinstance(entity, dict):
                continue
            entity_id = str(entity.get("entity_id") or "")
            if not entity_id:
                continue
            saved = saved_by_id.get(entity_id)
            if not (saved and saved.get("enabled")) and self.is_video_display_entity(entity):
                continue
            seen.add(entity_id)
            raw_attrs = entity.get("attributes")
            attrs: dict[str, Any] = raw_attrs if isinstance(raw_attrs, dict) else {}
            attr_area_id = str(attrs.get("area_id") or "").strip() or None
            saved_area_id = saved.get("areaId") if saved else None
            area_id = saved_area_id or entity_area_map.get(entity_id) or attr_area_id or None
            attr_area_name = str(attrs.get("area_name") or "").strip() or None
            if area_id:
                area_name = (
                    areas_by_id.get(area_id)
                    or (attr_area_name if attr_area_id == area_id else None)
                    or (saved.get("roomLabel") if saved else None)
                    or None
                )
            else:
                area_name = (saved.get("roomLabel") if saved else None) or None
            volume_level = attrs.get("volume_level")
            speakers.append(
                {
                    "entityId": entity_id,
                    "enabled": bool(saved.get("enabled")) if saved else False,
                    "areaId": area_id,
                    "roomLabel": saved.get("roomLabel") if saved else None,
                    "dayVolume": saved.get("dayVolume", DEFAULT_DAY_VOLUME) if saved else DEFAULT_DAY_VOLUME,
                    "nightVolume": saved.get("nightVolume", DEFAULT_NIGHT_VOLUME) if saved else DEFAULT_NIGHT_VOLUME,
                    "quietHoursMuted": bool(saved.get("quietHoursMuted")) if saved else False,
                    "restoreAfterPlay": bool(saved.get("restoreAfterPlay", True)) if saved else True,
                    "friendlyName": str(attrs.get("friendly_name") or entity_id),
                    "state": str(entity.get("state") or "unknown"),
                    "areaName": area_name,
                    "volumeLevel": volume_level
                    if isinstance(volume_level, (int, float)) and not isinstance(volume_level, bool)
                    else None,
                    "available": entity.get("state") != "unavailable",
                    "isMusicAssistant": is_music_assistant_entity(entity),
                }
            )
        for saved in file_cfg.get("speakers") or []:
            entity_id = str(saved.get("entityId") or "")
            if not entity_id or entity_id in seen:
                continue
            area_id = saved.get("areaId") or entity_area_map.get(entity_id) or None
            area_name = (areas_by_id.get(area_id) if area_id else None) or saved.get("roomLabel") or None
            speakers.append(
                {
                    **saved,
                    "areaId": area_id,
                    "friendlyName": saved.get("roomLabel") or entity_id,
                    "state": "unavailable",
                    "areaName": area_name,
                    "volumeLevel": None,
                    "available": False,
                    "isMusicAssistant": False,
                }
            )
        speakers.sort(
            key=lambda item: (
                0 if item.get("enabled") else 1,
                0 if item.get("isMusicAssistant") else 1,
                str(item.get("friendlyName") or "").casefold(),
            )
        )
        tts_engine, tts_voice = self._tts_engine_voice()
        return {
            "lanBaseUrl": file_cfg.get("lanBaseUrl"),
            "resolvedLanBaseUrl": resolved["url"],
            "lanBaseUrlSource": resolved["source"],
            "lanBaseUrlNeedsAttention": resolved["needsAttention"],
            "ttsEngine": tts_engine,
            "ttsVoice": tts_voice,
            "speakers": speakers,
        }

    async def upsert_speaker(self, entity_id: str, patch: Any) -> dict[str, Any]:
        ident = str(entity_id or "").strip()
        if not ident.startswith("media_player.") or len(ident) > 160:
            raise BroadcastConfigError("无效的 media_player 实体 ID")
        if patch is None:
            patch = {}
        if not isinstance(patch, dict):
            raise BroadcastConfigError("无效的音箱配置")
        cfg = self.read_file_config()
        areas_by_id, entity_area_map = await self._load_area_context()
        speakers = list(cfg.get("speakers") or [])
        existing_idx = next(
            (index for index, item in enumerate(speakers) if item.get("entityId") == ident), -1
        )
        if existing_idx >= 0:
            base = dict(speakers[existing_idx])
        else:
            base = {
                "entityId": ident,
                "enabled": False,
                "areaId": entity_area_map.get(ident),
                "roomLabel": None,
                "dayVolume": DEFAULT_DAY_VOLUME,
                "nightVolume": DEFAULT_NIGHT_VOLUME,
                "quietHoursMuted": False,
                "restoreAfterPlay": True,
            }
        if "enabled" in patch:
            if not isinstance(patch["enabled"], bool):
                raise BroadcastConfigError("enabled 必须是布尔值")
            base["enabled"] = patch["enabled"]
        if "areaId" in patch:
            value = patch["areaId"]
            if value is None or value == "":
                base["areaId"] = None
            elif isinstance(value, str) and len(value.strip()) <= 96:
                base["areaId"] = value.strip() or None
        if "roomLabel" in patch:
            value = patch["roomLabel"]
            if value is None or value == "":
                base["roomLabel"] = None
            elif isinstance(value, str) and len(value.strip()) <= 32:
                base["roomLabel"] = value.strip() or None
        if "dayVolume" in patch:
            base["dayVolume"] = clamp_volume(patch["dayVolume"], base["dayVolume"])
        if "nightVolume" in patch:
            base["nightVolume"] = clamp_volume(patch["nightVolume"], base["nightVolume"])
        if "quietHoursMuted" in patch:
            if not isinstance(patch["quietHoursMuted"], bool):
                raise BroadcastConfigError("quietHoursMuted 必须是布尔值")
            base["quietHoursMuted"] = patch["quietHoursMuted"]
        if "restoreAfterPlay" in patch:
            if not isinstance(patch["restoreAfterPlay"], bool):
                raise BroadcastConfigError("restoreAfterPlay 必须是布尔值")
            base["restoreAfterPlay"] = patch["restoreAfterPlay"]
        if existing_idx >= 0:
            speakers[existing_idx] = base
        else:
            speakers.append(base)
        cfg["speakers"] = speakers
        self._store.write(cfg)
        return {
            **base,
            "areaName": (
                areas_by_id.get(str(base.get("areaId")))
                if base.get("areaId")
                else None
            )
            or base.get("roomLabel")
            or None,
        }

    async def resolve_targets(self, input_data: dict[str, Any]) -> list[dict[str, Any]]:
        scope = input_data.get("targetScope", input_data.get("target_scope", ""))
        if scope == "member":
            return []
        cfg = self.read_file_config()
        areas_by_id, entity_area_map = await self._load_area_context()
        return _resolve_targets(
            config=cfg,
            target_scope=str(scope or ""),
            target_room=input_data.get("targetRoom", input_data.get("target_room")),
            origin_area_id=input_data.get("originAreaId", input_data.get("origin_area_id")),
            origin_room_name=input_data.get("originRoomName", input_data.get("origin_room_name")),
            areas=input_data.get("areas") or [],
            areas_by_id=areas_by_id,
            entity_area_map=entity_area_map,
            get_entity=self._get_entity,
        )

    # ── 音量 / 播报 / 恢复 ──
    @staticmethod
    def get_target_volume(speaker: dict[str, Any], now: datetime | None = None) -> float:
        current = now or datetime.now(UTC)
        if current.tzinfo is None:
            current = current.replace(tzinfo=UTC)
        bj_hour = (current.astimezone(UTC).hour + 8) % 24
        return speaker.get("dayVolume", DEFAULT_DAY_VOLUME) if 8 <= bj_hour < 21 else speaker.get(
            "nightVolume", DEFAULT_NIGHT_VOLUME
        )

    async def _call_service(
        self,
        *,
        domain: str,
        service: str,
        entity_id: str,
        service_data: dict[str, Any] | None = None,
        timeout_ms: int | None = None,
    ) -> Any:
        dto = {
            "domain": domain,
            "service": service,
            "entity_id": entity_id,
            "service_data": dict(service_data or {}),
        }
        result = await self._command_proxy.call_service(dto, timeout_ms=timeout_ms)
        if isinstance(result, dict) and result.get("success") is False:
            raise RuntimeError(str(result.get("message") or "HA 服务调用失败"))
        return result

    async def broadcast(self, input_data: dict[str, Any]) -> dict[str, Any]:
        targets = list(input_data.get("targets") or [])
        if not targets:
            return {"delivered": [], "offline": [], "failed": []}
        clean_text = str(input_data.get("text") or "").strip()
        prefix_raw = input_data.get("prefix")
        prefix = str(prefix_raw).strip() if isinstance(prefix_raw, str) else ""
        spoken_text = f"{prefix}，{clean_text}" if prefix else clean_text
        tts = self._tts_service
        if tts is None:
            return {
                "delivered": [],
                "offline": [],
                "failed": [target["entityId"] for target in targets],
                "error": "TTS 文本为空，无法生成语音。",
            }
        try:
            options = None
            getter = getattr(tts, "options", None)
            if callable(getter):
                try:
                    options = getter()
                except Exception:
                    options = None
            tts_result = await tts.synthesize_to_cache(spoken_text, options)
            if tts_result is None:
                return {
                    "delivered": [],
                    "offline": [],
                    "failed": [target["entityId"] for target in targets],
                    "error": "TTS 文本为空，无法生成语音。",
                }
        except Exception as exc:
            message = str(getattr(exc, "message", None) or exc)
            logger.warning("HA media broadcast TTS synthesis failed: %s", message)
            return {
                "delivered": [],
                "offline": [],
                "failed": [target["entityId"] for target in targets],
                "error": message,
            }
        lan_base_url = str(self.resolve_lan_base_url()["url"]).rstrip("/")
        audio_url = f"{lan_base_url}{_get(tts_result, 'tts_url', 'ttsUrl', default='')}"
        estimated_duration_ms = int(_get(tts_result, "estimated_duration_ms", "estimatedDurationMs", default=0) or 0)
        restore_delay_ms = min(max(estimated_duration_ms + 2500, MIN_RESTORE_DELAY_MS), MAX_RESTORE_DELAY_MS)
        await_playback = input_data.get("awaitPlayback") is True
        results = await asyncio.gather(
            *[
                self.play_on_speaker(target, audio_url, restore_delay_ms, await_playback)
                for target in targets
            ],
            return_exceptions=False,
        )
        delivered: list[str] = []
        offline: list[str] = []
        failed: list[str] = []
        errors: list[str] = []
        for target, result in zip(targets, results, strict=True):
            entity_id = str(target.get("entityId") or "")
            status = result.get("status")
            if status == "delivered":
                delivered.append(entity_id)
            elif status == "offline":
                offline.append(entity_id)
            else:
                failed.append(entity_id)
                if result.get("error"):
                    errors.append(str(result["error"]))
        return {
            "delivered": delivered,
            "offline": offline,
            "failed": failed,
            "audioUrl": audio_url,
            "estimatedDurationMs": estimated_duration_ms,
            "error": errors[0] if errors else None,
        }

    def _schedule_restore(self, entity_id: str, gen: int, delay_ms: int) -> None:
        if self._entity_gen.get(entity_id) != gen:
            return
        existing = self._restore_timers.pop(entity_id, None)
        if existing is not None and not existing.done():
            existing.cancel()

        async def _wait_and_restore() -> None:
            try:
                await asyncio.sleep(max(0, delay_ms) / 1000)
            except asyncio.CancelledError:
                return
            if self._entity_gen.get(entity_id) != gen:
                return
            await self.restore_speaker(entity_id)

        try:
            task = spawn_background(_wait_and_restore())
        except RuntimeError:
            return
        self._restore_timers[entity_id] = task

    async def play_on_speaker(
        self,
        target: dict[str, Any],
        audio_url: str,
        restore_delay_ms: int,
        await_playback: bool = False,
    ) -> dict[str, Any]:
        entity_id = str(target.get("entityId") or "")
        state_obj = self._get_entity(entity_id)
        if isinstance(state_obj, dict) and state_obj.get("state") == "unavailable":
            return {"status": "offline"}
        is_ma = is_music_assistant_entity(state_obj)
        gen = self._entity_gen.get(entity_id, 0) + 1
        self._entity_gen[entity_id] = gen
        existing_task = self._restore_timers.pop(entity_id, None)
        existing_snapshot = self._saved_snapshots.get(entity_id)
        is_overlap = bool(existing_task is not None or existing_snapshot is not None)
        if existing_task is not None and not existing_task.done():
            existing_task.cancel()
        raw_attrs = state_obj.get("attributes") if isinstance(state_obj, dict) else None
        attrs: dict[str, Any] = raw_attrs if isinstance(raw_attrs, dict) else {}
        if is_overlap:
            snapshot = existing_snapshot or {"wasPlaying": False, "originalVolume": None}
        else:
            volume = attrs.get("volume_level")
            snapshot = {
                "wasPlaying": False if is_ma else (state_obj or {}).get("state") == "playing",
                "originalVolume": volume
                if isinstance(volume, (int, float)) and not isinstance(volume, bool)
                else None,
            }
            self._saved_snapshots[entity_id] = snapshot

        restore_after = bool(target.get("restoreAfterPlay", True))
        try:
            if snapshot.get("wasPlaying") and not is_overlap:
                try:
                    await self._call_service(
                        domain="media_player", service="media_pause", entity_id=entity_id
                    )
                except Exception as exc:
                    logger.warning("media_pause failed for %s: %s", entity_id, exc)
                await asyncio.sleep(0.4)
            target_volume = self.get_target_volume(target)
            try:
                await self._call_service(
                    domain="media_player",
                    service="volume_set",
                    entity_id=entity_id,
                    service_data={"volume_level": target_volume},
                )
            except Exception as exc:
                logger.warning("volume_set failed for %s: %s", entity_id, exc)
            await asyncio.sleep(0.15)
            if self._entity_gen.get(entity_id) != gen:
                return {"status": "delivered"}
            service_data: dict[str, Any] = {
                "media_content_id": audio_url,
                "media_content_type": "music",
            }
            if is_ma:
                service_data["announce"] = True
            play_started_at = time.monotonic()

            def handle_completion() -> None:
                if self._entity_gen.get(entity_id) != gen:
                    return
                elapsed_ms = int((time.monotonic() - play_started_at) * 1000)
                if restore_after:
                    remaining = (
                        1200
                        if is_ma
                        else max(1200, int(restore_delay_ms) - elapsed_ms)
                    )
                    self._schedule_restore(entity_id, gen, remaining)
                else:
                    self._saved_snapshots.pop(entity_id, None)
                logger.info(
                    "HA media broadcast completed for %s (ma=%s, elapsed=%sms, restore=%s)",
                    entity_id,
                    is_ma,
                    elapsed_ms,
                    restore_after,
                )

            play_kwargs = {
                "domain": "media_player",
                "service": "play_media",
                "entity_id": entity_id,
                "service_data": service_data,
                "timeout_ms": PLAY_MEDIA_TIMEOUT_MS,
            }
            if await_playback:
                await self._call_service(**play_kwargs)
                handle_completion()
                return {"status": "delivered"}

            async def _async_play() -> None:
                try:
                    await self._call_service(**play_kwargs)
                    handle_completion()
                except Exception as exc:
                    raw_msg = str(getattr(exc, "message", None) or exc)
                    logger.warning("HA media broadcast async play_media failed for %s: %s", entity_id, raw_msg)
                    if self._entity_gen.get(entity_id) != gen:
                        return
                    if restore_after:
                        self._schedule_restore(entity_id, gen, 1200)
                    else:
                        self._saved_snapshots.pop(entity_id, None)

            spawn_background(_async_play())
            logger.info(
                "HA media broadcast dispatched async to %s (ma=%s, vol=%s, restore=%s, delay=%sms)",
                entity_id,
                is_ma,
                target_volume,
                restore_after,
                restore_delay_ms,
            )
            return {"status": "delivered"}
        except Exception as exc:
            raw_msg = str(getattr(exc, "message", None) or exc)
            logger.warning("HA media broadcast failed for %s: %s", entity_id, raw_msg)
            if self._entity_gen.get(entity_id) == gen:
                self._saved_snapshots.pop(entity_id, None)
            return {"status": "failed", "error": _format_broadcast_error(raw_msg)}

    async def restore_speaker(self, entity_id: str) -> None:
        self._restore_timers.pop(entity_id, None)
        snapshot = self._saved_snapshots.pop(entity_id, None)
        if not snapshot:
            return
        try:
            if snapshot.get("originalVolume") is not None:
                try:
                    await self._call_service(
                        domain="media_player",
                        service="volume_set",
                        entity_id=entity_id,
                        service_data={"volume_level": snapshot["originalVolume"]},
                    )
                except Exception:
                    pass
                await asyncio.sleep(0.2)
            if snapshot.get("wasPlaying"):
                try:
                    await self._call_service(
                        domain="media_player", service="media_play", entity_id=entity_id
                    )
                except Exception:
                    pass
        except Exception as exc:
            logger.warning("Failed to restore %s: %s", entity_id, exc)

    async def test_speaker(self, entity_id: str, custom_text: Any = None) -> dict[str, Any]:
        ident = str(entity_id or "").strip()
        if not ident.startswith("media_player."):
            raise BroadcastConfigError("无效的 media_player 实体 ID")
        cfg = self.read_file_config()
        saved = next((item for item in cfg.get("speakers") or [] if item.get("entityId") == ident), None)
        entity = self._get_entity(ident)
        raw_attrs = entity.get("attributes") if isinstance(entity, dict) else None
        attrs: dict[str, Any] = raw_attrs if isinstance(raw_attrs, dict) else {}
        target = {
            "entityId": ident,
            "label": (saved.get("roomLabel") if saved else None)
            or str(attrs.get("friendly_name") or ident),
            "areaId": saved.get("areaId") if saved else None,
            "dayVolume": saved.get("dayVolume", DEFAULT_DAY_VOLUME) if saved else DEFAULT_DAY_VOLUME,
            "nightVolume": saved.get("nightVolume", DEFAULT_NIGHT_VOLUME) if saved else DEFAULT_NIGHT_VOLUME,
            "quietHoursMuted": bool(saved.get("quietHoursMuted")) if saved else False,
            "restoreAfterPlay": bool(saved.get("restoreAfterPlay", True)) if saved else True,
        }
        text = str(custom_text).strip()[:80] if isinstance(custom_text, str) and custom_text.strip() else DEFAULT_TEST_TEXT
        result = await self.broadcast({"targets": [target], "text": text, "awaitPlayback": True})
        if ident in result.get("delivered", []):
            status = "delivered"
        elif ident in result.get("offline", []):
            status = "offline"
        else:
            status = "failed"
        return {
            "ok": status == "delivered",
            "status": status,
            "audioUrl": result.get("audioUrl"),
            "estimatedDurationMs": result.get("estimatedDurationMs"),
            "error": result.get("error"),
        }

    def stop(self) -> None:
        for task in list(self._restore_timers.values()):
            if not task.done():
                task.cancel()
        self._restore_timers.clear()
        self._saved_snapshots.clear()
        self._entity_gen.clear()


__all__ = [
    "DEFAULT_TEST_TEXT",
    "HaMediaAnnounceService",
    "is_music_assistant_entity",
    "is_private_ipv4",
]
