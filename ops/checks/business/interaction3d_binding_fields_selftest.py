#!/usr/bin/env python3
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

from __future__ import annotations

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


if __name__ == '__main__':
    raise SystemExit(main())
