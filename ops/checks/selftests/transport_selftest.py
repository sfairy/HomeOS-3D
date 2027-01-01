#!/usr/bin/env python3
"""command_proxy、socketio_origin、realtime_scope、websocket_transport 的业务自检（合并模块）。

由 4 个原 *_selftest.py 合并而来：command_proxy, socketio_origin, realtime_scope, websocket_transport。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _command_proxy() -> None:


    import asyncio
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.devices.commands.command_proxy import CommandProxyService
    from homeos.backend.api.platform.http.errors import BusinessException


    class FakeConnector:
        """可控的连接器：``connected`` 切换即可模拟断连 / 重连。"""

        def __init__(self) -> None:
            self.connected = False
            self.calls: list[tuple[str, str, str]] = []
            self.fail_next = 0

        async def get_status(self) -> dict[str, Any]:
            return {"connected": self.connected}

        async def call_service(
            self,
            domain: str,
            service: str,
            entity_id: str,
            service_data: dict[str, Any],
            return_response: bool,
            idempotency_key: str | None,
        ) -> dict[str, Any]:
            if self.fail_next > 0:
                self.fail_next -= 1
                raise RuntimeError("HA not connected")
            self.calls.append((domain, service, entity_id))
            return {"ok": True, "entity_id": entity_id}


    def build(connected: bool = False) -> tuple[CommandProxyService, FakeConnector]:
        connector = FakeConnector()
        connector.connected = connected
        service = CommandProxyService(session_factory=lambda: None, connector=connector)
        return service, connector


    def dto(domain: str, service_name: str, entity: str, **extra: Any) -> dict[str, Any]:
        return {"domain": domain, "service": service_name, "entity_id": entity, "service_data": dict(extra)}


    def test_offline_enqueue() -> None:
        proxy, connector = build(connected=False)
        result = asyncio.run(proxy.call_service(dto("light", "turn_on", "light.a")))
        check("断连时入队而非失败", result["queued"] is True and result["pending"] is True, str(result))
        check("待下发计数为 1", proxy.offline_pending_count() == 1, str(proxy.offline_pending_count()))
        check("断连期间没有真的下发", connector.calls == [], str(connector.calls))


    def test_last_intent_wins() -> None:
        proxy, _connector = build(connected=False)

        async def run() -> None:
            await proxy.call_service(dto("light", "turn_on", "light.a"))
            await proxy.call_service(dto("switch", "turn_on", "switch.b"))
            await proxy.call_service(dto("light", "turn_off", "light.a"))
            await proxy.call_service(dto("light", "turn_on", "light.a"))

        asyncio.run(run())
        check("同一实体只留一条意图", proxy.offline_pending_count() == 2, str(proxy.offline_pending_count()))
        queued = proxy._offline_queue["light.a"][1]
        check("留下的是最后一次意图", queued["service"] == "turn_on", str(queued["service"]))


    def test_not_replayable() -> None:
        proxy, _connector = build(connected=False)

        async def run_dangerous() -> None:
            try:
                await proxy.call_service(dto("lock", "unlock", "lock.front_door"))
            except BusinessException:
                return
            raise AssertionError("高风险命令应当在断连时被拒绝")

        asyncio.run(run_dangerous())
        check("高风险命令不入队", proxy.offline_pending_count() == 0, str(proxy.offline_pending_count()))

        async def run_toggle() -> None:
            # 非幂等 service 不进队列（会走到「直接下发」，断连时抛业务异常）
            try:
                await proxy.call_service(dto("light", "toggle", "light.a"))
            except BusinessException:
                return
            raise AssertionError("toggle 在断连时应当失败而不是排队")

        asyncio.run(run_toggle())
        check("toggle 不入队", proxy.offline_pending_count() == 0, str(proxy.offline_pending_count()))


    def test_replay() -> None:
        proxy, connector = build(connected=False)

        async def run() -> int:
            await proxy.call_service(dto("light", "turn_on", "light.a"))
            await proxy.call_service(dto("cover", "open_cover", "cover.b"))
            connector.connected = True
            return await proxy.replay_offline()

        replayed = asyncio.run(run())
        check("补发返回成功条数 2", replayed == 2, str(replayed))
        check(
            "重连后两条都补发",
            connector.calls == [("light", "turn_on", "light.a"), ("cover", "open_cover", "cover.b")],
            str(connector.calls),
        )
        check("队列已清空", proxy.offline_pending_count() == 0, str(proxy.offline_pending_count()))


    def test_replay_stops_when_disconnected_again() -> None:
        proxy, connector = build(connected=False)

        async def run() -> None:
            await proxy.call_service(dto("light", "turn_on", "light.a"))
            await proxy.call_service(dto("light", "turn_on", "light.b"))
            connector.connected = True
            connector.fail_next = 1  # 第一条补发时 HA 又断了
            await proxy.replay_offline()

        asyncio.run(run())
        check("再次断连时停止补发并保留剩余条目", proxy.offline_pending_count() == 2, str(proxy.offline_pending_count()))


    def test_online_path_unchanged() -> None:
        proxy, connector = build(connected=True)

        async def run() -> dict[str, Any]:
            return await proxy.call_service(dto("light", "turn_on", "light.a"))

        result = asyncio.run(run())
        check("在线时直接下发", connector.calls == [("light", "turn_on", "light.a")], str(connector.calls))
        check("在线时不标记为排队", bool(result.get("queued")) is False, str(result.get("queued")))
        check("在线时队列为空", proxy.offline_pending_count() == 0)


    def test_replay_with_idempotency_key() -> None:
        """回归 P1：补发不能命中入队时自己写下的「已排队」幂等缓存。

        断连入队会把 queued 结果记成 done 条目；补发若沿用同一个 key，会命中缓存直接返回
        ``replayed``，命令从未下发却被计入补发成功 —— 用户以为灯关了，灯还亮着。
        """
        proxy, connector = build(connected=False)
        payload = dto("light", "turn_on", "light.a")
        payload["idempotency_key"] = "k-replay-1"

        async def run() -> int:
            queued = await proxy.call_service(dict(payload))
            check("带幂等键断连时仍然排队", queued.get("queued") is True, str(queued))
            connector.connected = True
            return await proxy.replay_offline()

        replayed = asyncio.run(run())
        check("带幂等键的队列确实补发成功", replayed == 1, str(replayed))
        check(
            "补发真的下发到了连接器",
            connector.calls == [("light", "turn_on", "light.a")],
            str(connector.calls),
        )
        check("补发后队列清空", proxy.offline_pending_count() == 0)


    def test_queued_is_not_control_success() -> None:
        """排队/待首次下发都不能算「控制成功」，否则管家会谎报已执行。"""
        from homeos.backend.api.modules.devices.commands.command_proxy import is_control_success

        check("queued 不算控制成功", is_control_success({"success": True, "queued": True, "pending": True}) is False)
        check("pending 不算控制成功", is_control_success({"success": True, "pending": True}) is False)
        check("真实成功仍算成功", is_control_success({"success": True, "verified": True}) is True)
        check("未验证状态不算成功", is_control_success({"success": True, "verified": False}) is False)

        proxy, _connector = build(connected=False)

        async def run() -> dict[str, Any]:
            return await proxy.call_service(dto("light", "turn_on", "light.a"))

        queued_result = asyncio.run(run())
        check("入队结果整体不算控制成功", is_control_success(queued_result) is False, str(queued_result))


    def test_entity_lock_serial_and_eviction() -> None:
        """A7：同实体严格串行、不同实体不互相阻塞，且 LRU 不淘汰在途/等待中的锁。"""
        from homeos.backend.api.modules.devices.commands.command_proxy import _ENTITY_LOCK_MAX_ENTRIES

        proxy, _connector = build(connected=True)

        async def run() -> None:
            order: list[str] = []

            async def same_entity(tag: str) -> None:
                async with proxy._entity_locked("light.serial"):
                    order.append(f"start:{tag}")
                    await asyncio.sleep(0.01)
                    order.append(f"end:{tag}")

            await asyncio.gather(same_entity("a"), same_entity("b"))
            check(
                "同实体严格串行（后一命令在前一结束后开始）",
                order == ["start:a", "end:a", "start:b", "end:b"],
                str(order),
            )

            first_entered = asyncio.Event()
            release_first = asyncio.Event()

            async def slower() -> None:
                async with proxy._entity_locked("light.slow"):
                    first_entered.set()
                    await release_first.wait()

            async def quicker() -> None:
                await first_entered.wait()
                async with proxy._entity_locked("light.quick"):
                    pass
                release_first.set()

            await asyncio.wait_for(asyncio.gather(slower(), quicker()), timeout=1.0)
            check("不同实体不被慢实体阻塞", release_first.is_set())

            entered = asyncio.Event()
            release = asyncio.Event()
            waiter_entered = asyncio.Event()

            async def holder() -> None:
                async with proxy._entity_locked("light.held"):
                    entered.set()
                    await release.wait()

            async def waiter() -> None:
                async with proxy._entity_locked("light.held"):
                    waiter_entered.set()

            held_task = asyncio.create_task(holder())
            await entered.wait()
            waiter_task = asyncio.create_task(waiter())
            await asyncio.sleep(0)
            for index in range(_ENTITY_LOCK_MAX_ENTRIES + 32):
                proxy._entity_lock_entry(f"light.fill-{index}")
            check("在途锁不被 LRU 淘汰", "light.held" in proxy._entity_locks)
            check("锁表不超过上限", len(proxy._entity_locks) <= _ENTITY_LOCK_MAX_ENTRIES, str(len(proxy._entity_locks)))
            check("等待者仍在同一锁条目", proxy._entity_locks["light.held"].waiters == 2)
            release.set()
            await held_task
            await waiter_task
            check("等待者确实拿到锁并完成", waiter_entered.is_set())
            check(
                "释放后引用归零且空闲项可被淘汰",
                proxy._entity_locks["light.held"].waiters == 0,
                str(proxy._entity_locks["light.held"].waiters),
            )

        asyncio.run(run())


    def main() -> int:
        test_offline_enqueue()
        test_last_intent_wins()
        test_not_replayable()
        test_replay()
        test_replay_stops_when_disconnected_again()
        test_online_path_unchanged()
        test_replay_with_idempotency_key()
        test_queued_is_not_control_success()
        test_entity_lock_serial_and_eviction()
        report("命令出口")
        return 0
    main()


def _socketio_origin() -> None:
    """Socket.IO 来源自检：跨站且不带 Origin 的握手必须被拒，同源握手不能受影响。

    ## 为什么需要它

    ``engineio`` 只在**Origin 存在时**才调用我们的来源判定（``server.py`` 的 ``if origin:``
    分支），所以「没带 Origin」等于完全不做校验。而浏览器的**同源 XHR GET** 握手本来就不带
    Origin（只有 POST 才带），因此不能简单拒绝缺 Origin 的请求 —— 那会把面板的实时通道
    整个打断（表现为「连上又掉、状态不刷新」）。

    正确判据是浏览器自己设置、页面脚本无法伪造的 ``Sec-Fetch-Site``：

    - ``same-origin`` / ``none`` → 放行（同源页面 / 用户直接打开）；
    - ``cross-site`` / ``same-site`` → 拒绝（Cookie 不按端口隔离，同主机不同端口也是另一个源）；
    - **没有** ``Sec-Fetch-*`` 头 → 非浏览器客户端，维持放行（兼容 curl / 原生壳）。
    """


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.platform.http.socketio_transport import (
        ALLOWED_SEC_FETCH_SITE_WITHOUT_ORIGIN,
        SocketIOTransportGuard,
        is_cross_site_without_origin,
        is_socketio_path,
    )


    def scope(headers: list[tuple[bytes, bytes]], *, path: str = "/socket.io/", kind: str = "http") -> dict:
        return {"type": kind, "path": path, "headers": headers, "method": "GET", "query_string": b""}


    def test_same_origin_handshake_allowed() -> None:
        """浏览器同源 XHR GET 握手：无 Origin + Sec-Fetch-Site: same-origin。"""
        request = scope([(b"sec-fetch-site", b"same-origin"), (b"host", b"homeos.local:8801")])
        check("同源握手不被判为跨站", is_cross_site_without_origin(request) is False)


    def test_direct_navigation_allowed() -> None:
        request = scope([(b"sec-fetch-site", b"none")])
        check("直接打开（none）放行", is_cross_site_without_origin(request) is False)


    def test_cross_site_without_origin_rejected() -> None:
        request = scope([(b"sec-fetch-site", b"cross-site"), (b"host", b"homeos.local:8801")])
        check("跨站且无 Origin 被拒", is_cross_site_without_origin(request) is True)


    def test_same_site_without_origin_rejected() -> None:
        """同主机不同端口：Cookie 不按端口隔离，必须按跨源处理。"""
        request = scope([(b"sec-fetch-site", b"same-site")])
        check("同站不同源且无 Origin 被拒", is_cross_site_without_origin(request) is True)


    def test_non_browser_client_allowed() -> None:
        request = scope([(b"host", b"homeos.local:8801")])
        check("无 Sec-Fetch 头（脚本客户端）维持放行", is_cross_site_without_origin(request) is False)


    def test_origin_present_is_not_our_business() -> None:
        """有 Origin 时由 engine.io 的白名单 + 同源兜底判定，这里不重复拦。"""
        request = scope([(b"origin", b"http://evil.example"), (b"sec-fetch-site", b"cross-site")])
        check("有 Origin 时本函数不介入", is_cross_site_without_origin(request) is False)


    def test_allowed_set_contents() -> None:
        check("放行集合只含 same-origin / none", set(ALLOWED_SEC_FETCH_SITE_WITHOUT_ORIGIN) == {"same-origin", "none"})


    def test_path_matching() -> None:
        check("socket.io 根路径命中", is_socketio_path("/socket.io") is True)
        check("socket.io 子路径命中", is_socketio_path("/socket.io/") is True)
        check("业务路径不命中", is_socketio_path("/api/v1/entities") is False)
        check("前缀相似路径不命中", is_socketio_path("/socket.ioxxx") is False)


    class _Recorder:
        """记录 ASGI 响应的最小 send。"""

        def __init__(self) -> None:
            self.messages: list[dict] = []

        async def __call__(self, message: dict) -> None:
            self.messages.append(message)


    async def _never_called(_scope, _receive, _send) -> None:
        raise AssertionError("跨站请求不应转发给 engine.io")


    def test_guard_rejects_cross_site_http() -> None:
        import asyncio

        async def scenario() -> None:
            guard = SocketIOTransportGuard(_never_called)
            recorder = _Recorder()
            await guard(
                scope([(b"sec-fetch-site", b"cross-site")]),
                None,
                recorder,
            )
            statuses = [m.get("status") for m in recorder.messages if m.get("type") == "http.response.start"]
            check("跨站 HTTP 握手返回 403", statuses == [403], str(recorder.messages))

        asyncio.run(scenario())


    def test_guard_rejects_cross_site_websocket() -> None:
        import asyncio

        async def scenario() -> None:
            guard = SocketIOTransportGuard(_never_called)
            recorder = _Recorder()
            await guard(scope([(b"sec-fetch-site", b"cross-site")], kind="websocket"), None, recorder)
            closes = [m for m in recorder.messages if m.get("type") == "websocket.close"]
            check("跨站 WS 升级被关闭", bool(closes) and closes[0]["code"] == 1008, str(recorder.messages))

        asyncio.run(scenario())


    def main() -> int:
        test_same_origin_handshake_allowed()
        test_direct_navigation_allowed()
        test_cross_site_without_origin_rejected()
        test_same_site_without_origin_rejected()
        test_non_browser_client_allowed()
        test_origin_present_is_not_our_business()
        test_allowed_set_contents()
        test_path_matching()
        test_guard_rejects_cross_site_http()
        test_guard_rejects_cross_site_websocket()
        report("Socket.IO 来源")
        return 0
    main()


def _realtime_scope() -> None:
    """实时推送的选择性回归：订阅范围缓存与背压检测。

    两条都是「静默失效」型缺陷，不会抛错、只会让功能看起来正常：

    1. 区域索引未加载时 ``resolve_scope_entities`` 返回空集合，旧实现把它当成「范围内没有
       实体」缓存下来并共享给所有同范围连接 —— 房间墙屏连上后永远收不到状态更新。
    2. ``_is_socket_backpressured`` 用 socket.io 的 sid 去查 engine.io 的 sockets 表，
       两张表的键不同，永远查不到，慢客户端保护完全失效。
    """


    from types import SimpleNamespace
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.realtime.gateway import RealtimeGateway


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
        from collections import OrderedDict

        return SimpleNamespace(
            app=SimpleNamespace(state=SimpleNamespace(entity_area=entity_area)),
            _scope_cache=OrderedDict(),
            _scope_cache_generation=None,
            _scope_cache_limit=256,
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

        # 行为在 PR-23 改过：polling 阶段（未升级）同样要检测 —— 前端是 polling 优先，弱网首连时那一阶段的写队列同样会被撑大，此前的 `return False` 等于开了个无保护的窗口。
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
        report("实时推送选择性与背压")
        return 0
    main()


def _websocket_transport() -> None:
    """WebSocket 握手应答收尾保护的自检（上游 ``websocket_transport``）。

    ``send_websocket_handshake`` 的唯一职责是：把「客户端在握手应答前离开」的三种形态
    收敛成 ``False``，其它 ``RuntimeError`` 一律原样抛出。后者尤其重要 —— 把编程错误
    静默掉的写法看起来更「稳」，实际会让下一次故障完全查不到。
    """


    import asyncio

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()
    from starlette.websockets import WebSocketDisconnect
    from uvicorn.protocols.utils import ClientDisconnected

    from homeos.backend.api.platform.http.websocket_transport import send_websocket_handshake


    class _Raiser:
        """可等待对象：``await`` 时抛指定异常（模拟 accept / close 的失败）。"""

        def __init__(self, error: BaseException) -> None:
            self.error = error

        def __await__(self):
            raise self.error
            yield  # pragma: no cover - 让调用点成为生成器


    class _Ok:
        def __await__(self):
            if False:  # pragma: no cover
                yield None


    def _run(operation, message) -> bool:
        return asyncio.run(send_websocket_handshake(operation, message))


    def test_swallowed() -> None:
        check("accept 成功返回 True", _run(_Ok(), "websocket.accept") is True)
        check(
            "WebSocketDisconnect 收敛为 False",
            _run(_Raiser(WebSocketDisconnect(code=1006)), "websocket.accept") is False,
        )
        check(
            "ClientDisconnected 收敛为 False",
            _run(_Raiser(ClientDisconnected()), "websocket.accept") is False,
        )
        # Starlette 在 close 之后又发消息时的固定文案（版本相关，全部要接住）。
        for text in (
            'Cannot call "send" once a close message has been sent.',
            "Unexpected ASGI message 'websocket.send', after sending 'websocket.close'.",
            "Unexpected ASGI message 'websocket.send', after sending 'websocket.close' or response already completed.",
        ):
            check(f"close 后发送收敛为 False：{text[:24]}", _run(_Raiser(RuntimeError(text)), "websocket.close") is False)
        # 与本次动作相关的两条。
        check(
            "accept 时状态已 close 收敛为 False",
            _run(_Raiser(RuntimeError("Unexpected ASGI message 'websocket.accept', after sending 'websocket.close'.")), "websocket.accept")
            is False,
        )
        check(
            "close 时状态已 completed 收敛为 False",
            _run(
                _Raiser(
                    RuntimeError(
                        "Unexpected ASGI message 'websocket.close', after sending 'websocket.close' or response already completed."
                    )
                ),
                "websocket.close",
            )
            is False,
        )


    def test_reraised() -> None:
        """不属于「对端先走」的 RuntimeError 必须原样抛出。"""
        cases = [
            "something else entirely",
            "Expected ASGI message 'websocket.accept' or 'websocket.close', but got 'websocket.send'.",
        ]
        for text in cases:
            try:
                _run(_Raiser(RuntimeError(text)), "websocket.close")
            except RuntimeError as error:
                check(f"未知 RuntimeError 原样抛出：{text[:24]}", str(error) == text)
            else:
                raise AssertionError(f"未知 RuntimeError 被吞掉：{text}")

        # 非 RuntimeError 的异常同样不能吞：那是真故障，不是握手收尾。
        try:
            _run(_Raiser(ValueError("boom")), "websocket.accept")
        except ValueError as error:
            check("非 RuntimeError 原样抛出", str(error) == "boom")
        else:
            raise AssertionError("ValueError 被吞掉")


    def main() -> int:
        test_swallowed()
        test_reraised()
        report("WebSocket 握手收尾")
        return 0
    main()


def main() -> int:
    _command_proxy()
    _socketio_origin()
    _realtime_scope()
    _websocket_transport()
    report("传输与会话")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
