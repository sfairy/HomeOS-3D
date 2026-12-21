"""HA 注册表事件订阅与防抖刷新。"""

from __future__ import annotations

import asyncio
import json
import traceback
from typing import Any

from sqlalchemy import select

from .client import HAClientError
from .service_contract import HAConnectorHost
from .service_retry import (
    LOGGER,
    REGISTRY_REFRESH_DEBOUNCE_SECONDS,
)
from ..display_precision import apply_sensor_display_precision
from .....platform.database.models import (
    HAArea,
    HADevice,
    HAEntity,
    HASyncState,
    utc_now,
)
from .....platform.runtime.log_redaction import safe_text


def _event_changes(event_data: dict[str, Any]) -> dict[str, Any]:
    """``changes`` 只接受 dict；其它形状按「没有变更前值」处理。"""
    changes = event_data.get('changes')
    return changes if isinstance(changes, dict) else {}


class HARegistryMixin(HAConnectorHost):
    """HA 注册表事件订阅与防抖刷新。"""

    # Pyright attribute declarations (跨 mixin 共享字段)
    # 注意：``_track_catalog_fetch`` / ``_report_registry_gaps`` / ``_confirm_registry``
    # 实现在 ``HASyncMixin``，声明放在 ``HAConnectorHost``，不能在这里写 ``= None``，
    # 否则会因 MRO 顺序（本 mixin 排在 ``HASyncMixin`` 之前）遮蔽真实方法。
    _state_fetch_generation: int = 0
    connected: bool = False
    control_catalog: Any = None
    _registry_reads: dict[Any, Any] = {}

    def _apply_registry_event(self, connection_id: str, event_type: str, event_data: dict[str, Any]) -> str | None:
        """把一条 HA 注册表事件落到库内，并推进同步状态。

        三种事件（entity / device / area）的差别只在于「哪张表、哪些字段」，
        共同收尾（计数 + ``HASyncState`` + commit）在 ``_commit_registry_state``。
        返回 ``action`` 供调用方判断是否需要广播；事件被忽略时返回 ``None``，
        **且不产生任何写入** —— 缺 id 的事件不该让 ``catalog_revision`` 自增。
        """
        applied = self._apply_registry_events_batch(connection_id, [(event_type, event_data)])
        return applied[0][2] if applied else None

    def _apply_registry_events_batch(
        self, connection_id: str, events: list[tuple[str, dict[str, Any]]]
    ) -> list[tuple[str, dict[str, Any], str]]:
        """在一**个**事务里落一批注册表事件，返回真正生效的 ``(类型, 数据, action)``。

        为什么成批：HA 重启 / 集成重载时 ``entity_registry_updated`` 会成串到达，
        逐条路径每条都要开一次 session、提交一次、跑三次 ``COUNT(*)``。合并成批后
        事务数与计数查询都从 O(N) 降到 O(1)，收包循环也不再被它阻塞
        （调用方在独立 worker 里跑，见 ``service_live._run_registry_worker``）。
        """
        applied_events: list[tuple[str, dict[str, Any], str]] = []
        now = utc_now()
        with self.database.session_factory() as database:
            for event_type, event_data in events:
                action = str(event_data.get('action') or 'update')
                if action not in {'create', 'remove', 'update'}:
                    continue
                if event_type == 'entity_registry_updated':
                    applied = self._apply_entity_registry_event(
                        database, connection_id, action, event_data, _event_changes(event_data), now
                    )
                elif event_type == 'device_registry_updated':
                    applied = self._apply_device_registry_event(database, connection_id, action, event_data, now)
                elif event_type == 'area_registry_updated':
                    applied = self._apply_area_registry_event(database, connection_id, action, event_data, now)
                else:
                    applied = False
                if applied:
                    applied_events.append((event_type, event_data, action))
            if not applied_events:
                return []
            self._commit_registry_state(database, connection_id, now)
        return applied_events

    def _apply_entity_registry_event(self, database, connection_id: str, action: str, event_data: dict[str, Any], changes: dict[str, Any], now) -> bool:
        """``entity_registry_updated``：含 entity_id 改名（改名要连旧行一起搬）。"""
        entity_id = str(event_data.get('entity_id') or '')
        if not entity_id:
            return False
        old_entity_id = str(changes.get('entity_id') or '')
        record = database.scalar(select(HAEntity).where(HAEntity.connection_id == connection_id, HAEntity.entity_id == entity_id))
        if old_entity_id and old_entity_id != entity_id:
            record = self._rename_entity_row(database, connection_id, old_entity_id, entity_id, record, now)
        if record is None:
            record = HAEntity(connection_id=connection_id, entity_id=entity_id, domain=entity_id.partition('.')[0])
            database.add(record)
        if action == 'remove':
            record.sync_status = 'missing'
            record.missing_since = now
            self._known_entity_ids.discard((connection_id, entity_id))
        else:
            self._apply_entity_event_fields(database, connection_id, record, entity_id, event_data, changes, now)
        return True

    def _rename_entity_row(self, database, connection_id: str, old_entity_id: str, entity_id: str, record, now):
        """HA 侧改了 entity_id：旧行直接搬过来，而不是新建一行再留一条 missing。

        ``record`` 非空说明新 id 已经存在（同一个 id 被复用），此时旧行标记 missing，
        不能两行抢同一个主键语义。
        """
        old_record = database.scalar(select(HAEntity).where(HAEntity.connection_id == connection_id, HAEntity.entity_id == old_entity_id))
        if old_record is not None and record is None:
            old_record.entity_id = entity_id
            old_record.domain = entity_id.partition('.')[0]
            record = old_record
        elif old_record is not None:
            old_record.sync_status = 'missing'
            old_record.missing_since = now
        self._known_entity_ids.discard((connection_id, old_entity_id))
        return record

    def _apply_entity_event_fields(self, database, connection_id: str, record: HAEntity, entity_id: str, event_data: dict[str, Any], changes: dict[str, Any], now) -> None:
        """把事件里的字段抄到实体行上（只抄事件真正带了的字段）。"""
        if 'disabled_by' in event_data:
            record.disabled_by = event_data.get('disabled_by')
        elif 'disabled_by' in changes:
            record.disabled_by = 'registry' if changes.get('disabled_by') is None else None
        for field in ('platform', 'translation_key', 'unique_id', 'device_id', 'area_id', 'name', 'original_name', 'icon'):
            if field in event_data:
                setattr(record, field, event_data.get(field))
        if 'has_entity_name' in event_data:
            record.has_entity_name = event_data.get('has_entity_name')
        # 精度只写在 ``options.sensor`` 里。``changes`` 存的是**变更前**旧值，绝不能回落到 changes.options，否则精度会短暂回退到旧显示，直到防抖全量刷新。
        if 'options' in event_data and isinstance(event_data.get('options'), dict):
            apply_sensor_display_precision(record, {'entity_id': entity_id, 'options': event_data['options']})
        record.domain = entity_id.partition('.')[0]
        record.sync_status = self._status(record.disabled_by)
        record.last_seen_at = now
        record.missing_since = None
        self._known_entity_ids.add((connection_id, entity_id))

    def _apply_device_registry_event(self, database, connection_id: str, action: str, event_data: dict[str, Any], now) -> bool:
        """``device_registry_updated``：设备表没有改名语义，删除只标 missing。"""
        device_id = str(event_data.get('device_id') or event_data.get('id') or '')
        if not device_id:
            return False
        record = database.scalar(select(HADevice).where(HADevice.connection_id == connection_id, HADevice.device_id == device_id))
        if record is None:
            record = HADevice(connection_id=connection_id, device_id=device_id)
            database.add(record)
        if action == 'remove':
            record.sync_status = 'missing'
            record.missing_since = now
        else:
            for field in ('name', 'name_by_user', 'manufacturer', 'model', 'area_id', 'disabled_by'):
                if field in event_data:
                    setattr(record, field, event_data.get(field))
            record.sync_status = self._status(record.disabled_by)
            record.last_seen_at = now
            record.missing_since = None
        return True

    def _apply_area_registry_event(self, database, connection_id: str, action: str, event_data: dict[str, Any], now) -> bool:
        """``area_registry_updated``：区域永远是 active（没有 disabled 概念）。"""
        area_id = str(event_data.get('area_id') or event_data.get('id') or '')
        if not area_id:
            return False
        record = database.scalar(select(HAArea).where(HAArea.connection_id == connection_id, HAArea.area_id == area_id))
        if record is None:
            record = HAArea(connection_id=connection_id, area_id=area_id, name=str(event_data.get('name') or area_id))
            database.add(record)
        if action == 'remove':
            record.sync_status = 'missing'
            record.missing_since = now
        else:
            if 'name' in event_data:
                record.name = str(event_data.get('name') or area_id)
            if 'aliases' in event_data:
                record.aliases_json = json.dumps(event_data.get('aliases') or [], ensure_ascii=False)
            record.sync_status = 'active'
            record.last_seen_at = now
            record.missing_since = None
        return True

    def _commit_registry_state(self, database, connection_id: str, now) -> dict[str, int]:
        """重算活跃计数、推进 ``HASyncState`` 并提交；增量与快照两条路径共用。"""
        database.flush()
        counts = self._active_catalog_counts(database, connection_id)
        state = database.get(HASyncState, connection_id) or HASyncState(connection_id=connection_id)
        state.status = 'connected'
        state.phase = None
        state.last_incremental_at = now
        state.catalog_revision = (state.catalog_revision or 0) + 1
        state.entity_count = counts['entities']
        state.device_count = counts['devices']
        state.area_count = counts['areas']
        state.last_error = None
        database.add(state)
        database.commit()
        return counts

    def _apply_registry_snapshot(
        self,
        connection_id: str,
        entities: list[dict[str, Any]] | None,
        devices: list[dict[str, Any]] | None,
        areas: list[dict[str, Any]] | None,
        changes: Any = None,
    ) -> dict[str, int] | None:
        """全量注册表快照：三类各自 upsert，再统一收尾。"""
        if entities is None and devices is None and areas is None:
            return None
        now = utc_now()
        with self.database.session_factory() as database:
            if entities:
                self._upsert_snapshot_entities(
                    database,
                    connection_id,
                    entities,
                    now,
                    excluded=changes.entities if changes is not None else frozenset(),
                )
            if devices:
                self._upsert_snapshot_devices(
                    database,
                    connection_id,
                    devices,
                    now,
                    excluded=changes.devices if changes is not None else frozenset(),
                )
            if areas:
                self._upsert_snapshot_areas(
                    database,
                    connection_id,
                    areas,
                    now,
                    excluded=changes.areas if changes is not None else frozenset(),
                )
            return self._commit_registry_state(database, connection_id, now)

    def _upsert_snapshot_entities(
        self,
        database,
        connection_id: str,
        entities: list[dict[str, Any]],
        now,
        excluded: frozenset[str] | set[str] = frozenset(),
    ) -> None:
        existing_entities = {
            record.entity_id: record
            for record in database.scalars(select(HAEntity).where(HAEntity.connection_id == connection_id))
        }
        for item in entities:
            entity_id = str(item.get('entity_id') or '')
            if not entity_id or entity_id in excluded:
                continue
            record = existing_entities.get(entity_id)
            if record is None:
                record = HAEntity(connection_id=connection_id, entity_id=entity_id, domain=entity_id.partition('.')[0])
                database.add(record)
                existing_entities[entity_id] = record
            record.domain = entity_id.partition('.')[0]
            record.platform = item.get('platform')
            record.translation_key = item.get('translation_key')
            record.has_entity_name = item.get('has_entity_name')
            record.unique_id = item.get('unique_id')
            record.device_id = item.get('device_id')
            record.area_id = item.get('area_id')
            record.name = item.get('name') or item.get('original_name') or record.name
            record.original_name = item.get('original_name')
            record.icon = item.get('icon') or record.icon
            record.disabled_by = item.get('disabled_by')
            apply_sensor_display_precision(record, item)
            record.sync_status = self._status(record.disabled_by)
            record.last_seen_at = now
            record.missing_since = None
            self._known_entity_ids.add((connection_id, entity_id))

    def _upsert_snapshot_devices(
        self,
        database,
        connection_id: str,
        devices: list[dict[str, Any]],
        now,
        excluded: frozenset[str] | set[str] = frozenset(),
    ) -> None:
        existing_devices = {
            record.device_id: record
            for record in database.scalars(select(HADevice).where(HADevice.connection_id == connection_id))
        }
        for item in devices:
            device_id = str(item.get('id') or '')
            if not device_id or device_id in excluded:
                continue
            record = existing_devices.get(device_id)
            if record is None:
                record = HADevice(connection_id=connection_id, device_id=device_id)
                database.add(record)
                existing_devices[device_id] = record
            record.name = item.get('name')
            record.name_by_user = item.get('name_by_user')
            record.registry_metadata_json = self._device_registry_metadata(item)
            record.manufacturer = item.get('manufacturer')
            record.model = item.get('model')
            record.area_id = item.get('area_id')
            record.disabled_by = item.get('disabled_by')
            record.sync_status = self._status(record.disabled_by)
            record.last_seen_at = now
            record.missing_since = None

    def _upsert_snapshot_areas(
        self,
        database,
        connection_id: str,
        areas: list[dict[str, Any]],
        now,
        excluded: frozenset[str] | set[str] = frozenset(),
    ) -> None:
        existing_areas = {
            record.area_id: record
            for record in database.scalars(select(HAArea).where(HAArea.connection_id == connection_id))
        }
        for item in areas:
            area_id = str(item.get('area_id') or item.get('id') or '')
            if not area_id or area_id in excluded:
                continue
            record = existing_areas.get(area_id)
            if record is None:
                record = HAArea(connection_id=connection_id, area_id=area_id, name=str(item.get('name') or area_id))
                database.add(record)
                existing_areas[area_id] = record
            record.name = str(item.get('name') or area_id)
            record.aliases_json = json.dumps(item.get('aliases') or [], ensure_ascii=False)
            record.sync_status = 'active'
            record.last_seen_at = now
            record.missing_since = None

    def _schedule_registry_refresh(self, connection_id: str) -> None:
        current = self._registry_refresh_tasks.get(connection_id)
        if current is not None and not current.done():
            current.cancel()
        self._registry_refresh_tasks[connection_id] = asyncio.create_task(self._debounced_registry_refresh(connection_id), name = f'ha-registry-refresh-{connection_id}')

    async def _debounced_registry_refresh(self, connection_id: str) -> None:
        try:
            await asyncio.sleep(REGISTRY_REFRESH_DEBOUNCE_SECONDS)
            async with self._sync_lock:
                generation = self._state_fetch_generation
                connection = await self._run_database(self._load_connection, connection_id)
                async with self._track_catalog_fetch(connection_id) as catalog_changes:
                    entities, devices, areas = await (await self.client_for(connection)).fetch_registries()
                    self._report_registry_gaps(entities, devices, areas)
                    if generation != self._state_fetch_generation:
                        raise HAClientError("Home Assistant 连接已切换，请重新同步。")
                    counts = await self._run_database(
                        self._apply_registry_snapshot,
                        connection_id,
                        entities,
                        devices,
                        areas,
                        changes=catalog_changes,
                    )
                    self._confirm_registry(connection, generation, entities, catalog_changes)
            if counts is not None:
                await self._publish_catalog_changed(connection_id, 'metadata_refreshed', counts)

        except asyncio.CancelledError:
            raise
        except Exception as error:
            await self._log_event('error', '实体同步', f'Home Assistant 实体目录刷新失败：{error}', details = traceback.format_exc())
            LOGGER.error('Home Assistant 实体目录刷新失败\n%s', safe_text(traceback.format_exc(), limit = 12000))
        finally:
            current = self._registry_refresh_tasks.get(connection_id)
            if current is asyncio.current_task():
                self._registry_refresh_tasks.pop(connection_id, None)

    async def _read_registry_target(self, catalog: Any, connection: Any, entity_id: str) -> Any:
        """读取单个实体的注册表条目；失败返回带 code 的字典供调用方区分不支持。"""
        try:
            async with asyncio.timeout(min(5.0, float(self.settings.ha_request_timeout_seconds or 10))):
                client = await self.client_for(connection)
                return await client.fetch_registry_entry(entity_id)
        except TimeoutError:
            return {"code": "timeout"}
        except HAClientError as error:
            code = str(getattr(error, "code", "") or "error")
            return {"code": code}
        except Exception:
            LOGGER.debug("读取控制目标注册表失败", exc_info=True)
            return {"code": "error"}

    async def confirm_control_target(
        self, catalog: Any, connection: Any, entity: Any, *, direct: bool = False
    ) -> bool:
        """发送前确认控制目标仍与目录准入一致，避免把指令发给已改名/禁用的实体。"""
        if not self.connected:
            return False
        current = self.control_catalog
        if not catalog.same_lookup(current, entity.entity_id):
            return bool(catalog.still_matches(current, entity))
        key = (id(catalog), entity.entity_id)
        task = self._registry_reads.get(key)
        if task is None or task.done():
            task = asyncio.create_task(
                self._read_registry_target(catalog, connection, entity.entity_id),
                name=f"ha-registry-read-{entity.entity_id}",
            )
            self._registry_reads[key] = task
            task.add_done_callback(lambda _task, k=key: self._registry_reads.pop(k, None))
        try:
            row = await asyncio.shield(task)
        except asyncio.CancelledError:
            if task.cancelled():
                raise
            raise
        current = self.control_catalog
        if not self.connected or not catalog.still_matches(current, entity):
            return False
        if current is None:
            return False
        code = str(row.get("code") or "") if isinstance(row, dict) else ""
        unsupported = code in {"unauthorized", "unknown_command"}
        if isinstance(row, dict) and catalog.matches_entry(entity, row):
            return True
        if not catalog.same_lookup(current, entity.entity_id):
            return bool(row is None or unsupported) and entity.entity_id in current.confirmed
        if direct and (unsupported or code == "not_found") and (catalog.unavailable or catalog.bindings is None):
            states = await self.state_hub.snapshot({entity.entity_id})
            if not self.connected or not catalog.same_lookup(self.control_catalog, entity.entity_id):
                return False
            state = states[0] if states else None
            return bool(state) and state.get("available") is not False and state.get("availabilityReason") != "unknown"
        return False
