#!/usr/bin/env python3
"""实机验收探针：对着**正在运行**的 HomeOS 验手工验收项。

自检（``ops/checks/selftests``）跑的是进程内纯逻辑，覆盖不到「真进程 + 真库 + 真 HTTP」
这一段。本脚本补的就是那一段，只读或使用无害实体，不碰真实设备。

## 为什么不用浏览器

手工验收清单里真正值得机器验的三条都能在 API 层判死：

1. **通知统计时间序列**（P1）：直接读运行中服务所用的同一个 sqlite，用真实
   ``notifications`` 行过一遍解析器 —— 修复前 233 条全部解析失败、图表恒为 0 线。
2. **离线补发**：需要 HA 断连/重连，实机不可控；此项已由
   ``transport_selftest::test_replay_with_idempotency_key`` 覆盖（断言命令真的
   到达连接器），这里只做「服务是否在跑」的连通性前置。
3. **重复扫码支付**：需要支付沙箱与真实二维码；已由
   ``store_selftest``（原 ``store_money_flow_selftest``）覆盖状态机层。本脚本不重复。

## 用法

    # 服务已由 `bun run dev` 启动
    node ops/shared/py.mjs ops/checks/live/acceptance_probe.py
    node ops/shared/py.mjs ops/checks/live/acceptance_probe.py --api http://127.0.0.1:8801

未运行服务时**跳过**（退出 3，与门禁「环境不具备」的约定一致），不当失败。
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import urllib.error
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.api.modules.notifications.config_loader import (
    _parse_created_at,
    build_notification_time_series_in_zone,
)

#: 门禁约定：退出 3 = 环境不具备，本机跳过。
EXIT_SKIPPED = 3

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


def _probe(url: str, timeout: float = 3.0) -> tuple[int, str]:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as response:  # noqa: S310 - 仅本机 127.0.0.1
            return response.status, response.read(2000).decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        return error.code, error.read(2000).decode("utf-8", "replace")
    except (urllib.error.URLError, TimeoutError, OSError):
        return 0, ""


def test_service_is_up(api: str) -> None:
    """未登录访问受保护接口应得 401（而不是连不上）：证明服务在跑、鉴权在生效。"""
    status, body = _probe(f"{api}/api/v1/system/health")
    check("服务在运行（受保护接口可达）", status != 0, f"status={status}")
    check("健康检查需要鉴权（401）", status == 401, f"status={status}")
    check("401 信封是 Nest 形状", '"errorCode"' in body and '"traceId"' in body, body[:200])
    status, body = _probe(f"{api}/api/v1/setup/status")
    check("首装状态接口无需鉴权", status == 200, f"status={status}")
    check("首装状态已初始化", json.loads(body).get("initialized") is True, body[:200])


def _db_path() -> Path:
    return ROOT / "homeos" / "data" / "homeos.db"


def test_notification_stats_on_live_db() -> None:
    """用运行中服务的真实库验证「通知统计恒为 0」这条 P1 已修复。

    只读打开（``mode=ro``）+ WAL 字节码不会被改写；服务正在写也不影响一致性读。
    """
    db = _db_path()
    if not db.exists():
        print(f"  跳过：未找到 {db}")
        return
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        raw = [row[0] for row in conn.execute("SELECT createdAt FROM notifications LIMIT 500").fetchall()]
    finally:
        conn.close()
    if not raw:
        print("  跳过：库里还没有通知行（先触发一条通知再跑）")
        return

    print(f"  真实通知行：{len(raw)} 条；库里文本形状 = {raw[0]!r}")

    # 修复前的解析器：只认 ``T`` 分隔（ORM 给的是空格分隔）。
    def old_parser(text: object) -> datetime | None:
        value = str(text or "").strip()
        if len(value) < 19:
            return None
        try:
            return datetime.strptime(value[:19], "%Y-%m-%dT%H:%M:%S")
        except ValueError:
            return None

    old_ok = sum(1 for item in raw if old_parser(item) is not None)
    new_ok = sum(1 for item in raw if _parse_created_at(item) is not None)
    check("修复前：真实数据全部解析失败（这是图表恒为 0 的原因）", old_ok == 0, f"{old_ok}/{len(raw)}")
    check("修复后：真实数据全部解析成功", new_ok == len(raw), f"{new_ok}/{len(raw)}")

    # 端到端：同一批值喂给时间序列，必须非零。
    values = [datetime.fromisoformat(str(item)) for item in raw]
    now_ms = int(datetime.now(UTC).timestamp() * 1000)
    series = build_notification_time_series_in_zone(values, 72, "Asia/Shanghai", now_ms=now_ms)
    total = sum(item["count"] for item in series)
    check("时间序列非零", total > 0, str(series))
    check("计数与输入行数一致", total == len(values), f"{total} vs {len(values)}")
    check("每行都落在调用方给出的窗口桶内", len(series) > 0 and all(isinstance(item["ts"], int) for item in series))


def main() -> int:
    parser = argparse.ArgumentParser(description="实机验收探针（需先 `bun run dev`）")
    parser.add_argument("--api", default="http://127.0.0.1:8801", help="主应用 API 地址")
    args = parser.parse_args()

    status, _ = _probe(f"{args.api}/api/v1/setup/status")
    if status == 0:
        print(f"[acceptance] 服务未运行（{args.api} 不可达），本机跳过。")
        print("[acceptance] 启动方式：bun run dev（或 bun run dev:backend）")
        return EXIT_SKIPPED

    test_service_is_up(args.api)
    test_notification_stats_on_live_db()
    print(f"实机验收通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
