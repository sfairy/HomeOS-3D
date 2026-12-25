/** 面板总装切片：风扇 / 排风扇控制分区（外观模式、扇叶动画来源、反转状态）。 */

import { fanReverseStateOptions, fanSourceAllowed, resolveFanBindingState } from '../../devices/fan/fan'
import { catalogEntityLabel } from './catalog-entity-label'

/** 风扇「风扇控制」分区：外观模式 + 扇叶动画跟随 + 反转对应状态 + 实时状态摘要。 */
export function appendFanControlSection(context: {
  editorHost: any
  vector: any
  itemEntityMetadata: any
  createConfigSection: (sectionTitle: any, sectionOptions?: { collapsible?: boolean; hideTitle?: boolean }) => any
  createSelectRow: (...args: any[]) => any
  createSettingRow: (rowContainer: any, rowLabel: any, rowControl: any) => any
  refreshEditorPreview: (markChanged?: boolean) => any
  renderPanel: () => unknown
}): void {
  const {
    editorHost,
    vector,
    itemEntityMetadata,
    createConfigSection,
    createSelectRow,
    createSettingRow,
    refreshEditorPreview,
    renderPanel,
  } = context
  const fanControlSection = createConfigSection('风扇控制')
  createSelectRow(
    fanControlSection,
    '外观模式',
    [
      ['tower', '电风扇 / 塔扇'],
      ['ceiling', '吊扇'],
    ],
    vector.visualMode === 'ceiling' ? 'ceiling' : 'tower',
    (nextValue: string) => {
      vector.visualMode = nextValue === 'ceiling' ? 'ceiling' : 'tower'
      refreshEditorPreview()
    },
  )
  const fanDeviceId = vector.deviceId || itemEntityMetadata?.deviceId || itemEntityMetadata?.device_id || ''
  const entityRecord = (entityId: string) =>
    (editorHost.entities || []).find(
      (entityProbe: any) => (entityProbe.entityId || entityProbe.entity_id) === entityId,
    ) || {}
  const entityLiveState = (entityId: string) => {
    const states = editorHost.latestStates || editorHost.states
    if (!entityId || !states) return null
    const entry = states instanceof Map ? states.get(entityId) : states?.[entityId]
    return entry?.newState || entry || null
  }
  const makeFanFollowButton = (
    fieldKey: 'runEntityId' | 'speedEntityId' | 'directionEntityId',
    followKind: 'run' | 'speed' | 'direction',
    emptyLabel: string,
  ) => {
    const button = editorHost.createButton('', async () => {
      const generation = ++editorHost.pickerGeneration
      try {
        const handle = await editorHost.pickers?.entity?.({
          trigger: button,
          deviceKind: 'fan',
          current: vector[fieldKey] || '',
          onSelect(_device: any, entity: any) {
            if (
              editorHost.isDisposed ||
              !editorHost.isAccessAllowed ||
              generation !== editorHost.pickerGeneration ||
              !editorHost.getItemList().includes(vector)
            )
              return
            const nextEntityId = entity?.entityId || ''
            if (
              nextEntityId &&
              !fanSourceAllowed(followKind, entity || entityRecord(nextEntityId), vector, fanDeviceId)
            ) {
              editorHost.errorMessageElement.textContent = '请选择当前设备已选附加功能中的有效实体。'
              return
            }
            if (nextEntityId) vector[fieldKey] = nextEntityId
            else delete vector[fieldKey]
            if (followKind === 'direction') delete vector.reverseState
            refreshEditorPreview()
            renderPanel()
          },
        })
        generation !== editorHost.pickerGeneration ? handle?.close() : (editorHost.activePickerHandle = handle)
      } catch (error: any) {
        editorHost.errorMessageElement.textContent = error?.message || String(error)
      }
    })
    button.className = 'i3d-picker-button'
    // 按钮只印实体名；解析不到给占位文案，实体 ID 只进 `title` 供排障。
    button.append(
      editorHost.createElement(
        'span',
        '',
        catalogEntityLabel(editorHost, vector[fieldKey]) || (vector[fieldKey] ? '已绑定实体' : emptyLabel),
      ),
    )
    button.title = vector[fieldKey] || emptyLabel
    return button
  }
  const bladeSection = editorHost.createElement('div', 'i3d-config-row')
  bladeSection.append(editorHost.createElement('h4', '', '扇叶动画'))
  bladeSection.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '默认跟随主实体；纯自定义时选择运行开关和风速。这里只指定动画来源，控制仍在附加功能中。风速 0 不代替关机。',
    ),
  )
  createSettingRow(bladeSection, '运行跟随', makeFanFollowButton('runEntityId', 'run', '未选择（跟随主实体）'))
  createSettingRow(bladeSection, '风速跟随', makeFanFollowButton('speedEntityId', 'speed', '未选择（跟随主实体）'))
  createSettingRow(
    bladeSection,
    '方向跟随',
    makeFanFollowButton('directionEntityId', 'direction', '未选择（跟随主实体）'),
  )
  if (vector.directionEntityId) {
    const reverseOptions = fanReverseStateOptions(vector.directionEntityId, entityLiveState(vector.directionEntityId))
    const reverseChoices: [string, string][] = [['', '请选择设备的反转状态'], ...reverseOptions]
    if (vector.reverseState && !reverseOptions.some(([value]) => value === vector.reverseState)) {
      reverseChoices.unshift([vector.reverseState, vector.reverseState + '（当前未找到）'])
    }
    createSelectRow(bladeSection, '反转对应状态', reverseChoices, vector.reverseState || '', (nextValue: string) => {
      if (nextValue) vector.reverseState = nextValue
      else delete vector.reverseState
      refreshEditorPreview()
      renderPanel()
    })
  }
  const fanPreview = resolveFanBindingState(vector, editorHost.latestStates || editorHost.states || {})
  bladeSection.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '扇叶状态：' +
        (fanPreview.label || '状态未知') +
        ' · ' +
        (fanPreview.directionKnown ? (fanPreview.direction < 0 ? '反转' : '正转') : '方向未知'),
    ),
  )
  fanControlSection.append(bladeSection)
}
