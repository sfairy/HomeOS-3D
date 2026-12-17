/** 摄像头双画面分页圆点：`.hb-camera-pages > button[aria-pressed]` 与垂直手势。 */
import { bindVerticalPaging } from '@/studio/shared/vertical-paging'

export type CameraPageChangeHandler = (page: number) => void | (() => void)

const CAMERA_PAGE_LABELS = ['第一画面', '第二画面'] as const

/**
 * 在摄像头预览容器内挂载双画面分页。
 *
 * 返回销毁函数；销毁时移除圆点、解绑手势并取消尚未完成的活动页清理。
 * 初始会回调一次 `onPageChange(0)`（第一画面）。
 */
export function mountCameraPages(container: HTMLElement, onPageChange: CameraPageChangeHandler): () => void {
  const ownerDocument = container.ownerDocument
  const pagesHost = ownerDocument.createElement('div')
  pagesHost.className = 'hb-camera-pages'
  pagesHost.setAttribute('role', 'group')
  pagesHost.setAttribute('aria-label', '摄像头画面')

  let activePage = -1
  let disposeActivePage: (() => void) | null = null
  let disposed = false

  const selectPage = (page: number) => {
    if (disposed || page === activePage || !buttons[page]) return
    disposeActivePage?.()
    activePage = page
    buttons.forEach((button, index) => {
      button.setAttribute('aria-pressed', String(index === page))
    })
    disposeActivePage = onPageChange(page) || null
  }

  const buttons = CAMERA_PAGE_LABELS.map((label, index) => {
    const button = ownerDocument.createElement('button')
    button.type = 'button'
    button.title = label
    button.setAttribute('aria-label', label)
    button.addEventListener('click', () => selectPage(index))
    pagesHost.append(button)
    return button
  })

  container.classList.add('has-camera-pages')
  container.tabIndex = 0
  container.setAttribute('aria-label', '上下滑动或使用方向键切换画面')
  container.append(pagesHost)
  const unbindPaging = bindVerticalPaging(container, (delta) => selectPage(activePage + delta), 'button')
  selectPage(0)

  return () => {
    disposed = true
    unbindPaging()
    disposeActivePage?.()
    disposeActivePage = null
    pagesHost.remove()
    container.classList.remove('has-camera-pages')
  }
}
