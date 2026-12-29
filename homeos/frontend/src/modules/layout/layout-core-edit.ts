/** 布局核心编辑状态：编辑历史、编辑模式动作、楼层部件动作与核心状态。 */
import { type Ref, computed, nextTick, reactive, ref } from 'vue'
import type { FloatingWidget, UILayoutConfig } from '@/modules/layout/layout-config'
import { getDefaultLayout } from '@/modules/layout/defaults'
import { readStoredProfileId } from '@/modules/layout/create-layout-state'
import { createLayoutDirtyTracking } from '@/modules/layout/create-layout-dirty-tracking'
import { pruneMissingLayoutKeys } from '@/modules/layout/prune-layout-keys'
import { clonePlain } from '@/core/format/values'

/* ------------------------------------------------------------------
 * create-edit-history-state
 * ------------------------------------------------------------------ */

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

  /** 是否可撤销：past 栈至少需要 2 个快照 */
  const canUndoEdit = computed(() => editHistoryPast.value.length > 1)
  /** 是否可重做：future 栈非空即可 */
  const canRedoEdit = computed(() => editHistoryFuture.value.length > 0)

  /** 撤销：当前状态入 future，弹出 past 栈顶恢复前一快照。past.length <= 1 时直接返回。 */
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

  /** 重做：从 future 弹出顶部快照，将当前状态压入 past 再恢复。future 为空时直接返回。 */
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

/** 放置实体载荷：id 为 entity_id，type 为可选 widget 类型提示 */
interface PlacementEntityPayload {
  id: string
  type?: string
}

interface EditModeActionsDeps {
  /** 布局配置 */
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
  /** 临时抑制 dirty 跟踪的回调（批量操作时使用） */
  setSuppressDirtyTracking: (v: boolean) => void
  /** 推送编辑历史的回调 */
  pushEditHistory: (immediate?: boolean, force?: boolean) => void
  /** 清空编辑历史的回调 */
  clearEditHistory: () => void
  /** 重新加载配置的回调（丢弃本地修改） */
  loadConfig: (options?: { immediate?: boolean }) => Promise<void>
}

/**
 * 编辑模式进入/退出与放置实体控制。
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

  /** 切换编辑模式。退出时若有未保存修改弹确认；进入时清空历史并推送初始快照。 */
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

  /** 确认退出编辑模式：丢弃本地修改并重新加载远端配置。 */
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
   * 切换放置实体：已选中同一实体则取消。仅在编辑模式下生效。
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

interface FloorWidgetActionsDeps {
  /** 布局配置 */
  layoutConfig: UILayoutConfig
  /** 脏标志 ref */
  layoutDirty: Ref<boolean>
  /** 推送编辑历史的回调 */
  pushEditHistory: (immediate?: boolean, force?: boolean) => void
}

/**
 * 顶层浮动部件增删改。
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

/**
 * @returns layoutConfig / layoutDirty / activeProfileId / 各种加载旗标 / setSuppressDirtyTracking
 */
export function createLayoutCoreState() {
  // 脏标志：任何对 layoutConfig 的修改都会触发 dirty watch 标记 true
  const layoutDirty = ref(false)
  // 布局配置主状态（reactive 深响应，由 dirty watch 跟踪）
  const layoutConfig = reactive<UILayoutConfig>(clonePlain(getDefaultLayout()))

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
  // 局部程序化写入的抑制计数：与上面的全局开关独立，`runWithoutDirtyTracking` 成对增减，
  // 避免与 loadConfig 的长生命周期抑制互相覆盖。
  let transientDirtySuppressionDepth = 0
  /** 设置 dirty 跟踪抑制开关；批量操作期间调用 true，结束后 nextTick 内调用 false */
  function setSuppressDirtyTracking(v: boolean) {
    suppressDirtyTracking = v
  }

  /**
   * 在回调内抑制 dirty 跟踪，直到下一个 tick 的深 watch 冲刷结束才恢复。
   *
   * 为什么不在回调结束时就恢复：`layoutConfig` 的深 watch 默认 `flush: 'pre'`，
   * 回调是异步的；同步地 `setSuppressDirtyTracking(true) → mutate → setSuppressDirtyTracking(false)`
   * 时 watch 回调执行时抑制已经解除，仍会把程序化写入（服务端同步的配置副本、保存后的脱敏占位符等）
   * 误记成「未保存的布局修改」。这些写入随后会被 beforeunload 写成草稿，刷新时又弹出
   * 「恢复未保存的布局修改」。
   *
   * 仅用于**同步**写入：异步流程请在每个同步写入点分别包一层。
   */
  function runWithoutDirtyTracking(fn: () => void): void {
    transientDirtySuppressionDepth += 1
    try {
      fn()
    } finally {
      void nextTick(() => {
        transientDirtySuppressionDepth = Math.max(0, transientDirtySuppressionDepth - 1)
      })
    }
  }

  // 注册 dirty 跟踪 watch：深 watch layoutConfig，未抑制且配置已加载时标记 dirty
  createLayoutDirtyTracking({
    layoutConfig,
    layoutDirty,
    isConfigLoaded,
    isSuppressing: () => suppressDirtyTracking || transientDirtySuppressionDepth > 0,
  })

  /**
   * 认证变更（登出 / 401）时重置核心布局状态。
   * pruneMissingLayoutKeys 先删除默认布局里没有的键，避免上一账号独有的顶层配置残留。
   */
  function resetCoreState(): void {
    isConfigLoading.value = false
    isConfigLoaded.value = false
    layoutDirty.value = false
    isProfilesLoading.value = false
    profilesLoadError.value = ''
    activeProfileId.value = 'default'
    const defaults = clonePlain(getDefaultLayout()) as unknown as Record<string, unknown>
    pruneMissingLayoutKeys(layoutConfig as unknown as Record<string, unknown>, defaults)
    Object.assign(layoutConfig, defaults)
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
    runWithoutDirtyTracking,
    resetCoreState,
  }
}
