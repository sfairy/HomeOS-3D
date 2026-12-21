/** 页面动作：删除页面后的导航引用重映射与确认流程（从 `lifecycle.ts` 拆出，便于单独验证与复用）。 */
import { confirmAction } from '../../shared/ui'
import { clone } from '../editor'

export interface DeletePageDeps {
  editorCtx: any
  handleOperationError: (error: any) => void
  projectSummary: (document: any, fallbackPagePath: string | null) => Promise<any>
}

/** 删除页面后，把指向它的导航按钮与 navigate 动作改指回退页（没有回退页则移除）。 */
export function remapDeletedPageReferences(
  scannedComponent: any,
  pagePath: string,
  deletedName: string | undefined,
  fallbackPagePath: string | null,
  fallbackName: string | undefined,
): void {
  for (const actionKind of scannedComponent || []) {
    if (
      ((actionKind.properties = {
        ...(actionKind.properties || {}),
      }),
      actionKind.type === 'navigation-button' && actionKind.properties.targetPage === pagePath)
    ) {
      ;(!actionKind.properties.mainText ||
        actionKind.properties.mainText === '页面导航' ||
        actionKind.properties.mainText === deletedName) &&
        (actionKind.properties.mainText = fallbackName || '页面导航')
      const upperCase = String(pagePath).replace(/[-_]+/g, ' ').toUpperCase()
      ;(!actionKind.properties.secondaryText ||
        actionKind.properties.secondaryText === 'NAVIGATION' ||
        actionKind.properties.secondaryText === upperCase) &&
        (actionKind.properties.secondaryText = fallbackPagePath
          ? String(fallbackPagePath).replace(/[-_]+/g, ' ').toUpperCase()
          : 'NAVIGATION')
      fallbackPagePath ? (actionKind.properties.targetPage = fallbackPagePath) : delete actionKind.properties.targetPage
    }
    actionKind.actions = {
      ...(actionKind.actions || {}),
    }
    for (const scannedPage of ['tap', 'doubleTap', 'hold'])
      actionKind.actions[scannedPage]?.type === 'navigate' &&
        actionKind.actions[scannedPage]?.target === pagePath &&
        (actionKind.type === 'navigation-button' && fallbackPagePath
          ? (actionKind.actions[scannedPage] = {
              type: 'navigate',
              target: fallbackPagePath,
            })
          : delete actionKind.actions[scannedPage])
    remapDeletedPageReferences(actionKind.children, pagePath, deletedName, fallbackPagePath, fallbackName)
  }
}

/** 确认并删除页面，随后重映射所有引用并落盘。 */
export async function deletePageWithConfirm(activePage: any, deps: DeletePageDeps): Promise<void> {
  const { editorCtx, handleOperationError, projectSummary } = deps
  const pagePath = activePage.path
  const pageName = activePage.name
  const confirmed = await confirmAction({
    title: '删除页面',
    message:
      '确认删除页面“' + pageName + '”？\n页面内的主页面控件会一并删除。删除最后一个页面后，可以从左侧重新新建页面。',
    confirmLabel: '确认删除',
    cancelLabel: '取消',
    tone: 'danger',
  })
  if (!confirmed) return
  const deletePageDocument = clone(editorCtx.activeProject.document),
    deletedPageIndex = deletePageDocument.pages.findIndex(
      (deletedPageCandidate: any) => deletedPageCandidate.path === pagePath,
    )
  if (deletedPageIndex < 0) {
    handleOperationError(new Error('页面已经不存在，请刷新后重试。'))
    return
  }
  const deletedPage = deletePageDocument.pages[deletedPageIndex]
  deletePageDocument.pages.splice(deletedPageIndex, 1)
  const fallbackPagePath =
      deletePageDocument.pages[Math.max(0, deletedPageIndex - 1)]?.path || deletePageDocument.pages[0]?.path || null,
    fallbackPage = deletePageDocument.pages.find(
      (fallbackCandidate: any) => fallbackCandidate.path === fallbackPagePath,
    )
  deletePageDocument.defaultPagePath === pagePath && (deletePageDocument.defaultPagePath = fallbackPagePath)
  const remap = (components: unknown) =>
    remapDeletedPageReferences(components, pagePath, deletedPage?.name, fallbackPagePath, fallbackPage?.name)
  remap(deletePageDocument.sharedComponents)
  for (const deletePageError of deletePageDocument.pages) remap(deletePageError.components)
  try {
    await projectSummary(deletePageDocument, fallbackPagePath)
  } catch (onComponentMenuClick: any) {
    handleOperationError(onComponentMenuClick)
  }
}
