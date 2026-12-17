import { versionedAssetUrl } from '@/kernel/core/asset-version'

const STUDIO_LOADING_STYLE_PATH = '/static/3d-studio/studio-loading.css'
const STYLE_ELEMENT_ID = 'studio-loading-style'

/** 注入（幂等）首屏遮罩样式表；返回是否已在文档中。 */
export function ensureStudioLoadingStyle(doc: Document = document): boolean {
  if (doc.getElementById(STYLE_ELEMENT_ID)) return true
  const href = versionedAssetUrl(STUDIO_LOADING_STYLE_PATH)
  // 可能已由服务端模板或上一版逻辑挂上：按路径判重，避免重复请求（href 可能带 `?v=`）。
  const pathKey = href.split(/[?#]/)[0]
  const existing = [...doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].find(
    (link) => (link.getAttribute('href') || '').split(/[?#]/)[0] === pathKey,
  )
  if (existing) return true
  const link = doc.createElement('link')
  link.id = STYLE_ELEMENT_ID
  link.rel = 'stylesheet'
  link.href = href
  doc.head.append(link)
  return true
}
