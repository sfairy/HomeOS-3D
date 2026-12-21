/**
 * 组合层装配：把 comlink Worker 桥注册到领域层端口。
 *
 * 领域层（store / auth）不直接 import `@/workers/*`；只有这里知道具体 Worker 实现。
 */
import { registerEntityWorkerPorts } from '@/modules/entities/model/worker-ports'
import {
  disposeDerivedWorker,
  invalidateDerivedWorkerBaseline,
  patchDerivedSnapshotViaWorker,
  rebuildDerivedSnapshotViaWorker,
} from '@/modules/entities/workers/entity-derived-bridge'
import { disposeIngestWorker, normalizeWsBatchChanges } from '@/modules/entities/workers/entity-ws-ingest-bridge'

let registered = false

export function registerEntityWorkerRuntime(): void {
  if (registered) return
  registered = true
  registerEntityWorkerPorts({
    derived: {
      rebuildDerivedSnapshot: rebuildDerivedSnapshotViaWorker,
      patchDerivedSnapshot: patchDerivedSnapshotViaWorker,
      invalidateBaseline: invalidateDerivedWorkerBaseline,
      dispose: disposeDerivedWorker,
    },
    ingest: {
      normalizeWsBatchChanges,
      dispose: disposeIngestWorker,
    },
  })
}
