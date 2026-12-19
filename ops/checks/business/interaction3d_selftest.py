#!/usr/bin/env python3
"""interaction3d_binding_fields、interaction3d_media_binding 的业务自检（合并模块）。

由 2 个原 *_selftest.py 合并而来：interaction3d_binding_fields, interaction3d_media_binding。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from _selftest_harness import report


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


    from _selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from fastapi import HTTPException

    from homeos.backend.src.modules.interaction3d import device, door_opener, window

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

    from _selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.src.modules.interaction3d.api import (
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

    from _selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from fastapi import HTTPException

    from homeos.backend.src.modules.interaction3d.config_ctx import ValidationContext
    from homeos.backend.src.modules.interaction3d.config_sections import (
        validate_environment_section,
        validate_light_combinations,
    )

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
            True,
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
        True,
    )
    report("3D 交互聚焦视角")


def main() -> int:
    _interaction3d_binding_fields()
    _interaction3d_media_binding()
    _interaction3d_focus_config()
    report("3D 交互")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
