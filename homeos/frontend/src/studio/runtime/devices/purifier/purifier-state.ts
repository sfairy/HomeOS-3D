const readEntityState = (source: any, lookupId: any) => {
  const entry = source instanceof Map ? source.get(lookupId) : source?.[lookupId]
  return entry?.newState || entry
}
export function purifierState(item: any, states: Record<string, any> = {}) {
  const entityId = item.airflowEntityId || item.entityId,
    airflowState = readEntityState(states, entityId),
    mainState = readEntityState(states, item.entityId),
    isAvailable = !!(airflowState && airflowState.available !== false && ['on', 'off'].includes(airflowState.state)),
    percentage = mainState?.attributes?.percentage,
    finite =
      mainState?.available !== false &&
      ['on', 'off'].includes(mainState?.state) &&
      (typeof percentage == 'number' || (typeof percentage == 'string' && percentage.trim() !== '')) &&
      Number.isFinite(Number(percentage)),
    rawPresetMode = mainState?.attributes?.preset_mode ?? airflowState?.attributes?.preset_mode,
    presetMode = typeof rawPresetMode === 'string' ? rawPresetMode.trim() : '',
    isOn = isAvailable && airflowState.state === 'on',
    // 新风系统由运行模式（如「智慧自动」「节能新风」）控速时 percentage 常为 0，此时仍视为运行中。
    modeControlled = isOn && presetMode !== '' && presetMode.toLowerCase() !== 'off',
    max = finite ? Math.max(0, Math.min(1, Number(percentage) / 100)) : 0.5,
    isRunning = isOn && (!!item.airflowEntityId || !finite || max > 0 || modeControlled)
  return {
    available: isAvailable,
    on: isOn,
    running: isRunning,
    strength: max > 0 ? max : modeControlled ? 0.6 : max,
    visualMode: isRunning ? 'other' : 'off',
    label: entityId ? (isAvailable ? (isRunning ? '净化中' : '已停止') : '状态未知') : '各功能独立控制',
  }
}
