import { shellConfirm } from '@/studio/platform/shell-chrome'
import { type StudioAppRuntime } from '../app/runtime/contract'

/**
 * 楼层删除、导出存档删除和灯光提示已经改走外壳确认框；这里保留外壳确认框的薄封装。
 */

/** 楼层删除与灯光提示统一走外壳确认框，和设备页、布局恢复同一套图标、语气和按钮。 */
export function confirmFloorDeletion(floorName: string): Promise<boolean> {
  return shellConfirm({
    title: '删除这个楼层？',
    message: '确定删除“' + floorName + '”吗？这一层的绘图数据不会保留，此操作无法撤销。',
    confirmLabel: '删除楼层',
    cancelLabel: '取消',
    tone: 'danger',
  })
}

export function showDrawingLightNotice(litLightCount: number): Promise<void> {
  return shellConfirm({
    title: '灯光开启较多',
    message: '同时开启较多灯光可能导致卡顿，建议配置完成后关闭，需要时再开启。\n\n当前已开启：' + litLightCount + ' 盏',
    confirmLabel: '知道了',
    cancelLabel: '关闭',
    tone: 'warning',
  }).then(() => undefined)
}

/**
 * Vue HMR / 壳层重挂会重建 StudioDialogs，boot 里缓存的 dialog 引用会变成
 * `isConnected === false`；对游离节点调 showModal 会抛 InvalidStateError，
 * 409 冲突框永远打不开，保存状态机也就卡死。
 */
function resolveLiveSaveConflictDialog(runtime: StudioAppRuntime): HTMLDialogElement | null {
  const cached = runtime.saveConflictDialogElement
  if (cached instanceof HTMLDialogElement && cached.isConnected) return cached
  const live = runtime.selectElement?.('#save-conflict-dialog')
  return live instanceof HTMLDialogElement && live.isConnected ? live : null
}

/** 确保「导出本地副本」按钮在（可能被 Vue 重建的）冲突对话框上仍然存在。 */
function ensureSaveConflictExportButton(dialog: HTMLDialogElement): void {
  if (dialog.querySelector('#save-conflict-export')) return
  const actions = dialog.querySelector('.dialog-actions')
  if (!actions) return
  const exportButton = document.createElement('button')
  exportButton.id = 'save-conflict-export'
  exportButton.type = 'button'
  exportButton.textContent = '导出本地副本'
  actions.append(exportButton)
}

/** 补导出按钮，并让 Esc 关不掉冲突框（三个出口必须选一个）；重复调用无副作用。 */
export function prepareSaveConflictDialog(dialog: unknown): void {
  if (!(dialog instanceof HTMLDialogElement)) return
  ensureSaveConflictExportButton(dialog)
  if (dialog.dataset.conflictCancelGuarded) return
  dialog.dataset.conflictCancelGuarded = '1'
  dialog.addEventListener('cancel', (event) => event.preventDefault())
}

/** 打开 409 冲突对话框；节点游离时改查直播 DOM，失败只 toast，绝不抛进 autosave。 */
function openSaveConflictDialog(runtime: StudioAppRuntime): void {
  const dialog = resolveLiveSaveConflictDialog(runtime)
  if (!dialog) {
    runtime.showToast('保存冲突：找不到冲突对话框，请刷新页面后重试。', 'error')
    return
  }
  prepareSaveConflictDialog(dialog)
  try {
    if (!dialog.open) dialog.showModal()
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    runtime.showToast(message || '无法打开保存冲突对话框，请刷新页面后重试。', 'error')
  }
}

/** 记下 409 冲突现场（服务器最新 / 本地场景 / 目标版本）并弹出三出口对话框。 */
export function recordSaveConflict(
  runtime: StudioAppRuntime,
  conflictLatest: unknown,
  conflictLocalScene: unknown,
  conflictTargetVersion: unknown,
) {
  runtime.appCtx.pendingConflict = {
    latest: conflictLatest,
    localScene: conflictLocalScene,
    targetVersion: conflictTargetVersion,
  }
  runtime.showSaveState('等待处理保存冲突', 'error')
  openSaveConflictDialog(runtime)
}

/* 导出弹窗：尺寸/锁定比例/楼层选择/打包入口。
 * 从 `studio-app/boot.ts` 整块搬出：读 `appCtx` 与导出句柄，写 `appCtx.*` 与 DOM。 */
export function bindExportDialogWiring(deps: Record<string, any>): void {
  const {
    appCtx,
    closeExportCompleteDialog,
    closePresetRenameDialog,
    exportDialogElement,
    exportFloorSelectElement,
    exportHeightInput,
    exportLockRatioInput,
    exportPackageButton,
    exportPresetAddButton,
    exportPresetDeleteButton,
    exportPresetRenameButton,
    exportPresetRenameDialogElement,
    exportPresetRenameFormElement,
    exportPresetRenameInputElement,
    exportPresetSlotsElement,
    exportWidthInput,
    formatPresetLabel,
    generateExportBundle,
    handleCanvasSizeInput,
    makeUniquePresetName,
    markDocumentDirty,
    normalizeActiveExportPresetSlot,
    normalizeExportPresetSlots,
    openExportDialog,
    openPresetDeleteDialog,
    openPresetRenameDialog,
    refreshCanvasSizeUi,
    renderExportPresetSlots,
    saveAsNewPreset,
    selectElement,
    selectExportPresetSlot,
    selectPreviewFloor,
    showToast,
    stateViewportAspectGetCanvasSize,
    syncExportControls,
  } = deps
  selectElement('#export-complete-close').addEventListener('click', closeExportCompleteDialog)
  selectElement('#export-complete-confirm').addEventListener('click', closeExportCompleteDialog)
  exportPresetSlotsElement.addEventListener('click', (presetSlotClickEvent: any) => {
    const closestPresetSlotButton = presetSlotClickEvent.target.closest('[data-export-preset-slot]')
    closestPresetSlotButton && selectExportPresetSlot(Number(closestPresetSlotButton.dataset.exportPresetSlot))
  })
  exportPresetAddButton.addEventListener('click', saveAsNewPreset)
  exportPresetRenameButton.addEventListener('click', openPresetRenameDialog)
  exportPresetDeleteButton.addEventListener('click', openPresetDeleteDialog)
  selectElement('#export-preset-rename-close').addEventListener('click', closePresetRenameDialog)
  selectElement('#export-preset-rename-cancel').addEventListener('click', closePresetRenameDialog)
  exportPresetRenameDialogElement.addEventListener('cancel', (presetRenameDialogCancelEvent: any) => {
    presetRenameDialogCancelEvent.preventDefault(), closePresetRenameDialog()
  })
  exportPresetRenameFormElement.addEventListener('submit', (presetRenameSubmitEvent: any) => {
    presetRenameSubmitEvent.preventDefault()
    const presetRenameSubmitEventExportPresetSlots = normalizeExportPresetSlots(appCtx.studioProject?.exportPresets),
      activePresetSlotIndex = normalizeActiveExportPresetSlot(
        appCtx.studioProject?.activeExportPresetSlot,
        presetRenameSubmitEventExportPresetSlots.length,
      ),
      activePresetSlotIndexActivePresetSlot = presetRenameSubmitEventExportPresetSlots[activePresetSlotIndex]
    if (!activePresetSlotIndexActivePresetSlot) {
      closePresetRenameDialog()
      return
    }
    const presetLabel = formatPresetLabel(activePresetSlotIndexActivePresetSlot, activePresetSlotIndex),
      uniquePresetName = makeUniquePresetName(exportPresetRenameInputElement.value, activePresetSlotIndex)
    ;(activePresetSlotIndexActivePresetSlot.name = uniquePresetName),
      (appCtx.studioProject.exportPresets = presetRenameSubmitEventExportPresetSlots),
      closePresetRenameDialog(),
      renderExportPresetSlots(),
      markDocumentDirty(),
      uniquePresetName !== presetLabel && showToast('已重命名为“' + uniquePresetName + '”。', 'success')
  })
  /* 导出存档删除已迁 shellConfirm（openPresetDeleteDialog 内确认） */
  exportDialogElement.addEventListener('input', (exportDialogInputEvent: any) => {
    exportDialogInputEvent.target?.closest?.('#export-preset-slots') || syncExportControls()
  })
  exportDialogElement.addEventListener('change', (exportDialogChangeEvent: any) => {
    exportDialogChangeEvent.target?.closest?.('#export-preset-slots') || syncExportControls()
  })
  exportDialogElement.addEventListener('click', (exportDialogClickEvent: any) => {
    exportDialogClickEvent.target?.closest?.('[data-camera-view], [data-camera-mode], [data-camera-rotate-top]') &&
      syncExportControls()
  })
  exportWidthInput.addEventListener('input', () => handleCanvasSizeInput('width'))
  exportHeightInput.addEventListener('input', () => handleCanvasSizeInput('height'))
  exportWidthInput.addEventListener('change', () => handleCanvasSizeInput('width', true))
  exportHeightInput.addEventListener('change', () => handleCanvasSizeInput('height', true))
  exportLockRatioInput.addEventListener('change', () => {
    const { width: viewportPixelWidth, height: viewportPixelHeight } = stateViewportAspectGetCanvasSize()
    exportLockRatioInput.checked && (appCtx.exportAspectRatio = viewportPixelWidth / viewportPixelHeight),
      refreshCanvasSizeUi()
  })
  selectElement('#export-use-fixed').addEventListener('click', openExportDialog)
  exportFloorSelectElement.addEventListener('change', () => selectPreviewFloor(exportFloorSelectElement.value))
  exportPackageButton.addEventListener('click', generateExportBundle)
}
