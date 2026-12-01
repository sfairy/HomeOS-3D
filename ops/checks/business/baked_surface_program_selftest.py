#!/usr/bin/env python3
"""烘焙面/查找表的程序版本戳：必须被真正消费，且只有一处定义。

回归背景：0.9.1 的「清亮柔光」靠一整张系数表（``studio-region-lighting-profile``）。
这类改动的典型事故不是算错，而是**改了不生效**：系数进了 uniform，但真正决定
「采样约定」的版本戳还停在旧值，浏览器侧命中的是上一轮编译的程序 / 上一轮烘焙的纹理。

所以这个自检钉三件事：

1. 版本戳常量存在且形如 ``plan2-baked-surface-*``（自带语义，便于排障时按名检索）；
2. 版本戳至少被**一处**消费（否则就是死常量，改了不会让任何缓存失效）；
3. 项目里不再有**第二处**硬编码的同类版本字面量 —— 两处版本号一定会漂移，
   届时「只改了一处」的表现与「没改」完全一样。
"""

from __future__ import annotations

import re
from pathlib import Path

from _selftest_support import ROOT, check, report

STUDIO_AUTHORING = ROOT / "homeos" / "frontend" / "src" / "studio" / "authoring"
PROFILE = STUDIO_AUTHORING / "plan" / "studio-region-lighting-profile.ts"
REGION = STUDIO_AUTHORING / "plan" / "studio-plan2-region.ts"
SHADOWS = STUDIO_AUTHORING / "plan" / "studio-plan2-contact-shadows.ts"
CONTACT = STUDIO_AUTHORING / "plan" / "contact-shadow.ts"


def _read(path: Path) -> str:
    check(f"存在 {path.name}", path.is_file(), str(path))
    return path.read_text(encoding="utf-8")


def test_constant_shape() -> None:
    source = _read(PROFILE)
    match = re.search(r"export const REGION_LIGHT_PROGRAM = '([^']+)'", source)
    check("REGION_LIGHT_PROGRAM 存在", match is not None)
    assert match is not None
    value = match.group(1)
    check("版本戳带 plan2-baked-surface 前缀", value.startswith("plan2-baked-surface-"), value)
    check("版本戳带 vN 段", re.search(r"-v\d+-", value) is not None, value)


def test_constant_consumed() -> None:
    """至少一处 import 并实际使用（字符串拼接即可，不要求特定写法）。"""
    users: list[str] = []
    for path in STUDIO_AUTHORING.rglob("*.ts"):
        if path == PROFILE:
            continue
        text = path.read_text(encoding="utf-8")
        if "REGION_LIGHT_PROGRAM" in text and "import" in text:
            users.append(str(path.relative_to(ROOT)))
    check("版本戳被至少一处消费", len(users) > 0, "零引用 = 死常量")


def test_no_second_hardcoded_token() -> None:
    """禁止第二处**钉死版本号**的字面量；用 ``v\\d+`` 通配匹配的不算。

    为什么要区分：匹配方（反射签名要把令牌从程序键里剥掉）必须能跟上任意版本，
    所以它本来就该写通配；而**产生方**若写死 ``v17`` / ``v25``，两处版本号一定漂移，
    届时「只改了一处」和「没改」在画面上完全一样。
    """
    offenders: list[str] = []
    literal = re.compile(r"plan2-baked-surface-v\d+-")
    wildcard = "v\\d+"
    for path in STUDIO_AUTHORING.rglob("*.ts"):
        if path == PROFILE:
            continue
        for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            if not literal.search(line):
                continue
            # 同一行里写了通配（`v\d+`）说明这是匹配器而不是版本源。
            if wildcard in line:
                continue
            offenders.append(f"{path.relative_to(ROOT)}:{line_number}")
    check("没有第二处钉死版本的字面量", offenders == [], ", ".join(offenders))


def test_contact_shadow_cache_has_version() -> None:
    """接触阴影快照也要有独立版本：层布局变了必须让旧快照失效。"""
    source = _read(CONTACT)
    check("快照缓存版本存在", re.search(r"CONTACT_SHADOW_CACHE_VERSION = '[^']+'", source) is not None)
    check(
        "准备键包含算法版本",
        "algorithmRevision" in _read(CONTACT),
        "缺少它会让旧快照继续被命中",
    )
    # 接触阴影的查找表布局必须受层数上限约束（否则层数一改，旧查找表仍按旧约定采样）。
    shadows = _read(SHADOWS)
    check("层数上限来自共享常量", "SURFACE_MAX_LEVELS" in shadows)
    check("选层走「保底 + 权重」", "selectSurfacePlanes" in shadows)


def main() -> int:
    test_constant_shape()
    test_constant_consumed()
    test_no_second_hardcoded_token()
    test_contact_shadow_cache_has_version()
    report("烘焙程序版本戳")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
