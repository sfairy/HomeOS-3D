"""语音网关最小实现（对齐上游 ``voice-gateway.service.js`` 的 announce 协议）。

持久化 ``voice-gateway.json``（与数据库同 data_dir），实现：

- 网关连接码 / 注册 / 激活（最小管理所需）；
- poll 状态快照、设备在线表、``announce@1`` 能力门槛；
- 每网关最多 32 条 announce 队列、单次 poll 最多下发 5 条、TTL/接受/最终回执；
- 长轮询（最长 25s）与切换网关时清空旧队列并结算为 evicted。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import secrets
import time
import uuid
from pathlib import Path
from typing import Any

logger = logging.getLogger("homeos.voice.gateway")

ANNOUNCE_CAPABILITY = "announce@1"
MAX_ANNOUNCE_QUEUE = 32
MAX_COMMANDS_PER_POLL = 5
MAX_LONG_POLL_MS = 25_000
DEFAULT_ACCEPT_TIMEOUT_MS = 10_000
DEFAULT_FINAL_TIMEOUT_MS = 25_000
DEFAULT_ANNOUNCE_TTL_MS = 30_000
SNAPSHOT_STALE_MS = 15_000

CONFIG_FILE_NAME = "voice-gateway.json"

_ID_RE = re.compile(r"^[a-f0-9-]{36}$")
_AUTH_RE = re.compile(r"^Bearer [A-Za-z0-9_-]{43}$")
_OFFER_CODE_RE = re.compile(r"^[A-Za-z0-9_-]{32}$")
_HASH_RE = re.compile(r"^[a-f0-9]{64}$")
_WORD_RE = re.compile(r"^[\u4e00-\u9fffA-Za-z0-9 ]{1,20}$")


class VoiceGatewayError(Exception):
    def __init__(self, message: str = "", status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _now_ms() -> int:
    return int(time.time() * 1000)


def _valid_id(value: Any) -> bool:
    return isinstance(value, str) and bool(_ID_RE.match(value))


def _normalize_id_list(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in raw:
        if isinstance(item, str) and item.strip():
            text = item.strip()
            if text not in seen:
                seen.add(text)
                out.append(text)
    return out


def _clean_announce_text(raw: Any) -> str:
    if not isinstance(raw, str):
        return ""
    return re.sub(r"[\x00-\x1F\x7F]", "", raw).strip()


class VoiceGatewayService:
    """语音网关服务（单个进程内维护快照、队列与长轮询 waiter）。"""

    def __init__(self, data_dir: Path | str | None = None, app_config: Any = None) -> None:
        self._data_dir = Path(data_dir) if data_dir else None
        self._app_config = app_config
        self._offer: dict[str, Any] | None = None
        self._candidate: dict[str, Any] | None = None
        self._snapshots: dict[str, dict[str, Any]] = {}
        self._pending: dict[str, dict[str, Any]] = {}
        self._announce_queues: dict[str, list[dict[str, Any]]] = {}
        self._announce_in_flight: dict[str, dict[str, Any]] = {}
        self._poll_waiters: dict[str, asyncio.Future[Any]] = {}
        self._switching = False

    # ── 配置读写
    @property
    def file_path(self) -> Path | None:
        return self._data_dir / CONFIG_FILE_NAME if self._data_dir is not None else None

    def active(self) -> dict[str, Any] | None:
        path = self.file_path
        if path is None:
            return None
        try:
            record = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None
        except Exception as exc:
            logger.warning("Failed to read %s: %s", CONFIG_FILE_NAME, exc)
            raise VoiceGatewayError("无法读取语音网关配置。", 503) from exc
        if (
            not isinstance(record, dict)
            or not _valid_id(record.get("id"))
            or not isinstance(record.get("credentialHash"), str)
            or not _HASH_RE.match(str(record.get("credentialHash")))
        ):
            raise VoiceGatewayError("无法读取语音网关配置。", 503)
        return record

    def _save(self, record: dict[str, Any]) -> None:
        path = self.file_path
        if path is None:
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_name(f"{path.name}.{uuid.uuid4()}")
        try:
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(record, handle, ensure_ascii=False)
            os.replace(temp, path)
        finally:
            try:
                temp.unlink(missing_ok=True)
            except OSError:
                pass

    # ── 快照 / 状态
    def _snapshot(self, gateway_id: str) -> dict[str, Any] | None:
        snapshot = self._snapshots.get(gateway_id)
        if snapshot is None:
            return None
        if gateway_id in self._poll_waiters or _now_ms() - int(snapshot["seen"]) < SNAPSHOT_STALE_MS:
            return snapshot
        return None

    def _wake_waiter(self, gateway_id: str) -> None:
        waiter = self._poll_waiters.pop(gateway_id, None)
        if waiter is not None and not waiter.done():
            waiter.set_result({})

    def _legacy_enabled(self) -> bool:
        if os.getenv("OH2P_SETTINGS_URL") or os.getenv("HOMEOS_VOICE_GATEWAY_URL"):
            return True
        if self._app_config is not None:
            try:
                voice = self._app_config.get("voice")
            except Exception:
                voice = None
            if isinstance(voice, dict) and str(voice.get("gatewayUrl") or "").strip():
                return True
        return False

    def status(self) -> dict[str, Any]:
        active = self.active()

        def describe(gateway: dict[str, Any] | None) -> dict[str, Any] | None:
            if not gateway:
                return None
            snapshot = self._snapshot(str(gateway["id"]))
            state = snapshot["state"] if snapshot else {}
            return {
                "id": gateway.get("id"),
                "name": gateway.get("name"),
                "online": bool(snapshot),
                "words": state.get("words") if snapshot else None,
                "capabilities": list(state.get("capabilities") or []) if snapshot else [],
                "lastSeen": self._snapshots.get(str(gateway["id"]), {}).get("seen"),
            }

        return {
            "active": describe(active),
            "candidate": describe(self._candidate),
            "legacy": (active is None) and self._legacy_enabled(),
        }

    def supports_announce(self, gateway_id: str) -> bool:
        snapshot = self._snapshot(gateway_id)
        if not snapshot:
            return False
        return ANNOUNCE_CAPABILITY in list(snapshot["state"].get("capabilities") or [])

    def get_device_online_map(self, gateway_id: str) -> dict[str, bool] | None:
        snapshot = self._snapshot(gateway_id)
        if not snapshot or not isinstance(snapshot["state"].get("devices"), list):
            return None
        result: dict[str, bool] = {}
        for device in snapshot["state"]["devices"]:
            if isinstance(device, dict) and isinstance(device.get("voiceDeviceId"), str):
                result[device["voiceDeviceId"]] = device.get("online") is True
        return result

    def read(self, gateway_id: str) -> dict[str, Any]:
        snapshot = self._snapshot(gateway_id)
        if snapshot is None:
            raise VoiceGatewayError("语音网关离线或尚未同步。", 503)
        return {**snapshot["state"], "gatewayId": gateway_id}

    # ── 连接码 / 注册 / 激活（最小管理）
    def issue(self) -> dict[str, Any]:
        if self._switching:
            raise VoiceGatewayError("正在切换语音网关。", 409)
        if self._candidate:
            self._snapshots.pop(str(self._candidate["id"]), None)
        self._candidate = None
        code = secrets.token_urlsafe(24)
        self._offer = {"hash": _digest(code), "expires": _now_ms() + 600_000}
        return {"code": code, "expiresAt": self._offer["expires"]}

    def register(self, code: Any, name: Any = None) -> dict[str, Any]:
        if (
            not isinstance(code, str)
            or not _OFFER_CODE_RE.match(code)
            or not self._offer
            or int(self._offer["expires"]) <= _now_ms()
            or _digest(code) != self._offer.get("hash")
        ):
            raise VoiceGatewayError("连接码无效或已过期。", 403)
        credential = secrets.token_urlsafe(32)
        candidate = {
            "id": str(uuid.uuid4()),
            "name": (str(name).strip()[:64] if isinstance(name, str) and str(name).strip() else "Voice Bridge"),
            "credentialHash": _digest(credential),
        }
        self._offer = None
        self._candidate = candidate
        return {"id": candidate["id"], "credential": credential}

    # ── announce 队列
    def _set_timer(self, entry: dict[str, Any], delay_ms: int, outcome_factory: Any) -> None:
        old = entry.get("timer")
        if old is not None:
            old.cancel()
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            entry["timer"] = None
            return
        entry["timer"] = loop.call_later(
            max(0.0, delay_ms / 1000.0),
            lambda: self._settle_announce(entry, outcome_factory(entry)),
        )

    def _settle_announce(self, entry: dict[str, Any], outcome: dict[str, Any]) -> None:
        if entry.get("settled"):
            return
        entry["settled"] = True
        timer = entry.get("timer")
        if timer is not None:
            timer.cancel()
            entry["timer"] = None
        self._announce_in_flight.pop(str(entry["id"]), None)
        queue = self._announce_queues.get(str(entry["gatewayId"]))
        if queue is not None and entry in queue:
            queue.remove(entry)
        callback = entry.get("onComplete")
        if callable(callback):
            try:
                callback(outcome)
            except Exception as exc:
                logger.error("announce onComplete callback failed (%s): %s", entry.get("id"), exc)

    def process_announce_receipts(self, gateway_id: str, receipts: Any) -> None:
        if not isinstance(receipts, list) or not receipts:
            return
        for receipt in receipts:
            if not isinstance(receipt, dict) or not isinstance(receipt.get("id"), str):
                continue
            entry = self._announce_in_flight.get(receipt["id"])
            if entry is None or entry.get("gatewayId") != gateway_id:
                logger.warning(
                    "Ignoring unknown or stale announce receipt id=%s gateway=%s",
                    receipt.get("id"),
                    gateway_id,
                )
                continue
            stage = receipt.get("stage")
            if stage == "accepted":
                if receipt.get("expired"):
                    self._settle_announce(
                        entry,
                        {
                            "id": entry["id"],
                            "delivered": [],
                            "busy": [],
                            "offline": list(entry["prefilteredOffline"]),
                            "failed": list(entry["targetDeviceIds"]),
                            "expired": True,
                            "timedOut": False,
                            "evicted": False,
                            "duplicate": False,
                        },
                    )
                    continue
                if receipt.get("duplicate"):
                    self._settle_announce(
                        entry,
                        {
                            "id": entry["id"],
                            "delivered": [],
                            "busy": [],
                            "offline": list(entry["prefilteredOffline"]),
                            "failed": [],
                            "expired": False,
                            "timedOut": False,
                            "evicted": False,
                            "duplicate": True,
                        },
                    )
                    continue
                if not entry.get("accepted"):
                    entry["accepted"] = True
                    self._set_timer(
                        entry,
                        int(entry.get("finalTimeoutMs") or DEFAULT_FINAL_TIMEOUT_MS),
                        lambda item: {
                            "id": item["id"],
                            "delivered": [],
                            "busy": [],
                            "offline": list(item["prefilteredOffline"]),
                            "failed": list(item["targetDeviceIds"]),
                            "expired": False,
                            "timedOut": True,
                            "evicted": False,
                            "duplicate": False,
                        },
                    )
                continue
            if stage == "final" or receipt.get("result"):
                raw_result = receipt.get("result")
                result: dict[str, Any] = raw_result if isinstance(raw_result, dict) else {}
                delivered = _normalize_id_list(result.get("delivered"))
                busy = _normalize_id_list(result.get("busy"))
                offline = list(
                    dict.fromkeys(
                        list(entry["prefilteredOffline"]) + _normalize_id_list(result.get("offline"))
                    )
                )
                failed = _normalize_id_list(result.get("failed"))
                self._settle_announce(
                    entry,
                    {
                        "id": entry["id"],
                        "delivered": delivered,
                        "busy": busy,
                        "offline": offline,
                        "failed": failed,
                        "expired": bool(receipt.get("expired")),
                        "timedOut": False,
                        "evicted": False,
                        "duplicate": bool(receipt.get("duplicate")),
                    },
                )

    def dequeue_announces(self, gateway_id: str) -> list[dict[str, Any]]:
        if not self.supports_announce(gateway_id):
            return []
        queue = self._announce_queues.get(gateway_id)
        if not queue:
            return []
        ordered = sorted(
            queue,
            key=lambda item: (0 if item.get("priority") == "critical" else 1, int(item.get("createdAtMs") or 0)),
        )
        out: list[dict[str, Any]] = []
        now = _now_ms()
        for entry in ordered:
            if len(out) >= MAX_COMMANDS_PER_POLL:
                break
            deadline_ms = int(entry["expiresAt"]) - now
            if deadline_ms <= 0:
                self._settle_announce(
                    entry,
                    {
                        "id": entry["id"],
                        "delivered": [],
                        "busy": [],
                        "offline": list(entry["prefilteredOffline"]),
                        "failed": list(entry["targetDeviceIds"]),
                        "expired": True,
                        "timedOut": False,
                        "evicted": False,
                        "duplicate": False,
                    },
                )
                continue
            if entry in queue:
                queue.remove(entry)
            entry["sent"] = True
            self._announce_in_flight[str(entry["id"])] = entry
            self._set_timer(
                entry,
                int(entry.get("acceptTimeoutMs") or DEFAULT_ACCEPT_TIMEOUT_MS),
                lambda item: {
                    "id": item["id"],
                    "delivered": [],
                    "busy": [],
                    "offline": list(item["prefilteredOffline"]),
                    "failed": list(item["targetDeviceIds"]),
                    "expired": False,
                    "timedOut": True,
                    "evicted": False,
                    "duplicate": False,
                },
            )
            command: dict[str, Any] = {
                "id": entry["id"],
                "kind": "announce",
                "purpose": entry.get("purpose"),
                "targetDeviceIds": list(entry["targetDeviceIds"]),
                "text": entry.get("text"),
                "earcon": entry.get("earcon"),
                "priority": entry.get("priority"),
                "expectReply": bool(entry.get("expectReply")),
                "lang": entry.get("lang"),
                "volume": entry.get("volume"),
                "deadlineInMs": deadline_ms,
                "ttlMs": int(entry.get("ttlMs") or DEFAULT_ANNOUNCE_TTL_MS),
                "expiresAt": entry.get("expiresAt"),
            }
            if entry.get("prefix"):
                command["prefix"] = entry["prefix"]
            out.append(command)
        return out

    def build_poll_response(self, gateway_id: str) -> dict[str, Any]:
        response: dict[str, Any] = {}
        pending = self._pending.get(gateway_id)
        if pending and not pending.get("sent"):
            pending["sent"] = True
            response["command"] = pending["command"]
        commands = self.dequeue_announces(gateway_id)
        if commands:
            response["commands"] = commands
        return response

    def _has_pending_work(self, gateway_id: str) -> bool:
        pending = self._pending.get(gateway_id)
        if pending and not pending.get("sent"):
            return True
        queue = self._announce_queues.get(gateway_id)
        return bool(queue) and self.supports_announce(gateway_id)

    def enqueue_announce(self, input_data: dict[str, Any], on_complete: Any = None) -> dict[str, Any]:
        unique_targets = list(
            dict.fromkeys(
                item.strip()
                for item in (input_data.get("targetDeviceIds") or [])
                if isinstance(item, str) and item.strip()
            )
        )
        text = _clean_announce_text(input_data.get("text"))
        if not unique_targets or len(unique_targets) > 20 or not text:
            return {"queued": False, "reason": "invalid", "prefilteredOffline": []}
        gateway_id = str(input_data.get("gatewayId") or "")
        if self._snapshot(gateway_id) is None:
            return {"queued": False, "reason": "offline", "prefilteredOffline": unique_targets}
        if not self.supports_announce(gateway_id):
            return {"queued": False, "reason": "unsupported", "prefilteredOffline": unique_targets}
        online_map = self.get_device_online_map(gateway_id)
        online_targets: list[str] = []
        prefiltered_offline: list[str] = []
        for target_id in unique_targets:
            if online_map is not None and target_id in online_map and online_map[target_id] is False:
                prefiltered_offline.append(target_id)
            else:
                online_targets.append(target_id)
        if not online_targets:
            return {"queued": False, "reason": "all_devices_offline", "prefilteredOffline": prefiltered_offline}
        queue = self._announce_queues.setdefault(gateway_id, [])
        priority = "critical" if input_data.get("priority") == "critical" else "normal"
        if len(queue) >= MAX_ANNOUNCE_QUEUE:
            if priority == "normal":
                return {"queued": False, "reason": "queue_full", "prefilteredOffline": prefiltered_offline}
            oldest_normal = next((item for item in queue if item.get("priority") == "normal"), None)
            if oldest_normal is None:
                return {"queued": False, "reason": "queue_full", "prefilteredOffline": prefiltered_offline}
            queue.remove(oldest_normal)
            self._settle_announce(
                oldest_normal,
                {
                    "id": oldest_normal["id"],
                    "delivered": [],
                    "busy": [],
                    "offline": list(oldest_normal["prefilteredOffline"]),
                    "failed": list(oldest_normal["targetDeviceIds"]),
                    "expired": False,
                    "timedOut": False,
                    "evicted": True,
                    "duplicate": False,
                },
            )
        purpose = input_data.get("purpose")
        default_earcon = "reminder" if purpose == "reminder" else "intercom" if purpose == "intercom" else "alert"
        ttl_ms = input_data.get("ttlMs")
        if isinstance(ttl_ms, bool) or not isinstance(ttl_ms, (int, float)):
            ttl_ms = DEFAULT_ANNOUNCE_TTL_MS
        entry = {
            "id": str(uuid.uuid4()),
            "gatewayId": gateway_id,
            "purpose": purpose,
            "targetDeviceIds": online_targets,
            "prefilteredOffline": prefiltered_offline,
            "text": text,
            "prefix": input_data.get("prefix"),
            "earcon": input_data.get("earcon") or default_earcon,
            "priority": priority,
            "expectReply": bool(input_data.get("expectReply")),
            "lang": input_data.get("lang") or "zh-CN",
            "volume": input_data.get("volume"),
            "ttlMs": int(ttl_ms),
            "expiresAt": _now_ms() + int(ttl_ms),
            "createdAtMs": _now_ms(),
            "acceptTimeoutMs": int(input_data.get("acceptTimeoutMs") or DEFAULT_ACCEPT_TIMEOUT_MS),
            "finalTimeoutMs": int(input_data.get("finalTimeoutMs") or DEFAULT_FINAL_TIMEOUT_MS),
            "accepted": False,
            "sent": False,
            "settled": False,
            "timer": None,
            "onComplete": on_complete,
        }
        queue.append(entry)
        self._wake_waiter(gateway_id)
        return {
            "queued": True,
            "id": entry["id"],
            "targetDeviceIds": online_targets,
            "prefilteredOffline": prefiltered_offline,
        }

    async def announce_and_wait(self, input_data: dict[str, Any]) -> dict[str, Any]:
        loop = asyncio.get_running_loop()
        future: asyncio.Future[dict[str, Any]] = loop.create_future()

        def on_complete(outcome: dict[str, Any]) -> None:
            if not future.done():
                future.set_result(outcome)

        enqueued = self.enqueue_announce(input_data, on_complete)
        if not enqueued.get("queued"):
            target_ids = list(input_data.get("targetDeviceIds") or [])
            prefiltered = list(enqueued.get("prefilteredOffline") or [])
            return {
                "id": "",
                "delivered": [],
                "busy": [],
                "offline": prefiltered,
                "failed": (
                    []
                    if enqueued.get("reason") == "all_devices_offline"
                    else [item for item in target_ids if item not in prefiltered]
                ),
                "expired": False,
                "timedOut": False,
                "evicted": False,
                "duplicate": False,
                "skippedReason": enqueued.get("reason"),
            }
        return await future

    # ── poll
    async def poll(
        self,
        gateway_id: Any,
        auth: Any,
        state: Any,
        receipt: Any = None,
        receipts: Any = None,
        *,
        long_poll_ms: Any = 0,
    ) -> dict[str, Any]:
        candidate = self._candidate
        gateway = (
            candidate
            if candidate and gateway_id == candidate.get("id")
            else await asyncio.to_thread(self.active)
        )
        if (
            not gateway
            or gateway_id != gateway.get("id")
            or not isinstance(auth, str)
            or not _AUTH_RE.match(auth)
            or _digest(auth[7:]) != gateway.get("credentialHash")
        ):
            raise VoiceGatewayError("", 403)
        if not isinstance(state, dict):
            raise VoiceGatewayError("网关返回的词表无效。", 400)
        words = state.get("words")
        version = state.get("version")
        if (
            not isinstance(words, list)
            or not 1 <= len(words) <= 10
            or not all(isinstance(w, str) and len(w) <= 20 for w in words)
            or isinstance(version, bool)
            or not isinstance(version, int)
            or version < 0
            or not isinstance(state.get("devices"), list)
        ):
            raise VoiceGatewayError("网关返回的词表无效。", 400)
        normalized_state = dict(state)
        if isinstance(state.get("capabilities"), list):
            normalized_state["capabilities"] = [cap for cap in state["capabilities"] if isinstance(cap, str)]
        self._snapshots[str(gateway["id"])] = {"state": normalized_state, "seen": _now_ms()}

        pending = self._pending.get(str(gateway["id"]))
        if (
            pending
            and pending.get("sent")
            and isinstance(receipt, dict)
            and receipt.get("id") == (pending.get("command") or {}).get("id")
        ):
            self._finish_control(str(gateway["id"]), receipt)

        announce_receipts: list[Any] = []
        if isinstance(receipts, list):
            announce_receipts.extend(receipts)
        elif isinstance(receipts, dict):
            announce_receipts.append(receipts)
        # 兼容单数 receipt 也承载 announce 回执（协议扩为 receipt + receipts[]）。
        if isinstance(receipt, dict) and not (
            pending and receipt.get("id") == (pending.get("command") or {}).get("id")
        ):
            announce_receipts.append(receipt)
        self.process_announce_receipts(str(gateway["id"]), announce_receipts)

        raw_long_poll = long_poll_ms
        if isinstance(raw_long_poll, bool) or not isinstance(raw_long_poll, (int, float)):
            long_poll = 0
        else:
            long_poll = max(0, min(MAX_LONG_POLL_MS, int(raw_long_poll)))
        if self._has_pending_work(str(gateway["id"])) or long_poll == 0:
            return self.build_poll_response(str(gateway["id"]))

        self._wake_waiter(str(gateway["id"]))
        loop = asyncio.get_running_loop()
        waiter: asyncio.Future[Any] = loop.create_future()
        self._poll_waiters[str(gateway["id"])] = waiter
        try:
            try:
                await asyncio.wait_for(waiter, timeout=long_poll / 1000.0)
            except TimeoutError:
                pass
            except asyncio.CancelledError:
                self._poll_waiters.pop(str(gateway["id"]), None)
                return {}
        finally:
            if self._poll_waiters.get(str(gateway["id"])) is waiter:
                self._poll_waiters.pop(str(gateway["id"]), None)
            snapshot = self._snapshots.get(str(gateway["id"]))
            if snapshot is not None:
                snapshot["seen"] = _now_ms()
        return self.build_poll_response(str(gateway["id"]))

    # ── 控制命令 / 切换网关
    def _finish_control(self, gateway_id: str, receipt: dict[str, Any]) -> None:
        pending = self._pending.pop(gateway_id, None)
        if not pending:
            return
        future = pending.get("future")
        if future is not None and not future.done():
            future.set_result(receipt)

    async def _send(self, gateway_id: str, input_data: dict[str, Any]) -> dict[str, Any]:
        self.read(gateway_id)
        if gateway_id in self._pending:
            raise VoiceGatewayError("网关正在应用另一项修改。", 409)
        loop = asyncio.get_running_loop()
        future: asyncio.Future[dict[str, Any]] = loop.create_future()
        command = {**input_data, "id": str(uuid.uuid4())}
        self._pending[gateway_id] = {"command": command, "sent": False, "future": future}
        self._wake_waiter(gateway_id)
        try:
            receipt = await asyncio.wait_for(future, timeout=20.0)
        except TimeoutError as exc:
            self._pending.pop(gateway_id, None)
            raise VoiceGatewayError("网关未确认修改，请刷新词表。", 503) from exc
        status = receipt.get("status")
        if status == 409:
            raise VoiceGatewayError(str(receipt.get("error") or "网关已变更，请刷新后重试。"), 409)
        if status in (400, 404):
            raise VoiceGatewayError(str(receipt.get("error") or "网关拒绝了修改。"), 400)
        if status:
            raise VoiceGatewayError("网关未能应用修改。", 503)
        result = receipt.get("result")
        return result if isinstance(result, dict) else {}

    async def update(self, gateway_id: str, input_data: dict[str, Any]) -> dict[str, Any]:
        active = await asyncio.to_thread(self.active)
        if self._switching or (active or {}).get("id") != gateway_id:
            raise VoiceGatewayError("管理网关已变更，请刷新后重试。", 409)
        return await self._send(gateway_id, input_data)

    async def activate(self, gateway_id: Any, words: Any = None) -> dict[str, Any]:
        candidate = self._candidate
        if not candidate or gateway_id != candidate.get("id") or self._switching or self._pending:
            raise VoiceGatewayError("待切换的网关已变更，或有修改正在执行。", 409)
        current = self.read(str(candidate["id"]))
        self._switching = True
        try:
            if words is not None:
                if (
                    not isinstance(words, list)
                    or not 1 <= len(words) <= 10
                    or not all(isinstance(w, str) and _WORD_RE.match(w) for w in words)
                ):
                    raise VoiceGatewayError("迁移词表无效。", 400)
                selected = self.read(str(candidate["id"])).get("words") or []
                if selected != words:
                    result = await self._send(
                        str(candidate["id"]), {"words": words, "expectedVersion": current.get("version")}
                    )
                    if result.get("version") != (current.get("version") or 0) + 1 or result.get("words") != words:
                        raise VoiceGatewayError("新网关未确认迁移词表。", 503)
            old = await asyncio.to_thread(self.active)
            await asyncio.to_thread(self._save, candidate)
            self._candidate = None
            if old:
                old_id = str(old["id"])
                self._snapshots.pop(old_id, None)
                self._wake_waiter(old_id)
                for item in list(self._announce_queues.get(old_id) or []):
                    self._settle_announce(
                        item,
                        {
                            "id": item["id"],
                            "delivered": [],
                            "busy": [],
                            "offline": list(item["prefilteredOffline"]),
                            "failed": list(item["targetDeviceIds"]),
                            "expired": False,
                            "timedOut": False,
                            "evicted": True,
                            "duplicate": False,
                        },
                    )
                for item in [entry for entry in self._announce_in_flight.values() if entry.get("gatewayId") == old_id]:
                    self._settle_announce(
                        item,
                        {
                            "id": item["id"],
                            "delivered": [],
                            "busy": [],
                            "offline": list(item["prefilteredOffline"]),
                            "failed": list(item["targetDeviceIds"]),
                            "expired": False,
                            "timedOut": False,
                            "evicted": True,
                            "duplicate": False,
                        },
                    )
            return await asyncio.to_thread(self.status)
        finally:
            self._switching = False


__all__ = [
    "ANNOUNCE_CAPABILITY",
    "DEFAULT_ACCEPT_TIMEOUT_MS",
    "DEFAULT_ANNOUNCE_TTL_MS",
    "DEFAULT_FINAL_TIMEOUT_MS",
    "MAX_ANNOUNCE_QUEUE",
    "MAX_COMMANDS_PER_POLL",
    "MAX_LONG_POLL_MS",
    "VoiceGatewayError",
    "VoiceGatewayService",
]
