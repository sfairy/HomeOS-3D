import { shellConfirm } from '@/studio/platform/shell-chrome'

interface BindingRepairIssue {
  componentId?: string
  componentLabel?: string
  label?: string
  reason?: string
  /** 自动修复项的动作说明（如 deviceName 截断）。 */
  action?: string
  /** 服务端给出的配置路径：`['devices', 'lights', 'entityId']`。 */
  path?: unknown[]
  /** 服务端标记「只能人工处理」。缺省视为可自动修复。 */
  manual?: boolean
  /** 修复类别：`deviceName` 表示 HA 设备显示名超长，应用时截断保存。 */
  kind?: string
  [key: string]: any
}

/** 检查器折叠组：key 与 `appendInspectorGroup` 的 groupKey 一致。 */
const INSPECTOR_GROUP_LABELS: Readonly<Record<string, string>> = Object.freeze({
  layout: '户型与布局',
  devices: '设备配置',
  // 「默认显示」不再是独立分组，已并入「户型与布局」组内的同名子段。
  defaults: '户型与布局 → 默认显示',
  appearance: '画面效果',
})

/** 顶层配置键 → 上游检查器里的完整路径文案（`binding-repair.js` 的 `B` 表）。 */
const CONFIG_PATH_TRAILS: Readonly<Record<string, string>> = Object.freeze({
  sceneId: '户型与布局',
  layoutMode: '户型与布局',
  backgroundVisible: '户型与布局',
  sceneStyle: '户型与布局',
  backgroundTheme: '户型与布局',
  warmBackgroundTheme: '户型与布局',
  wallOpacity: '户型与布局',
  backgroundMotion: '户型与布局',
  lights: '设备配置 → 配置灯光',
  lightRegionOverrides: '设备配置 → 配置灯光',
  lightCombinations: '设备配置 → 配置灯光 → 灯光组合',
  environment: '设备配置 → 配置环境',
  devices: '设备配置 → 配置设备',
  security: '设备配置 → 配置安防',
  weather: '天气效果',
  navigationDefaults: '默认显示',
  navigation: '视角与导航',
  camera: '视角与导航',
  floorCameras: '视角与导航',
  floorNumbers: '视角与导航',
  uniformOverviewStack: '视角与导航',
  floorGap: '视角与导航',
  floorSelection: '视角与导航',
  popupLayout: '弹窗大小与位置',
  popupOpacity: '弹窗大小与位置',
  interaction: '交互行为',
  viewGesturesEnabled: '交互行为',
  autoRotate: '交互行为',
  idleHideIcons: '交互行为',
  idleExitFocus: '交互行为',
  hideIconsWhileRotating: '交互行为',
  pageBehaviors: '交互行为',
  behaviorScope: '交互行为',
  label: '基础 → 备注',
  instanceName: '基础',
  lightingMode: '画面效果',
  renderScale: '画面效果',
  motionRenderScale: '画面效果',
  groundReflection: '画面效果',
  focusVignetteStrength: '画面效果',
  pageDimStrength: '默认显示',
  pageSaturation: '默认显示',
  dimStrength: '设备配置 → 配置环境',
  baseLighting: '户型与布局 → 户型渲染',
  baseLightingByTheme: '户型与布局 → 户型渲染',
})

/** 分组内的分区标题（上游文案，用于拼「设备配置 → 配置灯光」）。 */
const INSPECTOR_SECTION_LABELS: Readonly<Record<string, string>> = Object.freeze({
  airConditioners: '空调/出风口',
  heatingBoilers: '取暖壁挂炉',
  airPurifiers: '空气净化器',
  temperatureHumidity: '环境标签',
  fans: '风扇',
  exhaustFans: '排气扇',
  waterHeaters: '热水器',
  airers: '晾衣架',
  curtains: '窗帘',
  curtainGroups: '窗帘组合',
  windowOpeners: '开窗器',
  doorOpeners: '开门器',
  cameras: '摄像头',
  locks: '门锁',
  windows: '窗扇',
  alarms: '报警卡片',
  presenceSensors: '人体传感器',
  vacuums: '扫地机',
  speakers: '智能音响',
  nas: 'NAS',
  computers: '电脑',
  televisions: '电视',
  lights: '配置灯光',
  environment: '配置环境',
  devices: '配置设备',
  security: '配置安防',
  vacuum: '配置扫地机',
  rendering: '户型渲染',
  navigation: '视角与导航',
})

/** 字段标题：只收容易出错的几个，缺省不拼（宁可少一段也不给错名字）。 */
const INSPECTOR_FIELD_LABELS: Readonly<Record<string, string>> = Object.freeze({
  temperatureEntityId: '温度实体',
  humidityEntityId: '湿度实体',
  formaldehydeEntityId: '甲醛实体',
  pm25EntityId: 'PM2.5 实体',
  pm10EntityId: 'PM10 实体',
  co2EntityId: 'CO₂ 实体',
  tvocEntityId: 'TVOC 实体',
  aqiEntityId: 'AQI 实体',
  illuminanceEntityId: '光照实体',
  batteryEntityId: '电量实体',
  deviceName: '设备显示名',
  deviceId: '绑定设备',
  modelId: '关联模型',
  extraControls: '附加功能',
  extraDevices: '弹窗关联设备',
  entityId: '绑定实体',
  entityIds: '绑定实体',
  floorHeating: '地暖动画来源',
  airflowEntityId: '出风动画来源',
  airflowSourceId: '出风动画来源',
  floorGap: '楼层间距',
  floorId: '楼层',
  focusCamera: '聚焦视角',
  columns: '排列列数',
  size: '大小',
  icon: '图标',
  opacity: '不透明度',
  height: '高度',
  // 增补：这些字段在「可以应用的修复 / 需要手动处理」里最常出现，少一个就会让提示指向一个笼统的「3D 控件设置」，用户找不到入口。
  remark: '备注',
  displayName: '设备显示名',
  room: '楼层',
  sourceEntityId: '绑定设备',
  powerEntityId: '电量实体',
  lightEntityId: '光照实体',
  popupDeviceId: '弹窗关联设备',
  alarmCard: '报警卡片',
  masterCard: '主控卡片',
  thermostatCard: '温控卡',
  airConditionerCard: '空调卡',
  curtainGroup: '窗帘组合',
  windowSash: '窗扇',
  openWindow: '开窗器控制',
  shutter: '开合类',
  // 门/窗的「控制侧」绑定单独成组，修复提示要说清是开门器而不是门磁。
  doorOpeners: '开门器',
  windows: '窗磁',
  presenceSensors: '人体传感器',
  brokenRelation: '失效关联',
})

/** 可被判为「3D 配置无效」的错误码（`isInteraction3dSaveFailure`）。 */
const INTERACTION3D_SAVE_FAILURE_CODES = Object.freeze(['INTERACTION3D_CONFIG_INVALID', 'STUDIO3D_BINDING_CONFLICT'])

/** 修复对话框与结果行的**全部文案**（`binding-repair.js`）。 */
const REPAIR_COPY = Object.freeze({
  titleRepair: '检查失效配置',
  titleCopy: '待复制控件中有失效配置',
  sectionAuto: '可以应用的修复',
  sectionCopy: '失效关联',
  sectionManual: '需要手动处理',
  confirmRepair: '移除列出的失效配置',
  confirmCopy: '移除失效项并继续复制',
  cancel: '取消，保留配置',
  returnEdit: '返回编辑',
  locate: '定位控件',
  applyListed: '应用列出的修复',
  repairAndSave: '修复并重新保存',
  resave: '重新保存',
  applyHint: '先确认要应用的修复，再按提示处理需要手动修改的设置。',
  hintManual: '处理办法',
  hintAuto: '将执行',
  itemFallback: '3D 控件设置',
  removeRelation: '移除这条关联，可在编辑器重新关联模型。',
  recheckSourceChanged: '请核对户型来源后重新检查。',
  retrySave: '当前草稿中的 3D 配置已通过检查，可以重试保存。',
  /** 检查入口的说明（在面板里说清「会列出什么」）。 */
  inspectIntro: '检查会列出这个仪表盘里受影响的 3D 控件、原因和处理办法。',
  /** 结果行（`editor.ts` 的 `.binding-repair-results`）。 */
  resultRepaired: (count: number) => `${count} 项修复，请点击顶部“保存”。`,
  resultManual: (count: number) => `${count} 项设置需要按检查提示手动处理。`,
  resultMixed: (removed: number, manual: number) => `${removed} 项修复，还有 ${manual} 项需要按检查提示手动处理。`,
})

/** 结果行文案（供 `editor.ts` 复用，避免它再写一份「N 项修复」）。 */
export function repairResultMessage(removedCount: number): string {
  return removedCount > 0 ? REPAIR_COPY.resultRepaired(removedCount) : '没有发现失效配置。'
}

/** 保存因「3D 配置无效」失败、而随后的检查又全部通过时的结果行（原文）。与 `repairResultMessage` 的区别：那句说「已经修好了 N 项」，这句说「草稿现在是干净的，可以直接重试保存」—— 用户此时要做的动作是重按保存，不是再检查一遍。 */
export const REPAIR_RETRY_SAVE_MESSAGE = '当前草稿中的 3D 配置已通过检查，可以重试保存。'

export function hasInteractionBindings(bindingTree: any): boolean {
  if (!bindingTree || typeof bindingTree !== 'object') return false
  if (bindingTree.type === 'interaction3d') return true
  return Object.values(bindingTree).some(hasInteractionBindings)
}

/** 失效项属于哪个检查器折叠组。返回 `null` 表示路径不在已知分组里：调用方不应据此跳转，只提示文案即可。 */
function bindingInspectorGroup(issue: BindingRepairIssue): string | null {
  const head = Array.isArray(issue?.path) ? String(issue.path[0] ?? '') : String(issue?.collection?.[0] ?? '')
  const trail = CONFIG_PATH_TRAILS[head]
  if (trail) {
    const groupLabel = trail.split(' → ')[0]
    return Object.entries(INSPECTOR_GROUP_LABELS).find(([, label]) => label === groupLabel)?.[0] ?? null
  }
  return head in INSPECTOR_GROUP_LABELS ? head : null
}

/** 「打开『设备配置 → 配置灯光 → 绑定实体』，重新选择或调整对应设置。」未知层级的处理：**跳过**而不是猜一个名字 —— 指错入口比不给入口更糟。 */
function configurationRepairHint(path: readonly unknown[] = []): string {
  const head = String(path[0] ?? '')
  const direct = CONFIG_PATH_TRAILS[head]
  const groupKey = bindingInspectorGroup({ path: [...path] })
  const group = direct || (groupKey && INSPECTOR_GROUP_LABELS[groupKey]) || '3D 控件设置'
  const section = distanceSectionLabel(path)
  const field = INSPECTOR_FIELD_LABELS[String(path.at(-1) ?? '')]
  // `基础 → 备注` 是上游的两段固定路径：分组本身就是「基础」时不再重复拼分组名。
  const trailParts = direct ? [direct] : [group, section]
  const trail = [...trailParts, field].filter((part, index, all) => !!part && all.indexOf(part) === index).join(' → ')
  return `打开「${trail}」，重新选择或调整对应设置。若窗口无法打开，可先撤销最近一次配置修改。`
}

function distanceSectionLabel(path: readonly unknown[]): string {
  const sectionKey = String(path[1] ?? '')
  return INSPECTOR_SECTION_LABELS[sectionKey] ?? ''
}

/** 保存失败是否是「3D 配置无效」。`422 + 文案前缀`（老后端没有登记错误码时的兜底，同样保留）。 */
export function isInteraction3dSaveFailure(error: any): boolean {
  if (!error) return false
  if (INTERACTION3D_SAVE_FAILURE_CODES.includes(String(error.code ?? error.detail?.code ?? ''))) return true
  return error.status === 422 && String(error.message ?? '').startsWith('3D 交互配置无效')
}

/** 一条失效项的一行文案：`客厅主灯 · 绑定实体：模型已删除`。 */
function issueLine(issue: BindingRepairIssue): string {
  return [String(issue.componentLabel || ''), String(issue.label || '')].filter(Boolean).join(' · ')
}

/** 一行失效项：标题行 + 原因 + 处理办法 + 路径 + （可选的）定位按钮。 */
function createIssueItem(
  issue: BindingRepairIssue,
  manual: boolean,
  locate?: (issue: BindingRepairIssue) => void,
): HTMLLIElement {
  const item = document.createElement('li')
  item.className = manual ? 'binding-repair-item is-manual' : 'binding-repair-item is-auto'
  const head = document.createElement('div')
  head.className = 'binding-repair-item-head'
  const line = document.createElement('strong')
  line.textContent = issueLine(issue) || REPAIR_COPY.itemFallback
  head.append(line)
  if (locate && issue.componentId) {
    const locateButton = document.createElement('button')
    locateButton.type = 'button'
    locateButton.className = 'binding-repair-locate'
    locateButton.textContent = REPAIR_COPY.locate
    locateButton.addEventListener('click', () => locate(issue))
    head.append(locateButton)
  }
  item.append(head)
  if (issue.reason) {
    const reason = document.createElement('p')
    reason.className = 'binding-repair-reason'
    reason.textContent = String(issue.reason)
    item.append(reason)
  }
  const hint = document.createElement('p')
  hint.className = 'binding-repair-hint'
  const hintLabel = document.createElement('span')
  hintLabel.textContent = manual ? REPAIR_COPY.hintManual : REPAIR_COPY.hintAuto
  const hintText = document.createElement('span')
  if (manual) {
    hintText.textContent =
      issue.path?.[0] === 'sceneId'
        ? REPAIR_COPY.recheckSourceChanged
        : configurationRepairHint(Array.isArray(issue.path) ? issue.path : [])
  } else {
    hintText.textContent = issue.action || REPAIR_COPY.removeRelation
  }
  hint.append(hintLabel, hintText)
  item.append(hint)
  if (manual && Array.isArray(issue.path) && issue.path.length) {
    const breadcrumb = document.createElement('small')
    breadcrumb.className = 'binding-repair-path'
    breadcrumb.textContent = issue.path
      .map((part) => (Number.isInteger(part) ? `第 ${(part as number) + 1} 项` : String(part)))
      .join(' / ')
    item.append(breadcrumb)
  }
  return item
}

/** 一段失效项清单；分组为空时不生成节点。 */
function createIssueSection(
  headingText: string,
  issues: BindingRepairIssue[],
  manual: boolean,
  locate?: (issue: BindingRepairIssue) => void,
): HTMLElement | null {
  if (!issues.length) return null
  const section = document.createElement('section')
  section.className = manual ? 'binding-repair-section is-manual' : 'binding-repair-section is-auto'
  const heading = document.createElement('div')
  heading.className = 'binding-repair-section-head'
  const sectionTitle = document.createElement('h3')
  sectionTitle.textContent = headingText
  const count = document.createElement('span')
  count.className = 'binding-repair-count'
  count.textContent = String(issues.length)
  heading.append(sectionTitle, count)
  const list = document.createElement('ul')
  list.className = 'binding-repair-list'
  for (const issue of issues) list.append(createIssueItem(issue, manual, locate))
  section.append(heading, list)
  return section
}

type RepairDialogParts = {
  overlay: HTMLDialogElement
  dialog: HTMLElement
  confirmButton: HTMLButtonElement | null
  saveButton: HTMLButtonElement | null
  cancelButton: HTMLButtonElement
  closeButton: HTMLButtonElement
}

const REPAIR_ICON_DANGER =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>'
const REPAIR_ICON_WARNING =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>'

function createRepairConfirmIcon(tone: 'danger' | 'warning'): HTMLDivElement {
  const icon = document.createElement('div')
  icon.className = tone === 'danger' ? 'native-confirm-icon is-danger' : 'native-confirm-icon is-warning'
  icon.setAttribute('aria-hidden', 'true')
  icon.innerHTML = tone === 'danger' ? REPAIR_ICON_DANGER : REPAIR_ICON_WARNING
  return icon
}

/** 组装对话框骨架（不含事件与返回值），把 DOM 细节从主流程里挪走。 */
function createRepairDialog({
  title,
  lead,
  issues,
  configurationIssues,
  mode,
  canSave,
  locate,
  tone,
}: {
  title: string
  lead: string
  issues: BindingRepairIssue[]
  configurationIssues: BindingRepairIssue[]
  mode?: string
  canSave?: boolean
  locate?: (issue: BindingRepairIssue) => void
  tone: 'danger' | 'warning'
}): RepairDialogParts {
  // 用原生 dialog.showModal()：复制控件等流程会先打开业务 modal，自建 overlay 进不了 top layer。
  const overlay = document.createElement('dialog')
  overlay.className = 'binding-repair-overlay'
  const dialog = document.createElement('div')
  dialog.className = 'binding-repair-dialog'
  dialog.setAttribute('role', 'document')
  dialog.setAttribute('aria-labelledby', 'binding-repair-dialog-title')
  dialog.setAttribute('aria-describedby', 'binding-repair-dialog-lead')
  const header = document.createElement('header')
  header.className = 'binding-repair-header native-confirm-main'
  const copy = document.createElement('div')
  copy.className = 'native-confirm-copy'
  const heading = document.createElement('h2')
  heading.id = 'binding-repair-dialog-title'
  heading.textContent = title
  const intro = document.createElement('p')
  intro.id = 'binding-repair-dialog-lead'
  intro.className = 'binding-repair-lead'
  intro.textContent = lead
  copy.append(heading, intro)
  const closeButton = document.createElement('button')
  closeButton.type = 'button'
  closeButton.className = 'native-confirm-close'
  closeButton.setAttribute('aria-label', '关闭')
  closeButton.textContent = '×'
  header.append(createRepairConfirmIcon(tone), copy, closeButton)
  const results = document.createElement('div')
  results.className = 'binding-repair-results'
  for (const section of [
    createIssueSection(mode === 'copy' ? REPAIR_COPY.sectionCopy : REPAIR_COPY.sectionAuto, issues, false, locate),
    createIssueSection(REPAIR_COPY.sectionManual, configurationIssues, true, locate),
  ]) {
    if (section) results.append(section)
  }
  const actions = document.createElement('div')
  actions.className = 'binding-repair-actions'
  const cancelButton = document.createElement('button')
  cancelButton.type = 'button'
  cancelButton.textContent = issues.length ? REPAIR_COPY.cancel : REPAIR_COPY.returnEdit
  let confirmButton: HTMLButtonElement | null = null
  if (issues.length) {
    confirmButton = document.createElement('button')
    confirmButton.type = 'button'
    confirmButton.className = 'native-confirm-danger'
    const hasDeviceName = issues.some((issue) => issue.kind === 'deviceName')
    confirmButton.textContent =
      mode === 'copy' ? REPAIR_COPY.confirmCopy : hasDeviceName ? REPAIR_COPY.applyListed : REPAIR_COPY.confirmRepair
  }
  let saveButton: HTMLButtonElement | null = null
  if (canSave && !configurationIssues.length) {
    saveButton = document.createElement('button')
    saveButton.type = 'button'
    saveButton.className = 'primary-action'
    saveButton.textContent = issues.length ? REPAIR_COPY.repairAndSave : REPAIR_COPY.resave
  }
  actions.append(cancelButton)
  if (confirmButton) actions.append(confirmButton)
  if (saveButton) actions.append(saveButton)
  dialog.append(header, results, actions)
  overlay.append(dialog)
  return { overlay, dialog, confirmButton, saveButton, cancelButton, closeButton }
}

type ConfirmResult = boolean | 'save'

/** 渲染失效项列表对话框，返回用户是否确认修复（或是否选择「修复并重新保存」）。 */
export async function confirmBindingRepair(
  issues: BindingRepairIssue[],
  {
    mode,
    signal,
    configurationIssues = [],
    canSave = false,
    locate,
  }: {
    mode?: string
    signal?: AbortSignal
    configurationIssues?: BindingRepairIssue[]
    canSave?: boolean
    locate?: (issue: BindingRepairIssue) => void
  } = {},
): Promise<ConfirmResult> {
  if (signal?.aborted) return false
  const autoIssues = (issues || []).filter((issue) => issue.manual !== true)
  const manualIssues = [...(configurationIssues || []), ...(issues || []).filter((issue) => issue.manual === true)]
  if (!autoIssues.length && !manualIssues.length && !canSave) return true
  const title = mode === 'copy' ? REPAIR_COPY.titleCopy : REPAIR_COPY.titleRepair
  const lead =
    mode === 'copy'
      ? `发现 ${autoIssues.length} 项失效配置。确认后从待复制的副本中移除，源控件保持原样。也可以取消后重新关联模型。`
      : autoIssues.length || manualIssues.length
        ? REPAIR_COPY.applyHint
        : REPAIR_COPY.retrySave
  if (typeof document === 'undefined') {
    const allIssues = [...autoIssues, ...manualIssues]
    return shellConfirm({
      title,
      message:
        lead +
        (allIssues.length
          ? '\n\n' + allIssues.map((issue) => issueLine(issue) + '：' + String(issue.reason || '')).join('\n')
          : ''),
      confirmLabel:
        mode === 'copy'
          ? REPAIR_COPY.confirmCopy
          : autoIssues.some((issue) => issue.kind === 'deviceName')
            ? REPAIR_COPY.applyListed
            : REPAIR_COPY.confirmRepair,
      cancelLabel: autoIssues.length ? REPAIR_COPY.cancel : REPAIR_COPY.returnEdit,
      tone: 'danger',
    })
  }
  const tone: 'danger' | 'warning' = autoIssues.length || mode === 'copy' ? 'danger' : 'warning'
  const { overlay, confirmButton, saveButton, cancelButton, closeButton } = createRepairDialog({
    title,
    lead,
    issues: autoIssues,
    configurationIssues: manualIssues,
    mode,
    canSave,
    locate,
    tone,
  })
  return new Promise<ConfirmResult>((resolve) => {
    const finish = (confirmed: ConfirmResult) => {
      signal?.removeEventListener('abort', onAbort)
      overlay.removeEventListener('keydown', onKeydown)
      overlay.removeEventListener('cancel', onCancel)
      overlay.removeEventListener('click', onBackdrop)
      if (overlay.open) overlay.close()
      overlay.remove()
      resolve(signal?.aborted ? false : confirmed)
    }
    const onAbort = () => finish(false)
    const onCancel = (event: Event) => {
      event.preventDefault()
      finish(false)
    }
    const onBackdrop = (event: MouseEvent) => {
      if (event.target === overlay) finish(false)
    }
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        finish(false)
      }
    }
    cancelButton.addEventListener('click', () => finish(false))
    closeButton.addEventListener('click', () => finish(false))
    confirmButton?.addEventListener('click', () => finish(true))
    saveButton?.addEventListener('click', () => finish('save'))
    overlay.addEventListener('keydown', onKeydown)
    overlay.addEventListener('cancel', onCancel)
    overlay.addEventListener('click', onBackdrop)
    signal?.addEventListener('abort', onAbort, { once: true })
    document.body.append(overlay)
    try {
      overlay.showModal()
    } catch {
      overlay.show()
    }
    // 危险 / 警告档先落在取消上：检查入口上残留的回车不会直接移除配置。
    cancelButton.focus()
  })
}

export function createBindingRepair({
  api,
  confirm = confirmBindingRepair,
  locate,
}: {
  api: (path: string, options?: Record<string, any>) => Promise<any>
  confirm?: typeof confirmBindingRepair
  locate?: (issue: BindingRepairIssue) => void
}) {
  let activeRequest: AbortController | null = null
  const cancel = () => {
    activeRequest?.abort()
    activeRequest = null
  }

  async function prepare({
    panelDocument,
    componentIds = [],
    mode = 'repair',
    canSave = false,
    locate: prepareLocate,
    isCurrent = () => true,
  }: any): Promise<any> {
    cancel()
    if (!hasInteractionBindings(panelDocument)) return { document: panelDocument, issues: [] }
    const requestController = new AbortController()
    activeRequest = requestController
    const { signal } = requestController,
      isStillCurrent = () => !signal.aborted && isCurrent(),
      requestBody = JSON.stringify({
        document: panelDocument,
        componentIds,
        ...(mode === 'copy' ? {} : { diagnostics: true }),
      }),
      checkBindings = async () => {
        const timeoutId = setTimeout(
          () => requestController.abort(Object.assign(new Error('请求超时'), { name: 'TimeoutError' })),
          15000,
        )
        try {
          return await api('/projects/' + encodeURIComponent(panelDocument.projectId) + '/binding-check', {
            method: 'POST',
            body: requestBody,
            signal,
          })
        } finally {
          clearTimeout(timeoutId)
        }
      },
      locateIssue = prepareLocate || locate
    try {
      const firstCheck = await checkBindings()
      if (!isStillCurrent()) return null
      const firstIssues: BindingRepairIssue[] = firstCheck.issues || []
      const firstConfigurationIssues: BindingRepairIssue[] = firstCheck.configurationIssues || []
      if (!firstIssues.length && !firstConfigurationIssues.length && !canSave) return firstCheck
      const confirmed = await confirm(firstIssues, {
        mode,
        signal,
        configurationIssues: firstConfigurationIssues,
        canSave,
        locate: locateIssue,
      })
      if (!isStillCurrent()) return null
      if (!confirmed) return firstConfigurationIssues.length && !firstIssues.length ? firstCheck : null
      const repairedCheck = await checkBindings()
      if (!isStillCurrent()) return null
      if (
        JSON.stringify(repairedCheck.issues || []) !== JSON.stringify(firstIssues) ||
        JSON.stringify(repairedCheck.configurationIssues || []) !== JSON.stringify(firstConfigurationIssues)
      )
        throw new Error('户型或工作稿中的失效项已变化，请重新检查。')
      return confirmed === 'save' ? { ...repairedCheck, saveRequested: true } : repairedCheck
    } catch (repairError: any) {
      if (!isCurrent() || activeRequest !== requestController) return null
      throw signal.aborted ? new Error('检查已取消或超时，配置保持不变，请重试。') : repairError
    } finally {
      activeRequest === requestController && (activeRequest = null)
      requestController.abort()
    }
  }

  return { prepare, cancel }
}

/** 「检查」按钮的说明文案（供 `editor.ts` 作 title，不必再导出一份表）。 */
export const REPAIR_INSPECT_INTRO: string = REPAIR_COPY.inspectIntro
