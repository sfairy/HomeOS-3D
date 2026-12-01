"""实体区域（Area）补全服务（对齐 ``state-store/entity-area-enrichment.service.ts`` 的后端子集）。"""

from __future__ import annotations

import asyncio
import inspect
import logging
import time
from datetime import UTC, datetime
from typing import Any

from ...platform.core.db.json_field import object_field
from ...platform.core.runtime.background import spawn_awaitable, spawn_background

logger = logging.getLogger("homeos.state_store.entity_area")

#: 区域索引缓存有效期（毫秒）。
ENTITY_AREA_CACHE_MS = 30_000


def build_area_name_map(areas: list[dict[str, Any]]) -> dict[str, str]:
    out: dict[str, str] = {}
    for area in areas or []:
        area_id = str((area or {}).get("area_id") or "").strip()
        if not area_id:
            continue
        name = str((area or {}).get("name") or area_id).strip() or area_id
        out[area_id] = name
    return out


def build_device_area_map(devices: list[dict[str, Any]]) -> dict[str, str]:
    """设备 ID → 区域 ID（来自 ``config/device_registry/list``）。

    两个 key 都要认：HA 设备注册表的字段名是 **``id``**，只有本仓库入库后的归一形态
    （``service_sync`` 写 ``ha_devices.device_id``）才叫 ``device_id``。此前这里只读
    ``device_id``，而调用方喂进来的是注册表原始条目 —— 映射永远为空，于是
    ``build_entity_area_index`` 让每台设备覆盖的实体都拿到 ``area_id = ""``：
    实体级 ``area_id`` 在 HA 里本来几乎全为 null（区域挂在设备上），两条路一起断，
    ``areaId`` / ``peerSnapshot`` 就整列写空且不报任何错（线上 316 万行全空）。
    """
    out: dict[str, str] = {}
    for device in devices or []:
        entry = device or {}
        device_id = str(entry.get("device_id") or entry.get("id") or "").strip()
        area_id = str(entry.get("area_id") or "").strip()
        if device_id and area_id:
            out[device_id] = area_id
    return out


def build_entity_area_index(
    registry: list[dict[str, Any]],
    area_name_by_id: dict[str, str],
    device_area_by_id: dict[str, str] | None = None,
) -> dict[str, dict[str, str]]:
    device_area_by_id = device_area_by_id or {}
    index: dict[str, dict[str, str]] = {}
    for entry in registry or []:
        entity_id = str((entry or {}).get("entity_id") or "").strip()
        if not entity_id:
            continue
        device_id = str((entry or {}).get("device_id") or "").strip()
        area_id = str((entry or {}).get("area_id") or "").strip()
        if not area_id and device_id:
            area_id = str(device_area_by_id.get(device_id) or "").strip()
        if not area_id and not device_id:
            continue
        row: dict[str, str] = {
            "area_id": area_id,
            "area_name": area_name_by_id.get(area_id, area_id) if area_id else "",
        }
        if device_id:
            row["device_id"] = device_id
        # 集成名（`xiaomi_home` / `miwifi_router` / `generic` …）：设备掉线时这是唯一
        # 可操作的线索 —— 它回答「去 HA 里看哪个集成」。不带它，界面上只能写「离线」，
        # 用户得自己逐条去 HA 里翻实体找归属。
        platform = str(entry.get("platform") or "").strip()
        if platform:
            row["platform"] = platform
        index[entity_id] = row
    return index


def enrich_entity_areas(entity: dict[str, Any], index: dict[str, dict[str, str]]) -> dict[str, Any]:
    """用区域索引增强单个实体的 attributes（返回同一对象表示未变更）。"""
    from_registry = index.get(str(entity.get("entity_id") or ""))
    attributes = entity.get("attributes")
    attrs = attributes if isinstance(attributes, dict) else {}
    attr_id = str(attrs.get("area_id") or "").strip()
    attr_name = str(attrs.get("area_name") or "").strip()
    attr_device = str(attrs.get("device_id") or "").strip()
    attr_platform = str(attrs.get("platform") or "").strip()

    if from_registry is not None:
        area_id = str(from_registry.get("area_id") or "").strip()
        area_name = str(from_registry.get("area_name") or area_id).strip()
        device_id = str(from_registry.get("device_id") or "").strip()
        platform = str(from_registry.get("platform") or "").strip()
        area_ok = not area_id or (attr_id == area_id and attr_name == area_name)
        device_ok = not device_id or attr_device == device_id
        platform_ok = not platform or attr_platform == platform
        if area_ok and device_ok and platform_ok:
            return entity
        next_attrs = dict(attrs)
        if area_id:
            next_attrs["area_id"] = area_id
            next_attrs["area_name"] = area_name or area_id
        if device_id:
            next_attrs["device_id"] = device_id
        if platform:
            next_attrs["platform"] = platform
        return {**entity, "attributes": next_attrs}

    if not attr_id and not attr_name:
        return entity
    area_id = attr_id or attr_name
    area_name = attr_name or attr_id
    if attr_id == area_id and attr_name == area_name:
        return entity
    return {**entity, "attributes": {**attrs, "area_id": area_id, "area_name": area_name}}


def enrich_entities_areas(entities: list[dict[str, Any]], index: dict[str, dict[str, str]]) -> list[dict[str, Any]]:
    if not index:
        return entities
    changed = False
    next_entities: list[dict[str, Any]] = []
    for entity in entities:
        enriched = enrich_entity_areas(entity, index)
        if enriched is not entity:
            changed = True
        next_entities.append(enriched)
    return next_entities if changed else entities


class EntityAreaEnrichmentService:

    def __init__(
        self,
        connector: Any,
        state_store: Any = None,
        event_bus: Any = None,
        session_factory: Any = None,
    ) -> None:
        self._connector = connector
        self._state_store = state_store
        self._event_bus = event_bus
        self._session_factory = session_factory
        self._index: dict[str, dict[str, str]] = {}
        self._index_at = 0.0
        #: 上一次记录过的索引形状（注册表/区域/设备/索引/有区域），用于只打一次日志。
        self._index_shape: tuple[int, ...] | None = None
        self._inflight: asyncio.Task[dict[str, dict[str, str]]] | None = None
        self._load_gen = 0

    # 缓存
    @property
    def cache_ttl_ms(self) -> int:
        return ENTITY_AREA_CACHE_MS

    def invalidate(self) -> None:
        self._index = {}
        self._index_at = 0.0
        self._load_gen += 1
        # 不丢弃在途任务：_load_index 发现 generation 变化会原地重拉，
        # 这样既不会出现「invalidate 后立刻再起一份全量拉取」，也不会让调用方
        # 拿到被取消的 shield。

    # 事件处理器（对齐 Nest @OnEvent(HA_ENTITY_REGISTRY_UPDATED / INITIAL_STATES)）
    def on_entity_registry_updated(self, _payload: Any = None) -> None:
        """实体注册表变更（分配区域 / 重命名 / 隐藏）→ 失效缓存并异步重建索引。"""
        self.invalidate()
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return
        spawn_background(self._reload_safely())

    async def _reload_safely(self) -> None:
        # 后台自愈式重载：失败不能让调用方（状态推送回调）抛错，留痕后等下次触发。
        try:
            await self.ensure_loaded()
        except Exception:  # 见上：后台重载失败留痕即可
            logger.warning("区域索引后台重载失败", exc_info=True)

    def on_initial_states(self, _payload: Any = None) -> None:
        """初始全量状态到达 → 后台对账 store 中各实体的区域信息。"""
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return
        spawn_background(self._reconcile_store_areas_safely())

    async def _reconcile_store_areas_safely(self) -> None:
        try:
            await self.reconcile_store_areas()
        except Exception as exc:
            logger.debug("初始状态区域对账失败: %s", exc)

    async def reconcile_store_areas(self) -> None:
        """按注册表索引对账 store 实体区域，仅对区域发生变化者补发状态变更。"""
        if self._state_store is None:
            return
        await self.ensure_loaded()
        if not self._index:
            return
        entity_ids = [
            str(entity.get("entity_id"))
            for entity in self._state_store.get_all()
            if entity.get("entity_id") and str(entity.get("entity_id")) in self._index
        ]
        if not entity_ids:
            return
        await self.publish_entity_area_updates(entity_ids)

    def bind_events(self) -> None:
        """订阅注册表变更 / 初始状态事件（app 生命周期装配时调用）。"""
        if self._event_bus is None:
            return
        self._event_bus.on("ha.entity_registry_updated", self.on_entity_registry_updated)
        self._event_bus.on("ha.initial_states", self.on_initial_states)

    def attach_event_bus(self, event_bus: Any) -> None:
        """注入事件总线并订阅（总线晚于本服务创建时使用）。"""
        self._event_bus = event_bus
        self.bind_events()

    async def ensure_loaded(self) -> dict[str, dict[str, str]]:
        if self._index and (time.monotonic() * 1000 - self._index_at) < self.cache_ttl_ms:
            return self._index
        if self._inflight is not None and not self._inflight.done():
            task = self._inflight
        else:
            task = asyncio.ensure_future(self._load_index())
            self._inflight = task

            def _clear(_: Any) -> None:
                if self._inflight is task:
                    self._inflight = None

            task.add_done_callback(_clear)
        # shield：调用方 ``wait_for`` 超时或请求取消时，不能连带掐断共享的注册表拉取
        # （否则 HA WebSocket ``recv`` 会冒 ``CancelledError`` 并打成 ASGI 500）。
        return await asyncio.shield(task)

    def get_cached_ha_areas(self) -> list[dict[str, str]]:
        """区域清单（单读模型）：直接读 3D ``ha_areas`` 表，不再维护本地副本。"""
        return self._load_areas_from_catalog()

    def has_index(self) -> bool:
        return bool(self._index)

    def get_entity_ids_by_area_id(self, area_id: str) -> list[str]:
        """返回某区域下的实体 ID（依赖 ensure_loaded 后的注册表索引）。"""
        ident = str(area_id or "").strip()
        if not ident or not self._index:
            return []
        return [entity_id for entity_id, info in self._index.items() if str(info.get("area_id") or "") == ident]

    def get_entity_ids_by_device_id(self, device_id: str) -> list[str]:
        """返回某设备下的实体 ID（一个设备常挂多个实体，如开关 + 电量）。"""
        ident = str(device_id or "").strip()
        if not ident or not self._index:
            return []
        return [entity_id for entity_id, info in self._index.items() if str(info.get("device_id") or "") == ident]

    def resolve_scope_entities(self, area_ids: Any, device_ids: Any) -> set[str] | None:
        """把「区域 + 设备」解析成实体集合；两者都没有时返回 ``None``（不收窄）。

        返回空集合是有意义的：调用方声明了订阅范围但范围内没有任何实体 —— 此时
        应该「什么都不推」，而不是退回「全推」。这与 ``None``（未声明范围）必须区分开。
        """
        areas = (
            [str(item).strip() for item in (area_ids or []) if str(item or "").strip()]
            if isinstance(area_ids, list)
            else []
        )
        devices = (
            [str(item).strip() for item in (device_ids or []) if str(item or "").strip()]
            if isinstance(device_ids, list)
            else []
        )
        if not areas and not devices:
            return None
        scope: set[str] = set()
        for area_id in areas:
            scope.update(self.get_entity_ids_by_area_id(area_id))
        for device_id in devices:
            scope.update(self.get_entity_ids_by_device_id(device_id))
        return scope

    async def _load_index(self) -> dict[str, dict[str, str]]:
        while True:
            gen = self._load_gen
            try:
                registry, areas, devices = await asyncio.gather(
                    self._fetch_entity_registry(),
                    self._fetch_areas(),
                    self._fetch_registry("config/device_registry/list"),
                )
                if gen != self._load_gen:
                    # 拉取期间被 invalidate：不要返回已失效的快照，原地重拉一次。
                    continue
                area_name_by_id = build_area_name_map(areas)
                device_area_by_id = build_device_area_map(devices)
                self._index = build_entity_area_index(registry, area_name_by_id, device_area_by_id)
                self._index_at = time.monotonic() * 1000
                self._log_index_shape(registry, areas, devices)
                return self._index
            except Exception as exc:
                if gen != self._load_gen:
                    continue
                logger.warning("实体区域索引加载失败: %s", exc)
                self._index = {}
                self._index_at = time.monotonic() * 1000
                return self._index

    def _log_index_shape(self, registry: list[dict[str, Any]], areas: list[dict[str, Any]], devices: list[dict[str, Any]]) -> None:
        """打一行「索引长什么样」，只在形状变化时记录。

        为什么不能只留 debug：索引为空、或索引里有实体但一条区域归属都没有，这两种情况下
        ``enrich_entity_sync`` 都**原样返回**实体 —— ``areaId`` 与 ``peerSnapshot`` 静默
        整列写空，看起来像「这台设备本来就没配房间」。线上实测 316 万行 areaId 全空、
        peerSnapshot 全为 ``{}``，日志里一个字都没有。把三个来源的条数一起打出来，才能
        分辨是「实体注册表没拉到」「设备注册表没拉到（区域其实挂在设备上）」还是「真没配」。
        """
        with_area = sum(1 for info in self._index.values() if info.get("area_id"))
        shape = (len(registry), len(areas), len(devices), len(self._index), with_area)
        if shape == self._index_shape:
            logger.debug("实体区域索引已加载: %s 条（有区域 %s 条）", len(self._index), with_area)
            return
        self._index_shape = shape
        if with_area:
            logger.info(
                "实体区域索引已加载: %s 条（有区域 %s 条；注册表 %s 条 / 区域 %s 个 / 设备 %s 台）",
                shape[3],
                with_area,
                shape[0],
                shape[1],
                shape[2],
            )
            return
        logger.warning(
            "实体区域索引没有一条区域归属（注册表 %s 条 / 区域 %s 个 / 设备 %s 台 / 索引 %s 条）："
            "设备时序的 areaId 与 peerSnapshot 会整列写空，因果复盘不可用",
            shape[0],
            shape[1],
            shape[2],
            shape[3],
        )

    def _load_areas_from_catalog(self) -> list[dict[str, str]]:
        """从 3D ``ha_areas`` 表读取区域清单（连接器的注册表同步结果）。"""
        factory = self._session_factory
        if factory is None:
            return []
        try:
            from sqlalchemy import select

            from ...platform.core.db.models import HAArea

            with factory() as session:
                rows = session.execute(select(HAArea.area_id, HAArea.name).where(HAArea.sync_status != "missing")).all()
        except Exception as exc:
            logger.debug("读取 ha_areas 汇总失败: %s", exc)
            return []
        return [
            {"id": str(area_id or ""), "name": str(name or area_id or "")}
            for area_id, name in rows
            if str(area_id or "").strip()
        ]

    async def _fetch_areas(self) -> list[dict[str, Any]]:
        """区域清单来源：优先 3D ``ha_areas`` 表，表不可用时回退 HTTP 注册表。"""
        catalog = await asyncio.to_thread(self._load_areas_from_catalog)
        if catalog:
            return [{"area_id": area["id"], "name": area["name"]} for area in catalog]
        return await self._fetch_registry("config/area_registry/list")

    async def _fetch_entity_registry(self) -> list[dict[str, Any]]:
        try:
            rows = await self._connector.fetch_entity_registry()
        except Exception as exc:
            logger.debug("拉取实体注册表失败: %s", exc)
            return []
        return rows if isinstance(rows, list) else []

    async def _fetch_registry(self, type_: str) -> list[dict[str, Any]]:
        try:
            rows = await self._connector.request_registry(type_)
        except Exception as exc:
            logger.debug("拉取 %s 失败: %s", type_, exc)
            return []
        return rows if isinstance(rows, list) else []

    def enrich_entity_sync(self, entity: dict[str, Any]) -> dict[str, Any]:
        if not self._index:
            return entity
        return enrich_entity_areas(entity, self._index)

    @property
    def is_ready(self) -> bool:
        """区域索引是否已加载。

        调用方（如设备时序）需要区分「没配区域」与「索引还没建」：后者会让
        ``areaId`` / ``peerSnapshot`` 整列为空却没有任何报错，看起来像功能正常。
        """
        return bool(self._index)

    @property
    def generation(self) -> int:
        """索引版本号：``invalidate()`` 时自增。

        外部缓存（如 WS 订阅范围）用它做失效判定 —— 只按「会话内容」缓存的话，
        注册表变更后旧范围会一直留在缓存里。
        """
        return self._load_gen

    def enrich_entities_sync(self, entities: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if not self._index:
            return entities
        return enrich_entities_areas(entities, self._index)

    async def enrich_entities(self, entities: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """异步补全（注册表慢时最多等 400ms，超时用已有索引，避免列表接口卡顿）。"""
        load = asyncio.create_task(self.ensure_loaded())
        load.add_done_callback(lambda t: t.exception() if not t.cancelled() else None)
        done, _ = await asyncio.wait({load}, timeout=0.4)
        if done and (exc := load.exception()) is not None:
            # 索引构建失败只是补全降级（返回未补全的实体），不能让列表接口报错；留痕即可。
            logger.warning("区域索引构建失败，实体补全降级返回: %s", exc)
        return enrich_entities_areas(entities, self._index)

    def enrich_state_change_event_sync(self, event: dict[str, Any]) -> dict[str, Any]:
        """同步补全状态变更事件中 new_state 的区域信息。"""
        new_state = event.get("new_state")
        if not new_state:
            return event
        enriched = self.enrich_entity_sync(new_state)
        if enriched is new_state:
            return event
        return {**event, "new_state": enriched}

    async def publish_entity_area_updates(self, entity_ids: list[str]) -> None:
        """对外广播指定实体的区域变更（分批比对 area_id/area_name 后补发变更）。"""
        if not entity_ids or self._state_store is None:
            return
        await self.ensure_loaded()
        changed_at = _iso_now()
        batch_size = 40
        for index in range(0, len(entity_ids), batch_size):
            batch = entity_ids[index : index + batch_size]
            self._publish_entity_area_batch(batch, changed_at)
            await asyncio.sleep(0)

    def _publish_entity_area_batch(self, entity_ids: list[str], changed_at: str) -> None:
        for entity_id in entity_ids:
            current = self._state_store.get(entity_id)
            if not current:
                continue
            enriched = self.enrich_entity_sync(current)
            current_attrs = object_field(current, "attributes")
            enriched_attrs = object_field(enriched, "attributes")
            before_id = str(current_attrs.get("area_id") or "").strip()
            before_name = str(current_attrs.get("area_name") or "").strip()
            after_id = str(enriched_attrs.get("area_id") or "").strip()
            after_name = str(enriched_attrs.get("area_name") or "").strip()
            # `device_id` 必须一起比：实体注册表通常在状态快照**之后**才加载，那时
            # 快照里的实体还没有设备归属。只比 area 会让「补上 device_id」这件事
            # 永远不被判定为变化，于是前端在整个进程生命周期里都拿不到设备归属 ——
            # 「离线按设备统计」就退化成按实体（一台路由器被数成三台）。
            before_device = str(current_attrs.get("device_id") or "").strip()
            after_device = str(enriched_attrs.get("device_id") or "").strip()
            before_platform = str(current_attrs.get("platform") or "").strip()
            after_platform = str(enriched_attrs.get("platform") or "").strip()
            if (
                before_id == after_id
                and before_name == after_name
                and before_device == after_device
                and before_platform == after_platform
            ):
                continue
            self._state_store.apply_change(entity_id, enriched, changed_at)
            self._emit_state_changed(
                {
                    "entity_id": entity_id,
                    "old_state": current,
                    "new_state": enriched,
                    "changed_at": changed_at,
                }
            )

    def _emit_state_changed(self, payload: dict[str, Any]) -> None:
        """从同步上下文广播状态变更（优先 emit_soon，回退到调度协程）。

        LocalEventBus.emit 是协程，直接调用会「coroutine never awaited」而丢失事件，
        因此必须走 emit_soon 或显式调度。
        """
        if self._event_bus is None:
            return
        emit_soon = getattr(self._event_bus, "emit_soon", None)
        if callable(emit_soon):
            emit_soon("ha.state_changed", payload)
            return
        emit = getattr(self._event_bus, "emit", None) or getattr(self._event_bus, "publish", None)
        if not callable(emit):
            return
        result = emit("ha.state_changed", payload)
        if inspect.isawaitable(result):
            spawn_awaitable(result)


def _iso_now() -> str:
    now = datetime.now(UTC)
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"


def warm_area_index(enrichment: EntityAreaEnrichmentService) -> None:
    """在后台把区域索引建起来（幂等；无事件循环时静默跳过）。

    为什么必须显式预热：设备时序的写入路径不会等索引，索引为空时 ``enrich_entity_sync``
    原样返回实体，``areaId`` 与 ``peerSnapshot`` 就整列写空 —— 不报错、不留痕，
    但「因果复盘」实际已经失效（生产库实测 areaId 非空率 0.005%、peerSnapshot 全空）。
    """
    try:
        task = asyncio.get_running_loop().create_task(enrichment.ensure_loaded())
    except RuntimeError:  # 测试装配 / 无事件循环：首屏读取路径会自己加载
        logger.debug("装配期无事件循环，跳过区域索引预热")
        return
    task.add_done_callback(
        lambda finished: (
            None
            if finished.cancelled() or finished.exception() is None
            else logger.warning("区域索引预热失败（时序区域归因将为空）: %s", finished.exception())
        )
    )


__all__ = [
    "ENTITY_AREA_CACHE_MS",
    "EntityAreaEnrichmentService",
    "build_area_name_map",
    "build_device_area_map",
    "build_entity_area_index",
    "enrich_entities_areas",
    "enrich_entity_areas",
    "warm_area_index",
]
