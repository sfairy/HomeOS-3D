/**
 * 摄像头动态视野字段（`camera-view-settings.js`）。
 *
 * 五个字段与范围在编辑器、运行期渲染和后端 `config_sections.py` 三处保持一致：
 * - `viewEnabled`：是否显示视野范围（默认开启）；
 * - `viewAnimated`：是否播放动态光波（默认开启）；
 * - `viewAngle`：视野角度 15–180（默认 90）；
 * - `viewDistance`：视野距离 0.5–20 米（默认 3）；
 * - `viewTransparency`：视野透明度 0–100（默认 60）。
 */
export type CameraViewBooleanFieldKey = 'viewEnabled' | 'viewAnimated'
export type CameraViewNumberFieldKey = 'viewAngle' | 'viewDistance' | 'viewTransparency'
export type CameraViewFieldKey = CameraViewBooleanFieldKey | CameraViewNumberFieldKey

export type CameraViewFieldDefinition = Readonly<{
  key: CameraViewFieldKey
  label: string
  fallback: boolean | number
  min?: number
  max?: number
  step?: number
}>

export type CameraViewSettings = {
  viewEnabled: boolean
  viewAnimated: boolean
  viewAngle: number
  viewDistance: number
  viewTransparency: number
}

export const cameraViewFields: ReadonlyArray<CameraViewFieldDefinition> = Object.freeze([
  Object.freeze({ key: 'viewEnabled', label: '显示视野', fallback: true }),
  Object.freeze({ key: 'viewAnimated', label: '动态光波', fallback: true }),
  Object.freeze({ key: 'viewAngle', label: '视野角度（°）', fallback: 90, min: 15, max: 180, step: 1 }),
  Object.freeze({ key: 'viewDistance', label: '视野距离（米）', fallback: 3, min: 0.5, max: 20, step: 0.1 }),
  Object.freeze({ key: 'viewTransparency', label: '视野透明度（%）', fallback: 60, min: 0, max: 100, step: 1 }),
])

/** 把摄像头绑定上的原始字段归一化为合法的 5 项设置（缺省 / 越界均回落）。 */
export function cameraViewSettings(source: any): CameraViewSettings {
  const normalized: Record<string, boolean | number> = {}
  const candidate = source && typeof source === 'object' ? source : {}
  for (const { key, fallback, min, max } of cameraViewFields) {
    const value = candidate[key]
    if (typeof fallback === 'boolean') normalized[key] = typeof value === 'boolean' ? value : fallback
    else normalized[key] = Number.isFinite(value) ? Math.min(max ?? value, Math.max(min ?? value, value)) : fallback
  }
  return normalized as CameraViewSettings
}
