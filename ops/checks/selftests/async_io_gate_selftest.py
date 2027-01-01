#!/usr/bin/env python3
"""后台异步 IO 门禁自检：确保扫描范围、跨模块同步助手与 offload 白名单不退化。"""

from __future__ import annotations

import ast
from pathlib import Path

from ops.checks.architecture import backend_async_io as gate
from ops.checks.selftests._selftest_harness import ROOT, check, report


def _scan(source: str) -> list[tuple[int, str, str]]:
    tree = ast.parse(source)
    sync_methods, sync_funcs = gate._collect_sync_io_helpers(tree)
    scanner = gate.AsyncIOScanner(Path("fixture.py"), sync_methods, sync_funcs)
    scanner.helper_aliases = gate._collect_sync_helper_aliases(tree)
    scanner.visit(tree)
    return scanner.findings


def test_scan_roots_cover_both_backends() -> None:
    roots = {path.relative_to(ROOT).as_posix() for path in gate.SCAN_ROOTS}
    check("扫描主后端整个 api 目录", "homeos/backend/api" in roots, str(roots))
    check("扫描商店后端整个 api 目录", "homeos-store/backend/api" in roots, str(roots))


def test_catches_sensitive_confirmation() -> None:
    findings = _scan(
        "async def handler(request, user):\n"
        "    require_sensitive_confirmation(request, user, 'pw')\n"
    )
    check("拦截 require_sensitive_confirmation 同步调用", any("require_sensitive_confirmation" in f[2] for f in findings), str(findings))


def test_catches_security_config_provider_get() -> None:
    findings = _scan(
        "async def handler(provider, security_config):\n"
        "    provider.get()\n"
        "    security_config.get()\n"
    )
    check("拦截 SecurityConfigProvider.get", len([f for f in findings if "SecurityConfigProvider.get" in f[2]]) >= 2, str(findings))


def test_catches_runtime_kv_and_argon2_helpers() -> None:
    findings = _scan(
        "from ....platform.database.runtime_kv import persist_runtime_kv as save_kv\n"
        "from ....platform.security.passwords import verify_password as check_pw\n"
        "async def handler(session_factory, hash_value):\n"
        "    save_kv(session_factory, 'k', 1)\n"
        "    persist_runtime_kv(session_factory, 'k2', 2)\n"
        "    load_runtime_kv(session_factory, 'k')\n"
        "    check_pw('raw', hash_value)\n"
        "    hash_password('raw')\n"
    )
    reasons = " | ".join(f[2] for f in findings)
    check("拦截别名导入的 persist_runtime_kv", "save_kv" in reasons, reasons)
    check("拦截直接调用的 persist_runtime_kv", "persist_runtime_kv" in reasons, reasons)
    check("拦截 load_runtime_kv", "load_runtime_kv" in reasons, reasons)
    check("拦截 Argon2 校验助手", "check_pw" in reasons, reasons)
    check("拦截 hash_password", "hash_password" in reasons, reasons)


def test_whitelists_explicit_offload() -> None:
    findings = _scan(
        "import asyncio\n"
        "async def handler(session_factory, provider):\n"
        "    await asyncio.to_thread(persist_runtime_kv, session_factory, 'k', 1)\n"
        "    await asyncio.to_thread(lambda: provider.get())\n"
        "    await run_db(verify_password, 'raw', 'hash')\n"
        "    await provider.get_async()\n"
    )
    check("显式 to_thread / run_db / await 异步-wrapper 不误报", findings == [], str(findings))


def main() -> int:
    test_scan_roots_cover_both_backends()
    test_catches_sensitive_confirmation()
    test_catches_security_config_provider_get()
    test_catches_runtime_kv_and_argon2_helpers()
    test_whitelists_explicit_offload()
    report("异步 IO 门禁")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
