import type { DomControl } from '@/studio/shared/util/dom'
import { requestInteraction3dAccess, getInteraction3dEditorView, waitInteraction3dEditorView } from './bridge'
import { createInteraction3dCover, updateInteraction3dCoverMessage } from './cover'

/**
 * 控件卡片封面：缩略图 + 授权状态。
 *
 * `getInteraction3dEditorView` / `waitInteraction3dEditorView` 仅保留 re-export：
 * 检查器主流程（editor.ts）继续从这里拿，避免既有 import 方改动。
 */
export { getInteraction3dEditorView, waitInteraction3dEditorView }

export function renderInteraction3dThumbnail(thumbnailButton: any) {
  thumbnailButton.classList.add('interaction3d-thumbnail')
  thumbnailButton.append(createInteraction3dCover())
}
const cardStateByButton = new WeakMap()
export async function updateInteraction3dCard(cardButton: any) {
  const cardState = {
    denied: cardStateByButton.get(cardButton)?.denied === true,
  }
  cardStateByButton.set(cardButton, cardState)
  cardButton.disabled = true
  cardButton.title = '3D 交互'
  const titleElement = (cardButton as DomControl).querySelector<DomControl>('.interaction3d-cover-title')
  titleElement!.hidden = false
  cardState.denied || updateInteraction3dCoverMessage(titleElement, ['正在验证 3D 交互授权…'])
  try {
    if ((await requestInteraction3dAccess(), cardStateByButton.get(cardButton) !== cardState)) return
    cardState.denied = false
    cardButton.disabled = false
    cardButton.title = '添加 3D 交互控件'
    titleElement!.hidden = true
  } catch (accessError: any) {
    if (cardStateByButton.get(cardButton) !== cardState) return
    cardState.denied ||= accessError?.status === 403
    titleElement!.hidden = false
    updateInteraction3dCoverMessage(
      titleElement,
      cardState.denied
        ? undefined
        : [accessError?.status === 401 ? '登录状态已失效，请重新登录' : '暂时无法验证授权，请稍后重试'],
    )
    cardButton.title = accessError?.status === 403 ? '3D 交互' : '3D 交互暂时无法连接，请稍后重试'
  }
}
