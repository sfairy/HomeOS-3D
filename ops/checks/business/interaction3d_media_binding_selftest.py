#!/usr/bin/env python3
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

from __future__ import annotations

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


def command(**overrides) -> Interaction3dControlRequest:
    payload = {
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


if __name__ == '__main__':
    raise SystemExit(main())
