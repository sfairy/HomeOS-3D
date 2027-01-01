#!/usr/bin/env python3
"""后台事件循环同步 IO 门禁（批次 B1 第 5 条）。

扫描 `homeos/backend/api` 与 `homeos-store/backend/api` 的 `async def` 函数体，
禁止在事件循环线程直接出现以下同步 IO 调用：

- `session_factory` / `_session_factory()`（同步 SQLite 会话）
- `get_config` / `save_config`（同步读取/写回 UI 配置）
- `read_text` / `write_text` / `read_bytes` / `write_bytes`、内建 `open()`
- 同步 `requests.*`、`httpx.Client(...)`、`sqlite3.connect(...)`
- 跨模块同步助手：`require_sensitive_confirmation`、`verify_password` / `hash_password` /
  `verify_password_or_dummy` / `needs_rehash`（Argon2id）、`load_runtime_kv` /
  `persist_runtime_kv` / `delete_runtime_kv` / `prune_runtime_kv`、`SecurityConfigProvider.get`
  等平台同步模块调用

投递到线程池的调用（`run_db(...)` / `asyncio.to_thread(...)` / `to_thread(...)` /
`run_in_executor(...)` / `_run_local(...)`）内部的 `lambda` 不扫描，因为它们在 worker 线程执行。
嵌套的同步函数定义（`def helper(): ...`）也不扫描，其函数体只在被调用时执行。
白名单：显式投递到线程池（含 lambda / 函数引用参数）的调用不算事件循环阻塞。

退出码 0 表示无残留；1 表示发现违规并打印文件:行号:函数名:调用。
"""

from __future__ import annotations

import ast
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SCAN_ROOTS = (
    REPO_ROOT / "homeos" / "backend" / "api",
    REPO_ROOT / "homeos-store" / "backend" / "api",
)

SYNC_ATTR_CALLS = frozenset(
    {
        "get_config",
        "save_config",
        "read_text",
        "write_text",
        "read_bytes",
        "write_bytes",
    }
)
SYNC_ROOT_MODULES = frozenset({"requests", "sqlite3"})
#: 平台同步助手（Argon2 / runtime_kv / 高敏确认 / 安防配置）：即使经 from-import 别名调用也必须拦截。
SYNC_HELPER_CALLS = frozenset(
    {
        "require_sensitive_confirmation",
        "verify_password",
        "hash_password",
        "verify_password_or_dummy",
        "needs_rehash",
        "load_runtime_kv",
        "persist_runtime_kv",
        "delete_runtime_kv",
        "prune_runtime_kv",
    }
)
#: 这些模块下的同步函数即使没有直接命中上面的名单，也按「跨文件同步 IO 助手」识别。
SYNC_HELPER_MODULE_HINTS = (
    "platform.database.runtime_kv",
)
OFFLOAD_NAMES = frozenset({"run_db", "to_thread", "_run_local"})
OFFLOAD_ATTRS = frozenset({"to_thread", "run_in_executor", "_run_local"})


def _root_name(node: ast.AST) -> str | None:
    while isinstance(node, (ast.Attribute, ast.Call, ast.Subscript)):
        if isinstance(node, ast.Call):
            node = node.func
            continue
        node = node.value
    return node.id if isinstance(node, ast.Name) else None


def _dotted_name(node: ast.AST) -> str:
    parts: list[str] = []
    current: ast.AST = node
    while isinstance(current, ast.Attribute):
        parts.append(current.attr)
        current = current.value
    if isinstance(current, ast.Name):
        parts.append(current.id)
        return ".".join(reversed(parts))
    return ""


def _collect_sync_helper_aliases(tree: ast.Module) -> set[str]:
    """把跨模块同步助手导入到本文件的别名收集起来（from x import persist_runtime_kv as p）。"""
    aliases: set[str] = set(SYNC_HELPER_CALLS)
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            module = node.module or ""
            in_hint = any(hint in module for hint in SYNC_HELPER_MODULE_HINTS)
            for alias in node.names:
                imported = alias.name
                local = alias.asname or imported
                if imported in SYNC_HELPER_CALLS or (in_hint and imported != "__all__"):
                    aliases.add(local)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                if any(hint in alias.name for hint in SYNC_HELPER_MODULE_HINTS):
                    aliases.add(alias.asname or alias.name.split(".")[0])
    return aliases


def _is_config_provider_get(call: ast.Call) -> bool:
    """识别 ``SecurityConfigProvider.get()`` 这类跨文件同步读取方法调用。"""
    func = call.func
    if not isinstance(func, ast.Attribute) or func.attr != "get":
        return False
    owner = _dotted_name(func.value).lower()
    last = owner.rsplit(".", 1)[-1]
    return last in {
        "provider",
        "config_provider",
        "_config_provider",
        "security_config",
        "_security_config",
    } or last.endswith(("config_provider", "security_config"))


def _is_offload_runner(call: ast.Call) -> bool:
    func = call.func
    if isinstance(func, ast.Name) and func.id in OFFLOAD_NAMES:
        return True
    if isinstance(func, ast.Attribute) and func.attr in OFFLOAD_ATTRS:
        root = _root_name(func.value)
        if root in {"asyncio", "anyio", "loop"} or func.attr == "run_in_executor":
            return True
    return False


def _match_sync_call(call: ast.Call) -> str | None:
    func = call.func
    if isinstance(func, ast.Name):
        if func.id == "open":
            return "open()"
        if func.id in {"session_factory", "_session_factory"}:
            return f"{func.id}()"
        if func.id in SYNC_HELPER_CALLS:
            return f"{func.id}()（跨模块同步助手，未 offload）"
        return None
    if not isinstance(func, ast.Attribute):
        return None
    attr = func.attr
    if attr in {"session_factory", "_session_factory"}:
        return f"{attr}()"
    if attr in SYNC_ATTR_CALLS:
        return f"{attr}()"
    if attr in SYNC_HELPER_CALLS:
        return f".{attr}()（跨模块同步助手，未 offload）"
    if _is_config_provider_get(call):
        return "SecurityConfigProvider.get()（同步读取配置，未 offload）"
    if attr == "open":
        return "open()"
    root = _root_name(func.value)
    if root == "requests":
        return f"requests.{attr}()"
    if root == "sqlite3" and attr == "connect":
        return "sqlite3.connect()"
    if root == "httpx" and attr == "Client":
        return "httpx.Client()"
    return None


class _DirectIOScanner(ast.NodeVisitor):
    """判断一个同步函数（非 async def）函数体内是否直接含同步 IO 调用。"""

    def __init__(self) -> None:
        self.found = False
        self.deferred_lambda_depth = 0

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        return

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        return

    def visit_Lambda(self, node: ast.Lambda) -> None:
        if self.deferred_lambda_depth > 0:
            return
        self.generic_visit(node)

    def visit_Call(self, node: ast.Call) -> None:
        if _match_sync_call(node) is not None:
            self.found = True
            return
        if _is_offload_runner(node):
            self.deferred_lambda_depth += 1
            for arg in node.args:
                self.visit(arg)
            for keyword in node.keywords:
                self.visit(keyword.value)
            self.deferred_lambda_depth -= 1
            return
        self.generic_visit(node)


class _CallRefScanner(ast.NodeVisitor):
    """收集同步函数体内指向同文件方法/函数的调用名，用于标记传递性同步 IO 助手。"""

    def __init__(self, class_name: str | None) -> None:
        self.class_name = class_name
        self.methods: set[str] = set()
        self.functions: set[str] = set()

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        return

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        return

    def visit_Call(self, node: ast.Call) -> None:
        func = node.func
        if isinstance(func, ast.Name):
            self.functions.add(func.id)
        elif (
            isinstance(func, ast.Attribute)
            and self.class_name is not None
            and isinstance(func.value, ast.Name)
            and func.value.id == "self"
        ):
            self.methods.add(func.attr)
        self.generic_visit(node)


def _collect_sync_io_helpers(tree: ast.Module) -> tuple[dict[str, set[str]], set[str]]:
    """找出同文件内「直接或传递调用同步 IO」的同步方法与模块函数。"""
    entries: list[tuple[str, str | None, ast.FunctionDef]] = []
    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            for item in node.body:
                if isinstance(item, ast.FunctionDef):
                    entries.append(("method", node.name, item))
        elif isinstance(node, ast.FunctionDef):
            entries.append(("func", None, node))

    marked_methods: dict[str, set[str]] = {}
    marked_funcs: set[str] = set()
    changed = True
    while changed:
        changed = False
        for kind, class_name, fn in entries:
            already_marked = (
                fn.name in marked_methods.get(class_name or "", set())
                if kind == "method"
                else fn.name in marked_funcs
            )
            if already_marked:
                continue
            direct = _DirectIOScanner()
            for stmt in fn.body:
                direct.visit(stmt)
            has_io = direct.found
            if not has_io:
                refs = _CallRefScanner(class_name)
                for stmt in fn.body:
                    refs.visit(stmt)
                if class_name is not None and any(m in marked_methods.get(class_name, set()) for m in refs.methods):
                    has_io = True
                if any(fn_name in marked_funcs for fn_name in refs.functions):
                    has_io = True
            if has_io:
                changed = True
                if kind == "method":
                    marked_methods.setdefault(class_name or "", set()).add(fn.name)
                else:
                    marked_funcs.add(fn.name)
    return marked_methods, marked_funcs


class AsyncIOScanner(ast.NodeVisitor):
    def __init__(
        self,
        path: Path,
        sync_io_methods: dict[str, set[str]] | None = None,
        sync_io_funcs: set[str] | None = None,
    ) -> None:
        self.path = path
        self.fn_stack: list[str] = []
        self.class_stack: list[str] = []
        self.async_depth = 0
        # >0 表示当前位于 offload runner 的参数表达式内：其中的 lambda 会在 worker 线程执行
        self.deferred_lambda_depth = 0
        # 直接位于 await 后的调用是异步/线程化包装（如 `await self.get_config()`），不算同步 IO
        self.awaited_call_ids: set[int] = set()
        self.sync_io_methods = sync_io_methods or {}
        self.sync_io_funcs = sync_io_funcs or set()
        self.helper_aliases: set[str] = set(SYNC_HELPER_CALLS)
        self.findings: list[tuple[int, str, str]] = []

    def _qualname(self) -> str:
        parts = [*self.class_stack, *self.fn_stack]
        return ".".join(parts) if parts else "<module>"

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        self.class_stack.append(node.name)
        self.generic_visit(node)
        self.class_stack.pop()

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        # async def 内部嵌套的同步 def：函数体不在事件循环上直接执行，跳过；
        # 但默认值表达式属于外层求值，仍保留检查（不扫描 body）。
        if self.async_depth > 0:
            for decorator in node.decorator_list:
                self.visit(decorator)
            for default in node.args.defaults:
                self.visit(default)
            return
        self.fn_stack.append(node.name)
        self.generic_visit(node)
        self.fn_stack.pop()

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        self.fn_stack.append(node.name)
        self.async_depth += 1
        for stmt in node.body:
            self.visit(stmt)
        self.async_depth -= 1
        self.fn_stack.pop()

    def visit_Lambda(self, node: ast.Lambda) -> None:
        if self.deferred_lambda_depth > 0:
            return
        self.generic_visit(node)

    def visit_Await(self, node: ast.Await) -> None:
        if isinstance(node.value, ast.Call):
            self.awaited_call_ids.add(id(node.value))
        self.generic_visit(node)

    def visit_Call(self, node: ast.Call) -> None:
        if self.async_depth > 0 and id(node) not in self.awaited_call_ids:
            reason = _match_sync_call(node)
            if reason is None:
                func = node.func
                current_class = self.class_stack[-1] if self.class_stack else ""
                if (
                    isinstance(func, ast.Attribute)
                    and isinstance(func.value, ast.Name)
                    and func.value.id == "self"
                    and func.attr in self.sync_io_methods.get(current_class, set())
                ):
                    reason = f"self.{func.attr}()（同步 IO 助手，未 offload）"
                elif isinstance(func, ast.Name) and (
                    func.id in self.sync_io_funcs or func.id in self.helper_aliases
                ):
                    reason = f"{func.id}()（同步 IO 助手，未 offload）"
            if reason is not None:
                self.findings.append((node.lineno, self._qualname(), reason))
        if _is_offload_runner(node):
            self.deferred_lambda_depth += 1
            self.visit(node.func)
            for arg in node.args:
                self.visit(arg)
            for keyword in node.keywords:
                self.visit(keyword.value)
            self.deferred_lambda_depth -= 1
            return
        self.generic_visit(node)


def main() -> int:
    total_files = 0
    total_async = 0
    failures: list[str] = []
    for root in SCAN_ROOTS:
        if not root.exists():
            continue
        for path in sorted(root.rglob("*.py")):
            if "__pycache__" in path.parts:
                continue
            total_files += 1
            source = path.read_text(encoding="utf-8")
            try:
                tree = ast.parse(source, filename=str(path))
            except SyntaxError as error:
                rel = path.relative_to(REPO_ROOT).as_posix()
                failures.append(f"{rel}:{error.lineno or 0}:<syntax>: syntax error")
                continue
            total_async += sum(
                1 for node in ast.walk(tree) if isinstance(node, ast.AsyncFunctionDef)
            )
            sync_methods, sync_funcs = _collect_sync_io_helpers(tree)
            scanner = AsyncIOScanner(path, sync_methods, sync_funcs)
            scanner.helper_aliases = _collect_sync_helper_aliases(tree)
            scanner.visit(tree)
            for lineno, qualname, reason in scanner.findings:
                rel = path.relative_to(REPO_ROOT).as_posix()
                failures.append(f"{rel}:{lineno}:{qualname}: {reason}")
    if failures:
        print(f"backend-async-io 检查失败：发现 {len(failures)} 处事件循环同步 IO 调用", file=sys.stderr)
        for item in failures:
            print(f"  - {item}", file=sys.stderr)
        return 1
    print(
        f"backend-async-io 检查通过：扫描 {total_files} 个文件 / {total_async} 个 async def，"
        "无直接 session_factory/get_config/read_text/open/requests/httpx.Client/sqlite3.connect 残留。"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
