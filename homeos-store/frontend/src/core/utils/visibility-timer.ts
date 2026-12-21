/**
 * 页面可见时才运行的周期计时器（商店薄适配）。
 *
 * 核心实现收口到 `@homeos/shared/utils/visibility-timer`；这里保留商店原有
 * `createVisibilityInterval` 导出名与 start/stop/running API，避免调用点一次性改动。
 */
export {
  createToggleableVisibilityInterval as createVisibilityInterval,
  type VisibilityInterval,
  type ToggleableVisibilityIntervalOptions,
} from "@homeos/shared/utils/visibility-timer";
