/** MDI 图标名 → 随前端产物发布的 SVG 静态 URL。 */
const MDI_ICON_VERSION = '7.4.47'
const MDI_ICON_BASE = `/static/vendor/mdi/${MDI_ICON_VERSION}/svg/`
const MDI_ICON_NAME = /^[a-z0-9-]+$/

/** 支持 `mdi:home` 与 `home` 两种写法；非法名称返回空串（调用方按“无图标”处理）。 */
export function resolveMdiIconUrl(iconName: unknown): string {
  const normalized = String(iconName || '')
    .trim()
    .replace(/^mdi:/, '')
  return MDI_ICON_NAME.test(normalized) ? `${MDI_ICON_BASE}${normalized}.svg` : ''
}
