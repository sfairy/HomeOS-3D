#!/usr/bin/env python3

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
FONT_DIR = ROOT / "homeos" / "assets" / "fonts"
CATALOG_PATH = FONT_DIR / "catalog.json"

#: 值得转换的后缀（woff2 已经是目标格式，smiley-sans 这类原本就是 woff2 的跳过）。
SOURCE_SUFFIXES = (".ttf", ".otf")


def _load_catalog() -> dict:
    return json.loads(CATALOG_PATH.read_text(encoding="utf-8"))


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _font_fingerprint(path: Path) -> dict[str, int]:
    """字形数 + cmap 条目数：转换前后必须逐一相等，否则就是掉字了。"""
    from fontTools.ttLib import TTFont  # pyright: ignore[reportMissingImports]

    font = TTFont(str(path), lazy=True)
    try:
        # fontTools 的表对象在静态类型里是泛化对象，成员名不可见 —— 显式标成 ``Any``，把它当作「已知键的动态载荷」读取。
        head_table: Any = font["head"]
        return {
            "glyphs": len(font.getGlyphOrder()),
            "cmap": sum(len(table.cmap) for table in font["cmap"].tables),
            "unitsPerEm": int(head_table.unitsPerEm),
        }
    finally:
        font.close()


def _convert(source: Path, target: Path) -> dict[str, int]:
    """无损转 WOFF2：保留全部字形表与变体轴，只换容器格式。"""
    from fontTools.ttLib import TTFont  # pyright: ignore[reportMissingImports]

    before = _font_fingerprint(source)
    font = TTFont(str(source))
    try:
        font.flavor = "woff2"
        font.save(str(target))
    finally:
        font.close()
    after = _font_fingerprint(target)
    if before != after:
        target.unlink(missing_ok=True)
        raise SystemExit(f"转换后字形集发生变化，已放弃：{source.name}\n  转换前 {before}\n  转换后 {after}")
    return before


def write_catalog() -> int:
    catalog = _load_catalog()
    total_before = 0
    total_after = 0
    changed = 0
    for item in catalog.get("fonts", []):
        file_name = str(item.get("file") or "")
        if not file_name:
            continue
        source = FONT_DIR / file_name
        if not source.is_file():
            print(f"跳过（文件不存在）：{file_name}", file=sys.stderr)
            continue
        if source.suffix.lower() not in SOURCE_SUFFIXES:
            continue
        target = source.with_suffix(".woff2")
        before_bytes = source.stat().st_size
        total_before += before_bytes
        _convert(source, target)
        after_bytes = target.stat().st_size
        total_after += after_bytes
        if after_bytes >= before_bytes:
            # 压缩无效（极小文件）时保留原格式，避免「为了统一命名」反而变大。
            target.unlink(missing_ok=True)
            print(f"{file_name}: woff2 反而更大，保留原文件")
            continue
        source.unlink()
        item["file"] = target.name
        item["size"] = after_bytes
        item["sha256"] = _sha256(target)
        item["note"] = "无损失 WOFF2（同字形集压缩；见 ops/scripts/maintenance/compress-default-fonts.py）"
        changed += 1
        print(f"{file_name} → {target.name}: {before_bytes / 1048576:.1f}MB → {after_bytes / 1048576:.1f}MB")
    CATALOG_PATH.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"已更新 {changed} 项；合计 {total_before / 1048576:.1f}MB → {total_after / 1048576:.1f}MB")
    print(f"catalog 已回写：{CATALOG_PATH.relative_to(ROOT)}")
    return 0


def check_catalog() -> int:
    catalog = _load_catalog()
    problems: list[str] = []
    total = 0
    for item in catalog.get("fonts", []):
        file_name = str(item.get("file") or "")
        if not file_name:
            problems.append(f"{item.get('id')}: 缺少 file 字段")
            continue
        path = FONT_DIR / file_name
        if not path.is_file():
            problems.append(f"{item.get('id')}: 文件不存在 {file_name}")
            continue
        actual_size = path.stat().st_size
        total += actual_size
        declared_size = int(item.get("size") or 0)
        if declared_size and declared_size != actual_size:
            problems.append(f"{file_name}: catalog size={declared_size}，实际={actual_size}")
        declared_sha = str(item.get("sha256") or "")
        if declared_sha and declared_sha != _sha256(path):
            problems.append(f"{file_name}: sha256 与 catalog 不一致（改了文件但没更新 catalog）")
    if problems:
        print("内置字体目录校验失败：", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        print("修法：重跑 `node ops/shared/py.mjs ops/scripts/maintenance/compress-default-fonts.py --write`。", file=sys.stderr)
        return 1
    print(f"内置字体校验通过：{len(catalog.get('fonts', []))} 项，合计 {total / 1048576:.1f}MB")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="内置字体无损转 WOFF2 / 校验 catalog")
    parser.add_argument("--write", action="store_true", help="转换并回写 catalog（需要 fonttools + brotli）")
    parser.add_argument("--check", action="store_true", help="只校验 catalog 与实际文件一致")
    args = parser.parse_args(argv)
    if args.write:
        return write_catalog()
    return check_catalog()


if __name__ == "__main__":
    raise SystemExit(main())
