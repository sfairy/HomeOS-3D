#!/usr/bin/env python3
"""业务规则自检的批量入口：一个解释器跑完 `ops/checks/selftests 下的 *_selftest.py`。

## 为什么合并

此前每条业务自检在门禁里都是一个独立步骤（清单见 ``MODULES``，数量以 ``--list`` 输出为准），每条都走一次
``node ops/shared/py.mjs <script>`` —— 也就是重新启动一个 Python、重新导入一遍
``homeos.backend``。这些自检共用同一套 ``_selftest_harness`` 骨架、彼此不依赖运行时
状态，为每条断言付一次解释器启动成本没有任何收益，只让门禁清单变长、日志变吵。

## 失败语义不变

- 任一模块抛错 = 整体退出 1（门禁仍是「全绿或失败」，不给部分通过）；
- 单条失败不会中断其余模块：跑完再看总账，避免「修好第一条才发现后面还有三条」；
- 失败模块的 stdout 与 traceback 原样打印，成功模块只留一行
  ``<自检名>：N 项``（名称取自各脚本自己的 ``report()``，不在这里另抄一份）。

单条调试用 `--module`，例如 ``bun run check:selftests -- --module environment_selftest`` ——
模块名就是 ``ops/checks/selftests/`` 下的文件名（不含 ``.py``）。

用法：
    node ops/shared/py.mjs ops/checks/run_selftests.py
    node ops/shared/py.mjs ops/checks/run_selftests.py --list
    node ops/shared/py.mjs ops/checks/run_selftests.py --module environment_selftest
"""

from __future__ import annotations

import argparse
import importlib
import io
import logging
import os
import sys
import time
import traceback
from contextlib import redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CHECKS_DIR = Path(__file__).resolve().parent
#: 自检脚本统一放在 `business/`：它们只跑业务断言，与门禁工具链分开。
BUSINESS_DIR = CHECKS_DIR / "selftests"
for entry in (str(BUSINESS_DIR), str(CHECKS_DIR), str(ROOT)):
    if entry not in sys.path:
        sys.path.insert(0, entry)

from ops.checks.selftests._selftest_harness import CHECKS, ensure_repo_on_path

ensure_repo_on_path()

#: 业务自检不走外网。宿主若带着 SOCKS ``ALL_PROXY``（本机翻墙常见），httpx 会在
#: 构造客户端时要求 socksio，通知 WebPush 自检就会在初始化阶段直接炸掉。
_PROXY_ENV_KEYS = (
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "SOCKS_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "socks_proxy",
)


def _drop_proxy_env() -> None:
    for key in _PROXY_ENV_KEYS:
        os.environ.pop(key, None)


_drop_proxy_env()

#: 顺序与原门禁清单一致（快而纯逻辑的在前），便于与历史日志对照。
MODULES: tuple[str, ...] = (
    "energy_selftest",
    "store_selftest",
    "backup_selftest",
    "device_selftest",
    "notification_selftest",
    "security_selftest",
    "safety_selftest",
    "agent_selftest",
    "alert_selftest",
    "entity_selftest",
    "ha_selftest",
    "home_mode_selftest",
    "interaction3d_selftest",
    "material_selftest",
    "time_selftest",
    "ui_selftest",
    "vacuum_selftest",
    "config_selftest",
    "logs_selftest",
    "environment_selftest",
    "scene_selftest",
    "media_selftest",
    "transport_selftest",
    "maintenance_selftest",
    "upstream_1931_selftest",
    "homeos_101_selftest",
    "schema_startup_selftest",
    "state_delta_cache_selftest",
    "async_io_gate_selftest",
)


def summarise(output: str, module_name: str) -> str:
    """从模块输出里取 ``report()`` 写的那一行，取不到就退回模块名。"""
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    for line in reversed(lines):
        if "自检通过" in line:
            return line
    return module_name


def run_one(module_name: str) -> tuple[bool, str, float]:
    """跑一个自检模块，返回 ``(是否通过, 展示文案, 耗时秒)``。"""
    started = time.monotonic()
    # 共享骨架里的 CHECKS 是模块级列表：不在这里清空，后一个自检的 report()会把前面的项数累加进来（同一个进程跑 19 条时尤其明显）。
    CHECKS.clear()
    buffer = io.StringIO()
    try:
        module = importlib.import_module(module_name)
        with redirect_stdout(buffer):
            exit_code = module.main()
        if exit_code not in (0, None):
            raise SystemExit(f"{module_name}.main() 返回 {exit_code}")
    except BaseException:  # 自检失败可能是 SystemExit / 断言 / 导入错误
        elapsed = time.monotonic() - started
        captured = buffer.getvalue().strip()
        if captured:
            print(captured)
        # traceback 打到 stdout，紧挨捕获输出和后面的 FAIL 行。
        # 若走 stderr，门禁并行采集时 stdout/stderr 块顺序不稳定，失败原因会被挤到省略段里。
        traceback.print_exc()
        return False, module_name, elapsed
    elapsed = time.monotonic() - started
    # 名称与项数都取模块自己 ``report()`` 写的那一行：部分自检自带 CHECKS 列表，在这里再数一遍只会数出 0。
    return True, summarise(buffer.getvalue(), module_name), elapsed


def main() -> int:
    parser = argparse.ArgumentParser(description="批量执行业务规则自检")
    parser.add_argument("--module", action="append", default=None, help="只跑指定模块（可重复）")
    parser.add_argument("--list", action="store_true", help="只打印模块清单")
    args = parser.parse_args()

    modules = tuple(args.module) if args.module else MODULES
    unknown = sorted(set(modules) - set(MODULES))
    if unknown:
        print(f"未知自检模块：{'、'.join(unknown)}", file=sys.stderr)
        return 2

    # 注册一致性：新写的 `*_selftest.py` 漏登记 MODULES 就等于「写了但门禁不跑」。这正是「新增自检没生效」的静默缺口，必须在跑之前挡住（--module 单跑时也提示）。
    on_disk = {path.stem for path in BUSINESS_DIR.glob("*_selftest.py")}
    unregistered = sorted(on_disk - set(MODULES))
    if unregistered:
        print(
            f"有 {len(unregistered)} 个自检文件未登记到 MODULES：{'、'.join(unregistered)}",
            file=sys.stderr,
        )
        return 2

    if args.list:
        for name in modules:
            print(name)
        return 0

    # 自检会刻意触发失败路径，业务日志（LOG / WARN）属于噪声：只保留异常回溯。
    logging.disable(logging.WARNING)
    started = time.monotonic()
    failures: list[str] = []
    for name in modules:
        passed, detail, elapsed = run_one(name)
        if passed:
            print(f"  PASS {detail}  {elapsed:.2f}s")
        else:
            failures.append(name)
            print(f"  FAIL {detail}  {elapsed:.2f}s")

    total = time.monotonic() - started
    print(f"\n业务规则自检：{len(modules) - len(failures)}/{len(modules)} 通过（{total:.1f}s）")
    if failures:
        print(f"  失败：{'、'.join(failures)}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
