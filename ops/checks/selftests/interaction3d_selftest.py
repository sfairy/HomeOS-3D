#!/usr/bin/env python3
"""interaction3d_binding_fields、interaction3d_media_binding 的业务自检（合并模块）。

由 2 个原 *_selftest.py 合并而来：interaction3d_binding_fields, interaction3d_media_binding。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _interaction3d_binding_fields() -> None:
    """模型绑定控件「外观字段」白名单自检（开窗器 / 开门器 / 电脑屏幕图）。

    回归背景：前端打开「3D 交互」配置面板时，会把**所有**绑定模型的条目统一规整一遍
    （``config-ui/.../panel-sections.ts``），补写 ``size / visible / icon / clickAction /
    iconSize``；拖拽与相机编辑再写 ``hitSize`` / ``focusCamera``。后端字段白名单若不含它们，
    **不是丢弃而是整份仪表盘保存 422**，用户只看到「设备配置无效」，无法定位。

    钉住两颗钉子：

    - 外观字段必须被接受（缺一个就复现同一故障）；
    - 白名单仍然有效（未知键、越界数值、非法枚举、坏相机必须拒绝）。

    电脑屏幕图另有一处历史形状差异：早期是裸字符串 ``user:<32hex>``，编辑器写的是
    ``{"assetId": "user:<32hex>"}`` —— 两种都要接受，且对象不许夹带额外键。
    """


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from fastapi import HTTPException

    from homeos.backend.api.modules.studio.interaction3d import device, door_opener, window

    ASSET_ID = 'user:' + 'a' * 32


    def _rejects(call, label):
        """断言 ``call`` 抛 422；返回是否确实被拒（供 check 统计）。"""
        try:
            call()
        except HTTPException as error:
            return error.status_code == 422
        return False


    def _window_item(**extra):
        return {'id': 'w1', 'floorId': 'floor-1', 'modelId': 'window:w-1:sash-1', **extra}


    def _door_item(**extra):
        return {'id': 'd1', 'floorId': 'floor-1', 'modelId': 'door:main', 'entityId': 'switch.men', **extra}


    def test_window_accepts_appearance_fields() -> None:
        window.validate_window_bindings(
            [
                _window_item(
                    entityId='cover.kai_chuang',
                    clickAction='focus',
                    visible=True,
                    hitSize=60,
                    iconSize=32,
                )
            ]
        )
        check('窗扇：外观字段全接受', True)
        check('窗扇：entityId 在字段集里', 'entityId' in window.WINDOW_BINDING_FIELDS)
        # 相机是对象，绝不能落进文本集合（dict 会被当字符串校验而必失败）
        check('窗扇：文本集合排除相机', 'focusCamera' not in window.WINDOW_TEXT_FIELDS)
        check('窗扇：文本集合排除尺寸', 'hitSize' not in window.WINDOW_TEXT_FIELDS)


    def test_window_still_rejects_bad_values() -> None:
        check('窗扇：未知键仍拒绝', _rejects(lambda: window.validate_window_bindings([_window_item(foo=1)]), 'unknown'))
        check(
            '窗扇：非法 clickAction 拒绝',
            _rejects(lambda: window.validate_window_bindings([_window_item(clickAction='nope')]), 'click'),
        )
        check(
            '窗扇：字符串 visible 拒绝',
            _rejects(lambda: window.validate_window_bindings([_window_item(visible='true')]), 'visible'),
        )
        check(
            '窗扇：坏相机拒绝',
            _rejects(lambda: window.validate_window_bindings([_window_item(focusCamera='x')]), 'camera'),
        )
        check(
            '窗扇：非法电机实体拒绝',
            _rejects(lambda: window.validate_window_bindings([_window_item(entityId='Not A Valid Id')]), 'entity'),
        )
        check(
            '窗扇：hitSize 越界拒绝',
            _rejects(lambda: window.validate_window_bindings([_window_item(hitSize=9999)]), 'hit'),
        )


    def test_door_opener_accepts_appearance_fields() -> None:
        door_opener.validate_door_opener_bindings(
            [
                _door_item(
                    clickAction='panel',
                    visible=True,
                    hitSize=80,
                    iconSize=40,
                )
            ]
        )
        check('开门器：外观字段全接受', True)
        check('开门器：文本集合排除相机', 'focusCamera' not in door_opener.DOOR_OPENER_TEXT_FIELDS)
        check('开门器：未知键仍拒绝', _rejects(lambda: door_opener.validate_door_opener_bindings([_door_item(foo=1)]), 'ok'))
        check(
            '开门器：非法 clickAction 拒绝',
            _rejects(lambda: door_opener.validate_door_opener_bindings([_door_item(clickAction='x')]), 'click'),
        )


    def test_computer_screen_image_shapes() -> None:
        def fail() -> None:
            raise HTTPException(422, 'invalid')

        # 对象形状（编辑器当前写法）
        payload = {'screenImage': {'assetId': ASSET_ID}}
        device._validate_computer_bindings(None, payload, fail)
        check('电脑屏幕图：对象形状接受并归一化', payload['screenImage'] == {'assetId': ASSET_ID})

        # 裸字符串（早期落库 / 旧备份）
        device._validate_computer_bindings(None, {'screenImage': ASSET_ID}, fail)
        check('电脑屏幕图：裸字符串兼容', True)

        check(
            '电脑屏幕图：坏 assetId 拒绝',
            _rejects(lambda: device._validate_computer_bindings(None, {'screenImage': {'assetId': 'bad'}}, fail), 'bad'),
        )
        check(
            '电脑屏幕图：对象夹带额外键拒绝',
            _rejects(
                lambda: device._validate_computer_bindings(
                    None, {'screenImage': {'assetId': ASSET_ID, 'evil': 1}}, fail
                ),
                'extra',
            ),
        )


    def main() -> int:
        test_window_accepts_appearance_fields()
        test_window_still_rejects_bad_values()
        test_door_opener_accepts_appearance_fields()
        test_computer_screen_image_shapes()
        report('3D 交互绑定外观字段')
        return 0
    main()


def _interaction3d_media_binding() -> None:
    """3D 交互媒体控件「绑定身份」匹配自检。

    电视 / 投影仪的弹窗会把「哪一条绑定」写进 ``bindingId`` / ``bindingFloorId`` /
    ``bindingModelId``，后端 ``_match_media_bindings`` 靠这三件事在同一个实体绑了多台
    模型时收窄到唯一一条。

    回归背景：3D 舞台在「设备」大类里给条目 id 加了 ``<deviceKind>:`` 前缀（舞台内部
    定位键）。旧版运行时把那串**带前缀**的 id 原样当绑定 id 发上来，与 ``binding.id``
    逐字比对永远落空 —— 于是弹窗里点开关机/上一集/暂停/下一集恒定 403，界面显示
    「此电源实体未配置到当前电视。」（文案在讲电源，实际是绑定 id 对不上）。

    这里同时钉住两颗钉子：

    - 前端契约：绑定 id 是裸的；
    - 后端兜底：页面缓存里还没换掉的旧运行时带前缀来，也必须能匹配上。
    """


    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.studio.routers.interaction3d import (
        Interaction3dControlRequest,
        _bare_binding_id,
        _match_media_bindings,
    )

    BINDING = {
        'id': '71c40352-b1c4-41a6-be4e-ce8d8b90885a',
        'entityId': 'media_player.xiaomi_tv',
        'powerEntityId': 'switch.xiaomi_tv_power',
        'floorId': 'floor-1',
        'modelId': 'item-1',
    }


    def command(**overrides: Any) -> Interaction3dControlRequest:
        # ``data`` 字段是对象，所以载荷字典不能标成 ``dict[str, str]``；用 ``dict[str, Any]`` 描述「字段名 → 任意值」的覆盖写法。
        payload: dict[str, Any] = {
            'domain': 'switch',
            'service': 'turn_on',
            'entityId': 'switch.xiaomi_tv_power',
            'deviceKind': 'television',
            'bindingId': BINDING['id'],
            'bindingFloorId': BINDING['floorId'],
            'bindingModelId': BINDING['modelId'],
        }
        payload.update(overrides)
        return Interaction3dControlRequest(**payload)


    def test_bare_binding_id_matches() -> None:
        check('裸绑定 id：开机匹配', len(_match_media_bindings([BINDING], command())) == 1)


    def test_prefixed_binding_id_matches() -> None:
        """旧运行时（页面缓存里未更新）发 ``television:<id>``，不能因为前缀吃 403。"""
        prefixed = command(bindingId=f"television:{BINDING['id']}")
        check('带前缀绑定 id：开机仍匹配', len(_match_media_bindings([BINDING], prefixed)) == 1)


    def test_prefixed_binding_id_matches_media_command() -> None:
        """播放类命令按媒体实体匹配；绑定 id 前缀同样要剥掉。"""
        media_command = command(
            domain='media_player',
            service='media_pause',
            entityId=BINDING['entityId'],
            bindingId=f"television:{BINDING['id']}",
        )
        check('带前缀绑定 id：暂停仍匹配', len(_match_media_bindings([BINDING], media_command)) == 1)


    def test_power_command_uses_power_entity() -> None:
        """开了独立电源开关的电视：开关机必须打 `powerEntityId`，打媒体实体就不算匹配。"""
        wrong_target = command(entityId=BINDING['entityId'])
        check('开关机打媒体实体：不匹配', _match_media_bindings([BINDING], wrong_target) == [])
        check(
            '开关机打电源实体：匹配',
            len(_match_media_bindings([BINDING], command(entityId=BINDING['powerEntityId']))) == 1,
        )


    def test_identity_still_narrows() -> None:
        """身份收窄不能被前缀兜底稀释：楼栋/模型对不上仍然拒绝。"""
        wrong_model = command(bindingModelId='item-other')
        check('模型 id 不符：不匹配', _match_media_bindings([BINDING], wrong_model) == [])
        wrong_floor = command(bindingFloorId='floor-other')
        check('楼层 id 不符：不匹配', _match_media_bindings([BINDING], wrong_floor) == [])
        wrong_binding = command(bindingId='0' * 32)
        check('绑定 id 不符：不匹配', _match_media_bindings([BINDING], wrong_binding) == [])


    def test_bare_binding_id_never_truncates() -> None:
        """没有前缀的裸 id 原样返回 —— 不能按 ``deviceKind`` 长度盲切。"""
        check('裸 id 原样保留', _bare_binding_id(BINDING['id'], 'television') == BINDING['id'])
        check('空值安全', _bare_binding_id('', 'television') == '' and _bare_binding_id(None, '') == '')
        check(
            '别家前缀不误剥',
            _bare_binding_id('speaker:abc', 'television') == 'speaker:abc',
        )


    def main() -> int:
        test_bare_binding_id_matches()
        test_prefixed_binding_id_matches()
        test_prefixed_binding_id_matches_media_command()
        test_power_command_uses_power_entity()
        test_identity_still_narrows()
        test_bare_binding_id_never_truncates()
        report('3D 交互媒体绑定身份')
        return 0
    main()


def _interaction3d_focus_config() -> None:
    """全设备聚焦视角配置校验：壁挂炉 / 排气扇 / 开窗器 / 开门器 / 灯光组合。

    回归背景：这些集合在前端配置面板里都能写 ``focusCamera``，多楼层换算与保存链路
    必须保证合法相机契约（``validate_camera``）被接受、坏相机结构被 422 拒绝——
    漏掉任一集合的白名单或校验，用户保存时要么整份 422，要么静默丢弃聚焦视角。
    """

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from fastapi import HTTPException

    from homeos.backend.api.modules.studio.interaction3d.config import (
        validate_environment_section,
        validate_light_combinations,
    )
    from homeos.backend.api.modules.studio.interaction3d.config_ctx import ValidationContext

    camera = {"mode": "orthographic", "zoom": 1, "target": [0, 0, 0], "position": [0, 1, 2]}
    bad_camera = {"mode": "orthographic", "zoom": 1, "target": [0, 0, 0]}

    def _rejects(call) -> bool:
        try:
            call()
        except HTTPException as error:
            return error.status_code == 422
        return False

    valid_environment = {
        "heatingBoilers": [
            {
                "id": "boiler-1",
                "floorId": "floor-1",
                "modelId": "model-boiler",
                "label": "壁挂炉",
                "entityId": "climate.boiler",
                "deviceId": "dev-1",
                "deviceName": "壁挂炉",
                "clickAction": "focus",
                "focusCamera": camera,
            }
        ],
        "exhaustFans": [
            {
                "id": "exhaust-1",
                "floorId": "floor-1",
                "modelId": "model-exhaust",
                "label": "排气扇",
                "entityId": "switch.exhaust",
                "deviceId": "dev-2",
                "deviceName": "排气扇",
                "clickAction": "focus",
                "focusCamera": camera,
            }
        ],
        "windowOpeners": [
            {
                "id": "window-op-1",
                "floorId": "floor-1",
                "modelId": "window:w1:sash1",
                "label": "开窗器",
                "entityId": "switch.window",
                "focusCamera": camera,
            }
        ],
        "doorOpeners": [
            {
                "id": "door-op-1",
                "floorId": "floor-1",
                "modelId": "door:main",
                "label": "开门器",
                "entityId": "switch.door",
                "focusCamera": camera,
            }
        ],
    }
    validate_environment_section(ValidationContext(), {"environment": valid_environment})
    check("聚焦视角：环境集合合法 focusCamera 全接受", True)
    for collection in ("heatingBoilers", "exhaustFans", "windowOpeners", "doorOpeners"):
        bad_environment = {
            collection: [{**valid_environment[collection][0], "focusCamera": bad_camera}]
        }
        check(
            f"聚焦视角：{collection} 坏 focusCamera 拒绝",
            _rejects(
                lambda bad_environment=bad_environment: validate_environment_section(
                    ValidationContext(), {"environment": bad_environment}
                )
            ),
        )

    lights = [
        {"id": "light-1", "floorId": "floor-1"},
        {"id": "light-2", "floorId": "floor-1"},
    ]

    def _combination_properties(combination_camera: dict) -> dict:
        return {
            "lights": lights,
            "lightCombinations": [
                {
                    "id": "light-combo:test",
                    "floorId": "floor-1",
                    "label": "组合",
                    "memberIds": ["light-1", "light-2"],
                    "x": 0,
                    "y": 0,
                    "height": 1,
                    "size": 48,
                    "iconSize": 24,
                    "hitSize": 48,
                    "clickAction": "focus",
                    "focusCamera": combination_camera,
                }
            ],
        }

    validate_light_combinations(ValidationContext(), _combination_properties(camera))
    check("聚焦视角：灯光组合合法 focusCamera 接受", True)
    check(
        "聚焦视角：灯光组合坏 focusCamera 拒绝",
        _rejects(
            lambda: validate_light_combinations(ValidationContext(), _combination_properties(bad_camera))
        ),
    )
    report("3D 交互聚焦视角")


def _interaction3d_099_alignment() -> None:
    """0.9.9 对齐：字段级配置诊断、多问题收集、设备名修复与风扇/排风扇规则。"""

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from fastapi import HTTPException

    from homeos.backend.api.modules.studio.interaction3d.config_ctx import (
        TYPE_CONFIG_REASON,
        ValidationContext,
    )
    from homeos.backend.api.modules.studio.interaction3d.config_diagnostics import (
        check_configuration,
        configured_validate_config,
        diagnostic_payload,
    )
    from homeos.backend.api.modules.studio.studio3d.cleanup import propose_device_name_repairs
    from homeos.backend.api.platform.contracts.api_payloads import ProjectBindingCheckRequest
    from homeos.backend.api.platform.http.errors import BusinessException

    # scope 路径 / 标签（item 自动取 label 或 deviceName 截断 128）、异常恢复与类型错误登记
    ctx = ValidationContext()
    label = "F" * 200
    try:
        with ctx.scope("devices", "fans", 0, item={"deviceName": label}):
            try:
                with ctx.scope("reverseState"):
                    ctx.fail(reason="需要先配置方向实体。")
            except HTTPException as error:
                from typing import Any, cast

                configuration = cast(dict[str, Any], cast(dict[str, Any], error.detail)["configuration"])
                check(
                    "scope 拼接字段级 path",
                    configuration["path"] == ["devices", "fans", 0, "reverseState"],
                    str(configuration),
                )
                check("scope 自动取 deviceName 截断 128", configuration["label"] == "F" * 128)
                check("fail 保留明确原因", configuration["reason"] == "需要先配置方向实体。")
            check("内层 scope 退出后恢复路径", ctx.path == ("devices", "fans", 0), str(ctx.path))
            check("内层 scope 退出后恢复标签", ctx.label == "F" * 128)
    except AssertionError:
        raise
    check("外层 scope 退出后恢复空路径", ctx.path == () and ctx.label == "")

    findings: list[dict] = []
    diagnostic_ctx = ValidationContext(findings)
    with (
        diagnostic_ctx.scope("environment", "fans", 1, item={"label": "书房风扇"}),
        diagnostic_ctx.scope("extraControls", 2),
    ):
        raise TypeError("bad type")
    check(
        "scope 捕获 TypeError 记录为类型错误 finding",
        findings == [
            {
                "path": ["environment", "fans", 1, "extraControls", 2],
                "label": "书房风扇",
                "reason": TYPE_CONFIG_REASON,
            }
        ],
        str(findings),
    )

    # 保存路径：materialThemeId 不再是裸 422，422 detail.configuration 带路径与原因
    try:
        configured_validate_config({"materialThemeId": "bad"})
        raise AssertionError("非法 materialThemeId 应被拒绝")
    except BusinessException as error:
        check("保存路径 422 状态", error.status_code == 422)
        detail = error.detail or {}
        check("保存路径保留配置错误码", detail.get("code") == "INTERACTION3D_CONFIG_INVALID")
        configuration = detail.get("configuration") or {}
        check(
            "materialThemeId 字段级路径",
            configuration.get("path") == ["materialThemeId"],
            str(configuration),
        )
        check(
            "materialThemeId 明确原因",
            configuration.get("reason") == "材质主题编号无效，请重新选择主题。",
        )
        check(
            "保存路径带分区响应头",
            (error.headers or {}).get("x-homeos-config-scope") == "appearance",
            str(error.headers),
        )

    # 多问题收集：外观分区 + 环境分区同时报出字段级 path/label/reason
    fan = {
        "id": "fan-1",
        "floorId": "floor-1",
        "modelId": "fan:model-1",
        "label": "客厅风扇",
        "x": 0,
        "y": 0,
        "size": 40,
        "entityId": "fan.living",
        "extraControls": [
            {"type": "switch", "label": "摇头", "entityId": "switch.fan_osc"},
        ],
        "runEntityId": "fan.not_added",
    }
    payload = diagnostic_payload(
        {
            "materialThemeId": "bad",
            "environment": {"fans": [fan]},
        }
    )
    check("诊断接口 valid=false", payload["valid"] is False)
    diagnostic_findings = payload["findings"]
    check(
        "诊断同时收集外观与环境两处问题",
        len(diagnostic_findings) >= 2,
        str(diagnostic_findings),
    )
    check(
        "诊断包含 materialThemeId 路径",
        any(item.get("path") == ["materialThemeId"] for item in diagnostic_findings),
        str(diagnostic_findings),
    )
    fan_problem = next(
        (
            item
            for item in diagnostic_findings
            if item.get("path") == ["environment", "fans", 0, "runEntityId"]
        ),
        None,
    )
    check("风扇 runEntityId 路径对齐", fan_problem is not None, str(diagnostic_findings))
    check("风扇问题带条目 label", fan_problem and fan_problem.get("label") == "客厅风扇")
    check(
        "风扇 runEntityId 原因明确",
        fan_problem and "附加功能" in str(fan_problem.get("reason")),
        str(fan_problem),
    )
    check("诊断非对象配置", check_configuration([])[0]["reason"] == "3D 控件设置需要是对象。")

    collected: list[dict] = []
    configured_validate_config(
        {"materialThemeId": "bad", "environment": {"fans": [fan]}},
        findings=collected,
    )
    check(
        "findings 模式收集多个问题而不中断",
        len(collected) == len(diagnostic_findings),
        f"{len(collected)} vs {len(diagnostic_findings)}",
    )

    # 风扇 reverseState 需要 directionEntityId；排风扇有 entityId 必须先绑定 deviceId
    reverse_fan = {
        **fan,
        "runEntityId": "",
        "reverseState": "on",
    }
    reverse_findings: list[dict] = []
    configured_validate_config({"environment": {"fans": [reverse_fan]}}, findings=reverse_findings)
    check(
        "风扇有 reverseState 时要求 directionEntityId",
        any(
            item.get("path") == ["environment", "fans", 0, "reverseState"]
            for item in reverse_findings
        ),
        str(reverse_findings),
    )
    exhaust_fan = {
        "id": "ex-1",
        "floorId": "floor-1",
        "modelId": "fan:model-2",
        "label": "卫生间排气扇",
        "x": 0,
        "y": 0,
        "size": 30,
        "entityId": "switch.exhaust",
    }
    exhaust_findings: list[dict] = []
    configured_validate_config(
        {"environment": {"exhaustFans": [exhaust_fan]}},
        findings=exhaust_findings,
    )
    exhaust_problem = next(
        (
            item
            for item in exhaust_findings
            if item.get("path") == ["environment", "exhaustFans", 0, "deviceId"]
        ),
        None,
    )
    check(
        "排风扇有 entityId 时必须有 deviceId",
        exhaust_problem is not None,
        str(exhaust_findings),
    )
    check("排风扇原因明确", exhaust_problem and "设备" in str(exhaust_problem.get("reason")))

    # 通用家电：按条目带 index 与截断后的 label 定位
    fridge = {
        "id": "fridge-1",
        "floorId": "floor-1",
        "modelId": "fridge:model-1",
        "deviceId": "device-1",
        "deviceName": "冰" * 200,
        "label": "厨房冰箱",
    }
    fridge_findings: list[dict] = []
    configured_validate_config({"devices": {"fridges": [fridge]}}, findings=fridge_findings)
    fridge_problem = next(
        (
            item
            for item in fridge_findings
            if item.get("path") == ["devices", "fridges", 0]
        ),
        None,
    )
    check(
        "通用家电字段错误带 devices/集合/条目路径",
        fridge_problem is not None,
        str(fridge_findings),
    )
    check("通用家电错误带条目 label", fridge_problem and fridge_problem.get("label") == "厨房冰箱")

    # deviceName 修复提案：主设备 128、extraDevices 256
    repair_props = {
        "environment": {
            "fans": [
                {
                    "id": "fan-1",
                    "deviceName": "A" * 200,
                    "extraDevices": [{"deviceId": "d-2", "deviceName": "B" * 300}],
                }
            ]
        }
    }
    repair_issues = list(
        propose_device_name_repairs(
            repair_props,
            {"componentId": "component-1", "componentLabel": "3D 交互"},
        )
    )
    check("deviceName 修复产出 2 条提案", len(repair_issues) == 2, str(repair_issues))
    main_issue = next(item for item in repair_issues if item.get("sourceDeviceId") is None)
    extra_issue = next(item for item in repair_issues if item.get("sourceDeviceId") == "d-2")
    check("主设备 deviceName 截断至 128", len(repair_props["environment"]["fans"][0]["deviceName"]) == 128)
    check(
        "附加设备 deviceName 截断至 256",
        len(repair_props["environment"]["fans"][0]["extraDevices"][0]["deviceName"]) == 256,
    )
    check("主设备修复提案 kind/collection 对齐", main_issue["kind"] == "deviceName" and main_issue["collection"] == ["environment", "fans"])
    check("主设备修复提案理由", "128" in main_issue["reason"])
    check("附加设备修复提案理由", "256" in extra_issue["reason"])

    request_payload = ProjectBindingCheckRequest(document={}, diagnostics=True)
    default_payload = ProjectBindingCheckRequest(document={})
    check("binding-check diagnostics 默认关闭", default_payload.diagnostics is False)
    check("binding-check diagnostics 可开启", request_payload.diagnostics is True)

    report("3D 配置诊断 0.9.9 对齐")


def _interaction3d_100_port() -> None:
    """1.0.0 标签高度：heightOffset / followFloor 合法组合与互斥。"""

    from fastapi import HTTPException

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.studio.interaction3d.config import validate_lights_section
    from homeos.backend.api.modules.studio.interaction3d.config_ctx import ValidationContext
    from homeos.backend.api.modules.studio.interaction3d.marker_height import valid_model_offset, validate_marker_height

    check("缺省偏移放行", valid_model_offset({}, -6, 20) is True)
    check("合法偏移放行", valid_model_offset({"heightOffset": 0.25}, -6, 20) is True)
    check("偏移与绝对高度互斥", valid_model_offset({"height": 1.2, "heightOffset": 0.1}, -6, 20) is False)

    def _rejects(call) -> bool:
        try:
            call()
        except HTTPException as error:
            return error.status_code == 422
        return False

    check(
        "followFloor 必须是布尔",
        _rejects(lambda: validate_marker_height({"followFloor": "yes"}, low=-6, high=20)),
    )
    light = {
        "id": "light-1",
        "floorId": "floor-1",
        "groupId": "group-1",
        "entityId": "light.hall",
        "label": "客厅灯",
        "x": 10,
        "y": 20,
        "height": 1.8,
        "size": 44,
        "icon": "mdi:lightbulb",
        "followFloor": True,
    }
    validate_lights_section(
        ValidationContext(),
        {"sceneId": "a" * 32, "baseLighting": {}, "lights": [light]},
    )
    from homeos.backend.api.modules.studio.interaction3d.climate import require_air_conditioner_model

    bath_scene = {
        "floors": [
            {
                "id": "floor-1",
                "scene": {"items": [{"id": "bath-1", "type": "bath-heater"}]},
            }
        ]
    }
    require_air_conditioner_model(
        [{"entityId": "climate.bath", "floorId": "floor-1", "modelId": "bath-1", "climateType": "bath-heater"}],
        "climate.bath",
        bath_scene,
    )
    check("浴霸绑定可关联浴霸模型", True)
    try:
        require_air_conditioner_model(
            [{"entityId": "climate.ac", "floorId": "floor-1", "modelId": "bath-1", "climateType": "air-conditioner"}],
            "climate.ac",
            bath_scene,
        )
        check("空调绑定不能关联浴霸模型", False)
    except HTTPException as error:
        check("空调绑定不能关联浴霸模型", error.status_code == 409)

    from homeos.backend.api.modules.studio.interaction3d.config_diagnostics import configured_validate_config

    configured_validate_config(
        {
            "sceneId": "a" * 32,
            "alternateAppearance": {
                "sceneStyle": "natural-wood",
                "materialThemeId": "",
                "backgroundTheme": "grid",
                "warmBackgroundTheme": "warm-sunlight",
            },
        }
    )
    check("日夜备用 3D 外观可保存", True)
    try:
        configured_validate_config(
            {
                "sceneId": "a" * 32,
                "alternateAppearance": {"sceneStyle": "neon", "backgroundTheme": "grid"},
            }
        )
        invalid_alternate_rejected = False
    except Exception as error:
        invalid_alternate_rejected = getattr(error, "status_code", None) == 422
    check("非法备用 3D 外观被拒绝", invalid_alternate_rejected)
    check("灯光标签跟随地面可保存", True)
    check(
        "灯光标签不能同时写高度与偏移",
        _rejects(
            lambda: validate_lights_section(
                ValidationContext(),
                {
                    "sceneId": "a" * 32,
                    "baseLighting": {},
                    "lights": [{**light, "heightOffset": 0.2}],
                },
            )
        ),
    )
    report("3D 交互 1.0.0 标签高度")


def main() -> int:
    _interaction3d_binding_fields()
    _interaction3d_media_binding()
    _interaction3d_focus_config()
    _interaction3d_099_alignment()
    _interaction3d_100_port()
    report("3D 交互")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
