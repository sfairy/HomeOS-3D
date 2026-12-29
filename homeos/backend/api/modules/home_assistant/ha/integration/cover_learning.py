"""Bounded travel observation attached to existing authorized cover watches."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from datetime import UTC
from types import SimpleNamespace
from typing import Any

from sqlalchemy import select

from .client import HAClientError
from .cover_travel import TravelRun, history_samples, is_dual_axis, learn, timestamp
from .....platform.database.models import HAConnection, HADevice, HAEntity

LOG = logging.getLogger(__name__)
DREAM_PATTERN = re.compile(r"梦幻|竖帘|垂直帘|\bnovo|[._]dream", re.IGNORECASE)
DREAM_ENTITY_PATTERN = re.compile(r"梦幻|竖帘|垂直帘|[._]novo[._]|[._]dream[._]", re.IGNORECASE)


class CoverWatches(set):
    """Return metadata and IDs atomically from the catalog worker."""

    connection_id: str | None = None

    def __init__(self, values: Any = ()) -> None:
        super().__init__(values)
        self.connection_id = None
        self.covers: dict[str, SimpleNamespace] = {}
        self.sensors: dict[str, str] = {}
        self.inverse: set[str] = set()
        self.dream: set[str] = set()

    def classify(self, value: Any) -> None:
        if isinstance(value, list):
            for child in value:
                self.classify(child)
            return
        if not isinstance(value, dict):
            return
        props = value.get("properties") if isinstance(value.get("properties"), dict) else {}
        bindings = value.get("bindings") if isinstance(value.get("bindings"), dict) else {}
        entity = bindings.get("entity") if isinstance(bindings.get("entity"), dict) else None
        eid = entity.get("entityId") if isinstance(entity, dict) else value.get("entityId")
        if isinstance(eid, str) and eid.startswith("cover."):
            self.add(eid)
            if bool(value.get("positionReversed")) != bool(value.get("liftReversed")):
                self.inverse.add(eid)
            kind = props.get("coverKind") or value.get("coverKind") or entity.get("coverKind")
            if kind == "dream" or (
                kind not in ("standard", "airer", "roller")
                and DREAM_PATTERN.search(str((eid, value.get("title"), value.get("label"))))
            ):
                self.dream.add(eid)
        for child in value.values():
            if isinstance(child, (dict, list)):
                self.classify(child)

    def resolve(self, db: Any) -> None:
        ids = sorted(self)[:1024]
        if not ids:
            return
        conn = db.scalar(select(HAConnection.id).where(HAConnection.is_active.is_(True)))
        self.connection_id = conn
        if not conn:
            return
        rows = db.scalars(
            select(HAEntity).where(
                HAEntity.connection_id == conn,
                HAEntity.entity_id.in_(ids),
                HAEntity.disabled_by.is_(None),
                HAEntity.sync_status == "active",
            )
        )
        candidates: dict[str, list[str]] = {}
        for row in rows:
            if not row.unique_id or not row.platform:
                continue
            self.covers[row.entity_id] = SimpleNamespace(
                entity_id=row.entity_id,
                unique_id=row.unique_id,
                platform=row.platform,
                device_id=row.device_id,
            )
            if DREAM_ENTITY_PATTERN.search(str((row.entity_id, row.original_name, row.name))):
                self.dream.add(row.entity_id)
            if row.platform == "xiaomi_home" and row.device_id:
                candidates.setdefault(row.device_id, []).append(row.entity_id)
        if not candidates:
            return
        sensors = db.scalars(
            select(HAEntity)
            .join(
                HADevice,
                (HADevice.device_id == HAEntity.device_id) & (HADevice.connection_id == HAEntity.connection_id),
            )
            .where(
                HAEntity.connection_id == conn,
                HAEntity.device_id.in_(candidates),
                HAEntity.platform == "xiaomi_home",
                HADevice.model == "lumi.curtain.hmcn02",
                HAEntity.domain == "sensor",
                HAEntity.disabled_by.is_(None),
                HAEntity.sync_status == "active",
            )
        )
        for sensor in sensors:
            members = candidates.get(sensor.device_id or "", [])
            if len(members) != 1:
                continue
            if re.search(r"_run_time_p_3_8$", sensor.entity_id):
                self.sensors[sensor.entity_id] = members[0]


class CoverLearning:
    """Feed HA state transitions and history into bounded directional travel learning."""

    def __init__(self, service: Any) -> None:
        self.service = service
        self.memory = service.cover_memory
        self.watches = CoverWatches()
        self.runs: dict[str, TravelRun] = {}
        self.cooldown: dict[str, float] = {}
        self.jobs: dict[str, asyncio.Task[Any]] = {}
        self.limit = asyncio.Semaphore(2)
        self.epoch: Any = None

    def reset(self) -> None:
        self.runs.clear()
        self.cooldown.clear()
        self.memory.device_times.clear()
        self.watches = CoverWatches()
        for job in self.jobs.values():
            job.cancel()
        self.jobs.clear()

    def configure(self, watches: CoverWatches) -> None:
        if not isinstance(watches, CoverWatches):
            return
        if self.watches.connection_id != watches.connection_id:
            self.reset()
        for key in list(self.watches.covers):
            if (
                key not in watches.covers
                and self.identity(key) != self.identity(key, watches)
                and (key in self.watches.inverse) != (key in watches.inverse)
                and (key in self.watches.dream) != (key in watches.dream)
            ):
                continue
            if key not in watches.covers:
                self.forget(key)
        for sensor, key in list(self.watches.sensors.items()):
            if watches.sensors.get(sensor) != key:
                self.memory.device_times.pop(key, None)
        self.watches = watches
        if self.memory.scope:
            for row in watches.covers.values():
                self.memory.identify_full(row)

    def forget(self, key: str) -> None:
        self.runs.pop(key, None)
        self.memory.device_times.pop(key, None)
        self.cooldown.pop(key, None)
        job = self.jobs.pop(key, None)
        if job is not None:
            job.cancel()

    def identity(self, key: str, watches: CoverWatches | None = None) -> str:
        watches = watches or self.watches
        row = watches.covers.get(key)
        if row is None:
            return str([key, key in watches.inverse, key in watches.dream])
        return str(
            [
                row.unique_id,
                row.device_id,
                row.platform,
                key in watches.inverse,
                key in watches.dream,
            ]
        )

    def eligible(self, key: str) -> bool:
        hub = self.service.state_hub
        if not (
            self.memory.scope
            and hub.source_key == self.memory.scope
            and self.service.state_hub.runtime_online
        ):
            return False
        if key in self.watches.covers:
            entry = self.memory.entries.get(key, {})
            return entry.get("travelIdentity") == self.identity(key) or entry.get("identity") == self.identity(key)
        return False

    def eligible_any(self) -> bool:
        return any(self.eligible(key) for key in self.watches.covers)

    def summary(self, key: str) -> dict[str, float]:
        return self.memory.travel_times(key) if self.eligible(key) else {}

    def invalidate_entity(self, key: str) -> None:
        if key in self.watches.sensors:
            self.memory.device_times.pop(self.watches.sensors.pop(key), None)
        if key in self.watches.covers:
            self.forget(key)
            self.watches.covers.pop(key, None)
            self.watches.discard(key)

    def interrupt(self, key: str) -> None:
        self.runs.pop(key, None)

    def feed(self, key: str, state: Any, old: Any) -> None:
        if not self.eligible(key):
            return
        hub = self.service.state_hub
        if self.epoch != hub.runtime_epoch:
            self.runs.clear()
            self.epoch = hub.runtime_epoch
        if key in self.watches.dream and isinstance(state, dict):
            attrs = state.get("attributes") if isinstance(state.get("attributes"), dict) else state
            if is_dual_axis(attrs):
                self.interrupt(key)
                return
        if key not in self.runs:
            self.runs[key] = TravelRun(key in self.watches.inverse)
        run = self.runs[key]
        if timestamp(old) != run.last:
            run = TravelRun(key in self.watches.inverse)
            self.runs[key] = run
            if isinstance(old, dict):
                run.feed(old)
        sample = run.feed(state)
        if sample and abs(sample[2] - time.time()) < 10:
            entry = self.memory.entries.get(key)
            if entry is not None:
                learning = entry.setdefault("travelLearning", {})
                if learn(learning, sample):
                    self.memory._changed()

    def device_report(self, sensor: str, row: dict[str, Any]) -> str | None:
        key = self.watches.sensors.get(sensor)
        if not key or not self.eligible(key):
            return None
        attrs = row.get("attributes") if isinstance(row.get("attributes"), dict) else {}
        seconds = str(row.get("state", ""))
        if (
            isinstance(attrs, dict)
            and attrs.get("unit_of_measurement") == "s"
            and attrs.get("assumed_state")
            and re.fullmatch(r"[1-9][0-9]{0,2}", seconds)
            and int(seconds) <= 255
        ):
            self.memory.device_times[key] = int(seconds)
        else:
            self.memory.device_times.pop(key, None)
        return key

    def request(self, ids: set[str]) -> None:
        for key in sorted(ids.intersection(self.watches.covers)):
            if (len(self.jobs) >= 32 and key in self.jobs and self.eligible(key)) or self.cooldown.get(
                key, 0
            ) > time.monotonic():
                continue
            entry = self.memory.entries.get(key)
            if entry is None:
                continue
            if key in self.watches.dream:
                position = entry.get("position") if isinstance(entry.get("position"), dict) else {}
                if position.get("nativeTilt") or len(self.summary(key)) == 2:
                    continue
            self.cooldown[key] = time.monotonic() + 1800
            job = asyncio.create_task(self._history(key, entry, self.service.state_hub.runtime_epoch))
            self.jobs[key] = job
            job.add_done_callback(lambda done, k=key: self.jobs.pop(k, None))

    async def _history(self, key: str, entry: dict[str, Any], epoch: Any) -> None:
        service = self.service
        hub = service.state_hub

        def current() -> bool:
            return (
                self.eligible(key)
                and hub.runtime_epoch == epoch
                and self.memory.entries.get(key) is entry
            )

        try:
            async with self.limit:
                if not current():
                    return
                connection = await asyncio.to_thread(service.active_connection)
                if connection is None or not current():
                    return
                if self.watches.connection_id and connection.id != self.watches.connection_id:
                    return
                if self.memory.connection_scope(connection) != self.memory.scope:
                    return
                since = float(entry.get("reportAt") or 0)
                from datetime import datetime, timedelta

                start = (
                    datetime.now(UTC) - timedelta(days=7)
                    if not since
                    else datetime.fromtimestamp(max(0.0, since / 1000 - 3600), UTC)
                )
                async with asyncio.timeout(25):
                    client = await service.client_for(connection)
                    rows = await client.fetch_cover_journeys(
                        key, start.isoformat().replace("+00:00", "Z")
                    )
                if not current():
                    return
                samples = list(
                    history_samples(
                        rows,
                        time.time(),
                        inverse=key in self.watches.inverse,
                        since=since,
                    )
                )
                changed = False
                learning = entry.setdefault("travelLearning", {})
                for sample in samples:
                    changed = learn(learning, sample) or changed
                if changed:
                    self.memory._changed()
                    refresh = getattr(hub, "refresh_cover_travel", None)
                    if refresh is not None:
                        await refresh(key)
        except asyncio.CancelledError:
            raise
        except (TimeoutError, HAClientError, ValueError, OSError, RuntimeError) as exc:
            LOG.debug("cover travel history skipped for %s: %s", key, exc)
