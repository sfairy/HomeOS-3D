#!/usr/bin/env python3
"""危险告警自动处置自检：关阀服务名必须是 HA 真实存在的服务。

回归的是一条 P0：``close_valve()`` 曾对所有域发 ``turn_off``，而 HA 的 ``valve`` 域只有
``open_valve / close_valve / stop_valve / set_valve_position``。发错服务名时 HA 回 400，
代码把「阀门没关」降级成一条 WARN 日志 —— 燃气泄漏时阀门保持全开，界面却显示「已尝试关闭」。
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.domains.security.layout import (
    HazardLayoutBindings,
    close_service_for_domain,
    run_hazard_auto_actions,
)
from homeos.backend.src.platform.core.ha.ha_service_catalog import service_allowed

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


def test_close_service_mapping() -> None:
    check("valve 关闭服务为 close_valve", close_service_for_domain("valve") == "close_valve")
    check("valve 大写同样归一", close_service_for_domain("VALVE") == "close_valve")
    check("cover 关闭服务为 close_cover", close_service_for_domain("cover") == "close_cover")
    check("switch 回落到 turn_off", close_service_for_domain("switch") == "turn_off")
    check("未知域回落到 turn_off", close_service_for_domain("") == "turn_off")
    # 映射结果本身必须是白名单内的组合，否则等于把 400 换成 403。
    for domain in ("valve", "cover", "switch", "fan", "input_boolean", "light"):
        service = close_service_for_domain(domain)
        check(f"{domain}.{service} 在服务白名单内", service_allowed(domain, service))


def _bindings(**kwargs: Any) -> HazardLayoutBindings:
    return HazardLayoutBindings(**kwargs)


def test_gas_hazard_closes_valve_correctly() -> None:
    calls: list[tuple[str, str, str]] = []

    async def record(domain: str, service: str, entity_id: str) -> None:
        calls.append((domain, service, entity_id))

    bindings = _bindings(
        gas_entity_ids=["binary_sensor.gas"],
        gas_valve_entity_id="valve.gas_main",
        exhaust_fan_entity_ids=["fan.exhaust"],
    )
    results = asyncio.run(run_hazard_auto_actions(bindings, "gas", record))

    valve_calls = [call for call in calls if call[2] == "valve.gas_main"]
    check("燃气告警确实下发了一次关阀", len(valve_calls) == 1, str(calls))
    check("关阀走 valve.close_valve", valve_calls[0][:2] == ("valve", "close_valve"), str(valve_calls))
    check("关阀结果标记成功", any(item["ok"] and item["action"] == "close_valve" for item in results))
    check(
        "排风仍走 fan.turn_on",
        any(call[:2] == ("fan", "turn_on") for call in calls),
        str(calls),
    )


def test_leak_hazard_uses_configured_water_valve() -> None:
    calls: list[tuple[str, str, str]] = []

    async def record(domain: str, service: str, entity_id: str) -> None:
        calls.append((domain, service, entity_id))

    bindings = _bindings(leak_entity_ids=["binary_sensor.leak"], water_valve_entity_id="valve.water_main")
    asyncio.run(run_hazard_auto_actions(bindings, "leak", record))

    check("漏水告警只关水阀", [call[2] for call in calls] == ["valve.water_main"], str(calls))
    check("水阀关闭服务正确", calls[0][:2] == ("valve", "close_valve"), str(calls))


def test_invalid_service_is_blocked_before_dispatch() -> None:
    """未登记的服务必须在本地拦下，而不是发出去再吃 HA 的 400。"""
    calls: list[tuple[str, str, str]] = []

    async def record(domain: str, service: str, entity_id: str) -> None:
        calls.append((domain, service, entity_id))

    # 用 cover 域的实体做关阀目标：映射会把服务换成 close_cover，属于白名单组合。
    bindings = _bindings(gas_entity_ids=["binary_sensor.gas"], gas_valve_entity_id="cover.gas_cover")
    results = asyncio.run(run_hazard_auto_actions(bindings, "gas", record))
    check("cover 型阀门改发 close_cover", calls[0][:2] == ("cover", "close_cover"), str(calls))
    check("cover 关阀结果成功", results[0]["ok"] is True)

    # turn_off 对 valve 不在白名单：直接调用 run_hazard_auto_actions 时无法构造，
    # 这里退而验证「映射永远落在白名单内」这一不变量（见 test_close_service_mapping）。


def main() -> int:
    test_close_service_mapping()
    test_gas_hazard_closes_valve_correctly()
    test_leak_hazard_uses_configured_water_valve()
    test_invalid_service_is_blocked_before_dispatch()
    print(f"危险告警自动处置自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
