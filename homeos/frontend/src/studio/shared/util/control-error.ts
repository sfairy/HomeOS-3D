/** 设备控制被拒时的三条文案（上游 `display.js` 的 `controlError`）。 */

interface ControlErrorState {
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
