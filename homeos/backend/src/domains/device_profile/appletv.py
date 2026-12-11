"""Apple TV / 电视的应用唤起与待机（从 :mod:`service` 拆出，控制文件规模）。

关键约束：

- **服务域必须与实体域一致**：``remote.*`` 实体只能下发 ``remote.send_command``，
  ``media_player`` 实体只能下发 ``media_player.*`` —— 交叉下发会被命令通道以
  「服务域与实体域不匹配」拒绝。所以唤醒 / 待机是「找到同设备的遥控实体发遥控命令，
  再用 media_player 服务收口」两步，而不是把 media_player 的 entity_id 塞进 remote 服务。
- 唤醒：先 ``remote.send_command {command:['wakeup']}``（Apple TV 冷启动时 media_player
  的 turn_on 不一定能穿透待机），再 ``media_player.turn_on``；
- 待机：``remote.send_command {command:['suspend']}`` 后 ``media_player.turn_off``，
  并在 2 秒内确认遥控实体 ``on → off``（拿不到确认就返回 accepted 未验证）；
- 应用名比较统一 NFKC + 去空白 + 小写，且回填 ``source_list`` 里的原始写法
  （用户说 netflix、列表里是 Netflix，下发时要给列表里那一个）。
"""

from __future__ import annotations

import inspect
import logging
import time
import unicodedata
from typing import Any

from .classify import AVAILABLE_CONFIDENCE, attr_map, text

logger = logging.getLogger("homeos.device_profile")

#: 待机确认窗口（秒）：参考实现是 2 秒。
SUSPEND_CONFIRM_TIMEOUT = 2.0
#: 遥控实体是否存在，依赖 HA 的 entity registry（device_id + platform）。
REMOTE_PLATFORM = "apple_tv"


def normalize_app(value: str) -> str:
    """应用名归一：NFKC + 去空白 + 小写。"""
    return unicodedata.normalize("NFKC", str(value or "")).replace(" ", "").strip().lower()


class AppleTvMixin:
    """宿主需提供 ``_entity_of`` / ``_profile_of`` / ``_call`` / ``_sleep``。"""

    #: 允许「打开应用」的画像类型：Apple TV 与支持切换来源的电视
    APP_CAPABLE_KINDS = ("apple_tv", "tv")

    _entity_of: Any = None
    _profile_of: Any = None
    _call: Any = None
    _sleep: Any = None
    #: 实体注册表来源（``() -> list[dict]`` 或返回 awaitable）；缺省时退化为「找不到遥控」。
    _entity_registry: Any = None

    async def open_tv_app(self, entity_id: str, app: str) -> dict[str, Any]:
        """打开电视上的应用：``source_list`` 校验 + 关机时先唤醒。"""
        name = text(app)
        if not name or len(name) > 80:
            return {"success": False, "message": "应用名不能为空。" if not name else "应用名过长。"}
        entity, error = self._tv_app_target(entity_id)
        if error is not None or entity is None:
            return error or {"success": False, "message": "设备当前不可用。"}
        matched, sources = self._tv_source_match(entity, name)
        if sources and matched is None:
            return {
                "success": False,
                "reason": "app_not_listed",
                "message": f"应用 {name} 不在该 Apple TV 的来源列表里。",
                "candidates": sources[:5],
            }
        state = text(entity.get("state")).lower()
        if state in ("unavailable", "unknown"):
            return {"success": False, "message": "设备当前不可用。"}
        if state in ("off", "standby"):
            wake_error = await self._wake_tv(entity_id, name)
            if wake_error is not None:
                return wake_error
        result = await self._call("media_player", "select_source", entity_id, {"source": matched or name})
        if result.get("success") is False:
            return {
                "success": False,
                "reason": "select_source_failed",
                "message": str(result.get("message") or "切换应用失败。"),
                "entityId": entity_id,
                "app": matched or name,
            }
        return {
            "success": True,
            "accepted": True,
            **({"phase": "sent_unconfirmed"} if not result.get("verified") else {}),
            "entityId": entity_id,
            "app": matched or name,
        }

    async def suspend_tv(self, entity_id: str) -> dict[str, Any]:
        """Apple TV 待机；非 Apple TV 一律拒绝（普通电视被「待机」等于断电）。

        先发遥控 ``suspend``（Apple TV 集成的待机语义在遥控通道上更可靠），
        再下发 ``media_player.turn_off`` 收口；2 秒内确认遥控实体 ``on → off``。
        """
        entity = self._entity_of(entity_id)
        if entity is None:
            return {"success": False, "message": "设备当前不可用。"}
        row = self._profile_of(entity_id)
        if row is None or row.kind != "apple_tv":
            return {"success": False, "message": "这台设备不是 Apple TV，不支持待机指令。"}
        before = text((entity or {}).get("state")).lower()
        remote = await self._find_apple_tv_remote(entity_id)
        if remote:
            await self._call("remote", "send_command", remote, {"command": ["suspend"]})
        result = await self._call("media_player", "turn_off", entity_id, {})
        if result.get("success") is False:
            return {"success": False, "message": str(result.get("message") or "待机指令下发失败。")}
        confirmed = False
        if remote and before == "on":
            confirmed = await self._wait_until_state(remote, ("off",), SUSPEND_CONFIRM_TIMEOUT)
        payload: dict[str, Any] = {
            "success": True,
            "accepted": True,
            "entityId": entity_id,
            "verified": bool(result.get("verified")) or confirmed,
        }
        if not payload["verified"]:
            payload["phase"] = "sent_unconfirmed"
        return payload

    async def _find_apple_tv_remote(self, entity_id: str) -> str:
        """同一台 Apple TV 的遥控实体（``remote.*``）；唯一命中才返回。

        判据来自 HA 的 entity registry：``platform == 'apple_tv'`` 且 ``device_id`` 相同。
        没有 ``device_id`` 时无法证明关联，宁可不发遥控命令也不猜。
        """
        rows = await self._fetch_entity_registry()
        player = next(
            (
                row
                for row in rows
                if isinstance(row, dict)
                and str(row.get("entity_id") or "") == entity_id
                and str(row.get("platform") or "") == REMOTE_PLATFORM
            ),
            None,
        )
        device_id = str((player or {}).get("device_id") or "")
        if not device_id:
            return ""
        remotes = [
            str(row.get("entity_id") or "")
            for row in rows
            if isinstance(row, dict)
            and str(row.get("device_id") or "") == device_id
            and str(row.get("platform") or "") == REMOTE_PLATFORM
            and str(row.get("entity_id") or "").startswith("remote.")
            and not row.get("disabled_by")
        ]
        return remotes[0] if len(remotes) == 1 else ""

    async def _fetch_entity_registry(self) -> list[dict[str, Any]]:
        """读实体注册表；来源未注入 / 读取失败时返回空列表（退化为「无遥控」）。"""
        provider = getattr(self, "_entity_registry", None)
        if not callable(provider):
            return []
        try:
            rows = provider()
            if inspect.isawaitable(rows):
                rows = await rows
        except Exception as exc:
            logger.debug("读取 HA 实体注册表失败（Apple TV 遥控）: %s", exc)
            return []
        return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []

    async def _wait_until_state(self, entity_id: str, states: tuple[str, ...], timeout: float) -> bool:
        """轮询到实体进入指定状态；超时返回 ``False``。"""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            current = self._entity_of(entity_id)
            if text((current or {}).get("state")).lower() in states:
                return True
            await self._sleep(0.25)
        return False

    def _tv_app_target(self, entity_id: str) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        """返回 ``(实体, 错误)``：目标必须存在、画像已确认，且确实具备切换来源的能力。"""
        entity = self._entity_of(entity_id)
        if entity is None:
            return None, {"success": False, "message": "设备当前不可用。"}
        row = self._profile_of(entity_id)
        if row is None or row.kind not in self.APP_CAPABLE_KINDS:
            return None, {"success": False, "message": "这台设备不是电视（先在设备画像里确认类型）。"}
        if not (row.confirmed or row.confidence >= AVAILABLE_CONFIDENCE):
            return None, {"success": False, "message": "这台电视的类型还没确认（设备画像 → 确认）。"}
        return entity, None

    @staticmethod
    def _tv_source_match(entity: dict[str, Any], name: str) -> tuple[str | None, list[str]]:
        """在 ``source_list`` 里找与用户说法等价的那一项（NFKC + 去空白 + 小写）。"""
        raw_sources = attr_map(entity).get("source_list")
        sources = [str(item) for item in raw_sources] if isinstance(raw_sources, list) else []
        target = normalize_app(name)
        return next((item for item in sources if normalize_app(item) == target), None), sources

    async def _wake_tv(self, entity_id: str, name: str) -> dict[str, Any] | None:
        """唤醒 + 等就绪；返回错误载荷或 ``None``。

        Apple TV 先发遥控 ``wakeup``：冷启动时单纯 ``media_player.turn_on`` 常常
        只是把 HDMI 链路拉起来，应用切换仍会失败。
        """
        remote = await self._find_apple_tv_remote(entity_id)
        if remote:
            await self._call("remote", "send_command", remote, {"command": ["wakeup"]})
        wake = await self._call("media_player", "turn_on", entity_id, {})
        if wake.get("success") is False:
            return {
                "success": False,
                "reason": "wake_failed",
                "message": str(wake.get("message") or "唤醒 Apple TV 失败。"),
            }
        if await self._wait_until_ready(entity_id):
            return None
        return {
            "success": False,
            "reason": "startup_unconfirmed",
            "message": f"等待电视就绪超时，未能打开「{name}」。",
            "entityId": entity_id,
        }

    async def _wait_until_ready(self, entity_id: str, timeout: float = 8.0) -> bool:
        """轮询到实体离开 off / standby（Apple TV 冷启动通常 2–5 秒）。"""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            current = self._entity_of(entity_id)
            state = text((current or {}).get("state")).lower()
            if state and state not in ("off", "standby"):
                return True
            await self._sleep(0.35)
        return False


__all__ = ["AppleTvMixin", "normalize_app"]
