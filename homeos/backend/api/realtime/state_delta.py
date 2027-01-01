from __future__ import annotations

import json
import logging
import math
import os
import time
from collections import OrderedDict
from typing import Any

from ..platform.entity.domain import get_entity_domain

logger = logging.getLogger("homeos.realtime.push_support")

DELTA_ATTR_SKIP = frozenset({"last_changed", "last_updated", "last_reported"})
_DELTA_DIFF_CACHE_TTL_MS = 80
_DELTA_DIFF_CACHE_MAX = 4096
_delta_cache: OrderedDict[str, dict[str, Any]] = OrderedDict()


def _store_delta_cache_entry(cache_key: str, diff: dict[str, Any], now: float) -> None:
    """按插入顺序做 O(1) 有界淘汰：过期从队首清、满容只丢最旧条目，不整表 clear。"""
    cache = _delta_cache
    # 写入时间单调递增且 TTL 固定，队首就是最早过期的一条；队首未过期说明后面都未过期。
    if cache:
        oldest_key = next(iter(cache))
        if cache[oldest_key]["expiresAt"] <= now:
            del cache[oldest_key]
            while cache:
                oldest_key = next(iter(cache))
                if cache[oldest_key]["expiresAt"] > now:
                    break
                del cache[oldest_key]
    # 同键重写移到队尾，保证条目顺序始终与 expiresAt 递增顺序一致。
    if cache_key in cache:
        cache.move_to_end(cache_key)
    elif len(cache) >= _DELTA_DIFF_CACHE_MAX:
        # 满容时只淘汰队首最旧条目（O(1)），绝不整表 clear() 冲掉热条目。
        cache.popitem(last=False)
    cache[cache_key] = diff


def _values_shallow_equal(left: Any, right: Any) -> bool:
    if left is right:
        return True
    if isinstance(left, (dict, list)) or isinstance(right, (dict, list)):
        try:
            return left == right
        except Exception:
            return False
    return left == right


def pick_changed_attributes(
    old_attrs: dict[str, Any] | None,
    new_attrs: dict[str, Any] | None,
    skip_keys: frozenset[str] | None = None,
) -> tuple[dict[str, Any] | None, list[str] | None]:
    old_attrs = old_attrs or {}
    new_attrs = new_attrs or {}
    changed: dict[str, Any] = {}
    removed: list[str] = []
    # 分两遍遍历旧/新属性字典，避免每个事件都构造 set(old) | set(new) 三个集合。
    for key, old_value in old_attrs.items():
        if skip_keys and key in skip_keys:
            continue
        new_value = new_attrs.get(key)
        if old_value is new_value:
            continue
        if isinstance(old_value, (dict, list)) or isinstance(new_value, (dict, list)):
            try:
                if old_value == new_value:
                    continue
            except Exception:
                pass
        elif old_value == new_value:
            continue
        if old_value is not None and new_value is None:
            removed.append(key)
        elif new_value is not None:
            changed[key] = new_value
    for key, new_value in new_attrs.items():
        if key in old_attrs:
            continue
        if skip_keys and key in skip_keys:
            continue
        if new_value is not None and not _values_shallow_equal(None, new_value):
            changed[key] = new_value
    return (changed or None), (removed or None)


def _compute_state_diff(event: dict[str, Any]) -> dict[str, Any]:
    changed, removed = pick_changed_attributes(
        (event.get("old_state") or {}).get("attributes"),
        (event.get("new_state") or {}).get("attributes"),
        DELTA_ATTR_SKIP,
    )
    return {
        "changed": changed,
        "removed": removed,
        "stateChanged": (event.get("old_state") or {}).get("state") != (event.get("new_state") or {}).get("state"),
    }


def _fingerprint_attributes(attrs: dict[str, Any] | None) -> str:
    if not attrs:
        return ""
    out = ""
    for key in attrs:
        if key in DELTA_ATTR_SKIP:
            continue
        value = attrs[key]
        out += f"{key}:{'undefined' if value is None else _stable_json(value)};"
    return out


def _stable_json(value: Any) -> str:
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=False, separators=(",", ":"))
    except (TypeError, ValueError):  # fmt: skip
        return str(value)


def _build_cache_key(event: dict[str, Any]) -> str:
    old_state = event.get("old_state") or {}
    new_state = event.get("new_state") or {}
    new_updated = new_state.get("last_updated") or new_state.get("last_changed")
    if new_updated:
        old_attrs = old_state.get("attributes")
        new_attrs = new_state.get("attributes")
        return (
            f"{event.get('entity_id')}|{old_state.get('state', '')}|{new_state.get('state', '')}"
            f"|{new_updated}|{old_state.get('last_updated') or old_state.get('last_changed') or ''}"
            f"|{len(old_attrs) if isinstance(old_attrs, dict) else 0}"
            f"|{len(new_attrs) if isinstance(new_attrs, dict) else 0}"
        )
    key = f"{event.get('entity_id')}|{old_state.get('state', '')}|{new_state.get('state', '')}"
    key += f"|o:{_fingerprint_attributes(old_state.get('attributes'))}"
    key += f"|n:{_fingerprint_attributes(new_state.get('attributes'))}"
    return key


def _build_delta_payload(
    event: dict[str, Any],
    state: Any,
    changed_attrs: dict[str, Any] | None,
    removed_attrs: list[str] | None,
    pipeline_ts: float | None,
) -> dict[str, Any]:
    """构造增量载荷：``_delta`` 表达「只带变更字段」，客户端据此合并而非整条替换。"""
    payload: dict[str, Any] = {
        "entity_id": event.get("entity_id"),
        "old_state": None,
        "new_state": None,
        "changed_at": event.get("changed_at"),
        "_delta": True,
        "state": state,
    }
    if changed_attrs:
        payload["changed_attributes"] = changed_attrs
    if removed_attrs:
        payload["removed_attributes"] = removed_attrs
    if pipeline_ts is not None:
        payload["_pipelineTs"] = pipeline_ts
    return payload


def to_ws_state_change_payload(event: dict[str, Any]) -> dict[str, Any]:
    pipeline_ts = event.get("pipeline_ts") if isinstance(event.get("pipeline_ts"), (int, float)) else None
    base: dict[str, Any] = {
        "entity_id": event.get("entity_id"),
        "old_state": event.get("old_state"),
        "new_state": event.get("new_state"),
        "changed_at": event.get("changed_at"),
    }
    # 删除事件：``new_state`` 为 None。必须显式标记，否则客户端无法区分「实体被删了」和「这条 delta 没带完整状态」（后者应合并而不是删除）。
    if event.get("removed"):
        base["removed"] = True
        return base
    if pipeline_ts is not None:
        base["_pipelineTs"] = pipeline_ts

    new_state = event.get("new_state")
    old_state = event.get("old_state")
    if not new_state or not old_state:
        return base

    cache_key = _build_cache_key(event)
    now = time.monotonic() * 1000
    cached = _delta_cache.get(cache_key)
    if cached is not None and cached["expiresAt"] > now:
        diff = cached
    else:
        diff = {**_compute_state_diff(event), "expiresAt": now + _DELTA_DIFF_CACHE_TTL_MS}
        _store_delta_cache_entry(cache_key, diff, now)

    changed_attrs = diff["changed"]
    removed_attrs = diff["removed"]
    delta_attr_count = (len(changed_attrs) if changed_attrs else 0) + (len(removed_attrs) if removed_attrs else 0)

    if not diff["stateChanged"] and delta_attr_count == 0:
        return base

    old_count = len(old_state.get("attributes") or {})
    new_count = len(new_state.get("attributes") or {})

    if delta_attr_count > 0 and delta_attr_count < min(old_count, new_count) * 0.6:
        return _build_delta_payload(event, new_state.get("state"), changed_attrs, removed_attrs, pipeline_ts)

    if diff["stateChanged"] and delta_attr_count <= 8:
        return _build_delta_payload(event, new_state.get("state"), changed_attrs, removed_attrs, pipeline_ts)

    return base


def parse_state_replay_params(since_raw: Any, last_event_id_raw: Any) -> tuple[float, int]:
    since_ms = 0.0
    last_event_id = 0
    if since_raw:
        text = str(since_raw).strip()
        # 前端 WS 握手送的是 epoch 毫秒（数字），REST 增量接口同样口径；早期实现只认 RFC 2822 日期串，数字会解析失败 → since=0 → 每次重连都走全量快照。
        if text.isdigit():
            since_ms = float(int(text))
        elif text:
            try:
                from email.utils import parsedate_to_datetime

                since_ms = parsedate_to_datetime(text).timestamp() * 1000
            except Exception:
                since_ms = 0.0
    if last_event_id_raw:
        try:
            last_event_id = int(str(last_event_id_raw), 10)
        except (TypeError, ValueError):  # fmt: skip
            last_event_id = 0
    return (since_ms if not math.isnan(since_ms) else 0.0), last_event_id


def should_replay_state(since_ms: float, last_event_id: int) -> bool:
    return since_ms > 0 or last_event_id > 0


def resolve_user_room_key(user: dict[str, Any], fallback_id: str | None = None) -> str:
    value = user.get("userId") or user.get("username") or fallback_id or "anon"
    return f"user:{value}"


def _is_entity_domain_subscribed(entity_id: str, subscribed: set[str] | None, critical_domains: Any) -> bool:
    if not subscribed:
        return True
    domain = get_entity_domain(entity_id)
    critical = critical_domains if isinstance(critical_domains, set) else set(critical_domains)
    if domain in critical:
        return True
    return domain in subscribed


def is_entity_visible_to_client(
    entity_id: str,
    subscribed: set[str] | None,
    pinned: set[str] | None,
    critical_domains: Any,
    cold_on_demand: bool,
    scope_entities: set[str] | None = None,
) -> bool:
    if pinned and entity_id in pinned:
        return True
    if scope_entities is not None and entity_id not in scope_entities:
        return False
    if not cold_on_demand:
        return True
    return _is_entity_domain_subscribed(entity_id, subscribed, critical_domains)


WS_BUFFER_MIN_BYTES = 8 * 1024 * 1024
WS_BUFFER_MAX_BYTES = 50 * 1024 * 1024
WS_BUFFER_ENV = "WS_PUSH_MAX_BUFFER_MB"

#: 单连接写队列背压帧上限（Koa/engineio 的 queue + write_buffer 帧数）。
WS_PUSH_BACKPRESSURE_FRAMES_ENV = "HOMEOS_WS_PUSH_BACKPRESSURE_FRAMES"
WS_PUSH_BACKPRESSURE_FRAMES_DEFAULT = 512
WS_PUSH_BACKPRESSURE_FRAMES_MIN = 16
#: 上限从 65536 降到 2048：配到 65536 等于把「内存保护」关掉 —— 单客户端积压512 帧就已经是 100–300MB 量级，误配一次就把进程推向 OOM。
WS_PUSH_BACKPRESSURE_FRAMES_MAX = 2048


def compute_ws_max_buffer_bytes(entity_count: int = 0) -> int:
    if entity_count <= 2000:
        return WS_BUFFER_MIN_BYTES
    if entity_count <= 5000:
        return 32 * 1024 * 1024
    return WS_BUFFER_MAX_BYTES


def resolve_ws_max_buffer_bytes(entity_count: int = 0) -> int:
    """环境变量 ``WS_PUSH_MAX_BUFFER_MB`` 优先（需在 8~50 范围），否则按实体数分档。"""
    raw = os.getenv(WS_BUFFER_ENV)
    if raw is not None and raw.strip():
        try:
            env_mb = float(raw.strip())
        except ValueError:
            env_mb = float("nan")
        if not math.isnan(env_mb) and 8 <= env_mb <= 50:
            return round(env_mb * 1024 * 1024)
    return compute_ws_max_buffer_bytes(entity_count)


def resolve_ws_push_backpressure_frames() -> int:
    """单连接写队列背压帧上限：环境变量优先，非法值回退 512，并夹进安全区间。

    下限 16 防止配置成 0 后每条变更都触发「丢包 + 建议重同步」的风暴；上限 65536
    防止误配成天文数字把内存保护变成无界队列。
    """
    raw = os.getenv(WS_PUSH_BACKPRESSURE_FRAMES_ENV)
    if raw is not None and raw.strip():
        try:
            frames = int(float(raw.strip()))
        except ValueError:
            logger.debug("背压帧上限配置非法,回退默认 %s: %r", WS_PUSH_BACKPRESSURE_FRAMES_DEFAULT, raw)
            frames = WS_PUSH_BACKPRESSURE_FRAMES_DEFAULT
        if frames < WS_PUSH_BACKPRESSURE_FRAMES_MIN or frames > WS_PUSH_BACKPRESSURE_FRAMES_MAX:
            frames = WS_PUSH_BACKPRESSURE_FRAMES_DEFAULT
        return frames
    return WS_PUSH_BACKPRESSURE_FRAMES_DEFAULT
