/**
 * 3D 加载失败的**短码**文案与资源复核（上游 0.9.4 `load-diagnostics.js`）。
 *
 * ## 为什么不直接显示 error.message
 *
 * 舞台是「宿主 + iframe + 两个 chunk」四段式加载，失败点分散在授权、样式、程序、
 * 舞台页面、图形能力、户型数据、材质与超时上。原始错误要么是英文 URL，要么是一句
 * 泛泛的「加载失败」，用户和客服都无法定位。
 *
 * 这里给每一类失败一个稳定短码（`3D-A01` 这种），文案末尾带上短码，屏上看到的
 * 「3D 控件样式未能载入（3D-H01）」可以直接被复述进工单。
 *
 * ## 就地重试的前提
 *
 * 部分失败是「chunk 下载到了坏副本」而不是「服务不可用」，重试之前先用
 * `refreshStageResource` 带 `cache: 'reload'` 与 `integrity` 把资源重取一遍，
 * 避免浏览器缓存里的坏副本让重试永远失败。
 */

import { withRequestTimeout } from './request-timeout'

/** 短码 → 用户可读文案（顺序与上游一致）。 */
const DIAGNOSTIC_TEXT: Readonly<Record<string, string>> = Object.freeze({
  '3D-A01': '登录或配对已失效，请重新登录或配对。',
  '3D-A02': '当前授权未开放 3D 交互，请查看授权信息。',
  '3D-A03': '暂时无法验证 3D 授权，正在重试。',
  '3D-H01': '3D 控件样式未能载入。',
  '3D-H02': '3D 控件程序未能载入。',
  '3D-S01': '3D 舞台页面未能完整载入。',
  '3D-S02': '3D 舞台程序未能启动。',
  '3D-G01': '此设备暂时无法创建 3D 画面。',
  '3D-G02': '3D 图形连接已中断，正在等待恢复。',
  '3D-D01': '户型数据未能载入。',
  '3D-M01': '部分材质未能载入，已使用基础外观。',
  '3D-T01': '3D 舞台尚未响应。',
  '3D-T02': '3D 舞台已响应，户型画面仍在准备。',
})

/** 3D 加载短码的联合类型（便于调用方收敛，而不是到处写裸字符串）。 */
export type LoadDiagnosticCode = keyof typeof DIAGNOSTIC_TEXT

/** 短码 → 「文案（短码）」；未知码返回空串（调用方各自决定兜底文案）。 */
export function loadDiagnosticText(code: string | null | undefined): string {
  return code && Object.hasOwn(DIAGNOSTIC_TEXT, code) ? `${DIAGNOSTIC_TEXT[code]}（${code}）` : ''
}

/** 资源类别：舞台程序 / 启动脚本 / 舞台样式。 */
export type StageResourceKind = 'studio' | 'startup' | 'style'

interface ResourceSelector {
  /** 元素标签：脚本或样式。 */
  tag: 'script' | 'link'
  /** 取 URL 的属性名。 */
  attribute: 'src' | 'href'
  /** URL 路径判定。 */
  pattern: RegExp
}

/**
 * 三类舞台资源的定位规则。
 *
 * 同时覆盖上游的固定路径与本仓库的构建产物：Vite 会把入口打成 `assets/...` 的哈希文件，
 * 因此判据放宽到「路径里带 3d-studio / stage-startup / interaction3d 且扩展名相符」。
 */
const RESOURCE_SELECTORS: Readonly<Record<StageResourceKind, ResourceSelector>> = Object.freeze({
  studio: { tag: 'script', attribute: 'src', pattern: /\/3d-studio\/[^?#]*\.js$/i },
  startup: { tag: 'script', attribute: 'src', pattern: /stage-startup[^?#]*\.js$/i },
  style: { tag: 'link', attribute: 'href', pattern: /interaction3d[^?#]*\.css$/i },
})

/**
 * 用 `cache: 'reload'` + `integrity` 重新取一遍舞台资源。
 *
 * @returns 是否真的重取了（找不到带 integrity 的同源元素时返回 `false`，不视为失败）
 */
export async function refreshStageResource(
  doc: Document | null | undefined,
  kind: StageResourceKind,
  timeoutMs = 15_000,
): Promise<boolean> {
  if (!doc || !Object.hasOwn(RESOURCE_SELECTORS, kind)) return false
  const { tag, attribute, pattern } = RESOURCE_SELECTORS[kind]
  const view = doc.defaultView
  const element = Array.from(doc.querySelectorAll<HTMLElement>(`${tag}[${attribute}][integrity]`)).find((candidate) => {
    const raw = candidate.getAttribute(attribute)
    if (!raw) return false
    let url: URL
    try {
      url = new URL(raw, doc.baseURI)
    } catch {
      return false
    }
    return (
      Boolean(candidate.getAttribute('integrity')) && url.origin === view?.location.origin && pattern.test(url.pathname)
    )
  })
  const url = element?.getAttribute(attribute)
  const integrity = element?.getAttribute('integrity')
  if (!element || !url || !integrity || !view) return false
  await withRequestTimeout(timeoutMs, async (signal) => {
    const response = await view.fetch(url, {
      cache: 'reload',
      credentials: 'same-origin',
      integrity,
      signal,
    })
    if (!response.ok) throw new Error('舞台资源复核失败')
    await response.arrayBuffer()
  })
  return true
}
