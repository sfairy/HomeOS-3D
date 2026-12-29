"""HA 媒体音箱广播配置的磁盘读写与规范化。

对齐 ``ha-media-announce.service.js`` 的文件契约：``ha-broadcast-speakers.json`` 与
数据库同目录（``data_dir``），结构固定为对象数组；原子写（同目录临时文件 + rename，
``0o600``），损坏 / ENOENT 容错为空配置。
"""

from __future__ import annotations

import json
import logging
import math
import os
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

logger = logging.getLogger("homeos.voice.ha_broadcast")

CONFIG_FILE_NAME = "ha-broadcast-speakers.json"

DEFAULT_DAY_VOLUME = 0.6
DEFAULT_NIGHT_VOLUME = 0.4
MIN_VOLUME = 0.1
MAX_VOLUME = 1.0


class BroadcastConfigError(Exception):
    """配置输入不合法（API 层映射成 400）。"""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


def clamp_volume(value: Any, fallback: float) -> float:
    """音量夹紧 0.1–1.0 并四舍五入到 2 位小数（与 JS ``Math.round(x*100)/100`` 同口径）。"""
    if value is None or isinstance(value, bool):
        return fallback
    try:
        num = float(value)
    except (TypeError, ValueError):
        return fallback
    if not math.isfinite(num):
        return fallback
    clamped = min(MAX_VOLUME, max(MIN_VOLUME, num))
    return math.floor(clamped * 100 + 0.5) / 100


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _opt_text(value: Any) -> str | None:
    text = _text(value)
    return text or None


def normalize_origin(raw: str) -> str:
    """校验 ``lanBaseUrl``：仅 http/https，仅协议+主机+端口（拒绝路径/查询/哈希）。"""
    trimmed = raw.strip().rstrip("/")
    try:
        parsed = urlsplit(trimmed)
        # urlsplit 很宽松（如 ``http://`` 的 hostname 为空），这里显式要求 host 存在。
        if not parsed.scheme or not parsed.netloc or not parsed.hostname:
            raise ValueError("missing host")
    except ValueError as exc:
        raise BroadcastConfigError("局域网音频地址格式无效，请输入如 http://10.0.0.7:8125") from exc
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        raise BroadcastConfigError("局域网音频地址仅支持 http:// 或 https://")
    if (parsed.path and parsed.path != "/") or parsed.query or parsed.fragment:
        raise BroadcastConfigError("请只填写协议、主机和端口，例如 http://10.0.0.7:8125")
    return f"{scheme}://{parsed.netloc}"


def normalize_speaker(raw: Any) -> dict[str, Any] | None:
    """读取时规范化单条音箱配置；非 ``media_player.`` 条目返回 ``None``。"""
    if not isinstance(raw, dict):
        return None
    entity_id = raw.get("entityId")
    if not isinstance(entity_id, str):
        return None
    trimmed = entity_id.strip()
    if not trimmed.startswith("media_player."):
        return None
    return {
        "entityId": trimmed,
        "enabled": raw.get("enabled") is True,
        "areaId": _opt_text(raw.get("areaId")),
        "roomLabel": _opt_text(raw.get("roomLabel")),
        "dayVolume": clamp_volume(raw.get("dayVolume"), DEFAULT_DAY_VOLUME),
        "nightVolume": clamp_volume(raw.get("nightVolume"), DEFAULT_NIGHT_VOLUME),
        "quietHoursMuted": raw.get("quietHoursMuted") is True,
        "restoreAfterPlay": raw.get("restoreAfterPlay") is not False,
    }


def normalize_config(raw: Any) -> dict[str, Any]:
    lan_raw = raw.get("lanBaseUrl") if isinstance(raw, dict) else None
    lan_base_url = (
        lan_raw.strip().rstrip("/") if isinstance(lan_raw, str) and lan_raw.strip() else None
    )
    speakers_raw = raw.get("speakers") if isinstance(raw, dict) else None
    speakers: list[dict[str, Any]] = []
    if isinstance(speakers_raw, list):
        for item in speakers_raw:
            normalized = normalize_speaker(item)
            if normalized is not None:
                speakers.append(normalized)
    return {"lanBaseUrl": lan_base_url, "speakers": speakers}


def broadcast_config_path(data_dir: Path | str | None) -> Path | None:
    """HA 音箱广播配置文件路径（与数据库同 data_dir）。"""
    return Path(data_dir) / CONFIG_FILE_NAME if data_dir else None


class BroadcastConfigStore:
    """``ha-broadcast-speakers.json`` 的读写器。

    ``data_dir`` 为空时退化为进程内内存（测试 / 未配置数据目录），保证服务仍可工作。
    """

    def __init__(self, data_dir: Path | str | None = None) -> None:
        self._data_dir = Path(data_dir) if data_dir else None
        self._memory: dict[str, Any] = {"lanBaseUrl": None, "speakers": []}

    @property
    def file_path(self) -> Path | None:
        return self._data_dir / CONFIG_FILE_NAME if self._data_dir is not None else None

    def read(self) -> dict[str, Any]:
        path = self.file_path
        if path is None:
            return normalize_config(self._memory)
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {"lanBaseUrl": None, "speakers": []}
        except Exception as exc:  # JSON 损坏 / 权限问题：容错为空配置
            logger.warning("Failed to read %s: %s", CONFIG_FILE_NAME, exc)
            return {"lanBaseUrl": None, "speakers": []}
        return normalize_config(raw)

    def write(self, config: dict[str, Any]) -> None:
        normalized = normalize_config(config)
        path = self.file_path
        if path is None:
            self._memory = normalized
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_name(f"{path.name}.{uuid.uuid4()}")
        payload = json.dumps(normalized, ensure_ascii=False, indent=2).encode("utf-8")
        try:
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp, path)
        finally:
            try:
                temp.unlink(missing_ok=True)
            except OSError:
                pass


__all__ = [
    "CONFIG_FILE_NAME",
    "DEFAULT_DAY_VOLUME",
    "DEFAULT_NIGHT_VOLUME",
    "MAX_VOLUME",
    "MIN_VOLUME",
    "BroadcastConfigError",
    "BroadcastConfigStore",
    "broadcast_config_path",
    "clamp_volume",
    "normalize_config",
    "normalize_origin",
    "normalize_speaker",
]
