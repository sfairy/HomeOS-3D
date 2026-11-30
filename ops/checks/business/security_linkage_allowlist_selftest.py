#!/usr/bin/env python3
"""安防联动服务白名单自检。

回归背景：安防面板的联动动作来自布局（3D 编辑器里可写任意 ``(domain, service)``），
执行时绕过 ``command_proxy``，既无服务白名单也无字段校验。一条 ``script.turn_on``
就能在布防瞬间执行任意脚本；``lock.unlock`` 可以开门。

这里钉住：可判别、目标态明确的状态动作放行；「内部可能含任意动作」的域一律拒绝；
未知域 / ``toggle`` 这类结果不确定的服务也拒绝（fail-closed）。
"""

from __future__ import annotations

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.security.linkage_allowlist import (
    linkage_service_allowed,
)


def test_allows_reversible_state_actions() -> None:
    for domain, service in (
        ("light", "turn_on"),
        ("light", "turn_off"),
        ("switch", "turn_off"),
        ("cover", "close_cover"),
        ("valve", "close_valve"),
        ("lock", "lock"),
        ("climate", "turn_off"),
        ("siren", "turn_on"),
    ):
        check(f"{domain}.{service} 放行", linkage_service_allowed(domain, service))


def test_denies_unauditable_domains() -> None:
    for domain in ("scene", "script", "shell_command", "python_script", "notify", "homeassistant"):
        check(f"{domain} 全域拒绝", not linkage_service_allowed(domain, "turn_on"))
    check('script.reload 拒绝', not linkage_service_allowed("script", "reload"))


def test_denies_state_ambiguous_and_unknown() -> None:
    check('lock.unlock 拒绝', not linkage_service_allowed("lock", "unlock"))
    check('lock.open 拒绝', not linkage_service_allowed("lock", "open"))
    check('light.toggle 拒绝', not linkage_service_allowed("light", "toggle"))
    check('未知域拒绝', not linkage_service_allowed("weird_domain", "turn_on"))
    check('未知服务拒绝', not linkage_service_allowed("light", "flash"))
    check('空值拒绝', not linkage_service_allowed("", "") and not linkage_service_allowed(None, None))
    check('大小写不敏感', linkage_service_allowed("LIGHT", "Turn_On"))


def main() -> int:
    test_allows_reversible_state_actions()
    test_denies_unauditable_domains()
    test_denies_state_ambiguous_and_unknown()
    report('安防联动白名单')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
