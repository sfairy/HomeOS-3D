#!/usr/bin/env python3
"""「HA 离线时拦截哪些动作」的规则表自检。

判定只有**一处**实现：`domains/proxy/command_proxy_auth.py::is_dangerous_ha_control`
（fail-closed 兜底，离线队列的前置闸门）。前端不再另写一份规则表 —— 早期版本在
`domains/security/dangerous_control.py` 里有一份镜像，随 0.9.1 收敛到后端；
前端改为调 `POST /api/v1/system/security/control-check` 拿结论，避免「前端放行并排队、
后端补发时拒绝」这类双源分叉。

本文件把后端判定表逐条钉住；改动规则时先跑这里。

容易被混淆的另一张表是 `agent/tools/high_risk_denylist.py`（智能管家工具准入，额外拦
scene/script/automation 全域）。本自检刻意验证「它**不**属于这里」——否则会有人
以为漏拦而把这两套规则合并，反而放宽了管家侧。
"""

from __future__ import annotations

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.proxy.command_proxy_auth import is_dangerous_ha_control


def test_valve_and_lock() -> None:
    check("valve 任意服务都算高危", all(is_dangerous_ha_control("valve", s, "valve.gas_main") for s in ("open_valve", "close_valve", "set_position")))
    check("lock.unlock 高危", is_dangerous_ha_control("lock", "unlock", "lock.front"))
    check("lock.open 高危", is_dangerous_ha_control("lock", "open", "lock.front"))
    check("lock.lock 高危", is_dangerous_ha_control("lock", "lock", "lock.front"))
    # 查询类不算：门锁状态读取不应被离线拦截
    check("lock 查询类不算高危", not is_dangerous_ha_control("lock", "reload", "lock.front"))


def test_alarm_and_siren() -> None:
    check("alarm_ 前缀高危", is_dangerous_ha_control("alarm_control_panel", "alarm_disarm", "alarm_control_panel.home"))
    check("alarm_ 前缀（arm）高危", is_dangerous_ha_control("alarm_control_panel", "alarm_arm_away", "alarm_control_panel.home"))
    check("非 alarm_ 服务不算", not is_dangerous_ha_control("alarm_control_panel", "reload", "alarm_control_panel.home"))
    check("siren 启停高危", all(is_dangerous_ha_control("siren", s, "siren.alarm") for s in ("turn_on", "turn_off", "toggle")))


def test_disguised_valves() -> None:
    for entity in ("switch.gas_valve", "switch.water_main", "switch.gas_shut", "switch.water_shut"):
        check(f"{entity} 算高危", is_dangerous_ha_control("switch", "turn_on", entity))
    check("普通开关不算高危", not is_dangerous_ha_control("switch", "turn_on", "switch.den"))


def test_exhaust_fan() -> None:
    check("排气扇开启高危", is_dangerous_ha_control("fan", "turn_on", "fan.exhaust"))
    check("排气扇关闭不算", not is_dangerous_ha_control("fan", "turn_off", "fan.exhaust"))
    check("普通风扇不算", not is_dangerous_ha_control("fan", "turn_on", "fan.bedroom"))


def test_not_the_agent_denylist() -> None:
    """scene/script/automation 的拦截属于**管家工具准入**，不是这张表。

    这里明确验证它们在本函数里**不**算高危 —— 免得有人看到「脚本没被拦」
    就把两套规则合并，反而放宽管家侧的策略。
    """
    for domain in ("scene", "script", "automation"):
        check(f"{domain} 不在离线高危表里", not is_dangerous_ha_control(domain, "turn_on", f"{domain}.x"))


def test_case_insensitive() -> None:
    check("大小写不敏感", is_dangerous_ha_control("VALVE", "TURN_ON", "VALVE.GAS_MAIN"))
    check("空值安全", not is_dangerous_ha_control("", "", ""))


def main() -> int:
    test_valve_and_lock()
    test_alarm_and_siren()
    test_disguised_valves()
    test_exhaust_fan()
    test_not_the_agent_denylist()
    test_case_insensitive()
    report("HA 离线高危控制规则")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
