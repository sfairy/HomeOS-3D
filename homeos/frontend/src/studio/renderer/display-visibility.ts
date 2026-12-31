/** 显示区域可见性统一门控：页面隐藏或仪表盘屏保激活期间暂停时钟、日夜与轮询。 */

export const saverActive = (doc: Document | undefined = globalThis.document): boolean =>
  doc?.documentElement?.dataset?.hbScreensaver === 'true'

export const displaySuspended = (doc: Document | undefined = globalThis.document): boolean =>
  doc?.visibilityState === 'hidden' || saverActive(doc)

export function observeDisplayVisibility(doc: Document, listener: () => void): () => void {
  doc.addEventListener?.('visibilitychange', listener)
  doc.documentElement?.addEventListener?.('hb-screensaver-change', listener)
  return () => {
    doc.removeEventListener?.('visibilitychange', listener)
    doc.documentElement?.removeEventListener?.('hb-screensaver-change', listener)
  }
}
