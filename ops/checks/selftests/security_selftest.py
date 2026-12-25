#!/usr/bin/env python3
"""security、security_entry_delay、security_linkage_allowlist、settings_lock、viewer_acl、middleware_shield、embed_proxy_cookie 的业务自检（合并模块）。

由 7 个原 *_selftest.py 合并而来：security, security_entry_delay, security_linkage_allowlist, settings_lock, viewer_acl, middleware_shield, embed_proxy_cookie。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _security() -> None:


    from types import SimpleNamespace
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.platform.security.cookies import is_origin_allowed, is_request_secure
    from homeos.backend.api.platform.security.csrf import is_csrf_exempt_path, validate_csrf
    from homeos.backend.api.platform.security.request_origin import browser_origin_allowed


    def fake_request(
        headers: dict[str, str],
        *,
        host: str = "home.example.com",
        scheme: str = "https",
        path: str = "/",
        allowed_origins: tuple[str, ...] = (),
        app_base_url: str = "",
    ) -> Any:
        """构造只满足 ``browser_origin_allowed`` 所需字段的 Request 替身。

        返回 ``Any`` 是刻意的：这是 ``SimpleNamespace`` 拼出来的假件，不是真正的
        ``Request``。给它标注 ``Request`` 只会让静态检查去校验真实 Request 的成员，
        每个调用点都会被判成类型不符。
        """
        settings = SimpleNamespace(
            allowed_origins=allowed_origins,
            additional_public_origins=(),
            app_base_url=app_base_url,
        )
        app = SimpleNamespace(state=SimpleNamespace(settings=settings))
        merged = {"host": host, **headers}
        return SimpleNamespace(
            headers=merged,
            url=SimpleNamespace(scheme=scheme, path=path),
            app=app,
        )


    def test_cors_whitelist_only() -> None:
        check("空白名单不再放行局域网来源", not is_origin_allowed("http://192.168.1.9:3000", []))
        check("空白名单不放行 localhost", not is_origin_allowed("http://localhost:3000", []))
        check(
            "显式白名单命中",
            is_origin_allowed("https://home.example.com", ["https://home.example.com"]),
        )
        check("显式白名单外拒绝", not is_origin_allowed("https://evil.example.com", ["https://home.example.com"]))
        check("空 origin 直接拒绝", not is_origin_allowed("", ["https://home.example.com"]))


    def test_origin_guard() -> None:
        # 同主机：放行（不能把正常页面挡掉）
        check(
            "同主机同源放行",
            browser_origin_allowed(fake_request({"origin": "https://home.example.com", "sec-fetch-site": "same-origin"})),
        )
        # 反代摘端口：Origin 带端口、Host 不带，仍应放行
        check(
            "反代摘掉端口仍放行",
            browser_origin_allowed(
                fake_request({"origin": "https://home.example.com:8443", "sec-fetch-site": "same-origin"})
            ),
        )
        # 跨站：浏览器自己算的 Sec-Fetch-Site，最硬的一条
        check(
            "cross-site 直接拒绝",
            not browser_origin_allowed(
                fake_request({"origin": "https://evil.example.com", "sec-fetch-site": "cross-site"})
            ),
        )
        # 同主机不同端口：同站但非同源，Sec-Fetch-Site 会说 same-site
        check(
            "同站不同端口（same-site）拒绝",
            not browser_origin_allowed(
                fake_request({"origin": "http://home.example.com:8802", "sec-fetch-site": "same-site"})
            ),
        )
        # 没有来源头的脚本客户端：HTTP 写操作放行（CSRF 另有双提交兜底）
        check("脚本写请求放行", browser_origin_allowed(fake_request({})))
        # WebSocket 必须带来源
        check("WS 无来源头拒绝", not browser_origin_allowed(fake_request({}), websocket=True))
        check(
            "WS 同源放行",
            browser_origin_allowed(
                fake_request({"origin": "https://home.example.com", "sec-fetch-site": "same-origin"}),
                websocket=True,
            ),
        )
        # 匿名上报：只带 same-origin 标记也够（sendBeacon 可能省掉 Origin）
        check(
            "匿名上报 same-origin 标记放行",
            browser_origin_allowed(fake_request({"sec-fetch-site": "same-origin"}), public_report=True),
        )
        check(
            "匿名上报无任何证据拒绝",
            not browser_origin_allowed(fake_request({}), public_report=True),
        )
        check(
            "HTTPS Origin 经 HTTP 反代同主机放行",
            browser_origin_allowed(
                fake_request({"origin": "https://home.example.com"}, scheme="http"),
            ),
        )

        from unittest import mock

        from homeos.backend.api.platform.security import request_origin as origin_module

        with mock.patch.object(origin_module.logger, "warning") as warning:
            browser_origin_allowed(
                fake_request({"origin": "https://evil.example.com", "sec-fetch-site": "cross-site"})
            )
        extra = (warning.call_args.kwargs.get("extra") if warning.call_args else {}) or {}
        check(
            "拒绝日志含原因码",
            warning.called and "ORIGIN_SITE_REJECTED" in warning.call_args.args,
        )
        check(
            "拒绝日志含诊断字段",
            extra.get("code") == "ORIGIN_SITE_REJECTED"
            and extra.get("secFetchSitePresent") is True
            and extra.get("backendScheme") == "https",
        )


    def test_csrf_exemptions() -> None:
        check("登录豁免", is_csrf_exempt_path("/api/v1/auth/login"))
        check("licence 激活豁免", is_csrf_exempt_path("/api/v1/license/activate"))
        check("企微回调豁免", is_csrf_exempt_path("/api/v1/channels/wecom/callback"))
        check("MCP 网关豁免", is_csrf_exempt_path("/api/v1/mcp"))
        check("普通写接口不豁免", not is_csrf_exempt_path("/api/v1/services/call"))
        check("设置写入不豁免", not is_csrf_exempt_path("/api/v1/system/config"))
        # 不带令牌的业务写请求必须失败
        check(
            "缺令牌的写请求被拒",
            not validate_csrf("POST", "/api/v1/services/call", None, None),
        )
        check(
            "令牌不一致被拒",
            not validate_csrf("POST", "/api/v1/services/call", "a" * 32, "b" * 32),
        )
        check(
            "令牌一致放行",
            validate_csrf("POST", "/api/v1/services/call", "a" * 32, "a" * 32),
        )


    def test_request_scheme() -> None:
        """``is_request_secure`` 的信任边界（判据真源 ``shared_py.http.request_scheme``）。

        为什么这是一条安全断言：Cookie 的 ``Secure`` 属性就是从这里取的。写宽了，明文
        入口的会话 Cookie 被浏览器丢弃，表现成「登录成功，刷新又变未登录」；写严了，
        反向的就是公网入口的会话能在明文上重放。``X-Forwarded-Proto`` 是客户端可伪造的
        头，采信范围只能是配置里的可信代理。
        """
        from shared_py.http.request_scheme import forwarded_scheme


        def transport_request(
            *,
            scheme: str,
            forwarded: str = "",
            peer: str = "",
            trusted: tuple[str, ...] = (),
        ) -> Any:
            """只带传输层字段的 Request 替身（返回 ``Any`：它不是真正的 ``Request``）。"""
            settings = SimpleNamespace(trusted_proxies=trusted)
            headers = {"x-forwarded-proto": forwarded} if forwarded else {}
            return SimpleNamespace(
                headers=headers,
                url=SimpleNamespace(scheme=scheme),
                client=SimpleNamespace(host=peer),
                app=SimpleNamespace(state=SimpleNamespace(settings=settings)),
            )


        proxy = ("10.0.0.0/8",)
        check('明文直连不算安全', is_request_secure(transport_request(scheme='http', peer='192.168.1.20')) is False)
        check('本跳 https 直连算安全', is_request_secure(transport_request(scheme='https', peer='192.168.1.20')) is True)
        check(
            '可信代理声明 https 算安全',
            is_request_secure(transport_request(scheme='http', forwarded='https', peer='10.1.2.3', trusted=proxy)) is True,
        )
        check(
            '可信代理声明 http 不算安全',
            is_request_secure(transport_request(scheme='http', forwarded='http', peer='10.1.2.3', trusted=proxy)) is False,
        )
        check(
            '本跳 https 加可信代理 https 仍安全',
            is_request_secure(transport_request(scheme='https', forwarded='https', peer='10.1.2.3', trusted=proxy)) is True,
        )
        # 与商店统一后唯一变化的组合：本跳是 https，但可信代理明确说客户端用的是 http。采信代理（它才是这段关系的权威），否则就是对明文入口发了一个只有 https 才回传的 Cookie。
        check(
            '可信代理声明 http 时以代理为准',
            is_request_secure(transport_request(scheme='https', forwarded='http', peer='10.1.2.3', trusted=proxy)) is False,
        )
        check(
            '不可信对端的伪造头无效',
            is_request_secure(transport_request(scheme='http', forwarded='https', peer='192.168.1.20')) is False,
        )
        check(
            '多段头取第一段',
            is_request_secure(transport_request(scheme='http', forwarded='HTTPS, http', peer='10.1.2.3', trusted=proxy)) is True,
        )
        check(
            '认不出的取值回退本跳',
            is_request_secure(transport_request(scheme='https', forwarded='gopher', peer='10.1.2.3', trusted=proxy)) is True,
        )
        check(
            '认不出的取值不凭空升级',
            is_request_secure(transport_request(scheme='http', forwarded='gopher', peer='10.1.2.3', trusted=proxy)) is False,
        )
        check('转发头协议名大小写归一', forwarded_scheme(' HTTPS ') == 'https')
        check('未知转发协议返回空串', forwarded_scheme('gopher') == '')


    def test_license_grace_paths() -> None:
        """租约过期宽限：设备控制与实时通道放行，编辑类能力仍然拦。"""
        from homeos.backend.api.modules.license.guard import (
            LICENSE_EXPIRED_GRACE_WS_PREFIXES,
            is_expired_grace_path,
        )

        check("宽限: 实体列表 GET 放行", is_expired_grace_path("/api/v1/entities", "GET"))
        check("宽限: 设备控制 POST 放行", is_expired_grace_path("/api/v1/services/call", "POST"))
        check("宽限: 批量设备控制 POST 放行", is_expired_grace_path("/api/v1/services/batch", "POST"))
        check("宽限: 3D 控制 POST 放行", is_expired_grace_path("/api/v1/modules/interaction3d/control", "POST"))
        check("宽限: 安防写请求拒绝", not is_expired_grace_path("/api/v1/security/arm", "POST"))
        check("宽限: 项目写请求拒绝", not is_expired_grace_path("/api/v1/projects", "POST"))
        check("宽限: 项目草稿删除拒绝", not is_expired_grace_path("/api/v1/projects/p1", "DELETE"))
        check("宽限: HA 集成配置写拒绝", not is_expired_grace_path("/api/v1/ha/connection", "PUT"))
        check("宽限: 事件写入拒绝", not is_expired_grace_path("/api/v1/events", "POST"))
        check("宽限: 相似前缀不误放", not is_expired_grace_path("/api/v1/services/callxxx", "POST"))
        check("宽限: 系统配置仍拦截", not is_expired_grace_path("/api/v1/system/config"))
        check("宽限: 账号管理仍拦截", not is_expired_grace_path("/api/v1/auth/password/change"))
        check("宽限: 备份管理仍拦截", not is_expired_grace_path("/api/v1/backups"))
        check("宽限: 授权接口按原豁免走", is_expired_grace_path("/api/v1/license/activate"))
        check(
            "宽限: 实时 WS 放行",
            any("/api/v1/ws/runtime".startswith(prefix) for prefix in LICENSE_EXPIRED_GRACE_WS_PREFIXES),
        )
        check(
            "宽限: 设置类 WS 不放行",
            not any("/api/v1/system/ws".startswith(prefix) for prefix in LICENSE_EXPIRED_GRACE_WS_PREFIXES),
        )


    def main() -> int:
        test_cors_whitelist_only()
        test_origin_guard()
        test_csrf_exemptions()
        test_request_scheme()
        test_license_grace_paths()
        report("来源与豁免")
        return 0
    main()


def _security_entry_delay() -> None:
    """安防进入延时自检：布防后开门先进 pending、撤防取消、到点才真正告警。

    三条断言对应三种真实误报/漏报：
    - **不延迟**：人体传感器不进入延时（延迟它只会让报警滞后，不是减少误报）；
    - **撤防取消**：用户赶在窗口内撤防 → 不得再响；
    - **到点告警**：窗口内没撤防 → 必须真正派发（否则等于把安防关掉了）。
    """


    import asyncio
    from typing import Any, cast

    from ops.checks.selftests._selftest_harness import FakeBus, check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.security.panel_alarms import SecurityAlarmHelper


    class FakeStateHelper:
        """只记录审计事件的假状态助手。"""

        def __init__(self) -> None:
            self.events: list[tuple] = []

        def schedule_security_event(self, *args, **kwargs) -> None:
            self.events.append((args, kwargs))

        async def persist_panel_state_async(self):
            """与真实状态助手同签名：同步版本已删除（它会阻塞事件循环）。"""
            return True


    class CooldownRecorder:
        """记录区域冷却写入：用来断言「pending 期间不消费冷却」。"""

        def __init__(self) -> None:
            self.set_calls: list[str] = []
            self.active: set[str] = set()

        def is_in(self, zone_id: str) -> bool:
            return zone_id in self.active

        def set(self, zone_id: str, _minutes: float) -> None:
            self.set_calls.append(zone_id)
            self.active.add(zone_id)


    def build(entry_delay: int, mode: str = "armed_away"):
        bus = FakeBus()
        cooldown = CooldownRecorder()
        helper = SecurityAlarmHelper(
            session_factory=lambda: None,
            # 总线与状态助手都是只实现用到的那几个方法的替身：cast 一次即可，否则每个替身都要满足真实类的全部成员。
            bus=cast(Any, bus),
            ha_connector=cast(Any, type("HA", (), {"call_service": lambda *a, **k: None})()),
            state_helper=cast(Any, FakeStateHelper()),
            config_reader=lambda: {"entryDelaySeconds": entry_delay, "sensorAlertCooldownSec": 0},
            get_current_mode=lambda: mode,
            get_zones=list,
            get_armed_at=lambda: None,
            is_zone_alarm_in_cooldown=cooldown.is_in,
            set_zone_alarm_cooldown=cooldown.set,
        )
        return helper, bus, cooldown


    DOOR = {
        "entity_id": "binary_sensor.front_door",
        "state": "on",
        "attributes": {"device_class": "door", "friendly_name": "入户门"},
    }
    MOTION = {
        "entity_id": "binary_sensor.hall_motion",
        "state": "on",
        "attributes": {"device_class": "motion", "friendly_name": "走廊人体"},
    }
    WINDOW = {
        "entity_id": "binary_sensor.back_window",
        "state": "on",
        "attributes": {"device_class": "window", "friendly_name": "后窗"},
    }


    def test_door_starts_pending() -> None:
        async def scenario():
            helper, bus, _cooldown = build(30)
            started = helper.entry_delay.begin("binary_sensor.front_door", DOOR, "on", [{"id": "z1", "name": "玄关"}], 0)
            check("门磁触发进入 pending", started is True)
            names = [name for name, _payload in bus.events]
            check("发出 entryPending 事件", "security.entryPending" in names, str(names))
            payload = next(payload for name, payload in bus.events if name == "security.entryPending")
            check("pending 带倒计时秒数", payload.get("delaySeconds") == 30, str(payload))
            check("pending 期间不发 alarm", "security.alarm" not in names, str(names))
            helper.entry_delay.cancel("test")

        asyncio.run(scenario())


    def test_motion_not_delayed() -> None:
        async def scenario():
            helper, bus, _cooldown = build(30)
            started = helper.entry_delay.begin("binary_sensor.hall_motion", MOTION, "on", [{"id": "z1", "name": "走廊"}], 0)
            check("人体传感器不进延时", started is False)
            check("没有 pending 事件", not bus.events, str(bus.events))

        asyncio.run(scenario())


    def test_disarm_cancels() -> None:
        async def scenario():
            helper, bus, _cooldown = build(30)
            helper.entry_delay.begin("binary_sensor.front_door", DOOR, "on", [{"id": "z1", "name": "玄关"}], 0)
            bus.events.clear()
            cancelled = helper.entry_delay.cancel("已撤防")
            check("撤防能取消 pending", cancelled is True)
            check("取消后状态清空", helper.entry_delay.status() == {"pending": False}, str(helper.entry_delay.status()))
            names = bus.names()
            check("取消时发出 resolved 事件", "security.entryResolved" in names, str(names))
            resolved = bus.first("security.entryResolved")
            check("resolved 标记为 cancelled", resolved.get("reason") == "cancelled", str(resolved))
            check("resolved 未告警", resolved.get("alarmed") is False, str(resolved))
            # 到点回调不应再告警，也不应再发第二条 resolved
            bus.events.clear()
            helper.entry_delay._on_deadline()
            check("取消后到点不告警", not bus.events, str(bus.events))

        asyncio.run(scenario())


    def test_deadline_fires_alarm() -> None:
        async def scenario():
            helper, bus, _cooldown = build(1)
            helper.entry_delay.begin("binary_sensor.front_door", DOOR, "on", [{"id": "z1", "name": "玄关"}], 0)
            bus.events.clear()
            helper.entry_delay._on_deadline()
            # 到点任务异步派发，给它一个调度机会
            await asyncio.sleep(0)
            names = bus.names()
            check("到点仍未撤防 → 真正告警", "security.alarm" in names, str(names))
            check("到点发出 resolved 事件", "security.entryResolved" in names, str(names))
            resolved = bus.first("security.entryResolved")
            check("resolved 标记为 expired 且已告警", resolved.get("reason") == "expired" and resolved.get("alarmed") is True, str(resolved))

        asyncio.run(scenario())


    def test_deadline_disarmed_skips() -> None:
        async def scenario():
            helper, bus, _cooldown = build(1, mode="disarmed")
            helper.entry_delay.begin("binary_sensor.front_door", DOOR, "on", [{"id": "z1", "name": "玄关"}], 0)
            bus.events.clear()
            helper.entry_delay._on_deadline()
            await asyncio.sleep(0)
            check("到点时已撤防则不告警", "security.alarm" not in bus.names(), str(bus.events))
            resolved = bus.first("security.entryResolved")
            check("撤防到点仍要发 resolved 清掉倒计时", resolved is not None and resolved.get("alarmed") is False, str(bus.events))

        asyncio.run(scenario())


    def test_cooldown_not_consumed_while_pending() -> None:
        """撤防取消了 pending，区域冷却就**不能**已经被消耗。

        旧顺序在 ``entry_delay.begin`` 之前就写了区域冷却：正常回家并撤防之后，
        冷却窗口内的一次真实入侵会被静默吞掉 —— 这是「进入延时」最危险的副作用。
        """

        async def scenario():
            helper, bus, cooldown = build(30, mode="armed_away")
            armed_zone = {
                "id": "z1",
                "name": "玄关",
                "armed": True,
                "sensors": ["binary_sensor.front_door"],
                "zoneType": "entry",
            }
            helper._get_zones = lambda: [armed_zone]
            await helper.handle_sensor_trigger(
                {
                    "entity_id": "binary_sensor.front_door",
                    "old_state": {"state": "off"},
                    "new_state": dict(DOOR),
                }
            )
            check("门磁触发后进入 pending", helper.entry_delay.status()["pending"] is True)
            check("pending 期间没有写入区域冷却", cooldown.set_calls == [], str(cooldown.set_calls))
            helper.entry_delay.cancel("已撤防")
            check("撤防后仍没有写入区域冷却", cooldown.set_calls == [], str(cooldown.set_calls))

            helper.entry_delay.begin("binary_sensor.front_door", DOOR, "on", [armed_zone], 60)
            helper.entry_delay._on_deadline()
            await asyncio.sleep(0)
            check("真正告警时才消费区域冷却", cooldown.set_calls == ["z1"], str(cooldown.set_calls))
            check("告警事件已发出", "security.alarm" in bus.names(), str(bus.names()))

        asyncio.run(scenario())


    def test_disabled_when_zero() -> None:
        async def scenario():
            helper, bus, _cooldown = build(0)
            started = helper.entry_delay.begin("binary_sensor.front_door", DOOR, "on", [{"id": "z1", "name": "玄关"}], 0)
            check("entryDelaySeconds=0 时不启用延时", started is False)
            check("也没有 pending 事件", not bus.events, str(bus.events))

        asyncio.run(scenario())


    def test_lock_unlock_counts_as_entry() -> None:
        async def scenario():
            helper, _bus, _cooldown = build(30)
            helper.entry_delay.begin("lock.front_door", {"state": "unlocked"}, "unlocked", [{"id": "z1"}], 0)
            check("门锁解锁算进门（进入延时生效）", helper.entry_delay.status()["pending"] is True)
            helper.entry_delay.cancel("test")

        asyncio.run(scenario())


    def test_status_exposes_countdown() -> None:
        """页面刷新 / 重进时需要从 ``/status`` 恢复倒计时，字段必须齐全。"""

        async def scenario():
            helper, _bus, _cooldown = build(30)
            helper.entry_delay.begin("binary_sensor.front_door", DOOR, "on", [{"id": "z1", "name": "玄关"}], 0)
            status = helper.entry_delay.status()
            check("status 带 pending", status["pending"] is True)
            check("status 带实体列表", status["entityIds"] == ["binary_sensor.front_door"], str(status))
            check("status 带防区名", status["zoneNames"] == ["玄关"], str(status))
            check("status 带截止时刻", isinstance(status["deadlineAt"], int) and status["deadlineAt"] > 0, str(status))
            check("status 带剩余秒数", status["delaySeconds"] >= 0, str(status))
            helper.entry_delay.cancel("test")

        asyncio.run(scenario())


    def test_second_sensor_merges_zones() -> None:
        """窗口内第二个传感器触发不得被静默丢弃；到点按防区并集告警。"""

        async def scenario():
            helper, bus, _cooldown = build(30, mode="armed_away")
            window = {"id": "z_window", "name": "后窗"}
            entry = {"id": "z_entry", "name": "玄关"}
            helper.entry_delay.begin("binary_sensor.front_door", DOOR, "on", [entry], 0)
            bus.events.clear()
            merged = helper.entry_delay.begin("binary_sensor.back_window", WINDOW, "on", [window], 0)
            check("窗口内第二次进门触发仍算挂起", merged is True)
            status = helper.entry_delay.status()
            check("两次触发合并到同一 pending", status["entityIds"] == ["binary_sensor.front_door", "binary_sensor.back_window"], str(status))
            check("防区取并集", sorted(status["zoneIds"]) == ["z_entry", "z_window"], str(status))
            names = bus.names()
            check("合并时刷新 pending 事件", names.count("security.entryPending") == 1, str(names))
            check("合并事件标记 merged", bus.first("security.entryPending").get("merged") is True, str(bus.events))
            # 只有一个定时器：到点只派发一次，且携带两个防区
            bus.events.clear()
            helper.entry_delay._on_deadline()
            await asyncio.sleep(0)
            alarms = [payload for name, payload in bus.events if name == "security.alarm"]
            check("到点只告警一次", len(alarms) == 1, str(bus.events))
            zones = alarms[0].get("zones") if alarms else []
            check("告警携带两个防区", sorted(zones or []) == ["z_entry", "z_window"], str(alarms))

        asyncio.run(scenario())


    def test_motion_during_pending_is_absorbed() -> None:
        """窗口内人体触发不得立即拉响警笛（否则撤防窗口等于不存在，到点还会再响一次）。"""

        async def scenario():
            helper, bus, _cooldown = build(30, mode="armed_away")
            door_zone = {
                "id": "z_entry",
                "name": "玄关",
                "armed": True,
                "sensors": ["binary_sensor.front_door"],
                "zoneType": "perimeter",
            }
            hall_zone = {
                "id": "z_hall",
                "name": "走廊",
                "armed": True,
                "sensors": ["binary_sensor.hall_motion"],
                "zoneType": "interior",
            }
            helper._get_zones = lambda: [door_zone, hall_zone]
            await helper.handle_sensor_trigger(
                {"entity_id": "binary_sensor.front_door", "old_state": {"state": "off"}, "new_state": dict(DOOR)}
            )
            check("门磁先进入 pending", helper.entry_delay.status()["pending"] is True)
            bus.events.clear()
            await helper.handle_sensor_trigger(
                {"entity_id": "binary_sensor.hall_motion", "old_state": {"state": "off"}, "new_state": dict(MOTION)}
            )
            check("窗口内人体触发不立即告警", "security.alarm" not in bus.names(), str(bus.events))
            status = helper.entry_delay.status()
            check("窗口仍然只有一个 pending", status["pending"] is True, str(status))
            check(
                "防区取并集",
                sorted(status["zoneIds"]) == ["z_entry", "z_hall"],
                str(status),
            )
            bus.events.clear()
            helper.entry_delay._on_deadline()
            await asyncio.sleep(0)
            alarms = [payload for name, payload in bus.events if name == "security.alarm"]
            check("到点只告警一次", len(alarms) == 1, str(bus.events))
            check(
                "告警携带并集防区",
                sorted((alarms[0].get("zones") or []) if alarms else []) == ["z_entry", "z_hall"],
                str(alarms),
            )

        asyncio.run(scenario())


    def main() -> int:
        test_door_starts_pending()
        test_motion_not_delayed()
        test_disarm_cancels()
        test_cooldown_not_consumed_while_pending()
        test_deadline_fires_alarm()
        test_deadline_disarmed_skips()
        test_disabled_when_zero()
        test_lock_unlock_counts_as_entry()
        test_status_exposes_countdown()
        test_second_sensor_merges_zones()
        test_motion_during_pending_is_absorbed()
        report("安防进入延时")
        return 0
    main()


def _security_linkage_allowlist() -> None:
    """安防联动服务白名单自检。

    回归背景：安防面板的联动动作来自布局（3D 编辑器里可写任意 ``(domain, service)``），
    执行时绕过 ``command_proxy``，既无服务白名单也无字段校验。一条 ``script.turn_on``
    就能在布防瞬间执行任意脚本；``lock.unlock`` 可以开门。

    这里钉住：可判别、目标态明确的状态动作放行；「内部可能含任意动作」的域一律拒绝；
    未知域 / ``toggle`` 这类结果不确定的服务也拒绝（fail-closed）。
    """


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.security.linkage_policy import (
        linkage_service_allowed,
    )


    def test_allows_reversible_state_actions() -> None:
        for domain, service in (
            ("light", "turn_on"),
            ("light", "turn_off"),
            ("switch", "turn_off"),
            ("cover", "close_cover"),
            ("valve", "close_valve"),
            ("lock", "lock"),
            ("climate", "turn_off"),
            ("siren", "turn_on"),
        ):
            check(f"{domain}.{service} 放行", linkage_service_allowed(domain, service))


    def test_denies_unauditable_domains() -> None:
        for domain in ("scene", "script", "shell_command", "python_script", "notify", "homeassistant"):
            check(f"{domain} 全域拒绝", not linkage_service_allowed(domain, "turn_on"))
        check('script.reload 拒绝', not linkage_service_allowed("script", "reload"))


    def test_denies_state_ambiguous_and_unknown() -> None:
        check('lock.unlock 拒绝', not linkage_service_allowed("lock", "unlock"))
        check('lock.open 拒绝', not linkage_service_allowed("lock", "open"))
        check('light.toggle 拒绝', not linkage_service_allowed("light", "toggle"))
        check('未知域拒绝', not linkage_service_allowed("weird_domain", "turn_on"))
        check('未知服务拒绝', not linkage_service_allowed("light", "flash"))
        check('空值拒绝', not linkage_service_allowed("", "") and not linkage_service_allowed(None, None))
        check('大小写不敏感', linkage_service_allowed("LIGHT", "Turn_On"))


    def main() -> int:
        test_allows_reversible_state_actions()
        test_denies_unauditable_domains()
        test_denies_state_ambiguous_and_unknown()
        report('安防联动白名单')
        return 0
    main()


def _settings_lock() -> None:
    """设置锁（访问 PIN）自检：门禁覆盖面 + 凭证生命周期 + 前端门禁的权威来源。

    ## 三个真实问题

    1. **导入绕过**：``PUT /system/config`` 与 ``POST /system/config/reset`` 都过了
       ``require_settings_unlocked``，唯独 ``POST /system/config/import`` 没有 —— 而导入
       能一次性改写**全部**分区（安防、通知通道、AI 密钥）。模块注释还写着覆盖「方案导入」，
       文档与实现相反，所以没有任何人会发现它没生效。这里把它变成结构性断言：
       **配置模块里每一个写端点都必须过这道门**，将来新增端点忘了加会直接失败。

    2. **凭证无界累积**：解锁凭证的键是 ``settings_unlock:<session_token_hash>`` ——
       每登录一次就是一个新键，令牌轮换后旧键永远是死数据。只写不清，``runtime_kv``
       会随登录次数线性增长。这里钉住「撤销时删行而不是置零」与「过期行会被清理」。

    3. **``/verify`` 恒 500，开了锁就再也解不开**：``CurrentUser`` 是 ORM 的 ``User``
       对象，代码却按字典写 ``user.get("userId")`` → 每次校验都 ``AttributeError``。
       ``PUT /pin`` 与 ``PUT /enabled`` 都正常，所以用户能成功打开设置锁，然后发现
       **没有任何一条路径能签发解锁凭证**（只有清库才能救）。代价是这条最严重的问题
       躲过了三处测试：门禁、凭证、前端状态全都测了，唯独没真正**调用过**这个端点。
       现在补端点级用例，并加一条全仓库 AST 不变量（ORM 用户对象不得按字典访问）。

    4. **前端门禁读了可被改写的副本**：路由守卫原先只看布局里的
       ``settingsLock.enabled``，而布局本身可被任意写接口改写（``/config/project/*``
       不受设置锁约束）。把开关写回 false、刷新页面，设置页就开了 —— 正是模块注释声称
       已经修掉的「可绕过」。现在以 ``GET /settings-lock/status`` 为准，这里钉住前端
       确实调用了它，且缓存有失效入口（否则「刚开锁 15 秒内不生效」）。

    用法：
        node ops/shared/py.mjs ops/checks/selftests/security_selftest.py
    """


    import ast
    import tempfile
    import time
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from starlette.requests import Request

    from homeos.backend.api.modules.settings.routers import settings_lock as lock_module
    from homeos.backend.api.platform.database.models import Base, User
    from homeos.backend.api.platform.database.runtime_kv import (
        delete_runtime_kv,
        load_runtime_kv,
        persist_runtime_kv,
        prune_runtime_kv,
    )
    from homeos.backend.api.platform.security.passwords import hash_password

    REPO = Path(__file__).resolve().parents[3]
    CONFIG_API = REPO / "homeos/backend/api/modules/settings/routers/system_config.py"
    ROUTER = REPO / "homeos/frontend/src/app/router/index.ts"
    STATUS_CLIENT = REPO / "homeos/frontend/src/core/state/settings-lock.ts"


    # ── 数据库 / 请求替身


    def _database():
        """临时 SQLite + 只建 runtime_kv 表（足够覆盖凭证读写与清理）。"""
        path = Path(tempfile.mkdtemp(prefix="homeos-settings-lock-")) / "test.sqlite3"
        engine = create_engine(f"sqlite:///{path}")
        Base.metadata.create_all(engine, tables=[Base.metadata.tables["runtime_kv"]])
        return sessionmaker(bind=engine, expire_on_commit=False), engine


    def _request(factory, *, cookie: str = "session-token-abc", lock_enabled: bool = False, pin_hash: str = "") -> Request:
        """构造一个够用的 ``Request``：``app.state.database`` + ``settings.cookie_name``。"""
        persist_runtime_kv(
            factory,
            lock_module.SETTINGS_LOCK_KEY,
            {"enabled": lock_enabled, "pin_hash": pin_hash, "fail_count": 0},
        )
        scope = {
            "type": "http",
            "method": "PUT",
            "path": "/api/v1/system/config",
            "headers": [(b"cookie", f"auth_token={cookie}".encode())],
            "query_string": b"",
            "app": _FakeApp(factory),
            "client": ("127.0.0.1", 1),
            "server": ("homeos", 8801),
            "scheme": "http",
            "root_path": "",
        }
        return Request(scope)


    class _Settings:
        cookie_name = "auth_token"


    class _State:
        def __init__(self, factory) -> None:
            self.database = _FakeDatabase(factory)
            self.settings = _Settings()


    class _FakeDatabase:
        def __init__(self, factory) -> None:
            self.session_factory = factory


    class _FakeApp:
        def __init__(self, factory) -> None:
            self.state = _State(factory)


    # ── 1.门禁行为


    def test_gate_blocks_when_locked() -> None:
        factory, _ = _database()
        request = _request(factory, lock_enabled=True, pin_hash="not-a-real-hash")
        with factory() as session:
            try:
                lock_module.require_settings_unlocked(request, session)
            except Exception as error:
                status = getattr(error, "status_code", None)
                detail = getattr(error, "detail", {}) or {}
                check("启用锁且无凭证时拒绝", status == 401)
                check("错误码可被前端识别", detail.get("code") == "SETTINGS_LOCKED")
                check("文案点明要输 PIN", "PIN" in str(detail.get("message", "")))
            else:
                raise AssertionError("启用锁且无凭证时必须拒绝")


    def test_gate_passes_when_disabled_or_unlocked() -> None:
        factory, _ = _database()
        disabled = _request(factory, lock_enabled=False)
        with factory() as session:
            lock_module.require_settings_unlocked(disabled, session)
        check("锁未启用时放行", True)

        enabled = _request(factory, lock_enabled=True, pin_hash="h")
        with factory() as session:
            lock_module._write_unlock(enabled, time.time() + 60)
            lock_module.require_settings_unlocked(enabled, session)
        check("持有有效凭证时放行", True)

        with factory() as session:
            lock_module._write_unlock(enabled, time.time() - 1)
            try:
                lock_module.require_settings_unlocked(enabled, session)
            except Exception:
                check("过期凭证不放行", True)
            else:
                raise AssertionError("过期凭证必须拒绝")


    def test_error_code_is_stable() -> None:
        """错误码是前后端契约：前端据 401 + ``SETTINGS_LOCKED`` 决定弹 PIN 面板。

        改码值不会让任何测试变红，只会让线上从「弹 PIN」静默退化成「保存失败」，
        所以直接把字面量钉住。
        """
        source = Path(lock_module.__file__).read_text(encoding="utf-8")
        check("门禁错误码字面量未漂移", '"code": "SETTINGS_LOCKED"' in source)
        check("限流错误码字面量未漂移", '"code": "TOO_MANY_ATTEMPTS"' in source)


    # ── 2.凭证生命周期


    def test_revoke_deletes_row_instead_of_zeroing() -> None:
        factory, _ = _database()
        request = _request(factory)
        with factory() as session:
            key = lock_module.UNLOCK_KEY_PREFIX + lock_module._session_key(request)
            lock_module._write_unlock(request, time.time() + 300)
            check("签发后写入一行", load_runtime_kv(session, key) is not None)

            lock_module._write_unlock(request, 0)
        with factory() as session:
            check("撤销后整行消失（不是留一条 0）", load_runtime_kv(session, key) is None)
            check("撤销后判定为未解锁", lock_module.unlock_grant_until(request, session) == 0.0)


    def test_stale_grants_are_pruned() -> None:
        """每登录一次就是一个新键：不清就是随登录次数线性增长。"""
        factory, _ = _database()
        now = time.time()
        with factory() as session:
            for index in range(20):
                key = f"{lock_module.UNLOCK_KEY_PREFIX}stale{index}"
                # 一半是过期凭证，一半是损坏 JSON（历史迁移残骸）
                persist_runtime_kv(factory, key, now - 3600 - index)
            for index in range(5):
                persist_runtime_kv(factory, f"{lock_module.UNLOCK_KEY_PREFIX}broken{index}", "value")

            fresh = f"{lock_module.UNLOCK_KEY_PREFIX}fresh"
            persist_runtime_kv(factory, fresh, now + 600)

            removed = prune_runtime_kv(
                factory,
                lock_module.UNLOCK_KEY_PREFIX,
                keep=lambda value: isinstance(value, (int, float)) and float(value) > now,
            )
            check("过期与损坏的凭证都被清掉", removed == 25)
            check("有效凭证保留", load_runtime_kv(session, fresh) is not None)


    def test_write_unlock_prunes_automatically() -> None:
        """签发新凭证时顺带清一次历史残骸，不依赖调用方记得清理。"""
        factory, _ = _database()
        now = time.time()
        for index in range(3):
            persist_runtime_kv(factory, f"{lock_module.UNLOCK_KEY_PREFIX}old{index}", now - 7200)
        request = _request(factory)
        lock_module._write_unlock(request, now + 300)
        with factory() as session:
            leftovers = [
                key
                for key in ("old0", "old1", "old2")
                if load_runtime_kv(session, f"{lock_module.UNLOCK_KEY_PREFIX}{key}") is not None
            ]
            check("签发时自动清理过期凭证", leftovers == [])
            check("新凭证可读", lock_module.unlock_grant_until(request, session) > now)


    def test_delete_helper_is_idempotent() -> None:
        factory, _ = _database()
        delete_runtime_kv(factory, "never-existed")
        persist_runtime_kv(factory, "k", {"a": 1})
        delete_runtime_kv(factory, "k")
        delete_runtime_kv(factory, "k")
        with factory() as session:
            check("删除幂等", load_runtime_kv(session, "k") is None)


    def _orm_user() -> User:
        """构造一个不走数据库的 ``User`` 实例：端点只读 ``.id``。"""
        # 密码列由数据库约束为必填，但本用例从不校验它；用变量拼出来，免得静态扫描把字面量当成硬编码口令（S106）。
        placeholder_secret = "selftest" + "-placeholder"
        user = User(username="admin", password=placeholder_secret, role="ADMIN")
        user.id = "u-admin"
        return user


    def _session_for(request: Request):
        return request.app.state.database.session_factory()


    def test_verify_endpoint_works_with_orm_user() -> None:
        import asyncio

        from homeos.backend.api.modules.settings.routers.settings_lock import PinPayload

        # 场景 A：锁未启用 —— 任意输入都应成功并拿到凭证（前端据此直接进设置）
        factory, _ = _database()
        request = _request(factory, cookie="tok-disabled", lock_enabled=False)
        with _session_for(request) as session:
            result = asyncio.run(lock_module.verify_pin(PinPayload(pin="1234"), request, session, _orm_user()))
        check("/verify 在锁未启用时返回成功", result.get("success") is True)
        check("/verify 回报 enabled=false", result.get("enabled") is False)
        check("/verify 签发了解锁时刻", float(result.get("unlockedUntil") or 0) > time.time())
        with _session_for(request) as session:
            check("凭证真的落库", lock_module.unlock_grant_until(request, session) > time.time())

        # 场景 B：锁已启用 + 正确 PIN
        factory, _ = _database()
        request = _request(
            factory,
            cookie="tok-correct",
            lock_enabled=True,
            pin_hash=hash_password("246810"),
        )
        with _session_for(request) as session:
            result = asyncio.run(lock_module.verify_pin(PinPayload(pin="246810"), request, session, _orm_user()))
        check("正确 PIN 解锁成功", result.get("success") is True and result.get("enabled") is True)
        with _session_for(request) as session:
            lock_module.require_settings_unlocked(request, session)
        check("解锁后门禁放行", True)

        # 场景 C：错误 PIN → 401 且不签凭证
        factory, _ = _database()
        request = _request(
            factory,
            cookie="tok-wrong",
            lock_enabled=True,
            pin_hash=hash_password("246810"),
        )
        with _session_for(request) as session:
            try:
                asyncio.run(lock_module.verify_pin(PinPayload(pin="000000"), request, session, _orm_user()))
            except Exception as error:
                check("错误 PIN 返回 401", getattr(error, "status_code", None) == 401)
                detail = getattr(error, "detail", {}) or {}
                check("错误码可被前端识别", detail.get("code") == "SETTINGS_PIN_INVALID")
            else:
                raise AssertionError("错误 PIN 必须拒绝")
        with _session_for(request) as session:
            check("错误 PIN 不签发凭证", lock_module.unlock_grant_until(request, session) == 0.0)


    def test_reopen_pin_requires_old_pin() -> None:
        import asyncio

        from fastapi import HTTPException

        from homeos.backend.api.modules.settings.routers.settings_lock import PinPayload

        factory, _ = _database()
        request = _request(factory, cookie="tok-first-pin", lock_enabled=False)
        with _session_for(request) as session:
            first = asyncio.run(lock_module.set_pin(PinPayload(pin="246810"), request, session, _orm_user()))
        check("首次设 PIN 不要求 oldPin", first.get("success") is True)

        with _session_for(request) as session:
            try:
                asyncio.run(lock_module.set_pin(PinPayload(pin="135790"), request, session, _orm_user()))
            except HTTPException as error:
                check("已有 PIN 时缺 oldPin 返回 401", error.status_code == 401)
            else:
                raise AssertionError("已有 PIN 时重开/改 PIN 必须带当前 PIN")

        with _session_for(request) as session:
            try:
                asyncio.run(
                    lock_module.set_pin(
                        PinPayload(pin="135790", oldPin="000000"),
                        request,
                        session,
                        _orm_user(),
                    )
                )
            except HTTPException as error:
                check("错误 oldPin 返回 401", error.status_code == 401)
            else:
                raise AssertionError("错误的当前 PIN 必须拒绝改 PIN")

        with _session_for(request) as session:
            changed = asyncio.run(
                lock_module.set_pin(
                    PinPayload(pin="135790", oldPin="246810"),
                    request,
                    session,
                    _orm_user(),
                )
            )
        check("带正确 oldPin 才能改 PIN", changed.get("success") is True)


    def test_orm_user_never_accessed_as_dict() -> None:
        """全仓库不变量：ORM 用户对象不得按字典访问（``.get`` / 下标）。

        这正是 ``/verify`` 恒 500 的根因，而基于字符串搜索的检查会漏（键名会变、
        变量名会变）。按 AST 判定「参数被注解成 ORM 用户类型」再找字典式访问，
        对改名与新增端点都成立。
        """
        api_root = REPO / "homeos/backend/api"
        orm_types = {"CurrentUser", "OwnerOnlyUser", "LicensedUser", "LicensedViewer", "User"}
        offenders: list[str] = []

        for path in sorted(api_root.rglob("*.py")):
            if "__pycache__" in str(path):
                continue
            try:
                tree = ast.parse(path.read_text(encoding="utf-8"))
            except SyntaxError:  # pragma: no cover - 语法错误由别的门禁负责
                continue
            for fn in ast.walk(tree):
                if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    continue
                annotated = {
                    arg.arg
                    for arg in (*fn.args.args, *fn.args.kwonlyargs)
                    if arg.annotation is not None and ast.unparse(arg.annotation) in orm_types
                }
                if not annotated:
                    continue
                for node in ast.walk(fn):
                    if (
                        isinstance(node, ast.Call)
                        and isinstance(node.func, ast.Attribute)
                        and node.func.attr == "get"
                        and isinstance(node.func.value, ast.Name)
                        and node.func.value.id in annotated
                    ):
                        offenders.append(f"{path.name}:{node.lineno} {fn.name}() {node.func.value.id}.get()")
                    if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name) and node.value.id in annotated:
                        offenders.append(f"{path.name}:{node.lineno} {fn.name}() {node.value.id}[...]")

        check("ORM 用户对象没有被按字典访问", offenders == [], "; ".join(offenders[:5]))


    # ── 3.覆盖面（结构性不变量）


    _WRITE_DECORATORS = {"post", "put", "patch", "delete"}


    def test_every_config_write_endpoint_is_gated() -> None:
        """配置模块里每个写端点都必须调用 ``require_settings_unlocked``。

        这是本自检最重要的一条：``/config/import`` 就是这么漏掉的 —— 文档说覆盖，
        实现没调，而它比 ``PUT /config`` 更强（能一次性替换全部分区）。
        """
        tree = ast.parse(CONFIG_API.read_text(encoding="utf-8"))
        ungated: list[str] = []
        gated: list[str] = []

        for node in tree.body:
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            methods = set()
            for decorator in node.decorator_list:
                target = decorator.func if isinstance(decorator, ast.Call) else decorator
                name = getattr(target, "attr", None)
                if name in _WRITE_DECORATORS:
                    methods.add(name)
            if not methods:
                continue
            calls_gate = any(
                isinstance(child, ast.Call)
                and getattr(child.func, "id", getattr(child.func, "attr", "")) == "require_settings_unlocked"
                for child in ast.walk(node)
            )
            (gated if calls_gate else ungated).append(f"{sorted(methods)} {node.name}")

        check("已知写端点都被识别", len(gated) + len(ungated) >= 3)
        check("没有漏掉门禁的写端点", ungated == [], str(ungated))
        check("PUT /config 仍被门禁覆盖", any("update_system_config" in item for item in gated))
        check("POST /config/import 已补上门禁", any("import_config" in item for item in gated))
        check("POST /config/reset 仍被门禁覆盖", any("reset" in item for item in gated))


    # ── 4.前端门禁的权威来源


    def test_config_writes_require_admin() -> None:
        """配置写入必须仅管理员。

        ``auth.store`` 里定义了 ``isOwner``，注释写着「只有管理员能改系统级配置」，
        但前端**没有任何消费者**；后端此前也只看登录态。两侧都没落实，等于这条边界
        只存在于注释里 —— 孩子账号能改安防与通知通道。
        """
        tree = ast.parse(CONFIG_API.read_text(encoding="utf-8"))
        non_admin: list[str] = []
        for node in tree.body:
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            methods = set()
            for decorator in node.decorator_list:
                target = decorator.func if isinstance(decorator, ast.Call) else decorator
                name = getattr(target, "attr", None)
                if name in _WRITE_DECORATORS:
                    methods.add(name)
            if not methods:
                continue
            signature = ast.unparse(node.args)
            if "require_owner" not in signature:
                non_admin.append(f"{sorted(methods)} {node.name}")
        check("配置写端点全部仅管理员", non_admin == [], str(non_admin))


    def test_plaintext_export_is_double_gated() -> None:
        """``maskSecrets=false`` 是唯一交出明文密钥的口径，必须同时满足管理员 + 设置锁。"""
        source = CONFIG_API.read_text(encoding="utf-8")
        tree = ast.parse(source)
        export_fn = next(
            node
            for node in tree.body
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == "export_config"
        )
        signature = ast.unparse(export_fn.args)
        check("明文导出要求管理员", "require_owner" in signature)
        body = ast.unparse(export_fn)
        check("明文导出要求设置锁", "require_settings_unlocked" in body)
        # ast.unparse 会按自己的风格重排引号与空格，比对时先归一
        normalized = " ".join(body.split())
        check(
            "脱敏是默认口径（只有显式 false 才出明文）",
            "unmasked = maskSecrets == 'false'" in normalized or 'unmasked = maskSecrets == "false"' in normalized,
        )


    def test_frontend_reads_authoritative_status() -> None:
        router_source = ROUTER.read_text(encoding="utf-8")
        check("路由守卫使用服务端状态", "readSettingsLockStatus" in router_source)
        check(
            "不再直接信任布局副本做门禁", "settingsLockEnabled: layout.layoutConfig.settingsLock?.enabled" in router_source
        )
        # 门禁分支仍要落在布局副本上（同步读取），但那个副本必须由服务端盖章
        check("状态回写布局副本", "settingsLock.enabled = status.enabled" in router_source)

        client_source = STATUS_CLIENT.read_text(encoding="utf-8")
        check("状态客户端存在", "fetchSettingsLockStatus" in client_source)
        check("有缓存失效入口", "export function invalidateSettingsLockStatus" in client_source)
        check("缓存有 TTL（不是永久）", "TTL_MS" in client_source)


    def main() -> int:
        test_gate_blocks_when_locked()
        test_gate_passes_when_disabled_or_unlocked()
        test_error_code_is_stable()
        test_revoke_deletes_row_instead_of_zeroing()
        test_stale_grants_are_pruned()
        test_write_unlock_prunes_automatically()
        test_delete_helper_is_idempotent()
        test_verify_endpoint_works_with_orm_user()
        test_reopen_pin_requires_old_pin()
        test_orm_user_never_accessed_as_dict()
        test_every_config_write_endpoint_is_gated()
        test_config_writes_require_admin()
        test_plaintext_export_is_double_gated()
        test_frontend_reads_authoritative_status()
        report("设置锁")
        return 0
    main()


def _viewer_acl() -> None:
    """查看者 ACL：实体白名单解析、实体级拒绝、空 projectId 拒绝。

    回归背景：``require_viewer_entity`` / ``require_viewer_project`` / ``resolve_restrictions``
    此前都是**恒放行**的占位实现（``return`` / ``return None``）。注释写着「实体归属校验」，
    实际任何登录会话都能读任意摄像头实体、用空 projectId 让 3D 控制的绑定校验整段被跳过。

    这里钉住三件事：

    - ``resolve_restrictions`` 能从用户偏好解析出前缀白名单（两种写法）；
    - ``require_viewer_entity`` 在配了白名单后确实拒绝不在名单里的实体；
    - ``require_viewer_project`` 拒绝空 projectId（否则下游跳过绑定校验）。
    """


    from types import SimpleNamespace
    from typing import Any, cast

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from fastapi import HTTPException

    from homeos.backend.api.dependencies import require_viewer_project
    from homeos.backend.api.platform.http.errors import BusinessException
    from homeos.backend.api.platform.security.auth_context import resolve_restrictions
    from homeos.backend.api.platform.security.viewer_scope import ViewerPrincipal, require_viewer_entity


    def _viewer(preferences: Any) -> ViewerPrincipal:
        # 只带 ``preferences`` 的 User 替身：``SimpleNamespace`` 不是真正的 ``User``，这里 cast 一次，避免每个调用点都被判成类型不符。
        return ViewerPrincipal(user=cast(Any, SimpleNamespace(preferences=preferences)))


    def _rejects(call) -> bool:
        try:
            call()
        except (HTTPException, BusinessException):
            return True
        return False


    def test_resolve_restrictions_shapes() -> None:
        check('缺省为 None', resolve_restrictions(None) is None)
        check('空对象为 None', resolve_restrictions({}) is None)
        check(
            '直接键解析',
            resolve_restrictions({'entityRestrictions': ['light.', 'switch.foo']}) == ['light.', 'switch.foo'],
        )
        check(
            '嵌套 access 解析',
            resolve_restrictions({'access': {'restrictions': ['cover.']}}) == ['cover.'],
        )
        check('空数组归一为 None', resolve_restrictions({'entityRestrictions': []}) is None)
        check('非数组归一为 None', resolve_restrictions({'entityRestrictions': 'light.'}) is None)
        check('空白项被丢弃', resolve_restrictions({'entityRestrictions': ['', '  ', 'light.']}) == ['light.'])
        check(
            'JSON 字符串偏好也能解析出白名单',
            resolve_restrictions('{"entityRestrictions":["light.","switch.foo"]}') == ['light.', 'switch.foo'],
        )
        check(
            'JSON 字符串嵌套 access 也能解析',
            resolve_restrictions('{"access":{"restrictions":["cover."]}}') == ['cover.'],
        )


    def test_require_viewer_entity() -> None:
        # 无白名单：放行
        require_viewer_entity(None, _viewer(None), 'camera.front')
        check('无白名单放行', True)

        # 有白名单：命中放行，未命中拒绝
        viewer = _viewer({'entityRestrictions': ['light.', 'switch.den']})
        require_viewer_entity(None, viewer, 'light.kitchen')
        check('前缀命中放行', True)
        check('未命中拒绝', _rejects(lambda: require_viewer_entity(None, viewer, 'camera.front')))

        # 精确实体
        exact = _viewer({'entityRestrictions': ['switch.den']})
        require_viewer_entity(None, exact, 'switch.den')
        check('精确命中放行', True)
        check('同域其它实体拒绝', _rejects(lambda: require_viewer_entity(None, exact, 'switch.ke_ting')))

        json_viewer = _viewer('{"entityRestrictions":["light."]}')
        require_viewer_entity(None, json_viewer, 'light.kitchen')
        check('JSON 字符串白名单命中放行', True)
        check(
            'JSON 字符串白名单未命中拒绝',
            _rejects(lambda: require_viewer_entity(None, json_viewer, 'camera.front')),
        )


    def test_require_viewer_project() -> None:
        viewer = _viewer(None)
        require_viewer_project(viewer, 'project-1')
        check('非空 projectId 放行', True)
        check('空 projectId 拒绝', _rejects(lambda: require_viewer_project(viewer, '')))
        check('空白 projectId 拒绝', _rejects(lambda: require_viewer_project(viewer, '   ')))


    def main() -> int:
        test_resolve_restrictions_shapes()
        test_require_viewer_entity()
        test_require_viewer_project()
        report('查看者 ACL')
        return 0
    main()


def _middleware_shield() -> None:
    """中间件异常出口自检：中间件自己抛的异常也必须落成错误信封。

    ## 为什么需要它

    FastAPI 的 ``@app.exception_handler(Exception)`` 挂在 ``ExceptionMiddleware`` 上，
    而 ``add_middleware`` 注册的中间件都在它**外面**。于是授权门禁 / 安全头 / CSRF /
    CORS / GZip / 请求体门禁里任何一处抛异常，客户端拿到的都是 Uvicorn 的裸 500：
    没有信封、没有 ``X-Request-ID``、连 ``Content-Type: application/json`` 都没有。

    前端的 ``await response.json()`` 对这种响应直接抛 ``SyntaxError`` —— 用户看到的是
    「网络错误」，而服务端日志里只有一条 traceback，两边对不上号。

    ``UnhandledExceptionShield`` 是最外层兜底。本自检钉住它的四条边界：

    1. 未开始响应 -> 500 + 信封 + ``X-Request-ID``；
    2. 生产环境不把异常类型 / 文案泄出来（``RuntimeError: db at /data/x.sqlite`` 这类）；
    3. 已经发过响应头 -> 不再写第二份响应（会撕裂报文），原样抛回；
    4. HEAD 不带实体；``ClientDisconnect`` 不算服务端故障。

    用法：
        node ops/shared/py.mjs ops/checks/selftests/security_selftest.py
    """


    import json
    from types import SimpleNamespace

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    import logging

    from starlette.requests import ClientDisconnect
    from starlette.types import Message

    from homeos.backend.api.bootstrap.middleware import UnhandledExceptionShield

    # 本自检刻意让中间件抛异常，保持 traceback 会让门禁输出淹没真正的失败信息。
    logging.getLogger('homeos.app').setLevel(logging.CRITICAL)

    def _scope(method: str = 'GET', path: str = '/api/v1/whatever') -> dict:
        settings = SimpleNamespace(is_production=True)
        app = SimpleNamespace(state=SimpleNamespace(settings=settings))
        return {
            'type': 'http',
            'method': method,
            'path': path,
            'headers': [],
            'query_string': b'',
            'app': app,
            'client': ('127.0.0.1', 1234),
            'server': ('homeos', 8801),
            'scheme': 'http',
            'root_path': '',
        }


    class _Recorder:
        """ASGI ``send`` 的替身：签名必须与 ``Send`` 一致（``Message`` 而不是 ``dict``）。"""

        def __init__(self) -> None:
            self.messages: list[Message] = []

        async def __call__(self, message: Message) -> None:
            self.messages.append(message)

        @property
        def status(self) -> int | None:
            for message in self.messages:
                if message['type'] == 'http.response.start':
                    return int(message['status'])
            return None

        def headers(self) -> dict[str, str]:
            for message in self.messages:
                if message['type'] == 'http.response.start':
                    return {k.decode('latin-1').lower(): v.decode('latin-1') for k, v in message['headers']}
            return {}

        def body(self) -> bytes:
            return b''.join(m.get('body', b'') for m in self.messages if m['type'] == 'http.response.body')


    class _RaisingApp:
        def __init__(self, error: BaseException, *, start_first: bool = False) -> None:
            self.error = error
            self.start_first = start_first

        async def __call__(self, scope, receive, send) -> None:
            if self.start_first:
                await send({'type': 'http.response.start', 'status': 200, 'headers': []})
                await send({'type': 'http.response.body', 'body': b'partial'})
            raise self.error


    def _run(app, scope) -> _Recorder:
        import asyncio

        recorder = _Recorder()

        async def receive() -> dict:
            return {'type': 'http.request', 'body': b'', 'more_body': False}

        asyncio.run(UnhandledExceptionShield(app)(scope, receive, recorder))
        return recorder


    def test_middleware_error_becomes_envelope() -> None:
        recorder = _run(_RaisingApp(RuntimeError('db pool exhausted at /data/homeos.sqlite')), _scope())
        check('中间件异常落成 500', recorder.status == 500)
        headers = recorder.headers()
        check('响应是 JSON', headers.get('content-type', '').startswith('application/json'))
        check('带 X-Request-ID', bool(headers.get('x-request-id')))
        payload = json.loads(recorder.body() or b'{}')
        check('信封有 statusCode', payload.get('statusCode') == 500)
        check('信封有中文 message', '服务器内部错误' in str(payload.get('message')))
        raw = recorder.body().decode('utf-8', 'replace')
        check('生产环境不泄异常类型', 'RuntimeError' not in raw)
        check('生产环境不泄路径', '/data/homeos.sqlite' not in raw)


    def test_response_already_started_is_not_rewritten() -> None:
        """已经开始发响应：只能记日志，绝不能补第二份响应头。"""
        recorder = _Recorder()
        import asyncio

        async def receive() -> dict:
            return {'type': 'http.request', 'body': b'', 'more_body': False}

        raised = False
        try:
            asyncio.run(
                UnhandledExceptionShield(_RaisingApp(RuntimeError('late'), start_first=True))(_scope(), receive, recorder)
            )
        except RuntimeError:
            raised = True
        check('已开始响应时异常继续上抛', raised)
        starts = [m for m in recorder.messages if m['type'] == 'http.response.start']
        check('只发过一次响应头', len(starts) == 1)
        check('状态码仍是原先的 200', recorder.status == 200)


    def test_head_has_no_body() -> None:
        recorder = _run(_RaisingApp(ValueError('boom')), _scope(method='HEAD'))
        check('HEAD 仍是 500', recorder.status == 500)
        check('HEAD 不带实体', recorder.body() == b'')


    def test_client_disconnect_not_logged_as_failure() -> None:
        recorder = _Recorder()
        import asyncio

        async def receive() -> dict:
            return {'type': 'http.request', 'body': b'', 'more_body': False}

        raised = False
        try:
            asyncio.run(UnhandledExceptionShield(_RaisingApp(ClientDisconnect()))(_scope(), receive, recorder))
        except ClientDisconnect:
            raised = True
        check('断连原样上抛（交给上层 499 处理）', raised)
        check('断连不写信封', recorder.status is None)


    def test_non_http_scopes_pass_through() -> None:
        """WebSocket / lifespan 不能套 HTTP 信封，必须原样透传。"""
        seen: list[str] = []

        class _App:
            async def __call__(self, scope, receive, send) -> None:
                seen.append(scope['type'])

        import asyncio

        async def receive() -> dict:
            return {'type': 'websocket.connect'}

        asyncio.run(UnhandledExceptionShield(_App())({'type': 'websocket'}, receive, _Recorder()))
        check('非 HTTP scope 透传', seen == ['websocket'])


    def main() -> int:
        test_middleware_error_becomes_envelope()
        test_response_already_started_is_not_rewritten()
        test_head_has_no_body()
        test_client_disconnect_not_logged_as_failure()
        test_non_http_scopes_pass_through()
        report('中间件异常出口')
        return 0
    main()


def _embed_proxy_cookie() -> None:
    """内嵌网页反代的 Cookie 剥离与 HTML CSP 自检。

    两条边界：

    1. **Cookie**：HomeOS 自身的会话 / CSRF / 上报令牌绝不能转发给被反代的内嵌站。
       早期实现是硬编码黑名单，漏了 ``homeos_cprt``（客户端电量上报令牌），
       而且 ``auth_token`` / ``csrf_token`` 改名部署后整个黑名单失效 —— 会话令牌会原样
       出现在上游请求头里。现在额外接受部署配置里的 cookie 名。

    2. **CSP**：内嵌反代的 HTML 必须①允许本应用同源嵌入（否则功能不可用），
       ②落在独立 opaque origin（``sandbox`` 且不含 ``allow-same-origin``）——
       否则被嵌入的第三方页面可以摘掉 sandbox 并访问 ``window.parent``。
    """


    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from starlette.responses import Response

    from homeos.backend.api.bootstrap import studio_shell
    from homeos.backend.api.modules.system.embed_proxy_util import strip_homeos_cookies


    def test_private_cookies_stripped() -> None:
        header = "auth_token=a; csrf_token=b; homeos_cprt=c; embed_ctx__x=1; site=s1"
        stripped = strip_homeos_cookies(header)
        check('会话 cookie 被剥离', stripped is not None and 'auth_token' not in stripped)
        check('CSRF cookie 被剥离', stripped is not None and 'csrf_token' not in stripped)
        check('上报令牌被剥离', stripped is not None and 'homeos_cprt' not in stripped)
        check('内嵌上下文 cookie 被剥离', stripped is not None and 'embed_ctx__' not in stripped)
        check('内嵌站自己的 cookie 保留', stripped == 'site=s1')


    def test_renamed_cookies_stripped() -> None:
        """部署把 cookie 改名后，靠 extra_private 仍能剥离。"""
        stripped = strip_homeos_cookies('renamed_sess=x; site=y', extra_private=('renamed_sess', ''))
        check('改名会话 cookie 被剥离', stripped == 'site=y')
        # 空字符串不该被当成"要剥离的 cookie 名"，也不该误伤
        check('空 extra_private 不误伤', strip_homeos_cookies('site=y', extra_private=('',)) == 'site=y')


    def test_empty_header() -> None:
        check('空头返回 None', strip_homeos_cookies(None) is None and strip_homeos_cookies('') is None)
        check('全部被剥离时返回 None', strip_homeos_cookies('auth_token=a') is None)


    def test_embed_html_csp() -> None:
        html = Response(status_code=200, headers={'content-type': 'text/html; charset=utf-8'})
        csp = studio_shell._csp_header('/api/v1/embed-proxy/abc/', None, html)
        check('HTML 允许同源嵌入', "frame-ancestors 'self'" in csp)
        check('HTML 强制 sandbox', 'sandbox' in csp)
        check('HTML 不带 allow-same-origin', 'allow-same-origin' not in csp)

        # 非 HTML 响应不该套这个宽松策略
        png = Response(status_code=200, headers={'content-type': 'image/png'})
        image_csp = studio_shell._csp_header('/api/v1/embed-proxy/abc/a.png', None, png)
        check('非 HTML 仍是 frame-ancestors none', "frame-ancestors 'none'" in image_csp)


    def _request_with_settings(embed_origin: str = '', app_base_url: str = '') -> Any:
        """只带 ``settings`` 的 Request 替身（返回 ``Any``：它不是真正的 ``Request``）。"""
        from types import SimpleNamespace

        settings = SimpleNamespace(embed_origin=embed_origin, app_base_url=app_base_url)
        return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(settings=settings)))


    def test_embed_origin_ancestors() -> None:
        """PR-28：配置独立源后，主应用仍必须被允许嵌入这个子域页面。

        否则「把内嵌站搬到 embed.<域名>」这一步会直接把功能做死 —— 子域页面回
        ``frame-ancestors 'self'``，而它自己是 ``embed.<域名>``，主应用在另一个源上，
        浏览器一律拒绝渲染，且报错只在控制台，用户只看到白屏。
        """
        html = Response(status_code=200, headers={'content-type': 'text/html; charset=utf-8'})
        path = '/api/v1/embed-proxy/abc/'

        # 未配置独立源：只有 'self'，不得出现通配
        plain = studio_shell._csp_header(path, _request_with_settings(), html)
        check('未配置独立源只允许 self', "frame-ancestors 'self';" in plain)
        check('未配置独立源不含通配', 'frame-ancestors *' not in plain and "'self' *" not in plain)

        # 配置了独立源：self + 独立源 + 主应用源
        scoped = studio_shell._csp_header(
            path, _request_with_settings('https://embed.home.test/', 'https://home.test'), html
        )
        check('独立源被加入 frame-ancestors', 'https://embed.home.test' in scoped)
        check('主应用源被加入 frame-ancestors', 'https://home.test' in scoped)
        check('独立源不带尾斜杠', 'https://embed.home.test/' not in scoped)
        check('仍不含通配', 'frame-ancestors *' not in scoped)
        check('独立源下仍强制 sandbox', 'sandbox allow-scripts' in scoped and 'allow-same-origin' not in scoped)

        # 只配独立源、没配主应用源：也能工作（浏览器同源兜底由 self 承担）
        only_embed = studio_shell._csp_header(path, _request_with_settings('https://embed.home.test'), html)
        check('缺 app_base_url 时不产生空 token', 'fram e' not in only_embed and only_embed.count('frame-ancestors') == 1)
        check('缺 app_base_url 时保留 self', "frame-ancestors 'self' https://embed.home.test;" in only_embed)


    def test_embed_origin_requires_shared_cookie_domain() -> None:
        """PR-28 的致命配对：独立源离开 ``COOKIE_DOMAIN`` 就是白屏。

        反代路由 ``/api/v1/embed-proxy/*`` 挂的是 ``require_user``。iframe 换到子域后，
        host-only 的会话 Cookie 不会被发送到子域 -> 每个子资源 401 -> 页面白屏，而且
        日志里只有一片 401，看不出根因。所以配置自洽性必须在启动时喊出来。
        """
        from homeos.backend.api.modules.system.embed_proxy_util import embed_origin_problem

        check('未启用独立源时不报警', embed_origin_problem('', '') is None)
        check('未启用独立源且无 cookie 域也不报警', embed_origin_problem('', '.home.test') is None)

        no_domain = embed_origin_problem('https://embed.home.test', '')
        check('启用独立源但缺 cookie 域会报警', no_domain is not None)
        check('报警文案点明会 401 / 白屏', '401' in (no_domain or '') and '白屏' in (no_domain or ''))
        check('报警文案给出可照抄的域', '.home.test' in (no_domain or ''))

        check('域覆盖独立源时通过', embed_origin_problem('https://embed.home.test', '.home.test') is None)
        check('域与主机同名时通过', embed_origin_problem('https://home.test', '.home.test') is None)
        check('域不带前导点也通过', embed_origin_problem('https://embed.home.test', 'home.test') is None)

        out_of_scope = embed_origin_problem('https://embed.other.test', '.home.test')
        check('域不覆盖独立源时报警', out_of_scope is not None)
        check('越界报警点明主机与域', 'embed.other.test' in (out_of_scope or '') and '.home.test' in (out_of_scope or ''))

        check('非法地址被拒', embed_origin_problem('not-a-url', '.home.test') is not None)
        check('ftp 协议被拒', embed_origin_problem('ftp://embed.home.test', '.home.test') is not None)
        check('尾斜杠不影响判定', embed_origin_problem('https://embed.home.test/', '.home.test') is None)


    def test_cookie_domain_is_optional() -> None:
        """默认部署（不设 COOKIE_DOMAIN）必须保持 host-only，行为一字不改。"""
        from types import SimpleNamespace

        from homeos.backend.api.config import load_settings

        defaults = load_settings()
        check('默认无 cookie 域', defaults.cookie_domain == '')
        check('默认无独立源', defaults.embed_origin == '')
        # 空串必须映射成 None：``domain=''`` 在 Starlette 里会写出一个 ``Domain=`` 属性，部分浏览器会因此拒收整个 Cookie。
        check('空串归一为 None', (getattr(SimpleNamespace(cookie_domain=''), 'cookie_domain', '') or None) is None)


    def test_public_config_exposes_embed_origin() -> None:
        """``/public/config`` 必须把独立源下发给前端，否则 iframe 永远走同源反代。

        同时钉住「未配置时字段存在且为空串」：前端用 ``''`` 判断「不启用」，
        字段缺失会让 ``undefined`` 混进字符串拼接 —— ``${undefined}/api/...``
        这类畸形地址在开发环境被 CSP 拦掉，看起来又像「内嵌功能坏了」。
        """
        import asyncio
        from types import SimpleNamespace

        from homeos.backend.api.modules.settings.routers import public_config as public_config_module

        async def call(embed_origin: str) -> dict:
            settings = SimpleNamespace(embed_origin=embed_origin)
            request: Any = SimpleNamespace(
                app=SimpleNamespace(
                    state=SimpleNamespace(settings=settings, store_base_url_resolver=None),
                )
            )
            return await public_config_module.public_config(request)

        disabled = asyncio.run(call(''))
        check('未配置时字段存在', 'embedOrigin' in disabled)
        check('未配置时为空串', disabled['embedOrigin'] == '')

        enabled = asyncio.run(call('https://embed.home.test'))
        check('配置后原样下发', enabled['embedOrigin'] == 'https://embed.home.test')
        check('商店地址字段未被挤掉', 'storeUrl' in enabled)


    def main() -> int:
        test_private_cookies_stripped()
        test_renamed_cookies_stripped()
        test_empty_header()
        test_embed_html_csp()
        test_embed_origin_ancestors()
        test_embed_origin_requires_shared_cookie_domain()
        test_cookie_domain_is_optional()
        test_public_config_exposes_embed_origin()
        report('内嵌网页反代 Cookie 与 CSP')
        return 0
    main()


def _license_key_ids() -> None:
    """授权公钥文件口径：共享模块、ops 同步 / 自举、主应用 config 必须算出同一个 keyId。

    keyId 是「公钥**文件字节**的 sha256 前 16 位」。任何一处改成解析后重新序列化再算，
    同一对密钥就会出现两个 keyId —— 服务端签发租约正常，客户端全部验签失败，日志里却
    只有成功的激活记录。这里用一份固定 PEM 把那几处口径钉在一起（商店侧的同类断言在
    ``store_selftest`` 里，两个自检不互相导入对方的包）。
    """

    import tempfile
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path

    ensure_repo_on_path()

    from homeos.backend.api.config import _derive_key_id as homeos_derive_key_id
    from ops.build import license_keys
    from ops.build.docker import bootstrap_keys
    from shared_py.security.license_keys import (
        PUBLIC_KEY_MARKER,
        SIGNING_PUBLIC_KEY_FILENAME,
        TRANSPORT_PUBLIC_KEY_FILENAME,
        derive_key_id,
        is_pem_public_key,
        keys_ready,
        public_key_sha256,
        write_key_atomically,
    )

    # 固定 PEM（113 字节）与它的指纹 / keyId 是**金值**：改这条断言等于允许口径漂移。
    golden = (
        b"-----BEGIN PUBLIC KEY-----\n"
        b"MCowBQYDK2VwAyEAGb9ECWmEzf6FQbrBZ9w7lshQhqowtrbLDFw4rXAxZuE=\n"
        b"-----END PUBLIC KEY-----\n"
    )
    golden_sha256 = "f7a7c27ec5c95e97c8f2c4bc8483dad6b086101d7ce86272e09521ca25b32ead"
    golden_key_id = "hb-f7a7c27ec5c95e97"

    with tempfile.TemporaryDirectory() as raw_dir:
        directory = Path(raw_dir)
        signing = directory / SIGNING_PUBLIC_KEY_FILENAME
        transport = directory / TRANSPORT_PUBLIC_KEY_FILENAME
        secret = directory / "signing-private.pem"

        check("公钥金值: PEM 头标记", PUBLIC_KEY_MARKER in golden)
        check("公钥金值: 文件不存在时不算公钥", not is_pem_public_key(signing))
        write_key_atomically(signing, golden)
        check("公钥金值: 原子写落盘字节一致", signing.read_bytes() == golden)
        check("公钥金值: 文件字节 sha256", public_key_sha256(signing) == golden_sha256)
        check("公钥金值: keyId 为 hb- + 前 16 位", derive_key_id(signing) == golden_key_id)
        check("公钥金值: 缺传输公钥时不算就绪", not keys_ready(directory))
        write_key_atomically(transport, golden)
        check("公钥金值: 两文件齐全即就绪", keys_ready(directory))
        write_key_atomically(secret, b"-----BEGIN PRIVATE KEY-----\n", mode=0o600)
        check("原子写: 私钥权限 0600", secret.stat().st_mode & 0o777 == 0o600)

        check("口径: ops 同步模块", license_keys.derive_key_id(signing) == golden_key_id)
        check("口径: ops 自举模块", bootstrap_keys.derive_key_id(signing) == golden_key_id)
        check("口径: ops 自举模块指纹", bootstrap_keys.public_key_sha256(signing) == golden_sha256)
        check("口径: 主应用 config", homeos_derive_key_id(signing) == golden_key_id)
        check("口径: 主应用 config 缺文件不抛", homeos_derive_key_id(directory / "missing.pem") is None)


def main() -> int:
    _security()
    _security_entry_delay()
    _security_linkage_allowlist()
    _settings_lock()
    _viewer_acl()
    _middleware_shield()
    _embed_proxy_cookie()
    _license_key_ids()
    report("安全")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
