#!/usr/bin/env python3

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

from _selftest_support import ROOT, check, report

# 商店后端的包根是 `homeos-store/backend`（其内部一律 `from ..security.xxx`），
# 与主应用的 `homeos.backend.src` 是两套独立包，因此单独加路径、单独导入。
_STORE_BACKEND = ROOT / "homeos-store" / "backend"
if str(_STORE_BACKEND) not in sys.path:
    sys.path.insert(0, str(_STORE_BACKEND))
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fastapi import Request
from src.security.setup_guard import SetupGuard, is_direct_local

TOKEN = "t" * 40


def make_request(
    *,
    peer: str = "127.0.0.1",
    host: str = "localhost",
    headers: dict[str, str] | None = None,
) -> Request:
    """构造一个只带必要字段的请求（守卫只读 client / headers）。"""
    raw_headers = [(b"host", host.encode())]
    for key, value in (headers or {}).items():
        raw_headers.append((key.lower().encode(), value.encode()))
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/store/v1/setup/admin",
            "query_string": b"",
            "headers": raw_headers,
            "client": (peer, 45678),
            "scheme": "http",
            "server": ("localhost", 8802),
        }
    )


def with_guard(**kwargs):
    """临时目录里的守卫（不碰真实 data_dir），使用固定 TOKEN。"""
    directory = tempfile.mkdtemp(prefix="homeos-setup-guard-")
    guard = SetupGuard(Path(directory), TOKEN, **kwargs)
    guard.ensure_token()
    return guard


def generated_guard():
    """临时目录里的守卫，**不预置密钥** —— 让 ``ensure_token`` 真的生成并落盘。

    上面 ``with_guard`` 传了 ``configured_token``，走的是 ``_configured`` 分支：
    直接采用、不写文件。要验证「残留文件清理」就必须用这个。
    """
    directory = tempfile.mkdtemp(prefix="homeos-setup-guard-generated-")
    guard = SetupGuard(Path(directory))
    guard.ensure_token()
    return guard


def test_loopback_is_not_a_credential() -> None:
    """默认配置下，本机直连也必须带密钥。"""
    guard = with_guard()
    request = make_request()
    check("回环直连被识别为 is_direct_local", is_direct_local(request) is True)
    check("默认不允许本机免密钥", guard.allow_local_setup is False)
    check("localAccess 为假（界面会要求填密钥）", guard.local_access(request) is False)
    check("无密钥的本机请求被拒绝", guard.has_setup_privilege(request) is False)
    check("带上正确密钥才放行", guard.has_setup_privilege(request, TOKEN) is True)
    check("X-Setup-Token 头同样有效", guard.has_setup_privilege(make_request(headers={"x-setup-token": TOKEN})) is True)
    check("错误的密钥被拒绝", guard.has_setup_privilege(request, "wrong-token") is False)


def test_explicit_opt_in_restores_local_convenience() -> None:
    guard = with_guard(allow_local_setup=True)
    request = make_request()
    check("显式开启后本机免密钥", guard.has_setup_privilege(request) is True)
    check("localAccess 同步为真", guard.local_access(request) is True)
    # 非回环对端即使在开关打开时也不能免密钥。
    remote = make_request(peer="203.0.113.7", host="shop.example.com")
    check("远程请求仍需密钥", guard.has_setup_privilege(remote) is False)
    check("远程请求 localAccess 为假", guard.local_access(remote) is False)


def test_forwarded_headers_disable_local_shortcut() -> None:
    """带转发头的请求即使对端是回环也不算「本机直连」。"""
    guard = with_guard(allow_local_setup=True)
    proxied = make_request(headers={"x-forwarded-for": "203.0.113.7"})
    check("带 X-Forwarded-For 不算本机直连", is_direct_local(proxied) is False)
    check("带转发头时不能免密钥", guard.has_setup_privilege(proxied) is False)


def test_non_loopback_host_header_is_not_local() -> None:
    request = make_request(host="shop.example.com", headers={})
    check("Host 不是回环时不算本机直连", is_direct_local(request) is False)


def test_discard_file_removes_generated_token() -> None:
    """已装好时清理残留引导密钥：文件必须真的消失。"""
    guard = generated_guard()
    check("引导密钥文件已生成", guard.path.is_file())
    guard.discard_file()
    check("残留引导密钥被删除", not guard.path.is_file(), str(guard.path))


def test_discard_file_keeps_foreign_token_file() -> None:
    """不是本商店生成的密钥文件必须保留（那是运维预置的）。"""
    guard = generated_guard()
    guard.path.write_text("foreign-token-not-ours\n", encoding="utf-8")
    guard.discard_file()
    check("外来引导密钥文件被保留", guard.path.is_file(), str(guard.path))


def test_discard_file_failure_is_logged_not_swallowed() -> None:
    """删除失败必须留痕 —— 残留的是一份明文一次性凭据。

    旧实现 ``except (OSError, UnicodeError): pass``，而同一件事在 ``consume()`` 里
    却会 WARNING：同一操作两种口径本身就是隐患。

    断言用 ``mock.patch`` 拦截 ``logger.warning`` 调用本身，而不是挂 handler 收日志：
    ``run_selftests.py`` 里有一句 ``logging.disable(logging.WARNING)``（业务日志属噪声），
    挂 handler 的写法在门禁里捕获为空 —— 那条断言会**空过**，单跑却通过，
    属于最坏的一种测试（本地绿、CI 也绿，但什么都没验）。
    """
    import os
    import stat
    from unittest import mock

    from src.security import setup_guard as setup_guard_module

    guard = generated_guard()
    parent = guard.path.parent
    # 去掉目录写权限 → unlink 抛 PermissionError（属于 OSError）。
    os.chmod(parent, stat.S_IRUSR | stat.S_IXUSR)
    try:
        with mock.patch.object(setup_guard_module.logger, "warning") as warn:
            raised = None
            try:
                guard.discard_file()
            except Exception as exc:  # 不该发生：清理失败不能让启动失败
                raised = exc
    finally:
        os.chmod(parent, stat.S_IRWXU)

    check("删除失败不抛异常（不能让启动失败）", raised is None, repr(raised))
    check("文件确实还在（fixture 有效）", guard.path.is_file(), str(guard.path))
    check("删除失败必须产生告警调用", warn.called, str(warn.call_args_list))
    messages = [str(call.args[0]) if call.args else "" for call in warn.call_args_list]
    # 收紧：必须是「未能清理」这条，而不是同一函数里「外来文件已保留」那条 ——
    # 否则 fixture 没真正触发 OSError 时，断言会靠另一条告警空过。
    check("走的是删除失败的告警", any("未能清理" in m for m in messages), str(messages))
    # 路径是格式化参数（模板里是 %s），必须看整个 args 而不是只渲染模板。
    check(
        "日志点名了文件路径",
        any(str(guard.path) in str(call.args) for call in warn.call_args_list),
        str(warn.call_args_list),
    )


def main() -> int:
    test_loopback_is_not_a_credential()
    test_explicit_opt_in_restores_local_convenience()
    test_forwarded_headers_disable_local_shortcut()
    test_non_loopback_host_header_is_not_local()
    test_discard_file_removes_generated_token()
    test_discard_file_keeps_foreign_token_file()
    test_discard_file_failure_is_logged_not_swallowed()
    report("商店初始化守卫")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
