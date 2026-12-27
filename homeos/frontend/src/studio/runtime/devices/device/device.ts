import { drawCoveredScreenImage, screenUploadSource } from '@/studio/shared/display-image-source'
import { createPurifierExtras, extraTypes, type ExtraPendingEntry } from '../climate/climate-extras'
export {
  DEVICE_STATUS_NORMAL_COLOR,
  deviceStatusChoices,
  haNumber,
  attributesOf,
  featureFlags,
  stringOptions,
  brightnessModes,
  extraContextChanged,
  fanCapabilities,
} from './device-primitives'
import {
  DEVICE_STATUS_NORMAL_COLOR,
  deviceStatusChoices,
  type EntityDescriptor,
  featureFlags,
  haNumber,
  stateLabels,
} from './device-primitives'
import { carState } from '../vehicle/vehicle'
import {
  createStageDeviceVisual,
  resolveModelVisualKind,
  type StageDeviceVisualKind,
} from '../../core/stage-device-visual'
import { createPopupFeedback } from '@/studio/shared/util/popup-feedback'
import { domElement } from '@/studio/shared/util/dom'
import { enhancePopupSelects } from '@/studio/shared/util/select-picker'
import { televisionArtwork } from '../television/television'
import { normalizeModelRemark } from '@/studio/shared/model-remarks'
import { setValueTone, type ValueTone } from './semantic-resolver'
import { rangehoodState } from '../../environment/rangehood-state'
import { deviceMistState } from '../../environment/device-mist'
import { solarOutput } from '../solar/solar-output'
import { nativeExtraKind } from '../../contracts/native-extra'

/**
 * 电脑屏幕贴图（`computer-screen`）。
 *
 * 开机时把 `screenImage` 资源画到屏幕网格的 CanvasTexture 上，
 * 关机时铺纯黑；图片加载失败按指数退避重试，离线/页面隐藏时暂停。
 */

const SCREEN_CANVAS_WIDTH = 1024,
  SCREEN_CANVAS_HEIGHT = 576,
  LOAD_TIMEOUT_MS = 15000,
  MAX_RETRY_DELAY_MS = 300000

const sceneModelKey = (binding: any) => JSON.stringify([binding.floorId, binding.modelId])

/** 关机画面：纯黑，避免屏幕材质透出场景。 */
function paintOffScreen(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D) {
  context.fillStyle = '#050609'
  context.fillRect(0, 0, canvas.width, canvas.height)
}

type ComputerScreensController = {
  sync: (payload: { root: any; revision: any; bindings?: any[]; states?: any }) => void
  setAvailable: (isAvailable: boolean) => void
  dispose: () => void
}

export function createComputerScreens({
  THREE: THREE,
  requestFrame: requestFrame = () => {},
}: {
  THREE?: any
  requestFrame?: (floorIds?: string[]) => void
}): ComputerScreensController {
  let rootObject: any = null,
    rootRevision: any,
    modelsByKey = new Map<string, any>(),
    screensByKey = new Map<string, any>(),
    isDisposed = false,
    isAvailable = true,
    isOffline = globalThis.navigator?.onLine === false

  const ownerDocument = globalThis.document,
    ownerWindow = globalThis.window

  const isScreenActive = (screenRecord: any) =>
    !isDisposed && !screenRecord.removed && isAvailable && !ownerDocument?.hidden && !isOffline

  /** 清掉加载中的图片与计时器（重试前统一收口）。 */
  function cancelImageLoad(screenRecord: any) {
    clearTimeout(screenRecord.retry)
    clearTimeout(screenRecord.timeout)
    screenRecord.retry = screenRecord.timeout = null
    const pendingImage = screenRecord.loading
    screenRecord.loading = null
    pendingImage && ((pendingImage.onload = pendingImage.onerror = null), pendingImage.removeAttribute?.('src'))
  }

  function loadScreenImage(screenRecord: any) {
    if (
      !isScreenActive(screenRecord) ||
      !screenRecord.source ||
      screenRecord.image ||
      screenRecord.loading ||
      screenRecord.retry !== null
    )
      return
    const loadingImage = new Image()
    screenRecord.loading = loadingImage
    const isStillCurrent = () => screenRecord.loading === loadingImage && isScreenActive(screenRecord)
    loadingImage.onload = () => {
      isStillCurrent() &&
        (clearTimeout(screenRecord.timeout),
        (screenRecord.timeout = null),
        (screenRecord.image = loadingImage),
        (screenRecord.loading = null),
        (screenRecord.failures = 0),
        redrawScreen(screenRecord))
    }
    const handleFailure = () => {
      isStillCurrent() &&
        (cancelImageLoad(screenRecord),
        screenRecord.failures++,
        redrawScreen(screenRecord),
        (screenRecord.retry = setTimeout(
          () => {
            screenRecord.retry = null
            loadScreenImage(screenRecord)
          },
          Math.min(MAX_RETRY_DELAY_MS, 1000 * 2 ** Math.min(screenRecord.failures - 1, 9)),
        )),
        screenRecord.retry?.['unref']?.())
    }
    loadingImage.onerror = handleFailure
    screenRecord.timeout = setTimeout(handleFailure, LOAD_TIMEOUT_MS)
    screenRecord.timeout?.['unref']?.()
    // 电脑屏自定义图片与电视一致按 cover 铺满，宁可裁边也不留黑边；纹理只要静帧。
    loadingImage.src = screenUploadSource(screenRecord.source, screenRecord.canvas.width, screenRecord.canvas.height, {
      fit: 'cover',
      still: true,
    })
  }

  /** 在线/可见性变化后重新调度所有屏幕的加载队列。 */
  function refreshLoadQueue() {
    for (const screenRecord of screensByKey.values())
      isScreenActive(screenRecord) ? loadScreenImage(screenRecord) : cancelImageLoad(screenRecord)
  }
  const handleOnline = () => {
    isOffline = false
    for (const screenRecord of screensByKey.values())
      !screenRecord.image && !screenRecord.loading && (clearTimeout(screenRecord.retry), (screenRecord.retry = null))
    refreshLoadQueue()
  }
  const handleOffline = () => {
    isOffline = true
    refreshLoadQueue()
  }
  ownerWindow?.addEventListener?.('online', handleOnline)
  ownerWindow?.addEventListener?.('offline', handleOffline)
  ownerDocument?.addEventListener?.('visibilitychange', refreshLoadQueue)

  /** 重绘屏幕贴图：黑底 + 满屏铺满的屏幕图。 */
  function redrawScreen(screenRecord: any) {
    if (isDisposed || screenRecord.removed || !screenRecord.screen || !isAvailable) return
    const { canvas, context } = screenRecord
    paintOffScreen(canvas, context)
    if (screenRecord.on && screenRecord.image) {
      drawCoveredScreenImage(context, screenRecord.image, canvas.width, canvas.height)
    }
    screenRecord.texture.needsUpdate = true
    requestFrame([screenRecord.floorId])
  }

  function disposeScreenRecord(screenKey: string, screenRecord: any) {
    screenRecord &&
      !screenRecord.removed &&
      ((screenRecord.removed = true),
      screenRecord.screen.material === screenRecord.material && (screenRecord.screen.material = screenRecord.original),
      cancelImageLoad(screenRecord),
      screenRecord.texture.dispose(),
      screenRecord.material.dispose(),
      screensByKey.get(screenKey) === screenRecord && screensByKey.delete(screenKey))
  }

  return {
    sync({ root, revision, bindings = [], states = {} }) {
      if (isDisposed) return
      ;(rootObject !== root || rootRevision !== revision) &&
        ((rootObject = root),
        (rootRevision = revision),
        (modelsByKey = new Map()),
        rootObject?.traverse((sceneNode: any) => {
          ;['desktop', 'laptop'].includes(sceneNode.userData?.environmentModelType) &&
            modelsByKey.set(
              sceneModelKey({
                floorId: sceneNode.userData.environmentFloorId,
                modelId: sceneNode.userData.environmentModelId,
              }),
              sceneNode,
            )
        }))

      const liveKeySet = new Set<string>()
      for (const binding of bindings) {
        if (binding.visible === false) continue
        const bindingKey = sceneModelKey(binding),
          model = modelsByKey.get(bindingKey)
        if (!model) continue
        let screenMesh: any
        if (
          (model.traverse((sceneNode: any) => {
            !screenMesh && sceneNode.userData?.computerScreen && (screenMesh = sceneNode)
          }),
          !screenMesh)
        )
          continue
        liveKeySet.add(bindingKey)
        let screenRecord = screensByKey.get(bindingKey)
        if (screenRecord && screenRecord.screen !== screenMesh) {
          disposeScreenRecord(bindingKey, screenRecord)
          screenRecord = null
        }
        if (!screenRecord) {
          const canvas = document.createElement('canvas')
          canvas.width = SCREEN_CANVAS_WIDTH
          canvas.height = SCREEN_CANVAS_HEIGHT
          const context = canvas.getContext('2d')
          if (!context) continue
          const texture = new THREE.CanvasTexture(canvas)
          texture.colorSpace = THREE.SRGBColorSpace
          const screenMaterial = new THREE.MeshBasicMaterial({
              map: texture,
              toneMapped: false,
              polygonOffset: true,
              polygonOffsetFactor: -2,
              polygonOffsetUnits: -2,
            }),
            originalMaterial = screenMesh.material
          screenRecord = {
            floorId: binding.floorId,
            screen: screenMesh,
            original: originalMaterial,
            material: screenMaterial,
            canvas,
            context,
            texture,
            on: false,
            source: '',
            image: null,
            loading: null,
            retry: null,
            timeout: null,
            failures: 0,
            signature: '',
            removed: false,
          }
          screenMesh.material = screenRecord.material
          screensByKey.set(bindingKey, screenRecord)
        }
        const power = computerPower(binding, states),
          screenSource = power.on ? computerScreenImage(binding) : '',
          screenSignature = JSON.stringify([power.on, power.available, screenSource])
        screenRecord.on = power.on
        screenRecord.source !== screenSource &&
          (cancelImageLoad(screenRecord),
          (screenRecord.source = screenSource),
          (screenRecord.image = null),
          (screenRecord.failures = 0))
        loadScreenImage(screenRecord)
        screenRecord.signature !== screenSignature &&
          ((screenRecord.signature = screenSignature), redrawScreen(screenRecord))
      }
      for (const [staleKey, staleRecord] of screensByKey)
        liveKeySet.has(staleKey) || disposeScreenRecord(staleKey, staleRecord)
    },
    setAvailable(isNowAvailable: boolean) {
      const availability = !!isNowAvailable
      if (availability !== isAvailable) {
        if (((isAvailable = availability), refreshLoadQueue(), isAvailable))
          for (const screenRecord of screensByKey.values()) redrawScreen(screenRecord)
      }
    },
    dispose() {
      isDisposed = true
      ownerWindow?.removeEventListener?.('online', handleOnline)
      ownerWindow?.removeEventListener?.('offline', handleOffline)
      ownerDocument?.removeEventListener?.('visibilitychange', refreshLoadQueue)
      for (const [screenKey, screenRecord] of screensByKey) disposeScreenRecord(screenKey, screenRecord)
      screensByKey.clear()
      modelsByKey.clear()
      rootObject = null
    },
  }
}

/**
 * 电脑（computer）电源与屏幕状态（`computer-state`）。
 *
 * 电脑的主实体由普通开关类实体驱动：`switch` / `input_boolean` 才支持
 * 开关机；其它域只读取状态，不提供控制入口。
 */

type ComputerState = {
  entityId: string
  domain: string
  on: boolean
  available: boolean
  supported: boolean
  service: 'turn_on' | 'turn_off'
  reason: string
  command: {
    entityId: string
    domain: string
    service: 'turn_on' | 'turn_off'
    data: Record<string, unknown>
    deviceKind: 'computer'
  }
  name: string
  status: string
}

const readEntityState = (states: any, entityId: string) =>
  states instanceof Map ? states.get(entityId) : states?.[entityId]
const OFF_STATES = new Set(['off', 'standby', 'false', '0'])

/** 屏幕图资源 → `/api/v1/assets/user/<hash>`；非法 assetId 返回空串。
 *
 * 兼容两种历史形状：早期落库是裸字符串 `"user:<32hex>"`，编辑器写的是 `{ assetId }`。
 * 只读 `.assetId` 会让从旧备份恢复的电脑开机图不显示。
 */
function computerScreenImage(device: any) {
  const raw = device?.screenImage
  const assetId = typeof raw === 'string' ? raw : raw?.assetId
  return typeof assetId == 'string' && /^user:[0-9a-f]{32}$/.test(assetId)
    ? '/api/v1/assets/user/' + assetId.slice(5)
    : ''
}

function computerPower(device: any, states: any = {}, requestedOn?: boolean): Omit<ComputerState, 'name' | 'status'> {
  const entityId = device?.powerEntityId || '',
    domain = entityId.split('.')[0],
    rawState = readEntityState(states, entityId),
    entityState = rawState?.newState || rawState || {},
    available =
      !!entityId &&
      entityState.available !== false &&
      typeof entityState.state == 'string' &&
      !['unknown', 'unavailable', ''].includes(entityState.state),
    isOn = available && !OFF_STATES.has(String(entityState.state).toLowerCase()),
    targetOn = typeof requestedOn == 'boolean' ? requestedOn : !isOn,
    supported = domain === 'switch' || domain === 'input_boolean'
  return {
    entityId,
    domain,
    on: isOn,
    available,
    supported,
    service: targetOn ? 'turn_on' : 'turn_off',
    reason: available ? (supported ? '' : '此实体不支持开关机') : '电源状态不可用',
    command: {
      entityId,
      domain,
      service: targetOn ? 'turn_on' : 'turn_off',
      data: {},
      deviceKind: 'computer',
    },
  }
}

/** 电源指令等待 HA 回执的上限；超时给出「设备未响应」。 */
const POWER_RESPONSE_TIMEOUT_MS = 14_000

type PrimarySwitchCandidate = { entityId: string; kind: 'card' | 'main' }
type GenericVisualInference = {
  hasOperableControl: boolean
  hasSignal: boolean
  available: boolean
  on: boolean
  running: boolean
  level: number | null
  primarySwitch: PrimarySwitchCandidate | null
}
type GenericEntityRecord = {
  raw: any
  state: any
  attributes: Record<string, any>
  value: string
}
const OPERABLE_EXTRA_TYPES = new Set(['switch', 'select', 'number'])
/** 附加功能开关（加热 / 冲洗 / 防冻 / 照明等）：全关不等于设备主电源关闭。 */
const AUXILIARY_SWITCH_PATTERN =
  /(?:^|[^a-z])(?:heat|wash|rinse|drain|cool|germicidal|steril|antifreeze|quickfree|intelligence|gesture|lighting|smartvent|ventilation|sleep|screen|uv)/i
const AUXILIARY_SWITCH_LABEL_PATTERN = /防冻|加热|冲洗|排水|制冷|杀菌|消毒|屏幕|感应|速冻|智能|手势|照明|换气|一键排水/i
const SELECT_OFF_VALUES = new Set([
  'off',
  'none',
  'standby',
  'idle',
  'inactive',
  'disabled',
  'false',
  '0',
  'unknown',
  'unavailable',
  '关闭',
  '关',
  '关机',
  '停止',
  '停机',
  '待机',
  '休眠',
  '暂停',
])

function readGenericEntity(states: any, entityId: string): GenericEntityRecord {
  const raw = readEntityState(states, entityId),
    state = raw?.newState || raw || null,
    attributes = state?.attributes && typeof state.attributes === 'object' ? state.attributes : {},
    value = typeof state?.state === 'string' ? state.state : ''
  return { raw, state, attributes, value }
}
function isGenericEntityUnavailable(record: GenericEntityRecord) {
  return (
    !!record.state &&
    (record.state.available === false || record.raw?.available === false || record.value === 'unavailable')
  )
}
function isGenericEntityUsable(record: GenericEntityRecord) {
  if (!record.state || isGenericEntityUnavailable(record)) return false
  const value = record.value.trim().toLowerCase()
  return !!value && value !== 'unknown' && value !== 'unavailable'
}
function operableExtraType(control: any, states: any) {
  const entityId = String(control?.entityId || '')
  if (!entityId) return null
  const types = extraTypes(entityId),
    type = types.includes(control?.type) ? control.type : 'state'
  if (!OPERABLE_EXTRA_TYPES.has(type)) return null
  const record = readGenericEntity(states, entityId)
  if (nativeExtraKind(entityId, record.state) !== null) return null
  return { entityId, type }
}
function pendingEntryActive(entry: ExtraPendingEntry | undefined) {
  return !!entry && (entry.pending || entry.rangePending)
}
function hasPendingExtraSnapshot(snapshot: Record<string, ExtraPendingEntry> | null | undefined) {
  return !!snapshot && Object.keys(snapshot).some((entityId) => pendingEntryActive(snapshot[entityId]))
}
/** 把实体 ID / 标签里的下划线、点号、连字符归一成空格，让 `\bfan\b` 这类词边界能匹配 `fan_speed`/`download_speed`。 */
function normalizeControlLabel(label: string) {
  return label.replace(/[._:/\-]+/g, ' ')
}
function matchesControlPattern(pattern: RegExp, label: string) {
  return pattern.test(label) || pattern.test(normalizeControlLabel(label))
}
function genericControlLabel(control: any, record: any, entityId: string) {
  return [control?.label, control?.name, control?.friendlyName, record?.attributes?.friendly_name, entityId]
    .filter((candidate: any) => typeof candidate === 'string' && candidate.trim() !== '')
    .join(' ')
}
function isPowerNamedControl(control: any, states: any) {
  const entityId = String(control?.entityId || ''),
    record = readGenericEntity(states, entityId),
    label = genericControlLabel(control, record, entityId)
  return (
    /电源|总开关|主开关|开关机|总电源|一键开关/.test(label) ||
    /(?:^|[^a-z])(?:onoff|on_off|power|master|main\s*switch|power\s*switch)/i.test(normalizeControlLabel(label))
  )
}
/** 识别通用设备唯一明确的主开关：单一 switch 卡片 / 电源命名开关 / 主实体本身可开关。 */
export function resolvePrimarySwitch(item: any, states: any): PrimarySwitchCandidate | null {
  if (!item) return null
  const deviceKind = String(item.deviceKind || '')
  // 冰箱由门磁驱动、电脑与游戏机有各自专属电源入口，不参与通用角标点击。
  if (deviceKind === 'fridge' || deviceKind === 'computer' || isGameConsoleKind(deviceKind)) return null
  const controls = Array.isArray(item.extraControls) ? item.extraControls : [],
    switchCards = controls.filter((control: any) => operableExtraType(control, states)?.type === 'switch')
  if (switchCards.length === 1) return { entityId: String(switchCards[0].entityId), kind: 'card' }
  if (switchCards.length > 1) {
    const named = switchCards.filter((control: any) => isPowerNamedControl(control, states))
    return named.length === 1 ? { entityId: String(named[0].entityId), kind: 'card' } : null
  }
  const mainEntityId = String(item.mainEntityId || item.entityId || '')
  if (!mainEntityId) return null
  const mainTypes = extraTypes(mainEntityId)
  if (!mainTypes.includes('switch')) return null
  const record = readGenericEntity(states, mainEntityId)
  if (nativeExtraKind(mainEntityId, record.state) !== null) return null
  return { entityId: mainEntityId, kind: 'main' }
}
function isPrimarySwitchUsable(primary: PrimarySwitchCandidate | null, states: any) {
  if (!primary) return false
  const record = readGenericEntity(states, primary.entityId)
  if (!isGenericEntityUsable(record)) return false
  const value = record.value.trim().toLowerCase()
  if (value !== 'on' && value !== 'off') return false
  // 风扇主实体的开关能力位与后端 `validate_purifier_command` 保持同一口径，避免按钮可点但下发 422。
  if (primary.entityId.startsWith('fan.') && Object.hasOwn(record.attributes, 'supported_features')) {
    const features = featureFlags(record.attributes)
    return !!(features & (value === 'on' ? 16 : 32))
  }
  return true
}
/** 无状态规则时的通用设备状态推断：可操作卡片 + 乐观 pending 共同决定 on/running/level。 */
export function inferGenericVisualState(
  item: any,
  states: any,
  pending: Record<string, ExtraPendingEntry> = {},
): GenericVisualInference {
  const operable = Array.isArray(item?.extraControls)
      ? item.extraControls
          .map((control: any) => {
            const entry = operableExtraType(control, states)
            return entry ? { ...entry, control } : null
          })
          .filter((entry: any): entry is { entityId: string; type: string; control: any } => !!entry)
      : [],
    primarySwitch = resolvePrimarySwitch(item, states),
    mainEntityId = String(item?.mainEntityId || item?.powerEntityId || item?.entityId || '')
  let available = true
  if (mainEntityId && isGenericEntityUnavailable(readGenericEntity(states, mainEntityId))) available = false
  if (primarySwitch && isGenericEntityUnavailable(readGenericEntity(states, primarySwitch.entityId))) available = false
  let hasSignal = false,
    on = false,
    maxLevel: number | null = null
  const readSwitchValue = (entityId: string) => {
    const record = readGenericEntity(states, entityId),
      entry = pending?.[entityId],
      active = pendingEntryActive(entry) ? entry : null,
      expected = active?.pending && (active.expected === 'on' || active.expected === 'off') ? active.expected : '',
      usable = isGenericEntityUsable(record),
      live = usable ? record.value.trim().toLowerCase() : '',
      value = expected || (live === 'on' || live === 'off' ? live : '')
    return { record, usable, value }
  }
  // 主开关 / 命名电源开关决定整机开关；其余同屏开关（照明、智能换气等）视为附加功能。
  if (primarySwitch) {
    const primary = readSwitchValue(primarySwitch.entityId)
    if (primary.value) {
      hasSignal = true
      if (primary.value === 'on') on = true
    }
  }
  const switchEntries = operable.filter((entry: any) => entry.type === 'switch'),
    hasSwitchControls = switchEntries.length > 0,
    onlyAuxiliarySwitches =
      !primarySwitch &&
      hasSwitchControls &&
      switchEntries.every((entry: any) => {
        const record = readGenericEntity(states, entry.entityId),
          label = genericControlLabel(entry.control, record, entry.entityId),
          normalizedLabel = normalizeControlLabel(label)
        return AUXILIARY_SWITCH_LABEL_PATTERN.test(label) || AUXILIARY_SWITCH_PATTERN.test(normalizedLabel)
      })
  for (const { entityId, type } of operable) {
    const record = readGenericEntity(states, entityId),
      entry = pending?.[entityId],
      active = pendingEntryActive(entry) ? entry : null,
      previewValue = !active && entry?.previewValue != null ? haNumber(entry.previewValue) : null,
      usable = isGenericEntityUsable(record)
    if (type === 'switch') {
      if (primarySwitch) continue
      const { value } = readSwitchValue(entityId)
      if (!value) continue
      // 全部是附加功能开关（加热 / 冲洗 / 防冻…）时，全关只代表附加功能没开，整机进入待机呈现。
      if (onlyAuxiliarySwitches && value !== 'on') continue
      hasSignal = true
      if (value === 'on') on = true
    } else if (type === 'select') {
      // 同屏已有开关时，下拉项多是风速/模式/配置，不能把已关机设备误判成运行中（例如油烟机）。
      if (primarySwitch || hasSwitchControls) continue
      const expected = active?.pending && active.expected != null ? String(active.expected) : '',
        value = expected || (usable ? record.value : '')
      if (value) {
        hasSignal = true
        const normalized = value.trim().toLowerCase()
        if (normalized && !SELECT_OFF_VALUES.has(normalized)) on = true
      }
    } else if (type === 'number') {
      const min = haNumber(record.attributes?.min) ?? 0,
        configuredMax = haNumber(record.attributes?.max),
        expectedValue =
          active?.pending && active.expected != null
            ? haNumber(active.expected)
            : active?.rangePending && active.rangeExpected != null
              ? haNumber(active.rangeExpected?.value ?? active.rangeExpected)
              : null,
        numeric = expectedValue ?? previewValue ?? (usable ? haNumber(record.value) : null)
      if (numeric !== null) {
        const max = configuredMax === null || configuredMax <= min ? Math.max(min + 1, numeric) : configuredMax,
          normalized = Math.max(0, Math.min(1, (numeric - min) / (max - min)))
        maxLevel = maxLevel === null ? normalized : Math.max(maxLevel, normalized)
        if (!primarySwitch && !hasSwitchControls) {
          hasSignal = true
          if (numeric > min) on = true
        }
      }
    }
  }
  return {
    hasOperableControl: operable.length > 0 || !!primarySwitch,
    hasSignal,
    available,
    on,
    running: on,
    level: maxLevel,
    primarySwitch,
  }
}
const BINARY_ON_VALUES = new Set([
  'on',
  'open',
  'opened',
  'opening',
  'true',
  '1',
  'yes',
  'active',
  'running',
  '开',
  '打开',
  '出水',
  '运行',
])
/** 出水 / 水流类 binary_sensor：驱动管线机水流、净水机运行脉动。 */
const WATER_FLOW_PATTERN =
  /(?:^|[^a-z])(?:out_?water|outwater|water_?flow|flowing|flow_?status|dispensing|faucet|standby_?status)(?:[^a-z]|$)|出水|龙头出水|取水|放水|水流/i
function resolveWaterFlowActivity(item: any, states: any): boolean | null {
  const controls = Array.isArray(item?.extraControls) ? item.extraControls : []
  let found = false
  for (const control of controls) {
    const entityId = String(control?.entityId || '')
    if (!entityId.startsWith('binary_sensor.')) continue
    const record = readGenericEntity(states, entityId)
    if (!isGenericEntityUsable(record)) continue
    const label = genericControlLabel(control, record, entityId)
    if (
      !WATER_FLOW_PATTERN.test(entityId) &&
      !WATER_FLOW_PATTERN.test(label) &&
      !WATER_FLOW_PATTERN.test(normalizeControlLabel(label))
    )
      continue
    found = true
    if (BINARY_ON_VALUES.has(record.value.trim().toLowerCase())) return true
  }
  return found ? false : null
}
const PRINTER_ACTIVITY_PATTERN =
  /(?:^|[^a-z])(?:printing|working|processing|busy)(?:[^a-z]|$)|打印中|正在打印|工作中|运行中|预热中|warming/i
const PRINTER_ERROR_PATTERN =
  /(?:^|[^a-z])(?:error|jam|jammed|offline|no_?paper|paper_?jam|out_?of_?paper|fault)(?:[^a-z]|$)|卡纸|缺纸|无纸|故障|错误|离线|异常|缺墨/i
function resolvePrinterTextActivity(item: any, states: any): 'running' | 'warning' | null {
  const controls = Array.isArray(item?.extraControls) ? item.extraControls : []
  let hasError = false
  for (const control of controls) {
    const entityId = String(control?.entityId || '')
    if (!/^(?:sensor|binary_sensor)\./.test(entityId)) continue
    const record = readGenericEntity(states, entityId)
    if (!isGenericEntityUsable(record)) continue
    const value = record.value.trim()
    const label = genericControlLabel(control, record, entityId)
    if (!/status|状态|打印|printer|rmy|paper/i.test(label) && !/status|打印|printer|rmy/i.test(entityId)) continue
    if (PRINTER_ERROR_PATTERN.test(value)) hasError = true
    else if (PRINTER_ACTIVITY_PATTERN.test(value)) return 'running'
  }
  return hasError ? 'warning' : null
}
type DeviceTelemetryVisual = {
  level: number | null
  progress: number | null
  temperature: number | null
  intensity: number | null
}
const clampUnitNumber = (value: number) => Math.max(0, Math.min(1, value))
const SPEED_CONTROL_PATTERN =
  /(风速|风量|档位|挡位|风档|速度|转速|强度|输出|功率|火力|吸力|雾量|亮度|音量|\bfan\b|\bspeed\b|\blevel\b|\bintensity\b|\bvolume\b|\bbrightness\b|\bmist\b|\bpower\b|\brate\b|percentage|percent|百分比)/i
const TEMPERATURE_CONTROL_PATTERN = /(温度|temperature|temp|水温|setpoint)/i
const HUMIDITY_CONTROL_PATTERN = /(湿度|humid)/i
const PROGRESS_CONTROL_PATTERN = /(进度|progress|完成度|水位|water\s*level|fill\s*level|fill_level|position|位置|开度)/i
const LOAD_CONTROL_PATTERN = /(cpu|负载|使用率|利用率|\bload\b|utilization|usage|吞吐|traffic)/i
const TEMPERATURE_LEVEL_KINDS = new Set([
  'electric-kettle',
  'health-kettle',
  'rice-cooker',
  'pressure-cooker',
  'steam-oven',
  'air-fryer',
  'bread-maker',
  'coffee-machine',
  'tea-bar-machine',
  'water-dispenser',
  'pet-dryer',
  'heater',
])
const PROGRESS_LEVEL_KINDS = new Set(['washer', 'dryer', 'dishwasher', 'disinfection-cabinet', 'printer', 'printer-3d'])
const POWER_LEVEL_KINDS = new Set(['socket', 'electric-meter'])
const NETWORK_LEVEL_KINDS = new Set(['router', 'network-cabinet', 'desktop', 'laptop'])
function telemetryNormalizedLevel(value: number, entry: any) {
  const attributes = entry?.attributes || {},
    min = haNumber(attributes.min),
    max = haNumber(attributes.max),
    unit = String(attributes.unit_of_measurement || ''),
    unitNormalized = unit.toLowerCase().replace(/[\s_]+/g, '')
  if (min !== null && max !== null && max > min) return clampUnitNumber((value - min) / (max - min))
  if (/%|percent|百分比/i.test(unit)) return clampUnitNumber(value / 100)
  // 网络速率（路由器 / NAS 吞吐）：KB/s、MB/s、GB/s、bps 统一换算后按对数刻度驱动速率动画。
  if (/(?:^|[^a-z])(?:b|kb|mb|gb)\/(?:s|sec|second)|(?:^|[^a-z])(?:bps|kbps|mbps|gbps)$/.test(unitNormalized)) {
    const kbPerSecond = /gb/.test(unitNormalized)
      ? value * 1024 * 1024
      : /mb/.test(unitNormalized)
        ? value * 1024
        : /(?:^|[^a-z])(?:b\/(?:s|sec)|bps$)/.test(unitNormalized)
          ? value / 1024
          : value
    return clampUnitNumber(Math.log10(1 + Math.max(0, kbPerSecond)) / 5)
  }
  // 转速 / 风量：rpm、r/min、m³/h 等常见物理量按典型量程归一化。
  if (/rpm|r\/min|转\/?分/.test(unitNormalized)) return clampUnitNumber(value / 2000)
  if (/m³\/h|m3\/h|m3h|立方米每小时/.test(unitNormalized)) return clampUnitNumber(value / 1000)
  if (/m³\/min|m3\/min|cfm/.test(unitNormalized)) return clampUnitNumber(value / 800)
  if (value >= 0 && value <= 1) return clampUnitNumber(value)
  if (value > 1 && value <= 10) return clampUnitNumber(value / 10)
  if (value > 10 && value <= 100) return clampUnitNumber(value / 100)
  return null
}
/** 存储/开机预设风速一类的配置项，不能当作当前实时风速。 */
const STORED_SPEED_SETTING_PATTERN =
  /存储|记忆|自学习|开机风速|启动风速|模式设定|预设风速|stored|memory|autolearn|startup|bootwindspeed|setboot/i
function telemetrySelectSpeedLevel(rawValue: string, attributes: any) {
  const value = String(rawValue || '').trim(),
    lowered = value.toLowerCase()
  if (!lowered) return null
  const options = Array.isArray(attributes?.options)
    ? attributes.options.filter((option: any) => typeof option === 'string')
    : []
  if (options.length > 1) {
    const index = options.findIndex((option: string) => option.trim().toLowerCase() === lowered)
    if (index >= 0) return clampUnitNumber(Math.max(0.15, index / (options.length - 1)))
  }
  if (/最大|强劲|高速|强档|强风|强力|最高|max|high|turbo|strong/i.test(value)) return 1
  if (/中档|中风|中速|标准|普通|mid|medium|normal|standard/i.test(value)) return 0.62
  if (/低档|低速|低风|弱|静音|最小|low|quiet|silent|eco|min/i.test(value)) return 0.3
  return null
}
/** 汇总设备实体、附加控制与拖拽预览中的连续遥测，驱动图标转速/光晕/进度随状态实时变化。 */
function resolveDeviceTelemetry(
  item: any,
  states: any,
  pending: Record<string, ExtraPendingEntry> = {},
  visualKind = '',
  inferenceLevel: number | null = null,
): DeviceTelemetryVisual {
  if (!item) return { level: null, progress: null, temperature: null, intensity: null }
  const entityIds = new Set<string>(),
    controlMeta = new Map<string, string>()
  for (const key of [
    'mainEntityId',
    'powerEntityId',
    'entityId',
    'animationEntityId',
    'batteryEntityId',
    'chargingEntityId',
  ]) {
    const id = typeof item?.[key] === 'string' ? item[key].trim() : ''
    if (id) entityIds.add(id)
  }
  const controls = Array.isArray(item.extraControls) ? item.extraControls : []
  for (const control of controls) {
    const entityId = typeof control?.entityId === 'string' ? control.entityId.trim() : ''
    if (!entityId) continue
    entityIds.add(entityId)
    const label = [control.label, control.name, control.friendlyName]
      .filter((candidate: any) => typeof candidate === 'string' && candidate.trim() !== '')
      .join(' ')
      .trim()
    if (label) controlMeta.set(entityId, label)
  }
  const entries = [...entityIds].map((entityId) => {
    const record = readGenericEntity(states, entityId),
      entry = pending?.[entityId],
      active = pendingEntryActive(entry),
      usable = isGenericEntityUsable(record)
    let pendingNumeric: number | null = null
    if (active) {
      const rawValue =
        entry?.pending && entry.expected != null
          ? entry.expected
          : entry?.rangePending && entry.rangeExpected != null
            ? (entry.rangeExpected.value ?? entry.rangeExpected)
            : null
      pendingNumeric = haNumber(rawValue)
    }
    const previewNumeric = !active && entry?.previewValue != null ? haNumber(entry.previewValue) : null,
      liveNumeric = usable ? haNumber(record.value) : null,
      effectiveNumeric = pendingNumeric ?? previewNumeric ?? liveNumeric,
      pendingText = active && typeof entry?.expected === 'string' ? entry.expected : '',
      effectiveText = active ? pendingText || record.value : usable ? record.value : '',
      label = [controlMeta.get(entityId), record.attributes?.friendly_name, entityId]
        .filter((candidate: any) => typeof candidate === 'string' && candidate.trim() !== '')
        .join(' ')
        .trim()
    return {
      entityId,
      record,
      attributes: record.attributes || {},
      usable,
      active,
      previewNumeric,
      liveNumeric,
      effectiveNumeric,
      effectiveText,
      label,
    }
  })
  const readableEntries = entries.filter((entry) => entry.usable),
    attrNumberFrom = (keys: string[]) => {
      for (const key of keys) {
        for (const entry of readableEntries) {
          const numeric = haNumber(entry.attributes?.[key])
          if (numeric !== null) return numeric
        }
      }
      return null
    }
  // 风速 / 档位：实体 percentage 属性（叠加在途/预览值）+ 可操作数值卡片 + 档位下拉选项。
  let attrSpeedLevel: number | null = null
  for (const entry of readableEntries) {
    const percentage = haNumber(entry.attributes?.percentage) ?? haNumber(entry.attributes?.fan_speed_percentage)
    if (percentage === null) continue
    const hasDraft = entry.active || entry.previewNumeric !== null
    if (entry.entityId.startsWith('fan.') && !hasDraft && entry.record.value.trim().toLowerCase() === 'off') continue
    const livePercentage = entry.entityId.startsWith('fan.') || entry.entityId.startsWith('number.') || hasDraft
    const effectivePercentage = livePercentage && entry.effectiveNumeric !== null ? entry.effectiveNumeric : percentage
    attrSpeedLevel = clampUnitNumber(effectivePercentage / 100)
    break
  }
  if (attrSpeedLevel === null) {
    const fanSpeed = attrNumberFrom(['fan_speed'])
    if (fanSpeed !== null) attrSpeedLevel = clampUnitNumber(fanSpeed > 1 ? fanSpeed / 100 : fanSpeed)
  }
  let controlSpeedLevel: number | null = null
  for (const entry of entries) {
    if (!matchesControlPattern(SPEED_CONTROL_PATTERN, entry.label)) continue
    if (matchesControlPattern(STORED_SPEED_SETTING_PATTERN, entry.label)) continue
    if (entry.effectiveNumeric !== null) {
      const normalized = telemetryNormalizedLevel(entry.effectiveNumeric, entry)
      if (normalized !== null) controlSpeedLevel = Math.max(controlSpeedLevel ?? 0, Math.max(0.15, normalized))
    } else if (entry.effectiveText) {
      const selectLevel = telemetrySelectSpeedLevel(entry.effectiveText, entry.attributes)
      if (selectLevel !== null) controlSpeedLevel = Math.max(controlSpeedLevel ?? 0, selectLevel)
    }
  }
  const speedLevel = attrSpeedLevel ?? controlSpeedLevel
  // 温度 / 湿度：同时读取当前读数与目标值，推算需求强度。
  let currentTemperature = attrNumberFrom([
    'current_temperature',
    'indoor_temperature',
    'water_temperature',
    'current_temp',
    'temperature_current',
  ])
  let targetTemperature = attrNumberFrom([
    'target_temperature',
    'set_temperature',
    'target_temp',
    'temperature_setpoint',
    'setting_temperature',
  ])
  let currentHumidity = attrNumberFrom(['current_humidity', 'relative_humidity']),
    targetHumidity = attrNumberFrom(['target_humidity', 'humidity_target', 'target_humidity_level'])
  const mainEntityId = String(item.mainEntityId || item.entityId || '')
  for (const entry of readableEntries) {
    const domain = entry.entityId.split('.')[0],
      deviceClass = String(entry.attributes.device_class || '').toLowerCase(),
      unit = String(entry.attributes.unit_of_measurement || '')
    if (currentTemperature === null && entry.liveNumeric !== null) {
      const isTargetLabeled = /target|目标|设定|setpoint/i.test(entry.label)
      if (
        !isTargetLabeled &&
        (deviceClass === 'temperature' || /°c|°f|℃/i.test(unit)) &&
        !domain.startsWith('number') &&
        !domain.startsWith('input_number')
      )
        currentTemperature = entry.liveNumeric
      else if (
        currentTemperature === null &&
        domain === 'sensor' &&
        !isTargetLabeled &&
        haNumber(entry.attributes.temperature) !== null
      )
        currentTemperature = haNumber(entry.attributes.temperature)
    }
    if (
      targetTemperature === null &&
      entry.effectiveNumeric !== null &&
      matchesControlPattern(TEMPERATURE_CONTROL_PATTERN, entry.label)
    ) {
      if (
        domain === 'number' ||
        domain === 'input_number' ||
        matchesControlPattern(/target|目标|设定|setpoint/i, entry.label)
      )
        targetTemperature = entry.effectiveNumeric
    }
    if (currentHumidity === null && entry.liveNumeric !== null) {
      if (
        deviceClass === 'humidity' ||
        (unit === '%' && domain === 'sensor' && matchesControlPattern(HUMIDITY_CONTROL_PATTERN, entry.label))
      )
        currentHumidity = entry.liveNumeric
    }
    if (
      targetHumidity === null &&
      entry.effectiveNumeric !== null &&
      matchesControlPattern(HUMIDITY_CONTROL_PATTERN, entry.label)
    ) {
      if (domain === 'number' || domain === 'input_number' || /target|目标|设定/i.test(entry.label))
        targetHumidity = entry.effectiveNumeric
    }
  }
  if (targetHumidity === null && /^(?:humidifier|dehumidifier|climate)\./.test(mainEntityId)) {
    for (const entry of readableEntries)
      if (entry.entityId === mainEntityId) {
        const humidityTarget = haNumber(entry.attributes.humidity)
        if (humidityTarget !== null) targetHumidity = humidityTarget
        break
      }
  }
  // 进度 / 位置 / 阀门开度 / 剩余时间。
  let progress: number | null = null
  const positionValue = attrNumberFrom([
    'current_position',
    'position',
    'valve_position',
    'open_position',
    'cover_position',
  ])
  if (positionValue !== null)
    progress = positionValue > 1 ? clampUnitNumber(positionValue / 100) : clampUnitNumber(positionValue)
  if (progress === null) {
    const progressAttr = attrNumberFrom([
      'progress',
      'percent_complete',
      'completion',
      'task_progress',
      'progress_percent',
    ])
    if (progressAttr !== null)
      progress = progressAttr > 1 ? clampUnitNumber(progressAttr / 100) : clampUnitNumber(progressAttr)
  }
  if (progress === null) {
    const remaining = attrNumberFrom([
        'remaining_time',
        'time_remaining',
        'remaining',
        'remaining_minutes',
        'remaining_seconds',
      ]),
      duration = attrNumberFrom([
        'duration',
        'total_time',
        'complete_cycle_duration',
        'cycle_duration',
        'program_time',
        'runtime',
        'total_duration',
      ]),
      elapsed = attrNumberFrom(['elapsed_time', 'elapsed'])
    if (remaining !== null && duration !== null && duration > 0) progress = clampUnitNumber(1 - remaining / duration)
    else if (elapsed !== null && duration !== null && duration > 0) progress = clampUnitNumber(elapsed / duration)
  }
  if (progress === null) {
    for (const entry of entries) {
      if (!matchesControlPattern(PROGRESS_CONTROL_PATTERN, entry.label) || entry.effectiveNumeric === null) continue
      const normalized = telemetryNormalizedLevel(entry.effectiveNumeric, entry)
      if (normalized !== null) {
        progress = normalized
        break
      }
    }
  }
  // 实时功率 / 负载。
  let powerWatts: number | null = null
  for (const entry of readableEntries) {
    const attributes = entry.attributes
    for (const key of ['power', 'current_power', 'load_power', 'real_power', 'active_power', 'wattage']) {
      const rawWatts = haNumber(attributes[key])
      if (rawWatts === null) continue
      const unit = String(attributes.unit_of_measurement || attributes.power_unit || 'W').toLowerCase()
      powerWatts = rawWatts * (unit === 'kw' ? 1000 : unit === 'mw' ? 1e6 : 1)
      break
    }
    if (powerWatts !== null) break
    const unit = String(attributes.unit_of_measurement || '').toLowerCase()
    if (entry.effectiveNumeric !== null && (unit === 'w' || unit === 'kw' || unit === 'mw')) {
      powerWatts = entry.effectiveNumeric * (unit === 'kw' ? 1000 : unit === 'mw' ? 1e6 : 1)
      break
    }
  }
  let load: number | null = null
  for (const entry of readableEntries) {
    if (!matchesControlPattern(LOAD_CONTROL_PATTERN, entry.label) || entry.liveNumeric === null) continue
    const normalized = telemetryNormalizedLevel(entry.liveNumeric, entry)
    if (normalized !== null) {
      load = normalized
      break
    }
  }
  const temperatureLevel =
      targetTemperature !== null
        ? (() => {
            const ratio = clampUnitNumber((targetTemperature - 30) / 70),
              demand =
                currentTemperature !== null ? clampUnitNumber((targetTemperature - currentTemperature) / 25) : null
            return clampUnitNumber(Math.max(0.3, 0.35 + ratio * 0.4 + (demand ?? 0) * 0.3))
          })()
        : currentTemperature !== null
          ? clampUnitNumber(0.3 + clampUnitNumber((currentTemperature - 25) / 75) * 0.7)
          : null,
    humidityLevel =
      targetHumidity !== null && currentHumidity !== null
        ? (() => {
            const isDehumidifier = visualKind === 'dehumidifier',
              delta = isDehumidifier ? currentHumidity - targetHumidity : targetHumidity - currentHumidity
            return clampUnitNumber(0.3 + clampUnitNumber(delta / 25) * 0.7)
          })()
        : currentHumidity !== null
          ? clampUnitNumber(
              0.3 +
                (visualKind === 'dehumidifier'
                  ? clampUnitNumber((currentHumidity - 35) / 50)
                  : clampUnitNumber(currentHumidity / 100)) *
                  0.7,
            )
          : targetHumidity !== null
            ? clampUnitNumber(0.3 + clampUnitNumber(targetHumidity / 100) * 0.7)
            : null,
    progressLevel = progress !== null ? clampUnitNumber(0.35 + progress * 0.6) : null,
    powerLevel = powerWatts !== null ? clampUnitNumber(0.18 + Math.min(1, Math.abs(powerWatts) / 2500) * 0.82) : null,
    kind = String(visualKind || '')
  let resolvedLevel: number | null = null
  if (kind === 'range-hood') resolvedLevel = speedLevel
  else if (kind === 'humidifier' || kind === 'dehumidifier' || kind === 'aroma-diffuser')
    resolvedLevel = speedLevel ?? humidityLevel
  else if (kind === 'electric-valve') resolvedLevel = progress !== null ? Math.max(0.15, progress) : speedLevel
  else if (TEMPERATURE_LEVEL_KINDS.has(kind)) resolvedLevel = speedLevel ?? temperatureLevel ?? progressLevel
  else if (PROGRESS_LEVEL_KINDS.has(kind)) resolvedLevel = progress !== null ? progressLevel : speedLevel
  else if (POWER_LEVEL_KINDS.has(kind)) resolvedLevel = powerLevel ?? speedLevel
  else if (NETWORK_LEVEL_KINDS.has(kind)) resolvedLevel = speedLevel ?? load ?? progressLevel
  else resolvedLevel = speedLevel ?? progressLevel ?? load
  if (resolvedLevel === null && inferenceLevel !== null) resolvedLevel = clampUnitNumber(inferenceLevel)
  return {
    level: resolvedLevel,
    progress,
    temperature: targetTemperature ?? currentTemperature,
    intensity: resolvedLevel !== null ? clampUnitNumber(0.55 + resolvedLevel * 0.45) : null,
  }
}
export function createDevicePanel({
  onControl: onControl,
  onLayout: onLayout = () => {},
  onRemove: onRemove = undefined,
}: any) {
  const rootElement = document.createElement('div')
  rootElement.className = 'i3d-climate-panel i3d-nas-panel i3d-device-panel'
  rootElement.hidden = true
  const titleElement = document.createElement('h3'),
    statusElement = document.createElement('p'),
    extraGridElement = document.createElement('div'),
    hintElement = document.createElement('p'),
    badgeElement = document.createElement('p'),
    powerButton = document.createElement('button')
  extraGridElement.className = 'i3d-climate-groups i3d-extra-grid'
  hintElement.textContent = '请在设备配置中选择弹窗内容。'
  powerButton.className = 'i3d-device-power'
  powerButton.type = 'button'
  powerButton.hidden = true
  let powerSignature = '',
    isDisposed = false,
    isUpdatingPanel = false,
    lastItem: any = null,
    lastDeviceStatus: any = null,
    pendingExtrasSnapshot: Record<string, ExtraPendingEntry> = {},
    activePrimarySwitch: PrimarySwitchCandidate | null = null,
    powerGeneration = 0
  const extraPressPending = new Map<string, any>(),
    pendingPower = new Map<string, any>(),
    manualSwitchPending = new Map<string, { expected: 'on' | 'off'; timer: any }>(),
    isSharedSwitch = (entityId: any) =>
      lastItem?.item?.deviceKind === 'computer' && entityId === lastItem.item.powerEntityId
  const extraErrorElement = document.createElement('p')
  extraErrorElement.className = 'i3d-extra-error'
  extraErrorElement.setAttribute('role', 'status')
  const headingElement = domElement(document, 'div', 'i3d-climate-heading i3d-nas-heading i3d-popup-heading')
  const headingTextElement = document.createElement('div')
  const deviceVisual = createStageDeviceVisual({
    kind: 'generic',
    onActivate: () => {
      void activatePrimarySwitch()
    },
  })
  headingTextElement.className = 'i3d-climate-heading-text i3d-popup-heading-text'
  badgeElement.hidden = true
  headingTextElement.append(titleElement, statusElement)
  headingElement.append(headingTextElement, badgeElement, powerButton, deviceVisual.root)
  // 游戏机主屏：封面 / 账号 / 唤醒休眠 / 选源，只有主机类设备才显示。
  const gameMainElement = document.createElement('div')
  gameMainElement.className = 'i3d-game-main'
  gameMainElement.hidden = true
  const bodyElement = document.createElement('div')
  bodyElement.className = 'i3d-popup-body'
  bodyElement.append(gameMainElement, extraGridElement, hintElement)
  rootElement.append(headingElement, bodyElement)
  // 电源键失败/超时提示统一走弹窗反馈聚合区（`device-panel.js`）。
  const feedbackSlot = createPopupFeedback({ element: rootElement }),
    releaseExtraError = feedbackSlot.attach(extraErrorElement, {
      source: 'power',
      label: () => titleElement.textContent || '',
    })
  let gameConsoleMain: any = null
  const purifierExtras = createPurifierExtras({
    element: extraGridElement,
    feedbackSlot,
    onLayout: onLayout,
    onRemove: onRemove,
    sharedSwitch: (entityId: any) => isSharedSwitch(entityId),
    actionBusy: (controlEvent: any) =>
      extraPressPending.has(String(controlEvent?.entityId || '')) ||
      pendingPower.has(String(controlEvent?.entityId || '')) ||
      manualSwitchPending.has(String(controlEvent?.entityId || '')),
    onControl: handleExtraControl,
    onPendingChange(snapshot: Record<string, ExtraPendingEntry>) {
      pendingExtrasSnapshot = snapshot || {}
      if (isDisposed || isUpdatingPanel || !lastDeviceStatus) return
      syncDeviceVisual()
    },
  })
  async function handleExtraControl(controlEvent: any) {
    const wrappedControl = {
      ...controlEvent,
      deviceKind: 'device-extra',
    }
    if (isSharedSwitch(controlEvent?.entityId)) return sendPowerCommand(wrappedControl)
    if (
      !(controlEvent?.domain === 'scene' && controlEvent?.service === 'turn_on') &&
      controlEvent?.service !== 'press'
    ) {
      const result = await onControl(wrappedControl)
      if (!isDisposed) refreshDeviceVisualBusy()
      return result
    }
    const entityId = String(controlEvent.entityId),
      pendingToken = {}
    if (extraPressPending.has(entityId)) return
    extraPressPending.set(entityId, pendingToken)
    try {
      return await onControl(wrappedControl)
    } finally {
      if (extraPressPending.get(entityId) === pendingToken) {
        extraPressPending.delete(entityId)
        if (!isDisposed) {
          purifierExtras.refreshActions()
          refreshDeviceVisualBusy()
        }
      }
    }
  }
  function mergedPendingSnapshot() {
    const snapshot: Record<string, ExtraPendingEntry> = { ...pendingExtrasSnapshot }
    for (const [entityId, entry] of manualSwitchPending) {
      snapshot[entityId] = {
        entityId,
        type: 'switch',
        pending: true,
        expected: entry.expected,
        rangePending: false,
        rangeExpected: null,
      }
    }
    return snapshot
  }
  function clearManualSwitchEntry(entityId: string, entry?: any) {
    const current = manualSwitchPending.get(entityId)
    if (!current || (entry && current !== entry)) return
    clearTimeout(current.timer)
    manualSwitchPending.delete(entityId)
  }
  function clearManualSwitchPending() {
    for (const [entityId, entry] of [...manualSwitchPending]) clearManualSwitchEntry(entityId, entry)
  }
  function reconcileManualSwitchPending(states: any) {
    for (const [entityId, entry] of [...manualSwitchPending]) {
      const record = readGenericEntity(states, entityId)
      if (isGenericEntityUnavailable(record)) clearManualSwitchEntry(entityId, entry)
      else if (isGenericEntityUsable(record) && record.value.trim().toLowerCase() === entry.expected)
        clearManualSwitchEntry(entityId, entry)
    }
  }
  async function activatePrimarySwitch() {
    if (isDisposed || !lastItem || lastItem.editing) return
    const item = lastItem.item || {},
      states = lastItem.states || {},
      primary = activePrimarySwitch || resolvePrimarySwitch(item, states)
    if (!primary) return
    const pendingSnapshot = mergedPendingSnapshot()
    if (
      pendingPower.size > 0 ||
      extraPressPending.size > 0 ||
      hasPendingExtraSnapshot(pendingSnapshot) ||
      gameMainElement.getAttribute('aria-busy') === 'true'
    )
      return
    const inference = inferGenericVisualState(item, states, pendingSnapshot)
    if (!inference.available || !isPrimarySwitchUsable(primary, states)) return
    if (primary.kind === 'card') {
      purifierExtras.triggerControl(primary.entityId)
      return
    }
    if (manualSwitchPending.has(primary.entityId)) return
    const record = readGenericEntity(states, primary.entityId),
      current = record.value.trim().toLowerCase()
    if (current !== 'on' && current !== 'off') return
    const expected = current === 'on' ? 'off' : 'on',
      entry = { expected: expected as 'on' | 'off', timer: null as any }
    manualSwitchPending.set(primary.entityId, entry)
    extraErrorElement.textContent = ''
    extraErrorElement.hidden = true
    purifierExtras.refreshActions()
    syncDeviceVisual()
    try {
      await handleExtraControl({
        entityId: primary.entityId,
        domain: primary.entityId.split('.')[0],
        service: expected === 'on' ? 'turn_on' : 'turn_off',
        data: {},
      })
      if (manualSwitchPending.get(primary.entityId) !== entry || isDisposed) return
      entry.timer = setTimeout(() => {
        if (manualSwitchPending.get(primary.entityId) !== entry || isDisposed) return
        manualSwitchPending.delete(primary.entityId)
        extraErrorElement.textContent = '设备未响应，请重试'
        extraErrorElement.hidden = false
        purifierExtras.refreshActions()
        syncDeviceVisual()
      }, POWER_RESPONSE_TIMEOUT_MS)
      entry.timer?.unref?.()
    } catch (error: any) {
      if (manualSwitchPending.get(primary.entityId) !== entry || isDisposed) return
      clearTimeout(entry.timer)
      manualSwitchPending.delete(primary.entityId)
      extraErrorElement.textContent = error?.message || '操作失败'
      extraErrorElement.hidden = false
      purifierExtras.refreshActions()
      syncDeviceVisual()
    }
  }
  function syncDeviceVisual() {
    if (isDisposed || !lastItem) return
    reconcileManualSwitchPending(lastItem.states)
    const item = lastItem.item || {},
      states = lastItem.states || {},
      status = lastDeviceStatus || deviceStatus(item, states),
      pendingSnapshot = mergedPendingSnapshot(),
      deviceKind = String(item.deviceKind || ''),
      isFridge = item.deviceKind === 'fridge',
      isGameConsole = isGameConsoleKind(item.deviceKind),
      modelVisualKind = isFridge ? null : resolveModelVisualKind(item),
      fridgeOpenings = isFridge ? resolveFridgeOpenings(item, states) : null,
      fridgeOpening =
        !!fridgeOpenings &&
        !!(fridgeOpenings.left || fridgeOpenings.right || fridgeOpenings.top || fridgeOpenings.bottom),
      // 独立动效绑定（油烟机吸风 / 加湿器与香氛机喷雾 / 光伏发电 / 车辆充电 / 电脑电源 / 游戏机主实体）：
      // 这些类型的弹窗图标不能只看状态灯规则（它们要么没有状态灯规则，要么另有专属联动实体），
      // 需要跟 3D 场景与设备真实运行态共用同一份判定。
      rangehoodLink = item.deviceKind === 'rangehood' ? rangehoodState(item, states) : null,
      mistLink =
        item.deviceKind === 'humidifier' || item.deviceKind === 'aroma-diffuser' ? deviceMistState(item, states) : null,
      solarLink = item.deviceKind === 'solar-panel' ? solarOutput(item, states) : null,
      vehicleLink = item.deviceKind === 'smallcar' ? carState(item, states) : null,
      computerLink = item.deviceKind === 'computer' ? computerPower(item, states) : null,
      consoleVisualLink = isGameConsole ? gameConsoleState(item, states) : null,
      textActivity =
        deviceKind === 'printer' || deviceKind === 'printer-3d' ? resolvePrinterTextActivity(item, states) : null,
      waterFlowActivity =
        deviceKind === 'water-dispenser' || deviceKind === 'pipelinewaterpurifier' || deviceKind === 'water-purifier'
          ? resolveWaterFlowActivity(item, states)
          : null,
      linkedAnimationAvailable = !!(
        rangehoodLink?.available ||
        mistLink?.available ||
        solarLink ||
        vehicleLink?.available ||
        computerLink?.available ||
        consoleVisualLink?.available
      ),
      linkedAnimationOn = rangehoodLink?.available
        ? rangehoodLink.on
        : mistLink?.available
          ? mistLink.running
          : solarLink
            ? solarLink.active
            : vehicleLink?.available
              ? vehicleLink.charging === true
              : computerLink?.available
                ? computerLink.on
                : consoleVisualLink?.available
                  ? consoleVisualLink.on
                  : false,
      linkedAnimationRunning = rangehoodLink?.available
        ? rangehoodLink.running
        : mistLink?.available
          ? mistLink.running
          : solarLink
            ? solarLink.active
            : vehicleLink?.available
              ? vehicleLink.charging === true
              : computerLink?.available
                ? computerLink.on
                : consoleVisualLink?.available
                  ? consoleVisualLink.mode === 'running'
                  : false,
      inference = isFridge ? null : inferGenericVisualState(item, states, pendingSnapshot),
      resolvedVisualKind = String(isFridge ? 'fridge' : modelVisualKind || item.deviceKind || 'generic'),
      telemetry = resolveDeviceTelemetry(item, states, pendingSnapshot, resolvedVisualKind, inference?.level ?? null)
    const statusAccentToken =
      (
        {
          normal: 'var(--i3d-device-status-normal)',
          warning: 'var(--i3d-device-status-warning)',
          off: 'var(--i3d-device-status-unknown)',
          unknown: 'var(--i3d-device-status-unknown)',
        } as Record<string, string>
      )[String(status.status)] || 'var(--wk-vis-device-accent, #c9a26d)'
    let visualAccent = statusAccentToken,
      visualIntensity =
        status.status === 'normal' ? 1 : status.status === 'warning' ? 0.95 : status.status === 'off' ? 0 : 0.35,
      visualLevel =
        status.status === 'normal' ? 0.72 : status.status === 'warning' ? 0.85 : status.status === 'off' ? 0 : 0.2
    if (item.deviceKind === 'smallcar') {
      const vehicleState = carState(item, states)
      visualIntensity = !vehicleState.available
        ? 0.15
        : vehicleState.charging
          ? 1
          : (vehicleState.battery ?? 100) <= 20
            ? 0.95
            : 0.7
      visualLevel = vehicleState.battery !== null ? Math.max(0, Math.min(1, vehicleState.battery / 100)) : visualLevel
      visualAccent = !vehicleState.available
        ? 'var(--i3d-device-status-unknown)'
        : vehicleState.charging || (vehicleState.battery ?? 100) > 40
          ? 'var(--i3d-device-status-normal)'
          : (vehicleState.battery ?? 100) > 20
            ? 'var(--i3d-device-status-warning)'
            : 'var(--i3d-value-danger)'
    } else if (isGameConsole) {
      const consoleView = gameConsoleState(item, states)
      visualIntensity = !consoleView.available
        ? 0.15
        : consoleView.mode === 'running'
          ? 1
          : consoleView.mode === 'online'
            ? 0.6
            : 0.2
      visualLevel = consoleView.mode === 'running' ? 1 : consoleView.mode === 'online' ? 0.55 : 0.15
      visualAccent =
        (
          {
            running: 'var(--i3d-device-status-normal)',
            online: 'var(--i3d-value-info)',
            offline: 'var(--i3d-device-status-unknown)',
            unknown: 'var(--i3d-device-status-unknown)',
          } as Record<string, string>
        )[String(consoleView.mode)] || visualAccent
    } else if (isFridge) {
      visualIntensity = fridgeOpening ? 1 : 0.55
      visualLevel = fridgeOpening ? 1 : 0.35
      fridgeOpening && status.status !== 'warning' && (visualAccent = 'var(--i3d-device-fridge-light, #bfe9ff)')
    }
    const isModelVisual = !isFridge && !!modelVisualKind
    let visualOn = linkedAnimationAvailable ? linkedAnimationOn : status.status === 'normal',
      visualRunning = linkedAnimationAvailable
        ? linkedAnimationRunning
        : status.status === 'normal' || status.status === 'warning',
      visualAmbient = isModelVisual && status.status === 'none' && !linkedAnimationAvailable,
      visualAvailable = linkedAnimationAvailable || status.status !== 'unknown',
      visualStatus = linkedAnimationAvailable
        ? status.status === 'warning'
          ? 'warning'
          : linkedAnimationOn
            ? 'normal'
            : 'off'
        : status.status || 'unknown'
    if (inference && !linkedAnimationAvailable) {
      if (!inference.available) {
        visualAvailable = false
        visualOn = false
        visualRunning = false
        visualAmbient = false
        visualStatus = 'unknown'
        visualAccent = 'var(--i3d-device-status-unknown)'
      } else if (status.status === 'none') {
        if (inference.hasSignal) {
          visualOn = inference.on
          visualRunning = inference.on
          visualAmbient = false
          visualStatus = inference.on ? 'normal' : 'off'
          visualAccent = inference.on ? 'var(--i3d-device-status-normal)' : 'var(--i3d-device-status-unknown)'
          const inferredLevel = telemetry.level ?? inference.level
          visualLevel = inference.on ? (inferredLevel !== null ? inferredLevel : 0.72) : 0
          visualIntensity = inference.on
            ? (telemetry.intensity ?? (inferredLevel !== null ? 0.55 + inferredLevel * 0.45 : 1))
            : 0
        } else if (isModelVisual) {
          // 未配置状态规则的设备（如计量表等）：以轻微待机辉光/静态模型呈现，不误报运行中。
          visualIntensity = 0.6
          visualLevel = 0.45
        }
      } else if (inference.level !== null) {
        visualLevel = inference.level
      }
    }
    // 打印机等以文本状态传感器表示「打印中 / 卡纸」的设备：无开关规则时也能实时响应。
    if (textActivity && status.status === 'none' && !linkedAnimationAvailable) {
      if (textActivity === 'warning') {
        visualOn = false
        visualRunning = true
        visualAmbient = false
        visualStatus = 'warning'
        visualAccent = 'var(--i3d-device-status-warning)'
        visualLevel = 0.85
        visualIntensity = 0.95
      } else {
        visualOn = true
        visualRunning = true
        visualAmbient = false
        visualStatus = 'normal'
        visualAccent = 'var(--i3d-device-status-normal)'
        const activityLevel = telemetry.level ?? 0.72
        visualLevel = activityLevel
        visualIntensity = telemetry.intensity ?? 0.55 + activityLevel * 0.45
      }
    }
    // 净水机龙头出水时进入运行脉动；无出水/无附加开关动作时保持待机呼吸，不再误显示为关闭。
    if (
      waterFlowActivity === true &&
      deviceKind === 'water-purifier' &&
      status.status === 'none' &&
      !linkedAnimationAvailable
    ) {
      visualOn = true
      visualRunning = true
      visualAmbient = false
      visualStatus = 'normal'
      visualAccent = 'var(--i3d-device-status-normal)'
      const flowLevel = telemetry.level ?? 0.72
      visualLevel = flowLevel
      visualIntensity = telemetry.intensity ?? 0.55 + flowLevel * 0.45
    }
    // 车辆与游戏机的强度/档位/强调色已按电量、主机模式单独计算，不能被通用联动块覆盖。
    if (linkedAnimationAvailable && !vehicleLink?.available && !consoleVisualLink?.available) {
      if (status.status !== 'warning') {
        const linkedLevel = telemetry.level !== null ? telemetry.level : linkedAnimationRunning ? 0.72 : 0.2
        visualIntensity = linkedAnimationOn
          ? linkedAnimationRunning
            ? (telemetry.intensity ?? 0.55 + linkedLevel * 0.45)
            : 0.45 + linkedLevel * 0.2
          : 0.3
        visualLevel = linkedAnimationRunning
          ? linkedLevel
          : linkedAnimationOn
            ? Math.min(0.55, Math.max(0.25, linkedLevel))
            : 0.15
        visualAccent = linkedAnimationOn ? 'var(--i3d-device-status-normal)' : 'var(--i3d-device-status-unknown)'
      }
    }
    // 连续遥测实时驱动图标：风速/温度/湿度/进度/负载变化会即时改写转速、光晕与物理形变。
    if (
      visualRunning &&
      visualStatus !== 'warning' &&
      !isFridge &&
      !vehicleLink?.available &&
      !consoleVisualLink?.available
    ) {
      if (telemetry.level !== null) visualLevel = telemetry.level
      if (telemetry.intensity !== null) visualIntensity = telemetry.intensity
    }
    const visualProgress = telemetry.progress ?? (resolvedVisualKind === 'electric-valve' && visualRunning ? 1 : null),
      visualFlow =
        deviceKind === 'water-dispenser' || deviceKind === 'pipelinewaterpurifier'
          ? (waterFlowActivity ?? visualRunning)
          : false
    const editing = !!lastItem.editing,
      primaryCandidate =
        !isFridge && !isGameConsole && item.deviceKind !== 'computer' ? inference?.primarySwitch || null : null,
      primaryUsable = isPrimarySwitchUsable(primaryCandidate, states),
      visualBusy =
        pendingPower.size > 0 ||
        extraPressPending.size > 0 ||
        manualSwitchPending.size > 0 ||
        hasPendingExtraSnapshot(pendingSnapshot) ||
        gameMainElement.getAttribute('aria-busy') === 'true',
      visualInteractive = !!primaryCandidate && primaryUsable && !editing && visualAvailable && !visualBusy
    activePrimarySwitch = visualInteractive ? primaryCandidate : null
    rootElement.setAttribute('aria-busy', String(visualBusy))
    deviceVisual.sync({
      kind: (isFridge ? 'fridge' : modelVisualKind || 'generic') as StageDeviceVisualKind,
      on: visualOn,
      running: visualRunning,
      ambient: visualAmbient,
      available: visualAvailable,
      interactive: visualInteractive,
      disabled: !visualInteractive,
      busy: visualBusy,
      status: visualStatus,
      accent: visualAccent,
      label: titleElement.textContent || '设备',
      fridgeOpenings: fridgeOpenings,
      intensity: visualIntensity,
      level: visualLevel,
      progress: visualProgress,
      temperature: telemetry.temperature,
      flowing: visualFlow,
    })
  }
  function refreshDeviceVisualBusy() {
    if (isDisposed) return
    if (isUpdatingPanel || !lastItem || !lastDeviceStatus) return
    syncDeviceVisual()
  }
  const readPower = () =>
    lastItem?.item?.deviceKind === 'computer' ? computerPower(lastItem.item, lastItem.states) : null
  function clearPendingPower(entityId?: string) {
    if (entityId === undefined) {
      for (const pendingRequest of pendingPower.values()) clearTimeout(pendingRequest.timer)
      pendingPower.clear()
      return
    }
    clearTimeout(pendingPower.get(entityId)?.timer)
    pendingPower.delete(entityId)
  }
  function resetPendingState() {
    extraPressPending.clear()
    clearPendingPower()
    clearManualSwitchPending()
    extraErrorElement.textContent = ''
    extraErrorElement.hidden = true
  }
  /**
   * 电源键与共享开关只服务电脑（`device-panel.js`）：实体可用、支持开关机、
   * 非编辑预览时才可点；等待回执期间显示「开机中… / 关机中…」。
   */
  function refreshPower() {
    if (isDisposed || !lastItem) return
    const currentPower = readPower()
    for (const [pendingEntityId, pendingRequest] of [...pendingPower]) {
      const isCurrent = currentPower?.entityId === pendingEntityId
      if (
        !isCurrent &&
        !lastItem.item?.extraControls?.some((controlEntry: any) => controlEntry.entityId === pendingEntityId)
      )
        continue
      const pendingState = isCurrent ? currentPower : computerPower({ powerEntityId: pendingEntityId }, lastItem.states)
      if (!pendingState?.available || (pendingRequest.accepted && pendingRequest.desired !== pendingState.on)) {
        clearTimeout(pendingRequest.timer)
        pendingPower.delete(pendingEntityId)
        if (isCurrent && pendingRequest.owner === powerGeneration)
          extraErrorElement.textContent = pendingState?.available ? '' : '设备已离线'
      }
    }
    const pendingRequest = currentPower ? pendingPower.get(currentPower.entityId) : null
    powerButton.hidden = lastItem.item?.deviceKind !== 'computer' || !lastItem.item?.powerEntityId
    powerButton.disabled =
      !!lastItem.editing || !!pendingRequest || !currentPower?.available || !currentPower?.supported
    powerButton.setAttribute('aria-pressed', String(currentPower?.on === true))
    powerButton.textContent = pendingRequest
      ? pendingRequest.desired
        ? '开机中…'
        : '关机中…'
      : currentPower?.on
        ? '关机'
        : '开机'
    powerButton.title = lastItem.editing ? '编辑预览不可控制设备' : currentPower?.reason || ''
    extraErrorElement.hidden = !extraErrorElement.textContent
    refreshDeviceVisualBusy()
  }
  async function sendPowerCommand(command: any) {
    const entityId = command?.entityId
    if (
      !lastItem ||
      isDisposed ||
      powerButton.disabled ||
      powerButton.hidden ||
      !isSharedSwitch(entityId) ||
      pendingPower.has(entityId)
    )
      return
    const nextRequest = {
      owner: powerGeneration,
      desired: command.service === 'turn_on',
      accepted: false,
      timer: null as any,
    }
    pendingPower.set(entityId, nextRequest)
    extraErrorElement.textContent = ''
    refreshPower()
    purifierExtras.refreshActions()
    const settle = (message?: string) => {
      if (pendingPower.get(entityId) !== nextRequest) return
      clearTimeout(nextRequest.timer)
      pendingPower.delete(entityId)
      if (nextRequest.owner === powerGeneration && isSharedSwitch(entityId) && message)
        extraErrorElement.textContent = message
      refreshPower()
      purifierExtras.refreshActions()
    }
    nextRequest.timer = setTimeout(() => settle('设备未响应，请重试'), POWER_RESPONSE_TIMEOUT_MS)
    nextRequest.timer.unref?.()
    try {
      await onControl(command)
      if (pendingPower.get(entityId) !== nextRequest) return
      nextRequest.accepted = true
      refreshPower()
      purifierExtras.refreshActions()
    } catch (powerError: any) {
      settle(powerError?.message || '开关机失败，请重试。')
    }
  }
  powerButton.addEventListener('click', () => {
    if (!lastItem || isDisposed) return
    const currentPower = readPower()
    currentPower && sendPowerCommand(currentPower.command)
  })
  return {
    root: rootElement,
    update(incomingState: any) {
      if (isDisposed) return
      isUpdatingPanel = true
      lastItem = incomingState
      const nextPowerSignature = JSON.stringify([
        incomingState.item?.deviceKind,
        incomingState.item?.id,
        incomingState.item?.floorId,
        incomingState.item?.modelId,
        incomingState.item?.powerEntityId,
        !!incomingState.editing,
      ])
      nextPowerSignature !== powerSignature &&
        ((powerSignature = nextPowerSignature), powerGeneration++, (extraErrorElement.textContent = ''))
      refreshPower()
      // 游戏机：惰性建主屏（只为主机类设备付这份开销），状态行改用它归一后的 label / 颜色。
      const isGameConsole = isGameConsoleKind(incomingState.item.deviceKind)
      gameMainElement.hidden = !isGameConsole
      isGameConsole
        ? ((gameConsoleMain ||= createGameConsoleMain({
            element: gameMainElement,
            feedbackSlot: feedbackSlot,
            onControl: onControl,
            onBusyChange: refreshDeviceVisualBusy,
          })),
          gameConsoleMain.update(incomingState),
          gameConsoleMain.setVisible(true))
        : gameConsoleMain?.setVisible(false)
      titleElement.textContent =
        incomingState.item.label ||
        incomingState.item.deviceName ||
        incomingState.item.deviceLabel ||
        genericDeviceProfile(incomingState.item.deviceKind)?.label ||
        '设备'
      // 舞台会在载荷里带上带迟滞记忆的判定结果；直接单独调用时退回无记忆求值（与旧行为一致）。
      const status = incomingState.statusResult || deviceStatus(incomingState.item, incomingState.states)
      lastDeviceStatus = status
      if (
        ((statusElement.hidden = !status.visible),
        (statusElement.textContent =
          (
            {
              normal: '正常',
              warning: '异常',
              off: '已关闭',
              unknown: '状态未知',
            } as Record<string, string>
          )[String(status.status)] || ''),
        setValueTone(
          statusElement,
          (
            {
              normal: 'positive',
              warning: 'warning',
              off: 'muted',
              unknown: 'muted',
              none: 'muted',
            } as Record<string, ValueTone>
          )[String(status.status)] || 'neutral',
          'state',
        ),
        (badgeElement.textContent = ''),
        // 车辆配置了附加功能（extraControls）时不再清空，与其它设备一样在弹窗里渲染功能卡片。
        (hintElement.hidden = !!incomingState.item.extraControls?.length),
        incomingState.item.deviceKind === 'smallcar')
      ) {
        const carStatus = carState(incomingState.item, incomingState.states),
          carTone: ValueTone = !carStatus.available
            ? 'muted'
            : carStatus.charging === true
              ? 'positive'
              : carStatus.battery !== null && carStatus.battery <= 20
                ? 'danger'
                : carStatus.battery !== null && carStatus.battery <= 40
                  ? 'warning'
                  : 'neutral'
        statusElement.hidden = false
        statusElement.textContent = '电量 ' + carStatus.batteryText + ' · ' + carStatus.status
        setValueTone(statusElement, carTone, 'state')
        hintElement.hidden = true
      }
      // 游戏机状态行覆盖通用状态：文案 / 颜色取归一后的主机视图（上游在通用状态之后覆盖）。
      if (isGameConsole) {
        const gameConsoleView = gameConsoleState(incomingState.item, incomingState.states),
          gameTone: ValueTone = !gameConsoleView.available
            ? 'muted'
            : gameConsoleView.mode === 'running'
              ? 'positive'
              : gameConsoleView.mode === 'online'
                ? 'active'
                : 'muted'
        statusElement.hidden = false
        statusElement.textContent = gameConsoleView.label
        setValueTone(statusElement, gameTone, 'state')
        hintElement.hidden = true
      }
      titleElement.title = titleElement.textContent || ''
      statusElement.title = statusElement.textContent || ''
      purifierExtras.update(incomingState)
      syncDeviceVisual()
      isUpdatingPanel = false
    },
    switchSource() {
      resetPendingState()
      pendingExtrasSnapshot = {}
      activePrimarySwitch = null
      !isDisposed && purifierExtras.resetActions()
    },
    setVisible(nextVisible: any) {
      !nextVisible && lastItem && (powerGeneration++, (extraErrorElement.textContent = ''))
      purifierExtras.setVisible?.(!!nextVisible)
      gameConsoleMain?.setVisible(!!nextVisible && !gameMainElement.hidden)
    },
    clearFeedback() {
      feedbackSlot.clear()
    },
    dispose() {
      isDisposed ||
        ((isDisposed = true),
        (isUpdatingPanel = false),
        clearPendingPower(),
        clearManualSwitchPending(),
        extraPressPending.clear(),
        (pendingExtrasSnapshot = {}),
        (activePrimarySwitch = null),
        gameConsoleMain?.dispose(),
        releaseExtraError(),
        feedbackSlot.dispose(),
        purifierExtras.dispose(),
        deviceVisual.dispose(),
        rootElement.remove())
    },
  }
}

/**
 * 设备型号档案（`modules/interaction3d/device-profiles.js`）。
 *
 * 与后端 `DEVICE_PROFILES` 保持同一份口径：`collection` 是 3D 配置
 * `devices` 分区里的集合名，`modelType/modelTypes` 是场景模型类型。
 * 展示名、图标、默认高度与模型别名只在这里维护，避免两端各写一份白名单。
 */

type DeviceProfile = {
  collection: string
  modelType: string
  modelTypes?: readonly string[]
  /** 一个集合收纳多种模型时，按模型类型覆盖展示名（`modelLabels`）。 */
  modelLabels?: Readonly<Record<string, string>>
  label: string
  icon?: string
  height?: number
  statusIndicator?: boolean
  /** 计量表（电表/燃气表/水表）：不参与状态指示灯，也不参与状态历史预热。 */
  meter?: boolean
  /** 电脑屏幕：允许把画面贴到模型屏幕上。 */
  screen?: boolean
  /** 该型号在配置/运行期归入的一级分类（目前仅环境类家电使用）。 */
  page?: 'environment'
  /** 游戏机档案的机种标记（与上游 0.9.6 一致：switch / ps4）。 */
  gameConsole?: 'switch' | 'ps4'
}

/** 绿植集合收纳的 11 种室内植物模型（`INDOOR_PLANT_MODEL_TYPES`）。 */
const INDOOR_PLANT_MODEL_TYPES = Object.freeze([
  'decor-small-plant',
  'plant',
  'plant-monstera',
  'plant-snake',
  'plant-palm',
  'plant-rubber',
  'plant-pothos',
  'flower-orchid',
  'flower-peace-lily',
  'flower-anthurium',
  'flower-hydrangea',
])

/** 床集合收纳的两种模型（`INDOOR_BED_MODEL_TYPES`）。 */
const INDOOR_BED_MODEL_TYPES = Object.freeze(['bed', 'round-double-bed'])

/**
 * 沙发集合收纳的三种模型（`INDOOR_SOFA_MODEL_TYPES`）。
 *
 * `sofa-l` 的贵妃位朝向由 `sofaChaiseSide`（`left` / `right`）决定，
 * 该字段与朝向逻辑在已存在，只是把沙发并入设备档案表。
 */
const INDOOR_SOFA_MODEL_TYPES = Object.freeze(['sofa', 'sofa-single', 'sofa-l'])

/** 场景模型（车、绿植、床、电脑）：高度取自模型自身，不参与状态灯扫描。 */
const SCENE_DEVICE_PROFILES: Record<string, DeviceProfile> = {
  smallcar: {
    collection: 'cars',
    modelType: 'smallcar',
    modelTypes: Object.freeze(['smallcar', 'suv', 'scooter']),
    label: '汽车',
    icon: 'mdi:car-electric',
    height: 1.5,
    statusIndicator: false,
  },
  plant: {
    collection: 'plants',
    modelType: 'plant',
    modelTypes: INDOOR_PLANT_MODEL_TYPES,
    label: '绿植',
    icon: 'mdi:flower',
    height: 1.6,
    statusIndicator: false,
  },
  bed: {
    collection: 'beds',
    modelType: 'bed',
    modelTypes: INDOOR_BED_MODEL_TYPES,
    modelLabels: Object.freeze({
      bed: '双人床',
      'round-double-bed': '圆形双人床',
    }),
    label: '床',
    icon: 'mdi:bed-king-outline',
    height: 1.02,
    statusIndicator: false,
  },
  computer: {
    collection: 'computers',
    modelType: 'desktop',
    modelTypes: Object.freeze(['desktop', 'laptop']),
    label: '电脑',
    icon: 'mdi:desktop-classic',
    height: 0.5,
    statusIndicator: false,
    screen: true,
  },
  sofa: {
    collection: 'sofas',
    modelType: 'sofa',
    modelTypes: INDOOR_SOFA_MODEL_TYPES,
    modelLabels: Object.freeze({
      sofa: '沙发',
      'sofa-single': '单人沙发',
      'sofa-l': 'L 型沙发',
    }),
    label: '沙发',
    icon: 'mdi:sofa-outline',
    height: 0.82,
    statusIndicator: false,
  },
}

/** 家用电器：冰箱 / 清洁 / 厨房 / 环境类。 */
const HOUSEHOLD_DEVICE_PROFILES: Record<string, DeviceProfile> = {
  fridge: {
    collection: 'fridges',
    modelType: 'fridge',
    label: '冰箱',
    icon: 'mdi:fridge-outline',
    height: 1.85,
  },
  'water-purifier': {
    collection: 'waterPurifiers',
    modelType: 'water-purifier',
    label: '净水器',
    icon: 'mdi:water-pump',
    height: 0.415,
  },
  'electric-kettle': {
    collection: 'electricKettles',
    modelType: 'electric-kettle',
    label: '电热水壶',
    icon: 'mdi:kettle',
    height: 0.264,
  },
  'health-kettle': {
    collection: 'healthKettles',
    modelType: 'health-kettle',
    label: '养生壶',
    icon: 'mdi:kettle-steam',
    height: 0.264,
  },
  dishwasher: {
    collection: 'dishwashers',
    modelType: 'dishwasher',
    label: '洗碗机',
    icon: 'mdi:dishwasher',
    height: 0.82,
  },
  washer: {
    collection: 'washers',
    modelType: 'washer',
    label: '洗衣机',
    icon: 'mdi:washing-machine',
    height: 0.85,
  },
  'floor-washer': {
    collection: 'floorWashers',
    modelType: 'floor-washer',
    label: '洗地机',
    icon: 'mdi:vacuum',
    height: 1.209281,
  },
  rangehood: {
    collection: 'rangehoods',
    modelType: 'rangehood',
    label: '油烟机',
    icon: 'mdi:air-filter',
    height: 0.55,
    statusIndicator: false,
  },
  dryer: {
    collection: 'dryers',
    modelType: 'dryer',
    label: '烘干机',
    icon: 'mdi:tumble-dryer',
    height: 0.85,
  },
  humidifier: {
    collection: 'humidifiers',
    modelType: 'humidifier',
    label: '加湿器',
    icon: 'mdi:air-humidifier',
    height: 0.323,
    page: 'environment',
  },
  // 除湿机 / 取暖器 / 电动阀门。与后端 `DEVICE_PROFILES` 同名同集合；
  // 三者复用通用家电面板（不新增渲染形态）。
  // 顺序与上游一致：加湿器 → 除湿机 → 取暖器 →（电动阀门）→ 香氛机。
  dehumidifier: {
    collection: 'dehumidifiers',
    modelType: 'dehumidifier',
    label: '除湿机',
    icon: 'mdi:water-percent',
    height: 0.53,
    page: 'environment',
  },
  heater: {
    collection: 'heaters',
    modelType: 'heater',
    label: '取暖器',
    icon: 'mdi:radiator',
    height: 0.59,
    page: 'environment',
  },
  'electric-valve': {
    collection: 'electricValves',
    modelType: 'electric-valve',
    label: '电动阀门',
    icon: 'mdi:valve',
    height: 0.15,
  },
  'aroma-diffuser': {
    collection: 'aromaDiffusers',
    modelType: 'aroma-diffuser',
    label: '香氛机',
    icon: 'mdi:spray',
    height: 0.1745,
    page: 'environment',
  },
  'disinfection-cabinet': {
    collection: 'disinfectionCabinets',
    modelType: 'disinfection-cabinet',
    label: '消毒柜',
    icon: 'mdi:cupboard-outline',
    height: 0.41,
  },
  toilet: {
    collection: 'toilets',
    modelType: 'toilet',
    label: '智能马桶',
    icon: 'mdi:toilet',
    height: 0.52,
  },
}

/** 厨房小家电。 */
const KITCHEN_DEVICE_PROFILES: Record<string, DeviceProfile> = {
  ricecooker: {
    collection: 'riceCookers',
    modelType: 'ricecooker',
    label: '电饭煲',
    icon: 'mdi:rice',
    height: 0.25,
  },
  steamoven: {
    collection: 'steamOvens',
    modelType: 'steamoven',
    label: '蒸烤箱',
    icon: 'mdi:stove',
    height: 0.6,
  },
  cooktop: {
    collection: 'cooktops',
    modelType: 'kitchencooktop',
    label: '燃气灶',
    icon: 'mdi:stove',
    height: 0.85,
  },
  'air-fryer': {
    collection: 'airFryers',
    modelType: 'air-fryer',
    label: '空气炸锅',
    icon: 'mdi:pot-steam',
    height: 0.34,
  },
  'pressure-cooker': {
    collection: 'pressureCookers',
    modelType: 'pressure-cooker',
    label: '电压力锅',
    icon: 'mdi:pot-steam',
    height: 0.3555,
  },
  tea_bar_machine: {
    collection: 'teaBarMachines',
    modelType: 'tea_bar_machine',
    label: '茶吧机',
    icon: 'mdi:kettle',
    height: 1.8,
  },
  pipelinewaterpurifier: {
    collection: 'pipelineWaterPurifiers',
    modelType: 'pipelinewaterpurifier',
    label: '管线机',
    icon: 'mdi:water-pump',
    height: 0.68,
  },
  juicer: {
    collection: 'juicers',
    modelType: 'juicer',
    label: '榨汁机',
    icon: 'mdi:blender',
    height: 0.529,
  },
  'bread-maker': {
    collection: 'breadMakers',
    modelType: 'bread-maker',
    label: '面包机',
    icon: 'mdi:bread-slice-outline',
    height: 0.346872,
  },
  'power-blender': {
    collection: 'powerBlenders',
    modelType: 'power-blender',
    label: '破壁机',
    icon: 'mdi:blender',
    height: 0.495,
  },
  microwave: {
    collection: 'microwaves',
    modelType: 'microwave',
    label: '微波炉',
    icon: 'mdi:microwave',
    height: 0.32,
  },
  'coffee-machine': {
    collection: 'coffeeMachines',
    modelType: 'coffee-machine',
    label: '咖啡机',
    icon: 'mdi:coffee-maker',
    height: 0.418,
  },
}

/** 宠物、办公与网络设备。 */
const OTHER_DEVICE_PROFILES: Record<string, DeviceProfile> = {
  /**
   * 主机：Switch 是 `sensor.*`（nxapi presence），PlayStation 是 `media_player.*`。
   * 图标用 mdi 的官方品牌图标；高度取模型实测值，不参与状态灯扫描。
   */
  'switch-console': {
    collection: 'switchConsoles',
    modelType: 'switch-console',
    label: 'Switch 游戏机',
    icon: 'mdi:nintendo-switch',
    height: 0.128302,
    gameConsole: 'switch',
  },
  playstation: {
    collection: 'playstations',
    modelType: 'ps5',
    label: 'PlayStation',
    icon: 'mdi:sony-playstation',
    height: 0.421,
    gameConsole: 'ps4',
  },
  'pet-feeder': {
    collection: 'petFeeders',
    modelType: 'pet-feeder',
    label: '自动喂食器',
    icon: 'mdi:food-drumstick',
    height: 0.33,
  },
  'smart-litter-box': {
    collection: 'smartLitterBoxes',
    modelType: 'smart-litter-box',
    label: '智能猫砂盆',
    icon: 'mdi:cat',
    height: 0.55,
  },
  'solar-panel': {
    collection: 'solarPanels',
    modelType: 'solar-panel',
    label: '光伏板',
    icon: 'mdi:solar-panel',
    height: 2.05,
  },
  'pet-fountain': {
    collection: 'petFountains',
    modelType: 'pet-fountain',
    label: '宠物饮水机',
    icon: 'mdi:fountain',
    height: 0.200819,
  },
  aquarium: {
    collection: 'aquariums',
    modelType: 'aquarium',
    label: '鱼缸',
    icon: 'mdi:fishbowl-outline',
    height: 1.4,
  },
  'pet-dryer': {
    collection: 'petDryers',
    modelType: 'pet-dryer',
    label: '宠物烘干机',
    icon: 'mdi:cat',
    height: 0.562,
  },
  printer: {
    collection: 'printers',
    modelType: 'printer',
    label: '打印机',
    icon: 'mdi:printer',
    height: 0.3,
  },
  '3d-printer': {
    collection: 'printers3d',
    modelType: '3d-printer',
    label: '3D打印机',
    icon: 'mdi:printer-3d',
    height: 0.694,
  },
  router: {
    collection: 'routers',
    modelType: 'router',
    label: '路由器',
    icon: 'mdi:router-wireless',
    height: 0.205,
  },
  'home-network-cabinet': {
    collection: 'networkCabinets',
    modelType: 'home-network-cabinet',
    label: '机柜',
    icon: 'mdi:server-network',
    height: 0.64,
  },
  'smart-socket-86': {
    collection: 'smartSockets86',
    modelType: 'smart-socket-86',
    label: '86型智能插座',
    icon: 'mdi:power-socket-eu',
    height: 0.086,
  },
  'electric-meter': {
    collection: 'electricMeters',
    modelType: 'electric-meter',
    label: '电表',
    icon: 'mdi:meter-electric-outline',
    height: 0.169,
    statusIndicator: false,
    meter: true,
  },
  'gas-meter': {
    collection: 'gasMeters',
    modelType: 'gas-meter',
    label: '燃气表',
    icon: 'mdi:meter-gas-outline',
    height: 0.293,
    statusIndicator: false,
    meter: true,
  },
  'water-meter': {
    collection: 'waterMeters',
    modelType: 'water-meter',
    label: '水表',
    icon: 'mdi:water-pump',
    height: 0.096,
    statusIndicator: false,
    meter: true,
  },
}

/** 合并后的设备型号档案表（33 类，与后端 `DEVICE_PROFILES` 同口径；沙发为）。 */
export const DEVICE_PROFILE_TABLE: Readonly<Record<string, DeviceProfile>> = Object.freeze({
  ...SCENE_DEVICE_PROFILES,
  ...HOUSEHOLD_DEVICE_PROFILES,
  ...KITCHEN_DEVICE_PROFILES,
  ...OTHER_DEVICE_PROFILES,
})

/** 设备类型列表。 */

export function isDeviceKind(candidateKind: any) {
  return Object.hasOwn(DEVICE_PROFILE_TABLE, candidateKind)
}

/** 某个设备类型在场景里的全部模型类型（`modelTypes` 优先）。 */

export function defaultDeviceStatusRule(entityRule: any, currentState: any, ruleKind: any) {
  const statusChoices = deviceStatusChoices(entityRule, currentState)
  if (!statusChoices) return null
  const activeValue = ruleKind === 'health' ? statusChoices.reminderValue : statusChoices.options[0].value
  return {
    entityId: entityRule.entityId,
    active: activeValue,
    inactive: statusChoices.options.find((choiceOption) => choiceOption.value !== activeValue)!.value,
  }
}

/** 数值比较运算符 → 中文标签。顺序与下拉一致，便于逐项比对。 */
export const NUMERIC_OPERATORS = Object.freeze({
  gt: '大于 >',
  gte: '大于等于 ≥',
  lt: '小于 <',
  lte: '小于等于 ≤',
  eq: '等于 =',
  ne: '不等于 ≠',
})

/**
 * 反向比较：`gt↔lte`、`gte↔lt`、`eq↔ne`。
 *
 * 注意 `gt 30` 的反向是 `lte 30` 而不是 `lt 30`：两者合起来才对实数轴做无缝划分，
 * 所以「单阈值对称规则」放行的正是 `gt/lte`、`gte/lt`、`eq/ne` 这三种搭档。
 */
export const INVERSE_OPERATOR: Record<string, string> = Object.freeze({
  gt: 'lte',
  gte: 'lt',
  lt: 'gte',
  lte: 'gt',
  eq: 'ne',
  ne: 'eq',
})

/** 数值直取：数字须有限；字符串须是纯十进制（可带指数），不允许单位或比较符。 */
export function indicatorNumber(value: unknown): number | null {
  if (typeof value == 'number') return Number.isFinite(value) ? value : null
  if (typeof value != 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** 与后端 `validate_device_status_rules` 同口径的前端预检，返回错误文案（合法时为空串）。 */
export function numericIndicatorRuleError(rule: any) {
  for (const condition of [rule?.active, rule?.inactive])
    if (
      !condition ||
      !Object.hasOwn(NUMERIC_OPERATORS, condition.operator) ||
      typeof condition.value != 'number' ||
      !Number.isFinite(condition.value)
    )
      return '请填写有效的比较条件和数值。'
  const activeCondition = rule.active,
    inactiveCondition = rule.inactive
  if (
    inactiveCondition.operator === INVERSE_OPERATOR[activeCondition.operator] &&
    activeCondition.value === inactiveCondition.value
  )
    return ''
  const highCondition = ['gt', 'gte'].includes(activeCondition.operator)
      ? activeCondition
      : ['gt', 'gte'].includes(inactiveCondition.operator)
        ? inactiveCondition
        : null,
    lowCondition = ['lt', 'lte'].includes(activeCondition.operator)
      ? activeCondition
      : ['lt', 'lte'].includes(inactiveCondition.operator)
        ? inactiveCondition
        : null
  return !highCondition ||
    !lowCondition ||
    lowCondition.value > highCondition.value ||
    (lowCondition.value === highCondition.value && highCondition.operator === 'gte' && lowCondition.operator === 'lte')
    ? '两组条件不能重叠；独立恢复条件需使用方向相反的大小比较，并留出恢复区间。'
    : ''
}

const toList = (value: any) => (Array.isArray(value) ? value : [value])

const healthRulesOf = (statusRules: any): any[] =>
  Array.isArray(statusRules?.health) ? statusRules.health : statusRules?.health ? [statusRules.health] : []

/** 计量表不使用状态指示灯规则（即使旧配置里保留了 statusRules）。 */
const statusRulesOf = (device: any) =>
  genericDeviceProfile(device?.deviceKind)?.meter ? undefined : device?.statusRules

const compareIndicatorNumber = (value: number, condition: any) => {
  switch (condition.operator) {
    case 'gt':
      return value > condition.value
    case 'gte':
      return value >= condition.value
    case 'lt':
      return value < condition.value
    case 'lte':
      return value <= condition.value
    case 'eq':
      return value === condition.value
    case 'ne':
      return value !== condition.value
    default:
      return false
  }
}

/**
 * 指示灯读取器：为每台设备维护一份规则快照 + 迟滞记忆。
 *
 * 记忆按设备隔离（不是按实体），键为 `power` / `health:<i>`；规则或机型签名变化时整份重建，
 * 避免「改完阈值仍沿用旧记忆」。数值规则按实体建立反查索引，状态帧只重算受影响的设备；
 * `switchSource` 在 HA 来源切换时整体失效，`forgetEntities` 只清指定实体的迟滞记忆，
 * 并用 `WeakSet` 标记失效来源的状态表，避免旧来源记忆写回新来源。
 */
type DeviceStatusReader = {
  (device: any, entityStates?: Record<string, any> | Map<string, any>): any
  switchSource(haSource: string): void
  observe(entityStates?: Record<string, any> | Map<string, any>, changedStates?: Record<string, any> | null): void
  retain(devices: any[]): void
  clear(): void
  forgetEntities(entityIds: string[], haSource?: any): void
}

export function createDeviceStatusReader(): DeviceStatusReader {
  const registry = new Map<string, { signature: string; rules: any; memory: Map<string, any> }>(),
    numericDevicesByEntity = new Map<string, any[]>(),
    invalidatedStates = new WeakSet<object>()
  let scopeSource = ''
  const deviceKey = (device: any) =>
      JSON.stringify([device?.floorId, device?.modelId, device?.statusBindingId ?? device?.id]),
    ruleSignature = (device: any) => JSON.stringify([device?.deviceId, device?.entityId, device?.statusRules]),
    ensureEntry = (device: any) => {
      const key = deviceKey(device),
        signature = ruleSignature(device)
      let entry = registry.get(key)
      if (!entry || entry.signature !== signature) {
        entry = { signature, rules: device?.statusRules, memory: new Map() }
        registry.set(key, entry)
      }
      return entry
    },
    read = ((device: any, entityStates: any = {}) => {
      const entry = ensureEntry(device),
        memory =
          entityStates && typeof entityStates === 'object' && invalidatedStates.has(entityStates)
            ? new Map(entry.memory)
            : entry.memory
      return deviceStatus(device, entityStates || {}, memory, scopeSource)
    }) as DeviceStatusReader
  read.switchSource = (haSource: string) => {
    if (haSource && haSource !== scopeSource) {
      scopeSource = haSource
      registry.clear()
    }
  }
  read.observe = (entityStates: any = {}, changedStates: Record<string, any> | null = null) => {
    const numericDevices = changedStates
      ? Object.keys(changedStates).flatMap((entityId) => numericDevicesByEntity.get(entityId) || [])
      : [...numericDevicesByEntity.values()].flat()
    for (const device of new Set(numericDevices)) read(device, entityStates)
  }
  read.retain = (devices) => {
    numericDevicesByEntity.clear()
    for (const device of devices) {
      const rules = statusRulesOf(device)
      for (const rule of [rules?.power, ...healthRulesOf(rules)]) {
        if (rule?.kind !== 'numeric' || !rule.entityId) continue
        const devicesForEntity = numericDevicesByEntity.get(rule.entityId) || []
        numericDevicesByEntity.set(rule.entityId, devicesForEntity)
        devicesForEntity.push(device)
      }
    }
    const signatures = new Map(devices.map((device) => [deviceKey(device), ruleSignature(device)]))
    for (const [key, entry] of registry) if (signatures.get(key) !== entry.signature) registry.delete(key)
  }
  read.clear = () => {
    registry.clear()
    numericDevicesByEntity.clear()
  }
  read.forgetEntities = (entityIds, haSource) => {
    if (haSource && typeof haSource === 'object') invalidatedStates.add(haSource)
    const targets = new Set(entityIds)
    for (const entry of registry.values()) {
      if (targets.has(entry.rules?.power?.entityId)) entry.memory.delete('power')
      healthRulesOf(entry.rules).forEach((rule: any, ruleIndex: number) => {
        if (targets.has(rule?.entityId)) entry.memory.delete('health:' + ruleIndex)
      })
    }
  }
  return read
}

export function deviceStatus(
  device: any,
  entityStates: Record<string, any> | Map<string, any> = {},
  memory?: Map<string, any>,
  scopeSource = '',
) {
  const statusRules = statusRulesOf(device),
    healthRules = healthRulesOf(statusRules)
  if (!statusRules?.power?.entityId && !healthRules.some((healthRule: any) => healthRule?.entityId))
    return {
      visible: false,
      available: true,
      on: false,
      status: 'none',
    }
  const resolveRuleStatus = (statusRule: any, memoryKey: string) => {
      if (!statusRule?.entityId) return null
      const stateEntry =
          entityStates instanceof Map
            ? entityStates.get(statusRule.entityId)
            : (entityStates as any)[statusRule.entityId],
        entityState = stateEntry?.newState || stateEntry,
        stateValue = String(entityState?.state ?? '')
      const forgetMemory = () => (memory?.delete(memoryKey), 'unknown')
      if (!entityState || entityState.available === false || ['', 'unknown', 'unavailable'].includes(stateValue))
        return forgetMemory()
      if (statusRule.kind === 'numeric') {
        const stateSource = entityState.haSource ?? stateEntry?.haSource
        if (scopeSource && stateSource && scopeSource !== stateSource) return forgetMemory()
        const numericValue = indicatorNumber(entityState.state)
        if (numericValue === null || numericIndicatorRuleError(statusRule)) return forgetMemory()
        const ruleStatus = compareIndicatorNumber(numericValue, statusRule.active)
          ? 'active'
          : compareIndicatorNumber(numericValue, statusRule.inactive)
            ? 'inactive'
            : (memory?.get(memoryKey) ?? 'unknown')
        if (ruleStatus !== 'unknown') memory?.set(memoryKey, ruleStatus)
        return ruleStatus
      }
      return toList(statusRule.active).includes(stateValue)
        ? 'active'
        : toList(statusRule.inactive).includes(stateValue)
          ? 'inactive'
          : 'unknown'
    },
    healthRuleStatuses = healthRules.map((healthRule: any, healthIndex: number) =>
      resolveRuleStatus(healthRule, 'health:' + healthIndex),
    ),
    powerRuleStatus = resolveRuleStatus(statusRules.power, 'power'),
    overallStatus = healthRuleStatuses.includes('active')
      ? 'warning'
      : healthRuleStatuses.includes('unknown') || powerRuleStatus === 'unknown'
        ? 'unknown'
        : powerRuleStatus === 'inactive'
          ? 'off'
          : 'normal'
  return {
    visible: true,
    available: overallStatus !== 'unknown',
    on: overallStatus === 'normal',
    status: overallStatus,
    color: {
      normal: DEVICE_STATUS_NORMAL_COLOR,
      warning: '#efa33d',
      unknown: '#89929b',
      off: '#89929b',
    }[overallStatus],
  }
}

/** 状态指示可选项：优先按实体自身能力，其次按域内置状态表（门锁/扫地机/空调模式等）。 */
export function deviceIndicatorChoices(entityDescriptor: EntityDescriptor = {}, stateUpdate: any) {
  const binaryChoices = deviceStatusChoices(entityDescriptor, stateUpdate)
  if (binaryChoices) return binaryChoices
  const domain = String(entityDescriptor.entityId || entityDescriptor.entity_id || '').split('.')[0],
    newState = stateUpdate?.newState || stateUpdate,
    attributes = {
      ...entityDescriptor.attributes,
      ...newState?.attributes,
    },
    domainStates: Record<string, string[]> = {
      camera: ['off', 'idle', 'recording', 'streaming'],
      cover: ['open', 'closed', 'opening', 'closing'],
      valve: ['open', 'closed', 'opening', 'closing'],
      vacuum: ['cleaning', 'docked', 'idle', 'paused', 'returning', 'error'],
      lawn_mower: ['mowing', 'docked', 'paused', 'returning', 'error'],
      lock: ['locked', 'unlocked', 'locking', 'unlocking', 'open', 'opening', 'jammed'],
      alarm_control_panel: [
        'disarmed',
        'armed_home',
        'armed_away',
        'armed_night',
        'armed_vacation',
        'armed_custom_bypass',
        'pending',
        'arming',
        'disarming',
        'triggered',
      ],
      media_player: ['off', 'on', 'idle', 'playing', 'paused', 'buffering', 'standby'],
      calendar: ['on', 'off'],
      update: ['on', 'off'],
    },
    values =
      domain === 'climate'
        ? attributes.hvac_modes
        : domain === 'water_heater'
          ? attributes.operation_list
          : Array.isArray(attributes.options)
            ? attributes.options
            : domainStates[domain]
  if (!Array.isArray(values) || values.length < 2) return null
  const labels: Record<string, string> = {
      ...stateLabels,
      idle: '待机',
      recording: '录像中',
      streaming: '播放画面',
      opening: '正在打开',
      closing: '正在关闭',
      cleaning: '清扫中',
      docked: '已停靠',
      paused: '已暂停',
      returning: '返回中',
      mowing: '割草中',
      locked: '已上锁',
      unlocked: '已解锁',
      locking: '上锁中',
      unlocking: '解锁中',
      jammed: '锁已卡住',
      disarmed: '已撤防',
      armed_home: '在家布防',
      armed_away: '离家布防',
      armed_night: '夜间布防',
      armed_vacation: '假期布防',
      armed_custom_bypass: '自定义布防',
      pending: '等待触发',
      arming: '布防中',
      disarming: '撤防中',
      triggered: '已触发警报',
      playing: '播放中',
      buffering: '缓冲中',
      standby: '待机',
      heat: '制热',
      cool: '制冷',
      auto: '自动',
      dry: '除湿',
      fan_only: '送风',
      heat_cool: '制冷/制热',
    },
    options = [...new Set(values)]
      .filter((value) => typeof value === 'string' && value.trim() && !['unknown', 'unavailable'].includes(value))
      .map((value) => ({ value, label: labels[value] || value }))
  // 在这里不额外判空：即便过滤后为空也返回 `{options: []}`。
  return { options }
}

/**
 * 多设备合并（`extra-sources`）：一台舞台设备背后可以挂多个 HA 设备的实体。
 *
 * 数据形态（与后端 `config.extraDevices` / `device.extraControls` 一致）：
 * - `item.deviceId` + `item.extraDevices[{deviceId, deviceName}]`：参与合并的设备清单；
 * - `control.sourceDeviceId`：该控件来自哪个附加设备；空 = 主设备。
 *
 * 这里只放纯函数，编辑器和舞台共用，避免两侧各写一份「主设备优先、去重、清理」的逻辑。
 */

/** 设备项的主设备 id：`deviceId` 优先，其次从实体目录里按主实体反查。 */

/** 合并后的设备清单：主设备排第一，其余按配置顺序去重（同 id 只留一条）。 */

/** 某个控件的归属设备：显式 `sourceDeviceId` 优先，否则算主设备。 */

/** 该控件是否来自主设备（主设备的控件不写 `sourceDeviceId`）。 */

/** 当前挂在主设备下的控件实体 id 集合。 */

/**
 * 把「主设备下」的控件整体转交给某个附加设备（或清空交回主设备）。
 *
 * @param sourceDeviceId 目标设备 id；空串表示交回主设备（去掉 `sourceDeviceId`）
 */

// 附加来源 / 独立实体的判定与清理统一放在共享模块（上游 `extra-sources.js`）。
export {
  changePopupPrimary,
  extraSourceDevices,
  extraSourceId,
  isPrimaryExtra,
  primaryDeviceId,
  primaryExtraIds,
  removeExtraDevice,
  replacePrimaryExtras,
  selectableExtraEntity,
} from '@/studio/shared/extra-sources'

/**
 * 冰箱弹窗右上角图形的开口状态解析。
 *
 * 冰箱模型是「上冷藏室左右对开门 + 下冷冻室两层抽屉」，图形固定按这四个槽位渲染。
 * 这里从弹窗的附加实体（门磁 binary_sensor）里挑出开口实体，映射到对应槽位：
 *   - 冷藏 / 变温 → 上层对开门（left / right）
 *   - 冷冻        → 下层抽屉（top / bottom）
 * 槽位分配优先认名称里的「左/右」「上层/下层」，没有显式线索时按用户在面板里配置的顺序
 * 依次填（第一个门当左门、第一个抽屉当上层），不做字母序排序 —— 排序会把「门2」排到「门」前面。
 */

const CLOSED_OPENINGS = { left: false, right: false, top: false, bottom: false }

type FridgeOpenings = typeof CLOSED_OPENINGS

type OpeningSlot = 'left' | 'right' | 'top' | 'bottom'

/** 开口实体的兜底关键词：门磁类 device_class 缺失时靠名称识别「门 / 抽屉」。 */
const OPENING_TEXT_PATTERN = /(门|抽屉|door|drawer|冷藏|冷冻|fridge|freezer)/i
const OPEN_DEVICE_CLASSES = new Set(['door', 'garage_door', 'opening', 'window'])
const OPEN_STATE_VALUES = new Set(['on', 'open', 'opened', 'opening', 'true', '1', '开', '打开', '开启'])

type OpeningEntry = {
  /** 用户填写的名称，仅用于槽位线索（不含实体 ID）。 */
  labelText: string
  /** 名称 + 实体 ID，用于「冷藏 / 冷冻」分厢判断。 */
  text: string
  hint: OpeningSlot | ''
  open: boolean
  compartment: 'upper' | 'lower' | ''
}

function liveState(states: any, entityId: string) {
  const entry = states instanceof Map ? states.get(entityId) : states?.[entityId]
  return entry?.newState || entry || null
}

/** 只认门磁类实体：binary_sensor 且 device_class 是门磁，或名称里有「门 / 抽屉」。 */
function isOpeningControl(control: any, state: any) {
  const entityId = String(control?.entityId || '')
  if (!entityId.startsWith('binary_sensor.')) return false
  const deviceClass = String(
    state?.attributes?.device_class || state?.deviceClass || state?.device_class || '',
  ).toLowerCase()
  const text = [control?.label, control?.name, state?.attributes?.friendly_name, entityId].filter(Boolean).join(' ')
  return OPEN_DEVICE_CLASSES.has(deviceClass) || OPENING_TEXT_PATTERN.test(text)
}

/** 名称里显式写明的槽位。只看用户填的名称：实体 ID 里的 top / bottom 是随意的，不能当线索。 */
function slotHintOf(labelText: string): OpeningSlot | '' {
  if (/左|left/.test(labelText)) return 'left'
  if (/右|right/.test(labelText)) return 'right'
  if (/上层|上格|上抽屉|upper/.test(labelText)) return 'top'
  if (/下层|下格|下抽屉|lower/.test(labelText)) return 'bottom'
  return ''
}

function compartmentOf(text: string): OpeningEntry['compartment'] {
  if (/冷冻|freezer/.test(text)) return 'lower'
  if (/冷藏|变温|fridge|refrigerator/.test(text)) return 'upper'
  return ''
}

/** 按分厢把开口分成「门」和「抽屉」；没有分厢线索时按面板顺序前一半当门、后一半当抽屉。 */
function splitCompartments(entries: OpeningEntry[]) {
  const doors = entries.filter((entry) => entry.compartment === 'upper')
  const drawers = entries.filter((entry) => entry.compartment === 'lower')
  if (!doors.length && !drawers.length) {
    const half = Math.ceil(entries.length / 2)
    return { doors: entries.slice(0, half), drawers: entries.slice(half) }
  }
  for (const entry of entries.filter((candidate) => !candidate.compartment))
    (doors.length <= drawers.length ? doors : drawers).push(entry)
  return { doors, drawers }
}

/** 显式线索优先占位，其余按配置顺序填进空槽位。 */
function assignSlots(entries: OpeningEntry[], primary: OpeningSlot, secondary: OpeningSlot) {
  const slots: Partial<Record<OpeningSlot, OpeningEntry>> = {}
  const pending: OpeningEntry[] = []
  for (const entry of entries) {
    if ((entry.hint === primary || entry.hint === secondary) && !slots[entry.hint]) {
      slots[entry.hint] = entry
      continue
    }
    pending.push(entry)
  }
  for (const entry of pending) {
    if (!slots[primary]) slots[primary] = entry
    else if (!slots[secondary]) slots[secondary] = entry
  }
  return slots
}

function resolveFridgeOpenings(item: any, states: any): FridgeOpenings {
  const controls = Array.isArray(item?.extraControls) ? item.extraControls : []
  const openings = controls
    .map((control: any): OpeningEntry | null => {
      const state = liveState(states, control?.entityId)
      if (!isOpeningControl(control, state)) return null
      const labelText = [control?.label, control?.name, state?.attributes?.friendly_name]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      const text = labelText + ' ' + String(control?.entityId || '').toLowerCase()
      return {
        labelText,
        text,
        hint: slotHintOf(labelText),
        open: OPEN_STATE_VALUES.has(
          String(state?.state ?? '')
            .trim()
            .toLowerCase(),
        ),
        compartment: compartmentOf(text),
      }
    })
    .filter((entry: OpeningEntry | null): entry is OpeningEntry => !!entry)
  if (!openings.length) return { ...CLOSED_OPENINGS }

  const { doors, drawers } = splitCompartments(openings)
  const doorSlots = assignSlots(doors, 'left', 'right')
  const drawerSlots = assignSlots(drawers, 'top', 'bottom')
  return {
    left: !!doorSlots.left?.open,
    right: !!doorSlots.right?.open,
    top: !!drawerSlots.top?.open,
    bottom: !!drawerSlots.bottom?.open,
  }
}

/**
 * 游戏机主屏（`game-console-panel`）：封面 + 账号 + 累计时长 + 唤醒 / 休眠 + 选游戏。
 *
 * 封面与头像都是「先取二进制再转 blob URL」：后端 `/game-image/{entity}/{role}` 会把
 * 上游图片代理回来并做域校验，直接 `<img src>` 会绕过后端的兜底与超时控制，
 * 所以这里用 `fetch` + `AbortController`，并用 `version` 计数丢弃迟到的响应。
 */

/** 单张封面 / 头像的大小上限（4MB）：超过视为后端代理出了问题。 */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
/** 允许的图片 MIME：只放行位图，避免 SVG 里带脚本。 */
const ALLOWED_IMAGE_TYPES = /^image\/(png|jpeg|webp|gif)$/
/** 指令发出后等主机回报的上限。 */
const COMMAND_ACK_TIMEOUT_MS = 14_000

function createGameConsoleMain({
  element: hostElement,
  feedbackSlot: inheritedFeedbackSlot,
  onControl: onControl,
  onBusyChange: onBusyChange = () => {},
  fetchImage: fetchImage = (input: any, init?: any) => fetch(input, init),
}: any) {
  const ownerDocument = hostElement.ownerDocument || globalThis.document,
    createElement = (tagName: any, className = '', textContent = '') => {
      const createdElement = ownerDocument.createElement(tagName)
      return ((createdElement.className = className), (createdElement.textContent = textContent), createdElement)
    },
    contentElement = createElement('div', 'i3d-game-content'),
    coverElement = createElement('img', 'i3d-game-cover'),
    detailElement = createElement('div', 'i3d-game-detail'),
    titleElement = createElement('strong', 'i3d-game-title'),
    accountElement = createElement('div', 'i3d-game-account'),
    avatarElement = createElement('img', 'i3d-game-avatar'),
    accountTextElement = createElement('span'),
    hoursElement = createElement('span', 'i3d-game-hours'),
    artworkMessageElement = createElement('span', 'i3d-game-art-message'),
    reloadArtworkButton = createElement('button', '', '重新加载封面')
  reloadArtworkButton.type = 'button'
  const reloadAvatarButton = createElement('button', '', '重新加载头像')
  reloadAvatarButton.type = 'button'
  const actionsElement = createElement('div', 'i3d-game-actions'),
    powerOnButton = createElement('button', '', '唤醒'),
    powerOffButton = createElement('button', '', '休眠')
  powerOnButton.type = powerOffButton.type = 'button'
  const sourceLabelElement = createElement('label', 'i3d-game-source'),
    sourceSelectElement = createElement('select')
  sourceSelectElement.name = 'i3d-game-source'
  sourceSelectElement.setAttribute('aria-label', '游戏 / 应用')
  const errorElement = createElement('p', 'i3d-extra-error')
  errorElement.setAttribute('role', 'status')
  avatarElement.alt = '玩家头像'
  coverElement.alt = '当前游戏或应用封面'
  avatarElement.hidden = coverElement.hidden = reloadArtworkButton.hidden = reloadAvatarButton.hidden = true
  accountElement.append(avatarElement, accountTextElement)
  setValueTone(accountTextElement, 'muted', 'text')
  setValueTone(hoursElement, 'muted', 'number')
  setValueTone(titleElement, 'neutral', 'text')
  detailElement.append(
    titleElement,
    accountElement,
    hoursElement,
    artworkMessageElement,
    reloadArtworkButton,
    reloadAvatarButton,
  )
  contentElement.append(coverElement, detailElement)
  actionsElement.append(powerOnButton, powerOffButton)
  sourceLabelElement.append(createElement('span', '', '游戏 / 应用'), sourceSelectElement)
  hostElement.append(contentElement, actionsElement, sourceLabelElement, errorElement)
  const pickers = enhancePopupSelects(hostElement)
  let lastItem: any = null,
    lastSignature = '',
    isDisposed = false,
    isVisible = false,
    generation = 0,
    pendingRequest: any = null,
    ackTimeoutId: any = null,
    lastSourcesJson = ''
  const feedbackSlot = inheritedFeedbackSlot || createPopupFeedback({ element: hostElement }),
    releaseError = feedbackSlot.attach(errorElement, {
      source: () => lastItem?.item?.mainEntityId,
      label: () => lastItem?.item?.label || '游戏机',
    }),
    imageSlots = [
      [coverElement, reloadArtworkButton],
      [avatarElement, reloadAvatarButton],
    ].map(([imageElement, retryElement]: any) => ({
      image: imageElement,
      retry: retryElement,
      source: '',
      controller: null as AbortController | null,
      blob: '',
      version: 0,
    }))

  /** 清掉一个图片槽位：中止在途请求、释放 blob、隐藏 `<img>`。 */
  function resetImageSlot(imageSlot: any) {
    imageSlot.version++
    imageSlot.controller?.abort()
    imageSlot.controller = null
    imageSlot.image.onload = imageSlot.image.onerror = null
    imageSlot.image.removeAttribute?.('src')
    imageSlot.image.hidden = true
    imageSlot.blob && URL.revokeObjectURL(imageSlot.blob)
    imageSlot.blob = ''
    imageSlot.source = ''
    imageSlot.retry.hidden = true
  }

  /**
   * 加载一张封面 / 头像。
   *
   * @param imageSlot   槽位
   * @param imageSource 后端图片 URL（空串表示无图）
   * @param force       地址相同也强制重取（「重新加载封面」）
   */
  function loadImage(imageSlot: any, imageSource: any, force = false) {
    if (
      (!force && imageSlot.source === imageSource) ||
      (resetImageSlot(imageSlot), (imageSlot.source = imageSource), !imageSource || !isVisible)
    )
      return
    const slotVersion = imageSlot.version,
      controller = new AbortController()
    imageSlot.controller = controller
    // 迟到的响应 / 关闭弹窗 / 换了设备，一律丢弃。
    const isCurrentRequest = () =>
        !isDisposed && isVisible && imageSlot.version === slotVersion && !controller.signal.aborted,
      onFailure = () => {
        isCurrentRequest() &&
          ((imageSlot.image.hidden = true),
          (imageSlot.retry.hidden = false),
          imageSlot === imageSlots[0] && (artworkMessageElement.textContent = '封面暂不可用'))
      }
    fetchImage(imageSource, { credentials: 'same-origin', signal: controller.signal })
      .then(async (imageResponse: any) => {
        if (!imageResponse.ok) throw new Error('图片读取失败')
        const imageBlob = await imageResponse.blob()
        if (!isCurrentRequest()) return
        if (imageBlob.size > MAX_IMAGE_BYTES || !ALLOWED_IMAGE_TYPES.test(imageBlob.type))
          throw new Error('图片格式不可用')
        imageSlot.blob = URL.createObjectURL(imageBlob)
        imageSlot.image.onload = () => {
          isCurrentRequest() &&
            ((imageSlot.image.hidden = false),
            (imageSlot.retry.hidden = true),
            imageSlot === imageSlots[0] && (artworkMessageElement.textContent = ''))
        }
        imageSlot.image.onerror = onFailure
        imageSlot.image.src = imageSlot.blob
      })
      .catch(onFailure)
      .finally(() => {
        imageSlot.version === slotVersion && (imageSlot.controller = null)
      })
  }

  /** 结束一次等待回报的指令（成功、超时、失败都走这里）。 */
  function clearPendingRequest() {
    clearTimeout(ackTimeoutId)
    ackTimeoutId = null
    pendingRequest = null
  }

  /** 主机回报的状态是否已经满足这次指令（用于「唤醒中…」自动收起）。 */
  function isRequestSatisfied(consoleState: any, request: any) {
    if (request.service !== 'select_source')
      return consoleState.available && consoleState.on === (request.service === 'turn_on')
    return consoleState.source
      ? consoleState.source === request.data.source
      : consoleState.title !== request.initialTitle && consoleState.title === request.data.source
  }

  function refresh() {
    if (!lastItem || isDisposed) return
    const consoleState = gameConsoleState(lastItem.item, lastItem.states)
    pendingRequest &&
      !consoleState.available &&
      (clearPendingRequest(), (errorElement.textContent = '主实体状态不可用'))
    pendingRequest?.accepted &&
      isRequestSatisfied(consoleState, pendingRequest) &&
      (clearPendingRequest(), (errorElement.textContent = ''))
    titleElement.textContent = consoleState.title || (consoleState.mode === 'unknown' ? '等待状态回报' : '暂无运行内容')
    accountTextElement.textContent = [consoleState.account, consoleState.platform].filter(Boolean).join(' · ')
    accountElement.hidden = !accountTextElement.textContent && !consoleState.avatar
    hoursElement.hidden = consoleState.hours === null
    hoursElement.textContent =
      consoleState.hours === null
        ? ''
        : '本作累计 ' + (consoleState.hours as number).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' 小时'
    // 换了游戏（封面地址变了）才清掉上一条「暂无封面」提示。
    imageSlots[0].source !== consoleState.artwork &&
      ((artworkMessageElement.textContent = consoleState.artwork ? '' : '暂无游戏封面'),
      (reloadArtworkButton.hidden = true))
    loadImage(imageSlots[0], isVisible ? consoleState.artwork : '')
    loadImage(imageSlots[1], isVisible ? consoleState.avatar : '')
    // 只有 PlayStation 支持开关机 / 选源（Switch 是只读 sensor）。
    powerOnButton.hidden = consoleState.kind !== 'playstation' || !(consoleState.features & 0x80)
    powerOffButton.hidden = consoleState.kind !== 'playstation' || !(consoleState.features & 0x100)
    powerOnButton.disabled =
      !isVisible ||
      !!(lastItem.editing || pendingRequest) ||
      !gameConsoleCommand(lastItem.item, lastItem.states, 'turn_on').enabled
    powerOffButton.disabled =
      !isVisible ||
      !!(lastItem.editing || pendingRequest) ||
      !gameConsoleCommand(lastItem.item, lastItem.states, 'turn_off').enabled
    actionsElement.hidden = powerOnButton.hidden && powerOffButton.hidden
    powerOnButton.textContent = pendingRequest?.service === 'turn_on' ? '唤醒中…' : '唤醒'
    powerOffButton.textContent = pendingRequest?.service === 'turn_off' ? '休眠中…' : '休眠'
    sourceLabelElement.hidden = consoleState.kind !== 'playstation' || !(consoleState.features & 0x800)
    const sourcesJson = JSON.stringify(consoleState.sources)
    if (sourcesJson !== lastSourcesJson) {
      lastSourcesJson = sourcesJson
      sourceSelectElement.replaceChildren()
      const placeholderOption = createElement('option', '', '选择游戏或应用')
      placeholderOption.value = ''
      placeholderOption.disabled = true
      sourceSelectElement.append(placeholderOption)
      for (const sourceName of consoleState.sources) {
        const sourceOption = createElement('option', '', sourceName)
        sourceOption.value = sourceName
        sourceSelectElement.append(sourceOption)
      }
    }
    pickers.focused(sourceSelectElement) ||
      (sourceSelectElement.value = consoleState.sources.includes(consoleState.source) ? consoleState.source : '')
    sourceSelectElement.disabled =
      !isVisible ||
      !!(lastItem.editing || pendingRequest) ||
      !consoleState.available ||
      !consoleState.on ||
      !consoleState.sources.length
    hostElement.setAttribute('aria-busy', String(!!pendingRequest))
    pickers.sync()
    onBusyChange()
  }

  /**
   * 发一条指令并等回报。
   *
   * 期间面板保持「唤醒中… / 休眠中…」，`accepted` 由 `refresh()` 在状态真正变化后置位；
   * 超时给出「主机未回报操作结果」，而不是假装成功。
   */
  async function runCommand(service: any, serviceData: Record<string, any> = {}) {
    if (isDisposed || !isVisible || !lastItem || lastItem.editing || pendingRequest) return
    const command = gameConsoleCommand(lastItem.item, lastItem.states, service, serviceData)
    if (!command.enabled) return
    const request = {
      service: service,
      data: serviceData,
      generation: generation,
      accepted: false,
      initialTitle: gameConsoleState(lastItem.item, lastItem.states).title,
    }
    pendingRequest = request
    errorElement.textContent = ''
    refresh()
    ackTimeoutId = setTimeout(() => {
      pendingRequest !== request ||
        isDisposed ||
        (clearPendingRequest(), (errorElement.textContent = '主机未回报操作结果，请检查状态后重试。'), refresh())
    }, COMMAND_ACK_TIMEOUT_MS)
    ackTimeoutId.unref?.()
    try {
      await onControl(command.command)
      !isDisposed &&
        pendingRequest === request &&
        generation === request.generation &&
        ((request.accepted = true), refresh())
    } catch (commandError: any) {
      !isDisposed &&
        pendingRequest === request &&
        generation === request.generation &&
        (clearPendingRequest(), (errorElement.textContent = commandError?.message || '主机控制失败'), refresh())
    }
  }

  return (
    (powerOnButton.onclick = () => runCommand('turn_on')),
    (powerOffButton.onclick = () => runCommand('turn_off')),
    sourceSelectElement.addEventListener('change', () => {
      sourceSelectElement.disabled || runCommand('select_source', { source: (sourceSelectElement as any).value })
    }),
    imageSlots.forEach((imageSlot: any) => {
      imageSlot.retry.onclick = () => {
        !lastItem ||
          isDisposed ||
          !isVisible ||
          imageSlot.retry.hidden ||
          !imageSlot.source ||
          (imageSlot === imageSlots[0] && (artworkMessageElement.textContent = ''),
          loadImage(imageSlot, imageSlot.source, true))
      }
    }),
    {
      update(incomingState: any) {
        if (isDisposed) return
        // 换设备 / 换主实体 / 进出编辑预览：清掉所有在途请求与图片。
        const nextSignature = JSON.stringify([
          incomingState.item.id,
          incomingState.item.floorId,
          incomingState.item.modelId,
          incomingState.item.deviceKind,
          incomingState.item.mainEntityId,
          !!incomingState.editing,
        ])
        nextSignature !== lastSignature &&
          ((lastSignature = nextSignature),
          generation++,
          clearPendingRequest(),
          (errorElement.textContent = ''),
          pickers.close(),
          imageSlots.forEach(resetImageSlot))
        lastItem = incomingState
        refresh()
      },
      setVisible(nextVisible: any) {
        isDisposed ||
          isVisible === !!nextVisible ||
          ((isVisible = !!nextVisible),
          isVisible || (generation++, clearPendingRequest(), imageSlots.forEach(resetImageSlot), pickers.close()),
          refresh())
      },
      dispose() {
        isDisposed ||
          ((isDisposed = true),
          generation++,
          clearPendingRequest(),
          imageSlots.forEach(resetImageSlot),
          pickers.dispose(),
          releaseError(),
          (lastItem = null),
          hostElement.replaceChildren())
      },
    }
  )
}

/**
 * 游戏机（Switch / PlayStation）状态与指令（`game-console-state`）。
 *
 * 两类主机在 HA 里的形态完全不同：
 * - `playstation`：`media_player.*`，靠 `state` + `supported_features` 位图；
 * - `switch-console`：`sensor.*`，靠 `Status` / `Game Name` / `Game Image URL` 等属性。
 *
 * 这里把两者归一成同一份视图（`mode` / `title` / `artwork` / `avatar` / `hours` / `sources`），
 * 面板只管照着渲染，不再关心底层差异。
 */

/** 支持主机控制面板的设备类型。 */
const GAME_CONSOLE_KINDS = Object.freeze(['switch-console', 'playstation'])

export function isGameConsoleKind(deviceKind: any): boolean {
  return GAME_CONSOLE_KINDS.includes(deviceKind)
}

/** HA 的哨兵值（`unknown` / `unavailable` …）一律当空串，避免渲染出「unknown」。 */
const readText = (value: any) =>
    typeof value === 'string' && !['', 'unknown', 'unavailable', 'none', 'null'].includes(value.trim().toLowerCase())
      ? value.trim()
      : '',
  /** 读主实体状态：`states` 既可能是 Map，也可能是普通对象。 */
  readMainState = (gameConfig: any, stateSource: any) => {
    const stateEntry = stateSource?.get
      ? stateSource.get(gameConfig.mainEntityId)
      : stateSource?.[gameConfig.mainEntityId]
    return stateEntry?.newState || stateEntry || {}
  }

/** FNV-1a 32 位：给图片 URL 加内容指纹，状态变了才换 URL（浏览器缓存才不会命中旧图）。 */
function contentHash(payload: any) {
  const serialized = JSON.stringify(payload)
  let hash = 0x811c9dc5
  for (let characterIndex = 0; characterIndex < serialized.length; characterIndex += 1)
    hash = Math.imul(hash ^ serialized.charCodeAt(characterIndex), 0x01000193)
  return (hash >>> 0).toString(36)
}

const gameImageUrl = (entityId: any, role: any, versionSeed: any) =>
  '/api/v1/modules/interaction3d/game-image/' +
  encodeURIComponent(entityId) +
  '/' +
  role +
  '?v=' +
  contentHash(versionSeed)

/** PlayStation 的 `state` → 归一后的 `mode`。 */
const PLAYSTATION_MODES: Record<string, string> = {
  off: 'offline',
  standby: 'offline',
  on: 'online',
  idle: 'online',
  playing: 'running',
  paused: 'running',
  buffering: 'running',
}

/** 归一后的 `mode` → 状态文案。 */
const MODE_LABELS: Record<string, string> = {
  offline: '离线',
  online: '在线',
  running: '运行中',
}

/** 归一后的 `mode` → 状态点颜色。 */
const MODE_COLORS: Record<string, string> = {
  offline: '#89929b',
  online: '#5ca9f4',
  running: '#43ce82',
  unknown: '#89929b',
}

/**
 * 生成游戏机视图。
 *
 * @param gameConfig 舞台上的设备项（`deviceKind` / `mainEntityId`）
 * @param stateSource HA 实体状态（Map 或普通对象）
 */
export function gameConsoleState(gameConfig: any, stateSource: any = {}) {
  const deviceKind = gameConfig.deviceKind,
    mainState = readMainState(gameConfig, stateSource),
    stateAttributes = mainState.attributes || {},
    entityStateCode = String(mainState.state || '').trim(),
    hasMainEntity = !!gameConfig.mainEntityId,
    isAvailable =
      hasMainEntity &&
      mainState.available !== false &&
      !['', 'unknown', 'unavailable'].includes(entityStateCode.toLowerCase())
  let mode = 'unknown',
    title = '',
    artwork = '',
    avatar = '',
    account = '',
    platform = '',
    hours: number | null = null
  if (deviceKind === 'playstation') {
    isAvailable && (mode = PLAYSTATION_MODES[entityStateCode.toLowerCase()] || 'unknown')
    mode === 'running' &&
      ((title = readText(stateAttributes.media_title) || readText(stateAttributes.source)),
      (artwork = televisionArtwork(stateAttributes)),
      artwork &&
        (artwork +=
          (artwork.includes('?') ? '&' : '?') +
          'hb_game=' +
          contentHash([stateAttributes.media_content_id, title, stateAttributes.source])))
    platform = 'PlayStation'
  } else if (deviceKind === 'switch-console') {
    const upperState = entityStateCode.toUpperCase(),
      gameName = readText(stateAttributes['Game Name'])
    isAvailable &&
      (mode =
        upperState === 'OFFLINE'
          ? 'offline'
          : upperState === 'INACTIVE'
            ? 'online'
            : upperState === 'PLAYING' || (upperState === 'ONLINE' && gameName)
              ? 'running'
              : upperState === 'ONLINE'
                ? 'online'
                : 'unknown')
    account = readText(stateAttributes['Account Name']) || readText(stateAttributes.Name)
    platform = readText(stateAttributes.Platform)
    mode !== 'unknown' &&
      readText(stateAttributes.entity_picture) &&
      (avatar = gameImageUrl(gameConfig.mainEntityId, 'avatar', [stateAttributes.entity_picture]))
    mode === 'running' &&
      ((title = gameName),
      readText(stateAttributes['Game Image URL']) &&
        (artwork = gameImageUrl(gameConfig.mainEntityId, 'game', [stateAttributes['Game Image URL'], title])))
    if (mode === 'running') {
      const totalPlayTime = stateAttributes['Total Play Time']
      hours =
        (typeof totalPlayTime == 'number' || (typeof totalPlayTime == 'string' && totalPlayTime.trim())) &&
        Number.isFinite(Number(totalPlayTime)) &&
        Number(totalPlayTime) >= 0
          ? Number(totalPlayTime)
          : null
    }
  }
  const isAvailableMode = isAvailable && mode !== 'unknown',
    isOn = isAvailableMode && mode !== 'offline',
    supportedFeatures =
      Number.isInteger(stateAttributes.supported_features) && stateAttributes.supported_features >= 0
        ? stateAttributes.supported_features
        : 0,
    sources: string[] = Array.isArray(stateAttributes.source_list)
      ? [...new Set<string>(stateAttributes.source_list.filter((sourceEntry: any) => readText(sourceEntry)))]
      : []
  return {
    kind: deviceKind,
    entityId: gameConfig.mainEntityId || '',
    state: entityStateCode,
    mode: mode,
    available: isAvailableMode,
    on: isOn,
    title: title,
    artwork: artwork,
    avatar: avatar,
    account: account,
    platform: platform,
    hours: hours,
    sources: sources,
    source: typeof stateAttributes.source == 'string' ? stateAttributes.source : '',
    features: supportedFeatures,
    contentType: readText(stateAttributes.media_content_type),
    // PlayStation 的 standby 在玩家眼里就是「关机」，Switch 没有这个态。
    label: hasMainEntity
      ? isAvailableMode
        ? mode === 'offline' && deviceKind === 'playstation'
          ? '休眠 / 关闭'
          : MODE_LABELS[mode]
        : '状态不可用'
      : '尚未选择主实体',
    color: MODE_COLORS[mode],
  }
}

/** 舞台图标用的指示灯视图（`gameConsoleIndicator`）：仅选了主实体且可用时显示，状态取归一后的 mode。 */
export function gameConsoleIndicator(gameConfig: any, stateSource: any = {}) {
  const consoleState = gameConsoleState(gameConfig, stateSource)
  return {
    ...consoleState,
    visible: !!gameConfig?.mainEntityId && consoleState.available,
    status: consoleState.mode,
    steady: true,
  }
}

/**
 * 生成一条主机控制指令（`turn_on` / `turn_off` / `select_source`）。
 *
 * `enabled` 同时校验：类型是 PlayStation（只有它有 `supported_features`）、实体可用、
 * 对应位图位已打开、本次调用没有多余参数、以及「开关」方向与当前状态相反。
 */
export function gameConsoleCommand(
  gameConfig: any,
  stateSource: any,
  service: any,
  serviceData: Record<string, any> = {},
) {
  const consoleState = gameConsoleState(gameConfig, stateSource),
    featureBit = ({ turn_on: 0x80, turn_off: 0x100, select_source: 0x800 } as Record<string, number>)[service],
    hasValidData =
      service === 'select_source'
        ? serviceData && Object.keys(serviceData).length === 1 && consoleState.sources.includes(serviceData.source)
        : serviceData && Object.keys(serviceData).length === 0
  return {
    enabled:
      consoleState.kind === 'playstation' &&
      consoleState.available &&
      !!(featureBit && consoleState.features & featureBit) &&
      hasValidData &&
      (service === 'turn_on' ? !consoleState.on : consoleState.on),
    command: {
      entityId: gameConfig.mainEntityId,
      domain: 'media_player',
      service: service,
      data: serviceData,
      deviceKind: 'game-console',
    },
  }
}

/** 主实体类型校验：PS 必须是 `media_player.*`，Switch 必须是 `sensor.*`。 */
export function gameMainEntityAllowed(deviceKind: any, entityEntry: any): boolean {
  const entityId = entityEntry?.entityId || entityEntry?.entity_id || ''
  return deviceKind === 'playstation'
    ? entityId.startsWith('media_player.')
    : deviceKind === 'switch-console' && entityId.startsWith('sensor.')
}

/**
 * 从实体目录里挑默认主实体：唯一候选才自动选中，多个候选时留空让用户自己选。
 */
export function preferredGameMainEntity(deviceKind: any, entityEntries: any[] = []): string {
  const candidates = entityEntries.filter((entityEntry: any) => gameMainEntityAllowed(deviceKind, entityEntry)),
    preferred =
      deviceKind === 'playstation'
        ? candidates.filter((entityEntry: any) => entityEntry.platform === 'ps4')
        : candidates.filter(
            (entityEntry: any) =>
              Object.hasOwn(entityEntry.attributes || {}, 'Status') ||
              /^switch_profile_/.test(entityEntry.uniqueId || entityEntry.unique_id || ''),
          )
  return preferred.length === 1
    ? preferred[0].entityId
    : deviceKind === 'playstation' && candidates.length === 1
      ? candidates[0].entityId
      : ''
}

/**
 * 设备档案统一由 `device-profiles` 提供；这里只保留 3D 场景需要的
 * 默认高度与状态灯开关，避免前后端/各面板各写一份白名单。
 */
const GENERIC_DEVICE_PROFILES = Object.freeze(
  Object.fromEntries(
    Object.entries(DEVICE_PROFILE_TABLE).map(([deviceKind, profile]) => [
      deviceKind,
      Object.freeze({
        ...profile,
        icon: profile.icon || 'mdi:devices',
        height: profile.height ?? 0.9,
        statusIndicator: profile.statusIndicator !== false,
      }),
    ]),
  ),
)
export const GENERIC_DEVICE_KINDS = Object.freeze(Object.keys(GENERIC_DEVICE_PROFILES)),
  isGenericDeviceKind = (candidateKind: any) => Object.hasOwn(GENERIC_DEVICE_PROFILES, candidateKind),
  genericDeviceProfile = (requestedKind: any) =>
    isGenericDeviceKind(requestedKind) ? (GENERIC_DEVICE_PROFILES as any)[requestedKind] : null
export function genericDeviceMetadata(placements: any[] = []) {
  return Object.fromEntries(
    GENERIC_DEVICE_KINDS.map((deviceKind) => {
      const deviceProfile = genericDeviceProfile(deviceKind)
      return [
        deviceProfile.collection,
        placements
          .filter((placement) => (deviceProfile.modelTypes || [deviceProfile.modelType]).includes(placement.type))
          .map((entry, entryIndex) => ({
            id: entry.id,
            type: entry.type,
            remark: normalizeModelRemark(entry.remark),
            name:
              entry.name || (deviceProfile.modelLabels?.[entry.type] || deviceProfile.label) + ' ' + (entryIndex + 1),
            x: entry.x,
            y: entry.y,
            height:
              (Number(entry.elevation) || 0) +
              (Number(entry.height) || deviceProfile.height) * (deviceKind === 'smallcar' ? 1 : 0.5) +
              (deviceKind === 'smallcar' ? 0.25 : 0),
          })),
      ]
    }),
  )
}
