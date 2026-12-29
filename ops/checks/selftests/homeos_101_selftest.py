"""1.0.1 迁移后端回归自检（不依赖真实数据库 / HA）。"""

from __future__ import annotations

from pydantic import ValidationError

from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path
from ops.checks.selftests._selftest_harness import report as finish_report


def report(name: str) -> None:
    check(name, True)


def main() -> int:
    ensure_repo_on_path()
    from homeos.backend.api.modules.dashboard.panel.action_rules import valid_action_data, valid_entity_id
    from homeos.backend.api.modules.dashboard.panel.schema import CustomPopup
    from homeos.backend.api.modules.home_assistant.ha.integration.cover_learning import CoverWatches
    from homeos.backend.api.modules.home_assistant.ha.integration.cover_travel import (
        TravelRun,
        automatic_duration,
        learn,
        profile,
        valid_learning,
    )
    from homeos.backend.api.modules.studio.interaction3d.config.lights import validate_light_combinations
    from homeos.backend.api.modules.studio.interaction3d.config_ctx import ValidationContext
    from homeos.backend.api.modules.studio.interaction3d.config_diagnostics import check_configuration
    from homeos.backend.api.modules.studio.studio3d.material_themes import SLOT_FIELDS, normalize_theme
    from homeos.backend.api.platform.contracts.api_payloads import ProjectDraftUpdate

    # 1. 组合弹窗分页
    popup = CustomPopup.model_validate(
        {
            "id": "popup_living",
            "name": "客厅",
            "layout": {"rows": 3, "columns": 3},
            "pages": [{"id": "page_1", "name": "主控"}, {"id": "page_2", "name": "灯光"}],
            "modules": [
                {"id": "motion_living", "type": "light", "entityId": "light.living", "pageId": "page_1"},
                {"id": "motion_dining", "type": "light", "entityId": "light.dining", "pageId": "page_2"},
            ],
        }
    )
    assert [page.name for page in popup.pages or []] == ["主控", "灯光"]
    dumped = popup.model_dump(by_alias=True, exclude_none=True)
    assert dumped["modules"][0]["pageId"] == "page_1"
    for payload in (
        {"id": "popup_x", "name": "X", "pages": [], "modules": []},
        {"id": "popup_x", "name": "X", "pages": [{"id": "p1", "name": "A"}], "modules": [{"id": "m1", "entityId": "light.a"}]},
    ):
        try:
            CustomPopup.model_validate(payload)
            raise AssertionError("invalid popup accepted")
        except ValidationError:
            pass
    update = ProjectDraftUpdate.model_validate(
        {"revision": 1, "popupPagesSupported": True, "document": {}},
    )
    assert update.popup_pages_supported is True
    assert ProjectDraftUpdate.model_validate({"revision": 1, "document": {}}).popup_pages_supported is False
    report("组合弹窗分页 schema")

    # 2. 独立动作参数
    assert valid_action_data("input_number", "set_value", {"value": 12.5})
    assert not valid_action_data("input_number", "set_value", {"value": True})
    assert valid_action_data("input_select", "select_option", {"option": "影院"})
    assert not valid_action_data("input_select", "select_option", {})
    assert valid_action_data("timer", "start", {"duration": 30})
    assert not valid_action_data("timer", "start", {"duration": 0})
    assert valid_action_data("automation", "trigger", {"skip_condition": True})
    assert not valid_action_data("script", "turn_on", {"value": 1})
    assert valid_entity_id("virtual.light.office")
    assert not valid_entity_id("bad entity")
    report("独立动作参数规则")

    # 3. 分段窗帘 / 行走行 import
    from homeos.backend.api.modules.studio.studio3d.studio_draft import has_curtain_bends

    assert has_curtain_bends(
        {
            "floors": [
                {
                    "scene": {
                        "items": [
                            {"type": "curtain", "curtainShape": "l", "curtainBends": {"left": {"distance": 20}}}
                        ]
                    }
                }
            ]
        }
    )
    assert not has_curtain_bends({"floors": [{"scene": {"items": [{"type": "curtain", "curtainBends": {}}]}}]})
    report("分段窗帘守卫")

    # 4. 材质主题玻璃槽位
    assert "buildingGlass" in SLOT_FIELDS
    assert SLOT_FIELDS["buildingGlass"] == {"color"}
    material_store = type("M", (), {"get": lambda self, _key: None})()
    theme = normalize_theme(
        {"name": "玻璃主题", "baseStyle": "default", "slots": {"buildingGlass": {"color": "#AABBCC"}}},
        materials=material_store,  # type: ignore[arg-type]
    )
    assert theme["slots"]["buildingGlass"]["color"] == "#aabbcc"
    try:
        normalize_theme(
            {"name": "玻璃主题", "baseStyle": "default", "slots": {"buildingGlass": {"textureId": None}}},
            materials=material_store,  # type: ignore[arg-type]
        )
        raise AssertionError("textureId accepted on buildingGlass")
    except Exception as error:
        assert getattr(error, "status_code", None) == 422
    report("建筑玻璃材质槽位")

    # 5. 灯光组合 v2
    lights = [
        {"id": "light_1", "floorId": "floor_1"},
        {"id": "light_2", "floorId": "floor_1"},
        {"id": "light_3", "floorId": "floor_1"},
        {"id": "light_4", "floorId": "floor_1"},
        {"id": "light_5", "floorId": "floor_1"},
        {"id": "light_6", "floorId": "floor_1"},
        {"id": "light_7", "floorId": "floor_1"},
    ]
    combo = {
        "id": "light-combo:combo_1",
        "floorId": "floor_1",
        "memberIds": [f"light_{i}" for i in range(1, 7)],
        "adjustTurnsOn": False,
        "x": 10,
        "y": 20,
        "height": 1.2,
        "size": 44,
        "iconSize": 26,
        "hitSize": 44,
        "icon": "mdi:lightbulb-group",
        "clickAction": "focus",
    }
    validate_light_combinations(ValidationContext(), {"lights": lights, "lightCombinations": [combo]})
    for bad in (
        dict(combo, memberIds=[f"light_{i}" for i in range(1, 8)]),
        dict(combo, memberIds=["light_1"]),
        dict(combo, adjustTurnsOn="yes"),
        dict(combo, memberIds=["light_1", "light_2"], floorId="floor_2"),
    ):
        try:
            validate_light_combinations(ValidationContext(), {"lights": lights, "lightCombinations": [bad]})
            raise AssertionError("bad combination accepted")
        except Exception as error:
            assert getattr(error, "status_code", None) == 422
    report("灯光组合 v2 校验")

    # 6. 沉浸式 3D 配置
    scene_id = "0123456789abcdef0123456789abcdef"
    assert (
        check_configuration(
            {
                "sceneId": scene_id,
                "layoutMode": "fill",
                "immersiveMode": True,
                "immersiveScale": 125,
                "hideSidebarWhenZoomed": True,
                "hideIconsWhileRotating": True,
            }
        )
        == []
    )
    assert check_configuration({"sceneId": scene_id, "layoutMode": "fill", "immersiveMode": "yes"})
    assert check_configuration({"sceneId": scene_id, "layoutMode": "fill", "immersiveScale": 10})
    assert check_configuration({"sceneId": scene_id, "layoutMode": "fill", "hideSidebarWhenZoomed": 1})
    assert check_configuration({"sceneId": scene_id, "layoutMode": "free", "immersiveMode": True})
    report("沉浸式 3D 配置校验")

    # 7. 窗帘行程学习
    run = TravelRun()
    rows = [
        {"state": "closed", "last_updated": "2026-01-01T00:00:00+00:00", "attributes": {"current_position": 0}},
        {"state": "opening", "last_updated": "2026-01-01T00:00:01+00:00", "attributes": {"current_position": 0}},
        {"state": "opening", "last_updated": "2026-01-01T00:00:05+00:00", "attributes": {"current_position": 50}},
        {"state": "open", "last_updated": "2026-01-01T00:00:11+00:00", "attributes": {"current_position": 100}},
    ]
    sample = None
    for row in rows:
        result = run.feed(row)
        if result is not None:
            sample = result
    assert sample == ("open", 10.0, 1767225611.0), sample
    assert sample is not None
    data: dict = {}
    assert learn(data, sample)
    assert not learn(data, sample)
    assert profile(valid_learning(data)) == {"open": 10.0}
    ms = automatic_duration({}, "open_cover", 0, 100, profile(data), airer=False)
    assert ms == 10000.0
    ms_default = automatic_duration({}, "close_cover", 100, 0, {}, airer=False)
    assert ms_default == 20000.0
    report("窗帘行程学习与时长")

    # 8. 窗帘分类（梦幻帘 / 反轴）
    watches = CoverWatches()
    watches.classify(
        [
            {
                "bindings": {
                    "entity": {"entityId": "cover.living", "coverKind": "dream", "positionReversed": True}
                }
            },
            {"bindings": {"entity": {"entityId": "cover.airer", "coverKind": "airer"}}},
        ]
    )
    assert "cover.living" in watches and "cover.living" in watches.dream
    assert "cover.living" in watches.inverse
    assert "cover.airer" in watches and "cover.airer" not in watches.inverse
    report("窗帘类型分类与 Watch 配置")

    finish_report("HomeOS 1.0.1 移植回归")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
