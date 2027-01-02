/** MDI 图标名 → 后端按需图标接口 URL（源 SVG 不再作为静态文件整体分发）。 */
const MDI_ICON_BASE = '/api/v1/icons/asset/'
const MDI_ICON_NAME = /^[a-z0-9-]+$/

/** 支持 `mdi:home` 与 `home` 两种写法；非法名称返回空串（调用方按“无图标”处理）。 */
export function resolveMdiIconUrl(iconName: unknown): string {
  const normalized = String(iconName || '')
    .trim()
    .replace(/^mdi:/, '')
  return MDI_ICON_NAME.test(normalized) ? `${MDI_ICON_BASE}${normalized}.svg` : ''
}
