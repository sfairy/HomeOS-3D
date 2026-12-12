import { type Ref, computed, nextTick, reactive, ref } from 'vue'
import type { FloatingWidget, HaConfig, PanelWidget, UILayoutConfig } from '@/kernel/layout-config'
import { getDefaultLayout } from '@/domain/layout/store/defaults'
import {
  KNOWN_PANEL_WIDGET_TYPES,
  readStoredProfileId,
  writeStoredProfileId,
} from '@/domain/layout/store/create-layout-state'
import { createLayoutDirtyTracking } from '@/domain/layout/store/create-layout-dirty-tracking'
import { pruneMissingLayoutKeys } from '@/domain/layout/store/prune-layout-keys'
import { applyTabletDefaultPerformanceMode } from '@/kernel/perf/tablet-default-perf'
import { clonePlain } from '@/kernel/format/values'
import { readLocalStorage, removeLocalStorage, writeLocalStorage } from '@/kernel/core/local-storage'
import { useChromeStore } from '../../../kernel/ui/chrome-store'
import { useAuthStore } from '../../auth/store'
import { logger } from '@/kernel/core/logger'
import { deleteProject, fetchConfigProfiles, fetchProject, saveProject, setActiveProject } from '@/domain/api/config'
import { normalizePageBackground } from '../../../kernel/page-background'
import {
  NAV_TAB_ORDER_DEFAULT,
  ensureDoorbellList,
  normalizeEmbedNavTabLayoutFields,
  normalizeSecurityCameras,
} from '@/kernel/layout'
import { normalizeDashboardFooter } from '@/domain/energy/dashboard-footer'
import { normalizeSecurityEmergency } from '@/domain/layout/security-emergency'
import { normalizeWholeHomeOff } from '@/kernel/index'
import {
  getApiErrorMessage,
  isConflictError,
  isLicenseInactiveError,
  isUnauthorizedError,
} from '@/kernel/core/error-message'
import type { NotifyType } from '@/kernel/notify-types'
import { FLOATING_HUB_TYPE_SET, WIDGET_REGISTRY_META } from '@/kernel/registry/widget-registry-meta'
import { pushServerAccessConfig } from '@/kernel/bridge/native-bridge'
import { fetchSystemNetworkInfo } from '@/kernel/http/system-api'
import { activateHomeMode } from '@/domain/api/home-modes'
import { bindSelfTerminalProfile } from './resolve-active-profile'
import { inferTerminalLabel } from '@/domain/client/infer-terminal-label'
/**
 * 布局 store 的工厂族：核心状态、草稿、持久化、档案动作、编辑模式与历史、楼层组件动作。
 *
 * 这些模块只被同目录的单个消费者一起引用（importer 集合完全相同），且符号无冲突、
 * 无 `from '.'` 自引用 —— 合并前后加载时机不变。
 */

/* ------------------------------------------------------------------
 * create-edit-history-state
 * ------------------------------------------------------------------ */

/* ── 原 布局编辑历史（撤销 / 重做） 的实现 ── */

/** 单步快照：顶层浮动组件。 */
interface EditSnapshot {
  /** 浮动部件列表（深拷贝） */
  floatingWidgets: FloatingWidget[]
}

/** createEditHistoryState 的依赖注入参数 */
interface EditHistoryDeps {
  /** 布局配置 */
  layoutConfig: UILayoutConfig
  /** 脏标志 ref */
  layoutDirty: Ref<boolean>
  /** 深拷贝工具函数 */
  clonePlain: <T>(value: T) => T
}

/** 编辑历史最大快照数，超出时丢弃最旧快照 */
const MAX_EDIT_HISTORY = 40

/**
 * 编辑模式 undo/redo（单栈）。
 *
 * @param deps 依赖注入参数
 * @returns pushEditHistory / undoEdit / redoEdit / canUndoEdit / canRedoEdit / clearEditHistory
 */
export function createEditHistoryState(deps: EditHistoryDeps) {
  const { layoutConfig, layoutDirty, clonePlain } = deps

  // past 栈（已应用的历史快照，栈顶为当前状态）
  const editHistoryPast = ref<EditSnapshot[]>([])
  // future 栈（撤销后可重做的快照）
  const editHistoryFuture = ref<EditSnapshot[]>([])
  // 防抖定时器句柄，用于合并连续编辑操作
  let editHistoryDebounce: ReturnType<typeof setTimeout> | null = null

  /** 对当前顶层浮动组件做深拷贝快照。 */
  function snapshot(): EditSnapshot {
    return {
      floatingWidgets: clonePlain(layoutConfig.floatingWidgets || []),
    }
  }

  /** 将快照恢复到顶层（深拷贝写入，断开引用）。 */
  function restore(snap: EditSnapshot | undefined) {
    layoutConfig.floatingWidgets = clonePlain(snap?.floatingWidgets || [])
  }

  /**
   * 推送当前快照到 past 栈。
   * @param immediate 是否跳过防抖立即推送
   * @param force 是否跳过相同快照去重
   */
  function pushEditHistory(immediate = false, force = false) {
    const snap = JSON.stringify(snapshot())
    const push = () => {
      const past = editHistoryPast.value
      const last = past[past.length - 1]
      // 去重：与栈顶完全相同则不重复入栈
      if (!force && last && JSON.stringify(last) === snap) return
      past.push(JSON.parse(snap))
      // 超出上限丢弃最旧快照
      if (past.length > MAX_EDIT_HISTORY) past.shift()
      // 新操作清空 future，使既有 redo 链失效
      editHistoryFuture.value = []
    }
    if (immediate) {
      if (editHistoryDebounce) {
        clearTimeout(editHistoryDebounce)
        editHistoryDebounce = null
      }
      push()
      return
    }
    if (editHistoryDebounce) clearTimeout(editHistoryDebounce)
    editHistoryDebounce = setTimeout(() => {
      editHistoryDebounce = null
      push()
    }, 300)
  }

  /** 清空 past/future 栈并取消待执行的防抖定时器 */
  function clearEditHistory() {
    editHistoryPast.value = []
    editHistoryFuture.value = []
    if (editHistoryDebounce) {
      clearTimeout(editHistoryDebounce)
      editHistoryDebounce = null
    }
  }

  /** 是否可撤销：past 栈至少需要 2 个快照（栈顶为当前态，撤销回到前一个） */
  const canUndoEdit = computed(() => editHistoryPast.value.length > 1)
  /** 是否可重做：future 栈非空即可 */
  const canRedoEdit = computed(() => editHistoryFuture.value.length > 0)

  /**
   * 撤销：将当前状态压入 future，弹出 past 栈顶并恢复前一个快照。
   * past.length <= 1 时无可撤销历史，直接返回。
   */
  function undoEdit() {
    const past = editHistoryPast.value
    if (past.length <= 1) return
    // 当前状态入 future 栈供后续 redo
    editHistoryFuture.value.push(snapshot())
    // 弹出当前态，恢复到 past 新栈顶
    past.pop()
    restore(past[past.length - 1])
    layoutDirty.value = true
  }

  /**
   * 重做：从 future 弹出顶部快照，将当前状态压入 past，再恢复该快照。
   * future 为空时无可重做历史，直接返回。
   */
  function redoEdit() {
    const future = editHistoryFuture.value
    if (future.length === 0) return
    const next = future.pop()!
    // 当前状态入 past 栈
    editHistoryPast.value.push(snapshot())
    // 恢复 future 顶部快照
    restore(next)
    layoutDirty.value = true
  }

  return {
    pushEditHistory,
    undoEdit,
    redoEdit,
    canUndoEdit,
    canRedoEdit,
    clearEditHistory,
  }
}

/* ------------------------------------------------------------------
 * create-edit-mode-actions
 * ------------------------------------------------------------------ */

/* ── 原 编辑模式行为 的实现 ── */

/** 放置实体载荷：id 为 entity_id，type 为可选 widget 类型提示 */
interface PlacementEntityPayload {
  id: string
  type?: string
}

interface EditModeActionsDeps {
  /** 布局配置（调用方仍传入以保持签名一致；当前实现只读 ref 与回调） */
  layoutConfig: UILayoutConfig
  /** 脏标志 ref */
  layoutDirty: Ref<boolean>
  /** 编辑模式开关 ref */
  isEditMode: Ref<boolean>
  selectedWidgetId: Ref<string | null>
  /** 当前放置实体 ref */
  placementEntity: Ref<PlacementEntityPayload | null>
  /** 退出编辑确认弹窗开关 ref */
  showExitEditConfirm: Ref<boolean>
  /** 临时抑制 dirty 跟踪的回调（批量操作时使用；调用方仍传入，当前实现未读取） */
  setSuppressDirtyTracking: (v: boolean) => void
  /** 推送编辑历史的回调 */
  pushEditHistory: (immediate?: boolean, force?: boolean) => void
  /** 清空编辑历史的回调 */
  clearEditHistory: () => void
  /** 重新加载配置的回调（丢弃本地修改） */
  loadConfig: () => Promise<void>
}

/**
 * 编辑模式：进入/退出、放置实体（layout 拆分模块）。
 *
 * 集中管理编辑模式的生命周期与放置实体状态，
 * 确保编辑历史的初始化与清理时机正确。
 *
 * @param deps 依赖注入参数
 * @returns 编辑模式开关、放置实体控制等行为函数
 */
export function createEditModeActions(deps: EditModeActionsDeps) {
  const {
    layoutDirty,
    isEditMode,
    selectedWidgetId,
    placementEntity,
    showExitEditConfirm,
    pushEditHistory,
    clearEditHistory,
    loadConfig,
  } = deps

  /**
   * 切换编辑模式开关。
   * 退出时若有未保存修改，弹出退出确认框而不直接退出；
   * 进入时清空历史并推送初始快照；正常退出时重置选中/放置/脏标志。
   */
  function toggleEditMode() {
    if (isEditMode.value && layoutDirty.value) {
      showExitEditConfirm.value = true
      return
    }
    const entering = !isEditMode.value
    isEditMode.value = entering
    if (entering) {
      clearEditHistory()
      pushEditHistory(true)
    } else {
      selectedWidgetId.value = null
      placementEntity.value = null
      layoutDirty.value = false
      clearEditHistory()
    }
  }

  /**
   * 确认退出编辑模式：丢弃本地修改并重新加载远端配置。
   * 清空所有编辑态（选中/放置/历史/脏标志）后 await loadConfig 恢复。
   */
  async function confirmExitEditMode() {
    showExitEditConfirm.value = false
    isEditMode.value = false
    selectedWidgetId.value = null
    placementEntity.value = null
    layoutDirty.value = false
    clearEditHistory()
    await loadConfig()
  }

  /**
   * 设置当前放置实体。仅在编辑模式下生效。
   * @param payload 实体载荷，id 为必填
   */
  function setPlacementEntity(payload: PlacementEntityPayload): void {
    if (!isEditMode.value || !payload?.id) return
    placementEntity.value = { id: payload.id, type: payload.type }
  }

  /** 清除当前放置实体 */
  function clearPlacementEntity() {
    placementEntity.value = null
  }

  /**
   * 切换放置实体：若已选中同一实体则取消，否则设置为该实体。
   * 仅在编辑模式下生效。
   * @param payload 实体载荷
   */
  function togglePlacementEntity(payload: PlacementEntityPayload): void {
    if (!isEditMode.value || !payload?.id) return
    if (placementEntity.value?.id === payload.id) {
      placementEntity.value = null
    } else {
      placementEntity.value = { id: payload.id, type: payload.type }
    }
  }

  /** 取消退出编辑模式（用户在确认框点击"取消"） */
  function cancelExitEditMode() {
    showExitEditConfirm.value = false
  }

  return {
    toggleEditMode,
    confirmExitEditMode,
    setPlacementEntity,
    clearPlacementEntity,
    togglePlacementEntity,
    cancelExitEditMode,
  }
}

/* ------------------------------------------------------------------
 * create-floor-widget-actions
 * ------------------------------------------------------------------ */

/* ── 原 悬浮组件增删改行为 的实现 ── */

/** createFloorWidgetActions 的依赖注入参数 */
interface FloorWidgetActionsDeps {
  /** 布局配置 */
  layoutConfig: UILayoutConfig
  /** 脏标志 ref */
  layoutDirty: Ref<boolean>
  /** 推送编辑历史的回调 */
  pushEditHistory: (immediate?: boolean, force?: boolean) => void
}

/**
 * 顶层浮动部件增删改（layout 拆分模块）。
 *
 * @param deps 依赖注入参数
 * @returns 浮动部件的增删改函数集合
 */
export function createFloorWidgetActions(deps: FloorWidgetActionsDeps) {
  const { layoutConfig, layoutDirty } = deps

  /** 确保顶层浮动部件数组存在 */
  function ensureFloatingWidgets(): FloatingWidget[] {
    if (!Array.isArray(layoutConfig.floatingWidgets)) {
      layoutConfig.floatingWidgets = []
    }
    return layoutConfig.floatingWidgets
  }

  /**
   * 新增浮动部件。
   * @param widget 浮动部件对象
   */
  function addFloatingWidget(widget: FloatingWidget): void {
    ensureFloatingWidgets().push(widget)
    layoutDirty.value = true
  }

  /**
   * 合并更新指定浮动部件。
   * @param id 部件 ID
   * @param updates 部分字段更新
   */
  function updateFloatingWidget(id: string, updates: Partial<FloatingWidget>): void {
    const widgets = ensureFloatingWidgets()
    const idx = widgets.findIndex((w) => w.id === id)
    if (idx === -1) return
    widgets[idx] = { ...widgets[idx], ...updates }
    layoutDirty.value = true
  }

  /**
   * 按 ID 删除浮动部件。
   * @param id 部件 ID
   */
  function removeFloatingWidget(id: string): void {
    layoutConfig.floatingWidgets = ensureFloatingWidgets().filter((w) => w.id !== id)
    layoutDirty.value = true
  }

  return {
    addFloatingWidget,
    updateFloatingWidget,
    removeFloatingWidget,
  }
}

/* ------------------------------------------------------------------
 * create-layout-core-state
 * ------------------------------------------------------------------ */

/** - 持有 layoutConfig 主状态（reactive，深 watch 触发 dirty） */

/**
 * 创建布局核心响应式状态切片
 * @returns layoutConfig / layoutDirty / activeProfileId / 各种加载旗标 / setSuppressDirtyTracking
 */
export function createLayoutCoreState() {
  // 脏标志：任何对 layoutConfig 的修改都会触发 dirty watch 标记 true
  const layoutDirty = ref(false)
  // 布局配置主状态（reactive 深响应，由 dirty watch 跟踪）
  const layoutConfig = reactive<UILayoutConfig>(clonePlain(getDefaultLayout()))
  // 应用平板默认性能模式（如调低渲染模式、关闭玻璃效果等）
  applyTabletDefaultPerformanceMode(layoutConfig)

  // 当前激活方案 ID（从 localStorage 读取，默认 'default'）
  const activeProfileId = ref(readStoredProfileId())
  // 方案列表加载中标志
  const isProfilesLoading = ref(false)
  // 方案列表加载失败文案
  const profilesLoadError = ref('')
  // 当前方案配置是否已加载完成（dirty watch 需等加载完成后才生效）
  const isConfigLoaded = ref(false)
  // 当前方案配置是否正在加载
  const isConfigLoading = ref(false)

  // dirty 跟踪抑制标志（楼层切换 / 批量覆盖等场景临时关闭，避免误标脏）
  let suppressDirtyTracking = false
  /** 设置 dirty 跟踪抑制开关；批量操作期间调用 true，结束后 nextTick 内调用 false */
  function setSuppressDirtyTracking(v: boolean) {
    suppressDirtyTracking = v
  }

  // 注册 dirty 跟踪 watch：深 watch layoutConfig，未抑制且配置已加载时标记 dirty
  createLayoutDirtyTracking({
    layoutConfig,
    layoutDirty,
    isConfigLoaded,
    isSuppressing: () => suppressDirtyTracking,
  })

  /**
   * 认证变更（登出 / 401）时重置核心布局状态：
   * 配置回默认布局、清除加载/脏标志与激活方案，避免沿用上一个用户的方案与编辑态。
   */
  function resetCoreState(): void {
    isConfigLoading.value = false
    isConfigLoaded.value = false
    layoutDirty.value = false
    isProfilesLoading.value = false
    profilesLoadError.value = ''
    activeProfileId.value = 'default'
    const defaults = clonePlain(getDefaultLayout()) as unknown as Record<string, unknown>
    // 先删掉默认布局里没有的键：`Object.assign` 只覆盖不删除，上一个账号 / 方案
    // 独有的顶层配置会残留内存，等下一次保存时又被写回服务端。
    pruneMissingLayoutKeys(layoutConfig as unknown as Record<string, unknown>, defaults)
    Object.assign(layoutConfig, defaults)
    applyTabletDefaultPerformanceMode(layoutConfig)
  }

  return {
    layoutConfig,
    layoutDirty,
    activeProfileId,
    isProfilesLoading,
    profilesLoadError,
    isConfigLoaded,
    isConfigLoading,
    setSuppressDirtyTracking,
    resetCoreState,
  }
}

/* ------------------------------------------------------------------
 * create-layout-draft-state
 * ------------------------------------------------------------------ */

/* ── 布局未保存草稿持久化（按用户 + 方案隔离） ── */

/** localStorage 中草稿 key 的前缀。 */
const DRAFT_PREFIX = 'homeos_layout_draft'

interface LayoutDraftStateDeps {
  /** 布局配置对象（响应式） */
  layoutConfig: UILayoutConfig
  /** 脏标志（true 表示有未保存修改） */
  layoutDirty: Ref<boolean>
  /** 当前激活方案 ID（草稿按方案隔离） */
  activeProfileId: Ref<string>
  /** 临时抑制 dirty 跟踪（恢复草稿时避免把整段覆盖当作一次编辑） */
  setSuppressDirtyTracking: (v: boolean) => void
}

/** 草稿载荷：带方案与用户标识，读取时据此拒绝「别人的 / 别的方案的」草稿。 */
type LayoutDraftPayload = {
  layoutConfig: Record<string, unknown>
  profileId: string
  userId: string
  timestamp: number
}

/**
 * 草稿 key：**按用户 + 方案隔离**。
 *
 * 为什么不能用一个全局 key：
 * - 同一浏览器里管理员会切换显示方案，A 方案的草稿被 B 方案读出来就是「布局串台」；
 * - 换账号登录时上一账号的布局会留在 localStorage 里，下一个账号有机会把它恢复出来。
 * 两者都不是理论问题：草稿是**整份布局**，串一次就等于把别人的首页配置搬过来。
 */
function layoutDraftKey(userId: string, profileId: string): string {
  return `${DRAFT_PREFIX}:${userId || 'anonymous'}:${profileId || 'default'}`
}

/** 当前登录用户名（未登录时用 anonymous，保证不与其他用户共享同一个 key）。 */ function currentUserId(): string {
  try {
    return String(useAuthStore().user || '').trim()
  } catch {
    return ''
  }
}

/** 清掉本机所有布局草稿（登出 / 401 / 切换账号时调用）。存储不可用或退出中失败都静默跳过。 */
function clearAllLayoutDrafts(): void {
  if (typeof localStorage === 'undefined') return
  const doomedKeys: string[] = []
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key?.startsWith(`${DRAFT_PREFIX}:`)) doomedKeys.push(key)
    }
  } catch {
    return
  }
  for (const key of doomedKeys) removeLocalStorage(key)
}

/** 3D 舞台入口（总览里的 3D 部件 iframe 也是它）。 */
const STAGE_ENTRY_PATH = '/api/v1/modules/interaction3d/stage.html'
/** 3D 创作器入口：编辑的是场景文档，同样没有「保存布局」。 */
const STUDIO_ENTRY_PATH = '/3d-studio'
/** 本机仪表盘编辑器入口：保存的是仪表盘项目文档，不是这份布局。 */
const EDITOR_ENTRY_PATH = '/studio/editor'

/**
 * 本**文档**是否已经问过一次。
 *
 * 同文档重复弹的出处是 `loadConfig()` 被调多次（登录握手完成、设置页挂载、切换方案失败
 * 回退），每次都会走 `onAfterLoad`。`chrome.confirm()` 对「新弹窗覆盖旧弹窗」的处理是把
 * 旧 Promise 按 false 结算 —— 旧的那次随即 `clearDraft()`，草稿在用户还没作答时就被删掉，
 * 新弹窗点「恢复修改」恢复的其实是刚被清掉的草稿。
 */
let draftPromptClaimed = false

/**
 * 当前文档是否有资格弹「恢复未保存的布局修改」。
 *
 * 主要防的是**跨文档**重复：3D 舞台页（总览里的 3D 部件 iframe）与宿主 SPA 同源、共用
 * 同一份 localStorage，两边各自载入布局、各自读到同一份草稿，于是同时弹出两个一模一样的
 * 确认框。上层那个点掉后，下层那个仍原封不动留在原地（位置、文案、按钮完全一致），
 * 看起来就是「对话框怎么点都没反应」。
 *
 * 舞台页 / 创作器里也没有「保存布局」入口（它在设置页页头），恢复与丢弃在那边无处落地：
 * `studio/**` 全目录都不读 `useLayoutStore()`，草稿套进那边的 layoutConfig 不影响渲染。
 * 所以草稿的归属方只有主壳，问一次就够。
 */
function isDraftPromptOwner(): boolean {
  if (typeof window === 'undefined') return false
  // 嵌入在宿主页面里的文档（3D 部件 iframe）一律不问：宿主那一份已经问过了。
  if (window.top && window.top !== window) return false
  const path = window.location?.pathname || ''
  return path !== STAGE_ENTRY_PATH && path !== STUDIO_ENTRY_PATH && path !== EDITOR_ENTRY_PATH
}

/**
 * 解析草稿并校验归属：JSON 损坏、方案对不上、用户对不上都返回 `null`。
 *
 * 抽成纯函数是为了能在 node 里断言「换方案/换账号不会读到别人的草稿」——
 * 这一段一旦写错，表现只是「恢复出来的首页不对」，很难在浏览器里复现。
 */
function parseLayoutDraft(raw: string | null, userId: string, profileId: string): LayoutDraftPayload | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<LayoutDraftPayload> | null
    if (!parsed || typeof parsed !== 'object' || !parsed.layoutConfig) return null
    if (parsed.profileId !== (profileId || 'default')) return null
    if (parsed.userId !== (userId || 'anonymous')) return null
    if (typeof parsed.layoutConfig !== 'object') return null
    return {
      layoutConfig: parsed.layoutConfig as Record<string, unknown>,
      profileId: parsed.profileId,
      userId: parsed.userId,
      timestamp: Number(parsed.timestamp) || 0,
    }
  } catch {
    return null
  }
}

/**
 * 稳定序列化（递归按 key 排序）。
 *
 * 直接 `JSON.stringify` 比较「草稿 vs 服务端」会受键顺序影响：合并默认值时对象的
 * 键序与保存时可能不同，内容其实一样却判成「有未保存修改」，于是每次载入都弹一次
 * 「恢复未保存的修改」—— 用户会以为保存没生效。
 */
function stableLayoutString(value: unknown): string {
  const walk = (node: unknown): string => {
    if (node === null || node === undefined) return 'null'
    if (Array.isArray(node)) return `[${node.map(walk).join(',')}]`
    if (typeof node === 'object') {
      const record = node as Record<string, unknown>
      return `{${Object.keys(record)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${walk(record[key])}`)
        .join(',')}}`
    }
    return JSON.stringify(node) ?? 'null'
  }
  return walk(value)
}

/**
 * 布局未保存草稿 localStorage 持久化（layout 拆分模块）。
 *
 * 草稿只作为**异常退出**兜底：页面关闭前把脏布局写进本地，下次载入同一方案时
 * 询问是否恢复。它不替代正式保存 —— 保存成功后必须 `clearDraft()`，
 * 否则下一次进入会拿一份「已经存过」的旧草稿去覆盖服务端的新内容。
 */
export function createLayoutDraftState(deps: LayoutDraftStateDeps) {
  const { layoutConfig, layoutDirty, activeProfileId, setSuppressDirtyTracking } = deps

  function keyForCurrent(): string {
    return layoutDraftKey(currentUserId(), activeProfileId.value)
  }

  /**
   * 保存当前布局为草稿到 localStorage。
   * 仅在脏标志为 true 时执行；失败时仅记录调试日志，不抛出异常。
   */
  async function saveDraft(): Promise<void> {
    try {
      if (!layoutDirty.value) return
      const payload: LayoutDraftPayload = {
        layoutConfig: clonePlain(layoutConfig) as unknown as Record<string, unknown>,
        profileId: activeProfileId.value || 'default',
        userId: currentUserId() || 'anonymous',
        timestamp: Date.now(),
      }
      writeLocalStorage(keyForCurrent(), JSON.stringify(payload))
    } catch (e: unknown) {
      logger.debug('布局草稿保存失败', e instanceof Error ? e.message : e)
    }
  }

  /**
   * 恢复草稿（由载入完成后的询问流程调用）。
   *
   * 覆盖整份配置时必须抑制 dirty 跟踪：否则 `Object.assign` 会先触发一次深 watch，
   * 把「恢复」误记成一次用户编辑；恢复后由本函数显式置脏，语义才正确。
   */
  function applyDraft(draft: LayoutDraftPayload): void {
    setSuppressDirtyTracking(true)
    try {
      Object.assign(layoutConfig, clonePlain(draft.layoutConfig))
      layoutDirty.value = true
    } finally {
      nextTick(() => setSuppressDirtyTracking(false))
    }
  }

  /** 读取当前方案 + 当前用户的草稿（不消费、不改状态）。 */
  function readDraft(): LayoutDraftPayload | null {
    return parseLayoutDraft(readLocalStorage(keyForCurrent()), currentUserId(), activeProfileId.value)
  }

  /**
   * 载入完成后询问是否恢复上次未保存的草稿。
   *
   * 三个前提缺一不可：有草稿、草稿与刚载入的配置**确实不同**、用户选择恢复。
   * 「确实不同」这一条是必需的：保存成功但 `beforeunload` 竞态留下了草稿时，
   * 内容与服务端一致，再弹一次「恢复未保存修改」只会让用户怀疑保存没生效。
   *
   * 另外只有宿主文档会问、且每个文档只问一次（见 {@link isDraftPromptOwner} 与
   * {@link draftPromptClaimed}）：3D 舞台页 / 创作器与宿主共享 localStorage，一起问就会
   * 弹出两张一样的框，点掉一张还有一张。
   *
   * @returns 是否恢复了草稿
   */
  async function maybeRestoreDraft(): Promise<boolean> {
    const draft = readDraft()
    if (!draft) return false
    const currentSignature = stableLayoutString(clonePlain(layoutConfig))
    if (stableLayoutString(draft.layoutConfig) === currentSignature) {
      clearDraft()
      return false
    }
    // 归属与去重都放在「确实有差异」之后：被跳过的文档不能替用户把草稿判成一致而删掉。
    if (!isDraftPromptOwner() || draftPromptClaimed) return false
    draftPromptClaimed = true
    const when = draft.timestamp ? new Date(draft.timestamp) : null
    const confirmed = await useChromeStore().confirm(
      `检测到上次离开时还有未保存的布局修改${when ? `（${when.toLocaleString()}）` : ''}。` +
        '恢复会覆盖当前已保存的布局，之后仍需点击「保存布局」写回服务端。',
      '恢复未保存的布局修改？',
      { confirmText: '恢复修改', cancelText: '丢弃草稿', type: 'warning' },
    )
    if (!confirmed) {
      clearDraft()
      return false
    }
    applyDraft(draft)
    return true
  }

  /** 清除当前方案 + 当前用户的草稿（保存成功 / 用户放弃 / 账号切换时调用）。 */
  function clearDraft(): void {
    removeLocalStorage(keyForCurrent())
  }

  /** 清除指定方案的草稿（删除方案时清理遗留，避免 localStorage 里堆永远读不到的整份布局）。 */
  function clearDraftFor(profileId: string): void {
    removeLocalStorage(layoutDraftKey(currentUserId(), profileId))
  }

  /**
   * 清掉本机上**所有**账号 / 方案的布局草稿（登出 / 401 时调用）。
   *
   * 按用户隔离的 key 已经避免串号，但登出后上一账号的整份布局没有理由继续留在本机；
   * 而且登出时当前用户已不可靠（token 已清），无法只按「当前用户」清。
   */
  function clearAllDrafts(): void {
    clearAllLayoutDrafts()
  }

  // 注册 beforeunload 钩子：页面卸载前若有未保存修改则抢救性保存草稿。
  // 应用级单例监听（页面生命周期即其生命周期），触发点之后进程就结束了，不配对移除。
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => {
      if (layoutDirty.value) {
        void saveDraft()
      }
    })
  }

  return {
    saveDraft,
    readDraft,
    applyDraft,
    maybeRestoreDraft,
    clearDraft,
    clearDraftFor,
    clearAllDrafts,
  }
}

/* ------------------------------------------------------------------
 * create-layout-persistence
 * ------------------------------------------------------------------ */

/* ── 原 布局配置加载/保存 的实现 ── */

/**
 * 把服务端访问配置推送给原生端（fire-and-forget）。
 *
 * 关键：`internalUrl` 与两个端口必须以后端 `/system/network-info` 的结果为准，
 * 不能用 `window.location` 猜：
 *  - 页面可能正是通过**外网地址**打开的，此时 location 是外网地址而非内网地址；
 *  - 默认端口下 `location.port` 是空串，`Number('') || 0` 会变成 **0**；
 *  - 前后端分离部署时 location 端口是前端端口，当成 backendPort 传出去是错的。
 * 本函数在每次保存后都会执行，用猜出来的值推送会静默覆盖掉设置面板刚推过去的正确值。
 *
 * 该接口是 admin-only：普通终端的会话会拿到 403，此时静默跳过——
 * 宁可不推送，也不要用错误的端口覆盖原生端已有的正确入口。
 * 仅在有远程访问地址时推送：没有 externalUrl 说明用户尚未配置外网入口。
 * @param externalUrl 布局中已保存的远程访问地址
 */
async function syncServerAccessToNative(externalUrl: string): Promise<void> {
  try {
    const target = String(externalUrl ?? '').trim()
    if (!target) return
    const { data } = await fetchSystemNetworkInfo()
    if (!data?.internalUrl) return
    pushServerAccessConfig({
      internalUrl: data.internalUrl,
      externalUrl: target,
      frontendPort: data.frontendPort ?? 0,
      backendPort: data.backendPort ?? 0,
    })
  } catch (err) {
    logger.debug(`推送服务端访问配置到原生端失败: ${String(err)}`)
  }
}

/** 规范化危险实体 id 数组（只认复数键） */
function normalizeHazardEntityIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item) => String(item ?? '').trim()).filter(Boolean)
}

/**
 * 侧栏允许的微件类型集合（与 registry meta surfaces 同步）。
 * 从 WIDGET_REGISTRY_META 中筛选 surfaces 包含 'sidebar' 的类型。
 */
const SIDEBAR_WIDGET_TYPES = new Set(
  Object.entries(WIDGET_REGISTRY_META)
    .filter(([, def]) => def.surfaces.includes('sidebar'))
    .map(([type]) => type),
)

/**
 * 判断给定类型是否属于侧栏微件。
 * @param type 微件类型字符串
 * @returns 是否为侧栏微件
 */
function isSidebarWidgetType(type: string): boolean {
  return SIDEBAR_WIDGET_TYPES.has(type)
}

/**
 * 克隆布局并清理运行时字段以适配 API 写入格式。
 * @param layout 原始布局对象
 * @returns 清理后的布局副本
 */
function cloneLayoutForApi(layout: Record<string, unknown>) {
  const copy = clonePlain(layout) as Record<string, unknown>
  copy.statsSensors = sanitizeStatsSensors(copy.statsSensors as Record<string, unknown>)
  return copy
}

/** createLayoutPersistence 的依赖注入参数 */
interface LayoutPersistenceDeps {
  /** 布局配置对象 */
  layoutConfig: Record<string, unknown> /** 脏标志 ref */
  layoutDirty: Ref<boolean>
  activeProfileId: Ref<string>
  /** 配置是否已加载 ref */
  isConfigLoaded: Ref<boolean>
  /** 配置加载中 ref */
  isConfigLoading: Ref<boolean>
  /** Toast 通知回调 */
  notify: (message: string, type?: NotifyType, duration?: number) => void
  /** 临时抑制 dirty 跟踪的回调 */
  setSuppressDirtyTracking: (v: boolean) => void
  /** 加载完成后的可选回调 */
  onAfterLoad?: () => void | Promise<void>
  /**
   * 保存撞上 409 时、重新拉取布局**之前**的兜底回调。
   *
   * 冲突处理会整份重载服务端布局，本次未保存的改动本应被丢弃；先写成草稿后，
   * 载入完成时的草稿询问还能把它们捞回来，用户不必凭记忆重做一遍。
   */
  preserveUnsavedDraft?: () => void | Promise<void>
  /**
   * REST 调用（默认走 `@/domain/api/config`）。
   *
   * 抽成可注入是为了让「保存期间继续编辑」这类并发时序能在单测里精确复现：
   * 真实实现是 axios 直连，无法在请求在途时插入一次本地改动。
   */
  api?: LayoutPersistenceApi
}

/** 布局持久化用到的 REST 能力（与 `@/domain/api/config` 的同名函数同形）。 */
type LayoutPersistenceApi = {
  fetchProject: (
    id: string,
  ) => Promise<{ data?: { data?: { layout?: unknown; layoutParseError?: boolean; updatedAt?: string } } }>
  saveProject: (id: string, payload: unknown) => Promise<{ data?: { data?: { updatedAt?: string } } }>
  setActiveProject: (id: string) => Promise<unknown>
}

/**
 * 规范化统计传感器配置，确保所有字段存在且有默认值回退。
 * @param raw 原始 statsSensors 对象
 * @returns 规范化后的配置
 */
/** 归一化背景图 URL：空值返回 `undefined`（由调用方回落到默认值）。 */
function normalizeDisplayBackdropUrl(raw: unknown): string | undefined {
  return String(raw ?? '').trim() || undefined
}

/**
 * 归一化侧边栏页面背景。
 *
 * 与主页面共用同一份模型（`kernel/widget/page-background`），这里直接转调，
 * 避免「布局配置一套区间、文档组件另一套区间」导致同一份背景在两侧显示不同。
 *
 * 返回可展开的片段：缺失时不产生键（旧观感），给了才归一化 ——
 * 这样 `mergeLayoutWithDefaults` 里不必再写一个三元。
 */
function sidebarBackgroundField(raw: unknown): { sidebarBackground?: ReturnType<typeof normalizePageBackground> } {
  return raw ? { sidebarBackground: normalizePageBackground(raw) } : {}
}

/** 取字符串字段：优先传给服务端的值，其次默认值，都没有时给空串。 */
function pickSensorText(src: Record<string, unknown>, defaults: Record<string, unknown>, key: string): string {
  return String(src[key] ?? defaults[key] ?? '')
}

function sanitizeStatsSensors(raw: Record<string, unknown> | null | undefined) {
  const defaults = getDefaultLayout().statsSensors
  const defaultMap = defaults as unknown as Record<string, unknown>
  const src = raw || {}
  return {
    lights: pickSensorText(src, defaultMap, 'lights'),
    climates: pickSensorText(src, defaultMap, 'climates'),
    battery: pickSensorText(src, defaultMap, 'battery'),
    offline: pickSensorText(src, defaultMap, 'offline'),
    energySources: {
      ...defaults.energySources,
      ...((src.energySources as object) || {}),
    },
  }
}
/**
 * 规范化 HA 配置，合并默认值。
 * - 合并默认 haConfig
 * - ensureDoorbellList 补齐门铃
 * - 规范化 hazard*EntityIds 数组
 * - 校正门铃摄像头引用（不在 securityCameras 列表中则清空）
 * - securityCameras 归一成 `[{entityId, go2rtcUrl?}]`
 * @param raw 原始 haConfig 对象
 * @returns 规范化后的配置
 */
function sanitizeHaConfig(raw: Record<string, unknown> | null | undefined) {
  const merged: Record<string, unknown> = { ...getDefaultLayout().haConfig, ...(raw || {}) }
  merged.fallbackUrl = String(merged.fallbackUrl || '').trim()
  ensureDoorbellList(merged as unknown as HaConfig)
  merged.hazardSmokeEntityIds = normalizeHazardEntityIds(merged.hazardSmokeEntityIds)
  merged.hazardGasEntityIds = normalizeHazardEntityIds(merged.hazardGasEntityIds)
  merged.hazardLeakEntityIds = normalizeHazardEntityIds(merged.hazardLeakEntityIds)
  const securityCameras = normalizeSecurityCameras(merged.securityCameras)
  merged.securityCameras = securityCameras
  // 校正门铃摄像头引用：若不在 securityCameras 列表中则清空，避免失效引用
  const cameras = securityCameras.map((binding) => binding.entityId).filter(Boolean)
  if (Array.isArray(merged.doorbells)) {
    for (const d of merged.doorbells as Array<{ cameraEntityId?: string }>) {
      if (d?.cameraEntityId && cameras.length && !cameras.includes(String(d.cameraEntityId))) {
        d.cameraEntityId = ''
      }
    }
  }
  return merged
}

/**
 * 规范化收藏实体配置。
 * @param raw 原始 favoriteEntities 对象
 * @returns 规范化后的配置
 */
function normalizeFavoriteEntities(raw: Record<string, unknown> | null | undefined) {
  return { ...getDefaultLayout().favoriteEntities, ...(raw || {}) }
}

/**
 * 规范化侧栏面板部件列表。
 * 缺省（非数组）时回退默认；显式 [] 表示用户清空，保留空列表。
 * 仅保留已注册且属于 KNOWN_PANEL_WIDGET_TYPES 的类型。
 * @param list 原始部件列表
 * @returns 规范化后的部件数组
 */
function sanitizePanelWidgets(list: unknown) {
  if (!Array.isArray(list)) return getDefaultLayout().rightPanelWidgets
  const out: PanelWidget[] = []
  for (const raw of list) {
    const w = raw as Record<string, unknown>
    const type = w.type as string
    if (!type || !isSidebarWidgetType(type) || !KNOWN_PANEL_WIDGET_TYPES.has(type)) continue
    out.push(w as unknown as PanelWidget)
  }
  return out
}

/**
 * 规范化浮动部件列表：过滤未知类型，仅保留 FLOATING_HUB_TYPE_SET。
 * @param list 原始部件列表
 * @returns 规范化后的部件数组
 */
function sanitizeFloatingWidgets(list: unknown) {
  if (!Array.isArray(list)) return []
  const out: FloatingWidget[] = []
  for (const raw of list) {
    const w = raw as Record<string, unknown>
    if (!w?.type || !FLOATING_HUB_TYPE_SET.has(w.type as string)) continue
    out.push(w as unknown as FloatingWidget)
  }
  return out
}
/**
 * 布局配置加载/保存（从 layout 拆分）。
 *
 * 集中管理布局的读取、合并默认值与持久化全流程。
 * 内部维护防抖定时器、在途请求与 requestId 竞态保护，
 * 确保快速切换方案时不会产生脏数据写入。
 *
 * @param deps 依赖注入参数
 * @returns mergeLayoutWithDefaults / applyLayoutFromRaw / loadConfig / saveConfig / saveLayout
 */
export function createLayoutPersistence({
  layoutConfig,
  layoutDirty,
  activeProfileId,
  isConfigLoaded,
  isConfigLoading,
  notify,
  setSuppressDirtyTracking,
  onAfterLoad,
  preserveUnsavedDraft,
  api = { fetchProject, saveProject, setActiveProject },
}: LayoutPersistenceDeps) {
  // loadConfig 的防抖定时器（200ms）
  let loadConfigDebounceTimer: ReturnType<typeof setTimeout> | null = null
  // 防抖窗口内的等待者：定时器重排时要一起带走，否则前一个调用者的 Promise 永远不 settle
  let loadConfigWaiters: Array<{ resolve: () => void; reject: (reason?: unknown) => void }> = []
  // 当前在途的 loadConfig Promise（用于去重并发请求）
  let loadConfigInFlight: Promise<void> | null = null
  // 在途请求对应的方案 ID：仅当目标方案一致时才复用在途请求，避免方案快速切换时复用旧方案响应导致配置不更新
  let loadConfigInFlightProfile: string | null = null
  // 自增请求 ID，用于丢弃过期请求的响应（方案切换竞态保护）
  let loadConfigRequestId = 0
  // 当前在途的 saveConfig Promise（用于 coalesce 并发保存）
  let saveConfigInFlight: Promise<boolean> | null = null
  /** 在途期间再次调用时合并：结束后用最新 layoutConfig 再存一次 */
  let saveConfigNeedsResave = false
  let saveConfigQueuedSilent = true
  /**
   * 当前方案的布局版本（服务端 `updatedAt`）。
   * 保存时作为 `expectedUpdatedAt` 回传做乐观锁：两个终端同时改布局时，
   * 后写的一方会被 409 拒绝，而不是静默把先写方的整份快照覆盖掉。
   */
  let loadedUpdatedAt: string | null = null

  /**
   * 将远端布局与默认值深度合并，确保所有字段存在且结构合法。
   * 处理 floors / haConfig / statsSensors / dashboardFooter / 各类安全配置、
   * 导航 tab、地震、agent、频道、房间统计等字段的合并与规范化。
   * @param layout 远端原始布局
   * @returns 合并默认值后的布局对象
   */
  function mergeLayoutWithDefaults(layout: Record<string, unknown>) {
    const securityEmergency = layout.securityEmergency as Record<string, unknown> | undefined
    const haConfig = layout.haConfig as Record<string, unknown> | undefined

    const merged: Record<string, unknown> = {
      ...getDefaultLayout(),
      ...layout,
      floatingWidgets: sanitizeFloatingWidgets(layout.floatingWidgets),
      lightOnBackgroundUrl:
        normalizeDisplayBackdropUrl(layout.lightOnBackgroundUrl) ?? getDefaultLayout().lightOnBackgroundUrl,
      lightOffBackgroundUrl:
        normalizeDisplayBackdropUrl(layout.lightOffBackgroundUrl) ?? getDefaultLayout().lightOffBackgroundUrl,
      rightPanelWidgets: sanitizePanelWidgets(layout.rightPanelWidgets),
      // 侧边栏页面背景：缺失保持 undefined（旧观感），给了才归一化。
      // `cloneLayoutForApi` 会深拷整个 config，归一化后的对象原样上行；旧后端宽表不丢键。
      ...sidebarBackgroundField(layout.sidebarBackground),
      securityEmergency: normalizeSecurityEmergency({
        ...getDefaultLayout().securityEmergency,
        ...(securityEmergency || {}),
        actions: Array.isArray(securityEmergency?.actions)
          ? securityEmergency.actions
          : getDefaultLayout().securityEmergency.actions,
        lightPool: Array.isArray(securityEmergency?.lightPool)
          ? securityEmergency.lightPool
          : getDefaultLayout().securityEmergency.lightPool,
      }),
      securityModes: Array.isArray(layout.securityModes) ? layout.securityModes : getDefaultLayout().securityModes,
      securityModeLinks: {
        ...getDefaultLayout().securityModeLinks,
        ...((layout.securityModeLinks as object) || {}),
      },
      profileHomeMode: {
        ...getDefaultLayout().profileHomeMode,
        ...((layout.profileHomeMode as object) || {}),
      },
      haConfig: sanitizeHaConfig(haConfig),
      statsSensors: sanitizeStatsSensors(layout.statsSensors as Record<string, unknown> | undefined),
      dashboardFooter: normalizeDashboardFooter(
        (layout.dashboardFooter as Parameters<typeof normalizeDashboardFooter>[0]) ??
          getDefaultLayout().dashboardFooter,
      ),
      settingsLock: layout.settingsLock
        ? {
            enabled: (layout.settingsLock as { enabled?: boolean }).enabled ?? false,
          }
        : { ...getDefaultLayout().settingsLock },
      wholeHomeOff: normalizeWholeHomeOff({
        ...getDefaultLayout().wholeHomeOff,
        ...((layout.wholeHomeOff as object) || {}),
      }),
      favoriteEntities: normalizeFavoriteEntities(layout.favoriteEntities as Record<string, unknown>),
      navTabOrder:
        Array.isArray(layout.navTabOrder) && layout.navTabOrder.length
          ? [...layout.navTabOrder]
          : [...NAV_TAB_ORDER_DEFAULT],
      navTabVisibility: {
        ...getDefaultLayout().navTabVisibility,
        ...((layout.navTabVisibility as object) || {}),
      },
      navTabPlacement: {
        ...getDefaultLayout().navTabPlacement,
        ...((layout.navTabPlacement as object) || {}),
      },
      earthquakeConfig: {
        ...getDefaultLayout().earthquakeConfig,
        ...((layout.earthquakeConfig as object) || {}),
      },
      agentConfig: {
        ...getDefaultLayout().agentConfig,
        ...((layout.agentConfig as object) || {}),
      },
      channelConfig: {
        email: {
          ...getDefaultLayout().channelConfig!.email,
          ...(((layout.channelConfig as { email?: object } | undefined)?.email as object) || {}),
        },
        webpush: {
          ...getDefaultLayout().channelConfig!.webpush,
          ...(((layout.channelConfig as { webpush?: object } | undefined)?.webpush as object) || {}),
        },
        wecom: {
          ...getDefaultLayout().channelConfig!.wecom,
          ...(((layout.channelConfig as { wecom?: object } | undefined)?.wecom as object) || {}),
        },
      },
      mediaConfig: {
        ...getDefaultLayout().mediaConfig,
        ...((layout.mediaConfig as object) || {}),
      },
      mobileRoomStats: {
        ...getDefaultLayout().mobileRoomStats,
        ...((layout.mobileRoomStats as object) || {}),
      },
    }
    delete merged.widgets
    delete merged.rightPanelCards
    // 退役 2D 楼层字段（数据已在 migrateLayoutFloors 提升到顶层 floatingWidgets）
    delete merged.floors
    delete merged.activeFloorId
    delete merged.floorSwitcherConfig
    delete merged.floorplanAspectRatio
    delete merged.floorplanRenderer
    delete merged.hotspotAnchorConvention
    ensureDoorbellList(merged.haConfig as HaConfig)
    // 修复内嵌页与导航标签历史双前缀 / 删除残留的孤儿引用
    normalizeEmbedNavTabLayoutFields(merged)
    return merged
  }

  /**
   * 从 API 原始 layout 合并默认值。
   * @param raw API 返回的原始 layout 对象
   * @returns 合并后的 layout
   */
  function applyLayoutFromRaw(raw: Record<string, unknown>) {
    return {
      layout: mergeLayoutWithDefaults(raw),
    }
  }
  /**
   * 把一次成功的加载结果应用到本地状态。
   *
   * 独立成函数是为了让在途请求的 IIFE 只剩「取数 + 错误分级」，避免一个几百行的匿名
   * 箭头函数把成功路径埋在中间。
   * 竞态保护留在调用点：requestId 与方案都未变化才算有效响应。
   * @param payload 接口返回的 data.data
   * @param profile 发起请求时的方案 ID
   */
  function applyLoadedProjectPayload(
    payload: { layout?: unknown; layoutParseError?: boolean; updatedAt?: string } | undefined,
    profile: string,
  ): void {
    // JSON 损坏容错：提示用户并回退空布局
    if (payload?.layoutParseError) {
      notify('布局配置 JSON 已损坏，已回退为空布局。请重新配置。', 'error', 8000)
    }
    if (payload?.layout) {
      const { layout: merged } = applyLayoutFromRaw(payload.layout as Record<string, unknown>)
      // `Object.assign` 只覆盖不删除：切换方案 / 换账号后，上一个方案独有的顶层键
      // （某版本才有的配置段、独立保存页写入的字段）会残留在本地，下一次保存
      // 再把它们整份写回服务端 —— 表现为「切回默认方案后仍然带着另一个方案的设置」。
      pruneMissingLayoutKeys(layoutConfig as Record<string, unknown>, merged)
      Object.assign(layoutConfig, merged)
    }
    // 记录本次读取的版本：保存时回传，用于检测期间是否有别的终端写过
    loadedUpdatedAt = String(payload?.updatedAt ?? '').trim() || null

    isConfigLoaded.value = true
    applyTabletDefaultPerformanceMode(layoutConfig)
    void api.setActiveProject(profile).catch((e: unknown) => {
      const caughtMessage = e instanceof Error ? e.message : String(e)
      logger.warn(`同步激活方案失败: ${caughtMessage}`)
    })
    if (onAfterLoad) void onAfterLoad()
    // 布局加载完成后同步一次远程访问地址给原生端（外网漫游取回入口）
    void syncServerAccessToNative(String(layoutConfig.externalUrl ?? ''))
  }

  /**
   * 加载失败的错误分级（401 / 未激活 / 其他）。
   *
   * 只有「其他」才把异常继续向上抛：App.vue 的 watch 是 fire-and-forget，抛出会变成
   * unhandledrejection 被 client-log 当成前端异常上报；401 已由 api-client 统一处理
   * （清登录态 + 跳登录页），这里只安静降级。
   * @param err 捕获到的异常
   * @param requestId 本次请求的序号（过期请求的错误直接丢弃）
   */
  function handleLoadConfigError(err: unknown, requestId: number): void {
    if (requestId !== loadConfigRequestId) return
    if (isLicenseInactiveError(err)) {
      logger.debug('商业授权未激活,跳过 UI 配置加载')
      isConfigLoaded.value = false
      return
    }
    if (isUnauthorizedError(err)) {
      logger.debug('登录状态已失效，跳过 UI 配置加载（已交由认证流程处理）')
      isConfigLoaded.value = false
      applyTabletDefaultPerformanceMode(layoutConfig)
      return
    }
    logger.error('加载UI配置失败', err)
    notify(`加载配置失败: ${getApiErrorMessage(err, err instanceof Error ? err.message : undefined)}`, 'error')
    // 加载失败时不标记已加载：避免 dirty watch 生效后用户基于空配置编辑并保存覆盖服务端真实配置。
    // 仅应用默认性能模式以保证 UI 可用，但 isConfigLoaded 保持 false 阻止自动保存。
    isConfigLoaded.value = false
    applyTabletDefaultPerformanceMode(layoutConfig)
    throw err
  }

  /**
   * 加载当前方案的布局配置。
   * 关键路径，包含多重保护：
   * - 200ms 防抖：合并快速连续调用（**所有等待者**共享同一次结果）
   * - 在途请求去重：并发调用复用同一 Promise
   * - requestId 竞态保护：方案切换后丢弃过期响应
   * - layoutParseError 容错：JSON 损坏时提示并回退空布局
   * @returns 加载完成的 Promise
   */
  function loadConfig(): Promise<void> {
    const authStore = useAuthStore()
    if (!authStore.isAuthenticated) return Promise.resolve()

    const promise = new Promise<void>((resolve, reject) => {
      loadConfigWaiters.push({ resolve, reject })
    })
    if (loadConfigDebounceTimer) clearTimeout(loadConfigDebounceTimer)
    loadConfigDebounceTimer = setTimeout(() => {
      loadConfigDebounceTimer = null
      const waiters = loadConfigWaiters
      loadConfigWaiters = []
      void settleLoadConfig(waiters)
    }, 200)
    return promise
  }

  async function settleLoadConfig(
    waiters: Array<{ resolve: () => void; reject: (reason?: unknown) => void }>,
  ): Promise<void> {
    const resolveAll = () => {
      for (const waiter of waiters) waiter.resolve()
    }
    const rejectAll = (err: unknown) => {
      for (const waiter of waiters) waiter.reject(err)
    }
    // 复用在途请求，避免重复拉取；仅当目标方案一致时才复用，
    // 否则方案切换后会复用旧方案的在途请求，导致新方案配置永不加载。
    if (loadConfigInFlight && loadConfigInFlightProfile === activeProfileId.value) {
      try {
        await loadConfigInFlight
        resolveAll()
      } catch (err) {
        rejectAll(err)
      }
      return
    }

    const requestId = ++loadConfigRequestId
    const profileAtStart = activeProfileId.value
    loadConfigInFlightProfile = profileAtStart

    const inFlight = (async () => {
      isConfigLoading.value = true
      setSuppressDirtyTracking(true)

      try {
        const res = await api.fetchProject(profileAtStart)

        // 竞态保护：若期间方案已切换则丢弃本次响应
        if (requestId !== loadConfigRequestId || activeProfileId.value !== profileAtStart) {
          return
        }
        applyLoadedProjectPayload(res.data?.data, profileAtStart)
      } catch (err) {
        handleLoadConfigError(err, requestId)
      } finally {
        // 仅当当前请求仍为最新时才重置加载状态
        if (requestId === loadConfigRequestId) {
          isConfigLoading.value = false
          layoutDirty.value = false
          nextTick(() => {
            setSuppressDirtyTracking(false)
          })
        }
      }
    })()
    loadConfigInFlight = inFlight

    try {
      await inFlight
      resolveAll()
    } catch (err) {
      rejectAll(err)
    } finally {
      // 仅当未被更新的在途请求替换时才清理，避免误清新请求的去重状态
      if (loadConfigInFlight === inFlight) {
        loadConfigInFlight = null
        loadConfigInFlightProfile = null
      }
    }
  }

  /**
   * 保存当前布局到服务端。
   * 流程：HA URL 校验 -> 克隆清理 -> 锚点规范化 -> saveProject 写入。
   * silent=true 时不弹「成功」Toast；校验/API 失败仍会 toast，并返回 false（不抛异常）。
   * 调用方必须检查返回值，勿把 false 当成成功。
   * 并发 coalesce：在途期间再次调用标记 needsResave；循环用最新 layoutConfig 再存，
   * 结束后若仍有排队（竞态）则递归再存一次。
   * @param silent 是否静默成功（不弹成功 Toast）
   * @returns 是否保存成功（最终一次写入的结果）
   */
  async function saveConfig(silent = false): Promise<boolean> {
    // 配置尚未加载完成（首屏 / 切换方案 / 上次加载失败）：layoutConfig 还是默认值或旧方案，
    // 此时写库会用这份「假数据」整份覆盖服务端布局。统一在入口拦下，
    // 避免每个调用点各写一遍 isConfigLoaded 判断（漏一个就等于给了破窗）。
    if (!isConfigLoaded.value) {
      if (!isConfigLoading.value) void loadConfig()
      if (!silent) {
        notify(
          isConfigLoading.value ? '布局仍在加载中，请稍后再保存' : '布局尚未加载完成，已重新拉取配置，请稍后再保存',
          'warning',
        )
      }
      return false
    }
    // 在途：合并排队，结束后若仍需再存则递归（避免复用旧快照丢更新）
    if (saveConfigInFlight) {
      saveConfigNeedsResave = true
      if (!silent) saveConfigQueuedSilent = false
      const ok = await saveConfigInFlight
      if (saveConfigNeedsResave) {
        return saveConfig(silent)
      }
      return ok
    }

    // HA 连接地址/令牌由 PUT /ha/connection 在服务端校验并落库，
    // 项目 layout 只保存实体绑定，因此这里不再做部署地址校验。
    saveConfigQueuedSilent = silent
    saveConfigNeedsResave = false

    saveConfigInFlight = (async () => {
      let lastOk = false
      /** 本轮是否撞上 409：结束后要重新拉取最新布局，避免拿着过期版本反复失败 */
      let conflictDetected = false
      /** 「保存期间又改过」的重存次数上限：用户边存边拖时不能无限循环。 */
      let stabiliseAttempts = 0
      try {
        do {
          const runSilent = saveConfigQueuedSilent
          saveConfigNeedsResave = false
          try {
            // 目标方案在这一刻锚定：clone 与 saveProject 之间没有 await，写入内容与目标
            // 方案必然配对；但 await 期间用户可能切走方案，所以保存后的副作用必须再核对。
            const targetProfileId = activeProfileId.value
            const layout = cloneLayoutForApi(layoutConfig)
            const sentSignature = JSON.stringify(layout)
            // 乐观锁：带上读取时的版本；服务端发现已被别人改过会返回 409
            const expectedUpdatedAt = loadedUpdatedAt
            const response = await api.saveProject(targetProfileId, {
              layout,
              ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
            })
            // 服务端返回新版本号，后续保存以此为基线
            loadedUpdatedAt = String(response?.data?.data?.updatedAt ?? '').trim() || loadedUpdatedAt
            if (activeProfileId.value !== targetProfileId) {
              // 保存期间切换了方案：这次写入落在旧方案上，已不属于「当前」状态。
              // 若继续执行下面的副作用，会把新方案刚载入的干净状态标成已保存
              // （layoutDirty=false）、并把新方案的 externalUrl 推给原生端。
              logger.warn(
                `保存期间切换了方案（${targetProfileId} -> ${activeProfileId.value}），` +
                  '本次写入已落库，但不再更新当前方案的脏标记与原生端入口',
              )
              lastOk = true
              break
            }
            // 保存成功后推送远程访问地址，原生端无需重启即可拿到新入口
            void syncServerAccessToNative(String(layout.externalUrl ?? ''))
            const changedDuringSave = JSON.stringify(cloneLayoutForApi(layoutConfig)) !== sentSignature
            if (changedDuringSave && stabiliseAttempts < 5) {
              // 保持脏 + 带着新 updatedAt 立刻再存一轮（不再多弹一次「已保存」）。
              stabiliseAttempts += 1
              saveConfigNeedsResave = true
              layoutDirty.value = true
              lastOk = true
              continue
            }
            if (changedDuringSave) {
              // 重存到上限仍在改：保留脏标记，交由 dirty watch / 用户下一次保存收尾。
              logger.warn('布局在保存期间持续变化，已保存到当前快照，剩余改动仍需再次保存')
            }
            if (!runSilent) notify('布局配置已保存', 'success')
            layoutDirty.value = changedDuringSave
            lastOk = true
          } catch (err) {
            if (isConflictError(err)) {
              // 乐观锁拒绝：别的终端已经写过这份方案。整份快照无法合并，
              // 继续说「保存成功」或强行覆盖都会抹掉对方的改动 —— 报错并重新拉取。
              logger.warn('布局保存版本冲突（其他终端已修改）')
              notify('该方案已在其他终端被修改，本次修改未保存；已重新加载最新布局，请确认后重试', 'error', 9000)
              lastOk = false
              saveConfigNeedsResave = false
              conflictDetected = true
              break
            }
            logger.error('保存UI配置失败', err)
            notify(`保存布局失败: ${getApiErrorMessage(err, err instanceof Error ? err.message : undefined)}`, 'error')
            lastOk = false
            // 失败后仍消费排队标记，避免错误状态下死循环；调用方需再次主动保存
            saveConfigNeedsResave = false
            break
          }
        } while (saveConfigNeedsResave)
        if (conflictDetected) {
          // 冲突后会整份重载服务端布局，本地这批改动将被覆盖：先落成本地草稿，
          // 载入完成时的草稿询问能把它们捞回来（用户不必凭记忆重做）。
          try {
            await preserveUnsavedDraft?.()
          } catch (draftFailure) {
            logger.debug(`保存冲突后写入本地草稿失败: ${String(draftFailure)}`)
          }
          // 冲突后把版本号 / 布局拉回服务端最新，用户刷新视角后可重新编辑再保存
          void Promise.resolve(loadConfig()).catch(() => {
            /* 重新加载失败会由 loadConfig 自己提示 */
          })
        }
        return lastOk
      } finally {
        saveConfigInFlight = null
      }
    })()

    return saveConfigInFlight
  }

  /**
   * saveConfig 的别名，默认 silent=true（不弹成功 Toast）。
   * 失败仍会 toast 并返回 false；调用方必须检查返回值。
   * @param silent 是否静默成功，默认 true
   * @returns 是否保存成功
   */
  function saveLayout(silent = true): Promise<boolean> {
    return saveConfig(silent)
  }

  return {
    mergeLayoutWithDefaults,
    applyLayoutFromRaw,
    loadConfig,
    saveConfig,
    saveLayout,
  }
}

/* ------------------------------------------------------------------
 * create-layout-profile-actions
 * ------------------------------------------------------------------ */

/* ── 原 布局方案 CRUD 与切换 的实现 ── */

/** 方案摘要信息 */
interface LayoutProfileSummary {
  /** 方案 ID */
  projectId: string
  /** 最后更新时间（可选） */
  updatedAt?: string
}

/** createLayoutProfileActions 的依赖注入参数 */
interface LayoutProfileActionsDeps {
  /** 布局配置 */
  layoutConfig: UILayoutConfig
  activeProfileId: Ref<string>
  /** 方案列表加载中标志 ref */
  isProfilesLoading: Ref<boolean>
  /** 方案列表加载失败文案 */
  profilesLoadError: Ref<string>
  /** 配置是否已加载标志 ref */
  isConfigLoaded: Ref<boolean>
  /** 统一 API 错误处理回调 */
  handleApiError: (err: unknown, fallbackMsg: string) => void
  /** 重新加载配置的回调 */
  loadConfig: () => Promise<void>
}

/**
 * 布局方案 CRUD 与切换（layout 拆分模块）。
 *
 * @param deps 依赖注入参数
 * @returns availableProfiles / fetchProfiles / createProfile / deleteProfile / switchProfile / maybeActivateProfileHomeMode
 */
export function createLayoutProfileActions(deps: LayoutProfileActionsDeps) {
  const {
    layoutConfig,
    activeProfileId,
    isProfilesLoading,
    profilesLoadError,
    isConfigLoaded,
    handleApiError,
    loadConfig,
  } = deps

  /** 可用方案列表 */
  const availableProfiles = ref<LayoutProfileSummary[]>([])

  /** success:false 时按 active/failedCount 选 toast 文案。 */
  function homeModeActivateFailureMessage(data: { error?: string; active?: boolean; failedCount?: number }): string {
    if (data?.error) return data.error
    if (data?.active !== true) return '方案已切换，但绑定的家庭模式激活失败'
    const failed = Number(data?.failedCount ?? 0)
    if (failed > 0) return `方案已切换，模式已激活但 ${failed} 个设备执行失败`
    return '方案已切换，模式已激活但部分设备执行失败'
  }

  function notifyHomeModeActivateFailure(data: { error?: string; active?: boolean; failedCount?: number }): void {
    useChromeStore().notify(homeModeActivateFailureMessage(data), data?.active === true ? 'warning' : 'error')
    logger.warn('方案切换后家庭模式激活未成功', data)
  }

  function profileHomeModeToActivate(): string | null {
    const binding = layoutConfig.profileHomeMode
    if (!binding?.autoActivate) return null
    const mode = String(binding.onSwitch || '').trim()
    return mode || null
  }

  /**
   * 若当前方案绑定了自动激活家庭模式，则触发激活。
   * 仅在 autoActivate=true 且 onSwitch 非空时执行；失败仅警告不阻断流程。
   */
  async function maybeActivateProfileHomeMode() {
    const modeId = profileHomeModeToActivate()
    if (!modeId) return
    try {
      const { data } = await activateHomeMode(modeId)
      if (data?.success === false) notifyHomeModeActivateFailure(data)
    } catch (err) {
      useChromeStore().notify('方案已切换，但绑定的家庭模式激活失败', 'error')
      logger.warn('方案切换后家庭模式激活失败', err)
    }
  }

  /**
   * 拉取服务端方案列表并更新 availableProfiles。
   * 失败时通过 handleApiError 统一处理。
   */
  async function fetchProfiles() {
    isProfilesLoading.value = true
    profilesLoadError.value = ''
    try {
      const res = await fetchConfigProfiles()
      availableProfiles.value = res.data?.data || []
    } catch (err) {
      profilesLoadError.value = '获取显示方案列表失败'
      handleApiError(err, '获取显示方案列表失败')
    } finally {
      isProfilesLoading.value = false
    }
  }

  /**
   * 以当前布局创建新方案。
   * @param name 新方案名称
   * @returns 是否创建成功
   */
  async function createProfile(name: string): Promise<boolean> {
    try {
      await saveProject(name, { layout: { ...layoutConfig } })
      await fetchProfiles()
      return true
    } catch (err) {
      handleApiError(err, '创建方案失败')
      return false
    }
  }

  /**
   * 删除指定方案。default 方案不可删除。
   * 删除当前激活方案时自动切换回 default。
   * @param id 方案 ID
   * @returns 是否删除成功
   */
  async function deleteProfile(id: string): Promise<boolean> {
    if (id === 'default') return false
    try {
      await deleteProject(id)
      await fetchProfiles()
      if (activeProfileId.value === id) {
        await switchProfile('default')
      }
      return true
    } catch (err) {
      handleApiError(err, '删除方案失败')
      return false
    }
  }

  /**
   * 切换到指定方案。
   * 依次：更新本地 ID -> 写入存储 -> 标记配置未加载 -> 同步服务端激活态 ->
   * 重载配置 -> 按绑定激活家庭模式 -> 绑定当前终端到该方案。
   * @param id 目标方案 ID
   */
  async function switchProfile(id: string): Promise<void> {
    activeProfileId.value = id
    writeStoredProfileId(id)
    isConfigLoaded.value = false
    try {
      await setActiveProject(id)
    } catch (err) {
      logger.warn('同步激活配置方案到服务端失败', err)
    }
    await loadConfig()
    await maybeActivateProfileHomeMode()
    void bindSelfTerminalProfile(id, inferTerminalLabel())
  }

  return {
    availableProfiles,
    fetchProfiles,
    createProfile,
    deleteProfile,
    switchProfile,
    maybeActivateProfileHomeMode,
  }
}
