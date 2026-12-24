#!/usr/bin/env python3
"""event_log、global_log、log_database 的业务自检（合并模块）。

由 3 个原 *_selftest.py 合并而来：event_log, global_log, log_database。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _event_log() -> None:


    import tempfile
    from datetime import UTC, datetime, timedelta
    from pathlib import Path
    from typing import Any

    from sqlalchemy import create_engine, func, select
    from sqlalchemy.orm import sessionmaker

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.energy.event_log_service import EventLogService
    from homeos.backend.api.modules.logs import event_log as event_log_module
    from homeos.backend.api.modules.logs import event_log_report as report_module
    from homeos.backend.api.platform.database import models  # noqa: F401  # pyright: ignore[reportUnusedImport]
    from homeos.backend.api.platform.database.models import EventLog
    from homeos.backend.api.schema_assembly import create_all_schemas

    # 时间点必须**相对当前时刻**算：查询窗口上限是保留天数（默认 7 天），写死某一天会让这条自检在几天后无声变成「窗口内 0 条」—— 2026-11-18 的常量就是这样在 11-26 起持续失败（产品代码没问题，是夹具过期）。
    _AT_BASE = datetime.now(UTC).replace(minute=2, second=38, microsecond=72132)
    AT_A = _AT_BASE - timedelta(hours=2)
    AT_B = AT_A + timedelta(seconds=1)


    class FakeDatabase:
        def __init__(self, factory: Any) -> None:
            self.session_factory = factory


    def build_factory(tmp: Path) -> Any:
        tmp.mkdir(parents=True, exist_ok=True)
        engine = create_engine(
            f"sqlite+pysqlite:///{tmp / 'events.db'}",
            connect_args={"check_same_thread": False},
        )
        create_all_schemas(engine)
        return sessionmaker(bind=engine)


    def build_service(tmp: Path) -> tuple[EventLogService, Any]:
        factory = build_factory(tmp)
        service = EventLogService(FakeDatabase(factory))
        return service, factory


    def test_constructor_matches_lifespan() -> None:
        with tempfile.TemporaryDirectory() as raw:
            factory = build_factory(Path(raw))
            constructed = EventLogService(
                FakeDatabase(factory),
                # 与 lifespan 传的是同一种「零参数回调」：这里直接给可调用对象即可。
                energy_primary_entities=set,
                energy_bindings=lambda: {"primary": "", "scope": "total", "day": "", "month": ""},
                energy_circuit_entities=set,
            )
        check("按 lifespan 的关键字构造 EventLogService", constructed is not None)
        check(
            "分回路提供方被接受并落地",
            constructed._resolve_energy_circuit_entities() == set(),
        )


    def event(entity: str, old: str, new: str, at: datetime | None = AT_A) -> dict[str, Any]:
        """一条状态变化：``last_changed`` 固定，模拟「同一批被反复投递」。"""
        return {
            "entity_id": entity,
            "old_state": {"entity_id": entity, "state": old, "last_changed": at},
            "new_state": {"entity_id": entity, "state": new, "last_changed": at},
        }


    def count_rows(factory: Any) -> int:
        with factory() as session:
            return int(session.execute(select(func.count()).select_from(EventLog)).scalar_one())


    def test_energy_failure_does_not_duplicate(tmp: Path) -> None:
        """核心回归：能耗副作用抛错时，事件日志不能被重复写。"""
        service, factory = build_service(tmp / "a")

        def boom(_batch: list[dict[str, Any]]) -> None:
            raise KeyError("created_at")  # 与 11-18 事故同一形态

        # 绕过「内部已隔离」的那层，直接打最外层的兜底：模拟「将来有人把 energy 的 try 挪走」。
        service._apply_energy_side_effects = boom  # type: ignore[method-assign]

        batch = [
            {
                "entity_id": "select.a",
                "old_state": {},
                "new_state": {},
                "state_diff": "unavailable→自学习",
                "created_at": AT_A,
            }
        ]
        service._write_batch(batch, service._clear_epoch)
        after_first = count_rows(factory)
        check("能耗抛错后显示行仍落库", after_first == 1, f"实际 {after_first} 行")

        for _ in range(5):
            service._write_batch(batch, service._clear_epoch)
        after_retries = count_rows(factory)
        check(
            "重试不会叠加显示行（跨批次同一事件只留 1 行）",
            after_retries == 1,
            f"实际 {after_retries} 行",
        )


    def test_stats_rollup(tmp: Path) -> None:
        """小时汇总：只统计真正落库的行，且清空时一并清掉。

        报表读汇总表而不是原始行（P14）。这里钉住两条容易出错的语义：

        1. 跨批次重放被唯一索引挡掉后，汇总**不能**跟着翻倍（否则只是把「原始表爆表」
           换成「汇总虚高」）；
        2. 清空事件日志必须同时清空汇总，否则报表继续显示已删除的旧数据。
        """
        service, factory = build_service(tmp / "rollup")
        row = {
            "entity_id": "light.a",
            "old_state": {"state": "off"},
            "new_state": {"state": "on"},
            "state_diff": "off→on",
            "created_at": AT_A,
        }
        service._write_batch([row], service._clear_epoch)
        stats = service.get_stats(24 * 30)
        check("汇总统计到 1 条", stats["total"] == 1, str(stats["total"]))

        # 重放 3 次：唯一索引挡住原始行，汇总也不应变大
        for _ in range(3):
            service._write_batch([row], service._clear_epoch)
        stats = service.get_stats(24 * 30)
        check("重放不放大汇总", stats["total"] == 1, str(stats["total"]))
        check("按域名分组也正确", stats["byDomain"] == {"light": 1}, str(stats["byDomain"]))

        # 清空：原始行与汇总都要归零
        service.clear_all_records()
        stats = service.get_stats(24 * 30)
        check("清空后汇总归零", stats["total"] == 0, str(stats["total"]))
        check("清空后原始行归零", count_rows(factory) == 0)


    def test_stats_and_compare_share_rollup(tmp: Path) -> None:
        """``/events/stats`` 与 ``/reports/compare?metric=events`` 读同一张汇总表。

        「现在」必须钉死：周口径的当前周期从本周一 00:00 起算，若用真实时间，周一凌晨跑
        自检会有 3 条事件落到上周，断言偶尔失败（周一 00:05 就会跑出 4 vs 1）。
        钉死到周三 12:00 UTC，四条事件（间隔 1 小时）全部落在本周内。
        """
        service, _factory = build_service(tmp / "compare")
        frozen = datetime(2026, 11, 18, 12, 0, tzinfo=UTC)
        originals = (event_log_module._report_now, report_module._report_now)
        event_log_module._report_now = lambda _ops: frozen
        report_module._report_now = lambda _ops: frozen
        try:
            batch = [
                {
                    "entity_id": "light.c",
                    "old_state": {"state": "off"},
                    "new_state": {"state": "on"},
                    "state_diff": f"off→on{i}",
                    "created_at": frozen.replace(tzinfo=None) - timedelta(hours=i),
                }
                for i in range(4)
            ]
            service._write_batch(batch, service._clear_epoch)
            stats = service.get_stats(24 * 30)
            report = service.report_compare({"metric": "events", "granularity": "week"})
        finally:
            event_log_module._report_now, report_module._report_now = originals
        series_total = sum(point["value"] for point in report["series"]["current"])
        check("统计与报表同源", stats["total"] == series_total == 4, f"{stats['total']} vs {series_total}")
        check("报表按实体给出对比行", any(row["key"] == "light.c" for row in report["byEntity"]), str(report["byEntity"]))


    def test_full_tier_stores_only_changed_attrs() -> None:
        """``tier=full`` 只存「变化了的受控属性」，不存整份 attributes（P41）。"""
        from homeos.backend.api.modules.logs.event_log_tier import serialize_event_log_states

        event = {
            "entity_id": "light.ke_wei",
            "old_state": {"state": "off", "attributes": {"brightness": 0, "effect_list": ["a", "b"]}},
            "new_state": {"state": "on", "attributes": {"brightness": 180, "effect_list": ["a", "b"]}},
        }
        _old, new = serialize_event_log_states(event, "full")
        check("保留变化后的属性值", new["attributes"] == {"brightness": 180}, str(new["attributes"]))
        check("不存未变化的属性", "effect_list" not in new["attributes"])
        check(
            "不随 attributes 数量增长（未变化字段一律不带）",
            set(new["attributes"]) == {"brightness"},
            str(new["attributes"]),
        )


    def test_internal_isolation(tmp: Path) -> None:
        """energy 内部已全量隔离：真实 aggregate 抛错也不冒泡。"""
        service, factory = build_service(tmp / "b")
        original = service._merge_energy_totals

        def boom(_batch: list[dict[str, Any]]) -> None:
            raise KeyError("created_at")

        service._merge_energy_totals = boom  # type: ignore[method-assign]
        try:
            # 直接调用：不应抛异常
            service._apply_energy_side_effects(
                [
                    {
                        "entity_id": "sensor.ele",
                        "old_state": {"state": "1"},
                        "new_state": {"state": "2"},
                        "created_at": AT_A,
                    }
                ]
            )
            check("energy 内部异常不冒泡", True)
        finally:
            service._merge_energy_totals = original  # type: ignore[method-assign]
        check("内部隔离不写事件日志", count_rows(factory) == 0)


    def test_batch_dedup(tmp: Path) -> None:
        """同一批里重复条目只写一条（防止上游重复投递等比例放大表体积）。"""
        service, factory = build_service(tmp / "c")
        row = {
            "entity_id": "switch.x",
            "old_state": {"state": "off"},
            "new_state": {"state": "unavailable"},
            "state_diff": "off→unavailable",
            "created_at": AT_A,
        }
        service._write_batch([row] * 50, service._clear_epoch)
        rows = count_rows(factory)
        check("批内重复折叠为 1 条", rows == 1, f"实际 {rows} 行")

        # 同实体同变化但不同时刻 = 真实的不同事件，不能折叠。（同一条 ``row`` 已在上一批写过，库级唯一索引会忽略它 —— 所以新增的是 1 行。）
        later_row = dict(row, created_at=AT_B)
        service._write_batch([row, later_row], service._clear_epoch)
        check("不同时刻不算重复", count_rows(factory) == 2, f"实际 {count_rows(factory)} 行")


    def test_clear_epoch(tmp: Path) -> None:
        """清空世代生效：过时批次不得写回（保持原有语义）。"""
        service, factory = build_service(tmp / "d")
        row = {
            "entity_id": "light.a",
            "old_state": {"state": "off"},
            "new_state": {"state": "on"},
            "state_diff": "off→on",
            "created_at": AT_A,
        }
        stale_epoch = service._clear_epoch
        service._clear_epoch += 1
        service._write_batch([row], stale_epoch)
        check("过时批次被丢弃", count_rows(factory) == 0)


    def test_retention_wiring() -> None:
        """保留策略的「键 / 表 / 时间列」必须三处对齐。

        ``_delete_batched`` 按时间列删行：写错列名（例如给时序表用默认的 ``createdAt``）
        不会报错，只会每轮静默删 0 行 —— 表一直涨，面板却显示「已清理」。
        """
        from homeos.backend.api.modules.backup.retention.service import _RETENTION_MODELS
        from homeos.backend.api.platform.database.retention import (
            DEFAULT_RETENTION,
            RETENTION_TABLE_KEYS,
            RETENTION_TABLE_LABELS,
        )

        check(
            "保留键与清理表一一对应",
            set(_RETENTION_MODELS) == set(RETENTION_TABLE_KEYS),
            f"{sorted(_RETENTION_MODELS)} vs {sorted(RETENTION_TABLE_KEYS)}",
        )
        for key, (model, table, time_col) in _RETENTION_MODELS.items():
            columns = set(model.__table__.c.keys())
            check(f"{table} 的时间列 {time_col} 存在", time_col in columns, str(sorted(columns)[:6]))
            check(f"{table} 表名一致", model.__tablename__ == table, model.__tablename__)
            check(f"{key} 有中文标签", bool(RETENTION_TABLE_LABELS.get(key)))
            check(f"{key} 有默认天数", key in DEFAULT_RETENTION)
        # 时序表必须用 changedAt：这是它与其它三张表唯一的形状差异，最容易写错。
        check(
            "设备时序用 changedAt",
            _RETENTION_MODELS["deviceTimeline"][2] == "changedAt",
            _RETENTION_MODELS["deviceTimeline"][2],
        )


    def main() -> int:
        test_constructor_matches_lifespan()
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            test_energy_failure_does_not_duplicate(base)
            test_internal_isolation(base)
            test_batch_dedup(base)
            test_stats_rollup(base)
            test_stats_and_compare_share_rollup(base)
            test_full_tier_stores_only_changed_attrs()
            test_clear_epoch(base)
            test_retention_wiring()
        report("事件日志")
        return 0
    main()


def _global_log() -> None:
    """全局日志存储的读路径 / 延迟写入 / 裁剪自检（上游）。

    覆盖的是真正改动的那几处行为，而不是把实现抄一遍：

    - ``event_page`` 的 ``total`` / ``offset`` / ``categories`` / ``related`` 谓词；
    - ``_newest_events`` 的**尾块反向读**：跨越 64 KB 块边界时行不能断、顺序必须是新→旧，
      同一条事件不能在「文件 + 待写队列」里出现两次；
    - ``append_deferred`` 在队列满时计数丢弃、``clear`` 之后旧代际事件被丢弃；
    - ``_prune_if_needed`` 超限时砍到 3/4（而不是贴着上限反复重写）；
    - ``storage_status.droppedEvents`` 合并延迟队列的丢弃数。

    反向验证（写完后手工做一次）：把 ``_scan_events`` 换回「全量读 + 内存过滤」，
    第 2 组断言里的块边界用例仍然能过 —— 所以这里额外断言「超过一块的读取顺序」，
    它才是尾块实现的特征。
    """


    import asyncio
    import json
    import tempfile
    from datetime import timedelta
    from pathlib import Path
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.logs.global_log import GlobalLogStore, _utc_now


    def _store(tmp: Path, **kwargs: Any) -> GlobalLogStore:
        return GlobalLogStore(tmp, **kwargs)


    def test_event_page(tmp: Path) -> None:
        store = _store(tmp)
        for index in range(5):
            store.append("info", "系统后台", "测试", f"事件{index}", context={"requestId": f"r{index}"})
        store.append("error", "系统后台", "故障", "错误事件", context={"correlationId": "c1"})
        store.flush(2)

        items, total, categories = store.event_page(limit=2, offset=0)
        check("页大小受 limit 约束", len(items) == 2, str(len(items)))
        check("总数是过滤后的命中数", total == 6, str(total))
        check("最新在前", items[0]["message"] == "错误事件", str(items[0]["message"]))
        check("分类清单去重排序", categories == ["故障", "测试"], str(categories))

        items, total, _ = store.event_page(limit=2, offset=1)
        check("offset 跳过锚点", items[0]["message"] == "事件4", str(items[0]["message"]))
        check("offset 不影响总数", total == 6, str(total))

        items, total, _ = store.event_page(limit=10, related=lambda e: (e.get("context") or {}).get("requestId") == "r2")
        check("related 谓词只留命中项", total == 1 and items[0]["message"] == "事件2", str(total))

        items, total, _ = store.event_page(limit=10, level="error")
        check("level 过滤", total == 1 and items[0]["message"] == "错误事件", str(total))

        items, total, _ = store.event_page(limit=10, search="故障")
        check("search 命中分类", total == 1, str(total))

        # 列表接口与页接口共用同一扫描：条数必须一致。
        check("list_events 与 event_page 一致", len(store.list_events(limit=10)) == 6)
        check("list_events 截断", len(store.list_events(limit=3)) == 3)
        store.close(2)


    def test_tail_scan(tmp: Path) -> None:
        store = _store(tmp, max_bytes=8 * 1024 * 1024)
        # 单条 ~400 字节：600 条 ≈ 240 KB，必然跨多个 64 KB 块。
        for index in range(600):
            store.append("info", "系统后台", "块边界", f"块{index:03d}-" + "x" * 300)
        store.flush(5)
        check("测试数据跨越多个 64KB 块", store.path.stat().st_size > 200 * 1024, str(store.path.stat().st_size))

        items, total, _ = store.event_page(limit=5000)
        check("跨块读取条数完整", total == 600, str(total))
        check("跨块读取无重复 id", len({item["id"] for item in items}) == 600, str(len(items)))
        check("跨块顺序为新→旧", items[0]["message"].startswith("块599") and items[-1]["message"].startswith("块000"))
        # 半行拼接的判据：任何一条被截断都会解析失败，最终表现为条数变少。
        check("块边界没有丢行", all(item["message"].endswith("x" * 10) for item in items[:50]))
        store.close(2)


    def test_deferred(tmp: Path) -> None:
        store = _store(tmp)
        # 没有进入 deferred_writes 作用域时，延迟写入应该是安全的空操作（不能抛异常）。
        store.append_deferred("info", "系统后台", "测试", "队列未启动")
        check("未启动时延迟写入静默丢弃", store.event_page(limit=10)[1] == 0)

        async def run() -> None:
            async with store.deferred_writes():
                store.append_deferred("info", "系统后台", "测试", "延迟一条", context={"requestId": "rd"})
                store.append("info", "系统后台", "测试", "同步一条")
            # 退出作用域时队列必须已经排空（join），不需要额外 sleep。
            items, total, _ = store.event_page(limit=10)
            check("延迟写入在退出时已落盘", total == 2, str(total))
            check("延迟事件保留请求上下文", any((i.get("context") or {}).get("requestId") == "rd" for i in items))
            # correlationId 只在 correlate=True 时补，且取自事件自身 id。
            store.append("error", "系统后台", "故障", "关联", correlate=True)
            store.flush(2)
            event = store.list_events(limit=1)[0]
            check("correlate 写入 correlationId", event["context"]["correlationId"] == event["id"])

            # 队列满：容量 200，塞 205 条，至少 5 条被计数丢弃。
            async with store.deferred_writes():
                for index in range(205):
                    store.append_deferred("info", "系统后台", "容量", f"塞{index}")
            status = store.storage_status()
            check("队列满时计数丢弃", status["droppedEvents"] >= 5, str(status["droppedEvents"]))

        asyncio.run(run())
        store.close(2)


    def test_clear_generation(tmp: Path) -> None:
        store = _store(tmp)

        async def run() -> None:
            async with store.deferred_writes():
                store.append_deferred("info", "系统后台", "测试", "清空前入队")
                # 队列里的事件还没被消费就清空：代际 +1，这条必须被丢弃。
                store.clear()
            items, total, _ = store.event_page(limit=10)
            check("清空后旧代际事件不复活", total == 0, f"{total} / {[i['message'] for i in items]}")

        asyncio.run(run())
        store.close(2)


    def test_prune_low_water(tmp: Path) -> None:
        """超限时一次砍到 3/4，而不是贴着上限反复重写。

        分两段断言，因为「文件偏偏在两次 flush 之间长大」是合法行为：
        - 端到端：持续写入后文件不得超过上限（操作上的硬约束）；
        - low-water：把一份**已知超限**的文件直接交给裁剪，结果必须落到 3/4 以下。
          这一段用 `_write_events` 造文件、绕开写线程，否则「裁剪发生在哪一次 flush」
          取决于线程调度 —— 断言会随机失败（实测 58072 字节这种「合法但未裁剪」的形态）。
        """
        from homeos.backend.api.modules.logs.global_log import _encode_event

        store = _store(tmp, max_bytes=65536)
        for index in range(400):
            store.append("info", "系统后台", "裁剪", f"裁{index:03d}-" + "y" * 300)
        store.flush(5)
        size = store.path.stat().st_size
        check("持续写入后不超过容量上限", size <= 65536, str(size))
        check("裁剪后仍有事件可读", store.event_page(limit=1)[1] > 0)
        check("裁剪没有制造坏行", store.event_page(limit=5000)[1] == len(store.list_events(limit=5000)))
        store.close(2)

        # 直接制造一份超限文件，再显式裁剪。
        oversized_dir = tmp / "low-water"
        oversized = _store(oversized_dir, max_bytes=65536)
        # 时间戳必须相对「现在」：`_prune_if_needed` 会先按保留期（默认 7 天）淘汰过期事件，写死日期会让这条自检在几天后必然失败（裁剪后文件为空），与实现无关。
        now = _utc_now()
        events = [
            {
                "id": f"prune-{index}",
                "timestamp": (now - timedelta(seconds=400 - index)).isoformat(),
                "level": "info",
                "source": "系统后台",
                "category": "裁剪",
                "message": f"裁{index:03d}-" + "z" * 300,
                "repeatCount": 1,
            }
            for index in range(400)
        ]
        oversized._write_events(_encode_event(event) for event in events)
        check("夹具确实超限", oversized.path.stat().st_size > 65536, str(oversized.path.stat().st_size))
        oversized._last_pruned_at = None
        oversized._prune_if_needed()
        pruned = oversized.path.stat().st_size
        check("裁剪砍到 3/4 以下", pruned <= 65536 * 3 // 4, str(pruned))
        check("裁剪保留了最新事件", any(item["message"].startswith("裁399") for item in oversized.list_events(limit=5)))
        oversized.close(2)


    def test_storage_status_keys(tmp: Path) -> None:
        store = _store(tmp)
        status = store.storage_status()
        for key in ("healthy", "retentionDays", "maxBytes", "writeFailures", "pendingEvents", "droppedEvents", "lastError"):
            check(f"storage_status 含 {key}", key in status)
        store.close(2)


    def test_mask_event() -> None:
        from homeos.backend.api.modules.logs.global_log import _encode_event, _mask_event

        stored = {
            "message": "打开 /api/v1/backups/jobs/AbCdEf123 失败",
            "details": "/var/lib/backup-work/" + "a" * 32,
            "context": {"path": "/api/v1/backups/jobs/Zz9"},
        }
        masked = _mask_event(stored)
        check("读路径遮盖检查单", "[inspection]" in masked["message"] and "AbCdEf123" not in masked["message"])
        check("读路径遮盖备份工作目录", "a" * 32 not in masked["details"])
        check("读路径遮盖上下文", "Zz9" not in str(masked["context"]))
        check("遮盖返回副本", stored["message"].endswith("AbCdEf123 失败"))
        # 编码口径：一行一条，结尾带换行。
        encoded = _encode_event({"a": 1})
        check("encode 是一行 JSONL", encoded.endswith(b"\n") and json.loads(encoded) == {"a": 1})


    def test_mask_search_consistency(tmp: Path) -> None:
        """搜索命中的文本 = 显示出来的文本（票据被遮掉就不能靠搜索词再捞回来）。"""
        store = _store(tmp)
        store.append("warning", "系统后台", "测试", "检查单 /api/v1/backups/jobs/AbCdEf123 打不开")
        store.flush(2)
        # 原始票据不该能被搜索到。
        items, total, _ = store.event_page(limit=10, search="AbCdEf123")
        check("搜索不到被遮盖的票据", total == 0 and items == [], f"{total} / {items}")
        # 用来搜的「可见文本」必须能命中。
        items, total, _ = store.event_page(limit=10, search="检查单")
        check("可见文本可被搜索", total == 1, str(total))
        check("命中项已遮盖", "[inspection]" in items[0]["message"], items[0]["message"])
        store.close(2)


    def test_related_matching_tolerates_shapes() -> None:
        """关联匹配对 ``context`` 的形态必须宽容（isinstance 加固）。"""
        from homeos.backend.api.modules.logs.routers.global_logs import (
            _is_related,
            _matches_correlation,
            _matches_request_id,
        )

        # 旧记录：requestIds 是数组。
        legacy = {'id': 'e1', 'context': {'requestIds': ['r1', 'r2']}}
        check('数组形态 requestIds 可匹配', _matches_request_id(legacy, 'r2') is True)
        # 上游存法：逗号字符串。
        modern = {'id': 'e2', 'context': {'requestIds': 'r3,r4'}}
        check('逗号形态 requestIds 可匹配', _matches_request_id(modern, 'r4') is True)
        # context 不是 dict：返回 False，而不是抛 AttributeError。
        for bad in ({'id': 'e3', 'context': 'oops'}, {'id': 'e4', 'context': ['x']}, {'id': 'e5'}):
            check(f'非 dict context 不抛异常 {bad.get("id")}', _matches_request_id(bad, 'r1') is False)
            check(f'非 dict context 关联不抛异常 {bad.get("id")}', _matches_correlation(bad, 'c1') is False)
            check(f'非 dict context is_related 不抛异常 {bad.get("id")}', _is_related(bad, 'r1', 'c1') is False)
        check('关联编号命中', _is_related({'id': 'e6', 'context': {'correlationId': 'c9'}}, None, 'c9') is True)
        check('事件 id 命中关联', _is_related({'id': 'c9', 'context': {}}, None, 'c9') is True)


    def test_diagnosis_requires_abnormal_event(tmp: Path) -> None:
        """诊断摘要只接受异常事件：正常事件/缺失事件/不匹配 requestId 一律 404。"""
        from types import SimpleNamespace
        from typing import Any

        from fastapi import HTTPException

        from homeos.backend.api.modules.logs.routers.global_logs import get_log_diagnosis

        store = _store(tmp)
        store.append("error", "系统后台", "故障", "错误事件", context={"requestId": "r-err"})
        store.append("info", "系统后台", "测试", "正常事件", context={"requestId": "r-ok"})
        store.flush(2)
        items, _total, _ = store.event_page(limit=10)
        error_event = next(item for item in items if item["level"] == "error")
        info_event = next(item for item in items if item["level"] == "info")
        request: Any = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(global_log=store)))
        viewer: Any = None

        result = get_log_diagnosis(request, viewer, eventId=error_event["id"], requestId="r-err")
        check("异常事件可生成诊断摘要", result["eventId"] == error_event["id"] and bool(result["text"]), str(result))

        for label, kwargs in (
            ("正常事件", {"eventId": info_event["id"], "requestId": "r-ok"}),
            ("不存在事件", {"eventId": "missing-id", "requestId": None}),
            ("requestId 不匹配", {"eventId": error_event["id"], "requestId": "r-other"}),
        ):
            try:
                get_log_diagnosis(request, viewer, **kwargs)
            except HTTPException as exc:
                check(f"诊断摘要拒绝{label}（404）", exc.status_code == 404, str(exc.status_code))
            else:
                check(f"诊断摘要拒绝{label}（404）", False, "未抛出 HTTPException")
        store.close(2)


    def main() -> int:
        test_mask_event()
        test_related_matching_tolerates_shapes()
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            test_event_page(base / "page")
            test_tail_scan(base / "tail")
            test_deferred(base / "deferred")
            test_clear_generation(base / "clear")
            test_prune_low_water(base / "prune")
            test_storage_status_keys(base / "status")
            test_mask_search_consistency(base / "masksearch")
            test_diagnosis_requires_abnormal_event(base / "diagnosis")
        report("全局日志存储")
        return 0
    main()


def _log_database() -> None:


    import sqlite3
    import tempfile
    from pathlib import Path
    from types import SimpleNamespace

    from sqlalchemy import create_engine

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.backup.retention.service import DatabaseRetentionService
    from homeos.backend.api.modules.backup.scope import is_excluded
    from homeos.backend.api.platform.database import models  # noqa: F401  # 注册两个 metadata  # pyright: ignore[reportUnusedImport]
    from homeos.backend.api.platform.database.database import Base
    from homeos.backend.api.platform.database.log_base import (
        LOG_DB_NAME,
        LOG_TABLE_NAMES,
        LogBase,
    )
    from homeos.backend.api.platform.database.log_database import (
        log_database_path,
        move_legacy_rows,
        reset_log_database,
    )


    def test_tables_are_split() -> None:
        """日志表必须**只**在 LogBase 里；业务表不能混进来。"""
        main_tables = set(Base.metadata.tables)
        log_tables = set(LogBase.metadata.tables)
        check("日志表在 LogBase", log_tables == set(LOG_TABLE_NAMES), f"实际 {sorted(log_tables)}")
        check("日志表已从业务库移出", not (log_tables & main_tables), f"重叠 {sorted(log_tables & main_tables)}")
        check(
            "security_events / energy_usage_* 留在业务库",
            {"security_events", "energy_usage_hourly", "energy_usage_daily", "energy_usage_monthly"} <= main_tables,
        )


    def test_backup_excludes_log_db() -> None:
        """日志库（含 sidecar）不进数据文件收集；主库同样排除。"""
        for name in (LOG_DB_NAME, f"{LOG_DB_NAME}-wal", f"{LOG_DB_NAME}-shm", f"{LOG_DB_NAME}-journal"):
            check(f"备份排除 {name}", is_excluded(name))
        check("备份仍排除主库", is_excluded("homeos.db"))
        check("备份不误伤普通文件", not is_excluded("assets/logo.png"))


    #: 老库里的 ``event_logs`` 结构（用 SQL 直建，模拟「升级上来的库」，不依赖 ORM 表对象 —— 这张表已经不在 ``Base.metadata`` 里了）。
    _LEGACY_EVENT_LOGS_SQL = """
    CREATE TABLE event_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entityId VARCHAR(255) NOT NULL,
        domain VARCHAR(64) NOT NULL,
        oldState TEXT,
        newState TEXT,
        stateDiff VARCHAR(255),
        createdAt DATETIME NOT NULL
    )
    """


    def test_move_is_idempotent() -> None:
        """搬运：搬完主库为空、日志库有数据、再跑一次什么都不动。"""
        with tempfile.TemporaryDirectory() as raw:
            data = Path(raw)
            main = data / "homeos.db"
            connection = sqlite3.connect(main)
            connection.execute(_LEGACY_EVENT_LOGS_SQL)
            connection.executemany(
                "INSERT INTO event_logs (entityId, domain, oldState, newState, stateDiff, createdAt)"
                " VALUES (?, 'light', NULL, '{\"state\":\"on\"}', 'off→on', '2026-11-01 00:00:00')",
                [(f"light.selftest_{index}",) for index in range(7)],
            )
            connection.commit()
            connection.close()

            # 日志库：按 LogBase.metadata 建出与生产同形的表
            log_path = log_database_path(data)
            log_engine = create_engine(f"sqlite:///{log_path}")
            LogBase.metadata.create_all(log_engine)
            log_engine.dispose()

            first = move_legacy_rows(main, log_path, chunk_rows=3)
            check("首次搬运搬到了 7 行", first.get("event_logs") == 7, str(first))
            check(
                "主库表已清空",
                sqlite3.connect(main).execute("SELECT COUNT(*) FROM event_logs").fetchone()[0] == 0,
            )
            check(
                "日志库有 7 行",
                sqlite3.connect(log_path).execute("SELECT COUNT(*) FROM event_logs").fetchone()[0] == 7,
            )
            second = move_legacy_rows(main, log_path, chunk_rows=3)
            check("重跑不重复搬", second == {}, str(second))
            check(
                "重跑后仍是 7 行",
                sqlite3.connect(log_path).execute("SELECT COUNT(*) FROM event_logs").fetchone()[0] == 7,
            )


    def test_retention_picks_database_per_table() -> None:
        """保留清理按表归属选库：日志表 → 日志库，其余 → 业务库。"""
        main_factory = object()
        log_factory = object()
        service = DatabaseRetentionService(main_factory, app_config=None, log_session_factory=log_factory)
        for table in LOG_TABLE_NAMES:
            check(f"{table} 走日志库", service._factory_for(table) is log_factory)
        for table in ("security_events", "notifications"):
            check(f"{table} 走业务库", service._factory_for(table) is main_factory)
        fallback = DatabaseRetentionService(main_factory, app_config=None)
        check("未传日志库时回退业务库", fallback._factory_for("event_logs") is main_factory)


    def test_reset_removes_files() -> None:
        """整库还原后清空日志库：文件与 sidecar 都要删掉。"""
        with tempfile.TemporaryDirectory() as raw:
            data = Path(raw)
            for name in (LOG_DB_NAME, f"{LOG_DB_NAME}-wal", f"{LOG_DB_NAME}-shm"):
                (data / name).write_bytes(b"x")
            settings = SimpleNamespace(log_database_path=log_database_path(data))
            reset_log_database(settings)
            remaining = [
                name for name in (LOG_DB_NAME, f"{LOG_DB_NAME}-wal", f"{LOG_DB_NAME}-shm") if (data / name).exists()
            ]
            check("日志库文件与 sidecar 已删除", remaining == [], str(remaining))
            # 幂等：文件不存在时不抛错
            reset_log_database(settings)


    def main() -> int:
        test_tables_are_split()
        test_backup_excludes_log_db()
        test_move_is_idempotent()
        test_retention_picks_database_per_table()
        test_reset_removes_files()
        report("日志库")
        return 0
    main()


def main() -> int:
    _event_log()
    _global_log()
    _log_database()
    report("日志与事件")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
