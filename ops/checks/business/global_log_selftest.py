#!/usr/bin/env python3
"""全局日志存储的读路径 / 延迟写入 / 裁剪自检（上游 0.9.5）。

覆盖的是 0.9.5 真正改动的那几处行为，而不是把实现抄一遍：

- ``event_page`` 的 ``total`` / ``offset`` / ``categories`` / ``related`` 谓词；
- ``_newest_events`` 的**尾块反向读**：跨越 64 KB 块边界时行不能断、顺序必须是新→旧，
  同一条事件不能在「文件 + 待写队列」里出现两次；
- ``append_deferred`` 在队列满时计数丢弃、``clear()`` 之后旧代际事件被丢弃；
- ``_prune_if_needed`` 超限时砍到 3/4（而不是贴着上限反复重写）；
- ``storage_status().droppedEvents`` 合并延迟队列的丢弃数。

反向验证（写完后手工做一次）：把 ``_scan_events`` 换回「全量读 + 内存过滤」，
第 2 组断言里的块边界用例仍然能过 —— 所以这里额外断言「超过一块的读取顺序」，
它才是尾块实现的特征。
"""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import tempfile

from _selftest_support import check, report

from homeos.backend.src.domains.logs.global_log import GlobalLogStore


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
    from homeos.backend.src.domains.logs.global_log import _encode_event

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
    events = [
        {
            "id": f"prune-{index}",
            "timestamp": "2026-12-04T18:00:00+00:00",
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
    from homeos.backend.src.domains.logs.global_log import _encode_event, _mask_event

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
    """关联匹配对 ``context`` 的形态必须宽容（0.9.5 的 isinstance 加固）。"""
    from homeos.backend.src.api.global_logs import _is_related, _matches_correlation, _matches_request_id

    # 旧记录：requestIds 是数组。
    legacy = {'id': 'e1', 'context': {'requestIds': ['r1', 'r2']}}
    check('数组形态 requestIds 可匹配', _matches_request_id(legacy, 'r2') is True)
    # 上游 0.9.5 的存法：逗号字符串。
    modern = {'id': 'e2', 'context': {'requestIds': 'r3,r4'}}
    check('逗号形态 requestIds 可匹配', _matches_request_id(modern, 'r4') is True)
    # context 不是 dict：返回 False，而不是抛 AttributeError。
    for bad in ({'id': 'e3', 'context': 'oops'}, {'id': 'e4', 'context': ['x']}, {'id': 'e5'}):
        check(f'非 dict context 不抛异常 {bad.get("id")}', _matches_request_id(bad, 'r1') is False)
        check(f'非 dict context 关联不抛异常 {bad.get("id")}', _matches_correlation(bad, 'c1') is False)
        check(f'非 dict context is_related 不抛异常 {bad.get("id")}', _is_related(bad, 'r1', 'c1') is False)
    check('关联编号命中', _is_related({'id': 'e6', 'context': {'correlationId': 'c9'}}, None, 'c9') is True)
    check('事件 id 命中关联', _is_related({'id': 'c9', 'context': {}}, None, 'c9') is True)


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
    report("全局日志存储")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
