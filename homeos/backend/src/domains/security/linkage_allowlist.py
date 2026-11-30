"""安防联动的服务白名单。

## 为什么

安防面板的「布防 / 撤防 / 危险告警」联动动作直接来自布局（用户在 3D 编辑器里配的
``securityModes[].actions``），执行时**绕过** ``command_proxy``，因此没有服务白名单、
没有字段校验、没有幂等。一条 ``script.turn_on`` 或 ``lock.unlock`` 就能在布防瞬间
执行任意脚本或开门 —— 家庭模式侧早有同类拦截（``home_mode/validation.py``），
安防侧一直缺着。

这里给出一份「无人值守也能安全执行」的白名单：只有明确的设备状态动作放行。
``scene`` / ``script`` / ``automation`` / ``shell_command`` / ``notify`` 这类
「内部可能包含任意动作」的服务一律拒绝 —— 无法静态审计就不该自动执行。
"""

from __future__ import annotations

#: 按域放行的服务（并集：任一条命中即允许）。
#:
#: 只列「目标态明确、可逆、可后置校验」的动作。``toggle`` 刻意不在列：
#: 它的结果取决于执行瞬间的状态，无人值守时无法预测，也无法做三态校验。
ALLOWED_LINKAGE_SERVICES: dict[str, frozenset[str]] = {
    "light": frozenset({"turn_on", "turn_off"}),
    "switch": frozenset({"turn_on", "turn_off"}),
    "fan": frozenset({"turn_on", "turn_off"}),
    "cover": frozenset({"open_cover", "close_cover", "stop_cover"}),
    "valve": frozenset({"open_valve", "close_valve"}),
    "lock": frozenset({"lock"}),  # 只允许「上锁」：开门是人工动作
    "climate": frozenset({"turn_on", "turn_off", "set_hvac_mode"}),
    "media_player": frozenset({"turn_on", "turn_off"}),
    "humidifier": frozenset({"turn_on", "turn_off"}),
    "siren": frozenset({"turn_on", "turn_off"}),
    "input_boolean": frozenset({"turn_on", "turn_off"}),
    "automation": frozenset({"turn_on", "turn_off"}),  # 启停自动化，不是触发
}

#: 任何情况下都不允许联动执行的域（即使同名服务在别处合法）。
DENIED_LINKAGE_DOMAINS: frozenset[str] = frozenset(
    {
        "scene",
        "script",
        "shell_command",
        "python_script",
        "notify",
        "persistent_notification",
        "homeassistant",
    }
)


def linkage_service_allowed(domain: str, service: str) -> bool:
    """联动动作是否允许执行。未知域 / 未知服务一律拒绝（fail-closed）。"""
    domain_text = str(domain or "").strip().lower()
    service_text = str(service or "").strip().lower()
    if not domain_text or not service_text:
        return False
    if domain_text in DENIED_LINKAGE_DOMAINS:
        return False
    return service_text in ALLOWED_LINKAGE_SERVICES.get(domain_text, frozenset())


__all__ = ["ALLOWED_LINKAGE_SERVICES", "DENIED_LINKAGE_DOMAINS", "linkage_service_allowed"]
