"""关注实体集合维护、全量同步与快照/增量落库、目录计数。"""

from __future__ import annotations

import asyncio
import json
import time
import traceback
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import (
    func,
    select,
    update,
)

from .catalog_fetch import CatalogFetchChanges
from .client import (
    HAClientError,
    HASnapshot,
    IncompleteStateSnapshot,
)
from .control_pool import ControlCatalog
from .live_entities import build_state_seed
from .service_contract import HAConnectorHost
from .service_retry import (
    INCREMENTAL_FLUSH_SECONDS,
    LOGGER,
    STATE_FETCH_RETRY_DELAYS,
    state_requires_fetch_retry,
)
from ..display_precision import apply_sensor_display_precision
from ....settings.ui_config.global_popups import global_popups
from .....platform.database.models import (
    HAArea,
    HAConnection,
    HADevice,
    HAEntity,
    HASyncState,
    ProjectDraftEntityRef,
    utc_now,
)
from .....platform.entity.refs import document_entity_ids
from .....platform.runtime.log_redaction import safe_text
from .....platform.runtime.observability import record_ha_counter, record_ha_sync_latency

#: 单次 ``IN (...)`` 参数上限：SQLite 旧版本变量上限 999，取 400 留出其余条件的位置。
_SQL_IN_CHUNK = 400


def _chunked(items: list[str], size: int = _SQL_IN_CHUNK) -> list[list[str]]:
    """把实体 id 列表切成若干块，供 ``IN (...)`` 使用。"""
    if len(items) <= size:
        return [items] if items else []
    return [items[index : index + size] for index in range(0, len(items), size)]


def _bump_sync_state_catalog(
    state: HASyncState,
    *,
    flush_incremental: bool,
    catalog_changed: bool,
    added_count: int,
) -> None:
    """热更新 HASyncState：刷盘窗口抬时间戳；目录变更抬 revision，仅真实新增累加计数。"""
    if flush_incremental:
        state.last_incremental_at = utc_now()
    if not catalog_changed:
        return
    state.catalog_revision = (state.catalog_revision or 0) + 1
    # 仅真实新增实体时累加；metadata/revive 且 added_count=0 只抬 revision
    if added_count > 0:
        state.entity_count = (state.entity_count or 0) + added_count



@dataclass
class StateReadOutcome:
    """一次状态补取的最终结果：写入集合、明确不存在（404）与读取失败。"""

    changed: set[str] = field(default_factory=set)
    missing: set[str] = field(default_factory=set)
    failed: set[str] = field(default_factory=set)

class HASyncMixin(HAConnectorHost):
    """关注实体集合维护、全量同步与快照/增量落库、目录计数。"""

    #: 当前连接的 HA 版本号。由 ``HAConnectorService.__init__`` 初始化、本 mixin 的同步流程刷新；类体声明只是为了满足 pyright 的实例变量检查（跨 mixin 共享字段）。
    ha_version: str | None = None

    # Pyright attribute declarations (跨 mixin 共享字段)
    _catalog_fetch_changes: dict[str, CatalogFetchChanges] = {}
    _state_fetch_generation: int = 0
    _catalog_source: Any = None
    control_catalog: ControlCatalog | None = None
    cover_memory: Any = None

    @asynccontextmanager
    async def _track_catalog_fetch(self, connection_id: str, *, full: bool = False):
        changes = CatalogFetchChanges(present_entities=set() if full else None)
        self._catalog_fetch_changes[connection_id] = changes
        try:
            yield changes
        finally:
            self._catalog_fetch_changes.pop(connection_id, None)

    def _report_registry_gaps(
        self,
        entities: list[dict[str, Any]] | None,
        devices: list[dict[str, Any]] | None,
        areas: list[dict[str, Any]] | None,
    ) -> None:
        missing = [
            label
            for value, label in ((entities, "实体"), (devices, "设备"), (areas, "区域"))
            if value is None
        ]
        if missing:
            LOGGER.warning("Home Assistant 注册表读取不完整，已跳过缺失目录的清理：%s", "、".join(missing))

    def _confirm_registry(
        self,
        connection: HAConnection,
        generation: int,
        entities: list[dict[str, Any]] | None,
        changes: CatalogFetchChanges | None,
    ) -> None:
        if generation != self._state_fetch_generation:
            return
        source = self.state_hub.runtime_source_identity
        if source and source != self._catalog_source(connection):
            return
        catalog = self.control_catalog or ControlCatalog(source or self._catalog_source(connection))
        if catalog.unavailable and entities is None:
            return
        excluded = frozenset(changes.entities) if changes else frozenset()
        self._control_pool.catalog = catalog.with_registry(entities, excluded)

    async def _merge_observations(
        self,
        connection: HAConnection,
        generation: int,
        invalidated,
        rows: list[dict[str, Any]],
        baseline_ids: set[str] | None,
    ) -> None:
        if generation != self._state_fetch_generation or invalidated.replaced:
            return
        if self.state_hub.source_key not in {"", self.cover_memory.connection_scope(connection)}:
            return
        targets = await self.watched_entity_ids()
        if baseline_ids is not None:
            targets = targets - baseline_ids
        if not targets:
            return
        await self.state_hub.merge(
            (row for row in rows if row.get("entity_id") in targets),
            invalidated=invalidated,
            missing_only=baseline_ids is not None,
        )

    def _load_persistent_entity_ids(self) -> set[str]:
        result: set[str] = set()
        with self.database.session_factory() as database:
            entity_ids = database.scalars(select(ProjectDraftEntityRef.entity_id).distinct())
            result.update(str(entity_id) for entity_id in entity_ids)
            result.update(document_entity_ids({"customPopups": global_popups(database)}))
        return result

    async def watched_entity_ids(self) -> set[str]:
        async with self._watch_lock:
            return set(self._persistent_entity_ids) | set(self._runtime_entity_watch_counts)

    async def refresh_persistent_entity_ids(self, *, ensure_states: bool = True) -> set[str]:
        next_ids = await self._run_database(self._load_persistent_entity_ids)
        async with self._watch_lock:
            added = next_ids - self._persistent_entity_ids
            self._persistent_entity_ids = next_ids
            retained = set(self._persistent_entity_ids) | set(self._runtime_entity_watch_counts)
        await self.state_hub.retain(retained)
        if ensure_states and added:
            await self.ensure_entity_states(added)
        return retained

    async def reset_persistent_entity_ids(self) -> set[str]:
        """整库替换后丢掉内存里的关注集合，再按新库重建（上游同名方法）。

        为什么不能只 ``refresh``：``refresh`` 是「求并集 + ``retain``」，还原后旧库里
        有、新库里没有的实体**永远不会被移除**（``retain`` 收到的是超集）。表现就是
        「恢复备份后设备状态/相机快照还是旧的」——订阅的仍是恢复前那批实体。
        这里先把持久集合清空、只保留运行期订阅（页面正在看的那几个），再全量重建。
        """
        async with self._watch_lock:
            self._persistent_entity_ids = set()
            retained = set(self._runtime_entity_watch_counts)
        await self.state_hub.retain(retained)
        return await self.refresh_persistent_entity_ids()

    async def add_runtime_entity_watch(self, entity_ids: set[str], *, ensure_states: bool = True) -> None:
        normalized = {str(value) for value in entity_ids if str(value)}
        if not normalized:
            return
        async with self._watch_lock:
            self._runtime_entity_watch_counts.update(normalized)
        if ensure_states:
            await self.ensure_entity_states(normalized)

    async def remove_runtime_entity_watch(self, entity_ids: set[str]) -> None:
        normalized = {str(value) for value in entity_ids if str(value)}
        async with self._watch_lock:
            for entity_id in normalized:
                remaining = self._runtime_entity_watch_counts.get(entity_id, 0) - 1
                if remaining > 0:
                    self._runtime_entity_watch_counts[entity_id] = remaining
                    continue
                self._runtime_entity_watch_counts.pop(entity_id, None)
            retained = set(self._persistent_entity_ids) | set(self._runtime_entity_watch_counts)
        await self.state_hub.retain(retained)

    async def ensure_entity_states(self, entity_ids: set[str]) -> set[str]:
        """补齐缺失/残缺实体状态，返回本次实际写入 StateHub 的实体集合。"""
        outcome = await self.ensure_entity_states_outcome(entity_ids)
        return outcome.changed

    async def ensure_entity_states_outcome(self, entity_ids: set[str]) -> StateReadOutcome:
        """补齐状态并返回区分 404 与传输失败的读取结果（实时状态补取契约）。"""
        normalized = {str(entity_id) for entity_id in entity_ids if str(entity_id)}
        outcome = StateReadOutcome()
        existing = {
            str(state.get("entityId") or ""): state
            for state in await self.state_hub.snapshot(normalized)
            if isinstance(state, dict)
        }
        pending = {
            entity_id for entity_id in normalized if state_requires_fetch_retry(entity_id, existing.get(entity_id))
        }
        if not pending:
            return outcome
        connection = await self._run_database(self.active_connection)
        if connection is None:
            outcome.failed.update(pending)
            return outcome
        client = await self.client_for(connection)
        last_missing: set[str] = set()
        last_failed: set[str] = set()
        for index, delay in enumerate((0, *STATE_FETCH_RETRY_DELAYS)):
            if delay:
                await asyncio.sleep(delay)
            requested = set(pending)
            # track_fetch_changes 记录本轮请求期间 StateHub 自己发生的变更（事件推送等），交给 merge 判断「HA 返回的旧快照」能不能覆盖内存里更新的值。
            async with self.state_hub.track_fetch_changes(requested) as invalidated:
                try:
                    batch = await client.fetch_state_batch(requested)
                    states = batch.states
                    last_missing = set(batch.missing)
                    last_failed = set(batch.failed)
                except HAClientError as error:
                    # 兜底：fetch_state_batch 内部已逐实体容错，这里防的是连接级失败（如 Client 建连即失败）。不能把异常抛到实时推送链路上（会拆掉整条 runtime WebSocket）；按「本轮无数据」处理，下面的 returned 为空集，所有实体留在 pending 里退避重试。
                    if index == len(STATE_FETCH_RETRY_DELAYS):
                        LOGGER.warning(
                            "批量拉取实体状态失败，本轮已跳过（重试 %d 次后仍失败）：%s",
                            len(STATE_FETCH_RETRY_DELAYS),
                            error,
                        )
                    else:
                        LOGGER.debug("批量拉取实体状态失败，稍后重试：%s", error)
                    states = []
                    last_missing = set()
                    last_failed = set(requested)
                merged = await self.state_hub.merge(states, invalidated=invalidated)
                outcome.changed.update(merged & normalized)
            # 本轮「请求了但没返回」的实体 = 网络失败，或 HA 侧暂时还没有这个实体（404）。必须保留在 pending 里，否则 pending 被清空后立刻 break，退避重试（共 3 轮）一次都跑不到——正是「HA 刚启动 / 集成未就绪」最需要重试的时刻。
            returned = {str(state.get("entity_id") or "") for state in states}
            pending = {entity_id for entity_id in requested if entity_id not in returned}
            last_missing &= pending
            last_failed &= pending
            if states:
                # 重试判据必须基于「合并后」的状态：HA 刚返回的那份可能仍残缺。
                current = await self.state_hub.snapshot({str(state.get("entity_id") or "") for state in states})
                pending.update(
                    entity_id
                    for state in current
                    if isinstance(state, dict)
                    and (entity_id := str(state.get("entityId") or "")) in requested
                    and
                    # 只对本轮请求过、且拿回来仍残缺的实体继续重试。
                    state_requires_fetch_retry(entity_id, state)
                )
            if not pending:
                break
        # 仍缺失的实体：明确 404 的归 missing，其余（网络失败/连接级失败/持续残缺）归 failed。
        outcome.missing.update(last_missing & pending)
        outcome.failed.update(pending - last_missing)
        return outcome

    # 连接生命周期外发：homeos 侧（app.py）依赖它维护 ``app.state.ha_connected``与 ``ha.connected`` / ``ha.disconnected`` / ``ha.reconnecting`` 事件。融合后本连接器是唯一 HA 连接，所以它必须是「HA 是否在线」的唯一事实源。

    def schedule_reconcile(self, connection_id: str) -> None:
        running = getattr(self, "_reconcile_task", None)
        if isinstance(running, asyncio.Task) and not running.done():
            return
        self._reconcile_task = asyncio.create_task(self._reconcile(connection_id), name="ha-reconcile")

    async def _cancel_reconcile(self) -> None:
        """取消在途的周期对账（重连 / 停机前调用），避免它和新一轮同步互相等锁。"""
        reconcile = getattr(self, "_reconcile_task", None)
        self._reconcile_task = None
        if reconcile is None or reconcile.done():
            return
        reconcile.cancel()
        await asyncio.gather(reconcile, return_exceptions=True)

    async def _reconcile(self, connection_id: str) -> None:
        record_ha_counter("reconcile")
        try:
            await self.sync_once(connection_id, reconciled=True)
        except asyncio.CancelledError:
            raise
        except Exception:
            # 对账失败不是致命错误：连接仍然活着，内存状态仍在实时更新，下一轮（或下一次重连）会重新对账。这里只留 DEBUG，避免刷屏。
            LOGGER.debug("HA 周期对账失败，下一轮重试", exc_info=True)

    async def sync_once(self, connection_id: str | None = None, reconciled: bool = False) -> dict[str, int]:
        async with self._sync_lock:
            generation = self._state_fetch_generation
            if connection_id:
                connection = await self._run_database(self._load_connection, connection_id)
            else:
                connection = await self._run_database(self.active_connection)
            if connection is None:
                raise HAClientError("请先配置 Home Assistant 连接。")
            await self._run_database(self._mark_sync_started, connection.id)
            started = time.monotonic()
            try:
                # 整段对账都在「变更追踪」窗口内：期间实时事件带来的状态更新会被记下，让 replace 知道哪些实体的内存值比这份快照新，从而不被旧值覆盖。
                async with (
                    self.state_hub.track_fetch_changes() as invalidated,
                    self._track_catalog_fetch(connection.id, full=True) as catalog_changes,
                ):
                    client = await self.client_for(connection)
                    try:
                        snapshot = await client.fetch_snapshot()
                    except IncompleteStateSnapshot as error:
                        # 不完整快照只能修复已观察到的状态，不能清空目录或触发全量清扫。
                        await self._merge_observations(connection, generation, invalidated, error.valid, None)
                        raise
                    self._report_registry_gaps(snapshot.entities, snapshot.devices, snapshot.areas)
                    if generation != self._state_fetch_generation:
                        raise HAClientError("Home Assistant 连接已切换，请重新同步。")
                    version = str(snapshot.config.get("version") or "").strip()
                    if version:
                        self.ha_version = version
                    catalog_changes.snapshot_ids = {
                        str(state.get("entity_id") or "") for state in snapshot.states if state.get("entity_id")
                    }
                    catalog_changes.applying_full_snapshot = True
                    self._live_seed = build_state_seed(snapshot.states)
                    counts = await self._run_database(
                        self._apply_snapshot,
                        connection.id,
                        snapshot,
                        reconciled=reconciled,
                        changes=catalog_changes,
                    )
                    self._confirm_registry(connection, generation, snapshot.entities, catalog_changes)
                    if self._connected and self.control_catalog is not None and self.control_catalog.unavailable:
                        self._schedule_registry_refresh(connection.id)
                    await self.refresh_persistent_entity_ids(ensure_states=False)
                    watched = await self.watched_entity_ids()
                    if generation != self._state_fetch_generation:
                        raise HAClientError("Home Assistant 连接已切换，请重新同步。")
                    source = self.cover_memory.connection_scope(connection)
                    same_source = self.state_hub.source_key in {"", source}
                    self.state_hub.source_key = source
                    if self.cover_memory.scope != source:
                        self.cover_memory.activate(connection)
                    await asyncio.to_thread(self.configure_covers_from_projects)
                    self._refresh_cover_times()
                    states = [
                        raw for raw in snapshot.states if str(raw.get("entity_id") or "") in watched
                    ]
                    prepared_states = await asyncio.to_thread(self.state_hub.prepare_replace_states, states)
                    await self.state_hub.replace_normalized(
                        prepared_states,
                        invalidated=invalidated if same_source else None,
                    )
                    await self._notify_state(
                        "initial",
                        {
                            "states": list(snapshot.states),
                            "preserve": sorted(invalidated.changed),
                        },
                    )
                await self._publish_catalog_changed(connection.id, "refreshed", counts)

                if not self._initial_sync_logged:
                    await self._log_event(
                        "success",
                        "实体同步",
                        f"""实体目录同步完成：{counts.get("entities", 0)} 个实体、{counts.get("devices", 0)} 个设备、{counts.get("areas", 0)} 个区域""",
                    )
                    self._initial_sync_logged = True
                # 记录最近一次全量成功时刻：重连时据此决定能否跳过全量（fast reconnect）。
                self._last_full_sync_at = time.monotonic()
                # 同时钉住「这份基线属于哪条连接」：换 HA 后旧基线必须作废（见 _can_fast_reconnect）。
                self._live_seed_connection_id = connection.id
                record_ha_counter("full_sync")
                record_ha_sync_latency("full_sync", (self._last_full_sync_at - started) * 1000)
                return counts
            except Exception as error:
                if generation == self._state_fetch_generation:
                    if self._connected and self.control_catalog is not None:
                        self._control_pool.catalog = self.control_catalog.with_registry(None)
                    if isinstance(error, IncompleteStateSnapshot):
                        self._schedule_registry_refresh(connection.id)
                await self._run_database(self._safe_record_error, connection.id, str(error))
                raise

    def _load_connection(self, connection_id: str) -> HAConnection:
        with self.database.session_factory() as database:
            connection = database.get(HAConnection, connection_id)
            if connection is None or not connection.is_active:
                raise HAClientError("Home Assistant 连接不存在或已停用。")
            database.expunge(connection)
            return connection

    def _mark_sync_started(self, connection_id: str) -> None:
        with self.database.session_factory() as database:
            state = database.get(HASyncState, connection_id) or HASyncState(connection_id=connection_id)
            state.status = "syncing"
            state.phase = "full_snapshot"
            state.last_started_at = utc_now()
            state.last_error = None
            database.add(state)
            database.commit()

    def _record_error(self, connection_id: str, message: str) -> None:
        safe_message = message[:2000]
        with self.database.session_factory() as database:
            connection = database.get(HAConnection, connection_id)
            if connection:
                connection.last_error = safe_message
            state = database.get(HASyncState, connection_id) or HASyncState(connection_id=connection_id)
            state.status = "error"
            state.phase = None
            state.last_error = safe_message
            database.add(state)
            database.commit()

    def _safe_record_error(self, connection_id: str, message: str) -> None:
        try:
            self._record_error(connection_id, message)
        except Exception:
            LOGGER.error("Home Assistant 连接错误写入失败\n%s", safe_text(traceback.format_exc(), limit=12000))

    def _mark_connected(self, connection_id: str) -> None:
        with self.database.session_factory() as database:
            connection = database.get(HAConnection, connection_id)
            if connection:
                connection.last_connected_at = utc_now()
                connection.last_error = None
            state = database.get(HASyncState, connection_id)
            if state:
                state.status = "connected"
                state.phase = None
                state.last_error = None
            database.commit()
        self._runtime_error = None

    @staticmethod
    def _device_registry_metadata(item: dict) -> str:
        return json.dumps(
            {
                "integrations": sorted(
                    {
                        value[0]
                        for value in item.get("identifiers") or []
                        if isinstance(value, (list, tuple)) and len(value) == 2 and isinstance(value[0], str)
                    }
                ),
                "configEntryIds": sorted(
                    {value for value in item.get("config_entries") or [] if isinstance(value, str)}
                ),
                "viaDeviceId": item.get("via_device_id"),
                "entryType": item.get("entry_type"),
            },
            ensure_ascii=False,
        )

    @staticmethod
    def _status(disabled_by: str | None) -> str:
        return "disabled" if disabled_by else "active"

    @staticmethod
    def _assign_entity_registry_fields(
        record: HAEntity,
        *,
        entity_id: str,
        registry: dict,
        attributes: dict,
    ) -> bool:
        changed = False
        desired: dict[str, Any] = {"domain": entity_id.partition(".")[0]}
        if registry:
            desired.update(
                platform=registry.get("platform"),
                translation_key=registry.get("translation_key"),
                has_entity_name=registry.get("has_entity_name"),
                unique_id=registry.get("unique_id"),
                device_id=registry.get("device_id"),
                area_id=registry.get("area_id"),
                name=registry.get("name") or attributes.get("friendly_name") or registry.get("original_name"),
                original_name=registry.get("original_name"),
                icon=registry.get("icon") or attributes.get("icon"),
                disabled_by=registry.get("disabled_by"),
            )
        else:
            desired["name"] = record.name or attributes.get("friendly_name")
            desired["icon"] = attributes.get("icon") or record.icon
        for attribute, value in desired.items():
            if getattr(record, attribute) != value:
                setattr(record, attribute, value)
                changed = True
        if registry:
            # 精度是 HA options 的派生值，走同一个「变了才算」的判定。
            before = (record.display_precision, record.suggested_display_precision)
            apply_sensor_display_precision(record, registry)
            if (record.display_precision, record.suggested_display_precision) != before:
                changed = True
        return changed

    def _sync_snapshot_entities(
        self,
        database,
        *,
        connection_id: str,
        seen_entities: set[str],
        state_by_id: dict[str, dict],
        registry_by_id: dict[str, dict],
        now,
        excluded: frozenset[str] | set[str] = frozenset(),
    ) -> None:
        """按快照 upsert 实体并标记缺失；只把真正变化的行标脏。"""
        existing_entities = {
            entity.entity_id: entity
            for entity in database.scalars(select(HAEntity).where(HAEntity.connection_id == connection_id))
        }
        unchanged_ids: list[str] = []
        for entity_id in seen_entities:
            if entity_id in excluded:
                continue
            registry = registry_by_id.get(entity_id, {})
            state = state_by_id.get(entity_id, {})
            attributes = state.get("attributes") or {}
            record = existing_entities.get(entity_id)
            created = record is None
            if record is None:
                record = HAEntity(connection_id=connection_id, entity_id=entity_id, domain=entity_id.partition(".")[0])
                database.add(record)
            changed = self._assign_entity_registry_fields(
                record, entity_id=entity_id, registry=registry, attributes=attributes
            )
            status = self._status(record.disabled_by)
            if record.sync_status != status:
                record.sync_status = status
                changed = True
            if record.missing_since is not None:
                record.missing_since = None
                changed = True
            if created or changed:
                record.last_seen_at = now
            else:
                unchanged_ids.append(entity_id)
        # 未变化行不再逐个 ORM 赋值（700+ 行会整表进 UPDATE），按块合并成一条指令刷新。
        for chunk in _chunked(unchanged_ids):
            database.execute(
                update(HAEntity)
                .where(HAEntity.connection_id == connection_id, HAEntity.entity_id.in_(chunk))
                .values(last_seen_at=now)
                .execution_options(synchronize_session=False)
            )
        for entity_id, record in existing_entities.items():
            if entity_id not in seen_entities and entity_id not in excluded:
                if record.sync_status != "missing":
                    record.sync_status = "missing"
                    record.missing_since = now

    def _sync_snapshot_devices(
        self,
        database,
        *,
        connection_id: str,
        snapshot: HASnapshot,
        now,
    ) -> set[str]:
        """按快照 upsert 设备并标记缺失，返回 seen_devices。"""
        existing_devices = {
            device.device_id: device
            for device in database.scalars(select(HADevice).where(HADevice.connection_id == connection_id))
        }
        seen_devices = (
            {device_id for device_id, device in existing_devices.items() if device.sync_status != "missing"}
            if snapshot.devices is None
            else set()
        )
        for device_entry in snapshot.devices or []:
            device_id = str(device_entry.get("id") or "")
            if not device_id:
                continue
            seen_devices.add(device_id)
            record = existing_devices.get(device_id)
            if record is None:
                record = HADevice(connection_id=connection_id, device_id=device_id)
                database.add(record)
            record.name = device_entry.get("name")
            record.name_by_user = device_entry.get("name_by_user")
            record.registry_metadata_json = self._device_registry_metadata(device_entry)
            record.manufacturer = device_entry.get("manufacturer")
            record.model = device_entry.get("model")
            record.area_id = device_entry.get("area_id")
            record.disabled_by = device_entry.get("disabled_by")
            record.sync_status = self._status(record.disabled_by)
            record.last_seen_at = now
            record.missing_since = None
        if snapshot.devices is not None:
            for device_id, record in existing_devices.items():
                if device_id not in seen_devices:
                    if record.sync_status != "missing":
                        record.sync_status = "missing"
                        record.missing_since = now
        return seen_devices

    def _sync_snapshot_areas(
        self,
        database,
        *,
        connection_id: str,
        snapshot: HASnapshot,
        now,
    ) -> set[str]:
        """按快照 upsert 区域并标记缺失，返回 seen_areas。"""
        existing_areas = {
            area.area_id: area for area in database.scalars(select(HAArea).where(HAArea.connection_id == connection_id))
        }
        seen_areas = (
            {area_id for area_id, area in existing_areas.items() if area.sync_status != "missing"}
            if snapshot.areas is None
            else set()
        )
        for area_entry in snapshot.areas or []:
            area_id = str(area_entry.get("area_id") or area_entry.get("id") or "")
            if not area_id:
                continue
            seen_areas.add(area_id)
            record = existing_areas.get(area_id)
            if record is None:
                record = HAArea(
                    connection_id=connection_id, area_id=area_id, name=str(area_entry.get("name") or area_id)
                )
                database.add(record)
            record.name = str(area_entry.get("name") or area_id)
            record.aliases_json = json.dumps(area_entry.get("aliases") or [], ensure_ascii=False)
            # 图标是 HA 侧的真源；本地只读同步，不回写（避免把同步结果当成用户编辑）。
            record.icon = str(area_entry.get("icon") or "") or None
            record.sync_status = "active"
            record.last_seen_at = now
            record.missing_since = None
        if snapshot.areas is not None:
            for area_id, record in existing_areas.items():
                if area_id not in seen_areas:
                    if record.sync_status != "missing":
                        record.sync_status = "missing"
                        record.missing_since = now
        return seen_areas

    def _finalize_snapshot_sync(
        self,
        database,
        *,
        connection_id: str,
        snapshot: HASnapshot,
        reconciled: bool,
        now,
        seen_counts: tuple[set[str], set[str], set[str]],
    ) -> None:
        """更新连接与 sync_state 计数并提交。"""
        seen_entities, seen_devices, seen_areas = seen_counts
        connection = database.get(HAConnection, connection_id)
        if connection:
            connection.ha_version = snapshot.config.get("version") or connection.ha_version
            connection.last_connected_at = now
            connection.last_error = None
        sync_state = database.get(HASyncState, connection_id) or HASyncState(connection_id=connection_id)
        sync_state.status = "connected"
        sync_state.phase = None
        sync_state.last_completed_at = now
        sync_state.last_full_sync_at = now
        sync_state.catalog_revision = (sync_state.catalog_revision or 0) + 1
        if reconciled:
            sync_state.last_reconciled_at = now
        sync_state.entity_count = len(seen_entities)
        sync_state.device_count = len(seen_devices)
        sync_state.area_count = len(seen_areas)
        sync_state.last_error = None
        database.add(sync_state)
        database.commit()

    def _apply_snapshot(
        self,
        connection_id: str,
        snapshot: HASnapshot,
        reconciled: bool,
        changes: CatalogFetchChanges | None = None,
    ) -> dict[str, int]:
        now = utc_now()
        state_by_id = {
            str(state_entry.get("entity_id")): state_entry
            for state_entry in snapshot.states
            if state_entry.get("entity_id")
        }
        registry_by_id = {
            str(registry_entry.get("entity_id")): registry_entry
            for registry_entry in snapshot.entities or []
            if registry_entry.get("entity_id")
        }
        if changes is not None:
            # 抓取期间实时状态带的名称/图标比快照更新，覆盖快照里的旧值。
            for entity_id, metadata in changes.state_metadata.items():
                state_entry = state_by_id.get(entity_id)
                if state_entry is None or not isinstance(metadata, dict):
                    continue
                merged_attrs = dict(state_entry.get("attributes") or {})
                merged_attrs.update(metadata)
                state_by_id[entity_id] = {**state_entry, "attributes": merged_attrs}
        seen_entities = set(state_by_id) | set(registry_by_id)
        with self.database.session_factory() as database:
            self._sync_snapshot_entities(
                database,
                connection_id=connection_id,
                seen_entities=seen_entities,
                state_by_id=state_by_id,
                registry_by_id=registry_by_id,
                now=now,
                excluded=changes.entities if changes is not None else frozenset(),
            )
            seen_devices = self._sync_snapshot_devices(
                database, connection_id=connection_id, snapshot=snapshot, now=now
            )
            seen_areas = self._sync_snapshot_areas(database, connection_id=connection_id, snapshot=snapshot, now=now)
            self._finalize_snapshot_sync(
                database,
                connection_id=connection_id,
                snapshot=snapshot,
                reconciled=reconciled,
                now=now,
                seen_counts=(seen_entities, seen_devices, seen_areas),
            )
        self._known_entity_ids = {key for key in self._known_entity_ids if key[0] != connection_id}
        excluded_ids = changes.entities if changes is not None else frozenset()
        self._known_entity_ids.update(
            (connection_id, entity_id) for entity_id in seen_entities if entity_id not in excluded_ids
        )
        return {"entities": len(seen_entities), "devices": len(seen_devices), "areas": len(seen_areas)}

    def _apply_incremental_state(self, connection_id: str, raw_state: dict[str, Any]) -> bool:
        """单条入口（供一次性调用方使用；实时链路走批量版）。"""
        return self._apply_incremental_states(connection_id, [raw_state])

    def _apply_removed_states(self, connection_id: str, entity_ids: list[str]) -> bool:
        """把一批「HA 已删除」的实体标记为 ``missing``，返回目录是否变化。

        只标记不物理删除：实体注册表与引用关系（自动化、看板、3D 场景）仍要能解析出
        这些 id，物理删除会让引用变成悬空外键。展示侧统一按 ``sync_status != 'missing'``
        过滤，因此 ``missing`` 等价于「不存在」，且下次全量对账若它又出现会自动复活。
        """
        targets = sorted({str(entity_id) for entity_id in entity_ids if str(entity_id)})
        if not targets:
            return False
        now = utc_now()
        catalog_changed = False
        target_set = set(targets)
        with self.database.session_factory() as database:
            for chunk in _chunked(targets):
                rows = list(
                    database.scalars(
                        select(HAEntity).where(
                            HAEntity.connection_id == connection_id,
                            HAEntity.entity_id.in_(chunk),
                        )
                    )
                )
                for record in rows:
                    if record.sync_status == "missing":
                        continue
                    record.sync_status = "missing"
                    record.missing_since = now
                    catalog_changed = True
            if catalog_changed:
                database.execute(
                    update(HASyncState)
                    .where(HASyncState.connection_id == connection_id)
                    .values(catalog_revision=func.coalesce(HASyncState.catalog_revision, 0) + 1)
                    .execution_options(synchronize_session=False)
                )
                database.commit()
        if catalog_changed:
            self._known_entity_ids = {
                key for key in self._known_entity_ids if not (key[0] == connection_id and key[1] in target_set)
            }
        return catalog_changed

    def _apply_incremental_states(self, connection_id: str, raw_states: list[dict[str, Any]]) -> bool:
        """批量落库一批增量状态，返回实体目录是否有变化。

        `_apply_incremental_state` 的批量化版本：WS 场景切换 / 全屋开关时 HA 一次推送几十上百条
        `state_changed`，逐条各开一次 session + commit 就是 N 次 fsync，这里合成一次事务。
        逐条语义不变：只更新「未登记」或「到了刷盘窗口」的实体，目录版本号按新增条数累加。
        """
        monotonic_now = time.monotonic()
        flush_incremental = (
            monotonic_now - self._incremental_flushed_at.get(connection_id, 0) >= INCREMENTAL_FLUSH_SECONDS
        )
        targets: list[tuple[str, dict[str, Any]]] = []
        for raw_state in raw_states:
            entity_id = str(raw_state.get("entity_id") or "")
            if not entity_id:
                continue
            if (connection_id, entity_id) in self._known_entity_ids and not flush_incremental:
                continue
            targets.append((entity_id, raw_state))
        if not targets:
            return False
        catalog_changed = False
        added_count = 0
        now = utc_now()
        with self.database.session_factory() as database:
            # 一次取回本批所有仍需落库的实体行：此前循环里逐条 ``select(HAEntity)``，全屋场景变化（几十上百条）在刷盘窗口就是 N 次查询。
            existing: dict[str, HAEntity] = {}
            for chunk in _chunked([entity_id for entity_id, _ in targets]):
                for record in database.scalars(
                    select(HAEntity).where(
                        HAEntity.connection_id == connection_id,
                        HAEntity.entity_id.in_(chunk),
                    )
                ):
                    existing[record.entity_id] = record
            touched_known_ids: list[str] = []
            new_records: list[HAEntity] = []
            for entity_id, raw_state in targets:
                if (connection_id, entity_id) in self._known_entity_ids:
                    # 已登记且到了刷盘窗口：只更新同步时间，不动实体行（与逐条实现一致）。
                    touched_known_ids.append(entity_id)
                    continue
                attributes = raw_state.get("attributes") or {}
                record = existing.get(entity_id)
                if record is None:
                    record = HAEntity(
                        connection_id=connection_id,
                        entity_id=entity_id,
                        domain=entity_id.partition(".")[0],
                        name=attributes.get("friendly_name"),
                        icon=attributes.get("icon"),
                    )
                    new_records.append(record)
                    catalog_changed = True
                    added_count += 1
                elif record.sync_status == "missing":
                    catalog_changed = True
                record.sync_status = "active"
                record.name = attributes.get("friendly_name") or record.name
                record.icon = attributes.get("icon") or record.icon
                record.last_seen_at = now
                record.missing_since = None
                self._known_entity_ids.add((connection_id, entity_id))
            if new_records:
                database.add_all(new_records)
            # 已登记实体只改时间戳：合并成按批的 UPDATE，而不是逐行 ORM 刷新。
            if touched_known_ids:
                for chunk in _chunked(touched_known_ids):
                    database.execute(
                        update(HAEntity)
                        .where(
                            HAEntity.connection_id == connection_id,
                            HAEntity.entity_id.in_(chunk),
                        )
                        .values(last_seen_at=now)
                        .execution_options(synchronize_session=False)
                    )
            if flush_incremental or catalog_changed:
                state = database.get(HASyncState, connection_id) or HASyncState(
                    connection_id=connection_id, status="connected"
                )
                _bump_sync_state_catalog(
                    state,
                    flush_incremental=flush_incremental,
                    catalog_changed=catalog_changed,
                    added_count=added_count,
                )
                database.add(state)
            if flush_incremental:
                self._incremental_flushed_at[connection_id] = monotonic_now
            database.commit()
        return catalog_changed

    def catalog_counts(self, connection_id: str) -> dict[str, int]:
        with self.database.session_factory() as database:
            return self._active_catalog_counts(database, connection_id)

    @staticmethod
    def _active_catalog_counts(database, connection_id: str) -> dict[str, int]:
        return {
            "entities": int(
                database.scalar(
                    select(func.count())
                    .select_from(HAEntity)
                    .where(HAEntity.connection_id == connection_id, HAEntity.sync_status != "missing")
                )
                or 0
            ),
            "devices": int(
                database.scalar(
                    select(func.count())
                    .select_from(HADevice)
                    .where(HADevice.connection_id == connection_id, HADevice.sync_status != "missing")
                )
                or 0
            ),
            "areas": int(
                database.scalar(
                    select(func.count())
                    .select_from(HAArea)
                    .where(HAArea.connection_id == connection_id, HAArea.sync_status != "missing")
                )
                or 0
            ),
        }
