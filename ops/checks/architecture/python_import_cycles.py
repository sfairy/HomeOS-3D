#!/usr/bin/env python3
"""Python 运行期导入图扫描：输出模块级/包级 SCC 与分层违规（AST 精确解析）。

- 只统计运行期导入：``if TYPE_CHECKING:`` 分支下的导入不计入；
- 包含函数内延迟导入（运行期仍会发生的真实依赖）；
- 自动补全包初始化器隐式边（导入 ``a.b.c`` 会先执行 ``a/__init__.py``、``a/b/__init__.py``）；
- 解析相对导入（含跨多级 ``...``）与 ``src.`` / ``homeos.backend.src.`` 绝对形式；
- 输出 JSON 供 ``import-cycles.mjs`` 汇总，本脚本自身不决定门禁阈值，只如实报告图结构。
"""
from __future__ import annotations

import ast
import json
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any


def _norm_abs(module: str) -> str:
    """去掉项目根前缀，统一成 ``a/b/c`` 形态。"""
    parts = [p for p in module.split(".") if p]
    if parts and parts[0] == "src":
        parts = parts[1:]
    elif len(parts) >= 3 and parts[0] == "homeos" and parts[1] == "backend" and parts[2] == "src":
        parts = parts[3:]
    return "/".join(parts)


def _extract_imports(path: Path) -> tuple[list[ast.Import | ast.ImportFrom], str | None]:
    try:
        tree = ast.parse(path.read_text(encoding="utf-8"))
    except SyntaxError as error:
        return [], f"{path}: {error}"
    found: list[ast.Import | ast.ImportFrom] = []

    def is_type_checking(test: ast.expr) -> bool:
        return (isinstance(test, ast.Name) and test.id == "TYPE_CHECKING") or (
            isinstance(test, ast.Attribute) and test.attr == "TYPE_CHECKING"
        )

    def walk(node: ast.AST, in_type_checking: bool = False) -> None:
        if isinstance(node, ast.If):
            tc = in_type_checking or is_type_checking(node.test)
            for child in node.body:
                walk(child, tc)
            for child in node.orelse:
                walk(child, in_type_checking)
            return
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            if not in_type_checking:
                found.append(node)
            return
        for child in ast.iter_child_nodes(node):
            walk(child, in_type_checking)

    walk(tree)
    return found, None


def _collect(src: Path) -> dict[str, Any]:
    files: dict[str, Path] = {}
    for path in sorted(src.rglob("*.py")):
        if "__pycache__" in path.parts:
            continue
        rel = path.relative_to(src).as_posix()
        files[rel[:-3]] = path  # 去掉 .py；包初始化器保留为 pkg/__init__

    # module id -> file key；包 ``pkg`` 映射到 ``pkg/__init__``
    id_to_file: dict[str, str] = {}
    for key in files:
        id_to_file[key] = key
        if key.endswith("/__init__"):
            id_to_file[key[: -len("/__init__")]] = key
    module_ids = sorted(files)

    edges: dict[str, set[str]] = {key: set() for key in files}
    raw_import_targets: dict[str, set[str]] = {key: set() for key in files}
    errors: list[str] = []

    def add_module_edge(file_key: str, target_id: str) -> None:
        actual = id_to_file.get(target_id)
        if actual is None or actual == file_key:
            return
        # ``from . import x`` 里的 ``.`` 解析成当前包本身：包初始化器在进入子模块前
        # 已经执行过，这不是一条「子模块依赖父包 __init__」的依赖边，否则所有
        # 「__init__ 重导出子模块、子模块再写 from . import 兄弟」都会形成假环。
        # 真正的重导出依赖由 ``__init__ -> 子模块`` 这一方向表达。
        if (file_key.startswith(actual.rsplit("/", 1)[0] + "/") and target_id.endswith("/__init__")) or (
            target_id.endswith("/__init__") and file_key.startswith(target_id[: -len("/__init__")] + "/")
        ):
            return
        edges[file_key].add(actual)

    for key, path in files.items():
        package_parts = key.split("/")[:-1]
        nodes, err = _extract_imports(path)
        if err:
            errors.append(err)
            continue
        for node in nodes:
            if isinstance(node, ast.Import):
                for alias in node.names:
                    full = _norm_abs(alias.name)
                    if not full:
                        continue
                    raw_import_targets[key].add(full)
                    # ``import a.b.c`` 也允许 alias 指向任意前缀包
                    parts = full.split("/")
                    add_module_edge(key, "/".join(parts))
                    for i in range(1, len(parts)):
                        add_module_edge(key, "/".join(parts[:i]))
                continue
            # ImportFrom
            if node.level:
                up = node.level - 1
                if up > len(package_parts):
                    errors.append(f"{path}: 相对导入越界（level={node.level}）")
                    continue
                base_parts = package_parts[: len(package_parts) - up] if up else list(package_parts)
                mod_parts = node.module.split(".") if node.module else []
                base = "/".join(base_parts + mod_parts)
            else:
                base = _norm_abs(node.module or "")
            if not base:
                continue
            raw_import_targets[key].add(base)
            add_module_edge(key, base)
            for alias in node.names:
                if alias.name == "*":
                    continue
                child = f"{base}/{alias.name}" if base else alias.name
                raw_import_targets[key].add(child)
                add_module_edge(key, child)

    return {
        "root": str(src),
        "files": files,
        "ids": module_ids,
        "idToFile": id_to_file,
        "edges": {k: sorted(v) for k, v in edges.items()},
        "rawTargets": {k: sorted(v) for k, v in raw_import_targets.items()},
        "errors": errors,
    }


def _scc(nodes: list[str], edges: dict[str, set[str]]) -> list[list[str]]:
    index = 0
    stack: list[str] = []
    on_stack: set[str] = set()
    indices: dict[str, int] = {}
    low: dict[str, int] = {}
    components: list[list[str]] = []
    sys.setrecursionlimit(max(10000, len(nodes) * 4 + 100))

    def strong(v: str) -> None:
        nonlocal index
        indices[v] = low[v] = index
        index += 1
        stack.append(v)
        on_stack.add(v)
        for w in sorted(edges.get(v, ())):
            if w not in indices:
                strong(w)
                low[v] = min(low[v], low[w])
            elif w in on_stack:
                low[v] = min(low[v], indices[w])
        if low[v] == indices[v]:
            comp: list[str] = []
            while True:
                w = stack.pop()
                on_stack.remove(w)
                comp.append(w)
                if w == v:
                    break
            if len(comp) > 1:
                components.append(sorted(comp))

    for node in sorted(nodes):
        if node not in indices:
            strong(node)
    return sorted(components, key=lambda c: (-len(c), c))


def _group_edges(graph: dict[str, Any], scope_fn) -> tuple[list[str], dict[str, set[str]]]:
    scopes = sorted({s for s in (scope_fn(f) for f in graph["files"]) if s})
    grouped: dict[str, set[str]] = defaultdict(set)
    for file_key, targets in graph["edges"].items():
        source_scope = scope_fn(file_key)
        if not source_scope:
            continue
        for target_key in targets:
            target_scope = scope_fn(target_key)
            if target_scope and target_scope != source_scope:
                grouped[source_scope].add(target_scope)
    return scopes, grouped


def _main_layers(graph: dict[str, Any]) -> list[dict[str, str]]:
    violations: list[dict[str, str]] = []
    forbidden_for_domains = ("api", "api_payloads", "dependencies", "realtime")

    def hit(target: str, prefixes: tuple[str, ...]) -> bool:
        first = target.split("/", 1)[0]
        return first in prefixes

    for file_key, targets in graph["rawTargets"].items():
        for target in targets:
            first = target.split("/", 1)[0]
            if file_key.startswith("domains/") and hit(target, forbidden_for_domains):
                violations.append(
                    {"file": file_key, "target": target, "rule": "domains 不得依赖 api/api_payloads/dependencies/realtime"}
                )
            if file_key.startswith(("platform/", "realtime/", "panel/")) and first == "domains":
                violations.append({"file": file_key, "target": target, "rule": "platform/realtime/panel 不得依赖 domains"})
            if file_key.startswith("domains/contracts/") and first == "domains":
                parts = target.split("/")
                if len(parts) > 1 and parts[1] != "contracts":
                    violations.append(
                        {"file": file_key, "target": target, "rule": "domains/contracts 不得依赖业务域"}
                    )
    return sorted(violations, key=lambda item: (item["file"], item["target"], item["rule"]))


def analyze(root: str, *, kind: str) -> dict[str, Any]:
    graph = _collect(Path(root))
    nodes = list(graph["files"].keys())
    edges = {k: set(v) for k, v in graph["edges"].items()}
    result: dict[str, Any] = {
        "kind": kind,
        "fileCount": len(nodes),
        "moduleCycles": _scc(nodes, edges),
        "errors": graph["errors"],
        "packageCycles": [],
        "layerViolations": [],
        "scopes": [],
    }
    if kind == "main":
        def domain_scope(key: str) -> str | None:
            parts = key.split("/")
            if parts[0] == "domains" and len(parts) > 2:
                return f"domains/{parts[1]}"
            return None

        scopes, grouped = _group_edges(graph, domain_scope)
        result["scopes"] = scopes
        result["packageCycles"] = _scc(scopes, grouped)
        result["layerViolations"] = _main_layers(graph)

        def layer_scope(key: str) -> str | None:
            parts = key.split("/")
            if parts[0] in ("domains", "platform") and len(parts) > 2:
                return f"{parts[0]}/{parts[1]}"
            return None

        layer_scopes, layer_grouped = _group_edges(graph, layer_scope)
        result["subPackageCycles"] = _scc(layer_scopes, layer_grouped)
    elif kind == "store":
        # api 子包之间的包级双向依赖（如旧 api.setup ↔ api.store.auth）即使模块级无环也应拦截。
        def api_scope(key: str) -> str | None:
            parts = key.split("/")
            if parts[0] == "api" and len(parts) > 2:
                return f"api/{parts[1]}"
            return None

        scopes, grouped = _group_edges(graph, api_scope)
        result["scopes"] = scopes
        result["packageCycles"] = _scc(scopes, grouped)
    return result


def main() -> None:
    repo = Path(__file__).resolve().parents[3]
    roots = [
        (repo / "homeos/backend/src", "main"),
        (repo / "homeos-store/backend/src", "store"),
        (repo / "packages/shared-py", "shared-py"),
    ]
    payload = {"roots": [analyze(str(path), kind=kind) for path, kind in roots]}
    json.dump(payload, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
