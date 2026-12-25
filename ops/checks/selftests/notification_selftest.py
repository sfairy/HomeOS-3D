#!/usr/bin/env python3
"""notification_mute、notification_recipient、notification_stats_bucket 的业务自检（合并模块）。

由 3 个原 *_selftest.py 合并而来：notification_mute, notification_recipient, notification_stats_bucket。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _notification_mute() -> None:
    """通知静音与免打扰自检：按来源静音、危险级穿透、DND 星期过滤。

    为什么值得单独测：静音写错会产生**两类**严重后果 ——
    - 过于宽松：静音了安防告警，真正的危险被吞掉；
    - 过于严格：静音了模式切换却顺手静音了整类通知，用户以为「没配置」。
    这里钉死「danger / 生命安全永不静音」与「前缀只按同族匹配」。
    """


    import asyncio
    from datetime import UTC, datetime

    from ops.checks.selftests._selftest_harness import FakeBus, check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.notifications.pipeline import (
        NotificationDispatchHelper,
        _is_muted_source,
    )
    from homeos.backend.api.modules.security.alerts.dnd import is_dnd_active_now


    def make_helper(cfg: dict) -> tuple[NotificationDispatchHelper, FakeBus]:
        bus = FakeBus()
        helper = NotificationDispatchHelper(
            session_factory=lambda: None,
            event_bus=bus,
            get_cfg=lambda: cfg,
            schedule_prune=lambda: None,
            channels_service=None,
            get_timezone=lambda: "UTC",
            dedupe=None,
        )

        async def _build(meta):
            # 只验证「静音判定发生在入库之前」：这里给出一个最小 payload，避免触碰数据库。
            return {"id": "n1", "level": meta["level"], "source": meta["source"], "message": meta["message"]}

        helper._build_notification = _build
        return helper, bus


    def test_source_matching() -> None:
        cfg = {"mutedSources": ["home-mode", "energy"]}
        check("精确命中", _is_muted_source(cfg, "home-mode") is True)
        check("同族前缀命中", _is_muted_source(cfg, "energy-anomaly") is True)
        check("不同族不命中", _is_muted_source(cfg, "security-alarm") is False)
        check("空来源不命中", _is_muted_source(cfg, "") is False)
        check("相似但不同族不命中（避免误伤）", _is_muted_source({"mutedSources": ["energy"]}, "energyx") is False)
        check("未配置时不静音", _is_muted_source({}, "home-mode") is False)
        check("非列表配置不静音", _is_muted_source({"mutedSources": "home-mode"}, "home-mode") is False)


    def test_dispatch_mutes_info_but_not_danger() -> None:
        async def scenario():
            cfg = {"globalNotifyEnabled": True, "mutedSources": ["home-mode"]}
            helper, bus = make_helper(cfg)
            muted = await helper.notify("info", "切换到离家模式", "home-mode")
            check("被静音的来源不投递", muted is None, str(muted))
            check("也没有发事件", not bus.events, str(bus.events))

            danger_cfg = {"globalNotifyEnabled": True, "mutedSources": ["security"]}
            danger_helper, _danger_bus = make_helper(danger_cfg)
            # danger 级永不静音：静音一个来源不能连带吞掉真正的告警
            result = await danger_helper.notify("danger", "燃气泄漏", "security")
            check("danger 级穿透静音", result is not None, str(result))

        asyncio.run(scenario())


    def test_life_safety_passes_mute() -> None:
        async def scenario():
            cfg = {"globalNotifyEnabled": True, "mutedSources": ["energy"]}
            helper, _bus = make_helper(cfg)
            result = await helper.notify("warn", "生命安全的告警", "emergency")
            check("生命安全来源不受静音影响", result is not None, str(result))

        asyncio.run(scenario())


    def test_voice_matrix() -> None:
        """语音播报矩阵按来源生效（否则那 14 个开关只是渲染出来的）。"""
        from homeos.backend.api.platform.runtime.voice_alert_keys import voice_alert_key

        check("用水告警映射到漏水播报", voice_alert_key("water-monitor", "danger") == "safetyWater")
        check("能耗异常映射到能耗播报", voice_alert_key("energy-anomaly", "warn") == "energyAnomaly")
        check("余额不足复用预算开关", voice_alert_key("energy-balance", "danger") == "energyBudget")
        check("环境健康映射到霉菌风险", voice_alert_key("environment-health", "warn") == "envMoldRisk")
        check("模式切换不参与语音播报", voice_alert_key("home-mode", "info") is None)
        check("未知来源的 danger 按危险通知播报", voice_alert_key("unknown", "danger") == "notificationDanger")


    def test_announce_gated_by_matrix() -> None:
        """关掉开关后不再发 ``tts.speak``（这是「开关真的生效」的唯一可验证证据）。"""

        async def scenario():
            cfg = {
                "globalNotifyEnabled": True,
                "voice": {"ttsAlerts": {"enabled": True, "waterAnomaly": False}},
            }
            helper, bus = make_helper(cfg)
            await helper.notify("danger", "检测到漏水", "water")
            spoken = [name for name, _payload in bus.events if name == "tts.speak"]
            check("矩阵关闭时不播报", not spoken, str(bus.events))

            off_cfg = {
                "globalNotifyEnabled": True,
                "voice": {"ttsAlerts": {"enabled": True, "waterAnomaly": False}},
            }
            off_helper, off_bus = make_helper(off_cfg)
            await off_helper.notify("danger", "检测到漏水", "water")
            spoken_while_off = [name for name, _payload in off_bus.events if name == "tts.speak"]
            check("矩阵关闭时不播报", not spoken_while_off, str(off_bus.events))

            on_cfg = {
                "globalNotifyEnabled": True,
                "voice": {"ttsAlerts": {"enabled": True, "waterAnomaly": True}},
            }
            on_helper, on_bus = make_helper(on_cfg)
            await on_helper.notify("danger", "检测到漏水", "water")
            spoken_while_on = [name for name, _payload in on_bus.events if name == "tts.speak"]
            check("矩阵开启时播报", len(spoken_while_on) == 1, str(on_bus.events))

            master_off_cfg = {"globalNotifyEnabled": True, "voice": {"ttsAlerts": {"enabled": False}}}
            master_off_helper, master_off_bus = make_helper(master_off_cfg)
            await master_off_helper.notify("danger", "检测到漏水", "water")
            check(
                "总开关关闭时不播报",
                all(name != "tts.speak" for name, _ in master_off_bus.events),
                str(master_off_bus.events),
            )

        asyncio.run(scenario())


    def test_dnd_suppresses_speech() -> None:
        from datetime import UTC, datetime

        hour = datetime.now(UTC).hour
        cfg = {
            "globalNotifyEnabled": True,
            "dndStart": hour,
            "dndEnd": (hour + 1) % 24,
            "voice": {"ttsAlerts": {"enabled": True, "energyAnomaly": True}},
        }

        async def scenario():
            helper, bus = make_helper(cfg)
            # 用 warn 级验证：danger 本就刻意穿透免打扰（含语音），不是这条断言的场景。
            await helper.notify("warn", "能耗异常", "energy-anomaly")
            spoken = [name for name, _payload in bus.events if name == "tts.speak"]
            check("免打扰期间不播报", not spoken, str(bus.events))

        asyncio.run(scenario())


    def test_dnd_defers_external_then_flushes() -> None:
        from datetime import UTC, datetime

        hour = datetime.now(UTC).hour
        cfg = {
            "globalNotifyEnabled": True,
            "dndStart": hour,
            "dndEnd": (hour + 1) % 24,
        }

        async def scenario():
            helper, _bus = make_helper(cfg)
            sent: list[tuple] = []
            helper._send_external_notifications = lambda *args, **_kwargs: sent.append(args)  # type: ignore[method-assign]
            result = await helper.notify("warn", "能耗异常", "energy-anomaly", None, {"channels": ["in_app", "email"]})
            check("免打扰期间站内通知仍入库", result is not None, str(result))
            check("免打扰期间不外发", sent == [], str(sent))
            check("免打扰期间记下待补投", len(helper._dnd_deferred) == 1, str(helper._dnd_deferred))

            cfg["dndStart"] = (hour + 2) % 24
            cfg["dndEnd"] = (hour + 3) % 24
            flushed = await helper.flush_dnd_deferred()
            check("窗口结束后补投外部通道", flushed == 1 and len(sent) == 1, str(sent))
            check("补投后清空 deferred", helper._dnd_deferred == [], str(helper._dnd_deferred))

        asyncio.run(scenario())


    def test_hazard_voice_keys() -> None:
        """烟雾/燃气/漏水三个语音开关必须能被安防告警命中。

        安防告警的 ``source`` 恒为 ``security``（前端按它聚合筛选），而语音矩阵把三类危险
        拆成了独立开关。事件处理器会带 ``opts.voiceKey`` 覆盖来源映射 —— 这条断言钉住它，
        否则那三个开关又只是「渲染出来的」。
        """

        async def scenario():
            cfg = {"globalNotifyEnabled": True, "voice": {"ttsAlerts": {"enabled": True, "safetyGas": True}}}
            gas_on_helper, gas_on_bus = make_helper(cfg)
            await gas_on_helper.notify(
                "danger", "燃气泄漏", "security", None, {"bypassDnd": True, "voiceKey": "safetyGas"}
            )
            check(
                "voiceKey 覆盖来源映射后可播报",
                any(name == "tts.speak" for name, _ in gas_on_bus.events),
                str(gas_on_bus.events),
            )

            cfg_off = {"globalNotifyEnabled": True, "voice": {"ttsAlerts": {"enabled": True, "safetyGas": False}}}
            gas_off_helper, gas_off_bus = make_helper(cfg_off)
            await gas_off_helper.notify(
                "danger", "燃气泄漏", "security", None, {"bypassDnd": True, "voiceKey": "safetyGas"}
            )
            check(
                "对应开关关闭时不播报",
                all(name != "tts.speak" for name, _ in gas_off_bus.events),
                str(gas_off_bus.events),
            )

        asyncio.run(scenario())


    def test_dnd_weekdays() -> None:
        # 2026-11-23 是周一（weekday=1，0=周日）
        monday = datetime(2026, 11, 23, 23, 30, tzinfo=UTC)
        base = {"dndStart": 22, "dndEnd": 8}
        check("未配置星期时每天生效", is_dnd_active_now(base, now=monday, timezone_name="UTC") is True)
        check(
            "只在周一生效时命中",
            is_dnd_active_now({**base, "dndWeekdays": [1]}, now=monday, timezone_name="UTC") is True,
        )
        check(
            "只在周末生效时不命中",
            is_dnd_active_now({**base, "dndWeekdays": [0, 6]}, now=monday, timezone_name="UTC") is False,
        )
        check(
            "非法星期数组回退为每天生效",
            is_dnd_active_now({**base, "dndWeekdays": ["x"]}, now=monday, timezone_name="UTC") is True,
        )
        # 跨午夜：2026-11-28 是周六，02:00 仍在周五（weekday=5）开始的窗口里。
        saturday_2am = datetime(2026, 11, 28, 2, 0, tzinfo=UTC)
        check(
            "跨午夜窗口的凌晨段按前一天星期判定",
            is_dnd_active_now({**base, "dndWeekdays": [5]}, now=saturday_2am, timezone_name="UTC") is True,
        )
        check(
            "跨午夜窗口的凌晨段不接受当天星期",
            is_dnd_active_now({**base, "dndWeekdays": [6]}, now=saturday_2am, timezone_name="UTC") is False,
        )
        check(
            "跨午夜窗口的深夜段仍按当天星期",
            is_dnd_active_now({**base, "dndWeekdays": [5]}, now=monday.replace(day=27, hour=23), timezone_name="UTC")
            is True,
        )


    def test_alert_rules_use_the_same_dnd_predicate() -> None:
        """告警规则与推送侧必须用**同一套**免打扰判定（含 ``dndWeekdays``）。

        只比小时、忽略星期会出错：用户把免打扰限制在周末，工作日的告警规则却仍被静默抑制
        （没有锁存、没有重试、没有任何提示）。
        """
        from homeos.backend.api.modules.notifications.service import NotificationService

        service = object.__new__(NotificationService)
        cfg = {"dndStart": 22, "dndEnd": 8, "dndWeekdays": [0, 6]}  # 仅周日 / 周六
        service._cfg = lambda: cfg  # type: ignore[method-assign]
        service._get_timezone = lambda: "UTC"  # type: ignore[method-assign]

        weekday_night = datetime(2026, 11, 24, 23, 30, tzinfo=UTC)  # 周二
        weekend_night = datetime(2026, 11, 28, 23, 30, tzinfo=UTC)  # 周六

        check("工作日不在 dndWeekdays 内时不静音", service.is_dnd_active(now=weekday_night) is False)
        check("周末命中同一窗口", service.is_dnd_active(now=weekend_night) is True)


    def main() -> int:
        test_source_matching()
        test_dispatch_mutes_info_but_not_danger()
        test_life_safety_passes_mute()
        test_voice_matrix()
        test_announce_gated_by_matrix()
        test_dnd_suppresses_speech()
        test_dnd_defers_external_then_flushes()
        test_hazard_voice_keys()
        test_dnd_weekdays()
        test_alert_rules_use_the_same_dnd_predicate()
        report("通知静音")
        return 0
    main()


def _notification_recipient() -> None:
    """通知收件人隔离自检。

    回归背景：``notifications`` 表没有收件人字段，``read-all`` / ``clear`` / ``delete``
    只要求登录 —— 任何账号都能清空别人的个人提醒（含安防告警历史）。「发到手机」的语义
    此前只在 WebPush 那一侧成立。

    15 号迁移加了 ``targetUserId``：``NULL`` = 全屋可见，否则只有该用户可见。这里钉住：

    - 可见性条件（列表 / 已读 / 删除 / 清空）都按收件人过滤；
    - ``targetUserIds`` 只有一个用户时落到实体行，多个/缺失时为 NULL；
    - 存量行（NULL）升级后行为不变。
    """


    import sqlite3

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.notifications.pipeline import _single_target_user
    from homeos.backend.api.modules.notifications.service import NotificationService
    from homeos.backend.api.platform.database.migrations import (
        MIGRATIONS,
        _notification_target_user,
    )
    from homeos.backend.api.schema_assembly import main_metadata


    def test_single_target_user() -> None:
        check("字符串收件人", _single_target_user("u-1") == "u-1")
        check("单元素数组收件人", _single_target_user(["u-1"]) == "u-1")
        check("多用户 → None（全屋）", _single_target_user(["u-1", "u-2"]) is None)
        check("空值 → None", _single_target_user(None) is None and _single_target_user([]) is None)
        check("空白字符串 → None", _single_target_user("   ") is None)


    def test_visible_condition_shape() -> None:
        """可见性条件必须是「NULL 或本用户」，不能是「等于本用户」（会把全屋通知藏掉）。"""
        anonymous = NotificationService._visible_to(None)
        owned = NotificationService._visible_to("u-1")
        anon_sql = str(anonymous.compile(compile_kwargs={"literal_binds": True}))
        owned_sql = str(owned.compile(compile_kwargs={"literal_binds": True}))
        check("匿名只看全屋", "IS NULL" in anon_sql and "u-1" not in anon_sql)
        check("登录用户看全屋 + 自己", "IS NULL" in owned_sql and "u-1" in owned_sql)


    def test_migration_present() -> None:
        versions = [migration.version for migration in MIGRATIONS]
        check("15 号迁移已登记", 15 in versions, str(versions[-3:]))
        names = {migration.name for migration in MIGRATIONS}
        check("迁移名可辨识", "notification-target-user" in names)


    def test_target_user_index_name_matches_migration() -> None:
        """ORM 的索引名必须与 15 号迁移建出的一致。

        回归背景：``targetUserId`` 曾用 ``index=True``（默认索引名
        ``ix_notifications_targetUserId``），而 15 号迁移建的是
        ``notifications_target_user_idx``。老库里 ``notifications`` 表早已存在，
        ``create_all`` 只建缺失的表、不给已存在的表补索引，于是启动自检判
        「``notifications`` 缺索引 ``ix_notifications_targetUserId``」并拒绝启动。
        """
        orm_names = {index.name for index in main_metadata().tables["notifications"].indexes}
        connection = sqlite3.connect(":memory:")
        try:
            connection.execute("CREATE TABLE notifications (id VARCHAR(36) NOT NULL PRIMARY KEY)")
            _notification_target_user(connection, None)  # type: ignore[arg-type]
            migrated_names = {
                row[1] for row in connection.execute("PRAGMA index_list('notifications')")
            }
        finally:
            connection.close()
        check(
            "收件人索引名 ORM 与迁移一致",
            "notifications_target_user_idx" in orm_names
            and "notifications_target_user_idx" in migrated_names,
            f"orm={sorted(map(str, orm_names))} migrated={sorted(map(str, migrated_names))}",
        )


    def main() -> int:
        test_single_target_user()
        test_visible_condition_shape()
        test_migration_present()
        test_target_user_index_name_matches_migration()
        report("通知收件人隔离")
        return 0
    main()


def _notification_stats_bucket() -> None:


    from datetime import UTC, datetime

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.notifications.config_loader import build_notification_time_series_in_zone

    TZ = "Asia/Shanghai"


    def ts_ms(text: str) -> int:
        return int(datetime.strptime(text, "%Y-%m-%dT%H:%M:%S").replace(tzinfo=UTC).timestamp() * 1000)


    def bucket_for(series: list[dict], timestamp_ms: int) -> dict | None:
        return next((item for item in series if item["ts"] == timestamp_ms), None)


    def test_hour_bucket_uses_home_timezone() -> None:
        # 2026-01-01T15:30Z = 东八区 23:30，必须落在本地 23:00 的桶。
        now = ts_ms("2026-01-01T16:00:00")  # 本地 2026-01-02 00:00
        series = build_notification_time_series_in_zone(["2026-01-01T15:30:00.123Z"], 6, TZ, now_ms=now)
        labels = [item["label"] for item in series]
        check("最后一个桶是本地午夜 00:00", labels[-1] == "00:00", str(labels))
        check("23:30 的通知落在本地 23:00 桶", labels[-2] == "23:00", str(labels))
        target = bucket_for(series, ts_ms("2026-01-01T15:00:00"))
        check("本地 23:00 桶计数为 1", target is not None and target["count"] == 1, str(series))


    def test_utc_bucketing_would_have_been_wrong() -> None:
        """反向断言：按 UTC 取整会落到 15:00，本实现不得出现该桶。"""
        now = ts_ms("2026-01-01T16:00:00")
        series = build_notification_time_series_in_zone(["2026-01-01T15:30:00Z"], 6, TZ, now_ms=now)
        labels = [item["label"] for item in series]
        check("不出现 UTC 的 15:00 桶", "15:00" not in labels, str(labels))


    def test_day_bucket_boundary_is_local_midnight() -> None:
        # 2026-01-01T16:30Z = 本地 2026-01-02 00:30，属于**本地 1 月 2 日**。
        now = ts_ms("2026-01-03T00:00:00")
        series = build_notification_time_series_in_zone(["2026-01-01T16:30:00Z"], 72, TZ, now_ms=now)
        labels = [item["label"] for item in series]
        check("本地跨日后归到 1/2", labels[-2] == "1/2", str(labels))


    def test_series_is_monotonic_and_filled() -> None:
        # 本地 21:00 为「现在」，取 4 小时窗口：桶 17:00…21:00（5 个）。
        now = ts_ms("2026-01-01T13:00:00")  # 东八区 21:00
        series = build_notification_time_series_in_zone(
            ["2026-01-01T10:00:00Z", "2026-01-01T12:00:00Z"], 4, TZ, now_ms=now
        )
        stamps = [item["ts"] for item in series]
        check("桶按时间升序", stamps == sorted(stamps), str(stamps))
        check("补齐空桶（4 小时窗口 → 5 个桶）", len(series) == 5, str(len(series)))
        check("总计等于输入条数", sum(item["count"] for item in series) == 2, str(series))
        check("窗口外的时间戳不补刻度", len({item["ts"] for item in series}) == 5, str(stamps))


    def test_invalid_timestamp_is_ignored() -> None:
        now = ts_ms("2026-01-01T13:00:00")  # 东八区 21:00
        series = build_notification_time_series_in_zone(["not-a-time", None, "2026-01-01T10:00:00Z"], 4, TZ, now_ms=now)
        check("脏数据不计数也不抛错", sum(item["count"] for item in series) == 1, str(series))


    def test_orm_str_datetime_is_parsed() -> None:
        """回归 P1：应用实际传入的是 ``str(datetime)``（空格分隔），不是 ``...Z``。

        旧解析器只用 ``%Y-%m-%dT%H:%M:%S``，于是每条时间戳都解析失败、图表整条为零线。
        这里用 SQLAlchemy/ORM 真实产生的形状建断言。
        """
        now = ts_ms("2026-01-01T13:00:00")  # 东八区 21:00
        orm_text = str(datetime(2026, 1, 1, 10, 30, 0))  # "2026-01-01 10:30:00"
        check("构造的样本是空格分隔", " " in orm_text and "T" not in orm_text, orm_text)

        series = build_notification_time_series_in_zone([orm_text], 4, TZ, now_ms=now)
        check("空格分隔的时间戳被计入", sum(item["count"] for item in series) == 1, str(series))
        # 10:30Z = 本地 18:30，应落在本地 18:00 桶。
        target = bucket_for(series, ts_ms("2026-01-01T10:00:00"))
        check("空格分隔的时间戳落到正确桶", target is not None and target["count"] == 1, str(series))

        # 带微秒的 ORM 输出同样要能解析（SQLite 默认保留微秒）。
        micro = str(datetime(2026, 1, 1, 10, 30, 0, 225286))
        series_micro = build_notification_time_series_in_zone([micro], 4, TZ, now_ms=now)
        check("带微秒的 ORM 输出被计入", sum(item["count"] for item in series_micro) == 1, str(series_micro))

        series_obj = build_notification_time_series_in_zone([datetime(2026, 1, 1, 10, 30)], 4, TZ, now_ms=now)
        check("datetime 对象被计入", sum(item["count"] for item in series_obj) == 1, str(series_obj))


    def main() -> int:
        test_hour_bucket_uses_home_timezone()
        test_utc_bucketing_would_have_been_wrong()
        test_day_bucket_boundary_is_local_midnight()
        test_series_is_monotonic_and_filled()
        test_invalid_timestamp_is_ignored()
        test_orm_str_datetime_is_parsed()
        report("通知统计分桶")
        return 0
    main()


def _notification_webpush() -> None:
    """WebPush VAPID 授权头缓存自检：同 audience 只签一次、跨 audience 各签一次、可过期重签。

    为什么值得钉：一次通知会扇出到几十条订阅，签名（ES256）是纯 CPU 的椭圆曲线运算。
    若逐订阅签 JWT，投递耗时会随订阅数线性增长，而推送服务实际上只有 1~2 个域名。
    缓存的正确性不靠时长赌：audience 与公钥都参与缓存键，密钥轮换后旧签名不会命中。
    """

    import asyncio
    from types import SimpleNamespace

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path

    ensure_repo_on_path()

    from homeos.backend.api.modules.notifications.channels import providers_webpush as channels_providers
    from homeos.backend.api.modules.notifications.channels.providers import WebPushService

    service = WebPushService(SimpleNamespace(), lambda: None)
    original_build = channels_providers.build_vapid_authorization
    signed: list[str] = []

    def fake_build(
        endpoint: str, public_key: str, private_key: str, subject: str, expires_seconds: int = 12 * 3600
    ) -> str:
        signed.append(endpoint)
        return f"vapid t=jwt-{len(signed)},k={public_key}"

    async def scenario() -> None:
        channels_providers.build_vapid_authorization = fake_build
        try:
            service._vapid = {"publicKey": "pub", "privateKey": "priv", "subject": "mailto:a@b"}
            same_origin = [f"https://push.example.com/sub/{i}" for i in range(5)]
            results = await asyncio.gather(*(service._vapid_authorization(url) for url in same_origin))
            check("同 audience 的并发投递只签一次", len(signed) == 1, str(signed))
            check("同 audience 复用同一个授权头", len(set(results)) == 1, str(results))
            check("授权头来自签名结果", results[0].startswith("vapid t=jwt-1"), results[0])

            other = await service._vapid_authorization("https://other.example.org/x")
            check("跨 audience 各自签名", len(signed) == 2, str(signed))
            check("跨 audience 授权头不同", other != results[0], other)

            cache_key = (channels_providers._vapid_audience(same_origin[0]), "pub", "mailto:a@b")
            stale = service._vapid_authorization_cache[cache_key]
            service._vapid_authorization_cache[cache_key] = (stale[0], 0.0)
            refreshed = await service._vapid_authorization(same_origin[0])
            check("缓存过期后重签一次", len(signed) == 3, str(signed))
            check("重签结果替换旧授权头", refreshed != stale[0], refreshed)

            service._set_vapid({"publicKey": "pub2", "privateKey": "priv", "subject": "mailto:a@b"})
            check("换公钥清空缓存", not service._vapid_authorization_cache, str(service._vapid_authorization_cache))
            rotated = await service._vapid_authorization(same_origin[0])
            check("轮换后按新公钥重签", len(signed) == 4 and "pub2" in rotated, rotated)

            service._set_vapid({})
            try:
                await service._vapid_authorization(same_origin[0])
            except RuntimeError as exc:
                check("VAPID 未就绪时明确报错", "VAPID" in str(exc), str(exc))
            else:
                raise AssertionError("未就绪时应抛 RuntimeError")
        finally:
            channels_providers.build_vapid_authorization = original_build
            await service._http.aclose()

    asyncio.run(scenario())

def main() -> int:
    _notification_mute()
    _notification_recipient()
    _notification_stats_bucket()
    _notification_webpush()
    report("通知")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
