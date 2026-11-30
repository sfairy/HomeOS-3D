#!/usr/bin/env python3
"""实时推送的选择性回归：订阅范围缓存与背压检测。

两条都是「静默失效」型缺陷，不会抛错、只会让功能看起来正常：

1. 区域索引未加载时 ``resolve_scope_entities`` 返回空集合，旧实现把它当成「范围内没有
   实体」缓存下来并共享给所有同范围连接 —— 房间墙屏连上后永远收不到状态更新。
2. ``_is_socket_backpressured`` 用 socket.io 的 sid 去查 engine.io 的 sockets 表，
   两张表的键不同，永远查不到，慢客户端保护完全失效。
"""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.realtime.gateway import RealtimeGateway

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


class FakeEntityArea:
    """可控的区域索引：``ready=False`` 模拟启动预热 / invalidate 后的空窗。"""

    def __init__(self, mapping: dict[str, list[str]] | None = None) -> None:
        self.mapping = dict(mapping or {})
        self.ready = True
        self.generation_value = 1
        self.resolutions = 0

    @property
    def is_ready(self) -> bool:
        return self.ready

    @property
    def generation(self) -> int:
        return self.generation_value

    def resolve_scope_entities(self, area_ids: Any, device_ids: Any) -> set[str]:
        self.resolutions += 1
        scope: set[str] = set()
        for area_id in area_ids or []:
            scope.update(self.mapping.get(str(area_id), []))
        return scope


def scope_owner(entity_area: FakeEntityArea) -> Any:
    """``_scope_entities_for`` 的最小宿主替身。

    必须带上 ``_scope_cache``：它现在是 ``RealtimeGateway.__init__`` 里初始化的实例属性
    （惰性 ``getattr`` 兜底已经删掉），替身漏了就等同于「宿主构造不完整」——
    这正是真实代码里该报 AttributeError 的情形，替身不该把它藏起来。

    返回类型标 ``Any`` 是**如实**的标注而不是偷懒：调用的是未绑定方法
    ``RealtimeGateway._scope_entities_for(owner, session)``，``owner`` 只提供该方法
    实际访问的三个属性（``app.state.entity_area`` / ``_scope_cache``），既不是也不是
    一个 ``RealtimeGateway``。标成网关类型只会让类型检查以为这里有真实的套接字管理器。
    """
    return SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(entity_area=entity_area)),
        _scope_cache={},
    )


def test_scope_not_cached_before_index_ready() -> None:
    entity_area = FakeEntityArea({"kitchen": ["light.kitchen"]})
    entity_area.ready = False
    owner = scope_owner(entity_area)
    session = {"areaIds": ["kitchen"]}

    first = RealtimeGateway._scope_entities_for(owner, session)
    check("索引未就绪时不收窄", first is None, repr(first))
    check("索引未就绪时不写缓存", owner._scope_cache == {}, repr(owner._scope_cache))

    # 索引就绪后同一个会话必须能拿到真实范围（旧实现会被毒化成空集合）。
    entity_area.ready = True
    second = RealtimeGateway._scope_entities_for(owner, session)
    check("索引就绪后解析出真实范围", second == {"light.kitchen"}, repr(second))


def test_scope_cache_invalidated_by_generation() -> None:
    entity_area = FakeEntityArea({"kitchen": ["light.kitchen"]})
    owner = scope_owner(entity_area)
    session = {"areaIds": ["kitchen"]}

    check("首轮解析", RealtimeGateway._scope_entities_for(owner, session) == {"light.kitchen"})
    check("第二轮命中缓存不再解析", entity_area.resolutions == 1, str(entity_area.resolutions))

    entity_area.mapping = {"kitchen": ["light.kitchen", "light.kitchen_2"]}
    entity_area.generation_value += 1  # 等价于 registry 变更后的 invalidate()
    refreshed = RealtimeGateway._scope_entities_for(owner, session)
    check(
        "索引换代后缓存失效",
        refreshed == {"light.kitchen", "light.kitchen_2"},
        repr(refreshed),
    )
    check("确实重新解析了一次", entity_area.resolutions == 2, str(entity_area.resolutions))


def test_scope_shared_between_sessions_with_same_areas() -> None:
    """同范围的两个连接共享缓存是预期行为，但绝不能共享到「空集合」。"""
    entity_area = FakeEntityArea({"study": ["light.study"]})
    owner = scope_owner(entity_area)
    a = {"areaIds": ["study"]}
    b = {"areaIds": ["study"]}
    check("连接 A 得到范围", RealtimeGateway._scope_entities_for(owner, a) == {"light.study"})
    check("连接 B 同样得到范围", RealtimeGateway._scope_entities_for(owner, b) == {"light.study"})


def test_scope_non_set_result_fails_open() -> None:
    """resolver 返回非集合时按「不收窄」处理，且不把脏值写进共享缓存。

    这个分支同时承担两个职责：给 ``getattr`` 取到的未定型方法一个类型出口，
    以及在实现被替换 / 打补丁返回错形状时不让一个连接毒化同范围的其它连接。
    """

    class WrongShapeArea(FakeEntityArea):
        def resolve_scope_entities(self, _area_ids: Any, _device_ids: Any) -> Any:
            self.resolutions += 1
            return ["light.kitchen"]  # 形状错误：不是 set

    entity_area = WrongShapeArea({"kitchen": ["light.kitchen"]})
    owner = scope_owner(entity_area)
    session = {"areaIds": ["kitchen"]}

    check("非集合返回按不收窄处理", RealtimeGateway._scope_entities_for(owner, session) is None)
    check("脏值不进缓存", owner._scope_cache == {}, repr(owner._scope_cache))


class FakeEioSocket:
    def __init__(self, *, upgraded: bool = True, pending: int = 0, write_buffer: list | None = None) -> None:
        self.upgraded = upgraded
        self.queue = SimpleNamespace(qsize=lambda: pending)
        self.transport = SimpleNamespace(write_buffer=write_buffer if write_buffer is not None else [])


def bp_owner(sio: Any) -> Any:
    """``_is_socket_backpressured`` 的宿主替身（同样只提供它真正读到的字段）。

    与 :func:`scope_owner` 一样标 ``Any``：这里验证的是「如何从 sid 找到 engine.io
    套接字」这一段逻辑，替身不是也不该是真实的 ``RealtimeGateway``。
    """
    return SimpleNamespace(sio=sio, _backpressure_frames=8)


def test_backpressure_resolves_engineio_sid() -> None:
    """socket.io sid 与 engine.io sid 不同：必须经过 manager 映射才能命中。"""

    class FakeManager:
        def __init__(self) -> None:
            self.calls: list[tuple[str, str]] = []

        def eio_sid_from_sid(self, sid: str, namespace: str) -> str | None:
            self.calls.append((sid, namespace))
            return "eio-" + sid

    socketio_sid = "sio-abc"
    eio_socket = FakeEioSocket(pending=99)
    sio = SimpleNamespace(
        eio=SimpleNamespace(sockets={"eio-" + socketio_sid: eio_socket}),
        manager=FakeManager(),
    )
    owner = bp_owner(sio)

    check(
        "通过映射命中 engine.io socket 并判定背压",
        RealtimeGateway._is_socket_backpressured(owner, socketio_sid) is True,
    )
    check("映射使用了根命名空间", sio.manager.calls == [(socketio_sid, "/")], str(sio.manager.calls))


def test_backpressure_below_threshold_and_unupgraded() -> None:
    class FakeManager:
        def eio_sid_from_sid(self, sid: str, _namespace: str) -> str:
            return "eio-" + sid

    sio = SimpleNamespace(
        eio=SimpleNamespace(sockets={"eio-a": FakeEioSocket(pending=2)}),
        manager=FakeManager(),
    )
    owner = bp_owner(sio)
    check("低于阈值不算背压", RealtimeGateway._is_socket_backpressured(owner, "a") is False)

    # 行为在 PR-23 改过：polling 阶段（未升级）同样要检测 —— 前端是 polling 优先，
    # 弱网首连时那一阶段的写队列同样会被撑大，此前的 `return False` 等于开了个
    # 无保护的窗口。
    sio.eio.sockets["eio-b"] = FakeEioSocket(upgraded=False, pending=999)
    check("未升级（polling）也按队列深度判定背压", RealtimeGateway._is_socket_backpressured(owner, "b") is True)
    sio.eio.sockets["eio-c"] = FakeEioSocket(upgraded=False, pending=1)
    check("polling 且队列浅时不判背压", RealtimeGateway._is_socket_backpressured(owner, "c") is False)


def test_backpressure_missing_socket_fails_open() -> None:
    class FakeManager:
        def eio_sid_from_sid(self, _sid: str, _namespace: str) -> None:
            return None

    sio = SimpleNamespace(eio=SimpleNamespace(sockets={}), manager=FakeManager())
    owner = bp_owner(sio)
    check("查不到 socket 时 fail-open", RealtimeGateway._is_socket_backpressured(owner, "ghost") is False)

    # 没有 eio / manager 的实现（测试替身、旧版本）也不能抛。
    bare = bp_owner(SimpleNamespace())
    check("缺少 eio 时不抛并返回 False", RealtimeGateway._is_socket_backpressured(bare, "ghost") is False)


def main() -> int:
    test_scope_not_cached_before_index_ready()
    test_scope_cache_invalidated_by_generation()
    test_scope_shared_between_sessions_with_same_areas()
    test_scope_non_set_result_fails_open()
    test_backpressure_resolves_engineio_sid()
    test_backpressure_below_threshold_and_unupgraded()
    test_backpressure_missing_socket_fails_open()
    print(f"实时推送选择性与背压自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
