#!/usr/bin/env python3

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.home_mode import runtime as runtime_module
from homeos.backend.src.domains.home_mode.runtime import HomeModeTriggerOccurrenceStore


class FakeKv:
    """替身 ``runtime_kv``：无数据库也能验证 load / persist 往返。"""

    def __init__(self) -> None:
        self.data: dict[str, object] = {}

    def load(self, _session: object, key: str):
        return self.data.get(key)

    def persist(self, _session_factory, key: str, value: object) -> None:
        self.data[key] = value


class FakeSession:
    def __enter__(self):
        return self

    def __exit__(self, *_exc) -> None:
        return None


def with_kv(kv: FakeKv):
    """临时替换 runtime 模块里的 load/persist 实现。"""
    original_load, original_persist = runtime_module.load_runtime_kv, runtime_module.persist_runtime_kv
    runtime_module.load_runtime_kv = kv.load
    runtime_module.persist_runtime_kv = kv.persist
    return original_load, original_persist


def test_round_trip_same_day() -> None:
    kv = FakeKv()
    original = with_kv(kv)
    try:
        store = HomeModeTriggerOccurrenceStore(FakeSession)
        store.persist("2026-11-28", {"mode1@time@22:30@2026-11-28": 1})
        day, keys = store.load()
        check("读回同一天的记录", day == "2026-11-28", day)
        check("occurrence 键完整", list(keys) == ["mode1@time@22:30@2026-11-28"], str(keys))
    finally:
        runtime_module.load_runtime_kv, runtime_module.persist_runtime_kv = original


def test_cross_day_record_is_ignored_by_caller() -> None:
    """跨天判断在 service 侧：store 只负责原样返回，调用方按 day 过滤。"""
    kv = FakeKv()
    original = with_kv(kv)
    try:
        store = HomeModeTriggerOccurrenceStore(FakeSession)
        store.persist("2026-11-27", {"mode1@time@22:30@2026-11-27": 1})
        day, keys = store.load()
        check("昨天记录仍原样返回", day == "2026-11-27" and bool(keys), f"{day} {keys}")
        check("调用方据 day 判定不还原", day != "2026-11-28")
    finally:
        runtime_module.load_runtime_kv, runtime_module.persist_runtime_kv = original


def test_corrupt_kv_falls_back_to_empty() -> None:
    kv = FakeKv()
    kv.data[runtime_module.TIME_OCCURRENCES_CONFIG_ID] = ["not", "a", "dict"]
    original = with_kv(kv)
    try:
        store = HomeModeTriggerOccurrenceStore(FakeSession)
        day, keys = store.load()
        check("脏数据按无记录处理", day == "" and keys == {}, f"{day} {keys}")
    finally:
        runtime_module.load_runtime_kv, runtime_module.persist_runtime_kv = original


def test_persist_failure_does_not_raise() -> None:
    def boom(*_args, **_kwargs):
        raise RuntimeError("db down")

    original_load, original_persist = with_kv(FakeKv())
    runtime_module.persist_runtime_kv = boom
    try:
        store = HomeModeTriggerOccurrenceStore(FakeSession)
        # 落盘失败只留日志：绝不能把一次已经成功的模式激活变成异常。
        store.persist("2026-11-28", {"x": 1})
    finally:
        runtime_module.load_runtime_kv, runtime_module.persist_runtime_kv = original_load, original_persist


def _trigger_deps(calls: list[str]):
    """触发器执行所需的最小 deps 替身（记录激活次数）。"""

    class Deps:
        def get_home_timezone(self) -> str:
            return "Asia/Shanghai"

        async def get_active_modes(self) -> list[dict]:
            return []

        def get_trigger_cooldown_ms(self) -> int:
            return 0

        async def find_mode(self, mode_id: str) -> dict:
            return {"id": mode_id, "name": "回家", "exclusiveGroup": "default", "priority": 50}

        def log(self, _message: str) -> None:
            return None

        def warn(self, _message: str) -> None:
            return None

        async def request_activate(self, mode_id: str, _meta: dict) -> dict:
            calls.append(mode_id)
            return {"success": True}

        async def fetch_entity_state(self, _entity_id: str) -> dict | None:
            return None

    return Deps()


def test_occurrence_blocks_replay() -> None:
    """真正驱动一次时间绑定：同一天第二次必须不再激活。

    旧断言只是「往 dict 里写一个键，再断言这个键存在」—— 删掉生产代码里的去重分支
    它依然通过（一次重启就会把模式脚本 / 锁阀重放一遍）。
    """
    from datetime import UTC, datetime

    from homeos.backend.src.domains.home_mode.triggers import (
        HomeModeTriggerBinding,
        HomeModeTriggersState,
        _handle_time_binding,
    )

    calls: list[str] = []
    deps = _trigger_deps(calls)
    state = HomeModeTriggersState()
    binding = HomeModeTriggerBinding(
        mode_id="mode1",
        mode_name="回家",
        trigger={"type": "time", "at": "22:30"},
    )
    now = datetime(2026, 11, 28, 14, 30, 30, tzinfo=UTC)  # = 东八区 22:30:30，落在宽限期内
    parts = {"year": 2026, "month": 11, "day": 28}
    state.time_occurrence_day = "2026-11-28"
    # 键格式必须与生产代码一致：``mode_id@HH:MM@YYYY-MM-DD``（``_time_binding_due`` 的
    # ``label`` 对时间触发就是 ``at``）。旧自检用的是 ``mode1@time@22:30@...`` —— 一个
    # 生产代码永远不会生成的键，所以那条断言永远为真。
    state.fired_time_occurrences = {"mode1@22:30@2026-11-28": 1}

    import asyncio

    asyncio.run(_handle_time_binding(state, deps, binding, now, parts, 5, "2026-11-28"))
    check("已有 occurrence 时不再激活", calls == [], str(calls))

    # 清掉记录后同一条绑定必须能激活（证明上面的空调用是去重分支生效，而不是时间不匹配）。
    state.fired_time_occurrences.clear()
    asyncio.run(_handle_time_binding(state, deps, binding, now, parts, 5, "2026-11-28"))
    check("清空记录后正常激活一次", calls == ["mode1"], str(calls))
    check(
        "激活成功后记录 occurrence",
        "mode1@22:30@2026-11-28" in state.fired_time_occurrences,
        str(state.fired_time_occurrences),
    )


def test_caller_ignores_yesterday_occurrences() -> None:
    """``_restore_time_occurrences`` 只还原当天：昨天的记录不能压制今天的触发。"""
    import asyncio

    from homeos.backend.src.domains.home_mode.service import HomeModeService
    from homeos.backend.src.domains.home_mode.triggers import HomeModeTriggersState

    class FakeOccurrences:
        def __init__(self, day: str, keys: dict[str, int]) -> None:
            self._day = day
            self._keys = keys

        def load(self):
            return self._day, self._keys

        def persist(self, *_args) -> None:
            return None

    # ``Any``：只提供该方法读到的三个字段（记录仓 / 时区 / 触发器状态）的替身，
    # 不是完整的 ``HomeModeService``（那需要数据库、HA 连接器与通知通道）。
    owner: Any = SimpleNamespace(
        _time_occurrences=FakeOccurrences("2026-11-27", {"mode1@time@22:30@2026-11-27": 1}),
        _home_timezone="Asia/Shanghai",
        _trigger_state=HomeModeTriggersState(),
    )
    asyncio.run(HomeModeService._restore_time_occurrences(owner))
    check("昨天的记录不被还原", owner._trigger_state.fired_time_occurrences == {}, str(owner._trigger_state))
    check("当天标记也不被写入", owner._trigger_state.time_occurrence_day == "", owner._trigger_state.time_occurrence_day)


def main() -> int:
    test_round_trip_same_day()
    test_cross_day_record_is_ignored_by_caller()
    test_corrupt_kv_falls_back_to_empty()
    test_persist_failure_does_not_raise()
    test_occurrence_blocks_replay()
    report("时间触发器跨重启去重")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
