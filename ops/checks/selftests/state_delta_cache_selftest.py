#!/usr/bin/env python3
"""WS 状态增量缓存自检：A6 有界 FIFO 淘汰、过期清理、属性差异去集合分配与输出等价。"""

from __future__ import annotations

import time

from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

ensure_repo_on_path()


def _entry(expires_at: float) -> dict:
    return {"changed": None, "removed": None, "stateChanged": False, "expiresAt": expires_at}


def _old_pick_changed_attributes(old_attrs, new_attrs, skip_keys=None):
    from homeos.backend.api.realtime.state_delta import _values_shallow_equal

    old_attrs = old_attrs or {}
    new_attrs = new_attrs or {}
    changed: dict = {}
    removed: list[str] = []
    for key in set(old_attrs) | set(new_attrs):
        if skip_keys and key in skip_keys:
            continue
        old_value = old_attrs.get(key)
        new_value = new_attrs.get(key)
        if not _values_shallow_equal(old_value, new_value):
            if old_value is not None and new_value is None:
                removed.append(key)
            elif new_value is not None:
                changed[key] = new_value
    return (changed or None), (removed or None)


def _old_to_ws_state_change_payload(event: dict) -> dict:
    from homeos.backend.api.realtime import state_delta as sd

    pipeline_ts = event.get("pipeline_ts") if isinstance(event.get("pipeline_ts"), (int, float)) else None
    base: dict = {
        "entity_id": event.get("entity_id"),
        "old_state": event.get("old_state"),
        "new_state": event.get("new_state"),
        "changed_at": event.get("changed_at"),
    }
    if event.get("removed"):
        base["removed"] = True
        return base
    if pipeline_ts is not None:
        base["_pipelineTs"] = pipeline_ts
    new_state = event.get("new_state")
    old_state = event.get("old_state")
    if not new_state or not old_state:
        return base
    changed_attrs, removed_attrs = _old_pick_changed_attributes(
        (old_state or {}).get("attributes"),
        (new_state or {}).get("attributes"),
        sd.DELTA_ATTR_SKIP,
    )
    state_changed = (old_state or {}).get("state") != (new_state or {}).get("state")
    delta_attr_count = (len(changed_attrs) if changed_attrs else 0) + (
        len(removed_attrs) if removed_attrs else 0
    )
    if not state_changed and delta_attr_count == 0:
        return base
    old_count = len(old_state.get("attributes") or {})
    new_count = len(new_state.get("attributes") or {})
    if delta_attr_count > 0 and delta_attr_count < min(old_count, new_count) * 0.6:
        return sd._build_delta_payload(
            event, new_state.get("state"), changed_attrs, removed_attrs, pipeline_ts
        )
    if state_changed and delta_attr_count <= 8:
        return sd._build_delta_payload(
            event, new_state.get("state"), changed_attrs, removed_attrs, pipeline_ts
        )
    return base


def _normalize_payload(payload: dict) -> dict:
    normalized = dict(payload)
    if normalized.get("removed_attributes"):
        normalized["removed_attributes"] = sorted(normalized["removed_attributes"])
    return normalized


def main() -> int:
    from homeos.backend.api.realtime import state_delta as sd

    saved_cache = dict(sd._delta_cache)
    sd._delta_cache.clear()
    try:
        # ── 1. 容量上限：满容写入只丢最旧一条，不整表清空 ──
        for index in range(sd._DELTA_DIFF_CACHE_MAX):
            sd._store_delta_cache_entry(
                f"k{index}", _entry(1_000_000.0 + index), 1_000.0
            )
        check("缓存容量不超过上限", len(sd._delta_cache) == sd._DELTA_DIFF_CACHE_MAX)
        sd._store_delta_cache_entry("overflow", _entry(2_000_000.0), 1_000.0)
        check("满容写入后条目数保持上限", len(sd._delta_cache) == sd._DELTA_DIFF_CACHE_MAX)
        check("满容写入淘汰最旧条目", "k0" not in sd._delta_cache)
        check(
            "满容写入保留其余热条目",
            "k1" in sd._delta_cache
            and f"k{sd._DELTA_DIFF_CACHE_MAX - 1}" in sd._delta_cache
            and "overflow" in sd._delta_cache,
        )
        check(
            "满容写入没有整表清空",
            len(sd._delta_cache) == sd._DELTA_DIFF_CACHE_MAX
            and sum(1 for key in sd._delta_cache if key.startswith("k")) == sd._DELTA_DIFF_CACHE_MAX - 1,
        )

        # ── 2. 过期条目按插入顺序从队首 O(1) 清理 ──
        sd._delta_cache.clear()
        sd._store_delta_cache_entry("expired-a", _entry(1080.0), 1000.0)
        sd._store_delta_cache_entry("expired-b", _entry(1130.0), 1050.0)
        sd._store_delta_cache_entry("alive-c", _entry(1180.0), 1100.0)
        sd._store_delta_cache_entry("new-d", _entry(1230.0), 1150.0)
        check(
            "过期条目按插入顺序清理",
            list(sd._delta_cache) == ["alive-c", "new-d"],
            str(list(sd._delta_cache)),
        )
        check("未过期条目保留原过期时间", sd._delta_cache["alive-c"]["expiresAt"] == 1180.0)

        # ── 3. 同键重写不增长容量且移入队尾，后续满容仍只淘汰最旧 ──
        sd._delta_cache.clear()
        for index in range(sd._DELTA_DIFF_CACHE_MAX):
            sd._store_delta_cache_entry(f"s{index}", _entry(1_000_000.0), 1_000.0)
        sd._store_delta_cache_entry("s0", _entry(2_000_000.0), 1_001.0)
        check("同键重写后容量不变", len(sd._delta_cache) == sd._DELTA_DIFF_CACHE_MAX)
        check("同键重写更新过期时间并移到队尾", list(sd._delta_cache)[-1] == "s0")
        check("同键重写不提前淘汰其他条目", next(iter(sd._delta_cache)) == "s1")
        sd._store_delta_cache_entry("overflow-2", _entry(2_000_000.0), 1_002.0)
        check(
            "同键重写后满容仍淘汰最旧 s1",
            "s1" not in sd._delta_cache and "s0" in sd._delta_cache and len(sd._delta_cache) == sd._DELTA_DIFF_CACHE_MAX,
        )
        sd._store_delta_cache_entry("s0", _entry(2_000_000.0), 1_003.0)
        check("同键重写不触发额外淘汰", len(sd._delta_cache) == sd._DELTA_DIFF_CACHE_MAX)

        # ── 4. pick_changed_attributes 与旧集合实现逐字段等价 ──
        cases = [
            ({"a": 1, "b": 2}, {"a": 1, "b": 3, "c": 4}, None),
            ({"a": 1, "b": 2}, {"b": 2}, None),
            ({"a": None, "b": 2}, {"a": None, "b": 2}, None),
            ({"a": 1, "b": 2}, {"a": 1}, {"last_changed", "last_updated"}),
            ({"last_changed": "old", "a": 1}, {"last_changed": "new", "a": 1}, {"last_changed"}),
            ({"a": {"x": 1}, "b": [1, 2]}, {"a": {"x": 1}, "b": [1, 3]}, None),
            ({"a": [1, 2]}, {"a": [1, 2]}, None),
            ({}, {"new": None, "added": 5}, None),
            ({"gone": 7, "none_to_none": None}, {"none_to_none": None}, None),
        ]
        for index, (old_attrs, new_attrs, skip_keys) in enumerate(cases):
            expected = _old_pick_changed_attributes(old_attrs, new_attrs, skip_keys)
            actual = sd.pick_changed_attributes(old_attrs, new_attrs, skip_keys)

            def normalize(item):
                return (item[0] or {}, sorted(item[1] or []))

            check(
                f"pick_changed_attributes 与旧实现等价（样例 {index}）",
                normalize(actual) == normalize(expected),
                f"actual={actual!r} expected={expected!r}",
            )

        changed, removed = sd.pick_changed_attributes(
            {"a": 1, "b": 2}, {"b": 2, "c": 3}, sd.DELTA_ATTR_SKIP
        )
        check("属性删除归入 removed", removed == ["a"])
        check("新增/变更归入 changed", changed == {"c": 3})
        changed, removed = sd.pick_changed_attributes(
            {"a": 1, "last_changed": "old"}, {"a": 1, "last_changed": "new"}, sd.DELTA_ATTR_SKIP
        )
        check("skip_keys 完全跳过", changed is None and removed is None)

        # ── 5. to_ws_state_change_payload 与旧实现输出等价 ──
        base_attrs = {f"a{i}": i for i in range(10)}
        delta_change_event = {
            "entity_id": "light.delta",
            "old_state": {
                "state": "on",
                "attributes": {**base_attrs, "last_changed": "old"},
                "last_updated": "2027-01-01T00:00:00Z",
            },
            "new_state": {
                "state": "on",
                "attributes": {**base_attrs, "a0": 99, "last_changed": "new"},
                "last_updated": "2027-01-01T00:01:00Z",
            },
            "changed_at": "2027-01-01T00:01:00Z",
        }
        removed_event = {
            "entity_id": "light.removed-attr",
            "old_state": {
                "state": "on",
                "attributes": {**base_attrs, "obsolete": "x"},
                "last_updated": "2027-01-01T00:00:00Z",
            },
            "new_state": {
                "state": "on",
                "attributes": dict(base_attrs),
                "last_updated": "2027-01-01T00:01:00Z",
            },
            "changed_at": "2027-01-01T00:01:00Z",
        }
        state_change_event = {
            "entity_id": "light.state-change",
            "old_state": {
                "state": "on",
                "attributes": {**base_attrs, "a0": 1},
                "last_updated": "2027-01-01T00:00:00Z",
            },
            "new_state": {
                "state": "off",
                "attributes": {**base_attrs, "a0": 2},
                "last_updated": "2027-01-01T00:01:00Z",
            },
            "changed_at": "2027-01-01T00:01:00Z",
        }
        many_change_event = {
            "entity_id": "light.many-change",
            "old_state": {
                "state": "on",
                "attributes": {f"a{i}": i for i in range(10)},
                "last_updated": "2027-01-01T00:00:00Z",
            },
            "new_state": {
                "state": "off",
                "attributes": {f"a{i}": i + 100 for i in range(8)},
                "last_updated": "2027-01-01T00:01:00Z",
            },
            "changed_at": "2027-01-01T00:01:00Z",
        }
        delete_event = {
            "entity_id": "light.deleted",
            "old_state": {"state": "on", "attributes": {}},
            "new_state": None,
            "changed_at": "2027-01-01T00:01:00Z",
            "removed": True,
        }
        missing_old_event = {
            "entity_id": "light.new",
            "old_state": None,
            "new_state": {"state": "on", "attributes": {}},
            "changed_at": "2027-01-01T00:01:00Z",
        }
        no_change_event = {
            "entity_id": "light.same",
            "old_state": {
                "state": "on",
                "attributes": {**base_attrs, "last_updated": "old"},
                "last_updated": "2027-01-01T00:00:00Z",
            },
            "new_state": {
                "state": "on",
                "attributes": {**base_attrs, "last_updated": "new"},
                "last_updated": "2027-01-01T00:01:00Z",
            },
            "changed_at": "2027-01-01T00:01:00Z",
        }
        events = [
            delta_change_event,
            removed_event,
            state_change_event,
            many_change_event,
            delete_event,
            missing_old_event,
            no_change_event,
        ]
        for event in events:
            sd._delta_cache.clear()
            new_payload = sd.to_ws_state_change_payload(event)
            old_payload = _old_to_ws_state_change_payload(event)
            check(
                f"to_ws 输出与旧实现等价（{event['entity_id']}）",
                _normalize_payload(new_payload) == _normalize_payload(old_payload),
                f"new={new_payload!r} old={old_payload!r}",
            )

        sd._delta_cache.clear()
        payload = sd.to_ws_state_change_payload(delta_change_event)
        check(
            "属性变化命中增量载荷",
            payload.get("_delta") is True and payload.get("changed_attributes") == {"a0": 99},
            repr(payload),
        )
        payload_repeat = sd.to_ws_state_change_payload(delta_change_event)
        check("同事件二次调用命中缓存结果一致", payload_repeat == payload)
        check(
            "删除事件保持显式 removed 标记",
            sd.to_ws_state_change_payload(delete_event).get("removed") is True,
        )

        # ── 6. 运行 100 条新事件：满容后逐个淘汰最旧 seed，不整表清空 ──
        sd._delta_cache.clear()
        now = time.monotonic() * 1000.0
        for index in range(sd._DELTA_DIFF_CACHE_MAX):
            sd._delta_cache[f"seed-{index}"] = _entry(now + 1_000_000.0)
        for index in range(100):
            event = {
                "entity_id": f"light.run-{index}",
                "old_state": {"state": "on", "attributes": base_attrs},
                "new_state": {"state": "off", "attributes": {**base_attrs, "a0": index}},
                "changed_at": "2027-01-01T00:01:00Z",
            }
            sd.to_ws_state_change_payload(event)
        check("批量事件后缓存条目数不超过上限", len(sd._delta_cache) <= sd._DELTA_DIFF_CACHE_MAX)
        check("批量事件后未整表清空", len(sd._delta_cache) == sd._DELTA_DIFF_CACHE_MAX)
        check(
            "批量事件淘汰最旧 100 条 seed",
            "seed-0" not in sd._delta_cache
            and "seed-99" not in sd._delta_cache
            and "seed-100" in sd._delta_cache,
        )
    finally:
        sd._delta_cache.clear()
        sd._delta_cache.update(saved_cache)

    report("WS 状态增量缓存有界淘汰与差异计算")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
