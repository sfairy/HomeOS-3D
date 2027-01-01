#!/usr/bin/env python3
"""后端热路径只读基准与静态断言（不参与运行时打包）。

固定 fixture：20 个房间 × 1000 个实体。动态对比旧版 ``AgentAreaService.find_all``
（逐房间遍历全部实体，O(areas × entities)）与当前实现（单次遍历实体，O(entities)），
同时以源码断言覆盖无法在纯标准库环境运行的异步/数据库热路径改动。
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import time
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[3]
AREA_COUNT = 20
ENTITY_COUNT = 1000


def load_current_area_service() -> Any:
    module_path = REPO_ROOT / "homeos/backend/api/modules/agent/runtime/area_service.py"
    spec = importlib.util.spec_from_file_location("homeos_area_service_bench", module_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {module_path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.AgentAreaService, module.AgentAreaEntity, module.AgentAreaSummary


class BaselineAreaService:
    """基线实现：每个房间各扫一遍全部实体。"""

    def __init__(self, enrichment: Any, state_store: Any) -> None:
        self._enrichment = enrichment
        self._state_store = state_store

    async def find_all(self) -> list[Any]:
        await self._enrichment.ensure_loaded()
        ha_areas = self._enrichment.get_cached_ha_areas()
        out: list[Any] = []
        for area in ha_areas:
            entity_ids = await self._resolve_ha_entity_ids(str(area.get("id") or ""), False)
            out.append(
                {
                    "id": str(area.get("id") or ""),
                    "name": str(area.get("name") or ""),
                    "entities": [{"entity_id": eid} for eid in entity_ids],
                }
            )
        return out

    async def _resolve_ha_entity_ids(self, ha_area_id: str, ensure: bool = True) -> list[str]:
        seen: dict[str, None] = dict.fromkeys(self._enrichment.get_entity_ids_by_area_id(ha_area_id))
        for entity in self._state_store.get_all():
            enriched = self._enrichment.enrich_entity_sync(entity)
            attributes = enriched.get("attributes")
            area_id = str((attributes or {}).get("area_id") or "").strip()
            entity_id = str(entity.get("entity_id") or "")
            if area_id == ha_area_id and entity_id and entity_id not in seen:
                seen[entity_id] = None
        return list(seen)


class FixtureEnrichment:
    def __init__(self) -> None:
        self.areas = [{"id": f"area_{i}", "name": f"房间 {i}"} for i in range(AREA_COUNT)]
        self.area_entities = {
            f"area_{i}": [f"light.area_{i}_index_{j}" for j in range(5)] for i in range(AREA_COUNT)
        }
        self.enrich_calls = 0

    async def ensure_loaded(self) -> None:
        return None

    def get_cached_ha_areas(self) -> list[dict[str, str]]:
        return self.areas

    def get_entity_ids_by_area_id(self, area_id: str) -> list[str]:
        return self.area_entities.get(area_id, [])

    def enrich_entity_sync(self, entity: dict[str, Any]) -> dict[str, Any]:
        self.enrich_calls += 1
        return entity


class FixtureStateStore:
    def __init__(self) -> None:
        self._entities = [
            {
                "entity_id": f"light.entity_{i}",
                "attributes": {"area_id": f"area_{i % AREA_COUNT}"},
            }
            for i in range(ENTITY_COUNT)
        ]

    def get_all(self) -> list[dict[str, Any]]:
        return self._entities


async def measure(service_cls: Any, enrichment: FixtureEnrichment, store: FixtureStateStore) -> dict[str, Any]:
    enrichment.enrich_calls = 0
    service = service_cls(enrichment, store)
    started = time.perf_counter()
    result = await service.find_all()
    elapsed_ms = (time.perf_counter() - started) * 1000
    return {
        "elapsed_ms": round(elapsed_ms, 3),
        "enrich_calls": enrichment.enrich_calls,
        "area_count": len(result),
        "entity_refs": sum(len(area.entities) if hasattr(area, "entities") else len(area["entities"]) for area in result),
    }


def source_contains(relative_path: str, needle: str) -> bool:
    return needle in (REPO_ROOT / relative_path).read_text(encoding="utf-8")


def main() -> None:
    current_cls, _, _ = load_current_area_service()
    enrichment = FixtureEnrichment()
    store = FixtureStateStore()

    baseline = asyncio.run(measure(BaselineAreaService, enrichment, store))
    optimized = asyncio.run(measure(current_cls, enrichment, store))
    reduction_calls = round((1 - optimized["enrich_calls"] / baseline["enrich_calls"]) * 100, 2)
    reduction_time = round((1 - optimized["elapsed_ms"] / baseline["elapsed_ms"]) * 100, 2)

    source_checks = {
        "area_find_all_single_pass": source_contains(
            "homeos/backend/api/modules/agent/runtime/area_service.py", "entities_by_area"
        ),
        "scheduler_due_tasks_sql_pushdown": source_contains(
            "homeos/backend/api/modules/agent/policy/scheduler.py", "next_run_at"
        )
        and source_contains("homeos/backend/api/modules/agent/policy/scheduler.py", "<= now"),
        "home_mode_async_find_one": source_contains(
            "homeos/backend/api/modules/automation/routers/home_mode.py", "find_one_async"
        ),
        "backup_list_profiles_thread": source_contains(
            "homeos/backend/api/modules/backup/routers/backups.py", "asyncio.to_thread"
        ),
        "media_batch_update": source_contains("homeos/backend/api/modules/media/service.py", "update("),
        "voice_rate_limit_bounded_256": source_contains(
            "homeos/backend/api/modules/voice/routers/voice_device.py", "while len(_voice_chat_hits) > 256"
        ),
        "earthquake_cache_bounded_64": source_contains(
            "homeos/backend/api/modules/earthquake/eew_services.py", "CACHE_MAX_ENTRIES = 64"
        ),
        "auth_renewal_executemany": source_contains(
            "homeos/backend/api/platform/security/auth_context.py", "executemany"
        ),
        "notifications_debounced_persist": source_contains(
            "homeos/backend/api/modules/notifications/config_loader.py", "PERSIST_DEBOUNCE_SECONDS"
        ),
        "ha_history_single_cache_prune": source_contains(
            "homeos/backend/api/modules/home_assistant/ha/integration/service_endpoint.py",
            "_prune_history_cache_locked",
        )
        and not source_contains(
            "homeos/backend/api/modules/home_assistant/routers/ha_entities.py", "_history_cache ="
        ),
        "device_profile_batched_update": source_contains(
            "homeos/backend/api/modules/devices/device_profile/service.py", "executemany"
        ),
        "energy_candidate_sql": source_contains(
            "homeos/backend/api/modules/energy/report.py", "EnergyCandidateEntity"
        ),
        "control_projection_revision_cache": source_contains(
            "homeos/backend/api/modules/studio/interaction3d/control_index.py", "_PROJECTION_CACHE"
        ),
        "log_query_no_index_copy": not source_contains(
            "homeos/backend/api/modules/logs/log_query.py", "entries = list(self._entries"
        ),
        "frontend_resources_ttl_cache": source_contains(
            "homeos/backend/api/platform/http/frontend_resources.py", "_RESOURCE_LOOKUP_TTL_SECONDS"
        ),
        "spa_static_async_read": source_contains(
            "homeos/backend/api/bootstrap/spa_static.py", "_read_index_with_integrity"
        )
        and source_contains("homeos/backend/api/bootstrap/spa_static.py", "asyncio.to_thread"),
        "store_delivery_prefetch": source_contains(
            "homeos-store/backend/api/modules/orders/delivery.py", "prefetch"
        ),
        "store_fulfill_bundled_codes_cached": source_contains(
            "homeos-store/backend/api/modules/orders/fulfill.py", "bundled_codes"
        ),
    }

    report = {
        "fixture": {"areaCount": AREA_COUNT, "entityCount": ENTITY_COUNT},
        "agent_area_find_all": {
            "baseline": baseline,
            "optimized": optimized,
            "enrichCallReductionPercent": reduction_calls,
            "timeReductionPercent": reduction_time,
        },
        "sourceChecks": source_checks,
        "sourceChecksPassed": all(source_checks.values()),
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
