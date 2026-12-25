#!/usr/bin/env python3
"""baked_surface_program、floor_tone_by_style、region_highlight_shoulder、scene_version_gate、spiral_stairs_registry、route_signature 的业务自检（合并模块）。

由 6 个原 *_selftest.py 合并而来：baked_surface_program, floor_tone_by_style, region_highlight_shoulder, scene_version_gate, spiral_stairs_registry, route_signature。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _baked_surface_program() -> None:
    """烘焙面/查找表的程序版本戳：必须被真正消费，且只有一处定义。

    回归背景：「清亮柔光」靠一整张系数表（``plan/region-lighting-profile.ts``）。
    这类改动的典型事故不是算错，而是**改了不生效**：系数进了 uniform，但真正决定
    「采样约定」的版本戳还停在旧值，浏览器侧命中的是上一轮编译的程序 / 上一轮烘焙的纹理。

    所以这个自检钉三件事：

    1. 版本戳常量存在且形如 ``plan2-baked-surface-*``（自带语义，便于排障时按名检索）；
    2. 版本戳至少被**一处**消费（否则就是死常量，改了不会让任何缓存失效）；
    3. 项目里不再有**第二处**硬编码的同类版本字面量 —— 两处版本号一定会漂移，
       届时「只改了一处」的表现与「没改」完全一样。
    """


    import re
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    STUDIO_AUTHORING = ROOT / "homeos" / "frontend" / "src" / "studio" / "authoring"
    PROFILE = STUDIO_AUTHORING / "plan" / "region-lighting-profile.ts"
    SHADOWS = STUDIO_AUTHORING / "plan" / "contact-shadow-controller.ts"
    CONTACT = STUDIO_AUTHORING / "plan" / "contact-shadow-cache.ts"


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
    main()


def _floor_tone_by_style() -> None:
    """地面铺面深浅：分区 × 三主题的契约、越界拒绝、旧档兼容与「缺省才补」。

    回归背景：把色档从「楼层级 ``floorFinishTones{wood,tile}``」改成
    「**分区级** ``tones{default,warm-wood,natural-wood}``」。两种形态必须同时在读路径上成立：

    - 新档：``region.tones`` 按主题各存一档，切风格互不覆盖；
    - 旧档：楼层级两键仍然要能读（前端按 ``toneKind`` 展开），否则老户型一打开就丢深浅；
    - 缺省即旧行为：字段缺失不报错，``retain_omitted_floor_finishes`` 用上一版补回。

    这里钉住的是**后端校验与保留语义**；前端的展开规则在
    ``homeos/frontend/src/studio/authoring/plan/floor-finish.ts`` 的单测里。
    """


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.studio.studio3d.geometry_rules import (
        FLOOR_TONE_LIMIT,
        FLOOR_TONE_STYLES,
        retain_omitted_floor_finishes,
        validate_floor_regions,
    )
    from homeos.backend.api.platform.http.errors import BusinessException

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
    main()


def _region_highlight_shoulder() -> None:
    """区域灯光的高光肩部：亮度 100% 时不该过曝。

    ## 回归背景

    轻量柔光的每盏灯贡献 ``clamp(intensity / fullIntensity, 0, 1.5)`` 的**线性**亮度，
    再乘受光色与 ``plan2Gain`` 直接加进 ``indirectDiffuse``。着色器里没有任何压缩：

    - 灯芯 1.0 → 受光色 0.55 × 增益 0.68 ≈ 0.37，叠加基底照明后越过显示上限；
    - tone mapping 只能把越界部分压成同一个白值 → **核心一圈没有梯度**，即「过曝」。

    「清亮柔光」在数值表里带了明暗过渡参数（`whiteStart` / `whiteKnee` /
    `smoothExponent`），本项目此前只接了 `albedoLift` 与 `contactContrast`。
    这里把「软膝」补上，并用自检钉住四个性质：

    1. 膝点以下**逐字保留**（暗部/中段一点都不许动）；
    2. 单调递增（不能出现「越亮越暗」的折返）；
    3. 严格小于 1（给基底照明留余量，才可能「亮而不白」）；
    4. 在膝点处**斜率连续**（左导 = 1，右导趋近 1）—— 不连续就会在膝点画出折痕。

    同时检查着色器真的调用了它，避免又出现「常量加了但没人用」。
    """


    import re
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    PROFILE = ROOT / "homeos" / "frontend" / "src" / "studio" / "authoring" / "plan" / "region-lighting-profile.ts"
    REGION = ROOT / "homeos" / "frontend" / "src" / "studio" / "authoring" / "plan" / "region-lights.ts"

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
        check("顶端膝点函数存在", "function brightnessTopKnee" in source)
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
    main()


def _scene_version_gate() -> None:
    """场景版本闸门自检：客户端上报的 ``schemaVersion`` 只能落在受支持区间。

    钉住的缺陷：``_schema_version()`` 曾把任意整数直接落库 —— 旧客户端可以把 1 写进
    默认 8 的库，两次保存后同一项目的版本会来回抖。这里断言四类输入的实际去向。
    """


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.studio.studio3d import versioning
    from homeos.backend.api.platform.http.errors import BusinessException


    def main() -> None:
        # 当前版本原样通过。
        check("当前版本通过", versioning.resolve_scene_version({"schemaVersion": 8}, 8) == 8)

        # 未带版本 / 非法类型：回落到调用方给的 fallback（旧行为不变）。
        check("缺字段回落", versioning.resolve_scene_version({}, 8) == 8)
        check("字符串回落", versioning.resolve_scene_version({"schemaVersion": "8"}, 8) == 8)
        check("布尔不当作整数", versioning.resolve_scene_version({"schemaVersion": True}, 8) == 8)

        # 支持区间外一律拒绝，且错误类型是业务异常（前端能拿到稳定错误体）。
        for bad in (1, 7, 9, 99):
            try:
                versioning.resolve_scene_version({"schemaVersion": bad}, 8)
            except BusinessException as error:
                check(f"v{bad} 被拒绝", "场景版本" in str(error))
            else:
                raise AssertionError(f"v{bad} 应被拒绝却通过了")

        # 迁移链：当前没有存量旧版本，空链必须明说而不是静默升级。
        try:
            versioning.migrate_scene({}, 7)
        except versioning.UnsupportedSceneVersion:
            check("缺迁移实现即拒绝", True)
        else:
            raise AssertionError("缺迁移实现时应拒绝")

        # 迁移链能逐级推进（用临时迁移验证机制本身）。
        versioning.MIGRATIONS[7] = lambda scene: {**scene, "migrated": True}
        try:
            migrated = versioning.migrate_scene({}, 7)
            check("迁移链逐级推进", migrated.get("migrated") is True)
        finally:
            versioning.MIGRATIONS.pop(7, None)

        report("场景版本闸门自检通过")
    main()


def _spiral_stairs_registry() -> None:
    """旋转楼梯：资产、注册表、材质槽与生成表必须四处一致。

    回归背景：`spiral-stairs`（三种主题材质）。这类「新模型」最容易漏的不是模型文件，
    而是散落在四处的注册点：

    1. 资产目录里要有 `<中文名>.glb` / `<中文名>-lite.glb`；
    2. `model-asset-folders.ts` 的 id 表要有它（否则生成器扫不到）；
    3. `item-catalog.ts` 要有尺寸/名称/图标，且 `stairItemTypeSet` 要包含它（否则落位当作普通家具）；
    4. `model-material-roles.ts` 的三个材质槽名必须**逐字等于** GLB 里的 `materials[].name`
       （槽名错一个字符，整件模型就是默认灰）。

    任何一处漏了，表现都是「卡片能拖、落地是灰盒子」或「没有接触阴影」，很难从界面上看出根因。
    """


    import json
    import re
    import struct
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    FRONTEND = ROOT / "homeos" / "frontend"
    MODEL_DIR = FRONTEND / "public" / "static" / "models" / "library" / "家居" / "建筑与交通"
    CATALOG = FRONTEND / "src" / "studio" / "authoring" / "items" / "item-catalog.ts"
    FOLDERS = FRONTEND / "src" / "studio" / "authoring" / "loaders" / "external-models" / "model-asset-folders.ts"
    ROLES = FRONTEND / "src" / "studio" / "authoring" / "materials" / "model-material-roles.ts"
    GENERATED = (
        FRONTEND / "src" / "studio" / "authoring" / "loaders" / "external-models" / "model-file-names.generated.ts"
    )
    DESCRIPTORS = (
        FRONTEND / "src" / "studio" / "authoring" / "loaders" / "external-models" / "model-geometry-fixes.ts"
    )

    ITEM_TYPE = "spiral-stairs"
    DISPLAY_NAME = "旋转楼梯"


    def _read(path: Path) -> str:
        check(f"存在 {path.name}", path.is_file(), str(path))
        return path.read_text(encoding="utf-8")


    def glb_material_names(path: Path) -> list[str]:
        """读 GLB 的 JSON 块，取出 `materials[].name`（浏览器端按名字匹配材质槽）。"""
        data = path.read_bytes()
        magic, version, _length = struct.unpack_from("<III", data, 0)
        check(f"{path.name} 是 GLB", magic == 0x46546C67 and version == 2, f"magic={magic:#x} version={version}")
        chunk_length, chunk_type = struct.unpack_from("<II", data, 12)
        check(f"{path.name} 首块是 JSON", chunk_type == 0x4E4F534A, hex(chunk_type))
        payload = json.loads(data[20 : 20 + chunk_length].decode("utf-8"))
        return [str(material.get("name") or "") for material in payload.get("materials", [])]


    def test_assets() -> None:
        for suffix in ("", "-lite"):
            path = MODEL_DIR / f"{DISPLAY_NAME}{suffix}.glb"
            check(f"资产存在 {path.name}", path.is_file(), str(path))
        full_materials = glb_material_names(MODEL_DIR / f"{DISPLAY_NAME}.glb")
        lite_materials = glb_material_names(MODEL_DIR / f"{DISPLAY_NAME}-lite.glb")
        check("完整模型有三个材质", len(full_materials) == 3, repr(full_materials))
        check("lite 与完整模型材质一致", sorted(full_materials) == sorted(lite_materials), repr(lite_materials))
        check(
            "材质名带 spiral-stairs 前缀",
            all(name.startswith("spiral-stairs") for name in full_materials),
            repr(full_materials),
        )


    def test_folder_registry() -> None:
        source = _read(FOLDERS)
        architecture = re.search(r"'home/architecture':\s*\[(.*?)\]", source, re.DOTALL)
        check("找到建筑与交通分组", architecture is not None)
        assert architecture is not None
        check(f"分组登记了 {ITEM_TYPE}", f"'{ITEM_TYPE}'" in architecture.group(1))


    def test_item_catalog() -> None:
        source = _read(CATALOG)
        entry = re.search(rf"'{re.escape(ITEM_TYPE)}':\s*\{{(.*?)\}},", source, re.DOTALL)
        check(f"item-catalog 有 {ITEM_TYPE}", entry is not None)
        assert entry is not None
        block = entry.group(1)
        check("名称是旋转楼梯", f"name: '{DISPLAY_NAME}'" in block, block[:120])
        check("有图标", "glyph:" in block, block[:120])
        check("有高度", re.search(r"height:\s*3\.72", block) is not None, block[:160])
        stair_set = re.search(r"stairItemTypeSet = new Set\(\[(.*?)\]\)", source, re.DOTALL)
        check("找到 stairItemTypeSet", stair_set is not None)
        assert stair_set is not None
        check("阶梯集合包含它", f"'{ITEM_TYPE}'" in stair_set.group(1), stair_set.group(1))


    def test_descriptor() -> None:
        source = _read(DESCRIPTORS)
        entry = re.search(rf"'{re.escape(ITEM_TYPE)}':\s*\{{(.*?)\n  \}},", source, re.DOTALL)
        check("外部模型描述符存在", entry is not None)
        assert entry is not None
        block = entry.group(1)
        check("lite 走 modelAssetUrl", "modelAssetUrl('spiral-stairs', 'lite')" in block, block[:200])
        check("full 走 fallbackUrl", "modelAssetUrl('spiral-stairs', 'full')" in block, block[:200])
        check("保留原点", "preserveOrigin: true" in block, block[:200])
        check("登记了 scaleBasis", re.search(r"scaleBasis:\s*\[2,\s*3\.72,\s*2\]", block) is not None, block[:200])


    def test_material_roles() -> None:
        source = _read(ROLES)
        check("角色映射归 stair", re.search(rf"'{re.escape(ITEM_TYPE)}':\s*'stair'", source) is not None)
        slot_block = re.search(rf"'{re.escape(ITEM_TYPE)}':\s*\{{(.*?)\n  \}},", source, re.DOTALL)
        check("材质槽表存在", slot_block is not None)
        assert slot_block is not None
        declared = dict(re.findall(r"'([^']+)':\s*'([^']+)'", slot_block.group(1)))
        check("三个槽位齐全", set(declared.values()) == {"tread", "frame", "handrail"}, repr(declared))
        materials = glb_material_names(MODEL_DIR / f"{DISPLAY_NAME}.glb")
        check(
            "槽名与 GLB 材质名逐字一致",
            set(declared) == set(materials),
            f"槽={sorted(declared)} GLB={sorted(materials)}",
        )


    def test_generated_table() -> None:
        source = _read(GENERATED)
        check("生成表登记了中文名", f"'{ITEM_TYPE}': '{DISPLAY_NAME}'" in source)


    def main() -> int:
        test_assets()
        test_folder_registry()
        test_item_catalog()
        test_descriptor()
        test_material_roles()
        test_generated_table()
        report("旋转楼梯注册")
        return 0
    main()


def _route_signature() -> None:
    """路由签名自检：依赖里的 ``*args / **kwargs`` 一律不允许当请求参数。

    背景（真实事故）：把 ``Annotated[User, Depends(...)]`` 类型的聚合别名直接传给
    ``Depends()``（``Depends(OwnerOnlyUser)``）时，FastAPI 取不到可调用签名，会兜底成
    ``(*args, **kwargs)``，于是这条路由凭空多出两个**必填 query 参数** ``args`` /
    ``kwargs`` —— 所有调用都会 422「字段 (args) 不能为空」。

    这种错在 typecheck / ruff / biome 里全都看不见（类型完全合法），只有真打一次接口
    才会暴露。这里把「有没有 args/kwargs 形状的请求参数」做成可执行断言，并把本轮新增
    的关键路由一起钉住，防止注册漏掉。
    """


    import importlib
    import pkgutil
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    import homeos.backend.api.modules as api_pkg
    from homeos.backend.api.modules.studio.routers import interaction3d as interaction3d_api

    #: 出现在请求参数里就说明依赖签名被兜底了。
    _BOGUS_PARAMS = frozenset({"args", "kwargs"})

    #: 本轮新增的路由：必须真实存在（拼错前缀 / 忘记 include 都能被这条抓住）。
    REQUIRED_ROUTES = (
        ("/setup/discovery/subnets", "GET"),
        ("/setup/discovery/homeassistant", "GET"),
        ("/setup/discovery/homeassistant/cancel", "POST"),
        ("/setup/discovery/homeassistant/test-and-sync", "POST"),
        ("/agent/model/test", "POST"),
        ("/agent/wake-words/{voice_device_id}", "PUT"),
        ("/backups/stats", "GET"),
        ("/auth/profile", "PATCH"),
        ("/auth/profile/avatar", "PATCH"),
    )


    def _routers() -> list[Any]:
        """收集所有暴露 ``router`` 的 API 模块（含交互 3D 数据面）。"""
        found: list[Any] = [interaction3d_api.router]
        for module_info in pkgutil.walk_packages(api_pkg.__path__, prefix=f"{api_pkg.__name__}."):
            module = importlib.import_module(module_info.name)
            for attr in ("router", "runtime_router", "wecom_router"):
                router = getattr(module, attr, None)
                if router is not None and hasattr(router, "routes"):
                    found.append(router)
        return found


    def _bad_params(dependant: Any, sink: list[str]) -> None:
        """递归收集依赖树里 ``args`` / ``kwargs`` 形状的请求参数。"""
        for field in (*dependant.query_params, *dependant.body_params, *dependant.path_params):
            if field.name in _BOGUS_PARAMS:
                sink.append(field.name)
        for sub in dependant.dependencies:
            _bad_params(sub, sink)


    def main() -> int:
        routers = _routers()
        total = 0
        offenders: list[str] = []
        seen: set[tuple[str, str]] = set()
        for router in routers:
            prefix = str(getattr(router, "prefix", "") or "")
            for route in getattr(router, "routes", []):
                dependant = getattr(route, "dependant", None)
                if dependant is None:
                    continue
                total += 1
                bad: list[str] = []
                _bad_params(dependant, bad)
                raw_path = str(getattr(route, "path", ""))
                # ``APIRouter.add_api_route`` 已经把 router prefix 拼进 route.path；只有确实没带前缀时才补，否则会拼成 ``/setup/discovery/setup/discovery/...``。
                path = raw_path if not prefix or raw_path.startswith(prefix) else prefix.rstrip("/") + raw_path
                methods = sorted(str(m) for m in (getattr(route, "methods", None) or []))
                for method in methods:
                    seen.add((path, method))
                if bad:
                    offenders.append(f"{methods} {path} → {sorted(set(bad))}")
        check("扫描到路由", total > 200, f"仅 {total} 条，路由器收集可能漏了")
        check("无依赖签名兜底的 args/kwargs 参数", not offenders, "；".join(offenders[:5]))

        missing = [f"{method} {path}" for path, method in REQUIRED_ROUTES if (path, method) not in seen]
        check("本轮新增路由均已注册", not missing, "；".join(missing))

        report("路由签名", f"（{total} 条路由）")
        return 0
    main()


def _studio3d_light_ranges_and_glb_099() -> None:
    """0.9.9 对齐：柔光 PATCH 乐观冲突/裁剪/归档、GLB 结构边界与模型列表额度。"""

    import hashlib
    import json
    import struct
    import tempfile
    from pathlib import Path
    from types import SimpleNamespace

    from fastapi import HTTPException
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.studio.routers import studio3d as studio3d_api
    from homeos.backend.api.modules.studio.studio3d import draft_repository, service
    from homeos.backend.api.modules.studio.studio3d.cleanup import is_template_scene
    from homeos.backend.api.modules.studio.studio3d.lighting import (
        LIGHT_REGION_LIMIT,
        light_region_key,
        reconcile_light_regions,
        valid_light_region_overrides,
    )
    from homeos.backend.api.modules.studio.studio3d.model_glb import validate_glb
    from homeos.backend.api.modules.studio.studio3d.models import (
        MAX_LIBRARY_BYTES,
        MAX_MODEL_BYTES,
        validate_restored_models,
    )
    from homeos.backend.api.modules.studio.studio3d.projects import schema as _studio_schema  # pyright: ignore[reportUnusedImport]  # noqa: F401
    from homeos.backend.api.modules.studio.studio3d.schemas import StudioLightRangesUpdate
    from homeos.backend.api.platform.database import models as _models  # pyright: ignore[reportUnusedImport]  # noqa: F401
    from homeos.backend.api.platform.database.database import Base

    check("模板户型识别", is_template_scene({"interaction3dSource": "template"}) is True)
    check("普通户型不误判为模板", is_template_scene({"floors": []}) is False)

    desc1 = {"shape": "circle", "width": 3, "depth": 3, "rotation": 0, "softness": 0.5}
    desc1b = {**desc1, "width": 4}
    desc2 = {"shape": "square", "width": 2, "depth": 2, "rotation": 15, "softness": 0.4}
    key1 = light_region_key("floor-1", "light-1")
    key2 = light_region_key("floor-1", "light-2")
    missing_key = light_region_key("floor-1", "missing")

    archive_over_limit = {light_region_key("f", f"i{index}"): None for index in range(LIGHT_REGION_LIMIT + 1)}
    check(
        "柔光范围超过 1024 条被拒",
        valid_light_region_overrides(archive_over_limit, allow_default=True) is False,
    )
    _, trimmed_archive = reconcile_light_regions({}, archive_over_limit, set())
    check("归档回收裁剪至上限", len(trimmed_archive) == LIGHT_REGION_LIMIT, str(len(trimmed_archive)))

    with tempfile.TemporaryDirectory() as raw:
        engine = create_engine(f"sqlite:///{Path(raw) / 'studio.db'}")
        Base.metadata.create_all(engine)
        scene = {
            "floors": [
                {
                    "id": "floor-1",
                    "scene": {
                        "items": [
                            {"id": "light-1", "type": "downlight"},
                            {"id": "light-2", "type": "downlight"},
                        ]
                    },
                }
            ]
        }
        with Session(engine) as session:
            inserted = draft_repository.insert_initial(
                session,
                revision=7,
                schema_version=8,
                scene_json=draft_repository.encode_scene(scene),
                updated_at="2026-01-01 00:00:00",
                updated_by=None,
            )
            session.commit()
            check("种子草稿写入", inserted is True)

            result = service.update_light_ranges(
                session,
                SimpleNamespace(id=None),
                StudioLightRangesUpdate(changes={key1: desc1}, base={}),
            )
            check("PATCH 保存递增 revision", result["revision"] == 8, str(result))
            check("PATCH 返回合并后的 overrides", result["overrides"][key1] == desc1)
            check("PATCH 首次保存归档为空", result["archive"] == {})

            no_change = service.update_light_ranges(
                session,
                SimpleNamespace(id=None),
                StudioLightRangesUpdate(changes={key1: desc1}, base={key1: desc1}),
            )
            check("相同值不递增 revision", no_change["revision"] == 8, str(no_change))

            try:
                service.update_light_ranges(
                    session,
                    SimpleNamespace(id=None),
                    StudioLightRangesUpdate(changes={key1: desc1b}, base={}),
                )
                raise AssertionError("base 不一致应冲突")
            except HTTPException as error:
                check("base 冲突返回 409", error.status_code == 409)
                check(
                    "base 冲突文案对齐",
                    error.detail == "这盏灯的照射范围已在其他页面修改，请重新载入后调整。",
                    str(error.detail),
                )

            try:
                service.update_light_ranges(
                    session,
                    SimpleNamespace(id=None),
                    StudioLightRangesUpdate(changes={missing_key: desc1}, base={}),
                )
                raise AssertionError("场景中不存在的灯具键应被拒")
            except HTTPException as error:
                check("无效灯具键返回 409", error.status_code == 409)
                check(
                    "无效灯具键文案对齐",
                    error.detail == "灯具已移动或移除，请重新载入户型后调整。",
                    str(error.detail),
                )

            second = service.update_light_ranges(
                session,
                SimpleNamespace(id=None),
                StudioLightRangesUpdate(changes={key2: desc2}, base={}),
            )
            check("第二盏灯保存成功", second["revision"] == 9, str(second))

            snapshot = draft_repository.read_snapshot(session)
            check("草稿快照可读", snapshot is not None)
            assert snapshot is not None
            overrides_in_scene = snapshot.scene.get("lightRegionOverrides", {})
            next_scene = {
                "floors": [
                    {
                        "id": "floor-1",
                        "scene": {"items": [{"id": "light-1", "type": "downlight"}]},
                    }
                ],
                "lightRegionOverrides": overrides_in_scene,
            }
            moved = draft_repository.update_with_cas(
                session,
                expected_revision=9,
                revision=10,
                schema_version=8,
                scene_json=draft_repository.encode_scene(next_scene),
                updated_at="2026-01-01 00:01:00.000000",
                updated_by=None,
            )
            session.commit()
            check("模拟灯具移除写回草稿", moved is True)

            archived = service.update_light_ranges(
                session,
                SimpleNamespace(id=None),
                StudioLightRangesUpdate(changes={key1: desc1b}, base={key1: desc1}),
            )
            check("移除灯具的旧范围进入归档", archived["archive"].get(key2) == desc2, str(archived))
            check("仍存在灯具的范围正常更新", archived["overrides"].get(key1) == desc1b)
            check("归档后 revision 继续递增", archived["revision"] == 11, str(archived))
        engine.dispose()

    # /models 额度字段：maxBytes 是整库总量，maxUploadBytes 是单文件上限
    fake_request = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                studio_models=SimpleNamespace(list_models=list, total_bytes=lambda: 0)
            )
        )
    )
    listed = studio3d_api.list_studio3d_models(fake_request, None)  # type: ignore[arg-type]
    check("模型列表 maxBytes 使用库总量常量", listed["maxBytes"] == MAX_LIBRARY_BYTES)
    check("模型列表 maxUploadBytes 使用单文件上限常量", listed["maxUploadBytes"] == MAX_MODEL_BYTES)
    check("两个额度字段口径不同", listed["maxBytes"] != listed["maxUploadBytes"])

    # GLB 结构校验：合法最小模型通过；循环节点 / bufferView 越界 / 非有限顶点被拒
    def make_glb(gltf: dict, bin_payload: bytes = b"") -> bytes:
        json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
        json_bytes += b" " * (-len(json_bytes) % 4)
        padded_bin = bin_payload + b"\0" * (-len(bin_payload) % 4)
        total = 12 + 8 + len(json_bytes) + (8 + len(padded_bin) if padded_bin else 0)
        output = struct.pack("<4sII", b"glTF", 2, total)
        output += struct.pack("<II", len(json_bytes), 0x4E4F534A) + json_bytes
        if padded_bin:
            output += struct.pack("<II", len(padded_bin), 0x004E4942) + padded_bin
        return output

    def minimal_gltf() -> dict:
        return {
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"mesh": 0}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
            "accessors": [
                {
                    "bufferView": 0,
                    "componentType": 5126,
                    "count": 3,
                    "type": "VEC3",
                    "min": [0, 0, 0],
                    "max": [1, 1, 0],
                }
            ],
            "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 36}],
            "buffers": [{"byteLength": 36}],
        }

    valid_bin = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    valid_glb = make_glb(minimal_gltf(), valid_bin)
    summary = validate_glb(valid_glb, max_bytes=MAX_MODEL_BYTES)
    check("最小合法 GLB 通过", summary.triangles == 1 and summary.nodes == 1, str(summary))

    def rejects_glb(buffer: bytes) -> bool:
        try:
            validate_glb(buffer, max_bytes=MAX_MODEL_BYTES)
        except Exception:
            return True
        return False

    cycle_gltf = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"children": [1]}, {"children": [0]}],
    }
    check("GLB 节点循环被拒", rejects_glb(make_glb(cycle_gltf)))
    out_of_bounds = minimal_gltf()
    out_of_bounds["bufferViews"][0]["byteLength"] = 999
    check("GLB bufferView 越界被拒", rejects_glb(make_glb(out_of_bounds, valid_bin)))
    bad_accessor = minimal_gltf()
    bad_accessor["accessors"][0]["bufferView"] = 9
    check("GLB accessor 引用越界被拒", rejects_glb(make_glb(bad_accessor, valid_bin)))
    non_finite_bin = struct.pack("<9f", float("nan"), 0, 0, 1, 0, 0, 0, 1, 0)
    check("GLB 非有限顶点值被拒", rejects_glb(make_glb(minimal_gltf(), non_finite_bin)))

    # 恢复前模型库预检：合法库通过，缺文件/缺引用/摘要不符中止
    with tempfile.TemporaryDirectory() as raw:
        staging = Path(raw)
        model_dir = staging / "modules" / "interaction3d" / "models"
        model_dir.mkdir(parents=True)
        asset_id = "a" * 32
        digest = hashlib.sha256(valid_glb).hexdigest()
        (model_dir / f"{asset_id}.glb").write_bytes(valid_glb)
        (model_dir / "library.json").write_text(
            json.dumps(
                {
                    "models": [
                        {
                            "assetId": asset_id,
                            "name": "测试模型",
                            "bytes": len(valid_glb),
                            "createdAt": 0,
                            "sha256": digest,
                            "triangles": 1,
                            "images": 0,
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )
        validate_restored_models(staging, {asset_id})
        check("模型库恢复预检通过", True)
        try:
            validate_restored_models(staging, {"b" * 32})
            raise AssertionError("缺少被引用模型应中止恢复")
        except ValueError:
            check("缺少被引用模型中止恢复", True)
        (model_dir / f"{asset_id}.glb").write_bytes(valid_glb[:-1])
        try:
            validate_restored_models(staging, {asset_id})
            raise AssertionError("模型大小不符应中止恢复")
        except ValueError:
            check("模型文件大小不一致中止恢复", True)

    report("柔光范围与 GLB 0.9.9 对齐")


def _frontend_contract_099() -> None:
    """0.9.9 对齐：前端来源切换、扫地机位置参数、共享柔光编辑与原生设备材质接线。"""

    from pathlib import Path

    from ops.checks.selftests._selftest_harness import ROOT, check, report

    def source(relative: str) -> str:
        path = ROOT / relative
        check(f"存在 {relative}", path.is_file(), str(path))
        return path.read_text(encoding="utf-8")

    vacuum = source("homeos/frontend/src/studio/runtime/devices/vacuum/vacuum-position.ts")
    for token in ("haSource", "projectId", "componentId", "bindingId", "haEpoch", "204", "roborockPolling"):
        check(f"扫地机位置前端包含 {token}", token in vacuum)

    runtime = source("homeos/frontend/src/studio/runtime/core/runtime.ts")
    for token in ("expectedHaSource", "HA_SOURCE_SWITCHED_MESSAGE", "source-changed", "abort"):
        check(f"运行时来源切换链路包含 {token}", token in runtime)

    stage = source("homeos/frontend/src/studio/runtime/core/stage/index.ts")
    for token in ("updateVacuumHaSession", "haSource", "haEpoch", "trackedHaSource"):
        check(f"舞台来源生命周期包含 {token}", token in stage)

    shared = source("homeos/frontend/src/studio/shared/scene/studio-light-ranges.ts")
    check("共享柔光通道名对齐", "'ha-bridge-studio-light-ranges'" in shared)
    check("共享柔光提供 BroadcastChannel 工厂", "BroadcastChannel" in shared)
    check("共享柔光提供范围合并原语", "export function resolveLightRanges" in shared)

    range_editor = source("homeos/frontend/src/studio/runtime/config/light-range-editor.ts")
    for token in (
        "data-precise",
        "data-height",
        "data-scope-option",
        "data-edit-scope",
        "share-legacy",
        "isLegacyRange",
        "simulateLighting",
        "heightDetails.open = true",
        "从本层地面算起 · ",
        "拖动中心十字移动光区。",
        "当前楼层暂无可编辑灯具，请切换楼层。",
    ):
        check(f"柔光范围编辑器对齐 {token}", token in range_editor)

    stage_refresh = source("homeos/frontend/src/studio/runtime/core/stage/refresh.ts")
    for token in (
        "sharedLightRanges",
        "simulateLighting: sharedLightRanges != null",
        "isLegacyRange: (key: string) =>",
        "shared: true",
        "keys: changedKeys",
        "applySharedStageLightRanges(",
        "sharedLightRanges: structuredClone(deps.mountOptions.sharedLightRanges)",
    ):
        check(f"舞台柔光范围会话包含 {token}", token in stage_refresh)

    range_dialog = source("homeos/frontend/src/studio/runtime/config/range-dialog.ts")
    for token in ("patchStudioLightRanges", "base", "changes", "studioLightRangeChannel", "409"):
        check(f"柔光弹窗 PATCH 合约包含 {token}", token in range_dialog)

    studio_api = source("homeos/frontend/src/studio/shared/api/studio.ts")
    check("前端 domain API 走 PATCH /studio3d/light-ranges", "apiPatch" in studio_api and "'/studio3d/light-ranges'" in studio_api)

    lighting = source("homeos/frontend/src/studio/authoring/editor/lighting.ts")
    for token in (
        "open-drawing-light-ranges",
        "edit-drawing-fixture-range",
        "studioLightRangeChannel",
        "applySharedLightRangeUpdate",
        "export function applySharedLightRangeUpdate",
    ):
        check(f"绘制页柔光入口联动包含 {token}", token in lighting)

    render = source("homeos/frontend/src/studio/authoring/render/render.ts")
    for token in (
        "get sharedLightRanges()",
        "adoptSharedLightRanges(payload",
        "isSharedLightRangesMode",
        "sharedLightRanges: true",
    ):
        check(f"渲染宿主共享柔光对齐包含 {token}", token in render)

    stage_runtime = source("homeos/frontend/src/studio/runtime/core/stage/index.ts")
    for token in (
        "studioLightRangeChannel",
        "adoptSharedLightRanges",
        "sharedLightRangeChannelHandle?.close()",
    ):
        check(f"舞台共享柔光广播清理包含 {token}", token in stage_runtime)

    update_plan = source("homeos/frontend/src/studio/bridge/scene/update-plan.ts")
    for token in ("export function matchesStudioWrite", "export function savedLightRangesOnlyChanged"):
        check(f"保存回执核对原语包含 {token}", token in update_plan)

    persistence = source("homeos/frontend/src/studio/authoring/app/persistence.ts")
    for token in (
        "matchesStudioWrite({ revision: requestRevision, scene: saveRequest.scene }, verifiedPayload)",
        "status !== 409",
        "savedLightRangesOnlyChanged(previousBaselineScene, latestPayload.scene)",
        "adoptSharedLightRangeBaseline(runtime, latestPayload)",
        "previousLightRegionOverrides",
        "applySharedLightRangeUpdate(runtime)",
    ):
        check(f"保存链路柔光冲突对齐包含 {token}", token in persistence)

    stage_delivery = source("homeos/backend/api/modules/studio/interaction3d/stage_delivery.py")
    for token in ("allow_shared_light_ranges", 'command["sharedLightRanges"] = True'):
        check(f"后端 /current 共享柔光标记包含 {token}", token in stage_delivery)
    interaction3d_resources = source("homeos/backend/api/modules/studio/routers/interaction3d_resources.py")
    for token in ("is_template_scene", "allow_shared_light_ranges=not is_template_scene(reference)"):
        check(f"后端 /current 模板守卫包含 {token}", token in interaction3d_resources)

    repair = source("homeos/frontend/src/studio/platform/navigation/binding-repair.ts")
    for token in ("diagnostics: true", "configurationIssues"):
        check(f"绑定修复诊断链路包含 {token}", token in repair)

    native = source("homeos/frontend/src/studio/authoring/materials/natural-wood/native-materials.ts")
    for token in (
        "'airer'",
        "'fan'",
        "'speaker'",
        "'camera'",
        "'presence'",
        "'heating-boiler'",
        "'bath-heater'",
        "createNativeDeviceMaterial",
        "tagMaterialThemeSlot",
        "'appliance'",
        "naturalWoodKind",
    ):
        check(f"原生设备材质模块包含 {token}", token in native)
    for relative in (
        "homeos/frontend/src/studio/authoring/items/builders/sanitary.ts",
        "homeos/frontend/src/studio/authoring/items/models.ts",
        "homeos/frontend/src/studio/authoring/loaders/security-models.ts",
    ):
        check(f"{Path(relative).name} 接入 createNativeDeviceMaterial", "createNativeDeviceMaterial" in source(relative))

    static_key = source("homeos/frontend/src/studio/authoring/materials/static-material-key.ts")
    for token in ("hbMaterialSlot", "naturalWoodKind", "naturalWoodSourceRole"):
        check(f"静态材质缓存 key 包含 {token}", token in static_key)

    studio_backend = source("homeos/backend/api/modules/studio/routers/studio3d.py")
    check("模板场景柔光保存被拒文案存在", "模板户型的照射范围在当前控件中保存。" in studio_backend)

    report("前端与后端接线 0.9.9 对齐")


def _scene_cleanup_contract() -> None:
    """场景快照清理契约：引用保护 / 缓冲期 / keep / 租约 / 数据库异常 fail-closed。"""
    import json
    import os
    from pathlib import Path as _Path
    from tempfile import TemporaryDirectory

    from sqlalchemy import create_engine, text
    from sqlalchemy.exc import SQLAlchemyError
    from sqlalchemy.orm import Session

    from homeos.backend.api.modules.studio.studio3d.scene_cleanup import (
        SCENE_BUFFER_SECONDS,
        prune_after_edit,
        prune_scene_snapshots,
    )
    from ops.checks.selftests._selftest_harness import check

    class FakeSettings:
        def __init__(self, data_dir: str) -> None:
            self.data_dir = data_dir

    class BrokenSession:
        def execute(self, *_args, **_kwargs):
            raise SQLAlchemyError("simulated database failure")

    def scene_id(index: int) -> str:
        return f"{index:032x}"

    def make_db(scene_ref: str | None = None, *, draft_scene_ref: str | None = None, bad_json: bool = False) -> Session:
        engine = create_engine("sqlite://")
        with engine.begin() as conn:
            conn.execute(
                text(
                    "CREATE TABLE project_drafts ("
                    "project_id TEXT PRIMARY KEY, revision INTEGER, document_json TEXT NOT NULL)"
                )
            )
            conn.execute(
                text(
                    "CREATE TABLE studio_drafts ("
                    "id INTEGER PRIMARY KEY, revision INTEGER, schema_version INTEGER, scene_json TEXT, updated_at TEXT)"
                )
            )
            if scene_ref is not None:
                doc = {"scene": {"sceneId": scene_ref}}
                conn.execute(
                    text("INSERT INTO project_drafts (project_id, revision, document_json) VALUES (:id, 1, :doc)"),
                    {"id": "p1", "doc": "{broken" if bad_json else json.dumps(doc)},
                )
            if draft_scene_ref is not None:
                conn.execute(
                    text(
                        "INSERT INTO studio_drafts VALUES (1, 1, 1, :scene, '2026-01-01T00:00:00+00:00')"
                    ),
                    {"scene": json.dumps({"sceneId": draft_scene_ref})},
                )
        return Session(engine)

    now = 2_000_000_000.0
    with TemporaryDirectory() as tmp:
        scenes = _Path(tmp) / "modules" / "interaction3d" / "scenes"
        scenes.mkdir(parents=True)
        settings = FakeSettings(tmp)

        def add_scene(sid: str, age: float) -> _Path:
            path = scenes / f"{sid}.json"
            path.write_text("{}", encoding="utf-8")
            os.utime(path, (now - age, now - age))
            return path

        # 1) 数据库缺失 fail-closed
        missing_db = add_scene(scene_id(1), 10_000)
        check("database=None 时 fail-closed 不删除", prune_scene_snapshots(settings, now=now, database=None, keep=0) == [])
        check("fail-closed 后快照仍在", missing_db.exists())

        # 2) 项目草稿 / 当前户型草稿引用的快照受保护
        referenced_project = add_scene(scene_id(2), 10_000)
        referenced_current = add_scene(scene_id(3), 10_000)
        unreferenced = add_scene(scene_id(4), 10_000)
        db = make_db(scene_ref=scene_id(2), draft_scene_ref=scene_id(3))
        removed = prune_scene_snapshots(settings, now=now, database=db, keep=0)
        check("引用保护：项目草稿引用不删", referenced_project.exists())
        check("引用保护：当前户型草稿引用不删", referenced_current.exists())
        check("无引用快照被回收", unreferenced.exists() is False and scene_id(4) in removed)

        # 3) 缓冲期内不清理
        fresh = add_scene(scene_id(5), SCENE_BUFFER_SECONDS - 5)
        removed = prune_scene_snapshots(settings, now=now, database=db, keep=0)
        check("缓冲期内新快照保留", fresh.exists() and scene_id(5) not in removed)
        os.utime(fresh, (now - SCENE_BUFFER_SECONDS - 1, now - SCENE_BUFFER_SECONDS - 1))
        prune_scene_snapshots(settings, now=now, database=db, keep=0)
        check("超出缓冲期后可回收", fresh.exists() is False)

        # 4) keep 保留最近 N 份（默认 5 份语义）：清空前面用例留下的快照后单独构造 8 份
        for stale in list(scenes.glob("*.json")) + list(scenes.glob(".lease-*")):
            stale.unlink(missing_ok=True)
        kept = []
        for index in range(10, 18):
            kept.append((index, add_scene(scene_id(index), 10_000 - index)))
        removed = prune_scene_snapshots(settings, now=now, database=db)
        check(
            "keep 默认只回收超出最近 5 份的旧快照",
            all((scene_id(index) in removed) == (index < 13) for index, _ in kept),
            ",".join(removed),
        )
        check("最新 5 份仍在", all(path.exists() for index, path in kept if index >= 13))

        # 5) 租约保护与过期回收
        leased = add_scene(scene_id(30), 50_000)
        marker = scenes / f".lease-{scene_id(30)}"
        marker.write_text("", encoding="utf-8")
        os.utime(marker, (now - 100, now - 100))
        check("有效租约保护快照", scene_id(30) not in prune_scene_snapshots(settings, now=now, database=db, keep=0))
        check("有效租约下快照仍在", leased.exists())
        os.utime(marker, (now - 90_000, now - 90_000))
        prune_scene_snapshots(settings, now=now, database=db, keep=0)
        check("租约过期后回收", leased.exists() is False)

        # 6) 草稿 JSON 损坏 / 数据库异常 fail-closed
        survivor = add_scene(scene_id(40), 10_000)
        broken_db = make_db(scene_ref=scene_id(41), bad_json=True)
        check("草稿 JSON 损坏 fail-closed", prune_scene_snapshots(settings, now=now, database=broken_db, keep=0) == [])
        check("草稿损坏时快照不删", survivor.exists())

        class FakeAppState:
            def __init__(self) -> None:
                self.settings = settings
                self.database = type("Db", (), {"session_factory": lambda _self: _BrokenCtx()})()

        class _BrokenCtx:
            def __enter__(self):
                return BrokenSession()

            def __exit__(self, *_args):
                return False

        class FakeApp:
            state = FakeAppState()

        check("读取数据库异常时 prune_after_edit 不删", prune_after_edit(FakeApp) == [])
        check("异常路径快照仍在", survivor.exists())
    report("场景清理契约")


def _go2rtc_validation_samples() -> None:
    """go2rtc 地址校验前后端共享样例：后端归一器接受/拒绝与前端预校验同口径。"""
    import json

    from homeos.backend.api.platform.http.go2rtc_target import normalize_go2rtc_target
    from ops.checks.selftests._selftest_harness import ROOT, check

    samples = json.loads((ROOT / "ops" / "contracts" / "go2rtc_samples.json").read_text(encoding="utf-8"))
    for value in samples["valid"]:
        try:
            target = normalize_go2rtc_target(value)
            check(f"合法地址归一为 ws/wss：{value}", target.startswith(("ws://", "wss://")))
        except ValueError as error:
            raise AssertionError(f"合法 go2rtc 地址被后端拒绝：{value}（{error}）") from error
    for value in samples["invalid"]:
        try:
            normalize_go2rtc_target(value)
        except ValueError:
            continue
        raise AssertionError(f"非法 go2rtc 地址被后端放行：{value}")
    report("go2rtc 共享样例")


def _studio3d_100_port() -> None:
    """1.0.0 户型：弧墙校验、地面 wallEdge、旧客户端缺能力头时 412。"""

    from fastapi import HTTPException

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.studio.studio3d.geometry_rules import validate_floor_regions
    from homeos.backend.api.modules.studio.studio3d.service import _assert_save_capabilities
    from homeos.backend.api.modules.studio.studio3d.studio_draft import validate_studio_scene

    wall = {
        "id": "w1",
        "start": {"x": 0, "y": 0},
        "end": {"x": 200, "y": 0},
        "thickness": 0.12,
        "arcBulge": 0.3,
    }
    scene = {"walls": [wall], "calibration": {"pixelsPerMeter": 100}, "items": []}
    normalized = validate_studio_scene(scene)
    check("弧墙草稿通过校验", abs(normalized["walls"][0]["arcBulge"] - 0.3) < 1e-9)
    tiny = validate_studio_scene({**scene, "walls": [{**wall, "arcBulge": 1e-7}]})
    check("近零曲率删除 arcBulge", "arcBulge" not in tiny["walls"][0])

    from homeos.backend.api.platform.http.errors import BusinessException

    def _rejects(call, status=422) -> bool:
        try:
            call()
        except HTTPException as error:
            return error.status_code == status
        except BusinessException as error:
            return getattr(error, "status_code", 422) == status
        return False

    check(
        "弧墙曲率超限拒绝",
        _rejects(lambda: validate_studio_scene({**scene, "walls": [{**wall, "arcBulge": 1.2}]})),
    )
    check(
        "旧客户端缺弧墙能力头返回 412",
        _rejects(lambda: _assert_save_capabilities(scene, {}), 412),
    )
    _assert_save_capabilities(scene, {"X-Studio-Wall-Arcs": "1", "X-Studio-Curtain-Arcs": "1", "X-Studio-Height-Bases": "1"})
    check("带齐能力头允许保存弧墙", True)

    region = {
        "id": "r1",
        "finish": "wood",
        "outline": [
            {"x": 0, "y": 0, "wallEdge": {"wallId": "w1", "startT": 0, "endT": 1, "side": 1}},
            {"x": 200, "y": 0},
            {"x": 200, "y": 120},
            {"x": 0, "y": 120},
        ],
        "holes": [],
    }
    validate_floor_regions({"floors": [{"id": "f1", "name": "1层", "floorRegions": [region]}]})
    check("地面 wallEdge 合法值通过", True)
    check(
        "地面 wallEdge 非法 side 拒绝",
        _rejects(
            lambda: validate_floor_regions(
                {
                    "floors": [
                        {
                            "id": "f1",
                            "name": "1层",
                            "floorRegions": [
                                {
                                    **region,
                                    "outline": [
                                        {
                                            "x": 0,
                                            "y": 0,
                                            "wallEdge": {"wallId": "w1", "startT": 0, "endT": 1, "side": 2},
                                        },
                                        {"x": 200, "y": 0},
                                        {"x": 200, "y": 120},
                                    ],
                                }
                            ],
                        }
                    ]
                }
            )
        ),
    )
    report("户型 1.0.0 弧墙与分区")


def main() -> int:
    _baked_surface_program()
    _floor_tone_by_style()
    _region_highlight_shoulder()
    _scene_version_gate()
    _spiral_stairs_registry()
    _route_signature()
    _studio3d_light_ranges_and_glb_099()
    _frontend_contract_099()
    _scene_cleanup_contract()
    _go2rtc_validation_samples()
    _studio3d_100_port()
    report("场景与 3D 契约")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
