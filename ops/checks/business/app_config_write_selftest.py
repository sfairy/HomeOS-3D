#!/usr/bin/env python3
"""配置写入面的结构性不变量。

回归背景：``iaq`` 分区有默认值、有校验器、有真实消费者（环境监测），但漏在
``PUT /system/config`` 的顶层白名单里 —— 用户在设置页改空气质量阈值保存必然 400，
而提示只说「分区不支持」。这种漏配没有任何静态检查能发现，只能靠人肉比对。

这里把「每个默认分区都必须可写」变成一条断言，顺带确认写路径有并发锁
（``asyncio.to_thread`` 并发调用同步 ``update`` 时，没有锁会互相覆盖）。
"""

from __future__ import annotations

from _selftest_harness import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.api.system.config import _UPDATE_SECTIONS
from homeos.backend.src.domains.app_config.defaults import DEFAULT_APP_CONFIG
from homeos.backend.src.domains.app_config.service import AppConfigService


def test_every_default_section_is_writable() -> None:
    missing = sorted(section for section in DEFAULT_APP_CONFIG if section not in _UPDATE_SECTIONS)
    check("每个默认分区都在更新白名单里", missing == [], str(missing))
    check("iaq 可写（曾漏配导致保存 400）", "iaq" in _UPDATE_SECTIONS)


def test_write_path_has_lock() -> None:
    service = AppConfigService(lambda: None)
    lock = getattr(service, "_write_lock", None)
    check("写路径持锁", lock is not None and hasattr(lock, "__enter__"))
    # 可重入：update 内部会再进一次（_update_locked 里调用别的写辅助）
    with lock, lock:
        acquired = True
    check("写锁可重入", acquired)


def main() -> int:
    test_every_default_section_is_writable()
    test_write_path_has_lock()
    report("配置写入不变量")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
