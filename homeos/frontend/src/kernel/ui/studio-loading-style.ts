const STUDIO_LOADING_STYLE_HREF = '/static/3d-studio/studio-loading.css'
const STYLE_ELEMENT_ID = 'studio-loading-style'

/** 注入（幂等）首屏遮罩样式表；返回是否已在文档中。 */
export function ensureStudioLoadingStyle(doc: Document = document): boolean {
  if (doc.getElementById(STYLE_ELEMENT_ID)) return true
  // 可能已由服务端模板或上一版逻辑挂上：按 href 判重，避免重复请求。
  const existing = doc.querySelector(`link[rel="stylesheet"][href="${STUDIO_LOADING_STYLE_HREF}"]`)
  if (existing) return true
  const link = doc.createElement('link')
  link.id = STYLE_ELEMENT_ID
  link.rel = 'stylesheet'
  link.href = STUDIO_LOADING_STYLE_HREF
  doc.head.append(link)
  return true
}
