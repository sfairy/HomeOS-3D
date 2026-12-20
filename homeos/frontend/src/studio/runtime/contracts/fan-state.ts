/** 排气扇状态纯函数（叶子契约，供 climate 与 fan 共用）。 */

/** 排气扇运行状态：主实体是 switch.* 或 fan.*，只看开关；visualMode 仍返回 'fan'（插画按 fan/off 取图）。 */
export function exhaustFanState(binding: any = {}, stateSource: any = {}) {
  const entityRecord = stateSource?.get?.(binding.entityId) || stateSource?.[binding.entityId],
    entityState = entityRecord?.newState || entityRecord || {},
    available = !!(
      binding.entityId &&
      entityState.available !== false &&
      entityRecord?.available !== false &&
      ['on', 'off'].includes(entityState.state)
    )
  return {
    available,
    on: available && entityState.state === 'on',
    running: available && entityState.state === 'on',
    visualMode: available && entityState.state === 'on' ? 'fan' : 'off',
    label: binding.entityId
      ? available
        ? entityState.state === 'on'
          ? '运行中'
          : '已关闭'
        : '设备不可用'
      : '未绑定运行实体',
  }
}
