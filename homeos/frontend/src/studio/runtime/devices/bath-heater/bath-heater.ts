import { isPrimaryExtra } from '@/studio/shared/extra-sources'

const bathEffects = {
  fan: '运行出风',
  light: '照明',
}
const bathRawState = (stateSource: any, entityId: any) => {
  const stateEntry = stateSource instanceof Map ? stateSource.get(entityId) : stateSource?.[entityId]
  return stateEntry?.newState || stateEntry
}
const normalizeStateText = (stateText: any) =>
    String(stateText ?? '')
      .trim()
      .toLowerCase(),
  isEntityAvailable = (entityState: any) =>
    entityState &&
    entityState.available !== false &&
    !['', 'unknown', 'unavailable'].includes(normalizeStateText(entityState.state)),
  isInactiveState = (rawStateText: any) =>
    ['off', 'idle', 'standby', 'unknown', 'unavailable', '待机', '关闭', '停止'].includes(
      normalizeStateText(rawStateText),
    ),
  isLightMode = (modeText: any) =>
    ['light', 'light_only', 'lighting', '照明', '仅照明', '灯光'].includes(normalizeStateText(modeText)),
  resolveEffectChannel = (effectName: any) =>
    ['heat', 'fan', 'exhaust'].includes(effectName) ? 'fan' : effectName === 'light' ? 'light' : ''
export function bathHeaterState(heaterConfig: any, entityStates: Record<string, any> = {}) {
  const primaryRawState = bathRawState(entityStates, heaterConfig.entityId),
    list = heaterConfig.bathEffects || [],
    set = new Set(),
    configuredChannelsSet = new Set(list.map((bathEffect: any) => resolveEffectChannel(bathEffect.effect))),
    isPrimaryEntityActive = isEntityAvailable(primaryRawState) && !isInactiveState(primaryRawState.state)
  let hasAvailableEntity = false
  if (isEntityAvailable(primaryRawState)) {
    hasAvailableEntity = true
    const hvacAction = primaryRawState.attributes?.hvac_action,
      some = [primaryRawState.state, primaryRawState.attributes?.preset_mode, hvacAction].some(isLightMode)
    isPrimaryEntityActive &&
      (some && !configuredChannelsSet.has('light') && set.add('light'),
      !some && !isInactiveState(hvacAction) && !configuredChannelsSet.has('fan') && set.add('fan'))
  }
  for (const effectConfig of list) {
    const effectRawState = bathRawState(entityStates, effectConfig.entityId)
    if (!isEntityAvailable(effectRawState)) continue
    const state = effectConfig.attribute ? effectRawState.attributes?.[effectConfig.attribute] : effectRawState.state
    if (state == null || ['unknown', 'unavailable'].includes(state)) continue
    hasAvailableEntity = true
    const effectChannel = resolveEffectChannel(effectConfig.effect)
    String(state) === effectConfig.value && effectChannel && set.add(effectChannel)
  }
  const filter = (heaterConfig.extraControls || [])
    .filter(
      (extraControlConfig: any) =>
        isPrimaryExtra(extraControlConfig) &&
        !['button', 'input_button', 'event'].includes(extraControlConfig.entityId.split('.')[0]),
    )
    .map((controlConfig: any) => bathRawState(entityStates, controlConfig.entityId))
    .filter(isEntityAvailable)
  hasAvailableEntity ||= filter.length > 0
  const isRunning =
      set.size > 0 ||
      isPrimaryEntityActive ||
      filter.some((controlStateEntry: any) => controlStateEntry.state === 'on'),
    activeChannels = Object.keys(bathEffects).filter((channelKey) => set.has(channelKey))
  return {
    available: hasAvailableEntity,
    on: isRunning,
    active: activeChannels,
    running: set.has('fan'),
    visualMode: isRunning ? 'other' : 'off',
    label: activeChannels.length
      ? activeChannels.map((activeChannelKey) => (bathEffects as any)[activeChannelKey]).join(' · ')
      : hasAvailableEntity
        ? isRunning
          ? '已开启'
          : '已关闭'
        : '状态未知',
  }
}
