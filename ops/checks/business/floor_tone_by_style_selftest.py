#!/usr/bin/env python3
"""地面铺面深浅：分区 × 三主题的契约、越界拒绝、旧档兼容与「缺省才补」。

回归背景：0.9.1 把色档从「楼层级 ``floorFinishTones{wood,tile}``」改成
「**分区级** ``tones{default,warm-wood,natural-wood}``」。两种形态必须同时在读路径上成立：

- 新档：``region.tones`` 按主题各存一档，切风格互不覆盖；
- 旧档：楼层级两键仍然要能读（前端按 ``toneKind`` 展开），否则老户型一打开就丢深浅；
- 缺省即旧行为：字段缺失不报错，``retain_omitted_floor_finishes`` 用上一版补回。

这里钉住的是**后端校验与保留语义**；前端的展开规则在
``homeos/frontend/src/studio/authoring/plan/floor-finish.ts`` 的单测里。
"""

from __future__ import annotations

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.studio3d.geometry_parts import (
    FLOOR_TONE_LIMIT,
    FLOOR_TONE_STYLES,
    retain_omitted_floor_finishes,
    validate_floor_regions,
)
from homeos.backend.src.platform.core.http.errors import BusinessException

_RING = [{"x": 0, "y": 0}, {"x": 1, "y": 0}, {"x": 1, "y": 1}]


def _document(*, regions=None, tones=None) -> dict:
    floor: dict = {"id": "f1", "name": "1层"}
    if regions is not None:
        floor["floorRegions"] = regions
    if tones is not None:
        floor["floorFinishTones"] = tones
    return {"floors": [floor]}


def _region(**extra) -> dict:
    return {"id": "r1", "finish": "wood", "outline": _RING, **extra}


def _rejects(document: dict) -> bool:
    try:
        validate_floor_regions(document)
    except BusinessException:
        return True
    return False


def test_region_tones_accepted() -> None:
    for style in FLOOR_TONE_STYLES:
        check(f"分区色档接受主题 {style}", not _rejects(_document(regions=[_region(tones={style: 5})])))
    check(
        "三主题可以各存一档",
        not _rejects(_document(regions=[_region(tones={style: index for index, style in enumerate(FLOOR_TONE_STYLES)})])),
    )
    check("空色档对象合法", not _rejects(_document(regions=[_region(tones={})])))
    check("缺少 tones 字段合法", not _rejects(_document(regions=[_region()])))


def test_region_tones_rejected() -> None:
    check("未知主题被拒", _rejects(_document(regions=[_region(tones={"oops": 5})])))
    check(
        f"超出 +{FLOOR_TONE_LIMIT} 被拒",
        _rejects(_document(regions=[_region(tones={"default": FLOOR_TONE_LIMIT + 1})])),
    )
    check("非整数被拒", _rejects(_document(regions=[_region(tones={"default": 2.5})])))
    check("布尔被拒", _rejects(_document(regions=[_region(tones={"default": True})])))
    check("字符串被拒", _rejects(_document(regions=[_region(tones={"default": "3"})])))


def test_legacy_floor_tones() -> None:
    check("旧档两键合法", not _rejects(_document(tones={"wood": 3, "tile": -4})))
    check("旧档整数值浮点兼容", not _rejects(_document(tones={"wood": 3.0})))
    check("旧档超出范围被拒", _rejects(_document(tones={"wood": FLOOR_TONE_LIMIT + 1})))
    check("旧档非整数被拒", _rejects(_document(tones={"wood": 3.5})))


def test_retention() -> None:
    previous = _document(regions=[_region(tones={"default": 6, "natural-wood": -2})])
    omitted = _document(regions=[{"id": "r1", "finish": "wood", "outline": _RING}])
    merged = retain_omitted_floor_finishes(previous, omitted)
    check(
        "分区 omitted tones 用上一版补回",
        merged["floors"][0]["floorRegions"][0].get("tones") == {"default": 6, "natural-wood": -2},
        repr(merged["floors"][0]["floorRegions"]),
    )

    explicit_empty = _document(regions=[_region(tones={})])
    check("显式空对象不补", retain_omitted_floor_finishes(previous, explicit_empty) is explicit_empty)

    new_region = _document(regions=[{"id": "r2", "finish": "tile", "outline": _RING}])
    check("新分区不补", retain_omitted_floor_finishes(previous, new_region) is new_region)

    previous_legacy = _document(tones={"wood": 2})
    omitted_legacy = _document()
    merged_legacy = retain_omitted_floor_finishes(previous_legacy, omitted_legacy)
    check(
        "楼层级旧档仍按缺省补回",
        merged_legacy["floors"][0].get("floorFinishTones") == {"wood": 2},
        repr(merged_legacy["floors"][0]),
    )

    explicit_reset = _document(tones={})
    check("楼层级显式空对象不补", retain_omitted_floor_finishes(previous_legacy, explicit_reset) is explicit_reset)


def test_region_omitted_but_present() -> None:
    """分区在这版被改写（如切分后仍用同 id）但没带 tones：要补。"""
    previous = _document(regions=[_region(tones={"warm-wood": 4})])
    rewritten = _document(regions=[{"id": "r1", "finish": "tile", "outline": _RING}])
    merged = retain_omitted_floor_finishes(previous, rewritten)
    region = merged["floors"][0]["floorRegions"][0]
    check("铺面改了但色档保留", region.get("tones") == {"warm-wood": 4}, repr(region))
    check("铺面本身用新值", region.get("finish") == "tile")


def main() -> int:
    test_region_tones_accepted()
    test_region_tones_rejected()
    test_legacy_floor_tones()
    test_retention()
    test_region_omitted_but_present()
    report("地面铺面深浅（分区 × 主题）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
