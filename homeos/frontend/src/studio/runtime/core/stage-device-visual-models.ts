/**
 * 设备面板模型化图标注册表：把设备档案的 `deviceKind` / `modelType` 映射到对应 GLB 造型的 SVG 绘制函数。
 */
import { HOME_MODEL_BUILDERS } from './stage-device-visual-models-home'
import { LIVING_MODEL_BUILDERS } from './stage-device-visual-models-living'
import { TECH_MODEL_BUILDERS } from './stage-device-visual-models-tech'
import type { MdBuilder } from './stage-device-visual-models-kit'

const MODEL_BUILDERS: Record<string, MdBuilder> = {
  ...HOME_MODEL_BUILDERS,
  ...TECH_MODEL_BUILDERS,
  ...LIVING_MODEL_BUILDERS,
}

/** 设备类型 → 模型图标绘制键（大多数同名，少数需要规范化）。 */
const DEVICE_KIND_TO_MODEL: Record<string, string> = {
  // 家用电器
  'water-purifier': 'water-purifier',
  'electric-kettle': 'electric-kettle',
  'health-kettle': 'health-kettle',
  dishwasher: 'dishwasher',
  washer: 'washer',
  'floor-washer': 'floor-washer',
  rangehood: 'range-hood',
  cooktop: 'gas-stove',
  'gas-stove': 'gas-stove',
  dryer: 'dryer',
  humidifier: 'humidifier',
  dehumidifier: 'dehumidifier',
  heater: 'heater',
  'electric-valve': 'electric-valve',
  'aroma-diffuser': 'aroma-diffuser',
  'disinfection-cabinet': 'disinfection-cabinet',
  toilet: 'toilet',
  // 厨房小家电
  ricecooker: 'rice-cooker',
  steamoven: 'steam-oven',
  'air-fryer': 'air-fryer',
  'pressure-cooker': 'pressure-cooker',
  tea_bar_machine: 'tea-bar-machine',
  pipelinewaterpurifier: 'water-dispenser',
  juicer: 'juicer',
  'bread-maker': 'bread-maker',
  'power-blender': 'power-blender',
  microwave: 'microwave',
  'coffee-machine': 'coffee-machine',
  // 宠物 / 办公 / 网络 / 计量
  'switch-console': 'switch-console',
  playstation: 'playstation',
  'pet-feeder': 'pet-feeder',
  'smart-litter-box': 'litter-box',
  'solar-panel': 'solar-panel',
  'pet-fountain': 'pet-fountain',
  aquarium: 'aquarium',
  'pet-dryer': 'pet-dryer',
  printer: 'printer',
  '3d-printer': 'printer-3d',
  router: 'router',
  'home-network-cabinet': 'network-cabinet',
  'smart-socket-86': 'socket',
  'electric-meter': 'electric-meter',
  'gas-meter': 'gas-meter',
  'water-meter': 'water-meter',
}

function resolvePlantModel(hint: string) {
  if (hint.includes('decor-small-plant') || hint.includes('小盆栽')) return 'plant-small'
  if (hint.includes('monstera') || hint.includes('龟背')) return 'plant-monstera'
  if (hint.includes('snake') || hint.includes('虎皮') || hint.includes('虎尾')) return 'plant-snake'
  if (hint.includes('palm') || hint.includes('散尾')) return 'plant-palm'
  if (hint.includes('pothos') || hint.includes('绿萝')) return 'plant-pothos'
  if (
    hint.includes('flower') ||
    hint.includes('orchid') ||
    hint.includes('lily') ||
    hint.includes('anthurium') ||
    hint.includes('hydrangea') ||
    /兰|花|掌|绣球/.test(hint)
  )
    return 'plant-flower'
  return 'plant'
}

/**
 * 解析设备面板右侧图标应使用的模型造型键。
 * 返回 `null` 表示沿用通用/既有专属图形（例如冰箱整机有可开合门体的专属互动图形）。
 */
export function resolveModelVisualKind(item: any): string | null {
  const deviceKind = String(item?.deviceKind || '')
  if (!deviceKind || deviceKind === 'fridge') return null
  const modelHint = String(item?.modelType || item?.modelId || '').toLowerCase()
  const labelHint = String(item?.label || item?.deviceName || item?.deviceLabel || '').toLowerCase()
  const hint = `${modelHint} ${labelHint}`

  if (deviceKind === 'computer')
    return modelHint.includes('laptop') || labelHint.includes('笔记本') ? 'laptop' : 'desktop'
  if (deviceKind === 'sofa') {
    if (modelHint.includes('sofa-l') || /l\s*型|拐角/.test(labelHint)) return 'sofa-l'
    if (modelHint.includes('single') || labelHint.includes('单人')) return 'sofa-single'
    return 'sofa'
  }
  if (deviceKind === 'bed') return modelHint.includes('round') || labelHint.includes('圆形') ? 'bed-round' : 'bed'
  if (deviceKind === 'plant') return resolvePlantModel(hint)
  if (deviceKind === 'smallcar') {
    if (modelHint.includes('suv') || labelHint.includes('越野')) return 'suv'
    if (modelHint.includes('scooter') || labelHint.includes('踏板')) return 'scooter'
    return 'car'
  }
  if (deviceKind === 'game-console') {
    return modelHint.includes('switch') || labelHint.includes('switch') ? 'switch-console' : 'playstation'
  }

  const mapped = DEVICE_KIND_TO_MODEL[deviceKind] || deviceKind
  return MODEL_BUILDERS[mapped] ? mapped : null
}

export { MODEL_BUILDERS }
