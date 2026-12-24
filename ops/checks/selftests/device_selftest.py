#!/usr/bin/env python3
"""device_health、device_profile、device_timer 的业务自检（合并模块）。

由 3 个原 *_selftest.py 合并而来：device_health, device_profile, device_timer。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _device_health() -> None:


    import re
    from pathlib import Path
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.system.device_health import (
        MONITORED_ENTITY_FRAGMENTS,
        NON_DEVICE_DOMAINS,
        OFFLINE_STATES,
        SAMPLE_LIMIT,
        STATUS_DOMAINS,
        DeviceHealthService,
        device_key,
        is_offline_entity,
    )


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
        """域白名单与噪声片段必须与前端 `modules/devices/model/device-group.ts` 逐项相等。

        这两张表决定「离线 7」这个数字。两边各改一边就会分叉，而分叉的表现是
        「快捷组角标与管家 / 诊断页给出两个数」—— 用户没法判断哪个是真的。
        """
        frontend = Path(__file__).resolve().parents[3] / 'homeos/frontend/src/modules/devices/model/device-group.ts'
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
        from homeos.backend.api.modules.agent.tools.entities import _collect_entity_stats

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
        report("设备健康")
        return 0
    main()


def _device_profile() -> None:
    """设备画像自检（纯标准库 + 项目运行期依赖）。

    覆盖「容易被后续改动悄悄改坏」的纯逻辑与读写契约：

    - 分类规则（媒体 / 空调 / 热水器）与别名归一；
    - 「在线」与「可自动选中」是两个概念；
    - 确认 / 只改别名 / 撤销确认（保留或清空别名）/ 审计；
    - 房间默认设备的落点校验与可用性；
    - climate / water_heater 命令的能力与形态校验；
    - 快路径：别名房间作用域、有画像但未确认时不再 fail-open、点歌房间限定。

    用法：
        node ops/shared/py.mjs ops/checks/selftests/device_profile_selftest.py
    """


    import asyncio
    import atexit
    import shutil
    import tempfile
    from pathlib import Path
    from types import SimpleNamespace
    from typing import Any, cast

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    import homeos.backend.api.modules.devices.device_profile.schema as profile_models  # noqa: F401  # pyright: ignore[reportUnusedImport]
    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.agent.runtime.fast_path import FastPathService
    from homeos.backend.api.modules.agent.runtime.lang_templates import get_lang_template
    from homeos.backend.api.modules.devices.device_profile.classify import (
        AVAILABLE_CONFIDENCE,
        CLIMATE_KINDS,
        CLIMATE_RENDER_TYPE_BY_KIND,
    )
    from homeos.backend.api.modules.devices.device_profile.climate import validate_climate_command
    from homeos.backend.api.modules.devices.device_profile.service import (
        DeviceProfileService,
        classify,
        is_reachable,
        is_usable_profile,
        normalize_aliases,
    )
    from homeos.backend.api.platform.database.database import Base


    class FakeStore:
        """最小状态库：只实现服务用到的 ``get_all`` / ``get``。"""

        def __init__(self, items: list[dict]) -> None:
            self.items = items

        def get_all(self, domain: str | None = None) -> list[dict]:
            if not domain:
                return list(self.items)
            return [item for item in self.items if str(item["entity_id"]).startswith(f"{domain}.")]

        def get(self, entity_id: str) -> dict | None:
            return next((item for item in self.items if item["entity_id"] == entity_id), None)


    def session_factory():
        """临时文件库（内存库 + 线程池会各自连到不同的空库，``to_thread`` 里读不到表）。"""
        directory = Path(tempfile.mkdtemp(prefix="homeos-profile-selftest-"))
        atexit.register(shutil.rmtree, directory, True)
        engine = create_engine(
            f"sqlite+pysqlite:///{directory / 'selftest.db'}",
            connect_args={"check_same_thread": False},
        )
        Base.metadata.create_all(engine)
        return sessionmaker(bind=engine)


    def entity(entity_id: str, state: str = "on", **attrs) -> dict:
        return {"entity_id": entity_id, "state": state, "attributes": attrs}


    def test_classify() -> None:
        apple = classify(entity("media_player.a", source_list=["App Store", "Netflix"]))
        check("分类: App Store → Apple TV", apple["kind"] == "apple_tv" and apple["confidence"] >= 0.9, str(apple))
        tv = classify(entity("media_player.b", device_class="tv"))
        check("分类: device_class=tv → tv", tv["kind"] == "tv", str(tv))
        speaker_hint = classify(entity("media_player.c", friendly_name="客厅音箱"))
        check("分类: 名称含音箱 → speaker", speaker_hint["kind"] == "speaker", str(speaker_hint))
        climate = classify(entity("climate.a", hvac_modes=["off", "cool"]))
        check(
            "分类: 有制冷档 → 推断为分体空调，但仍需确认",
            climate["kind"] == "ac_split"
            and climate["confidence"] < AVAILABLE_CONFIDENCE
            and any("requires_confirmation" in item for item in climate["evidence"]),
            str(climate),
        )
        bath = classify(entity("climate.b", friendly_name="主卫浴霸", hvac_modes=["off", "heat", "vent"]))
        check(
            "分类: 名称/换气档 → 推断为浴霸，但仍需确认",
            bath["kind"] == "bath_heater"
            and bath["confidence"] < AVAILABLE_CONFIDENCE
            and any("requires_confirmation" in item for item in bath["evidence"]),
            str(bath),
        )
        heat_only = classify(entity("climate.c", hvac_modes=["off", "heat"]))
        check(
            "分类: 只有制热档 → 低置信推断为浴霸",
            heat_only["kind"] == "bath_heater" and heat_only["confidence"] < AVAILABLE_CONFIDENCE,
            str(heat_only),
        )
        heater = classify(entity("water_heater.a", operation_list=["off", "eco", "heat"]))
        check(
            "分类: 热水器恒为 unknown 且要求确认",
            heater["kind"] == "unknown" and any("water_heater" in item for item in heater["evidence"]),
            str(heater),
        )
        check("分类: 不支持的域", classify(entity("light.a"))["evidence"] == ["unsupported_domain"])


    def test_kind_render_map() -> None:
        """kind → 渲染形态：表必须覆盖全部 kind，且只产出三种 UI 形态。"""
        check(
            "kind 映射覆盖全部 climate kind",
            set(CLIMATE_RENDER_TYPE_BY_KIND) == set(CLIMATE_KINDS),
            f"{sorted(CLIMATE_RENDER_TYPE_BY_KIND)} vs {sorted(CLIMATE_KINDS)}",
        )
        check(
            "kind 映射只产出三种渲染形态",
            set(CLIMATE_RENDER_TYPE_BY_KIND.values()) == {"air-conditioner", "bath-heater", "water-heater"},
            str(sorted(set(CLIMATE_RENDER_TYPE_BY_KIND.values()))),
        )
        check("浴霸 kind 映射到浴霸面板", CLIMATE_RENDER_TYPE_BY_KIND["bath_heater"] == "bath-heater")
        check("热水器 kind 映射到热水器面板", CLIMATE_RENDER_TYPE_BY_KIND["water_heater"] == "water-heater")


    def test_aliases() -> None:
        check("别名: 大小写 / 空白去重", normalize_aliases(["Netflix", " netflix ", "B站"]) == ["Netflix", "B站"])
        try:
            normalize_aliases(["x" * 61])
        except ValueError:
            check("别名: 超长拒绝", True)
        else:
            raise AssertionError("别名超长未被拒绝")
        try:
            normalize_aliases([str(index) for index in range(31)])
        except ValueError:
            check("别名: 超量拒绝", True)
        else:
            raise AssertionError("别名超量未被拒绝")


    def test_reachability() -> None:
        offline = entity("climate.a", state="unavailable")
        check("在线: unavailable 视为不在线", not is_reachable(offline))
        check("在线: 缺失实体不在线", not is_reachable(None))
        check(
            "可用: 未确认的规则猜测不自动选中",
            not is_usable_profile({"confirmed": False, "confidence": 0.4, "kind": "speaker"}, entity("media_player.a")),
        )
        check(
            "可用: 高置信自动可用",
            is_usable_profile({"confirmed": False, "confidence": 0.96, "kind": "tv"}, entity("media_player.b")),
        )
        check(
            "可用: 已确认离线仍不可用",
            not is_usable_profile({"confirmed": True, "confidence": 1.0, "kind": "tv"}, offline),
        )


    def test_service() -> None:
        store = FakeStore(
            [
                entity("media_player.tv", friendly_name="客厅电视", device_class="tv", area_id="living", area_name="客厅"),
                entity(
                    "climate.ac", friendly_name="客厅空调", area_id="living", area_name="客厅", min_temp=16, max_temp=30
                ),
                entity("water_heater.wh", friendly_name="热水器", area_id="living", min_temp=35, max_temp=70),
            ]
        )
        service = DeviceProfileService(session_factory(), store)
        check("服务: 首次刷新建出三台", service.refresh()["created"] == 3)
        check("服务: 空调分类未定", service.kind_of("climate.ac") == "unknown")
        check("服务: 确认拒绝 unknown", not service.confirm("climate.ac", "unknown")["success"])
        check("服务: 确认不存在的设备被拒", not service.confirm("climate.ghost", "ac_central")["success"])
        check("服务: 确认空调", service.confirm("climate.ac", "ac_central", ["冷气"], actor="tester")["success"])
        check("服务: kind 落到画像", service.kind_of("climate.ac") == "ac_central")
        check("服务: 只改别名", service.set_aliases("climate.ac", ["冷气", "客厅冷气"], actor="tester")["success"])
        check("服务: 别名匹配同房间", service.match_aliases("把客厅冷气调到 26 度", "climate") == ["climate.ac"])
        check("服务: 别名不跨域", service.match_aliases("客厅冷气", "media_player") == [])
        check("服务: 热水器确认", service.confirm("water_heater.wh", "water_heater")["success"])

        actions = [row["action"] for row in service.audit(limit=10)]
        check("审计: 记录确认与别名", "confirm_with_aliases" in actions and "aliases" in actions, str(actions))

        check("默认设备: 电视落点", service.set_default("living", "tv", entity_id="media_player.tv")["success"])
        check("默认设备: 房间不一致被拒", not service.set_default("bedroom", "tv", entity_id="media_player.tv")["success"])
        check(
            "默认设备: 音箱必须给播放器",
            not service.set_default("living", "speaker", entity_id="media_player.tv")["success"],
        )
        defaults = service.defaults()
        check(
            "默认设备: 带可用性与名称",
            defaults[0]["available"] is True and defaults[0]["name"] == "客厅电视",
            str(defaults),
        )

        cleared = service.clear_confirmation("climate.ac")
        check("撤销: 保留别名", cleared["success"] and cleared["aliases"] == ["冷气", "客厅冷气"], str(cleared))
        check("撤销: 回到未定", service.kind_of("climate.ac") == "unknown")
        service.confirm("climate.ac", "ac_central", ["冷气"])
        dropped = service.clear_confirmation("climate.ac", keep_aliases=False)
        check("撤销: 可显式清空别名", dropped["success"] and not service.match_aliases("冷气", "climate"))

        store.items = [item for item in store.items if item["entity_id"] != "media_player.tv"]
        rows = {row["entityId"]: row for row in service.list()}
        check("消失: 标记不在线", rows["media_player.tv"]["available"] is False)
        check("消失: 保留确认与别名", rows["climate.ac"]["aliases"] == [])
        check("筛选: 按域", [row["entityId"] for row in service.list(domain="water_heater")] == ["water_heater.wh"])
        check("筛选: 按关键字", [row["entityId"] for row in service.list(query="热水")] == ["water_heater.wh"])


    def test_climate_guard() -> None:
        attrs = {
            "friendly_name": "客厅空调",
            "min_temp": 16,
            "max_temp": 30,
            "hvac_modes": ["off", "cool", "heat"],
            "fan_modes": ["low", "high"],
        }
        heater = {"friendly_name": "热水器", "min_temp": 35, "max_temp": 70, "operation_list": ["off", "eco", "heat"]}
        check(
            "校验: 温度合法",
            validate_climate_command("climate.a", attrs, "ac_central", "set_temperature", {"temperature": 26}) is None,
        )
        check(
            "校验: 温度越界",
            validate_climate_command("climate.a", attrs, "ac_central", "set_temperature", {"temperature": 10}) is not None,
        )
        check(
            "校验: 模式不支持",
            validate_climate_command("climate.a", attrs, "ac_central", "set_hvac_mode", {"hvac_mode": "dry"}) is not None,
        )
        check(
            "校验: 地暖不接受制冷",
            validate_climate_command("climate.a", attrs, "floor_heating", "set_hvac_mode", {"hvac_mode": "cool"})
            is not None,
        )
        check(
            "校验: 地暖没有风速",
            validate_climate_command("climate.a", attrs, "floor_heating", "set_fan_mode", {"fan_mode": "low"}) is not None,
        )
        check(
            "校验: 空调风速取值",
            validate_climate_command("climate.a", attrs, "ac_split", "set_fan_mode", {"fan_mode": "turbo"}) is not None,
        )
        check(
            "校验: 热水器温度",
            validate_climate_command("water_heater.a", heater, "water_heater", "set_temperature", {"temperature": 50})
            is None,
        )
        check(
            "校验: 热水器模式",
            validate_climate_command(
                "water_heater.a", heater, "water_heater", "set_operation_mode", {"operation_mode": "performance"}
            )
            is not None,
        )
        check(
            "校验: 非温控域放行",
            validate_climate_command("light.a", attrs, "ac_central", "set_temperature", {"temperature": 26}) is None,
        )


    def test_fast_path() -> None:
        store = FakeStore(
            [
                entity("climate.cool", friendly_name="客厅空调", area_id="living", min_temp=16, max_temp=30),
                entity("climate.floor", friendly_name="卧室地暖", area_id="bedroom", min_temp=10, max_temp=35),
                entity("media_player.tv", friendly_name="客厅电视", device_class="tv", area_id="living"),
                entity("media_player.spk", friendly_name="客厅音箱", device_class="speaker", area_id="living"),
                entity("climate.unc", friendly_name="书房空调", area_id="study"),
            ]
        )
        service = DeviceProfileService(session_factory(), store)
        service.refresh()
        service.confirm("climate.cool", "ac_central", ["冷气"])
        service.confirm("climate.floor", "floor_heating", ["冷气"])

        areas = [
            SimpleNamespace(
                id="living",
                name="客厅",
                entities=[
                    SimpleNamespace(entity_id="climate.cool"),
                    SimpleNamespace(entity_id="media_player.tv"),
                    SimpleNamespace(entity_id="media_player.spk"),
                ],
            ),
            SimpleNamespace(id="bedroom", name="卧室", entities=[SimpleNamespace(entity_id="climate.floor")]),
        ]

        class Areas:
            async def find_all(self):
                return areas

            async def find_one(self, _ident):
                return None

        class Templates:
            current = get_lang_template("zh")

        # 三个入参都是只实现用到的那几个方法的替身：cast 一次，避免逐个成员对齐真实类型。
        fast = FastPathService(cast(Any, Areas()), store, cast(Any, Templates()))
        fast.bind_device_profiles(service)

        async def run() -> None:
            hit = await fast._resolve_single_device("客厅冷气", "climate", None)
            check("快路径: 房间内别名命中", hit == "climate.cool", str(hit))
            hit = await fast._resolve_single_device("卧室冷气", "climate", None)
            check("快路径: 别名按房间隔离", hit == "climate.floor", str(hit))
            tv = await fast._resolve_single_device("电视", "media_player", None, ("tv", "apple_tv"))
            check("快路径: 画像 kind 收窄到电视", tv == "media_player.tv", str(tv))
            room_hit = await fast._try_parse_music_request("在客厅点歌 稻香")
            check(
                "快路径: 点歌带房间",
                bool(room_hit) and room_hit["args"].get("area_id") == "living",
                str(room_hit),
            )
            plain = await fast._try_parse_music_request("给我点歌 稻香")
            check("快路径: 点歌不带房间", bool(plain) and "area_id" not in plain["args"], str(plain))
            # 有画像但全未确认：不再退回全部候选
            devices = [{"entityId": "climate.unc", "name": "书房空调"}]
            filtered = await fast._profile_filtered(devices, ("ac_central",))
            check("快路径: 未确认不 fail-open", filtered == [], str(filtered))
            # 完全没有画像：保持原候选
            no_profile = [{"entityId": "climate.raw", "name": "新空调"}]
            filtered = await fast._profile_filtered(no_profile, ("ac_central",))
            check("快路径: 无画像仍可匹配", filtered == no_profile, str(filtered))

        asyncio.run(run())


    def main() -> int:
        test_classify()
        test_kind_render_map()
        test_aliases()
        test_reachability()
        test_service()
        test_climate_guard()
        test_fast_path()
        report("设备画像")
        return 0
    main()


def _device_timer() -> None:
    """设备倒计时自检：校验、覆盖语义、落库续算与失败不静默。

    最关键的两条：
    - **同一实体同一服务只保留一条**（再点「30 分钟」是覆盖，不是叠加）；
    - **进程重启续算**：停机期间到期的计时器在启动时立即补发一次，而不是静默消失
      —— 「设了 30 分钟关灯」在重启后失效，灯会亮一整夜。
    """


    import asyncio
    import tempfile
    from datetime import UTC, datetime, timedelta
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import CHECKS, check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import sessionmaker

    from homeos.backend.api.modules.devices.device_timer import service as device_timer_module
    from homeos.backend.api.modules.devices.device_timer.service import (
        DeviceTimerService,
        validate_timer_request,
    )
    from homeos.backend.api.platform.database import models  # noqa: F401  # pyright: ignore[reportUnusedImport]
    from homeos.backend.api.platform.database.database import Base
    from homeos.backend.api.platform.database.models import DeviceTimer


    class FakeDatabase:
        def __init__(self, session_factory) -> None:
            self.session_factory = session_factory


    class FakeProxy:
        def __init__(self, fail: bool = False) -> None:
            self.calls: list[dict] = []
            self.fail = fail

        async def call_service(self, dto, *, policy="http"):
            if self.fail:
                raise RuntimeError("HA 不可用")
            self.calls.append(dto)
            return {"success": True}


    class FakeNotification:
        def __init__(self) -> None:
            self.messages: list[tuple] = []

        async def notify(self, level, message, source, entity_id=None, opts=None):
            self.messages.append((level, message, source, entity_id))
            return {"id": "n1"}


    def build_db(tmp: Path):
        engine = create_engine(f"sqlite:///{tmp / 'timer.db'}", future=True)
        Base.metadata.create_all(engine)
        return FakeDatabase(sessionmaker(bind=engine, expire_on_commit=False))


    def test_validation() -> None:
        check("允许 light.turn_off", validate_timer_request("light.a", "turn_off", 60)[2] == 60)
        check("允许 light.turn_on（延后开启）", validate_timer_request("light.a", "turn_on", 60)[1] == "turn_on")
        check("允许 cover.close_cover", validate_timer_request("cover.c", "close_cover", 60)[1] == "close_cover")
        check("允许 cover.open_cover", validate_timer_request("cover.c", "open_cover", 60)[1] == "open_cover")
        for entity, service, seconds, label in (
            ("sensor.t", "turn_off", 60, "不支持 sensor 域"),
            ("lock.front", "unlock", 60, "锁类动作不进定时（一次性副作用必须人工确认）"),
            ("light.a", "toggle", 60, "toggle 不幂等，不能定时"),
            ("light.a", "turn_off", 0, "秒数须大于 0"),
            ("no_dot", "turn_off", 60, "entity_id 非法"),
        ):
            try:
                validate_timer_request(entity, service, seconds)
            except ValueError:
                CHECKS.append(label)
            else:
                raise AssertionError(f"{label} 失败：未抛错")
        check("超过 24 小时被夹到上限", validate_timer_request("light.a", "turn_off", 999999)[2] == 24 * 3600)


    def test_one_timer_per_entity() -> None:

        async def scenario():
            with tempfile.TemporaryDirectory() as raw:
                db = build_db(Path(raw))
                service = DeviceTimerService(database=db, command_proxy=FakeProxy())
                await service.set_timer(entity_id="light.a", service="turn_off", seconds=600)
                await service.set_timer(entity_id="light.a", service="turn_on", seconds=900)
                items = await service.list_timers()
                check("同一实体只剩一条定时", len(items) == 1, str(items))
                check("保留的是最新设定的服务", items[0]["service"] == "turn_on", str(items))
                await service.stop()

        asyncio.run(scenario())


    def test_set_and_overwrite() -> None:
        async def scenario():
            with tempfile.TemporaryDirectory() as raw:
                db = build_db(Path(raw))
                proxy = FakeProxy()
                service = DeviceTimerService(database=db, command_proxy=proxy)
                first = await service.set_timer(entity_id="light.a", seconds=60)
                second = await service.set_timer(entity_id="light.a", seconds=120)
                check(
                    "同一实体同一服务返回同一条记录（覆盖）",
                    first["id"] == second["id"],
                    f"{first['id']} vs {second['id']}",
                )
                with db.session_factory() as session:
                    rows = session.scalars(select(DeviceTimer)).all()
                    check("库里只有一条", len(rows) == 1, str(len(rows)))
                    check(
                        "到期时间被更新为 120 秒",
                        rows[0].fire_at > datetime.now(UTC).replace(tzinfo=None) + timedelta(seconds=60),
                    )
                await service.stop()

        asyncio.run(scenario())


    def test_cancel() -> None:
        async def scenario():
            with tempfile.TemporaryDirectory() as raw:
                db = build_db(Path(raw))
                service = DeviceTimerService(database=db, command_proxy=FakeProxy())
                await service.set_timer(entity_id="light.a", seconds=600)
                check("能列出进行中的倒计时", len(await service.list_timers()) == 1)
                check("取消成功", await service.cancel("light.a") is True)
                check("取消后列表为空", await service.list_timers() == [])
                check("重复取消返回 False", await service.cancel("light.a") is False)
                await service.stop()

        asyncio.run(scenario())


    def test_overdue_replay_on_start() -> None:
        """停机期间到期的计时器：启动时立即补发一次（不能静默丢）。"""

        async def scenario():
            with tempfile.TemporaryDirectory() as raw:
                db = build_db(Path(raw))
                with db.session_factory() as session:
                    session.add(
                        DeviceTimer(
                            entity_id="light.a",
                            domain="light",
                            service="turn_off",
                            service_data="{}",
                            fire_at=datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=5),
                        )
                    )
                    session.commit()
                proxy = FakeProxy()
                service = DeviceTimerService(database=db, command_proxy=proxy)
                await service.start()
                check("过期计时器启动时补发", len(proxy.calls) == 1, str(proxy.calls))
                check("补发的是关灯", proxy.calls[0]["service"] == "turn_off", str(proxy.calls))
                with db.session_factory() as session:
                    check("补发后记录被清掉", session.scalars(select(DeviceTimer)).all() == [])
                await service.stop()

        asyncio.run(scenario())


    def test_fire_failure_notifies() -> None:
        """执行失败**重试到上限**后才通知。

        行为在 PR-11 里改过：单次失败不再立刻通知（短暂断连能自愈），改为有界重试；
        只有次数用尽才告警。这里把间隔压到毫秒级以便断言。
        """

        async def scenario():
            with tempfile.TemporaryDirectory() as raw:
                db = build_db(Path(raw))
                notification = FakeNotification()
                original_delay = device_timer_module.RETRY_DELAY_SECONDS
                original_attempts = device_timer_module.MAX_FIRE_ATTEMPTS
                device_timer_module.RETRY_DELAY_SECONDS = 0.01
                device_timer_module.MAX_FIRE_ATTEMPTS = 2
                try:
                    service = DeviceTimerService(
                        database=db,
                        command_proxy=FakeProxy(fail=True),
                        notification=notification,
                    )
                    await service.set_timer(entity_id="light.a", seconds=1)
                    for _ in range(100):
                        if notification.messages:
                            break
                        await asyncio.sleep(0.02)
                    check("重试耗尽后发通知", len(notification.messages) == 1, str(notification.messages))
                    check(
                        "通知说明多次重试",
                        "重试" in str(notification.messages[0][1]),
                        str(notification.messages),
                    )
                    check(
                        "通知来源是 device-timer",
                        notification.messages[0][2] == "device-timer",
                        str(notification.messages),
                    )
                    # 次数用尽后行必须被清掉，否则重启会无限重试。
                    with db.session_factory() as session:
                        check("放弃后删除记录", session.scalars(select(DeviceTimer)).all() == [])
                    await service.stop()
                finally:
                    device_timer_module.RETRY_DELAY_SECONDS = original_delay
                    device_timer_module.MAX_FIRE_ATTEMPTS = original_attempts

        asyncio.run(scenario())


    def main() -> int:
        test_validation()
        test_one_timer_per_entity()
        test_set_and_overwrite()
        test_cancel()
        test_overdue_replay_on_start()
        test_fire_failure_notifies()
        report("设备倒计时")
        return 0
    main()


def main() -> int:
    _device_health()
    _device_profile()
    _device_timer()
    report("设备")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
