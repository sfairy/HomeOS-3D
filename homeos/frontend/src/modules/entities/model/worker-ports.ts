/**
 * 实体域 → Worker 的依赖倒置端口。
 *
 * 领域层只依赖这里的接口；具体 comlink Worker 桥由 `app/` 组合层在启动时注册。
 * 未注册（SSR / 测试 / 无 Worker 环境）时领域层自动回退主线程同步实现。
 */
import type {
  DerivedSnapshot,
  DerivedSnapshotPatch,
  DerivedWorkerApi,
  EntitiesMap,
  EntityPatch,
} from '@/modules/entities/model/entity'
import type { NormalizedWsBatchItem, WsDeltaChange } from '@/modules/entities/model/state'

export interface DerivedWorkerPort {
  rebuildDerivedSnapshot(
    entities: EntitiesMap,
    opts?: { deferSecondary?: boolean },
    timeoutMs?: number,
  ): Promise<{ epoch: number; snapshot: DerivedSnapshot } | null>
  patchDerivedSnapshot(
    patches: EntityPatch[],
    opts?: { deferSecondary?: boolean },
    timeoutMs?: number,
  ): Promise<DerivedSnapshotPatch | null>
  invalidateBaseline(): void
  dispose(): void
}

export interface IngestWorkerPort {
  normalizeWsBatchChanges(changes: WsDeltaChange[], entities: EntitiesMap): Promise<NormalizedWsBatchItem[]>
  dispose(): void
}

let derivedPort: DerivedWorkerPort | null = null
let ingestPort: IngestWorkerPort | null = null

export function registerEntityWorkerPorts(ports: { derived?: DerivedWorkerPort; ingest?: IngestWorkerPort }): void {
  if (ports.derived) derivedPort = ports.derived
  if (ports.ingest) ingestPort = ports.ingest
}

export function getDerivedWorkerPort(): DerivedWorkerPort | null {
  return derivedPort
}

export function getIngestWorkerPort(): IngestWorkerPort | null {
  return ingestPort
}

/** 终止两类实体 Worker 并清空在途状态（登出 / 账号切换 / 401 时由 auth store 调用）。 */
export function disposeEntityWorkers(): void {
  derivedPort?.dispose()
  ingestPort?.dispose()
}

export type { DerivedWorkerApi }
