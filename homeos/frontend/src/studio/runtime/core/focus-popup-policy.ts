/** 宿主持有聚焦弹窗（摄像头 / 扫地机）的纯判定：runtime 与契约检查共用。 */

export type FocusDevicePopupKind = 'camera' | 'vacuum' | null

/** 0.9.9：扫地机「仅聚焦」不弹宿主持有控制面板；只有显式强制预览时才允许打开。 */
export function shouldSkipFocusDevicePopup(
  focusDeviceKind: FocusDevicePopupKind,
  clickAction: unknown,
  forcePreview: boolean,
): boolean {
  return !forcePreview && focusDeviceKind === 'vacuum' && clickAction === 'focus'
}

/** `preview-device-panel` 是否直接走宿主弹窗（摄像头 / 扫地机），不再绕舞台 `panel` 模式。 */
export function isHostPopupPreviewCommand(
  focusCommandName: unknown,
  editingModuleKind: unknown,
  editingSecurityKind: unknown,
): boolean {
  return (
    focusCommandName === 'preview-device-panel' &&
    (editingModuleKind === 'vacuum' || (editingModuleKind === 'security' && editingSecurityKind === 'camera'))
  )
}
