/** Derived 索引 Worker 端重建 / 增量 patch。 */
import { expose } from 'comlink'
import { createDerivedIndexEngine } from './entity-derived-core'

const derivedIndexEngine = createDerivedIndexEngine()

// 通过 comlink 暴露 RPC 方法，主线程 entity-derived-bridge.ts 中 wrap 后调用
expose({
  rebuildDerivedSnapshot: derivedIndexEngine.rebuildDerivedSnapshot,
  patchDerivedSnapshot: derivedIndexEngine.patchDerivedSnapshot,
})
