#!/usr/bin/env python3
"""区域灯光的高光肩部：亮度 100% 时不该过曝。

## 回归背景

轻量柔光的每盏灯贡献 ``clamp(intensity / fullIntensity, 0, 1.5)`` 的**线性**亮度，
再乘受光色与 ``plan2Gain`` 直接加进 ``indirectDiffuse``。着色器里没有任何压缩：

- 灯芯 1.0 → 受光色 0.55 × 增益 0.68 ≈ 0.37，叠加基底照明后越过显示上限；
- tone mapping 只能把越界部分压成同一个白值 → **核心一圈没有梯度**，即「过曝」。

0.9.1 的「清亮柔光」在数值表里带了明暗过渡参数（`whiteStart` / `whiteKnee` /
`smoothExponent`），本项目此前只接了 `albedoLift` 与 `contactContrast`。
这里把「软膝」补上，并用自检钉住四个性质：

1. 膝点以下**逐字保留**（暗部/中段一点都不许动）；
2. 单调递增（不能出现「越亮越暗」的折返）；
3. 严格小于 1（给基底照明留余量，才可能「亮而不白」）；
4. 在膝点处**斜率连续**（左导 = 1，右导趋近 1）—— 不连续就会在膝点画出折痕。

同时检查着色器真的调用了它，避免又出现「常量加了但没人用」。
"""

from __future__ import annotations

import re
from pathlib import Path

from _selftest_support import ROOT, check, report

PROFILE = ROOT / "homeos" / "frontend" / "src" / "studio" / "authoring" / "plan" / "studio-region-lighting-profile.ts"
REGION = ROOT / "homeos" / "frontend" / "src" / "studio" / "authoring" / "plan" / "studio-plan2-region.ts"

_EPS = 1e-9


def _read(path: Path) -> str:
    check(f"存在 {path.name}", path.is_file(), str(path))
    return path.read_text(encoding="utf-8")


def _constants() -> tuple[float, float]:
    source = _read(PROFILE)
    block = re.search(r"REGION_LIGHT_HIGHLIGHTS = Object\.freeze\(\{(.*?)\}\)", source, re.DOTALL)
    check("REGION_LIGHT_HIGHLIGHTS 存在", block is not None)
    assert block is not None
    knee = re.search(r"knee:\s*([0-9.]+)", block.group(1))
    ceiling = re.search(r"ceiling:\s*([0-9.]+)", block.group(1))
    check("声明了 knee", knee is not None, block.group(1))
    check("声明了 ceiling", ceiling is not None, block.group(1))
    assert knee is not None and ceiling is not None
    return float(knee.group(1)), float(ceiling.group(1))


def shoulder(value: float, knee: float, ceiling: float) -> float:
    """与着色器里那四行逐字对应的 CPU 版本。"""
    if value <= knee:
        return value
    room = max(ceiling - knee, 1e-6)
    over = value - knee
    return knee + room * over / (over + room)


def test_parameters_sane() -> None:
    knee, ceiling = _constants()
    check("膝点为正", knee > 0, str(knee))
    check("膝点低于 1（否则压不住高光）", knee < 1, str(knee))
    check("上界高于膝点", ceiling > knee, f"{knee} / {ceiling}")
    check("上界严格小于 1（留基底余量）", ceiling < 1, str(ceiling))
    check("暗部不动：膝点以下逐字保留", shoulder(knee * 0.5, knee, ceiling) == knee * 0.5)
    check("膝点处值不跳变", abs(shoulder(knee, knee, ceiling) - knee) < _EPS)


def test_monotonic_and_bounded() -> None:
    knee, ceiling = _constants()
    previous = -1.0
    for step in range(401):
        value = step / 100.0  # 0.00 .. 4.00，覆盖 1.5 倍过驱
        result = shoulder(value, knee, ceiling)
        check_point = result >= previous - _EPS
        if not check_point:  # pragma: no cover - 失败时给出具体值
            raise AssertionError(f"非单调：v={value} 得到 {result} < 上一次 {previous}")
        previous = result
        if result >= ceiling:
            raise AssertionError(f"越过上界：v={value} → {result} >= {ceiling}")
    check("全区间单调递增", True)
    check("全区间严格小于上界", True)
    check("0 保持 0（关灯不受影响）", shoulder(0.0, knee, ceiling) == 0.0)
    # 100% 亮度的灯芯（线性值 1.0）必须已经被压到上界以内。
    check("灯芯 1.0 被压到上界内", shoulder(1.0, knee, ceiling) < ceiling, str(shoulder(1.0, knee, ceiling)))
    # 1.5 倍过驱仍要保留「比 1.0 更亮」的可辨识差异，否则过驱就白做了。
    check(
        "1.5 过驱仍比 1.0 亮",
        shoulder(1.5, knee, ceiling) > shoulder(1.0, knee, ceiling) + 0.05,
        f"{shoulder(1.0, knee, ceiling):.3f} → {shoulder(1.5, knee, ceiling):.3f}",
    )


def test_slope_continuous() -> None:
    knee, ceiling = _constants()
    delta = 1e-4
    left_slope = (shoulder(knee, knee, ceiling) - shoulder(knee - delta, knee, ceiling)) / delta
    right_slope = (shoulder(knee + delta, knee, ceiling) - shoulder(knee, knee, ceiling)) / delta
    check("膝点左侧斜率为 1", abs(left_slope - 1) < 0.01, f"{left_slope:.4f}")
    check("膝点右侧斜率连续（≈1）", abs(right_slope - 1) < 0.01, f"{right_slope:.4f}")
    far_slope = (shoulder(knee + 1.0 + delta, knee, ceiling) - shoulder(knee + 1.0, knee, ceiling)) / delta
    check("远离膝点后斜率趋近 0（压平而不是折角）", far_slope < 0.15, f"{far_slope:.4f}")


def test_shader_wiring() -> None:
    source = _read(REGION)
    check("着色器声明了膝点 uniform", "uniform float plan2HighlightKnee;" in source)
    check("着色器声明了上界 uniform", "uniform float plan2HighlightCeiling;" in source)
    check("着色器定义了肩部函数", "float plan2HighlightShoulder(float value, float knee)" in source)
    check(
        "灯光贡献经过肩部再乘增益",
        re.search(
            r"indirectDiffuse \+= plan2ReceivingColor \* plan2HighlightShoulder\(plan2SurfaceLight\(",
            source,
        )
        is not None,
    )
    check("膝点由共享常量驱动", "REGION_LIGHT_HIGHLIGHTS.knee" in source)
    check("上界由共享常量驱动", "REGION_LIGHT_HIGHLIGHTS.ceiling" in source)


def test_standard_path_top_knee() -> None:
    """标准光影路径：亮度响应顶端同样要压出余量，否则 100% 必然打满白点。

    前置事实（读源码确认）：亮度滑块 ``min=0 max=100``，所以 ``ratio ∈ [0,1]``，
    ``spotLightBrightnessResponse`` 在 100% 精确返回 1.0 —— 正好是渲染白点。
    叠加基底照明（主光 2.05 / 半球 0.58 / 环境 0.16，曝光 1.05）必然越界。
    """
    geometry = ROOT / "homeos" / "frontend" / "src" / "studio" / "authoring" / "plan" / "geometry.ts"
    source = geometry.read_text(encoding="utf-8")
    check("声明了顶端膝点", "const BRIGHTNESS_KNEE = 0." in source)
    check("顶端膝点函数存在", "export function brightnessTopKnee" in source)
    check("平方曲线改走膝点", "brightnessTopKnee(clamp(Number(rawBrightness) || 0, 0, 1))" in source)

    knee_match = re.search(r"const BRIGHTNESS_KNEE = (0\.[0-9]+)", source)
    check("膝点可解析", knee_match is not None)
    assert knee_match is not None
    knee = float(knee_match.group(1))
    check("膝点落在高段（不影响中低亮度）", 0.7 <= knee < 1, str(knee))

    def top_knee(value: float) -> float:
        if value <= knee:
            return value
        room = max(1 - knee, 1e-6)
        over = min(value, 1.0) - knee
        return knee + room * over / (over + room)

    # 膝点以下逐字不变 —— 这是「不扰动已调好的档位」的硬约束。
    for percent in (0, 10, 30, 50, 70, 85):
        ratio = percent / 100
        check(f"{percent}% 不受影响", top_knee(ratio) == ratio, f"{top_knee(ratio)} != {ratio}")
    # 100% 必须低于白点，且不能低太多（否则灯看起来变暗）。
    full = top_knee(1.0)
    check("100% 低于白点", full < 1.0, str(full))
    check("100% 仍高于 90%（观感不明显变暗）", full > 0.9, str(full))
    # 单调。
    previous = -1.0
    for step in range(101):
        value = top_knee(step / 100)
        if value < previous - 1e-9:
            raise AssertionError(f"非单调：{step}% → {value} < {previous}")
        previous = value
    check("全区间单调", True)


def main() -> int:
    test_parameters_sane()
    test_monotonic_and_bounded()
    test_slope_continuous()
    test_shader_wiring()
    test_standard_path_top_knee()
    report("区域灯光高光肩部")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
