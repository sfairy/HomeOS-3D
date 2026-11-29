#!/usr/bin/env python3
"""注释审计的 Python 抽取端：只报「注释在哪、原文是什么」，不做分类。

分类统一在 ``ops/checks/comments/classify.mjs`` 里实现，Python 与 TS/Vue 共用同一套判定，
避免两边规则各自演进后给出互相矛盾的结论。

输出 JSONL，每行一个对象；文件级的元信息用 ``{"__file": ...}`` 行收尾。
"""

from __future__ import annotations

import argparse
import ast
import io
import json
import sys
import tokenize
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]

DOC_OWNERS = (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)


def read_source(path: Path) -> str:
    raw = path.read_bytes()
    encoding, _ = tokenize.detect_encoding(io.BytesIO(raw).readline)
    return raw.decode(encoding)


def scope_table(tree: ast.AST) -> list[tuple[int, int, str, str]]:
    scopes: list[tuple[int, int, str, str]] = []

    def visit(node: ast.AST, prefix: str) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                kind = "class" if isinstance(child, ast.ClassDef) else "function"
                name = f"{prefix}{child.name}"
                scopes.append((child.lineno, child.end_lineno or child.lineno, name, kind))
                visit(child, name + ".")
            else:
                visit(child, prefix)

    visit(tree, "")
    return scopes


def scope_for(scopes: list[tuple[int, int, str, str]], line: int) -> tuple[str, str]:
    best: tuple[int, str, str] | None = None
    for start, end, name, kind in scopes:
        if start <= line <= end and (best is None or start >= best[0]):
            best = (start, name, kind)
    if best is None:
        return "module", "module"
    return best[1], best[2]


def collect_docstrings(tree: ast.AST) -> dict[int, str]:
    found: dict[int, str] = {}
    for node in ast.walk(tree):
        if not isinstance(node, DOC_OWNERS):
            continue
        body = getattr(node, "body", [])
        if not body:
            continue
        first = body[0]
        if not isinstance(first, ast.Expr):
            continue
        value = first.value
        if not isinstance(value, ast.Constant) or not isinstance(value.value, str):
            continue
        if isinstance(node, ast.Module):
            found[id(first)] = "module"
        else:
            found[id(first)] = node.name
    return found


def first_code_line(tree: ast.AST, doc_lines: set[int]) -> int:
    lines = [
        node.lineno
        for node in ast.walk(tree)
        if isinstance(node, ast.stmt) and node.lineno not in doc_lines
    ]
    return min(lines) if lines else 0


def docstring_body(source: str, node: ast.Expr) -> str:
    """源码里两个三引号之间的原文（含缩进与转义），不做解码。"""
    segment = "".join(source.splitlines(keepends=True)[node.lineno - 1 : node.end_lineno])
    stripped = segment.lstrip()
    quote = stripped[:3]
    if quote not in {'"""', "'''"}:
        return ""
    inner_start = len(segment) - len(stripped) + 3
    inner_end = segment.rfind(quote)
    if inner_end < inner_start:
        return ""
    return segment[inner_start:inner_end]


def raw_slice(lines: list[str], start: int, end: int) -> str:
    return "\n".join(lines[start - 1 : end])


def extract(path: Path) -> list[dict]:
    rel = path.relative_to(REPO_ROOT).as_posix()
    source = read_source(path)
    lines = source.splitlines()
    items: list[dict] = []
    meta: dict = {"__file": rel, "lang": "python", "lines": len(lines), "parseError": False}

    docs: dict[int, str] = {}
    scopes: list[tuple[int, int, str, str]] = []
    doc_lines: set[int] = set()
    tree: ast.AST | None = None
    try:
        tree = ast.parse(source, filename=rel)
    except SyntaxError as exc:
        meta["parseError"] = True
        meta["parseErrorText"] = f"{exc.msg} (line {exc.lineno})"

    if tree is not None:
        docs = collect_docstrings(tree)
        scopes = scope_table(tree)
        meta["usesDoc"] = "__doc__" in source
        for node in ast.walk(tree):
            if not isinstance(node, ast.Expr) or id(node) not in docs:
                continue
            end_line = node.end_lineno or node.lineno
            doc_lines.update(range(node.lineno, end_line + 1))
            name = docs[id(node)]
            kind = "docstring"
            value = ""
            if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
                value = node.value.value
            items.append(
                {
                    "file": rel,
                    "lang": "python",
                    "kind": kind,
                    "startLine": node.lineno,
                    "endLine": end_line,
                    "startCol": node.col_offset,
                    "endCol": node.end_col_offset or 0,
                    "placement": "own-line",
                    "scope": name,
                    "scopeKind": "module" if name == "module" else "definition",
                    "marker": "docstring",
                    "text": raw_slice(lines, node.lineno, end_line),
                    # 用源码原文而不是 ast 解出来的值：`\\s` 这类转义一旦解过码再写回，
                    # 字符串内容就被悄悄改掉了（SyntaxWarning + 语义变化）。
                    "logical": docstring_body(source, node),
                    "decoded": value,
                }
            )
        for node in ast.walk(tree):
            if not isinstance(node, ast.Expr):
                continue
            if id(node) in docs:
                continue
            value = node.value
            if not isinstance(value, ast.Constant) or not isinstance(value.value, str):
                continue
            end_line = node.end_lineno or node.lineno
            doc_lines.update(range(node.lineno, end_line + 1))
            scope, scope_kind = scope_for(scopes, node.lineno)
            items.append(
                {
                    "file": rel,
                    "lang": "python",
                    "kind": "attribute-docstring",
                    "startLine": node.lineno,
                    "endLine": end_line,
                    "startCol": node.col_offset,
                    "endCol": node.end_col_offset or 0,
                    "placement": "own-line",
                    "scope": scope,
                    "scopeKind": scope_kind,
                    "marker": "docstring",
                    "text": raw_slice(lines, node.lineno, end_line),
                    "logical": value.value,
                }
            )
        meta["firstCodeLine"] = first_code_line(tree, doc_lines)

    pending: list[dict] = []
    try:
        tokens = tokenize.generate_tokens(io.StringIO(source).readline)
        for tok in tokens:
            if tok.type != tokenize.COMMENT:
                continue
            row, col = tok.start
            text = tok.string
            before = lines[row - 1][:col] if row - 1 < len(lines) else ""
            placement = "trailing" if before.strip() else "own-line"
            if row == 1 and text.startswith("#!"):
                kind = "shebang"
                marker = "hash"
            elif text.startswith("#:"):
                kind = "field-doc"
                marker = "hash-colon"
            elif "coding" in text and row <= 2:
                kind = "encoding"
                marker = "hash"
            else:
                kind = "line-comment"
                marker = "hash"
            scope, scope_kind = scope_for(scopes, row)
            pending.append(
                {
                    "file": rel,
                    "lang": "python",
                    "kind": kind,
                    "startLine": row,
                    "endLine": row,
                    "startCol": col,
                    "endCol": tok.end[1],
                    "placement": placement,
                    "scope": scope,
                    "scopeKind": scope_kind,
                    "marker": marker,
                    "text": text,
                    "logical": text[2:] if marker == "hash-colon" else text[1:],
                }
            )
    except (tokenize.TokenError, IndentationError) as exc:
        meta["tokenizeError"] = str(exc)

    items.extend(pending)
    items.sort(key=lambda item: (item["startLine"], item["startCol"]))
    if "firstCodeLine" not in meta:
        meta["firstCodeLine"] = min((item["endLine"] + 1 for item in pending), default=0)
    items.append(meta)
    return items


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--files", required=True, help="换行分隔的仓库相对路径清单")
    parser.add_argument("--out", required=True, help="输出 JSONL 路径")
    args = parser.parse_args()

    targets = [line.strip() for line in Path(args.files).read_text(encoding="utf-8").splitlines() if line.strip()]
    with open(args.out, "w", encoding="utf-8") as write:
        for target in targets:
            path = REPO_ROOT / target
            try:
                lines = [json.dumps(item, ensure_ascii=False) for item in extract(path)]
            except (OSError, UnicodeDecodeError) as exc:
                lines = [json.dumps({"__file": target, "lang": "python", "error": str(exc)}, ensure_ascii=False)]
            write.writelines(f"{line}\n" for line in lines)
    return 0


if __name__ == "__main__":
    sys.exit(main())
