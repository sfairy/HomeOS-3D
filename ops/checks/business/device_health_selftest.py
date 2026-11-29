#!/usr/bin/env python3

from __future__ import annotations

import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.domains.system.device_health import (
    MONITORED_ENTITY_FRAGMENTS,
    NON_DEVICE_DOMAINS,
    OFFLINE_STATES,
    SAMPLE_LIMIT,
    STATUS_DOMAINS,
    DeviceHealthService,
    device_key,
    is_offline_entity,
)

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败：{detail}")
    CHECKS.append(name)


class FakeStateStore:
    """只提供 `get_all()` 的最小状态库假件。"""

    def __init__(self, entities: list[dict[str, Any]]) -> None:
        self._entities = entities

    def get_all(self) -> list[dict[str, Any]]:
        return list(self._entities)


def entity(entity_id: str, state: str, name: str | None = None, device_id: str | None = None) -> dict[str, Any]:
    attributes: dict[str, Any] = {"friendly_name": name or entity_id}
    if device_id is not None:
        attributes["device_id"] = device_id
    return {"entity_id": entity_id, "state": state, "attributes": attributes}


def summary(entities: list[dict[str, Any]]) -> dict[str, Any]:
    return DeviceHealthService(FakeStateStore(entities)).get_summary()


def test_unknown_is_not_offline() -> None:
    """`unknown` 是「还没有状态」，不是「联系不上」。"""
    result = summary(
        [
            entity("light.a", "unknown"),
            entity("scene.mode", "unknown"),
            entity("light.b", "unavailable"),
        ]
    )
    offline = result["offline"]
    check("unknown 不算离线", offline["count"] == 1, f"count={offline['count']}")
    check(
        "只有 unavailable 的实体进入采样",
        [item["entityId"] for item in offline["samples"]] == ["light.b"],
        str(offline["samples"]),
    )
    check("OFFLINE_STATES 只含 unavailable", frozenset({"unavailable"}) == OFFLINE_STATES, str(OFFLINE_STATES))


def test_logic_entities_excluded() -> None:
    """场景 / 脚本 / 自动化 / input_* 没有「在线」概念，即使 unavailable 也不计入。"""
    logic = [
        entity("scene.away", "unavailable"),
        entity("script.reboot", "unavailable"),
        entity("automation.night", "unavailable"),
        entity("input_select.mode", "unavailable"),
        entity("input_boolean.guest", "unavailable"),
        entity("button.refresh", "unavailable"),
        entity("select.source", "unavailable"),
        entity("counter.visits", "unavailable"),
        entity("timer.boil", "unavailable"),
    ]
    for item in logic:
        domain = item["entity_id"].split(".", 1)[0]
        check(f"{domain} 在 NON_DEVICE_DOMAINS 里", domain in NON_DEVICE_DOMAINS, domain)

    result = summary([*logic, entity("switch.plug", "unavailable")])
    offline = result["offline"]
    check("逻辑实体不计入离线数", offline["count"] == 1, f"count={offline['count']}")
    check(
        "逻辑实体不出现在采样里",
        [item["entityId"] for item in offline["samples"]] == ["switch.plug"],
        str(offline["samples"]),
    )


def test_sensors_still_counted() -> None:
    """传感器是设备的观测面：掉线通常意味着设备不可达，必须保留。"""
    result = summary([entity("sensor.temp", "unavailable"), entity("binary_sensor.door", "unavailable")])
    check("传感器计入离线", result["offline"]["count"] == 2, str(result["offline"]))


def test_by_domain_matches_count() -> None:
    """`byDomain` 必须与计数自洽，且按数量降序。"""
    entities = [
        *[entity(f"sensor.s{i}", "unavailable") for i in range(5)],
        *[entity(f"switch.s{i}", "unavailable") for i in range(3)],
        entity("light.l0", "unavailable"),
        # 各种「不该算」的干扰项
        entity("scene.noise", "unavailable"),
        entity("light.unknown_one", "unknown"),
    ]
    offline = summary(entities)["offline"]

    check("计数是全量而非采样长度", offline["count"] == 9, f"count={offline['count']}")
    check("byDomain 求和等于 count", sum(item["count"] for item in offline["byDomain"]) == offline["count"])
    check(
        "byDomain 按数量降序",
        [item["domain"] for item in offline["byDomain"]] == ["sensor", "switch", "light"],
        str(offline["byDomain"]),
    )
    check(
        "byDomain 各域计数正确",
        [(item["domain"], item["count"]) for item in offline["byDomain"]]
        == [("sensor", 5), ("switch", 3), ("light", 1)],
        str(offline["byDomain"]),
    )


def test_samples_round_robin_across_domains() -> None:
    """采样必须跨域轮转：否则几十个传感器会把列表占满。"""
    entities = [entity(f"sensor.s{i:02d}", "unavailable") for i in range(20)]
    entities += [entity("switch.plug", "unavailable"), entity("light.bulb", "unavailable")]

    offline = summary(entities)["offline"]
    sampled_domains = {item["domain"] for item in offline["samples"]}

    check("采样长度不超过上限", len(offline["samples"]) <= SAMPLE_LIMIT, str(len(offline["samples"])))
    check("采样覆盖所有出现的域", sampled_domains == {"sensor", "switch", "light"}, str(sampled_domains))
    check("计数仍为全量", offline["count"] == 22, f"count={offline['count']}")


def test_samples_stable_and_short_list_kept_whole() -> None:
    """同样输入得到同样输出；不足上限时全部列出。"""
    entities = [entity("light.b", "unavailable"), entity("light.a", "unavailable")]
    first = summary(entities)["offline"]["samples"]
    second = summary(list(reversed(entities)))["offline"]["samples"]

    check(
        "采样按 entityId 排序（与输入顺序无关）", [i["entityId"] for i in first] == ["light.a", "light.b"], str(first)
    )
    check("两次调用结果一致", [i["entityId"] for i in first] == [i["entityId"] for i in second])


def test_firmware_updates_use_ha_convention() -> None:
    """固件更新沿用 HA 约定：update 域且 state 为 on/available。"""
    result = summary(
        [
            entity("update.hub", "on"),
            entity("update.cam", "available"),
            entity("update.off", "off"),
            entity("update.unknown", "unknown"),
        ]
    )
    firmware = result["firmwareUpdates"]
    check("只有 on/available 算有可用更新", firmware["count"] == 2, f"count={firmware['count']}")
    check(
        "采样只含有更新的实体",
        [item["entityId"] for item in firmware["samples"]] == ["update.cam", "update.hub"],
        str(firmware["samples"]),
    )


def test_empty_store_and_missing_attributes() -> None:
    """空状态库与缺 `friendly_name` 都不能抛错。"""
    empty = summary([])
    check("空状态库返回零计数", empty["offline"]["count"] == 0 and empty["firmwareUpdates"]["count"] == 0)
    check("空状态库返回空分解", empty["offline"]["byDomain"] == [])
    check("空状态库 totalEntities 为 0", empty["totalEntities"] == 0, str(empty["totalEntities"]))

    no_attributes = DeviceHealthService(FakeStateStore([{"entity_id": "light.x", "state": "unavailable"}]))
    result = no_attributes.get_summary()
    check("缺 attributes 时用 entity_id 兜底", result["offline"]["samples"][0]["name"] == "light.x")


def test_total_entities_is_denominator() -> None:
    """`totalEntities` 是面板 KPI 的分母，必须是**全部实体**而非离线数。

    它同时必须与「跳过无 entity_id 的行」口径一致：否则分母会虚高，
    「9 / 1084」这类比例就失去意义。
    """
    entities = [
        entity("light.a", "on"),
        entity("light.b", "unavailable"),
        entity("sensor.c", "on"),
        entity("scene.d", "unknown"),  # 逻辑实体：不计离线，但属于「全部实体」
        {"state": "on", "attributes": {}},  # 无 entity_id：连分母都不该进
    ]
    result = summary(entities)
    check("totalEntities 统计所有有 entity_id 的实体", result["totalEntities"] == 4, str(result["totalEntities"]))
    check("totalEntities 不等于离线数", result["offline"]["count"] == 1, str(result["offline"]["count"]))


def test_offline_counted_per_device() -> None:
    """离线按**设备**计数：一台设备多个实体全离线只算一次。

    这是面板数字成立的前提。此前按实体算，一台掉线的多传感器设备会贡献
    5~10 条，界面上写着「离线 131」而实际只有十几台设备连不上。
    """
    entities = [
        # 一台设备：开关 + 电量 + 信号，三个实体全 unavailable
        entity("switch.kettle", "unavailable", "电热水壶", device_id="dev-kettle"),
        entity("sensor.kettle_power", "unavailable", "水壶功率", device_id="dev-kettle"),
        entity("sensor.kettle_rssi", "unavailable", "水壶信号", device_id="dev-kettle"),
    ]
    offline = summary(entities)["offline"]
    check("三个实体同属一台设备时只计 1", offline["count"] == 1, f"count={offline['count']}")
    check("采样只出现一条代表实体", len(offline["samples"]) == 1, str(offline["samples"]))
    check(
        "代表实体优先可控域",
        offline["samples"][0]["entityId"] == "switch.kettle",
        str(offline["samples"]),
    )


def test_device_count_across_many_devices() -> None:
    """10 台设备 × 5 实体 = 50 条离线实体，设备数必须是 10。"""
    entities = []
    for device in range(10):
        for index in range(5):
            eid = f"switch.d{device}" if index == 0 else f"sensor.d{device}_{index}"
            entities.append(entity(eid, "unavailable", device_id=f"dev-{device}"))
    offline = summary(entities)["offline"]
    check("设备数按设备聚合", offline["count"] == 10, f"count={offline['count']}")
    check("byDomain 求和等于设备数", sum(item["count"] for item in offline["byDomain"]) == 10)


def test_entities_without_device_id_count_separately() -> None:
    """没有 `device_id` 的实体各自算一台（未进注册表的集成 / 模板实体）。

    把它们并成一台会把互不相关的故障混成一条 —— 排查时找不到源头。
    退化规则必须与前端 `groupOfflineByDevice` 一致，否则角标与诊断页数字对不上。
    """
    entities = [
        entity("sensor.template_a", "unavailable"),
        entity("sensor.template_b", "unavailable"),
        entity("light.no_device", "unavailable", device_id=""),
    ]
    offline = summary(entities)["offline"]
    check("无 device_id 时各自算一台", offline["count"] == 3, f"count={offline['count']}")


def test_logic_entities_do_not_inflate_device_count() -> None:
    """逻辑实体即使共享一个 device_id，也不该把设备数抬起来。"""
    entities = [
        entity("switch.real", "unavailable", device_id="dev-x"),
        entity("button.refresh", "unavailable", device_id="dev-x"),
        entity("scene.mode", "unavailable", device_id="dev-x"),
    ]
    offline = summary(entities)["offline"]
    check("逻辑实体被排除后设备数仍为 1", offline["count"] == 1, f"count={offline['count']}")


def test_status_scope_excludes_trackers_and_noise() -> None:
    """`device_tracker` 与监控噪声实体不算「离线设备」。

    前者是手机 / 人离开家的正常态，后者是设备自身的诊断读数（运行时长 / CPU / 计数）——
    把它们计进「离线」会让数字虚高，用户看到的就是快捷组角标 7、管家说 16。
    """
    entities = [
        entity("device_tracker.phone", "unavailable"),
        entity("sensor.router_uptime", "unavailable"),
        entity("sensor.tv_consumption", "unavailable"),
        entity("sensor.plug_num", "unavailable"),
        entity("sensor.temp", "unavailable"),
    ]
    offline = summary(entities)["offline"]
    check("只保留真正的传感器", offline["count"] == 1, f"count={offline['count']}")
    check(
        "采样里只剩 sensor.temp",
        [item["entityId"] for item in offline["samples"]] == ["sensor.temp"],
        str(offline["samples"]),
    )


def test_scope_parity_with_frontend() -> None:
    """域白名单与噪声片段必须与前端 `kernel/device-group.ts` 逐项相等。

    这两张表决定「离线 7」这个数字。两边各改一边就会分叉，而分叉的表现是
    「快捷组角标与管家 / 诊断页给出两个数」—— 用户没法判断哪个是真的。
    """
    frontend = Path(__file__).resolve().parents[3] / 'homeos/frontend/src/kernel/device-group.ts'
    if not frontend.exists():  # 只检出后端时跳过
        return
    source = frontend.read_text(encoding='utf-8')

    def exported_strings(name: str) -> list[str]:
        match = re.search(rf'export const {name}\s*=\s*\[(.*?)\]', source, re.DOTALL)
        if not match:
            raise AssertionError(f'前端 {name} 未找到')
        return re.findall(r"['\"]([^'\"]+)['\"]", match.group(1))

    frontend_domains = set(exported_strings('DOMAIN_LIST'))
    frontend_noise = tuple(exported_strings('MONITORED_ENTITY_IDS'))
    check(
        'STATUS_DOMAINS 与前端 DOMAIN_LIST 一致',
        set(STATUS_DOMAINS) == frontend_domains,
        f'后端独有={set(STATUS_DOMAINS) - frontend_domains} 前端独有={frontend_domains - set(STATUS_DOMAINS)}',
    )
    check(
        'MONITORED_ENTITY_FRAGMENTS 与前端 MONITORED_ENTITY_IDS 一致',
        tuple(MONITORED_ENTITY_FRAGMENTS) == frontend_noise,
        f'{MONITORED_ENTITY_FRAGMENTS} vs {frontend_noise}',
    )


def test_shared_helpers_match_service() -> None:
    """公开的 `is_offline_entity` / `device_key` 必须与服务内部口径逐条一致。

    这两个函数是给**智能管家状态概览**（`_collect_entity_stats`）复用的。两边一旦
    漂移，就会出现「设备面板 9 台离线、管家说 118 台」这种同一份数据两个答案 ——
    实际发生过：管家按实体数（并把 unknown 也算上）报 118，面板按设备数报 9。
    """
    check("unknown 不算离线", not is_offline_entity("sensor.a", "unknown"))
    check("unavailable 算离线", is_offline_entity("sensor.a", "unavailable"))
    check("大写状态也认", is_offline_entity("sensor.a", "UNAVAILABLE"))
    check("逻辑实体不算离线", not is_offline_entity("automation.night", "unavailable"))
    check("空 entity_id 不算离线", not is_offline_entity("", "unavailable"))
    check("有 device_id 用 device_id", device_key("sensor.a", {"device_id": "dev-1"}) == "dev-1")
    check("device_id 空白时退化为实体", device_key("sensor.a", {"device_id": "  "}) == "sensor.a")
    check("无 attributes 时退化为实体", device_key("sensor.a", None) == "sensor.a")

    # 与服务结果对照：同一批实体，两边算出的设备数必须相等
    entities = [
        entity("sensor.a_t", "unavailable", device_id="dev-1"),
        entity("sensor.a_b", "unavailable", device_id="dev-1"),
        entity("light.b", "unavailable", device_id="dev-2"),
        entity("scene.c", "unavailable"),
        entity("sensor.d", "unknown"),
    ]
    service_devices = summary(entities)["offline"]["count"]
    helper_devices = len(
        {device_key(e["entity_id"], e["attributes"]) for e in entities if is_offline_entity(e["entity_id"], e["state"])}
    )
    check("服务与公开 helper 设备数一致", service_devices == helper_devices == 2, f"{service_devices} vs {helper_devices}")


def test_agent_status_uses_favorite_scope() -> None:
    """管家的控制类计数必须按「常用设备」范围，与快捷组角标同一批实体。

    这是「管家说 4 盏灯、角标说 2 盏」的直接防线：用户配了 22 盏常用灯、其中 2 盏开着，
    全屋另有 2 盏没配进来的灯也开着 —— 角标写 2，管家也必须写 2。
    """
    from homeos.backend.src.domains.agent.tools.home_tools_entities import _collect_entity_stats

    favorites = {'light': ['light.a', 'light.b'], 'switch': ['switch.x']}
    entities = [
        entity('light.a', 'on'),
        entity('light.b', 'on'),
        entity('light.c', 'on'),
        entity('light.d', 'on'),
        entity('switch.x', 'on', device_id='dev-1'),
        entity('switch.y', 'on', device_id='dev-2'),
    ]
    stats, *_ = _collect_entity_stats(entities, favorites)
    check('灯光只数常用设备里的', stats['lights_on'] == 2, f"lights_on={stats['lights_on']}")
    check('开关只数常用设备里的', stats['switches_on'] == 1, f"switches_on={stats['switches_on']}")

    # 没配常用设备时退化为全屋该域统计（与前端 resolveDeviceGroupEntityIds 的兜底一致）
    fallback, *_ = _collect_entity_stats(entities, None)
    check('未配置常用设备时按全屋统计', fallback['lights_on'] == 4, f"lights_on={fallback['lights_on']}")
    empty_fav, *_ = _collect_entity_stats(entities, {'light': []})
    check('空数组等同未配置', empty_fav['lights_on'] == 4, f"lights_on={empty_fav['lights_on']}")


def main() -> int:
    test_unknown_is_not_offline()
    test_logic_entities_excluded()
    test_sensors_still_counted()
    test_by_domain_matches_count()
    test_samples_round_robin_across_domains()
    test_samples_stable_and_short_list_kept_whole()
    test_firmware_updates_use_ha_convention()
    test_empty_store_and_missing_attributes()
    test_total_entities_is_denominator()
    test_offline_counted_per_device()
    test_device_count_across_many_devices()
    test_entities_without_device_id_count_separately()
    test_logic_entities_do_not_inflate_device_count()
    test_status_scope_excludes_trackers_and_noise()
    test_scope_parity_with_frontend()
    test_shared_helpers_match_service()
    test_agent_status_uses_favorite_scope()
    print(f"设备健康自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
