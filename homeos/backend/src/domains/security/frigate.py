"""Frigate AI 摄像头集成（对齐 ``FrigateService``）。

监控 HA 中的 Frigate 实体，维护检测事件历史与摄像头在线状态；配置的布防模式下
将人物检测转换为 ``security.alarm``。检测历史保存在进程内，已确认事件落 RuntimeKv。
"""

from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import Callable
from typing import Any

from .bus import LocalEventBus
from .dismissed import load_dismissed_id_set, persist_dismissed_id_set
from ...platform.core.runtime.clock import iso_now_ms

logger = logging.getLogger("homeos.security.frigate")

FRIGATE_DISMISSED_ID = "security-frigate-dismissed"

_KNOWN_LABELS = [
    "person",
    "car",
    "dog",
    "cat",
    "bicycle",
    "motorcycle",
    "bus",
    "truck",
    "bird",
    "horse",
    "sheep",
    "cow",
    "elephant",
    "bear",
    "zebra",
    "giraffe",
    "backpack",
    "umbrella",
    "handbag",
    "tie",
    "suitcase",
    "frisbee",
    "skis",
    "snowboard",
    "sports_ball",
    "kite",
    "baseball_bat",
    "baseball_glove",
    "skateboard",
    "surfboard",
    "tennis_racket",
    "bottle",
    "wine_glass",
    "cup",
    "fork",
    "knife",
    "spoon",
    "bowl",
    "banana",
    "apple",
    "sandwich",
    "orange",
    "broccoli",
    "carrot",
    "hot_dog",
    "pizza",
    "donut",
    "cake",
    "cell_phone",
    "mouse",
    "remote",
    "keyboard",
    "laptop",
    "microwave",
    "oven",
    "toaster",
    "sink",
    "refrigerator",
    "book",
    "clock",
    "vase",
    "scissors",
    "teddy_bear",
    "hair_drier",
    "toothbrush",
]


def parse_frigate_alarm_modes(raw: Any) -> list[str]:
    text = str(raw if raw is not None else "armed_away,armed_night").strip()
    if not text or text == "none":
        return []
    return [part.strip() for part in text.split(",") if part.strip()]


class FrigateService:
    def __init__(
        self,
        session_factory,
        bus: LocalEventBus,
        panel,
        config_reader: Callable[[], dict[str, Any]],
    ) -> None:
        self._session_factory = session_factory
        self._bus = bus
        self._panel = panel
        self._config = config_reader

        self._recent_events: list[dict[str, Any]] = []
        self._camera_status: dict[str, dict[str, Any]] = {}
        self._active_detections: dict[str, dict[str, Any]] = {}
        self._dedup_timestamps: dict[str, float] = {}
        self._dismissed_ids: set[str] = set()
        self._dismissed_lock = threading.Lock()

    @property
    def _max_events(self) -> int:
        return int(self._config().get("frigateMaxEvents") or 50)

    @property
    def _dedup_ms(self) -> int:
        return int(self._config().get("frigateDedupMs") or 30_000)

    async def start(self) -> None:
        loaded = await asyncio.to_thread(
            load_dismissed_id_set, self._session_factory, FRIGATE_DISMISSED_ID
        )
        with self._dismissed_lock:
            self._dismissed_ids = set(loaded)

    def _dismissed_snapshot(self) -> set[str]:
        with self._dismissed_lock:
            return set(self._dismissed_ids)

    def _persist_dismissed_snapshot(self, snapshot: set[str]) -> None:
        persist_dismissed_id_set(
            self._session_factory, "Frigate 已确认事件持久化", FRIGATE_DISMISSED_ID, snapshot
        )

    def _persist_dismissed(self) -> None:
        self._persist_dismissed_snapshot(self._dismissed_snapshot())

    async def handle_state_change(self, event: dict[str, Any]) -> None:
        entity_id = str(event.get("entity_id") or "")
        new_state = event.get("new_state") or {}
        state = new_state.get("state")
        attrs = new_state.get("attributes")
        if not state or not isinstance(attrs, dict):
            return

        lowered = entity_id.lower()
        if lowered.startswith("binary_sensor.") and "frigate" in lowered and state == "on":
            await self._process_detection(entity_id, attrs)
        if lowered.startswith("sensor.") and "frigate" in lowered and "score" in lowered:
            self._process_score_update(entity_id, state, attrs)
        if lowered.startswith("camera.") and "frigate" in lowered:
            camera_name = attrs.get("friendly_name") or entity_id
            self._camera_status[str(camera_name)] = {
                "online": state != "unavailable",
                "lastEvent": iso_now_ms(),
            }

    async def _process_detection(self, entity_id: str, attrs: dict[str, Any]) -> None:
        label = str(attrs.get("device_class") or self._extract_label(entity_id))
        score = _parse_float(attrs.get("confidence"))
        if score is None:
            score = _parse_float(attrs.get("score"))
        if score is None:
            score = _parse_float(attrs.get("top_score"))
        # 缺 confidence 时禁止默认 80——否则无分实体也会触发「人员入侵」假告警。
        if score is None:
            logger.debug("Frigate 检测缺少 confidence，跳过告警: %s", entity_id)
            return
        import re

        camera = re.sub(r"_person$|_car$|_dog$|_cat$|_motion$", "", str(attrs.get("friendly_name") or entity_id))

        dedup_key = f"{camera}:{label}"
        now = int(asyncio.get_running_loop().time() * 1000)
        last = self._dedup_timestamps.get(dedup_key)
        if last is not None and now - last < self._dedup_ms:
            return

        snapshot = {
            "id": f"{camera}:{label}:{now}",
            "entityId": entity_id,
            "camera": camera,
            "label": label,
            "score": min(100.0, max(0.0, score)),
            "box": self._extract_box(attrs),
            "timestamp": iso_now_ms(),
            "snapshotUrl": attrs.get("entity_picture") or attrs.get("snapshot_url") or None,
            "clipUrl": attrs.get("clip_url") or None,
        }
        self._recent_events.insert(0, snapshot)
        if len(self._recent_events) > self._max_events:
            del self._recent_events[self._max_events :]
        self._active_detections[entity_id] = snapshot

        if score > 70:
            logger.info("Frigate 检测 [%s]: %s (%s%%)", camera, label, score)
            await self._bus.emit("frigate.detection", snapshot)

        if label == "person" and score > 75:
            current_mode = self._panel.get_mode()
            allowed = parse_frigate_alarm_modes(self._config().get("frigatePersonAlarmModes"))
            if not allowed or current_mode not in allowed:
                # 未布防时不要消费去重窗口：否则撤防期间的检测会把刚布防后的第一帧人员告警吞掉（时间戳只在真正产出告警后写入）。
                return
            self._dedup_timestamps[dedup_key] = now
            await self._bus.emit(
                "security.alarm",
                {
                    "entityId": entity_id,
                    "friendlyName": f"{camera} 检测到人员",
                    "type": "frigate_person",
                    "zones": ["frigate"],
                    "zoneNames": f"{camera}",
                    "mode": current_mode,
                    "source": "frigate",
                    "timestamp": snapshot["timestamp"],
                },
            )
            from .layout import schedule_security_event_silent

            schedule_security_event_silent(
                self._session_factory,
                "frigate_person",
                f"{camera} 检测到人员（{label} {score:.0f}%）",
                mode=current_mode,
                entity_id=entity_id,
                zones=["frigate"],
                source="frigate",
            )
            return

        self._dedup_timestamps[dedup_key] = now

    def _process_score_update(self, entity_id: str, state: Any, _attrs: dict[str, Any]) -> None:
        detection_id = entity_id.replace("_score", "").replace("sensor.", "binary_sensor.")
        existing = self._active_detections.get(detection_id)
        if existing is not None:
            parsed = _parse_float(state)
            if parsed is not None:
                existing["score"] = parsed

    @staticmethod
    def _extract_label(entity_id: str) -> str:
        parts = entity_id.replace("binary_sensor.", "").split("_")
        for label in _KNOWN_LABELS:
            if label in parts:
                return label
        if "motion" in parts:
            return "motion"
        return parts[-1] if parts else "unknown"

    @staticmethod
    def _extract_box(attrs: dict[str, Any]) -> dict[str, float] | None:
        x = attrs.get("box_x", attrs.get("x", attrs.get("left")))
        y = attrs.get("box_y", attrs.get("y", attrs.get("top")))
        w = attrs.get("box_w", attrs.get("width", attrs.get("w")))
        h = attrs.get("box_h", attrs.get("height", attrs.get("h")))
        if x is not None and y is not None and w is not None and h is not None:
            return {"x": float(x), "y": float(y), "w": float(w), "h": float(h)}
        return None

    def ack_events(self, ids: list[str] | None) -> dict[str, Any]:
        """确认事件（线程安全：集合读写在锁内完成，持久化使用快照）。"""
        count = 0
        with self._dismissed_lock:
            for item in ids or []:
                value = str(item or "").strip()
                if value:
                    self._dismissed_ids.add(value)
                    count += 1
            snapshot = set(self._dismissed_ids)
        self._persist_dismissed_snapshot(snapshot)
        return {"ok": True, "dismissed": count}

    def get_recent_events(self, limit: int = 20) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        dismissed = self._dismissed_snapshot()
        for event in self._recent_events:
            event_id = event.get("id") or f"{event.get('camera')}:{event.get('label')}:{event.get('timestamp')}"
            if event_id in dismissed:
                continue
            out.append({**event, "id": event_id})
            if len(out) >= limit:
                break
        return out

    def get_camera_summary(self) -> dict[str, Any]:
        cameras = [{"name": name, **status} for name, status in self._camera_status.items()]
        return {
            "cameras": cameras,
            "totalCameras": len(cameras),
            "onlineCount": sum(1 for c in cameras if c.get("online")),
            "recentDetections": self.get_recent_events(10),
        }


def _parse_float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):  # fmt: skip
        return None


