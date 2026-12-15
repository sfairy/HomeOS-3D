#!/usr/bin/env python3
"""构建期把 Python 源码编译成原生扩展（``.so``）后删除 ``.py``。
"""
from __future__ import annotations

import argparse
import ast
import os
import shutil
import subprocess
import sys
import sysconfig
import tempfile
from pathlib import Path

EXT_SUFFIX = sysconfig.get_config_var("EXT_SUFFIX") or ".so"
COMPILER_DIRECTIVES = {
    "language_level": "3",
    "annotation_typing": False,
    "binding": True,
    "embedsignature": True,
}


def _iter_sources(root: Path) -> list[Path]:
    return sorted(path for path in root.rglob("*.py") if "__pycache__" not in path.parts)


def _module_name(path: Path, root: Path) -> str:
    relative = path.relative_to(root)
    if path.name == "__init__.py":
        return ".".join(relative.parent.parts)
    return ".".join(relative.with_suffix("").parts)


def _expected_so(path: Path) -> Path:
    if path.name == "__init__.py":
        return path.parent / f"__init__{EXT_SUFFIX}"
    return path.parent / f"{path.stem}{EXT_SUFFIX}"


def _precheck(sources: list[Path]) -> None:
    """先用 Python 自己的解析器过一遍，源码有问题时给出清晰报错。

    同时拒绝绝对 ``from src.`` / ``import src``：镜像里源码目录已映射为 ``app``
    （见 Dockerfile ``COPY .../src ./app``），烤进 .so 的绝对 ``src`` 导入会在
    冒烟 ``import app.app`` 时炸掉。
    """
    broken: list[str] = []
    absolute_src: list[str] = []
    for path in sources:
        try:
            text = path.read_text(encoding="utf-8")
            tree = ast.parse(text, filename=str(path))
        except (SyntaxError, UnicodeDecodeError) as error:
            broken.append(f"{path}: {error}")
            continue
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name == "src" or alias.name.startswith("src."):
                        absolute_src.append(f"{path}:{node.lineno}: import {alias.name}")
            elif isinstance(node, ast.ImportFrom) and node.module:
                if node.module == "src" or node.module.startswith("src."):
                    absolute_src.append(f"{path}:{node.lineno}: from {node.module}")
    if broken:
        raise SystemExit("以下源码无法解析，请先修复再构建：\n" + "\n".join(broken))
    if absolute_src:
        raise SystemExit(
            "镜像包禁止绝对 import src（请改为相对导入）：\n" + "\n".join(absolute_src)
        )


def precheck_tree(root: Path) -> int:
    """对单个镜像源路径跑一遍 import 门禁，返回扫到的文件数。

    与 ``compile_tree`` 内部及 ``ops/ci/image_imports.py`` 共用同一个 ``_precheck``，
    避免门禁与构建两份实现漂移。
    """
    root = root.resolve()
    if root.is_file():
        sources = [root]
    elif root.is_dir():
        sources = _iter_sources(root)
    else:
        raise SystemExit(f"不是文件也不是目录：{root}")
    _precheck(sources)
    return len(sources)


def _clean_caches(root: Path) -> None:
    for cache in sorted(root.rglob("__pycache__"), reverse=True):
        shutil.rmtree(cache, ignore_errors=True)
    for pattern in ("*.pyc", "*.pyo"):
        for path in root.rglob(pattern):
            path.unlink(missing_ok=True)


def _compile(root: Path, sources: list[Path], jobs: int) -> None:
    from Cython.Build import cythonize  # pyright: ignore  # 仅 Docker 编译容器可用
    from setuptools import (  # pyright: ignore  # 仅 Docker 编译容器可用
        Distribution,
        Extension,
    )
    from setuptools.command.build_ext import (  # pyright: ignore  # 仅 Docker 编译容器可用
        build_ext,
    )

    extensions = [Extension(_module_name(path, root), [str(path)]) for path in sources]
    print(f"Cython 编译 {len(sources)} 个模块（-j{jobs}）…", flush=True)
    ext_modules = cythonize(
        extensions,
        nthreads=jobs,
        quiet=True,
        compiler_directives=COMPILER_DIRECTIVES,
    )

    distribution = Distribution({"name": "homeos-protected", "ext_modules": ext_modules})
    command = build_ext(distribution)
    command.inplace = True
    command.parallel = jobs
    command.build_temp = tempfile.mkdtemp(prefix="cython-build-")
    command.ensure_finalized()
    previous = Path.cwd()
    try:
        os.chdir(root)
        command.run()
    finally:
        os.chdir(previous)
        shutil.rmtree(command.build_temp, ignore_errors=True)

    _relocate_package_inits(root, sources)


def _relocate_package_inits(root: Path, sources: list[Path]) -> None:
    for path in sources:
        if path.name != "__init__.py" or len(path.relative_to(root).parts) < 2:
            continue
        package = path.parent.relative_to(root)
        produced = root / f"{package.as_posix()}{EXT_SUFFIX}"
        if produced.is_file():
            produced.replace(root / package / f"__init__{EXT_SUFFIX}")


def _discard_artifacts(root: Path, sources: list[Path]) -> None:
    for path in sources:
        _expected_so(path).unlink(missing_ok=True)
        (root / f"{_module_name(path, root)}{EXT_SUFFIX}").unlink(missing_ok=True)
    for generated in root.rglob("*.c"):
        generated.unlink(missing_ok=True)
    shutil.rmtree(root / "build", ignore_errors=True)


def _remove_sources(sources: list[Path]) -> int:
    for path in sources:
        path.unlink(missing_ok=True)
    return len(sources)


def _verify(root: Path, sources: list[Path]) -> int:
    missing = [path for path in sources if not _expected_so(path).is_file()]
    if missing:
        raise SystemExit("以下模块没有产出原生扩展：\n" + "\n".join(str(p) for p in missing))

    leaked = [path for path in root.rglob("*.py") if "__pycache__" not in path.parts]
    if leaked:
        raise SystemExit("以下源码未清理：\n" + "\n".join(str(p) for p in leaked))
    return len(sources)


def _strip_extensions(sources: list[Path]) -> int:
    """strip --strip-all 清掉 .so 的 DWARF 与静态符号表，保留 .dynsym 让 import 成功。"""
    strip = shutil.which("strip")
    if strip is None:
        print("未找到 strip（binutils），跳过符号清理", flush=True)
        return 0
    targets: list[Path] = []
    for path in sources:
        so = _expected_so(path)
        if so.is_file():
            targets.append(so)
    for so in targets:
        subprocess.run([strip, "--strip-all", str(so)], check=True)
    return len(targets)


def compile_tree(root: Path, jobs: int | None = None) -> None:
    root = root.resolve()
    if not root.is_dir():
        raise SystemExit(f"不是目录：{root}")

    jobs = max(1, jobs or min(4, os.cpu_count() or 1))
    _clean_caches(root)
    sources = _iter_sources(root)
    if not sources:
        raise SystemExit(f"未找到任何可编译的 Python 源码：{root}")
    _precheck(sources)

    if jobs > 1:
        try:
            _compile(root, sources, jobs)
        except Exception as error:
            print(f"并行编译失败（{type(error).__name__}: {error}），改用单进程重试…", flush=True)
            _discard_artifacts(root, sources)
            _compile(root, sources, 1)
    else:
        _compile(root, sources, 1)

    _remove_sources(sources)
    _clean_caches(root)
    shutil.rmtree(root / "build", ignore_errors=True)
    for generated in root.rglob("*.c"):
        generated.unlink(missing_ok=True)

    count = _verify(root, sources)
    stripped = _strip_extensions(sources)
    print(
        f"完成：编译 {count} 个模块为原生扩展（{EXT_SUFFIX}），已清理符号 {stripped} 个",
        flush=True,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, nargs="?", default=Path("/app"))
    parser.add_argument("--jobs", type=int, default=None, help="并行编译进程数，默认最多 4（失败自动回退单进程）")
    args = parser.parse_args()
    compile_tree(args.root, args.jobs)
    sys.exit(0)


if __name__ == "__main__":
    main()
