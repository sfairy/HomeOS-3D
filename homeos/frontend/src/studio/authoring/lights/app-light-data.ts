/** studio-app.ts 的灯光属性数据与工具函数。仅依赖自身参数与导入的几何工具。 */

import { clamp, spotLightBrightnessResponse } from '../plan/geometry'
import { finite } from '../loaders/number'

/** 灯光预设目录（色温 / 亮度 / 范围 / 角度）。 */
export const lightPresetCatalog = {
  downlight: {
    temperature: 3000,
    brightness: 48,
    range: 3.2,
    angle: 48,
  },
  ceilinglight: {
    temperature: 3500,
    brightness: 62,
    range: 5,
    angle: 110,
  },
  striplight: {
    temperature: 3000,
    brightness: 42,
    range: 3.5,
    angle: 100,
  },
}

/** 灯光强度系数（按类型冻结）。 */
export const lightIntensityFactor = Object.freeze({
  downlight: 1.1,
  ceilinglight: 0.792,
  striplight: 1.3,
})

/** 灯具额定光通量（流明）。 */
export const lightFluxLumens: Readonly<Record<string, number>> = Object.freeze({
  downlight: 420,
  ceilinglight: 1800,
  striplight: 350,
})

/** 圆锥光束的立体角（球面度，sr）。θ 是整个光束角，不是半角。 */
function coneSolidAngle(beamAngleDeg: number) {
  const halfAngle = (clamp(finite(beamAngleDeg, 90), 1, 179) * Math.PI) / 360
  // 下限兜底：极窄光束（<2°）时立体角趋近 0，坎德拉会算到无穷大。
  return Math.max(2 * Math.PI * (1 - Math.cos(halfAngle)), 2e-4)
}

/** 光通量（lm）+ 光束角（°）→ 轴向光强（cd）。 */
function candelaFromFlux(fluxLumens: number, beamAngleDeg: number) {
  return Math.max(finite(fluxLumens, 0), 0) / coneSolidAngle(beamAngleDeg)
}

/** 面光源亮度（cd·m⁻²，Three.js `RectAreaLight.intensity` 的单位）。 */
function rectAreaLuminanceFromFlux(fluxPerMeter: number, lengthMeters: number, widthMeters: number) {
  const area = Math.max(finite(lengthMeters, 0.1) * finite(widthMeters, 0.1), 1e-3)
  return (Math.max(finite(fluxPerMeter, 0), 0) * Math.max(finite(lengthMeters, 0.1), 0.1)) / (Math.PI * area)
}

const lightRenderCalibrationReference = Object.freeze({
  downlight: { fluxLumens: 420, beamAngleDeg: 48, renderValue: 520 },
  ceilinglight: { fluxLumens: 1800, beamAngleDeg: 110, renderValue: 680 },
})

const downlightRenderGain =
  lightRenderCalibrationReference.downlight.renderValue /
  candelaFromFlux(
    lightRenderCalibrationReference.downlight.fluxLumens,
    lightRenderCalibrationReference.downlight.beamAngleDeg,
  )

const lightRenderGain: Readonly<Record<string, number>> = Object.freeze({
  downlight: downlightRenderGain,
  ceilinglight:
    lightRenderCalibrationReference.ceilinglight.renderValue /
    candelaFromFlux(
      lightRenderCalibrationReference.ceilinglight.fluxLumens,
      lightRenderCalibrationReference.ceilinglight.beamAngleDeg,
    ),
  striplight: downlightRenderGain,
})

/** 亮度百分比 → 强度倍率（所有灯型同一条曲线）。 */
export function lightBrightnessResponse(lightTypeKey: string, brightnessRatio: number, isEmbedStage = false) {
  const ratio = Math.max(finite(brightnessRatio, 0), 0)
  return isEmbedStage ? ratio : spotLightBrightnessResponse(lightTypeKey, ratio) * Math.max(1, ratio)
}

/** 窄光束下的坎德拉上限（相对标定参考值的倍数）。 */
const LIGHT_CANDELA_MAX_RATIO = 3

/** 按灯型取「光通量 + 光束角 → 渲染坎德拉」，含标定与上限。 */
export function renderCandelaFromFlux(lightTypeKey: string, fluxLumens: number, beamAngleDeg: number) {
  const reference = lightRenderCalibrationReference[lightTypeKey as keyof typeof lightRenderCalibrationReference] as
      | { renderValue?: number }
      | undefined,
    calibrated =
      candelaFromFlux(fluxLumens, beamAngleDeg) * (lightRenderGain[lightTypeKey] ?? lightRenderGain.downlight)
  return reference?.renderValue ? Math.min(calibrated, reference.renderValue * LIGHT_CANDELA_MAX_RATIO) : calibrated
}

/** 按灯型取「光通量 + 发光面 → 渲染亮度」，含标定。 */
export function renderLuminanceFromFlux(
  lightTypeKey: string,
  fluxPerMeter: number,
  lengthMeters: number,
  widthMeters: number,
) {
  return (
    rectAreaLuminanceFromFlux(fluxPerMeter, lengthMeters, widthMeters) *
    (lightRenderGain[lightTypeKey] ?? lightRenderGain.striplight)
  )
}

/** 灯光角度上限（按类型）。 */
const lightAngleLimit = {
  downlight: 120,
  ceilinglight: 150,
  striplight: 120,
}

/** 按灯光类型取角度上限（未知类型默认 120）。 */
export function lightAngleLimitForType(lightTypeKey: any) {
  return (lightAngleLimit as any)[lightTypeKey] || 120
}

/** 灯光属性字段表（label / input 选择器 / 单位）。 */
export const lightPropertyFields = {
  lightTemperature: {
    label: '色温',
    input: '#light-temperature',
    unit: 'K',
  },
  lightBrightness: {
    label: '亮度',
    input: '#light-brightness',
    unit: '%',
  },
  lightRange: {
    label: '照射范围',
    input: '#light-range',
    unit: 'm',
  },
  lightAngle: {
    label: '光束角',
    input: '#light-angle',
    unit: '°',
  },
  elevation: {
    label: '离地高度',
    input: '#item-elevation',
    unit: 'm',
  },
}

/** 生活场景 → 色温分档。顺序有意义：先卧室（"主卧"会同时命中"卧"），再厨卫书房，最后客厅餐厅。 */
const ROOM_KELVIN_RULES: ReadonlyArray<{ kelvin: number; pattern: RegExp }> = Object.freeze([
  { kelvin: 2700, pattern: /卧室|主卧|次卧|儿童房|老人房|床头|衣帽间|bed\s*room/i },
  { kelvin: 4000, pattern: /厨房|卫浴|卫生间|浴室|洗手间|书房|办公|工作区|kitchen|bath|study/i },
  { kelvin: 3000, pattern: /客厅|起居|餐厅|火锅|玄关|走廊|过道|楼梯|阳台|living|dining|hall/i },
])

/** 按灯组名取建议色温；没命中任何房间关键词时返回 null（保持原值）。 */
function roomLightKelvin(lightGroupName: unknown): number | null {
  const groupName = typeof lightGroupName === 'string' ? lightGroupName : ''
  if (!groupName) return null
  for (const rule of ROOM_KELVIN_RULES) if (rule.pattern.test(groupName)) return rule.kelvin
  return null
}

/** 新建灯具时的色温：只有在「仍是该灯型的出厂色温」时才按房间改，用户手调过的（或者从其他灯复制过来的）一律不覆盖。 */
/** 按灯型取预设；未知灯型按筒灯处理。 */
export function lightPresetFor(lightTypeKey: string) {
  return (
    (lightPresetCatalog as unknown as Record<string, typeof lightPresetCatalog.downlight>)[lightTypeKey] ??
    lightPresetCatalog.downlight
  )
}

export function autoLightKelvin(
  lightTypeKey: string,
  lightGroupName: unknown,
  currentKelvin: number | null | undefined,
) {
  const preset = lightPresetFor(lightTypeKey),
    resolvedKelvin = finite(currentKelvin, preset.temperature),
    suggestedKelvin = roomLightKelvin(lightGroupName)
  if (suggestedKelvin === null || Math.abs(resolvedKelvin - preset.temperature) > 1) {
    if (typeof document !== 'undefined')
      document.documentElement.dataset.lightAutoKelvin = suggestedKelvin === null ? '' : 'manual'
    return resolvedKelvin
  }
  if (typeof document !== 'undefined')
    document.documentElement.dataset.lightAutoKelvin = String(lightGroupName) + '@' + suggestedKelvin + 'K'
  return suggestedKelvin
}

/** 按字段名规范化灯光属性值（范围 / 精度 / 角度上限）。 */
export function normalizeLightPropertyValue(lightPropertyName: any, propertyValue: any, maxAngleLimit: any) {
  return lightPropertyName === 'lightTemperature'
    ? Math.round(clamp(finite(propertyValue, 3000), 2200, 6500))
    : lightPropertyName === 'lightBrightness'
      ? Math.round(clamp(finite(propertyValue, 50), 0, 100))
      : lightPropertyName === 'lightRange'
        ? Math.round(clamp(finite(propertyValue, 3.5), 0.5, 10) * 10) / 10
        : lightPropertyName === 'lightAngle'
          ? Math.round(clamp(finite(propertyValue, 90), 15, lightAngleLimitForType(maxAngleLimit)))
          : lightPropertyName === 'elevation'
            ? Math.round(clamp(finite(propertyValue, 2.7), 0, 6) * 100) / 100
            : finite(propertyValue)
}

/** 按字段名格式化灯光属性值（附加单位）。 */
export function formatLightPropertyValue(fieldName: any, fieldValue: any) {
  const fieldSpec = (lightPropertyFields as any)[fieldName]
  if (!fieldSpec) return String(fieldValue)
  const fixed = ['lightRange', 'elevation'].includes(fieldName)
    ? Number(fieldValue).toFixed(fieldName === 'elevation' ? 2 : 1)
    : Math.round(fieldValue)
  return ['%', '°'].includes(fieldSpec.unit) ? '' + fixed + fieldSpec.unit : fixed + ' ' + fieldSpec.unit
}
