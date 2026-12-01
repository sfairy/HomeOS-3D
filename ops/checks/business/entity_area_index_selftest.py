#!/usr/bin/env python3
"""实体区域索引自检：设备注册表的字段名必须按 HA 的真实形状读。

## 为什么需要它

`areaId` / `peerSnapshot` 是「这台设备哪个房间、当时同房间还有什么状态」的凭据。
HA 里区域几乎只挂在**设备**上（实体注册表的 `area_id` 基本都是 null），所以整条链是：

``config/device_registry/list`` → 设备 ID → 区域 ID → 实体注册表里的 ``device_id`` → 补到实体上

第一环的字段名是 ``id`` 而不是 ``device_id``（``device_id`` 是本仓库入库后的列名）。
此前 ``build_device_area_map`` 只认 ``device_id``，映射恒为空：区域补全静默失效，
线上 316 万行时序里 ``areaId`` 全空、``peerSnapshot`` 全是 ``{}``，日志里没有任何告警。
本自检钉住「原始注册表形状」这一环，避免再次被静默改回去。
"""

from __future__ import annotations

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.entity_state.entity_area import (
    build_area_name_map,
    build_device_area_map,
    build_entity_area_index,
    enrich_entities_areas,
    enrich_entity_areas,
)

#: HA ``config/device_registry/list`` 的真实条目形状（设备 ID 在 ``id`` 上）。
DEVICES_RAW = [
    {"id": "dev-a", "name": "客厅开关", "area_id": "ke_ting"},
    {"id": "dev-b", "name": "厨房插座", "area_id": "chu_fang"},
    {"id": "dev-c", "name": "没配房间的设备", "area_id": None},
]
#: 入库归一后的形状（``service_sync`` 写进 ``ha_devices.device_id``）也必须继续认。
DEVICES_NORMALIZED = [{"device_id": "dev-a", "area_id": "ke_ting"}]
AREAS = [{"area_id": "ke_ting", "name": "客厅"}, {"area_id": "chu_fang", "name": "厨房"}]
#: HA ``config/entity_registry/list`` 的条目：自身 area_id 一般为 null，只有 device_id。
REGISTRY = [
    {"entity_id": "light.a", "device_id": "dev-a", "area_id": None, "platform": "xiaomi_home"},
    {"entity_id": "switch.b", "device_id": "dev-b", "area_id": ""},
    {"entity_id": "sensor.c", "device_id": "dev-c", "area_id": None},
    {"entity_id": "light.orphan", "device_id": None, "area_id": None},
]


def test_device_map_reads_raw_shape() -> None:
    mapping = build_device_area_map(DEVICES_RAW)
    check("原始注册表的 id 被当成设备 ID", mapping.get("dev-a") == "ke_ting", str(mapping))
    check("两台设备都进映射", len(mapping) == 2, str(len(mapping)))
    check("没配房间的设备不进映射", "dev-c" not in mapping)
    check("归一形态的 device_id 也认", build_device_area_map(DEVICES_NORMALIZED).get("dev-a") == "ke_ting")


def test_index_inherits_device_area() -> None:
    index = build_entity_area_index(REGISTRY, build_area_name_map(AREAS), build_device_area_map(DEVICES_RAW))
    check("实体继承设备的区域", index["light.a"]["area_id"] == "ke_ting", str(index.get("light.a")))
    check("区域名来自区域表", index["light.a"]["area_name"] == "客厅", str(index.get("light.a")))
    check("平台名一并带上", index["light.a"].get("platform") == "xiaomi_home", str(index.get("light.a")))
    check("第二台设备也继承", index["switch.b"]["area_id"] == "chu_fang", str(index.get("switch.b")))
    check("设备没配房间时区域为空串", index["sensor.c"]["area_id"] == "", str(index.get("sensor.c")))
    check("既没设备也没区域的实体不进索引", "light.orphan" not in index, str(list(index)))


def test_enrich_writes_area_attributes() -> None:
    index = build_entity_area_index(REGISTRY, build_area_name_map(AREAS), build_device_area_map(DEVICES_RAW))
    entity = {"entity_id": "light.a", "attributes": {"friendly_name": "客厅灯"}}
    attrs = enrich_entity_areas(entity, index)["attributes"]
    check("area_id 补进 attributes", attrs.get("area_id") == "ke_ting", str(attrs))
    check("area_name 补进 attributes", attrs.get("area_name") == "客厅", str(attrs))
    check("device_id 补进 attributes", attrs.get("device_id") == "dev-a", str(attrs))
    check("原有 attributes 不丢", attrs.get("friendly_name") == "客厅灯", str(attrs))
    done = enrich_entity_areas(entity, index)
    check("已补全的实体原样返回（避免无意义广播）", enrich_entity_areas(done, index) is done, "")
    batch = [done]
    check("批量补全在无变化时返回原列表", enrich_entities_areas(batch, index) is batch, "")


def main() -> int:
    test_device_map_reads_raw_shape()
    test_index_inherits_device_area()
    test_enrich_writes_area_attributes()
    report("实体区域索引")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
