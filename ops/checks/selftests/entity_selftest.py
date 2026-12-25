#!/usr/bin/env python3
"""entity_area_index、entity_room_order 的业务自检（合并模块）。

由 2 个原 *_selftest.py 合并而来：entity_area_index, entity_room_order。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _entity_area_index() -> None:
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


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.entities.entity_state.entity_area import (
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
    main()


def _entity_room_order() -> None:
    """房间内实体顺序自检：设置页保存的顺序必须在设备列表里真的生效。

    ## 为什么需要它

    后端 ``_apply_entity_order`` 若写成「只要带了 ``sort`` 就整体跳过本地顺序」，
    而设备页的默认排序 ``name-asc`` 又总是被映射成 ``sort=name_asc`` 上送，
    两边合起来就让设置页的「上移 / 下移」保存成功却毫无效果，且没有任何报错。

    本自检钉住三条口径：

    1. ``name_asc``（前端默认值）与空值都必须应用本地顺序；
    2. ``name_desc`` / ``status`` / ``last_changed`` 是显式排序意图，本地顺序必须让位；
    3. 没有覆盖记录的实体保持原有相对顺序，排在已排序实体之后（稳定排序）。
    """


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.entities.routers.entity_state import (
        entity_order_override_applies,
        sort_entities_by_local_order,
    )

    ENTITIES = [
        {"entity_id": "light.b"},
        {"entity_id": "light.a"},
        {"entity_id": "light.c"},
    ]
    ORDER = {"light.a": 0, "light.b": 1}


    def ids(items: list[dict]) -> list[str]:
        return [str(item["entity_id"]) for item in items]


    def test_default_sort_applies_local_order() -> None:
        """前端默认 `name-asc` → 空 sort；空 sort 与 `name_asc` 都应用本地顺序。"""
        check("空 sort 应用本地顺序", entity_order_override_applies(None) is True)
        check("空字符串应用本地顺序", entity_order_override_applies("") is True)
        check("name_asc 应用本地顺序", entity_order_override_applies("name_asc") is True)
        check("kebab 形态 name-asc 也应用本地顺序", entity_order_override_applies("name-asc") is True)
        check(
            "本地顺序重排结果正确",
            ids(sort_entities_by_local_order(ENTITIES, ORDER)) == ["light.a", "light.b", "light.c"],
            str(ids(sort_entities_by_local_order(ENTITIES, ORDER))),
        )


    def test_explicit_sorts_win() -> None:
        for value in ("name_desc", "status", "last_changed"):
            check(f"显式排序 {value} 让位", entity_order_override_applies(value) is False)
        check("kebab 形态 name-desc 也让位", entity_order_override_applies("name-desc") is False)


    def test_unlisted_entities_keep_relative_order() -> None:
        """没有覆盖记录的实体保持原相对顺序，排在已排序实体之后。"""
        result = ids(sort_entities_by_local_order(ENTITIES, {"light.b": 0}))
        check("已排序在前", result[0] == "light.b", str(result))
        check("未排序列保持原相对顺序", result[1:] == ["light.a", "light.c"], str(result))


    def test_empty_order_is_noop() -> None:
        check("空顺序表不改变输入", sort_entities_by_local_order(ENTITIES, {}) is ENTITIES)


    def main() -> int:
        test_default_sort_applies_local_order()
        test_explicit_sorts_win()
        test_unlisted_entities_keep_relative_order()
        test_empty_order_is_noop()
        report("房间内实体顺序")
        return 0
    main()


def main() -> int:
    _entity_area_index()
    _entity_room_order()
    report("实体索引")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
