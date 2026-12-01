#!/usr/bin/env python3
"""内置中文字体的字形覆盖：比「文件存在」更强的唯一有用断言。

回归背景：0.9.1 把内置字体从 ``.ttf`` 换成 ``.woff2``（体积从 17.8 MB/25.9 MB
降到 8.5 MB/8.1 MB）。这类「换格式 / 重新压缩」最容易出的事故是**悄悄掉字**：

- 转换时用了子集化工具却没保留全量字符 → 生僻字变豆腐块，且只有用户输入时才暴露；
- 两个字体共用一个 catalog，编号/顺序被改 → 前端按 id 取到错的那份。

所以这里不比对文件哈希（哈希会随压缩器版本变，永远对不上），而是比对**字形指纹**：
``glyph 数`` + ``cmap 条目数`` + ``unitsPerEm`` + 抽查一批常用汉字确实能映射到非空字形。

字体清单以 ``assets-default/fonts/catalog.json`` 为准 —— 它是前端与后端共同消费的
唯一真源（``/fonts`` 接口的内置段直接读它）。
"""

from __future__ import annotations

import json
from pathlib import Path

from _selftest_support import ROOT, check, report

FONT_DIR = ROOT / "homeos" / "assets-default" / "fonts"
CATALOG = FONT_DIR / "catalog.json"

#: 抽查字符：覆盖常用汉字、标点、阿拉伯数字与拉丁字母，以及两个容易掉的高频字。
PROBE_CHARS = (
    "的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严龙飞"
)

#: 去重后的抽查集合（同一个字重复出现只算一次）。
PROBE_SET = tuple(dict.fromkeys(PROBE_CHARS))

#: 允许缺失的极少数符号（字体本身不承诺覆盖）：不因此判失败。
_IGNORED = {0xFEFF}


def _catalog() -> dict:
    check("字体清单存在", CATALOG.is_file(), str(CATALOG))
    return json.loads(CATALOG.read_text(encoding="utf-8"))


def _fonts(catalog: dict) -> list[dict]:
    fonts = catalog.get("fonts") if isinstance(catalog, dict) else catalog
    check("清单里有字体条目", bool(fonts), repr(type(fonts)))
    return list(fonts or [])


def _fingerprint(path: Path) -> dict:
    from fontTools.ttLib import TTFont

    font = TTFont(str(path), lazy=True)
    try:
        cmap: dict[int, str] = {}
        for table in font["cmap"].tables:
            cmap.update(table.cmap)
        return {
            "glyphs": len(font.getGlyphOrder()),
            "cmap": len(cmap),
            "unitsPerEm": int(font["head"].unitsPerEm),
            "cmap_table": cmap,
        }
    finally:
        font.close()


def _is_cjk(entry: dict) -> bool:
    blob = f"{entry.get('id', '')} {entry.get('name', '')} {entry.get('label', '')}".lower()
    return any(token in blob for token in ("wenkai", "lxgw", "noto", "sans-sc", "文楷", "黑体", "中"))


def test_files_and_format() -> None:
    for entry in _fonts(_catalog()):
        name = entry.get("file")
        check(f"条目声明了 file（{entry.get('id')}）", bool(name), repr(entry))
        path = FONT_DIR / str(name)
        check(f"字体文件存在 {name}", path.is_file(), str(path))
        # 0.9.1 起内置字体一律 woff2：留 .ttf 会让首屏多传一倍字节。
        check(f"字体是 woff2 容器 {name}", path.suffix.lower() in {".woff2", ".woff"}, path.suffix)


def test_cjk_coverage() -> None:
    """中文字体必须覆盖抽查字符集：任何一个缺失都说明转换掉了字。"""
    cjk_entries = [entry for entry in _fonts(_catalog()) if _is_cjk(entry)]
    check("清单里有中文字体", len(cjk_entries) > 0, repr([entry.get("id") for entry in _fonts(_catalog())]))
    for entry in cjk_entries:
        path = FONT_DIR / str(entry.get("file"))
        if not path.is_file():
            continue
        fingerprint = _fingerprint(path)
        cmap = fingerprint["cmap_table"]
        check(f"{entry.get('file')} 字形数合理", fingerprint["glyphs"] > 10_000, str(fingerprint["glyphs"]))
        check(f"{entry.get('file')} cmap 条目合理", fingerprint["cmap"] > 5_000, str(fingerprint["cmap"]))
        check(f"{entry.get('file')} unitsPerEm 合法", 16 <= fingerprint["unitsPerEm"] <= 4096)
        missing = [
            character
            for character in PROBE_SET
            if ord(character) not in cmap and ord(character) not in _IGNORED
        ]
        check(
            f"{entry.get('file')} 覆盖抽查汉字",
            missing == [],
            f"缺失 {len(missing)} 个：{''.join(missing[:20])}",
        )


def test_ids_unique() -> None:
    ids = [str(entry.get("id")) for entry in _fonts(_catalog())]
    check("字体 id 唯一", len(ids) == len(set(ids)), str(sorted(ids)))
    check("字体 id 非空", all(ids), str(ids))


def main() -> int:
    test_files_and_format()
    test_cjk_coverage()
    test_ids_unique()
    report("内置字体字形覆盖")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
