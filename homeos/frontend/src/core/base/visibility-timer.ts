/**
 * 可见性感知定时器（主应用薄适配）。
 *
 * 核心实现收口到 `@homeos/shared/utils/visibility-timer`；这里只保留原有导入路径与导出名。
 */
export {
  createVisibilityInterval,
  type VisibilityIntervalOptions,
  type VisibilityTimerHandle,
} from '@homeos/shared/utils/visibility-timer'
