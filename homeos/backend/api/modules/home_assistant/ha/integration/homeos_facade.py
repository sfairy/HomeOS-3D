"""HA 连接器上的兼容门面。

约 190 处消费者调用 ``HaConnectorService`` 形状的接口
（``fetch_entities_by_domain`` / ``call_service`` / ``get_status`` / ``resync_from_ha`` /
实体与区域注册表读写 …）：这些门面方法直接挂在 ``HAConnectorService``（本 mixin）上，
于是 ``app.state.studio_ha`` 与 ``app.state.ha_connector`` 指向**同一个对象**，
消费点无需改名，也不再存在第二条 HA 连接、第二个状态源或第二跳转发。

设计要点（避免踩坑）：

- 本 mixin **不定义** ``connected`` / ``state_hub`` / ``start`` / ``stop`` / ``restart`` /
  ``set_state_listener`` / ``fetch_history``：连接器自身的实现按 MRO 优先，既不会覆盖
  活逻辑，也避免把 ``state_hub`` 这个**实例属性**变成 property —— 那会让连接器
  ``__init__`` 里的 ``self.state_hub = StateHub()`` 直接 ``AttributeError``。
- 装配期注入的三个钩子（``attach_sync_filter`` / ``attach_event_bus`` /
  ``attach_state_store``）在读取处用 ``getattr`` 兜底，因此无需改动连接器的 ``__init__``。
- 宿主成员（``database`` / ``state_hub`` / ``client_for`` / ``sync_once`` / ``connected`` /
  ``active_base_url``）一律经 ``_host`` 视图按 ``Any`` 访问：mixin 与宿主同体，若直接写
  ``self.database`` 会在 mixin 上找不到符号。装配期钩子（``_sync_filter`` 等）在类体给
  ``None`` 默认值，既满足 ``reportUninitializedInstanceVariable``，也让读取处不必再
  ``getattr`` 兜底。
- 历史读取一律走连接器自身的 ``fetch_history(connection, entity_id, start_time, hours)``：
  不要把 ``hours: int`` 当 ``start_time: str`` 传（``filter_entity_id`` 收到 ``list``、
  ``quote(6)`` 必抛 ``TypeError``）。
"""

from __future__ import annotations

import asyncio
import logging
import time
from types import SimpleNamespace
from typing import Any

from sqlalchemy import select

from .client import ControlCatalogChanged, ControlDeadline, HAClientError, extended_service_timeout
from .....platform.database.models import HAConnection, HAEntity
from .....platform.http.errors import BusinessException, ErrorCode, api_error

logger = logging.getLogger("homeos.ha.facade")


class HomeOSFacadeMixin:
    """homeos 兼容门面：把既有调用面直接映射到本连接器（无第二跳）。"""

    #: 区域注册表缓存 TTL：房间清单几乎只在配置变更时变化，30s 足够挡住同一页面里多个组件同时挂载带来的握手突发，又不会让新加的房间看不到。
    AREA_REGISTRY_TTL_SECONDS = 30.0

    # 装配期注入的钩子：类体给 ``None`` 默认值，满足``reportUninitializedInstanceVariable``（CI 硬门禁）；``attach_*`` 在 lifespan 里覆写。
    _sync_filter: Any = None
    _get_sync_only: Any = None
    _event_bus: Any = None
    _state_store: Any = None
    #: 当前连接上的 HA 版本号（``HAConnectorService.__init__`` 初始化、同步流程刷新）。类体声明只为满足 pyright 的实例变量检查。
    ha_version: str | None = None
    #: 区域注册表短期缓存 ``(单调时钟, 行)``；见 ``fetch_area_registry``。
    _area_registry_cache: Any = None
    #: 最近一次成功的区域注册表结果，抓取失败时作为离线回退。
    _area_registry_last_ok: Any = None
    #: 最近一次区域注册表失败原因（成功时清空）。
    _area_registry_error: Any = None
    #: 区域注册表 single-flight 锁（并发调用合并成一次抓取）。
    _area_registry_lock: Any = None

    @property
    def _host(self) -> Any:
        """宿主视图：本 mixin 与 ``HAConnectorService`` 同体，宿主成员据此按 ``Any`` 访问。"""
        return self

    # 装配期注入（app.py 在 lifespan 中调用）
    def attach_sync_filter(self, sync_filter: Any, get_sync_only: Any) -> None:
        """注入实体同步过滤器。

        ``get_sync_only`` 维持签名兼容：原适配器也只存不用，读取面按实体粒度过滤。
        """
        self._sync_filter = sync_filter
        self._get_sync_only = get_sync_only

    def attach_event_bus(self, event_bus: Any) -> None:
        self._event_bus = event_bus

    def attach_state_store(self, state_store: Any) -> None:
        """注入 homeos 读模型：``resync_from_ha`` 回报 ``storeCount`` 需要它。"""
        self._state_store = state_store

    def _facade_sync_filter(self) -> Any:
        return self._sync_filter

    def is_entity_syncable(self, entity_id: str) -> bool:
        sync_filter = self._facade_sync_filter()
        if sync_filter is None:
            return True
        return bool(sync_filter.is_entity_syncable(entity_id))

    def filter_syncable_states(self, entities: list[dict[str, Any]]) -> list[dict[str, Any]]:
        sync_filter = self._facade_sync_filter()
        if sync_filter is None:
            return entities
        return sync_filter.filter_syncable_states(entities)

    # 连接状态
    def is_connected(self) -> bool:
        return bool(self._host.connected)

    def is_registry_degraded(self) -> bool:
        return not self.is_connected()

    def get_registry_degraded_reason(self) -> str | None:
        return None if self.is_connected() else "HA 未连接"

    def _status_dict(self) -> dict[str, Any]:
        try:
            base_url = self._host.active_base_url or ""
        except Exception:
            logger.debug("_status_dict 忽略异常", exc_info=True)
            base_url = ""
        return {
            "connected": bool(self._host.connected),
            "ha_url": base_url,
            "ha_version": getattr(self._host, "ha_version", "") or "",
            "last_connected_at": getattr(self._host, "last_connected_at", None),
            "reconnect_count": getattr(self._host, "reconnect_count", 0),
            # 单实例部署：本连接器为唯一通道，始终视为 standalone / leader。
            "ha_ws_leader": True,
            "ha_ws_mode": "standalone",
        }

    def get_status_snapshot(self) -> dict[str, Any]:
        return self._status_dict()

    def _stored_ha_version(self) -> str | None:
        """只读 ``ha_version`` 一列：整条 ``HAConnection`` 出了会话就会 detached。"""
        with self._host.database.session_factory() as database:
            return database.scalar(select(HAConnection.ha_version).where(HAConnection.is_active.is_(True)))

    async def get_status(self) -> dict[str, Any]:
        status = self._status_dict()
        if not status["ha_version"]:
            # 进程起来后还没成功同步过一轮（HA 离线 / 正在重连）时，库里上次记下的版本仍然有效：诊断页问的是「这是哪一版 HA」，不该等到连上才有答案。
            stored = await asyncio.to_thread(self._stored_ha_version)
            if stored:
                self.ha_version = stored
                status["ha_version"] = stored
        return status

    # 连接 / 客户端解析
    def _active_connection(self) -> HAConnection | None:
        with self._host.database.session_factory() as database:
            return database.scalar(select(HAConnection).where(HAConnection.is_active.is_(True)))

    async def _facade_client(self) -> Any:
        # 「当前活跃连接」是同步 SQLite 查询：放在事件循环上会在每条控制命令前卡住整个 loop（同一时刻可能正在推 WS 状态）。挪到线程池，与其它读库一致。
        connection = await asyncio.to_thread(self._active_connection)
        if connection is None:
            return None
        return await self._host.client_for(connection)

    async def request_config_api(self, method: str, path: str, payload: dict[str, Any] | None = None) -> Any:
        """对 HA ``/api/config/...`` 发起一次带令牌的配置写入（写自动化用）。"""
        client = await self._facade_client()
        if client is None:
            raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, api_error("HA_NOT_CONNECTED"))
        try:
            return await client.request_config_api(method, path, payload)
        except Exception as exc:
            raise BusinessException(ErrorCode.EXTERNAL_ERROR, str(exc)) from exc

    def _require_connected(self) -> None:
        if not self.is_connected():
            raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, api_error("HA_NOT_CONNECTED"))

    # 服务调用
    def _control_entity_identity(self, connection_id: str, entity_id: str) -> Any:
        with self._host.database.session_factory() as database:
            row = database.scalar(
                select(HAEntity).where(
                    HAEntity.connection_id == connection_id,
                    HAEntity.entity_id == entity_id,
                )
            )
            if row is None:
                return None
            return SimpleNamespace(
                entity_id=row.entity_id,
                device_id=row.device_id,
                unique_id=row.unique_id,
                platform=row.platform,
            )

    async def call_service(
        self,
        domain: str,
        service: str,
        entity_id: str,
        service_data: dict[str, Any] | None = None,
        return_response: bool | None = None,
        request_id: str | None = None,
        timeout_ms: int | None = None,
    ) -> Any:
        del request_id  # 请求 id 由连接器内部管理（REST 语义无对应概念）
        connection = await asyncio.to_thread(self._active_connection)
        if connection is None:
            raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, api_error("HA_NOT_CONNECTED"))
        client = await self._host.client_for(connection)
        data = dict(service_data or {})
        host = self._host
        catalog = host.control_catalog
        entity = (
            await asyncio.to_thread(self._control_entity_identity, connection.id, entity_id)
            if catalog is not None and entity_id
            else None
        )
        if catalog is not None and entity is not None:
            if catalog.bindings is not None and not catalog.unavailable and entity_id not in catalog.bindings:
                raise BusinessException(ErrorCode.CONFLICT, "实体目录已变化，请重新操作。")
            if catalog.needs_confirmation(entity) or entity_id not in catalog.confirmed:
                confirmed = await host.confirm_control_target(catalog, connection, entity, direct=True)
                if not confirmed:
                    raise BusinessException(ErrorCode.CONFLICT, "实体目录已变化，请重新操作。")
            client.after_control_wait = lambda: self._assert_control_catalog(catalog, entity)
        timeout_seconds = float(
            timeout_ms / 1000.0
            if timeout_ms is not None and timeout_ms > 0
            else (
                extended_service_timeout(domain, service, data)
                or max(float(getattr(self._host.settings, "ha_request_timeout_seconds", 10) or 10), 1.0)
            )
        )
        deadline = ControlDeadline(time.monotonic() + timeout_seconds)
        client.control_deadline = deadline
        try:
            async with asyncio.timeout(deadline.remaining()):
                return await client.call_service(
                    domain,
                    service,
                    entity_id,
                    data,
                    return_response=bool(return_response),
                    timeout_ms=timeout_ms,
                )
        except ControlCatalogChanged as exc:
            raise BusinessException(ErrorCode.CONFLICT, "实体目录已变化，请重新操作。") from exc
        except TimeoutError as exc:
            raise BusinessException(
                ErrorCode.EXTERNAL_ERROR,
                f"Home Assistant 控制请求超时（{int(timeout_seconds * 1000)}ms）。",
            ) from exc
        except HAClientError as exc:
            # 控制通道唯一出口只抛不记：异常继续往上变成 502，调用方只看到一句「服务调用失败」。这里补上 domain / service / entity —— 上游 5xx 的 body没有任何细节（见 ``HAClient.call_service``），这行是唯一能定位设备的线索。
            logger.warning(
                "HA 服务调用失败：%s.%s → %s | %s",
                domain,
                service,
                entity_id or "(未指定实体)",
                exc,
            )
            raise BusinessException(ErrorCode.EXTERNAL_ERROR, str(exc)) from exc
        finally:
            client.after_control_wait = None
            client.control_deadline = None

    def _assert_control_catalog(self, catalog: Any, entity: Any) -> None:
        if not self._host.connected:
            raise ControlCatalogChanged()
        current = self._host.control_catalog
        if not catalog.still_matches(current, entity):
            raise ControlCatalogChanged()
        if current is not None and not current.still_matches(current, entity):
            raise ControlCatalogChanged()

    async def call_service_via_rest(
        self,
        domain: str,
        service: str,
        entity_id: str | None = None,
        payload: dict[str, Any] | None = None,
        timeout_ms: int = 10_000,
    ) -> Any:
        if entity_id is None:
            raise BusinessException(ErrorCode.VALIDATION_FAILED, "缺少实体 ID")
        data = dict(payload or {})
        # homeos 侧 ``_rest_payload`` 会把 ``return_response`` 塞进 payload（原生栈在那里把它挪到查询串）。这里同样取出，否则它会被当成 service_data 的多余键发给 HA 而 400。
        return_response = data.pop("return_response", False) is True
        try:
            async with asyncio.timeout(max(int(timeout_ms), 1) / 1000):
                return await self.call_service(domain, service, entity_id, data, return_response)
        except TimeoutError as exc:
            raise BusinessException(
                ErrorCode.EXTERNAL_ERROR,
                f"Home Assistant REST 调用超时（{timeout_ms}ms）。",
            ) from exc

    # 状态 / 注册表
    async def fetch_all_states(self) -> list[dict[str, Any]]:
        client = await self._facade_client()
        if client is None:
            return []
        return await client.fetch_all_states()

    async def notify_catalog_changed(
        self, operation: str, counts: dict[str, int] | None = None, *, connection_id: str = ""
    ) -> None:
        """外部（路由 / 目录维护）触发的目录变更广播。

        两条通道一起发：``StateHub``（``/ws/runtime`` 墙屏）+ 事件总线（socket.io 的
        SPA 实体列表）。只发一条就会出现「有的端看得见新设备、有的端看不见」。
        """
        await self._host._publish_catalog_changed(connection_id, operation, counts)

    async def fetch_entities_by_domain(self, domain: str) -> list[dict[str, Any]]:
        """按 HA 域筛选实体：优先读 ``StateHub`` 快照，空则回退全量拉取。"""
        prefix = f"{domain}."
        snapshot = await self._host.state_hub.snapshot()
        cached = [
            entity
            for entity in (self._hub_to_raw(item) for item in snapshot)
            if entity is not None and str(entity.get("entity_id", "")).startswith(prefix)
        ]
        if cached:
            return cached
        states = await self.fetch_all_states()
        return [entity for entity in states if str(entity.get("entity_id", "")).startswith(prefix)]

    @staticmethod
    def _hub_to_raw(item: dict[str, Any]) -> dict[str, Any] | None:
        entity_id = str(item.get("entityId") or "")
        if not entity_id:
            return None
        return {
            "entity_id": entity_id,
            "state": item.get("state", "unknown"),
            "attributes": item.get("attributes") or {},
            "last_changed": item.get("lastChanged"),
            "last_updated": item.get("updatedAt"),
        }

    async def fetch_entity_state(self, entity_id: str) -> dict[str, Any] | None:
        client = await self._facade_client()
        if client is None:
            return None
        try:
            states = await client.fetch_states({entity_id})
        except HAClientError:
            return None
        for state in states:
            if str(state.get("entity_id")) == entity_id:
                return state
        return None

    async def fetch_entity_registry(self) -> list[dict[str, Any]]:
        client = await self._facade_client()
        if client is None:
            return []
        entities, _devices, _areas = await client.fetch_registries()
        return list(entities or [])

    async def fetch_area_registry(self) -> list[dict[str, Any]]:
        """区域注册表（带短期缓存 + 并发去重 + 失败时用上一次成功结果）。

        为什么不在每次请求直接建一条新 WebSocket：
        ``/entities/areas/list`` 会被房间下拉、设备筛选、批量操作、环境映射、
        安防区域等多个组件各自挂载一次，一个页面就能同时打进来 3~5 个请求。
        每个请求都新开 WS 握手，对 HA + 反代是一小段突发，实测出现过反代直接
        回 500（``server rejected WebSocket connection: HTTP 500``）。

        因此这里做三件事：
        1. 命中 TTL 缓存直接返回，不碰网络；
        2. 未命中时用一把锁做 single-flight：并发的调用方等同一次抓取结果；
        3. 抓取失败时退回上一次成功快照（哪怕已过期），让房间下拉仍可用 ——
           调用方通过 ``registry_error()`` 得知「这是旧数据」。
        """
        host = self._host
        cached = getattr(host, "_area_registry_cache", None)
        if cached is not None and (asyncio.get_running_loop().time() - cached[0]) < self.AREA_REGISTRY_TTL_SECONDS:
            return list(cached[1])

        lock = getattr(host, "_area_registry_lock", None)
        if lock is None:
            # 兜底：宿主未按约定初始化锁时补建一次（HAConnectorService.__init__ 已预先创建）。
            lock = asyncio.Lock()
            host._area_registry_lock = lock
        async with lock:
            # 等锁期间可能已有别的调用方填充过缓存，再查一次
            cached = getattr(host, "_area_registry_cache", None)
            if cached is not None and (asyncio.get_running_loop().time() - cached[0]) < self.AREA_REGISTRY_TTL_SECONDS:
                return list(cached[1])
            previous = getattr(host, "_area_registry_last_ok", None)
            client = await self._facade_client()
            if client is None:
                return list(previous or [])
            try:
                _entities, _devices, areas = await client.fetch_registries()
            except HAClientError as exc:
                host._area_registry_error = str(exc) or "无法读取 Home Assistant 区域注册表。"
                logger.warning("区域注册表拉取失败，沿用上次结果：%s", host._area_registry_error)
                return list(previous or [])
            rows = list(areas or [])
            host._area_registry_cache = (asyncio.get_running_loop().time(), rows)
            # 只有成功拿到非空列表才刷新「上次成功」：HA 返回 None（命令被拒）时不该把好快照覆盖成空，否则下一次失败就无数据可退。
            if rows:
                host._area_registry_last_ok = rows
                host._area_registry_error = None
            return rows

    def registry_error(self) -> str | None:
        """最近一次区域注册表拉取的失败原因（成功时为 ``None``）。"""
        return getattr(self._host, "_area_registry_error", None)

    async def request_registry(self, type_: str) -> list[dict[str, Any]]:
        client = await self._facade_client()
        if client is None:
            return []
        websocket = await client.connect_websocket()
        try:
            result = await client.command(websocket, 1, type_)
        except HAClientError:
            return []
        finally:
            await websocket.close()
        return list(result or []) if isinstance(result, list) else []

    async def update_entity_area(self, entity_id: str, area_id: str) -> None:
        self._require_connected()
        client = await self._facade_client()
        if client is None:
            raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, api_error("HA_NOT_CONNECTED"))
        websocket = await client.connect_websocket()
        try:
            await client.command(
                websocket,
                1,
                "config/entity_registry/update",
                entity_id=entity_id,
                area_id=area_id or None,
            )
        except HAClientError as exc:
            raise BusinessException(ErrorCode.EXTERNAL_ERROR, str(exc)) from exc
        finally:
            await websocket.close()

    async def create_area(self, name: str, icon: str = "", aliases: list[str] | None = None) -> dict[str, Any]:
        """在 HA 区域 registry 建一个房间（名称/图标/别名）。"""
        return await self._area_registry_command(
            "config/area_registry/create",
            name=name,
            icon=icon or None,
            aliases=aliases or [],
        )

    async def update_area(self, area_id: str, *, name: str | None = None, icon: str | None = None) -> dict[str, Any]:
        """改 HA 区域的名称 / 图标（未提供的字段不改）。"""
        payload: dict[str, Any] = {"area_id": area_id}
        if name is not None:
            payload["name"] = name
        if icon is not None:
            payload["icon"] = icon or None
        return await self._area_registry_command("config/area_registry/update", **payload)

    async def delete_area(self, area_id: str) -> None:
        """删除 HA 区域（HA 会自行处理成员实体的归属）。"""
        await self._area_registry_command("config/area_registry/delete", area_id=area_id)

    async def _area_registry_command(self, command_type: str, **kwargs: Any) -> dict[str, Any]:
        self._require_connected()
        client = await self._facade_client()
        if client is None:
            raise BusinessException(ErrorCode.SERVICE_UNAVAILABLE, api_error("HA_NOT_CONNECTED"))
        websocket = await client.connect_websocket()
        try:
            result = await client.command(websocket, 1, command_type, **kwargs)
        except HAClientError as exc:
            raise BusinessException(ErrorCode.EXTERNAL_ERROR, str(exc)) from exc
        finally:
            await websocket.close()
        return result if isinstance(result, dict) else {}

    async def resync_from_ha(self, timeout_ms: int = 120_000) -> dict[str, Any]:
        """重新同步 HA 全量目录/状态（对齐 homeos ``resync_from_ha`` 返回结构）。"""
        self._require_connected()
        try:
            async with asyncio.timeout(max(int(timeout_ms), 1) / 1000):
                counts = await self._host.sync_once(reconciled=True)
        except TimeoutError as exc:
            raise BusinessException(
                ErrorCode.EXTERNAL_ERROR,
                f"Home Assistant 全量同步超时（{timeout_ms}ms）。",
            ) from exc
        state_store = getattr(self, "_state_store", None)
        store_count = state_store.get_count() if state_store is not None else 0
        return {
            "haCount": counts.get("entities", 0),
            "storeCount": store_count,
            "haSynced": True,
        }

    # 连接测试
    async def test_ha_connection(self, url: str, token: str) -> dict[str, Any]:
        """兼容接口：连接测试走 ``HAClient.test_connection``（不落库、不影响活跃连接）。"""
        from .client import HAClient

        client = HAClient(url, token)
        return await client.test_connection(include_temperature_unit=True)
