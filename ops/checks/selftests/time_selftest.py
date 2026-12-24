#!/usr/bin/env python3
"""timeline、timezone_consistency 的业务自检（合并模块）。

由 2 个原 *_selftest.py 合并而来：timeline, timezone_consistency。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _timeline() -> None:


    import asyncio
    import tempfile
    from datetime import datetime, timedelta
    from pathlib import Path
    from typing import Any

    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import sessionmaker

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.agent.memory.timeline import AgentTimelineService, _numeric_jump
    from homeos.backend.api.platform.database import models  # noqa: F401  # pyright: ignore[reportUnusedImport]
    from homeos.backend.api.platform.database.models import AgentContextTimeline
    from homeos.backend.api.schema_assembly import create_all_schemas


    def build(tmp: Path) -> tuple[AgentTimelineService, Any]:
        tmp.mkdir(parents=True, exist_ok=True)
        engine = create_engine(
            f"sqlite+pysqlite:///{tmp / 'timeline.db'}",
            connect_args={"check_same_thread": False},
        )
        create_all_schemas(engine)
        factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
        # state_store / enrichment 都不给：本自检只关心写入结算与节流。
        return AgentTimelineService(factory, None), factory


    def row(entity: str, old: str, new: str, at: datetime) -> dict[str, Any]:
        """构造一条 ``_prepare`` 已经归一过的行（``_state_of`` 已把状态压成文本）。"""
        return {
            "entity_id": entity,
            "domain": entity.split(".", 1)[0],
            "area_id": "",
            "area_name": "",
            "old_state": old,
            "new_state": new,
            "changed_at": at,
            "trigger_source": "EXTERNAL_DEVICE",
            "actor": "",
            "context": {},
            "peer_snapshot": {},
        }


    def test_batch_closes_previous_row(tmp: Path) -> None:
        service, factory = build(tmp)
        base = datetime(2026, 11, 22, 10, 0, 0)
        service._write_many_sync(
            [
                row("light.a", "off", "on", base),
                row("light.a", "on", "off", base + timedelta(seconds=30)),
                row("light.a", "off", "on", base + timedelta(seconds=90)),
            ]
        )
        with factory() as session:
            rows = list(session.execute(select(AgentContextTimeline).order_by(AgentContextTimeline.changed_at)).scalars())
        check("三条都已落库", len(rows) == 3, str(len(rows)))
        open_rows = [item for item in rows if item.ended_at is None]
        check("只有最新一条保持未结束", len(open_rows) == 1, str(len(open_rows)))
        check("最新一条就是最后写入的那条", open_rows[0].new_state == "on", str(open_rows[0].new_state))
        check("第一条被下一条结算", rows[0].ended_at == base + timedelta(seconds=30), str(rows[0].ended_at))
        check("第一条时长 30 秒", rows[0].duration_seconds == 30, str(rows[0].duration_seconds))
        check("第二条时长 60 秒", rows[1].duration_seconds == 60, str(rows[1].duration_seconds))
        check("最新一条没有时长", rows[2].duration_seconds is None, str(rows[2].duration_seconds))


    def test_batch_keeps_entities_independent(tmp: Path) -> None:
        service, factory = build(tmp)
        base = datetime(2026, 11, 22, 11, 0, 0)
        service._write_many_sync(
            [
                row("light.a", "off", "on", base),
                row("light.b", "off", "on", base),
            ]
        )
        with factory() as session:
            open_count = len(
                list(session.execute(select(AgentContextTimeline).where(AgentContextTimeline.ended_at.is_(None))).scalars())
            )
        check("不同实体各留一条未结束", open_count == 2, str(open_count))


    def test_stale_open_rows_are_healed(tmp: Path) -> None:
        """同一实体遗留的多条未结束记录：写一次新的就整条链结算掉。

        线上实测 787 台设备共 1051 条 ``endedAt IS NULL``（单台最多 70 条）。旧实现只结算
        最新那条，更旧的永远不结算 —— 而每次写这批实体都要把它们全捞出来，是这条写路径
        唯一只增不减的成本。这里复现脏数据并确认一次写入就修好。
        """
        service, factory = build(tmp)
        base = datetime(2026, 11, 22, 12, 0, 0)
        with factory() as session:
            for offset in (0, 10, 20):
                session.add(
                    AgentContextTimeline(
                        entity_id="light.a",
                        domain="light",
                        area_id="",
                        area_name="",
                        old_state="off",
                        new_state="on",
                        changed_at=base + timedelta(seconds=offset),
                        trigger_source="EXTERNAL_DEVICE",
                        actor="",
                        context="{}",
                        peer_snapshot="{}",
                    )
                )
            session.commit()

        service._write_many_sync([row("light.a", "on", "off", base + timedelta(seconds=60))])
        with factory() as session:
            rows = list(session.execute(select(AgentContextTimeline).order_by(AgentContextTimeline.changed_at)).scalars())
        open_rows = [item for item in rows if item.ended_at is None]
        check("脏数据被修好：只剩一条未结束", len(open_rows) == 1, str(len(open_rows)))
        check("未结束的是刚写的那条", open_rows[0].new_state == "off", str(open_rows[0].new_state))
        check("链式结算：第一条结束于 10s", rows[0].ended_at == base + timedelta(seconds=10), str(rows[0].ended_at))
        check("链式结算：第二条结束于 20s", rows[1].ended_at == base + timedelta(seconds=20), str(rows[1].ended_at))
        check("链式结算：第三条结束于 60s", rows[2].ended_at == base + timedelta(seconds=60), str(rows[2].ended_at))
        check("时长按相邻两条之差结算", rows[0].duration_seconds == 10 and rows[1].duration_seconds == 10, "时长错误")


    def test_out_of_order_event_does_not_go_negative(tmp: Path) -> None:
        """乱序事件不产生「结束早于开始」的负区间（库里实测 8 行）。"""
        service, factory = build(tmp)
        base = datetime(2026, 11, 22, 12, 30, 0)
        service._write_many_sync([row("light.a", "off", "on", base)])
        service._write_many_sync([row("light.a", "on", "off", base - timedelta(seconds=30))])
        with factory() as session:
            rows = list(session.execute(select(AgentContextTimeline).order_by(AgentContextTimeline.changed_at)).scalars())
        check(
            "乱序不产生 endedAt < changedAt",
            all(item.ended_at is None or item.ended_at >= item.changed_at for item in rows),
            str(rows[0].ended_at),
        )
        check("乱序时时长不为负", all(item.duration_seconds is None or item.duration_seconds >= 0 for item in rows), "")


    def test_last_on_since_uses_open_rows(tmp: Path) -> None:
        """``last_on_since`` 的主路径只读未结束行，已关闭的设备才回退扫历史。"""
        service, _factory = build(tmp)
        base = datetime(2026, 11, 22, 13, 0, 0)
        service._write_many_sync(
            [
                row("light.a", "off", "on", base),
                row("light.a", "on", "off", base + timedelta(minutes=5)),
                row("light.a", "off", "on", base + timedelta(minutes=10)),
                row("light.b", "off", "on", base + timedelta(minutes=20)),
                row("light.b", "on", "off", base + timedelta(minutes=30)),
            ]
        )
        result = asyncio.run(service.last_on_since(["light.a", "light.b", "light.never"]))
        check("开启中的设备取未结束行", result.get("light.a") == base + timedelta(minutes=10), str(result.get("light.a")))
        check(
            "已关闭的设备回退历史（最后一次开启）",
            result.get("light.b") == base + timedelta(minutes=20),
            str(result.get("light.b")),
        )
        check("从没开启过的设备不返回", "light.never" not in result, str(result.get("light.never")))


    def test_numeric_jump() -> None:
        check("0 → 3000 视为突变", _numeric_jump("0", "3000"))
        check("100 → 102 视为抖动", not _numeric_jump("100", "102"))
        check("100 → 150 超过 10% 视为突变", _numeric_jump("100", "150"))
        check("跨零视为突变", _numeric_jump("-5", "5"))
        check("非数值不算突变", not _numeric_jump("on", "off"))


    def test_throttle_keeps_jumps(tmp: Path) -> None:
        service, _factory = build(tmp)
        first = {"entity_id": "sensor.power", "old_state": "100", "new_state": "102"}
        check("首次记录不被节流", not service._should_skip_numeric(dict(first)))
        jitter = {"entity_id": "sensor.power", "old_state": "102", "new_state": "103"}
        check("小幅抖动被节流", service._should_skip_numeric(dict(jitter)))
        jump = {"entity_id": "sensor.power", "old_state": "0", "new_state": "3000"}
        check("真实突变不被节流", not service._should_skip_numeric(dict(jump)))
        clock = {"entity_id": "sensor.time", "old_state": "10:00", "new_state": "10:01"}
        check("纯时间刻度永远丢弃", service._should_skip_numeric(dict(clock)))


    def test_context_is_slimmed(tmp: Path) -> None:
        """context 只保留归因字段：HA 的逐事件唯一 `id` 不落库。

        实测 227 万行里 context 平均 72 字节、去重后仍是 227 万条 —— 几乎全是那个从没被
        读过的 ULID。写入侧收敛后新行只存 user_id / parent_id（都为空时就是 {}）。
        """
        from homeos.backend.api.modules.agent.memory.timeline import _slim_context

        check("context 只留 id 时收敛为空", _slim_context({"id": "01ABC", "parent_id": None, "user_id": None}) == {})
        check(
            "归因字段保留",
            _slim_context({"id": "01ABC", "parent_id": "p1", "user_id": "u1"}) == {"user_id": "u1", "parent_id": "p1"},
        )
        check("非 dict 收敛为空", _slim_context(None) == {})
        check("空串归因字段被丢弃", _slim_context({"user_id": "", "parent_id": ""}) == {})


    def test_area_failure_is_counted(tmp: Path) -> None:
        service, _factory = build(tmp)

        class BrokenEnrichment:
            is_ready = False

            def enrich_entity_sync(self, entity):
                raise RuntimeError("index not loaded")

        class Store:
            def get(self, _entity_id):
                return {"entity_id": "light.c"}

        service._enrichment = BrokenEnrichment()
        service._state_store = Store()
        area = service._area_of("light.c", {})
        check("归因失败返回空", area == ("", ""), str(area))
        check("归因失败被计数（否则整列空掉也没人知道）", service._area_warn_count == 1, str(service._area_warn_count))


    def main() -> int:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            test_batch_closes_previous_row(base / "a")
            test_batch_keeps_entities_independent(base / "b")
            test_stale_open_rows_are_healed(base / "f")
            test_out_of_order_event_does_not_go_negative(base / "g")
            test_last_on_since_uses_open_rows(base / "h")
            test_numeric_jump()
            test_throttle_keeps_jumps(base / "c")
            test_context_is_slimmed(base / "e")
            test_area_failure_is_counted(base / "d")
        report("设备时序")
        return 0
    main()


def _timezone_consistency() -> None:
    """时区口径与「过程数据」口径自检。

    三处都曾经写死或被漏掉，且都是**静默**错误（不报错、只是数据不对）：

    1. 推送时间戳写死 ``Asia/Shanghai`` —— 非东八区部署的推送正文时间与通知中心 /
       事件日志 / 报表全部对不上；
    2. MoviePilot 入库时间戳对带偏移的输入直接 ``replace(tzinfo=None)`` ——
       ``+08:00`` 的记录被当成 UTC，通知晚 8 小时、清理边界偏移；
    3. ``event_log_stats_hourly.bucketUtc`` 默认空串，而清理用字符串比较 ——
       空串恒小于任何 cutoff，第一轮就把历史行整批删掉。
    """


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.backup.scope import EXCLUDED_DB_TABLES
    from homeos.backend.api.modules.media.service import _parse_time
    from homeos.backend.api.platform.runtime import home_time as push_time


    def test_push_timezone_provider() -> None:
        push_time.configure_default_timezone_provider(lambda: "America/New_York")
        ny = push_time.format_push_timestamp("2026-01-01T00:00:00+00:00")
        check("推送时间跟随注入的家庭时区", ny == "2025-12-31 19:00:00", ny)

        # 显式 timezone 参数优先于 provider
        explicit = push_time.format_push_timestamp("2026-01-01T00:00:00+00:00", timezone="Asia/Tokyo")
        check("显式 timezone 优先", explicit == "2026-01-01 09:00:00", explicit)

        # provider 抛错 / 返回非法值：回落兜底，不能崩
        def boom():
            raise RuntimeError("config unavailable")

        push_time.configure_default_timezone_provider(boom)
        fallback = push_time.format_push_timestamp("2026-01-01T00:00:00+00:00")
        check("provider 抛错时回落到兜底时区", fallback == "2026-01-01 08:00:00", fallback)

        push_time.configure_default_timezone_provider(lambda: "Not/AZone")
        check("非法时区名回落兜底", push_time.format_push_timestamp("2026-01-01T00:00:00+00:00") == "2026-01-01 08:00:00")

        push_time.configure_default_timezone_provider(None)
        check("取消注入后回落兜底", push_time.format_push_timestamp("2026-01-01T00:00:00+00:00") == "2026-01-01 08:00:00")


    def test_moviepilot_time_keeps_offset() -> None:
        shifted = _parse_time("2026-01-01T10:00:00+08:00")
        check("+08:00 换算成 UTC（不再当成本地时刻）", str(shifted) == "2026-01-01 02:00:00", str(shifted))
        zulu = _parse_time("2026-01-01T10:00:00Z")
        check("Z 结尾按 UTC", str(zulu) == "2026-01-01 10:00:00", str(zulu))
        naive = _parse_time("2026-01-01T10:00:00")
        check("无时区按 UTC 解释", str(naive) == "2026-01-01 10:00:00", str(naive))


    def test_process_data_backup_scope() -> None:
        """小时能耗与日用水都是「观测历史」，与 daily/monthly 同一判据。"""
        check("能耗小时行不进备份", "energy_usage_hourly" in EXCLUDED_DB_TABLES)
        check("日用水不进备份", "water_usage_daily" in EXCLUDED_DB_TABLES)
        check("日/月能耗仍不进备份", "energy_usage_daily" in EXCLUDED_DB_TABLES and "energy_usage_monthly" in EXCLUDED_DB_TABLES)


    def main() -> int:
        test_push_timezone_provider()
        test_moviepilot_time_keeps_offset()
        test_process_data_backup_scope()
        report("时区与过程数据口径")
        return 0
    main()


def main() -> int:
    _timeline()
    _timezone_consistency()
    report("时间与时间线")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
