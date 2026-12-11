/**
 * 组合弹窗文档的定位与变更原语。
 *
 * 编辑器里「在 draft 里定位 popup → 定位 module → 改 properties」这段查找此前在
 * `home-custom-popup-editor.ts` 里逐字重复了 11 次（每处还各写一遍 `type !== 'x'` 防御）。
 * 这里收成三个函数：定位 popup、定位 module、按类型守卫地修改 module。
 */
export interface PopupMutatorContext {
  mutateDocument: (mutateDraft: (draftDocument: any) => void) => void
}

/** 在文档草稿里按 id 找组合弹窗。 */
export function findPopup(draftDocument: any, popupId: any) {
  return (draftDocument?.customPopups || []).find((popup: any) => popup.id === popupId) || null
}

/** 在文档草稿里按「弹窗 id + 模块 id」找模块。 */
export function findPopupModule(draftDocument: any, popupId: any, moduleId: any) {
  return findPopup(draftDocument, popupId)?.modules?.find((module: any) => module.id === moduleId) || null
}

/**
 * 只在模块存在且类型匹配时执行修改。
 *
 * 类型断言放在这里而不是每个调用点：弹窗文档可能被并发编辑（另一处删了模块 / 换了类型），
 * 调用方拿到的 `module` 已经是草稿里的当前对象，直接改即可。
 */
export function mutatePopupModule(
  ctx: PopupMutatorContext,
  popupId: any,
  moduleId: any,
  expectedType: string,
  update: (module: any) => void,
) {
  ctx.mutateDocument((draftDocument: any) => {
    const module = findPopupModule(draftDocument, popupId, moduleId)
    if (!module || module.type !== expectedType) return
    update(module)
  })
}

/** 合并式修改 `module.properties`（最常用的一种 update）。 */
export function updatePopupModuleProperties(
  ctx: PopupMutatorContext,
  popupId: any,
  moduleId: any,
  expectedType: string,
  patch: Record<string, unknown>,
) {
  mutatePopupModule(ctx, popupId, moduleId, expectedType, (module) => {
    module.properties = { ...(module.properties || {}), ...patch }
  })
}
