/**
 * 实体派生门面。
 *
 * 按职责分布在四个模块：
 * - ``derived-names``：派生投影与展示名解析（纯函数）；
 * - ``derived-accumulator``：累加器结构与快照互转；
 * - ``derived-apply``：单实体增量应用 / 移除 / 替换；
 * - ``derived-rebuilder``：全量分片重建与增量 patch 重建器；
 * - ``derived-route``：路由感知的 patch 过滤与域索引收集。
 *
 * 既有 import 方全部走本门面，保持零改动。
 */

export { projectDerivedEntity, hasEntityFriendlyName, getEntityDisplayName } from './derived-names'
export type { EntityDerivedAccumulator } from './derived-accumulator'
export { accFromDerivedSnapshot, snapshotFromDerivedAcc } from './derived-accumulator'
export { applyEntityDerivedKey, removeEntityDerivedKey, replaceEntityDerivedKey } from './derived-apply'
export { createEntityDerivedRebuilder } from './derived-rebuilder'
export {
  setDerivedRoutePath,
  getRouteDerivedDebounceMultiplier,
  filterDerivedPatchesForRoute,
  bumpDomainEpochs,
  domainIndexToArray,
  collectIndexedEntityIds,
} from './derived-route'
