import { lampItemTypeSet } from '../items/item-catalog'
import { type StudioAppContext } from '../app/app-context'
import { type StudioAppRuntime } from '../app/runtime/contract'
import { beginViewportTransition } from '@/studio/shared/viewport-transition'
import { requestInteraction3dAccess } from '@/studio/bridge/bridge'
import { syncNaturalPhaseControls } from './natural-phase-controls'
import { openInteraction3dRangeEditor } from '@/studio/runtime/config/range-dialog'
import {
  STUDIO_RANGE_SCENE_ID,
  acceptSharedLightRangePayload,
  studioLightRangeChannel,
} from '@/studio/shared/scene/studio-light-ranges'

export function lightSignatureOf(lightList: any) {
  let lightListSpotLightCount = 0,
    rectAreaLightCount = 0,
    pointLightCount = 0,
    otherLightCount = 0
  for (const lightListLightEntry of lightList)
    lightListLightEntry.isSpotLight
      ? (lightListSpotLightCount += 1)
      : lightListLightEntry.isRectAreaLight
        ? (rectAreaLightCount += 1)
        : lightListLightEntry.isPointLight
          ? (pointLightCount += 1)
          : (otherLightCount += 1)
  return lightListSpotLightCount + ':' + rectAreaLightCount + ':' + pointLightCount + ':' + otherLightCount
}

export function classifyLightingScope(appCtx: StudioAppContext, lightSelectionList: any) {
  if (!lightSelectionList.length) return null
  if (
    lightSelectionList.every((archElementCheck: any) =>
      ['wall', 'door', 'window', 'railing'].includes(archElementCheck.kind),
    )
  )
    return 'architecture'
  if (lightSelectionList.some((nonItemCheck: any) => nonItemCheck.kind !== 'item')) return 'all'
  const lightSelectionIdSet = new Set(lightSelectionList.map((lightSelectionIdEntry: any) => lightSelectionIdEntry.id)),
    lightSelectedItems = appCtx.studioState.items.filter((lightSelectedRef) =>
      lightSelectionIdSet.has(lightSelectedRef.id),
    )
  if (!lightSelectedItems.length) return null
  const lightFixtureItems = lightSelectedItems.filter(
    (lightFixtureRef) => !lampItemTypeSet.has(lightFixtureRef.type) || lightFixtureRef.type === 'striplight',
  )
  if (!lightFixtureItems.length) return null
  const lampFixtureCount = lightFixtureItems.filter((lampFixtureRef) => lampItemTypeSet.has(lampFixtureRef.type)).length
  return lampFixtureCount === lightFixtureItems.length ? 'lights' : lampFixtureCount === 0 ? 'items' : 'all'
}

/** 3D 预览的**光影模式切换行**与**单件柔光范围内联入口**。关键行为：切到标准光影时必须**隐藏**逐灯入口，而不是留着按钮点了没反应。 */

/** 光影模式。与后端 `lightingMode` 白名单同口径。 */
type StageLightingMode = 'standard' | 'region'

/** `lightingModeVersion`：上游每次切换 +1，用于让旧组件知道要迁移。 */
const LIGHTING_MODE_VERSION = 2

/** 覆盖表里一条分区描述（只读用到的字段）。 */
type OverrideEntry = { adjusted?: boolean } | undefined

type FixtureLightingHost = {
  /** 当前光影模式。 */
  lightingMode: StageLightingMode
  /** 整行隐藏（嵌入舞台 / 自动导图）。 */
  hideModeRow?: boolean
  /** 当前选中的物品（非灯具传 `null`）。 */
  fixture: { id?: string; type?: string } | null
  /** 是否是灯具（由目录判定，避免这里重复一份类型表）。 */
  isLamp: boolean
  /** 该灯的柔光覆盖（`lightRegionOverrides[floorId|fixtureId]`）。 */
  override?: OverrideEntry
  /** 切光影模式。 */
  setLightingMode: (mode: StageLightingMode, version: number) => void
  /** 打开光区编辑器并定位到该灯。 */
  editFixtureRange: (fixtureId: string) => void
}

const ROW_ID = 'drawing-lighting-row'
const FIXTURE_ROW_ID = 'drawing-fixture-lighting'
const STATUS_ID = 'drawing-fixture-range-status'
const EDIT_ID = 'edit-drawing-fixture-range'
const BOUND_FLAG = 'lightingRowBound'

/** 一次同步的**纯判定结果**（可脱离 DOM 断言）。 */
type FixtureLightingView = {
  /** 光影模式行是否显示（常显）。 */
  showModeRow: boolean
  /** 逐灯柔光入口是否显示。 */
  showFixtureRow: boolean
  /** 状态文案；不显示时为 `null`。 */
  statusLabel: string | null
}

/** 纯判定：给定模式与选中件，算出两行该不该显示。与 DOM 分离的原因：宿主里没有 `document`（单测 / SSR 预处理）时也要能验证「标准光影下逐灯入口必须消失」这条规则 —— 它错的表现是「按钮还在、点了没反应」。 */
function fixtureLightingView(host: FixtureLightingHost): FixtureLightingView {
  const showModeRow = host.hideModeRow !== true,
    showFixtureRow = showModeRow && host.lightingMode === 'region' && host.isLamp && Boolean(host.fixture?.id)
  return {
    showModeRow,
    showFixtureRow,
    statusLabel: showFixtureRow ? (host.override?.adjusted ? '柔光覆盖 · 已调整' : '柔光覆盖 · 自动') : null,
  }
}

/** 同步两行的显隐与高亮，并（首次）绑定点击。返回 `true` 表示「当前有逐灯柔光入口」——宿主据此决定是否保留属性栏那一行空间。 */
function syncFixtureLightingRow(host: FixtureLightingHost): boolean {
  const view = fixtureLightingView(host)
  if (typeof document === 'undefined') return view.showFixtureRow
  const modeRow = document.getElementById(ROW_ID)
  if (modeRow) {
    modeRow.hidden = !view.showModeRow
    // 上游用 `body` 上的类把「已切到柔光」传到画布（墙面/地面着色据此微调）。行被隐藏时（舞台 / 自动导图）不能带这个类：那两个宿主没有「切光影」这回事，类名却会照常改掉墙面着色，等于用一个看不见的开关改了导出结果。
    document.body.classList.toggle('is-region-lighting', view.showModeRow && host.lightingMode === 'region')
  }
  paintLightingModeButtons(host.lightingMode)

  const fixtureRow = document.getElementById(FIXTURE_ROW_ID)
  if (fixtureRow) fixtureRow.hidden = !view.showFixtureRow
  if (!view.showFixtureRow) return false

  const status = document.getElementById(STATUS_ID)
  if (status) status.textContent = view.statusLabel ?? ''
  bindOnce(host)
  return true
}

/** 分段按钮：`aria-pressed` 同时驱动样式与读屏。 */
function paintLightingModeButtons(mode: StageLightingMode): void {
  const row = document.getElementById(ROW_ID)
  if (!row) return
  for (const button of row.querySelectorAll<HTMLButtonElement>('[data-drawing-lighting]')) {
    const pressed = button.dataset.drawingLighting === mode
    button.classList.toggle('active', pressed)
    button.setAttribute('aria-pressed', String(pressed))
  }
}

/** 最近一次同步的宿主。点击时读**当时**的宿主而不是绑定时闭包里的快照：宿主每次同步都会传新对象，闭包上的旧宿主会让按钮操作读到过期的选中件 / 过期模式。 */
const bound: { host: FixtureLightingHost | null } = { host: null }

/** 事件只绑一次。 */
function bindOnce(host: FixtureLightingHost): void {
  bound.host = host
  const editButton = document.getElementById(EDIT_ID)
  if (editButton && editButton.dataset[BOUND_FLAG] !== '1') {
    editButton.dataset[BOUND_FLAG] = '1'
    editButton.addEventListener('click', () => {
      const current = bound.host
      const fixtureId = current?.fixture?.id
      if (current && fixtureId) current.editFixtureRange(fixtureId)
    })
  }
}

/** 「标准光影 / 轻量柔光」切换的**安装层**。 */

/** 只读草稿模式的宿主。两个嵌入标志是可选字段：`applyLoadedDraft` 与 `installLightingRow` 传进来的对象（deps / runtime）字段名不同，任一为真都算「不该出现这行」。 */
type LightingModeHost = {
  appCtx: {
    studioState?: { settings?: { lightingMode?: unknown } } | null
    previewLightingMode?: unknown
    isMaterialPrecompilePending?: unknown
  }
  isEmbedStageMode?: unknown
  isEmbeddedStage?: unknown
  isAutoDiagramEmbed?: unknown
}

/** 从草稿里读当前模式（缺省标准光影）。 */
function readDraftLightingMode(host: LightingModeHost): StageLightingMode {
  const settings = host.appCtx?.studioState?.settings as { lightingMode?: unknown } | undefined
  return settings?.lightingMode === 'region' ? 'region' : 'standard'
}

/** 当前**管线**模式。与草稿字段分开：切换失败时只回滚草稿，管线另有一套状态。 */
function liveLightingMode(host: LightingModeHost): StageLightingMode {
  return host.appCtx?.previewLightingMode === 'region' ? 'region' : 'standard'
}

/** 重建排在 rAF 里；再排一次渲染，让切换结果**立刻**可见。 */
function renderAfterRebuild(runtime: StudioAppRuntime): void {
  if (typeof window === 'undefined') return
  window.requestAnimationFrame(() => runtime.renderStudioFrame?.())
}

/** 嵌入舞台与自动导图里没有「切光影」这回事（上游 `B || Me`）。 */
function rowShouldHide(host: LightingModeHost): boolean {
  return host.isEmbedStageMode === true || host.isEmbeddedStage === true || host.isAutoDiagramEmbed === true
}

/** 应用一次模式切换。顺序不能变：先写 `appCtx.previewLightingMode`（灯光构建时读它决定是否注册），再换管线，最后重建 —— 反过来的话新灯光会注册到旧控制器上，而旧控制器随即被销毁。 */
function applyPreviewLightingMode(runtime: StudioAppRuntime, mode: StageLightingMode): void {
  const settings = runtime.appCtx.studioState?.settings as
    | { lightingMode?: StageLightingMode; lightingModeVersion?: number }
    | undefined
  if (!settings) return
  const previousMode = liveLightingMode(runtime)
  if (previousMode === mode) return
  // 面板开着切到柔光时先按上游 `Qc()` 关闭并还原基础光，避免浮层留在柔光画面上。
  if (runtime.baseLightControlsElement && !runtime.baseLightControlsElement.hidden) runtime.openLightingDialog?.()
  settings.lightingMode = mode
  settings.lightingModeVersion = LIGHTING_MODE_VERSION
  runtime.appCtx.previewLightingMode = mode
  try {
    // `render: false`：换完管线立刻整场景重建，中间那一帧还没有灯注册进新控制器（区域模式下是整片发灰）—— 上游 `wh()` 在同一任务里紧接 `Jn()`，同样不渲染。
    runtime.appCtx.applyLightingPipeline?.(mode, { render: false })
    // 整场景重建（不是分 scope 调两次）：灯光要重新注册到新控制器，受光面材质也被换过，分两次会跑两遍材质预编译。上游 `F8` 同样是「换管线 + 重建预览」。
    runtime.requestSceneRebuild({ force: true, preserveLightCache: false })
    renderAfterRebuild(runtime)
  } catch (switchError) {
    settings.lightingMode = previousMode
    runtime.appCtx.previewLightingMode = previousMode
    try {
      runtime.appCtx.applyLightingPipeline?.(previousMode, { render: false })
      runtime.requestSceneRebuild({ force: true, preserveLightCache: false })
      renderAfterRebuild(runtime)
    } catch (revertError) {
      // 回滚也失败：管线已经处于不可用状态，只能把两段原因都留给现场排查。
      if (typeof window !== 'undefined') {
        window.HomeOSLog?.error?.(revertError, { phase: 'studio-lighting-mode-revert' })
      }
    }
    syncLightingRow(runtime)
    throw switchError
  }
  runtime.markDocumentDirty()
  syncLightingRow(runtime)
}

/** 绘制页共享柔光范围的单调版本状态（对齐上游 `sf`）：PATCH 成功 / 广播收到后按 revision 采纳。 */
const sharedLightRangeState: { current: { revision: number; overrides: Record<string, any> } | null } = {
  current: null,
}

/** 当前草稿 revision（用于过滤过期的共享广播）。 */
function draftRevisionOf(appCtx: any): number {
  const revision = Number(appCtx?.loadedDraft?.revision ?? appCtx?.studioState?.revision ?? 0)
  return Number.isFinite(revision) && revision > 0 ? Math.trunc(revision) : 0
}

/** 当前生效的柔光覆盖：共享 PATCH 回执不比草稿旧时以它为准，否则读草稿场景（对齐上游 `ux()`）。 */
export function resolveAuthoringLightRanges(appCtx: any): Record<string, any> {
  const shared = sharedLightRangeState.current
  if (shared && shared.revision >= draftRevisionOf(appCtx)) return shared.overrides
  const fromDraft = appCtx?.loadedDraft?.scene?.lightRegionOverrides
  if (fromDraft && typeof fromDraft === 'object' && !Array.isArray(fromDraft)) return fromDraft
  const fromProject = appCtx?.studioProject?.lightRegionOverrides
  if (fromProject && typeof fromProject === 'object' && !Array.isArray(fromProject)) return fromProject
  return {}
}

/** 在当前楼层（或任意楼层）里按 id 找选中的物件。 */
function findAuthoringItem(appCtx: any, itemId: string): any {
  const floors = Array.isArray(appCtx?.studioProject?.floors) ? appCtx.studioProject.floors : []
  const activeFloorId = String(appCtx?.activeFloorId || '')
  const floorOrder = [
    ...floors.filter((floor: any) => floor?.id === activeFloorId),
    ...floors.filter((floor: any) => floor?.id !== activeFloorId),
  ]
  for (const floor of floorOrder) {
    const items = floor?.scene?.items
    if (!Array.isArray(items)) continue
    const found = items.find((item: any) => String(item?.id) === itemId)
    if (found) return found
  }
  return null
}

/** 同步逐灯柔光入口与状态文案（对齐上游 `cx()`）。 */
export function syncFixtureRangeLighting(appCtx: any): void {
  if (typeof document === 'undefined' || !appCtx) return
  const fixtureRow = document.getElementById(FIXTURE_ROW_ID)
  if (!fixtureRow) return
  const mode = readDraftLightingMode({ appCtx })
  const selected = appCtx.selectedItem
  const hasMultiSelection = Array.isArray(appCtx.selectedItems) && appCtx.selectedItems.length > 0
  const selectedItem =
    !hasMultiSelection && selected?.kind === 'item' ? findAuthoringItem(appCtx, String(selected.id ?? '')) : null
  const isLamp = !!selectedItem && lampItemTypeSet.has(String(selectedItem.type))
  const showFixtureRow = mode === 'region' && !rowShouldHide({ appCtx }) && isLamp && Boolean(selectedItem?.id)
  fixtureRow.hidden = !showFixtureRow
  if (!showFixtureRow) return
  const overrides = resolveAuthoringLightRanges(appCtx)
  const floorId = String(appCtx.activeFloorId || '')
  const entry = overrides[JSON.stringify([floorId, String(selectedItem.id)])]
  const status = document.getElementById(STATUS_ID)
  if (status) status.textContent = entry ? '柔光覆盖 · 已调整' : '柔光覆盖 · 自动'
  syncFixtureRangeButton(appCtx)
}

function syncFixtureRangeButton(appCtx: any): void {
  const button = document.getElementById(EDIT_ID)
  if (!button) return
  bound.host = {
    lightingMode: readDraftLightingMode({ appCtx }),
    hideModeRow: rowShouldHide({ appCtx }),
    fixture: appCtx?.selectedItem?.kind === 'item' ? { id: String(appCtx.selectedItem.id) } : null,
    isLamp: true,
    override: undefined,
    setLightingMode: () => {},
    editFixtureRange: () => {},
  }
}

/** 把共享柔光结果应用到绘制页 3D 预览（对齐上游 `_f()`）；无 payload 时按当前草稿 / 回执刷新。 */
export function applySharedLightRangeUpdate(runtime: any, payload: any = null) {
  const appCtx = runtime?.appCtx
  if (!appCtx) return
  if (payload) {
    const accepted = acceptSharedLightRangePayload(
      Math.max(draftRevisionOf(appCtx), sharedLightRangeState.current?.revision ?? 0),
      payload,
    )
    if (!accepted) return
    sharedLightRangeState.current = accepted
  }
  if (readDraftLightingMode(runtime) !== 'region') return
  const overrides = structuredClone(resolveAuthoringLightRanges(appCtx))
  appCtx.regionLightController?.setOverrides?.(overrides)
  runtime.refreshSceneRender?.({})
  runtime.renderStudioFrame?.()
  syncFixtureRangeLighting(appCtx)
}

let sharedLightRangeChannelHandle: BroadcastChannel | null = null
let isOpeningRangeEditor = false

/** 打开绘制页的柔光范围编辑弹窗（对齐上游 `Ob()`）。 */
async function openAuthoringLightRangeEditor(runtime: StudioAppRuntime, trigger: HTMLElement | null) {
  if (isOpeningRangeEditor || typeof document === 'undefined') return
  const appCtx = runtime.appCtx as any
  if (!appCtx?.studioProject || readDraftLightingMode(runtime) !== 'region') return
  const floors = Array.isArray(appCtx.studioProject.floors) ? appCtx.studioProject.floors : []
  const hasLamp = floors.some(
    (floor: any) =>
      Array.isArray(floor?.scene?.items) &&
      floor.scene.items.some((item: any) => lampItemTypeSet.has(String(item.type))),
  )
  if (!hasLamp) {
    runtime.showToast?.('请先放置筒灯、吸顶灯或灯带。', 'warning')
    return
  }
  const selectedItem =
    appCtx.selectedItem?.kind === 'item' ? findAuthoringItem(appCtx, String(appCtx.selectedItem.id ?? '')) : null
  const fixtureId = selectedItem && lampItemTypeSet.has(String(selectedItem.type)) ? String(selectedItem.id) : undefined
  const floorSelection = String(appCtx.activeFloorId || '')
  isOpeningRangeEditor = true
  const release = () => {
    isOpeningRangeEditor = false
    trigger?.isConnected && trigger.focus()
  }
  try {
    await requestInteraction3dAccess()
    if (!appCtx.studioProject) return
    await runtime.flushAutosave?.()
    if (!appCtx.studioProject?.floors?.length) {
      release()
      return
    }
    if (appCtx.isSceneDirty === true) throw new Error('请先完成户型保存，再打开轻量柔光预览。')
    await openInteraction3dRangeEditor({
      component: {
        id: 'studio-light-ranges',
        properties: {
          sceneId: STUDIO_RANGE_SCENE_ID,
          sceneStyle: appCtx.sceneStyle,
          floorSelection,
          lightingModeVersion: LIGHTING_MODE_VERSION,
        },
      },
      fixtureId,
      onSharedSave(savedPayload: any) {
        applySharedLightRangeUpdate(runtime, savedPayload)
        runtime.showToast?.('柔光范围已保存到户型，使用此户型的轻量柔光控件会同步。', 'success')
      },
      onClose: release,
    })
  } catch (openError: any) {
    release()
    runtime.showToast?.(openError?.message || '轻量柔光预览暂时无法打开。', 'error')
  }
}

/** 同步按钮选中态（`aria-pressed` 同时驱动样式与读屏）。 */
export function syncLightingRow(runtime: LightingModeHost): void {
  const mode = readDraftLightingMode(runtime)
  const hidden = rowShouldHide(runtime)
  syncFixtureLightingRow({
    lightingMode: mode,
    hideModeRow: hidden,
    fixture: null,
    isLamp: false,
    override: undefined,
    setLightingMode: () => {},
    editFixtureRange: () => {},
  })
  if (typeof document !== 'undefined') {
    // 与上游 `uh()` 一致：「进阶设置」只在标准光影下出现，「调整柔光范围」只在轻量柔光下出现，两者互斥。
    const baseLightButton = document.getElementById('open-base-lighting')
    if (baseLightButton) baseLightButton.hidden = hidden || mode === 'region'
    const openButton = document.getElementById('open-drawing-light-ranges')
    if (openButton) openButton.hidden = hidden || mode !== 'region'
    document.body.classList.toggle('studio-region-preview', !hidden && mode === 'region')
  }
  if ((runtime as any).appCtx) {
    syncFixtureRangeLighting((runtime as any).appCtx)
    syncNaturalPhaseControls(runtime as never)
  }
}

/** 等下一帧画完再执行切换重活。 */
function runAfterPaint(runHeavyWork: () => void): void {
  // 隐藏页签里 rAF 根本不触发：此时不排队，直接干活（否则切完去看别的标签页，回来才发现光影没切）。
  if (typeof window === 'undefined' || document.hidden) {
    runHeavyWork()
    return
  }
  window.requestAnimationFrame(() => window.setTimeout(runHeavyWork, 0))
}

/** 安装点击绑定（只绑一次）。不用 `bindStudioChrome` 转发：那个入口的 import 已经很多，而这里只多一处 DOM 事件，放在 boot 的装配段更直接。 */
export function installLightingRow(runtime: StudioAppRuntime): void {
  const row = document.getElementById(ROW_ID)
  if (!row || row.dataset.lightingRowBound === '1') return
  row.dataset.lightingRowBound = '1'
  const openRangeButton = document.getElementById('open-drawing-light-ranges')
  if (openRangeButton && openRangeButton.dataset.rangeEntryBound !== '1') {
    openRangeButton.dataset.rangeEntryBound = '1'
    openRangeButton.addEventListener('click', () => void openAuthoringLightRangeEditor(runtime, openRangeButton))
  }
  const editFixtureRangeButton = document.getElementById(EDIT_ID)
  if (editFixtureRangeButton && editFixtureRangeButton.dataset.rangeEntryBound !== '1') {
    editFixtureRangeButton.dataset.rangeEntryBound = '1'
    editFixtureRangeButton.addEventListener(
      'click',
      () => void openAuthoringLightRangeEditor(runtime, editFixtureRangeButton),
    )
  }
  if (!sharedLightRangeChannelHandle && !rowShouldHide(runtime)) {
    sharedLightRangeChannelHandle = studioLightRangeChannel()
    sharedLightRangeChannelHandle?.addEventListener('message', ({ data }: MessageEvent) => {
      applySharedLightRangeUpdate(runtime, data)
    })
  }
  row.addEventListener('click', (clickEvent) => {
    const target = clickEvent.target
    const button = target instanceof Element ? target.closest<HTMLElement>('[data-drawing-lighting]') : null
    const requested = button?.dataset.drawingLighting
    if (requested !== 'standard' && requested !== 'region') return
    // 判据用**当前管线**而不是草稿字段：切换失败时草稿会被回滚，两者一旦不同步，按草稿判会把「点高亮的那个按钮」直接吞掉（看着像点了没反应）。
    if (liveLightingMode(runtime) === requested) return
    // 上一次切换的重建还在排队：再排一次就是两轮全场景重建（两轮 shader 重编）。只挡这不到一帧的窗口，不做长时间禁用 —— 冻结期内按钮仍然可点，代价由用户在冻结结束后点到的那一下承担，和上游一致。
    if (row.dataset.lightingPending === '1' || runtime.appCtx.isMaterialPrecompilePending === true) return
    // 乐观上屏：先在当前任务里把选中态写上，重活推到绘制之后。不能**顺手改 `previewLightingMode` —— 那是「当前管线」，`applyPreviewLightingMode` 靠它判断上一模式（相同就直接返回），提前改会让真正的切换被当成空操作。
    row.dataset.lightingPending = '1'
    paintLightingModeButtons(requested)
    runAfterPaint(() => {
      delete row.dataset.lightingPending
      const transitionEnd = beginViewportTransition(
        runtime.selectElement?.('#preview-3d') as HTMLElement | null,
        requested === 'region' ? '正在切换到轻量柔光…' : '正在切换到标准光影…',
        { minVisibleMs: 300 },
      )
      try {
        applyPreviewLightingMode(runtime, requested)
      } catch (switchError) {
        // `applyPreviewLightingMode` 内部已回滚管线与草稿；这里只补按钮的最终态。
        syncLightingRow(runtime)
        transitionEnd()
        throw switchError
      }
      transitionEnd()
    })
  })
  syncLightingRow(runtime)
}
