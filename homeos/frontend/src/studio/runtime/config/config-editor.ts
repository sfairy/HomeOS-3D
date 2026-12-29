import { mountInteraction3d } from '/api/v1/modules/interaction3d/core/runtime.js'
import { acquireEditorPreview } from '../core/editor-preview'
import { extraTypes } from '../devices/climate/climate-extras'
import { applyNasLayout } from '../devices/nas/nas'
import { curtainGroupEntryId } from '../devices/cover/cover'
import { requestInteraction3dAccess, subscribeInteraction3dAccess } from '@/studio/bridge/bridge'
export { openInteraction3dAppearanceEditor } from './editor/appearance-editor'
import { attachEditorPanelRendering } from './editor/panel-rendering'
import {
  applyPopupPositionEdit,
  syncPopupPositionEditing,
  syncPopupPositionSections,
} from './rendering/popup-position-section'
import { normalizeTemperatureHumidity } from '@/studio/bridge/temperature-humidity'
import { incompatibleLight, lightEntries } from '@/studio/shared/light-combinations'
import { lightState } from '../devices/light/light'
import { runtimeStyleHref } from '@/studio/shared/util/asset-revision'

import { GENERIC_DEVICE_KINDS, genericDeviceProfile, isGenericDeviceKind } from '../devices/device/device'
import { domElement } from '@/studio/shared/util/dom'
import { ENVIRONMENT_CATEGORY_LABELS } from './rendering/picker-row'
import { bindingBelongsToClimateKind, filterClimateBindings, isClimateCollectionKind } from './climate-kind'
import { modelChoiceLabel } from '@/studio/shared/model-remarks'
import { isMediaDeviceKind, mediaDeviceProfile } from '@/studio/bridge/presets'
/** 走通用设备目录的 kind（含 nas / 电视 / 投影仪 / 音箱等没有 HA domain 的种类）。 */
function isCatalogDeviceKind(kind: string): boolean {
  return (
    kind === 'airer' ||
    kind === 'water-heater' ||
    kind === 'devices' ||
    kind === 'nas' ||
    isMediaDeviceKind(kind) ||
    kind === 'speaker' ||
    // 环境页型号数据仍落在 `properties.devices[collection]`
    GENERIC_DEVICE_KINDS.includes(kind)
  )
}

/** `environment` 是旧入口别名（映射成 `climate`），也要按环境类别处理。 */
function isEnvironmentKind(deviceKind: string): boolean {
  return (
    deviceKind === 'environment' ||
    ENVIRONMENT_CATEGORY_LABELS.some(([environmentKind]) => environmentKind === deviceKind)
  )
}

/** 环境「空调/采暖」族共用的文案、集合与默认图标（`applyKindFlags` 的同类分支收敛在这里）。 */
function climateKindLabel(kind: string): string {
  if (kind === 'water-heater') return '热水器'
  if (kind === 'bath-heater') return '浴霸'
  if (kind === 'heating-boiler') return '取暖壁挂炉'
  if (kind === 'fan') return '风扇 / 吊扇'
  if (kind === 'exhaust-fan') return '排气扇'
  if (kind === 'purifier') return '空气净化器'
  return '空调/出风口'
}

function climateKindCollection(kind: string): string {
  if (kind === 'water-heater') return 'waterHeaters'
  if (kind === 'heating-boiler') return 'heatingBoilers'
  if (kind === 'fan') return 'fans'
  if (kind === 'exhaust-fan') return 'exhaustFans'
  if (kind === 'purifier') return 'airPurifiers'
  return 'airConditioners'
}

function climateKindIcon(kind: string): string {
  if (kind === 'water-heater' || kind === 'heating-boiler') return 'mdi:water-boiler'
  if (kind === 'bath-heater') return 'mdi:heating-coil'
  if (kind === 'fan' || kind === 'exhaust-fan') return 'mdi:fan'
  if (kind === 'purifier') return 'mdi:air-purifier'
  return 'mdi:air-conditioner'
}

/** 把本类别条目合并回共用 `airConditioners`（另一类别原样保留，新条目追加在后）。归属按模型类型，不按 `climateType`。 */
function mergeClimateBindings(
  previousItemList: readonly { id?: unknown; floorId?: unknown; modelId?: unknown }[],
  nextItemList: readonly { id?: unknown }[],
  deviceKind: string,
  floors:
    | ReadonlyArray<{ id?: unknown; airConditioners?: ReadonlyArray<{ id?: unknown; type?: unknown }> }>
    | null
    | undefined,
): Array<{ id?: unknown }> {
  const replacements = new Map(nextItemList.map((replacementItem) => [replacementItem.id, replacementItem])),
    merged: Array<{ id?: unknown }> = []
  for (const previousItem of previousItemList) {
    const replacementItem = replacements.get(previousItem.id)
    if (!bindingBelongsToClimateKind(previousItem, deviceKind, floors)) merged.push(previousItem)
    else if (replacementItem) {
      merged.push(replacementItem)
      replacements.delete(previousItem.id)
    }
  }
  return merged.concat([...replacements.values()])
}

export async function openInteraction3dEditor({
  component: component,
  document: documentApi,
  entities: entities = [],
  states: states,
  pickers: pickers,
  getEntityTranslations: getEntityTranslations,
  onSave: onSaveConfig,
  deviceKind: deviceKind = 'light',
  startAdding: shouldStartAdding = false,
  vacuumId: vacuumId = '',
  editingFloorId: editingFloorId = '',
  editorView = null,
}: any) {
  const initialAccessState = await requestInteraction3dAccess()
  const initialAccessAllowed = initialAccessState?.allowed === true
  pickers?.loadEntities && (entities = await pickers.loadEntities())
  const includes = isEnvironmentKind(deviceKind)
  deviceKind === 'environment' && (deviceKind = 'climate')
  const isDeviceKind = isCatalogDeviceKind(deviceKind)
  deviceKind === 'devices' && (deviceKind = 'nas')
  let isVacuumShortcutMode: any,
    isVacuumMode: any,
    usesStatusPanel: any,
    isMediaDeviceMode: any,
    isSpeakerMode: any,
    isGenericDeviceMode: any,
    isClimateMode: any,
    isCoverMode: any,
    isAirerMode: any,
    isWindowOpenerMode: any,
    isDoorOpenerMode: any,
    isNasMode: any,
    isTemperatureHumidityMode: any,
    usesModelBinding: any,
    kindLabel: any,
    editorKindTitle: any,
    collectionKey: any,
    defaultIcon: any,
    modelIdKey: any
  function applyKindFlags(nextKind: any) {
    deviceKind = nextKind
    isVacuumShortcutMode = deviceKind === 'vacuum-shortcut'
    isVacuumMode = deviceKind === 'vacuum'
    // 按切换后的真实 kind 重新判定，不能沿用会话初始值
    usesStatusPanel =
      (isCatalogDeviceKind(deviceKind) && !['water-heater', 'airer'].includes(deviceKind)) ||
      isVacuumMode ||
      isVacuumShortcutMode
    isMediaDeviceMode = isMediaDeviceKind(deviceKind)
    isSpeakerMode = deviceKind === 'speaker'
    isGenericDeviceMode = isGenericDeviceKind(deviceKind)
    isAirerMode = deviceKind === 'airer'
    isWindowOpenerMode = deviceKind === 'window-opener'
    isDoorOpenerMode = deviceKind === 'door-opener'
    isClimateMode = [
      'climate',
      'bath-heater',
      'heating-boiler',
      'fan',
      'exhaust-fan',
      'purifier',
      'water-heater',
    ].includes(deviceKind)
    isCoverMode = deviceKind === 'cover'
    isNasMode = deviceKind === 'nas'
    isTemperatureHumidityMode = deviceKind === 'temperature-humidity'
    usesModelBinding =
      isAirerMode ||
      isClimateMode ||
      isCoverMode ||
      isWindowOpenerMode ||
      isDoorOpenerMode ||
      isNasMode ||
      isMediaDeviceMode ||
      isSpeakerMode ||
      isGenericDeviceMode ||
      isVacuumMode ||
      isVacuumShortcutMode
    kindLabel = isAirerMode
      ? '晾衣架'
      : isDoorOpenerMode
        ? '开门器'
        : isWindowOpenerMode
          ? '开窗器'
          : isSpeakerMode
            ? '智能音响'
            : isTemperatureHumidityMode
              ? '环境标签'
              : isVacuumShortcutMode
                ? '快捷指令'
                : isVacuumMode
                  ? '扫地机'
                  : isGenericDeviceMode
                    ? genericDeviceProfile(deviceKind).label
                    : isDeviceKind && deviceKind !== 'water-heater'
                      ? '设备'
                      : isCoverMode
                        ? '窗帘'
                        : isClimateMode
                          ? climateKindLabel(deviceKind)
                          : '灯光'
    editorKindTitle = includes ? '环境' : isDeviceKind ? '设备' : isVacuumShortcutMode ? '扫地机' : kindLabel
    collectionKey = isAirerMode
      ? 'airers'
      : isWindowOpenerMode
        ? 'windowOpeners'
        : isDoorOpenerMode
          ? 'doorOpeners'
          : isSpeakerMode
            ? 'speakers'
            : isGenericDeviceMode
              ? genericDeviceProfile(deviceKind).collection
              : isTemperatureHumidityMode
                ? 'temperatureHumidity'
                : isVacuumMode || isVacuumShortcutMode
                  ? 'vacuums'
                  : isMediaDeviceMode
                    ? mediaDeviceProfile(deviceKind)!.collection
                    : isNasMode
                      ? 'nas'
                      : isCoverMode
                        ? 'curtains'
                        : climateKindCollection(deviceKind)
    defaultIcon = isAirerMode
      ? 'mdi:hanger'
      : isWindowOpenerMode
        ? 'mdi:window-open-variant'
        : isDoorOpenerMode
          ? 'mdi:door-open'
          : isSpeakerMode
            ? 'mdi:speaker'
            : isGenericDeviceMode
              ? genericDeviceProfile(deviceKind).icon
              : isVacuumShortcutMode
                ? 'mdi:broom'
                : isVacuumMode
                  ? 'mdi:robot-vacuum'
                  : isMediaDeviceMode
                    ? mediaDeviceProfile(deviceKind)!.icon
                    : isNasMode
                      ? 'mdi:nas'
                      : isCoverMode
                        ? 'mdi:curtains'
                        : isClimateMode
                          ? climateKindIcon(deviceKind)
                          : 'mdi:lightbulb-outline'
    modelIdKey = usesModelBinding ? 'modelId' : 'groupId'
  }
  applyKindFlags(deviceKind)
  const describeItem = (describableItem: any) => modelChoiceLabel(describableItem, kindLabel),
    normalizeClickAction = (rawClickAction: any) =>
      isMediaDeviceMode
        ? ['focus', 'focus-panel', 'panel', 'turn-on-focus', 'turn-on', 'turn-on-panel'].includes(rawClickAction)
          ? rawClickAction
          : 'focus-panel'
        : usesStatusPanel
          ? ['focus', 'focus-panel', 'panel'].includes(rawClickAction)
            ? rawClickAction
            : 'focus-panel'
          : isCoverMode || isAirerMode || isWindowOpenerMode
            ? ['panel', 'turn-on-focus', 'turn-on', 'turn-on-panel'].includes(rawClickAction)
              ? rawClickAction
              : 'focus'
            : ['turn-on-focus', 'turn-on', 'turn-on-panel'].includes(rawClickAction)
              ? rawClickAction
              : 'focus',
    element = document.createElement('link')
  element.rel = 'stylesheet'
  element.href = runtimeStyleHref()
  document.head.append(element)
  const createElement = (tagName: any, className = '', textContent = '') =>
      domElement(document, tagName, className, textContent),
    createButton = (buttonLabel: any, handleButtonClick: any) => {
      const buttonElement = createElement('button', '', buttonLabel)
      return (
        (buttonElement.type = 'button'), buttonElement.addEventListener('click', handleButtonClick), buttonElement
      )
    }
  const previewHandle = await acquireEditorPreview({
      component,
      panelDocument: documentApi,
      document: globalThis.document,
      editorView: null,
    }),
    isBorrowedPreview = previewHandle.borrowed === true,
    editorDialogElement = previewHandle.dialog,
    headerElement = previewHandle.header,
    bodyElement = previewHandle.body,
    viewElement = previewHandle.view,
    panelElement = createElement('aside'),
    aspectBoxElement = previewHandle.aspect,
    stageHostElement = previewHandle.viewport,
    statusElement = createElement('p', 'i3d-editor-status')
  // 弹窗骨架样式（表头 flex、右栏网格与内边距、输入框 / 按钮外观）全挂在 `.i3d-editor` 上：自建弹窗创建时就带着这个类，借用编辑器宿主时（`dialog.hb-interaction3d-runtime`）却没人替它加，少了它表头会挤成一团、右栏也拿不到字体与间距。
  editorDialogElement.classList.add('i3d-editor')
  editorDialogElement.setAttribute('aria-label', '3D ' + editorKindTitle + '配置')
  editorDialogElement.setAttribute('data-i3d-preview-scope', '')
  editorDialogElement.classList.add('i3d-unified-settings')
  statusElement.setAttribute('role', 'status')
  aspectBoxElement.contains(stageHostElement) || aspectBoxElement.append(stageHostElement)
  viewElement.append(aspectBoxElement, statusElement)
  const errorMessageElement = createElement('p', 'i3d-error')
  errorMessageElement.setAttribute('role', 'status')
  let draftProperties = structuredClone(component.properties || {}),
    text = '',
    selectedCurtainGroupId = '',
    sceneMetadata: any = null,
    editorRuntime: any = null,
    isDisposed = false,
    // fail-closed：首个 access 事件（或上面那次请求）到达前一律按「无权限」渲染。
    isAccessAllowed = initialAccessAllowed,
    floorSelection = editingFloorId || (draftProperties.floorSelection !== 'all' ? draftProperties.floorSelection : '')
  draftProperties.environment?.temperatureHumidity &&
    (draftProperties.environment.temperatureHumidity =
      draftProperties.environment.temperatureHumidity.map(normalizeTemperatureHumidity))
  // 借用编辑器里的运行时：它早就 `ready` 过一次，配置会话换上来的新 `onReady` 不会再被调用一次（舞台只在首次加载 / 重载户型时发 `ready` / `model-metadata`），所以元数据不会自己送到这里。不补这一步，`sceneMetadata` 一直是 null：画面正常、右栏却是空的（楼层下拉、条目列表、状态规则全都按 `sceneMetadata` 渲染），选楼层也拿不到基准。
  if (isBorrowedPreview && Array.isArray(editorView?.metadata?.floors)) {
    sceneMetadata = editorView.metadata
    sceneMetadata.floors.some((floor: { id?: string }) => floor.id === floorSelection) ||
      (floorSelection = sceneMetadata.floors[0]?.id || '')
  }
  let isRangeEditorOpen = false,
    subEditorHandle: any = null,
    vacuumCameraMode = 'focus',
    isCameraEditing = false,
    editingShowAllLabels = false,
    isCameraCommandPending = false,
    pendingCameraDraft: any = null,
    num = 0,
    cameraCommandQueue = Promise.resolve(),
    addDialogState: any = null,
    pickerHandle: any = null,
    pickerGeneration = 0,
    isSaving = false,
    isDirty = 0,
    latestStates: any = null,
    refreshEffectSettings = () => {},
    bathEffectEditorHandle = () => {},
    redrawBathEffects = () => {},
    refreshAirflowStatus = () => {},
    refreshSolarStatus = () => {},
    refreshVacuumMapStatus = () => {},
    refreshExtraControlStates = () => {},
    lastVacuumStatusSource: any = undefined,
    renderAirflowSection = () => {}
  const map = new Map(),
    findVacuumModel = () =>
      draftProperties.devices?.vacuums?.find((vacuumModelProbe: any) => vacuumModelProbe.id === vacuumId),
    /** `climate` / `bath-heater` 共用 `airConditioners`，两个类别按模型类型各看一半。 */
    splitsClimateBindings = () => isClimateCollectionKind(deviceKind),
    climateFloors = () => sceneMetadata?.floors,
    normalizeBathHeaterBindings = () => {
      if (deviceKind !== 'bath-heater') return
      for (const binding of draftProperties.environment?.airConditioners || [])
        bindingBelongsToClimateKind(binding, 'bath-heater', climateFloors()) && (binding.climateType = 'bath-heater')
    },
    getItemList = () => {
      const itemList = isVacuumShortcutMode
        ? findVacuumModel()?.shortcuts || []
        : usesStatusPanel
          ? draftProperties.devices[collectionKey]
          : usesModelBinding || isTemperatureHumidityMode
            ? draftProperties.environment[collectionKey]
            : draftProperties.lights
      return splitsClimateBindings() ? filterClimateBindings(itemList || [], deviceKind, climateFloors()) : itemList
    },
    setItemList = (nextItemList: any) => {
      if (splitsClimateBindings()) {
        draftProperties.environment ||= {}
        const previousItemList = draftProperties.environment[collectionKey] || []
        draftProperties.environment[collectionKey] = mergeClimateBindings(
          previousItemList,
          nextItemList,
          deviceKind,
          climateFloors(),
        )
        return
      }
      isVacuumShortcutMode
        ? findVacuumModel() && (findVacuumModel().shortcuts = nextItemList)
        : usesStatusPanel
          ? (draftProperties.devices[collectionKey] = nextItemList)
          : usesModelBinding || isTemperatureHumidityMode
            ? (draftProperties.environment[collectionKey] = nextItemList)
            : (draftProperties.lights = nextItemList)
    },
    /** 未分桶的整份草稿集合（去重要看全部）。 */
    getCollectionItemList = () =>
      usesModelBinding || isTemperatureHumidityMode
        ? draftProperties.environment?.[collectionKey] || []
        : getItemList(),
    getCurtainGroupList = () => draftProperties.environment?.curtainGroups || [],
    findCurtainGroupOf = (curtainId: any) =>
      getCurtainGroupList().find((curtainGroupEntry: any) => curtainGroupEntry.memberIds.includes(curtainId)),
    getLightCombinationList = () => draftProperties.lightCombinations || [],
    findLightCombinationOf = (lightId: any) =>
      getLightCombinationList().find((lightCombinationEntry: any) =>
        lightCombinationEntry.memberIds?.includes(lightId),
      ),
    describeLightGroupFieldValue = () => {
      const matchedCombo = getLightCombinationList().find(
        (lightCombinationEntry: any) => lightCombinationEntry.id === text,
      )
      return matchedCombo?.id || text
    },
    describeGroupFieldValue = () => {
      const selectedCurtainGroup = selectedCurtainGroupId && findCurtainGroupOf(selectedCurtainGroupId)
      return selectedCurtainGroup
        ? curtainGroupEntryId(selectedCurtainGroup)
        : ((selectedCurtainGroupId = ''),
          isCoverMode && findCurtainGroupOf(text) ? curtainGroupEntryId(findCurtainGroupOf(text)) : text)
    }
  normalizeBathHeaterBindings()
  const __editorHost: any = {}
  __editorHost.vacuumTraceStatusByEntity = new Map()
  let dissolvedLightCombinationCount = 0
  const configuredLightIncompatible = (lightItem: any): boolean => {
    const entityId = lightItem?.entityId
    if (!entityId?.startsWith('light.')) return false
    const stateStore = __editorHost.latestStates || states,
      entityState = stateStore?.get?.(entityId) ?? stateStore?.[entityId]
    if (entityState?.available === false || entityState?.newState?.available === false) return false
    const catalogEntry = (entities || []).find((entity: any) => entity.entityId === entityId) || { entityId }
    return incompatibleLight(lightState(entityId, entityState, catalogEntry))
  }
  /** 复刻上游 `Hn`：成员缺失 / 不足两盏 / 超过上限 / 不兼容彩灯的组合自动解散，原单灯配置保留。 */
  function reconcileLightCombinations(announce = false): boolean {
    if (deviceKind !== 'light') return false
    const combinations = Array.isArray(draftProperties.lightCombinations) ? draftProperties.lightCombinations : []
    if (!combinations.length) return false
    const entries = lightEntries(
        { lights: draftProperties.lights || [], lightCombinations: combinations },
        configuredLightIncompatible,
      ),
      validCombinationIds = new Set(
        entries.filter((entry: any) => entry.isLightCombination).map((entry: any) => entry.id),
      )
    if (validCombinationIds.size === combinations.length) return false
    const remainingCombinations = combinations.filter((combination: any) => validCombinationIds.has(combination.id)),
      selectedCombination = combinations.find(
        (combination: any) => combination.id === text && !validCombinationIds.has(combination.id),
      )
    if (selectedCombination) text = selectedCombination.memberIds?.[0] || ''
    if (remainingCombinations.length) draftProperties.lightCombinations = remainingCombinations
    else delete draftProperties.lightCombinations
    const removedCount = combinations.length - remainingCombinations.length
    if (announce) dissolvedLightCombinationCount += removedCount
    return true
  }
  const __linkEditorHost = () => {
    Object.assign(__editorHost, {
      applyKindFlags,
      normalizeBathHeaterBindings,
      reconcileLightCombinations,
      describeItem,
      normalizeClickAction,
      createElement,
      createButton,
      editorDialogElement,
      previewHandle,
      isBorrowedPreview,
      subscribeAccess: subscribeInteraction3dAccess,
      headerElement,
      bodyElement,
      viewElement,
      panelElement,
      aspectBoxElement,
      stageHostElement,
      statusElement,
      errorMessageElement,
      element,
      map,
      findVacuumModel,
      getItemList,
      setItemList,
      getCollectionItemList,
      getCurtainGroupList,
      findCurtainGroupOf,
      describeGroupFieldValue,
      getLightCombinationList,
      findLightCombinationOf,
      describeLightGroupFieldValue,
      component,
      documentApi,
      entities,
      states,
      pickers,
      onSaveConfig,
      shouldStartAdding,
      editingFloorId,
      includes,
      isDeviceKind,
    })
    const __gs = (k: string, getValue: () => any, setValue: (value: any) => void) =>
      Object.defineProperty(__editorHost, k, { get: getValue, set: setValue, enumerable: true, configurable: true })
    // 附加设备选择器会把该设备的实体合并进目录（上游 `added(nextEntities, deviceId)`）；闭合变量同步更新。
    __gs(
      'entities',
      () => entities,
      (value) => {
        entities = value
      },
    )
    __gs(
      'deviceKind',
      () => deviceKind,
      (value) => {
        deviceKind = value
      },
    )
    __gs(
      'isVacuumShortcutMode',
      () => isVacuumShortcutMode,
      (value) => {
        isVacuumShortcutMode = value
      },
    )
    __gs(
      'isVacuumMode',
      () => isVacuumMode,
      (value) => {
        isVacuumMode = value
      },
    )
    // 必须走 getter/setter：findVacuumModel 闭包读这个变量，Object.assign 快照会让它永远是初始值
    __gs(
      'vacuumId',
      () => vacuumId,
      (value) => {
        vacuumId = value
      },
    )
    __gs(
      'usesStatusPanel',
      () => usesStatusPanel,
      (value) => {
        usesStatusPanel = value
      },
    )
    __gs(
      'isMediaDeviceMode',
      () => isMediaDeviceMode,
      (value) => {
        isMediaDeviceMode = value
      },
    )
    __gs(
      'isSpeakerMode',
      () => isSpeakerMode,
      (value) => {
        isSpeakerMode = value
      },
    )
    __gs(
      'isGenericDeviceMode',
      () => isGenericDeviceMode,
      (value) => {
        isGenericDeviceMode = value
      },
    )
    __gs(
      'isClimateMode',
      () => isClimateMode,
      (value) => {
        isClimateMode = value
      },
    )
    __gs(
      'isCoverMode',
      () => isCoverMode,
      (value) => {
        isCoverMode = value
      },
    )
    __gs(
      'isAirerMode',
      () => isAirerMode,
      (value) => {
        isAirerMode = value
      },
    )
    __gs(
      'isWindowOpenerMode',
      () => isWindowOpenerMode,
      (value) => {
        isWindowOpenerMode = value
      },
    )
    __gs(
      'isDoorOpenerMode',
      () => isDoorOpenerMode,
      (value) => {
        isDoorOpenerMode = value
      },
    )
    __gs(
      'isNasMode',
      () => isNasMode,
      (value) => {
        isNasMode = value
      },
    )
    __gs(
      'isTemperatureHumidityMode',
      () => isTemperatureHumidityMode,
      (value) => {
        isTemperatureHumidityMode = value
      },
    )
    __gs(
      'usesModelBinding',
      () => usesModelBinding,
      (value) => {
        usesModelBinding = value
      },
    )
    __gs(
      'kindLabel',
      () => kindLabel,
      (value) => {
        kindLabel = value
      },
    )
    __gs(
      'editorKindTitle',
      () => editorKindTitle,
      (value) => {
        editorKindTitle = value
      },
    )
    __gs(
      'collectionKey',
      () => collectionKey,
      (value) => {
        collectionKey = value
      },
    )
    __gs(
      'defaultIcon',
      () => defaultIcon,
      (value) => {
        defaultIcon = value
      },
    )
    __gs(
      'modelIdKey',
      () => modelIdKey,
      (value) => {
        modelIdKey = value
      },
    )
    __gs(
      'draftProperties',
      () => draftProperties,
      (value) => {
        draftProperties = value
      },
    )
    __gs(
      'text',
      () => text,
      (value) => {
        text = value
      },
    )
    __gs(
      'selectedCurtainGroupId',
      () => selectedCurtainGroupId,
      (value) => {
        selectedCurtainGroupId = value
      },
    )
    __gs(
      'sceneMetadata',
      () => sceneMetadata,
      (value) => {
        sceneMetadata = value
      },
    )
    __gs(
      'editorRuntime',
      () => editorRuntime,
      (value) => {
        editorRuntime = value
      },
    )
    __gs(
      'isDisposed',
      () => isDisposed,
      (value) => {
        isDisposed = value
      },
    )
    __gs(
      'isAccessAllowed',
      () => isAccessAllowed,
      (value) => {
        isAccessAllowed = value
      },
    )
    __gs(
      'floorSelection',
      () => floorSelection,
      (value) => {
        floorSelection = value
      },
    )
    __gs(
      'isRangeEditorOpen',
      () => isRangeEditorOpen,
      (value) => {
        isRangeEditorOpen = value
      },
    )
    __gs(
      'subEditorHandle',
      () => subEditorHandle,
      (value) => {
        subEditorHandle = value
      },
    )
    __gs(
      'vacuumCameraMode',
      () => vacuumCameraMode,
      (value) => {
        vacuumCameraMode = value
      },
    )
    __gs(
      'isCameraEditing',
      () => isCameraEditing,
      (value) => {
        isCameraEditing = value
      },
    )
    __gs(
      'editingShowAllLabels',
      () => editingShowAllLabels,
      (value) => {
        editingShowAllLabels = value
      },
    )
    __gs(
      'isCameraCommandPending',
      () => isCameraCommandPending,
      (value) => {
        isCameraCommandPending = value
      },
    )
    __gs(
      'pendingCameraDraft',
      () => pendingCameraDraft,
      (value) => {
        pendingCameraDraft = value
      },
    )
    __gs(
      'num',
      () => num,
      (value) => {
        num = value
      },
    )
    __gs(
      'cameraCommandQueue',
      () => cameraCommandQueue,
      (value) => {
        cameraCommandQueue = value
      },
    )
    __gs(
      'addDialogState',
      () => addDialogState,
      (value) => {
        addDialogState = value
      },
    )
    __gs(
      'pickerHandle',
      () => pickerHandle,
      (value) => {
        pickerHandle = value
      },
    )
    __gs(
      'pickerGeneration',
      () => pickerGeneration,
      (value) => {
        pickerGeneration = value
      },
    )
    __gs(
      'isSaving',
      () => isSaving,
      (value) => {
        isSaving = value
      },
    )
    __gs(
      'isDirty',
      () => isDirty,
      (value) => {
        isDirty = value
      },
    )
    __gs(
      'latestStates',
      () => latestStates,
      (value) => {
        latestStates = value
      },
    )
    __gs(
      'refreshEffectSettings',
      () => refreshEffectSettings,
      (value) => {
        refreshEffectSettings = value
      },
    )
    __gs(
      'bathEffectEditorHandle',
      () => bathEffectEditorHandle,
      (value) => {
        bathEffectEditorHandle = value
      },
    )
    __gs(
      'redrawBathEffects',
      () => redrawBathEffects,
      (value) => {
        redrawBathEffects = value
      },
    )
    __gs(
      'refreshAirflowStatus',
      () => refreshAirflowStatus,
      (value) => {
        refreshAirflowStatus = value
      },
    )
    __gs(
      'refreshExtraControlStates',
      () => refreshExtraControlStates,
      (value) => {
        refreshExtraControlStates = value
      },
    )
    __gs(
      'renderAirflowSection',
      () => renderAirflowSection,
      (value) => {
        renderAirflowSection = value
      },
    )
    Object.defineProperty(__editorHost, 'dissolvedLightCombinationCount', {
      get: () => dissolvedLightCombinationCount,
      enumerable: true,
      configurable: true,
    })
  }
  __linkEditorHost()
  attachEditorPanelRendering(__editorHost)
  const saveButtonElement = __editorHost.saveButtonElement
  let accessUnsubscribe = () => {}
  __editorHost.accessUnsubscribe = () => accessUnsubscribe()
  const {
    closeAuxDialog,
    syncPreviewSize,
    buildRuntimeProperties,
    refreshEditorPreview,
    switchEditorKind,
    closeAddDialog,
    openAddDialog,
    renderPanel,
  } = __editorHost
  /** 「显示本类全部标签」点击预览标记：把编辑对象切到被点的设备（`_0x59a404`）。 */
  function selectPreviewReferenceItem(previewEditEvent: any) {
    if (
      isDisposed ||
      !isAccessAllowed ||
      !editingShowAllLabels ||
      isCameraEditing ||
      isCameraCommandPending ||
      isRangeEditorOpen ||
      previewEditEvent.action !== 'select' ||
      previewEditEvent.previewReference !== true ||
      (previewEditEvent.floorId && previewEditEvent.floorId !== floorSelection)
    )
      return
    const nextModule = previewEditEvent.module,
      nextSelectedId = previewEditEvent.id
    if (!nextModule || !nextSelectedId) return
    if (nextModule !== deviceKind) {
      void switchEditorKind(nextModule, false, {
        id: nextSelectedId,
        vacuumId: previewEditEvent.vacuumId || '',
      })
      return
    }
    let resolvedSelectedId = nextSelectedId
    if (isVacuumShortcutMode) {
      const vacuumDeviceId = previewEditEvent.vacuumId || vacuumId,
        vacuumModel = draftProperties.devices?.vacuums?.find(
          (vacuumCandidate: any) => vacuumCandidate.id === vacuumDeviceId,
        ),
        matchedShortcut = (vacuumModel?.shortcuts || []).find(
          (shortcutCandidate: any) =>
            // 同类点击传来的是标识 id；跨类切换（vacuum → vacuum-shortcut）传来的是裸 shortcutId。
            shortcutCandidate.id === nextSelectedId ||
            'vacuum-room:' + vacuumModel.id + ':' + shortcutCandidate.id === nextSelectedId,
        )
      if (!matchedShortcut) return
      vacuumId = vacuumModel.id
      resolvedSelectedId = matchedShortcut.id
    } else {
      const matchedItem = getItemList().find(
          (previewItemCandidate: any) =>
            previewItemCandidate.id === nextSelectedId &&
            (!previewItemCandidate.floorId || previewItemCandidate.floorId === floorSelection),
        ),
        // 窗帘组合在预览里是独立的「组」条目，id 是 `curtainGroupEntryId`，不在 environment.curtains 里。
        matchedCoverGroup =
          !matchedItem && isCoverMode
            ? getCurtainGroupList().find(
                (groupCandidate: any) => curtainGroupEntryId(groupCandidate) === nextSelectedId,
              )
            : null,
        matchedLightCombination =
          !matchedItem && !matchedCoverGroup && deviceKind === 'light'
            ? getLightCombinationList().find((combinationCandidate: any) => combinationCandidate.id === nextSelectedId)
            : null
      if (!matchedItem && !matchedCoverGroup && !matchedLightCombination) return
      matchedCoverGroup && (selectedCurtainGroupId = '')
    }
    isVacuumMode && (vacuumId = resolvedSelectedId)
    text = resolvedSelectedId
    renderPanel()
    refreshEditorPreview()
  }
  const getPopupCatalog = () => {
    const pickerCatalog = pickers?.getPopupCatalog?.() || {},
      rendererTranslations = getEntityTranslations?.() || {}
    return {
      entityMetadata: pickerCatalog.entityMetadata || rendererTranslations.entityMetadata,
      deviceMetadata: pickerCatalog.deviceMetadata || rendererTranslations.deviceMetadata,
      entityTranslationSource:
        pickerCatalog.entityTranslationSource !== undefined
          ? pickerCatalog.entityTranslationSource
          : rendererTranslations.entityTranslationSource,
    }
  }
  function mountEditorRuntime() {
    const mountedRuntime = previewHandle.mount(
      {
        component: {
          ...component,
          properties: buildRuntimeProperties(),
        },
        context: {
          document: documentApi,
          states: states,
          entityMetadata: new Map(entities.map((statesSnapshot: any) => [statesSnapshot.entityId, statesSnapshot])),
          getPopupCatalog: getPopupCatalog,
        },
        editing: true,
        editingVacuumId: isVacuumShortcutMode ? vacuumId : '',
        editingShowAllLabels: editingShowAllLabels,
        editingModule: usesStatusPanel
          ? deviceKind
          : isCoverMode
            ? 'cover'
            : isAirerMode || isClimateMode || isTemperatureHumidityMode
              ? deviceKind
              : 'light',
        onStates(statusListItem: any, statusSource?: any) {
          isDisposed ||
            ((latestStates = statusListItem),
            statusSource !== lastVacuumStatusSource &&
              (__editorHost.vacuumTraceStatusByEntity instanceof Map
                ? __editorHost.vacuumTraceStatusByEntity.clear()
                : (__editorHost.vacuumTraceStatusByEntity = new Map())),
            (lastVacuumStatusSource = statusSource),
            refreshVacuumMapStatus(),
            subEditorHandle?.syncMap?.(),
            // `refreshStates`：附加实体的状态行随实时状态刷新。
            refreshExtraControlStates(),
            refreshEffectSettings(),
            bathEffectEditorHandle(),
            refreshAirflowStatus(),
            refreshSolarStatus())
        },
        onReady(sceneMetadataPayload: any = undefined) {
          num++
          isCameraEditing = false
          isCameraCommandPending = false
          pendingCameraDraft = null
          sceneMetadata = sceneMetadataPayload
          sceneMetadata.floors.some((sceneFloorLookup: any) => sceneFloorLookup.id === floorSelection) ||
            (floorSelection = sceneMetadata.floors[0]?.id || '')
          normalizeBathHeaterBindings()
          reconcileLightCombinations(false)
          renderPanel()
          refreshEditorPreview()
          shouldStartAdding && ((shouldStartAdding = false), queueMicrotask(openAddDialog))
        },
        onEdit(editEvent: any) {
          if (!(isDisposed || !isAccessAllowed || addDialogState || __editorHost.auxDialogElement)) {
            if (editEvent.action === 'popup-editing-state') {
              // 画布拖拽状态变化（含 Esc / 关闭弹窗）：同步「在画布上拖拽调整 / 完成调整」按钮。
              syncPopupPositionEditing(__editorHost.panelElement, editEvent.active === true)
              return
            }
            if (editEvent.action === 'popup-position') {
              // 画布上直接拖动弹窗：写回当前设备的弹窗位置覆盖，并同步「弹窗位置」分区的百分比输入框。
              const appliedPopupPosition = applyPopupPositionEdit(draftProperties, editEvent, __editorHost.panelElement)
              if (appliedPopupPosition) {
                syncPopupPositionSections(__editorHost.panelElement, appliedPopupPosition)
                refreshEditorPreview()
              }
              return
            }
            if (editEvent.action === 'vacuum-trace-status') {
              __editorHost.vacuumTraceStatusByEntity instanceof Map
                ? __editorHost.vacuumTraceStatusByEntity.set(editEvent.entityId, editEvent.available)
                : (__editorHost.vacuumTraceStatusByEntity = new Map([[editEvent.entityId, editEvent.available]]))
              refreshVacuumMapStatus()
              return
            }
            if (editEvent.action === 'select' && editEvent.previewReference === true) {
              selectPreviewReferenceItem(editEvent)
              return
            }
            if (editEvent.action === 'nas-layout' && isNasMode) {
              // NAS 预览里拖动排序 / 缩放后的布局回写到当前 NAS 配置。
              const nasMatchedItem = getItemList().find(
                (nasMatchedProbe: { id?: string }) => nasMatchedProbe.id === editEvent.id,
              )
              nasMatchedItem &&
                nasMatchedItem.id === component.id &&
                applyNasLayout(nasMatchedItem.statusSource, editEvent.group, editEvent.layout) &&
                refreshEditorPreview()
              return
            }
            if (editEvent.action === 'extra-control-remove') {
              // 配置预览弹窗内右键删除附加卡片：面板已渲染时走分区清理（保留展开/滚动状态），否则直接改草稿并重绘。
              const removedEntityId = String(editEvent.entityId || ''),
                removedTargetItem = getItemList().find((item: any) => item.id === editEvent.id),
                removedFromPanel = removedEntityId
                  ? __editorHost.removeExtraSourceEntity?.(removedEntityId, editEvent.id) === true
                  : false
              if (
                !removedFromPanel &&
                removedEntityId &&
                removedTargetItem?.extraControls?.some((control: any) => control.entityId === removedEntityId)
              ) {
                removedTargetItem.extraControls = removedTargetItem.extraControls.filter(
                  (control: any) => control.entityId !== removedEntityId,
                )
                renderPanel()
                refreshEditorPreview()
              }
              return
            }
            if (
              ['purifier-layout', 'device-layout'].includes(editEvent.action) &&
              ([
                'climate',
                'airer',
                'fan',
                'bath-heater',
                'exhaust-fan',
                'heating-boiler',
                'purifier',
                'water-heater',
              ].includes(deviceKind) ||
                isGenericDeviceMode ||
                isMediaDeviceMode ||
                isSpeakerMode ||
                isVacuumMode)
            ) {
              const matchedItem = getItemList().find(
                  (editMatchedItemProbe: any) => editMatchedItemProbe.id === editEvent.id,
                ),
                controlByEntityId = new Map(
                  (matchedItem?.extraControls || []).map((extraControlEntry: any) => [
                    extraControlEntry.entityId,
                    extraControlEntry,
                  ]),
                )
              if (
                !matchedItem ||
                !Array.isArray(editEvent.extraControls) ||
                editEvent.extraControls.length !== controlByEntityId.size ||
                new Set(editEvent.extraControls.map((controlIdProbe: any) => controlIdProbe.entityId)).size !==
                  controlByEntityId.size ||
                editEvent.extraControls.some(
                  (incomingControlProbe: any) =>
                    !controlByEntityId.has(incomingControlProbe.entityId) ||
                    ![1, 2, 3, 4].includes(incomingControlProbe.columns) ||
                    ![1, 2].includes(incomingControlProbe.rows),
                )
              )
                return
              matchedItem.extraControls = editEvent.extraControls.map((incomingExtraControl: any) => ({
                ...(controlByEntityId.get(incomingExtraControl.entityId) || {}),
                entityId: incomingExtraControl.entityId,
                type: extraTypes(incomingExtraControl.entityId)[0],
                columns: incomingExtraControl.columns,
                rows: incomingExtraControl.rows,
              }))
              refreshEditorPreview()
              return
            }
            if (
              (editEvent.action === 'light-region-overrides' &&
                ((draftProperties.lightRegionOverrides = structuredClone(editEvent.overrides || {})),
                isDirty++,
                __editorHost.configurationFeedback?.changed()),
              isVacuumShortcutMode)
            ) {
              const roomShortcut = getItemList().find(
                (roomShortcutProbe: any) => 'vacuum-room:' + vacuumId + ':' + roomShortcutProbe.id === editEvent.id,
              )
              roomShortcut &&
                ((text = roomShortcut.id),
                editEvent.action === 'position' &&
                  ((roomShortcut.x = editEvent.x), (roomShortcut.y = editEvent.y), refreshEditorPreview()),
                renderPanel(),
                editEvent.action === 'select' && refreshEditorPreview())
              return
            }
            if (isVacuumMode && editEvent.id?.startsWith('vacuum-room:')) {
              const shortcutOwner = getItemList().find((shortcutOwnerProbe: any) =>
                  (shortcutOwnerProbe.shortcuts || []).some(
                    (ownerShortcutProbe: any) =>
                      'vacuum-room:' + shortcutOwnerProbe.id + ':' + ownerShortcutProbe.id === editEvent.id,
                  ),
                ),
                matchedShortcutItem = shortcutOwner?.shortcuts.find(
                  (matchedOwnerShortcutProbe: any) =>
                    'vacuum-room:' + shortcutOwner.id + ':' + matchedOwnerShortcutProbe.id === editEvent.id,
                )
              matchedShortcutItem &&
                ((text = shortcutOwner.id),
                editEvent.action === 'position' &&
                  ((matchedShortcutItem.x = editEvent.x),
                  (matchedShortcutItem.y = editEvent.y),
                  refreshEditorPreview()),
                editEvent.action === 'select' && renderPanel())
              return
            }
            if (
              (editEvent.action === 'focus-exited' &&
                ((isCameraEditing = false), (pendingCameraDraft = null), renderPanel()),
              editEvent.action === 'select')
            ) {
              if (
                isTemperatureHumidityMode &&
                !getItemList().some(
                  (floorItemProbe: any) =>
                    floorItemProbe.id === editEvent.id && floorItemProbe.floorId === floorSelection,
                )
              )
                return
              text = editEvent.id
              renderPanel()
              refreshEditorPreview()
            }
            if (editEvent.action === 'position') {
              const positionedItem =
                (isCoverMode &&
                  getCurtainGroupList().find(
                    (positionCandidateProbe: any) => curtainGroupEntryId(positionCandidateProbe) === editEvent.id,
                  )) ||
                getItemList().find((layoutCandidateProbe: any) => layoutCandidateProbe.id === editEvent.id)
              positionedItem &&
                (!isTemperatureHumidityMode || positionedItem.floorId === floorSelection) &&
                Number.isFinite(editEvent.x) &&
                Number.isFinite(editEvent.y) &&
                ((positionedItem.x = editEvent.x),
                (positionedItem.y = editEvent.y),
                isTemperatureHumidityMode && renderPanel(),
                refreshEditorPreview())
            }
            editEvent.action === 'camera' &&
              ((draftProperties.floorCameras = {
                ...draftProperties.floorCameras,
                [floorSelection]: editEvent.camera,
              }),
              floorSelection === draftProperties.floorSelection && (draftProperties.camera = editEvent.camera),
              (errorMessageElement.textContent = '默认视角已记录，保存配置后生效。'))
          }
        },
      },
      (viewportElement: any, runtimeOptions: any) => mountInteraction3d(viewportElement, runtimeOptions),
    )
    // 借用会话里运行时属于编辑器页：句柄本身才是「运行时」，`previewHandle.mount` 只回清理函数。
    editorRuntime = isBorrowedPreview ? editorView : mountedRuntime
  }
  accessUnsubscribe = subscribeInteraction3dAccess((accessState: any) => {
    isDisposed ||
      ((isAccessAllowed = accessState.allowed),
      (saveButtonElement.disabled = isSaving || !isAccessAllowed || isCameraEditing || isCameraCommandPending),
      (panelElement.inert = !isAccessAllowed),
      (statusElement.hidden = isAccessAllowed || (!!editorRuntime && accessState.status !== 'denied')),
      (statusElement.textContent =
        accessState.status === 'denied' || accessState.status === 'unavailable'
          ? accessState.message
          : '正在准备户型…'),
      isAccessAllowed
        ? editorRuntime
          ? editorRuntime.setAuthorized(true)
          : mountEditorRuntime()
        : (closeAddDialog(),
          closeAuxDialog(),
          subEditorHandle?.close(),
          pickerGeneration++,
          pickerHandle?.close(),
          num++,
          (isCameraEditing = false),
          (isCameraCommandPending = false),
          (pendingCameraDraft = null),
          renderPanel(),
          editorRuntime?.setAuthorized(false),
          accessState.status === 'denied' &&
            (isBorrowedPreview
              ? previewHandle.discardRuntime()
              : (editorRuntime?.(), (editorRuntime = null), renderPanel()))))
  })
  renderPanel()
  previewHandle.show()
  document.dispatchEvent(new Event('hb-i3d-preview-scope'))
  syncPreviewSize()
  isAccessAllowed && !editorRuntime && mountEditorRuntime()
}
