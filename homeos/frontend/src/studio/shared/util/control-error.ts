/**
 * 设备控制被拒时的三条文案（上游 0.9.4 `display.js` 的 `controlError()`）。
 *
 * ## 为什么单独抽出来
 *
 * 「控制没发出去」有三种完全不同的原因，用户要做的动作也不同：
 *
 * 1. **Home Assistant 断开**（本地页面还在，但中枢连不上）—— 等它恢复，不要重试；
 * 2. **连接刚刚更新**（重连成功、事件源换代）—— 直接再操作一次就好；
 * 3. **当前未连接** —— 命令根本没发出去，重试也无意义。
 *
 * 三句话原来混在一句「当前设备不可控制」里，用户既不知道要不要重试，也分不清
 * 是设备问题还是网络问题。这里的优先级与上游一致：HA 断开优先于其余两种。
 */

export interface ControlErrorState {
  /** Home Assistant 连接已断开（本地仪表盘仍可看）。 */
  haOffline?: boolean
  /** 连接可用且控制链路就绪；false 表示命令没有发出去。 */
  controlsAvailable?: boolean
}

/** 控制被拒 → 用户可读文案（上游三条逐字一致）。 */
export function controlErrorText({ haOffline = false, controlsAvailable = true }: ControlErrorState = {}): string {
  if (haOffline) return 'Home Assistant 连接已断开，等待恢复…'
  return controlsAvailable ? '连接已更新，请重新操作。' : '当前未连接，设备操作未发送。'
}

/** 把文案包成 `Error`（调用方直接 reject / throw，消息即屏上提示）。 */
export function controlError(state: ControlErrorState = {}): Error {
  return new Error(controlErrorText(state))
}
