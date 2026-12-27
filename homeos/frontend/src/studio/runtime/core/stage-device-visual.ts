import { MODEL_BUILDERS, resolveModelVisualKind } from './stage-device-visual-models'
import { renderModelDrawing } from './stage-device-visual-models-kit'

/** 栈 D 设备弹窗右上角 CSS 交互动态图工厂。与灯光 `i3d-lamp-*` 同定位语义；各面板注入 onActivate 承接开关等主操作。 */
export type StageDeviceVisualKind =
  | 'climate'
  | 'water-heater'
  | 'bath-heater'
  | 'air-purifier'
  | 'boiler'
  | 'fan'
  | 'ceiling-fan'
  | 'exhaust-fan'
  | 'cover'
  | 'airer'
  | 'television'
  | 'projector'
  | 'speaker'
  | 'lock'
  | 'nas'
  | 'fridge'
  // 模型化图标（对齐 public/static/models/library 内的 GLB 造型）
  | 'water-dispenser'
  | 'water-purifier'
  | 'range-hood'
  | 'gas-stove'
  | 'rice-cooker'
  | 'pressure-cooker'
  | 'steam-oven'
  | 'microwave'
  | 'dishwasher'
  | 'washer'
  | 'dryer'
  | 'air-fryer'
  | 'tea-bar-machine'
  | 'coffee-machine'
  | 'electric-kettle'
  | 'health-kettle'
  | 'juicer'
  | 'power-blender'
  | 'bread-maker'
  | 'humidifier'
  | 'dehumidifier'
  | 'heater'
  | 'electric-valve'
  | 'aroma-diffuser'
  | 'disinfection-cabinet'
  | 'toilet'
  | 'floor-washer'
  | 'router'
  | 'printer'
  | 'printer-3d'
  | 'network-cabinet'
  | 'socket'
  | 'electric-meter'
  | 'gas-meter'
  | 'water-meter'
  | 'switch-console'
  | 'playstation'
  | 'pet-feeder'
  | 'litter-box'
  | 'pet-fountain'
  | 'pet-dryer'
  | 'aquarium'
  | 'solar-panel'
  | 'desktop'
  | 'laptop'
  | 'sofa'
  | 'sofa-single'
  | 'sofa-l'
  | 'bed'
  | 'bed-round'
  | 'plant'
  | 'plant-monstera'
  | 'plant-palm'
  | 'plant-snake'
  | 'plant-pothos'
  | 'plant-flower'
  | 'plant-small'
  | 'car'
  | 'suv'
  | 'scooter'
  | 'generic'

export { resolveModelVisualKind }

type StageDeviceVisualState = {
  kind?: StageDeviceVisualKind
  on?: boolean
  running?: boolean
  available?: boolean
  disabled?: boolean
  interactive?: boolean
  label?: string
  accent?: string
  mode?: string
  visualMode?: string
  targetTemperature?: number | string | null
  position?: number | null
  /** 梦幻帘叶片角度 0–100；50 约等于 90° 打开。 */
  tiltPosition?: number | null
  /** 梦幻帘：轨道开合与叶片角度分离。 */
  dream?: boolean
  moving?: boolean
  locked?: boolean
  jammed?: boolean
  busy?: boolean
  /** 门锁图形语义：locked / unlocked / locking / unlocking / jammed / unknown。为空时退回 locked 布尔。 */
  lockState?: string
  playing?: boolean
  artworkUrl?: string | null
  status?: 'normal' | 'warning' | 'off' | 'unknown' | string
  lightOn?: boolean
  coverDirection?: 'left' | 'right' | 'split' | string
  displayText?: string
  hidden?: boolean
  /** 冰箱图形各开口的开合态（true = 打开）：left/right 为上冷藏室对开门，top/bottom 为下冷冻室两层抽屉。缺省或未绑定门磁时全部按闭合渲染。 */
  fridgeOpenings?: {
    left?: boolean
    right?: boolean
    top?: boolean
    bottom?: boolean
  } | null
  /** 待机环境态：设备未配置状态规则（status = none）时仍以慢速动效展示模型图标，但不算「已开启」。 */
  ambient?: boolean
  /** 联动强度 0–1：驱动光晕、亮度与运行类动画的整体幅度。 */
  intensity?: number
  /** 档位 0–1：风速 / 音量 / 亮度等，驱动转速、气流条数、声环振幅。 */
  level?: number
  /** 进度 0–1：电视播放进度 / 窗帘位置 / 晾衣架升降 / 阀门开度等。 */
  progress?: number | null
  /** 水流态：管线机仅在出水 binary_sensor 打开时流动，不随屏幕亮起一直流水。 */
  flowing?: boolean
  /** 目标或当前温度：驱动读数辉光与热水器液位/热光。 */
  temperature?: number | null
  /** 音量 0–1（缺省时可作为 level 的别名）。 */
  volume?: number
  /** 色温 / 灯带亮度 0–1。 */
  lightTemperature?: number
  /** 负载 0–1：NAS 盘位活跃度 / 设备状态强度。 */
  load?: number
}

type CreateStageDeviceVisualOptions = {
  kind?: StageDeviceVisualKind
  document?: Document
  onActivate?: () => void
}

/** 只有环境类图形（空调 / 热水器 / 浴霸 / 净化器 / 风扇）使用 climate-mode 档位变量。 */
const CLIMATE_VISUAL_KINDS = new Set<StageDeviceVisualKind>([
  'climate',
  'water-heater',
  'bath-heater',
  'air-purifier',
  'boiler',
  'fan',
  'ceiling-fan',
  'exhaust-fan',
])
/** 带 64px 小显示屏的图形：文案必须压缩成短码，避免长状态文案溢出。 */
const DISPLAY_VISUAL_KINDS = new Set<StageDeviceVisualKind>([
  'climate',
  'water-heater',
  'bath-heater',
  'air-purifier',
  'boiler',
])
const CLIMATE_MODE_SHORT_LABEL: Record<string, string> = {
  cool: '制冷',
  heat: '制热',
  dry: '除湿',
  fan: '送风',
  auto: '自动',
  heat_cool: '自动',
}
const DISPLAY_TEXT_MAX_CHARS = 4
function compactDisplayText(raw: unknown, mode: unknown, active: boolean) {
  const cleaned = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned) {
    const chars = Array.from(cleaned)
    return chars.length > DISPLAY_TEXT_MAX_CHARS ? chars.slice(0, DISPLAY_TEXT_MAX_CHARS).join('') : cleaned
  }
  const shortLabel = CLIMATE_MODE_SHORT_LABEL[String(mode ?? '').toLowerCase()]
  if (shortLabel) return shortLabel
  return active ? '运行' : 'ON'
}

/** 门锁图形能表达的语义档位；其余状态（unknown/unavailable/未绑定）都归到 unknown。 */
const LOCK_VISUAL_STATES = new Set(['locked', 'unlocked', 'locking', 'unlocking', 'jammed'])
const LOCK_STATE_ARIA = {
  locked: '，已上锁',
  unlocked: '，已解锁',
  locking: '，正在上锁',
  unlocking: '，正在解锁',
  jammed: '，门锁卡住',
} as Record<string, string>

function el(doc: Document, tag: string, className = '', text = '') {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function clamp01(value: unknown, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback
  const numeric = Number(value)
  return Number.isFinite(numeric) ? Math.max(0, Math.min(1, numeric)) : fallback
}

function finiteNumber(value: unknown) {
  if (value === null || value === undefined || value === '') return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

/** 玻璃机身高光层：统一放在机身最上层，由 CSS 提供弧形反光。 */
function glassSheen(doc: Document) {
  return el(doc, 'i', 'i3d-device-glass-sheen')
}

/** 状态 LED 小圆点。 */
function statusLed(doc: Document, className = 'i3d-device-led') {
  return el(doc, 'i', className)
}

function withTinyDots(doc: Document, parent: HTMLElement, count: number, className = '') {
  for (let index = 0; index < count; index += 1) parent.append(el(doc, 'i', className))
  return parent
}

/**
 * 灯光吊灯图形（灯光弹窗 / 灯光组合卡片 / 主灯光面板共用）。
 * 保留 `.i3d-lamp-drawing`、`.i3d-lamp-aura`、`.i3d-lamp-body`、`.i3d-lamp-cord/shade/bulb/filament` 类名。
 */
export function buildLampDrawing(ownerDocument: Document = globalThis.document) {
  const drawing = el(ownerDocument, 'span', 'i3d-lamp-drawing')
  drawing.setAttribute('aria-hidden', 'true')
  const aura = el(ownerDocument, 'span', 'i3d-lamp-aura')
  const body = el(ownerDocument, 'span', 'i3d-lamp-body')
  for (const partName of ['cord', 'cap', 'shade', 'bulb', 'filament']) {
    body.append(el(ownerDocument, 'i', 'i3d-lamp-' + partName))
  }
  drawing.append(aura, body)
  return drawing
}

function buildClimateDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--climate')
  const aura = el(doc, 'i', 'i3d-device-climate-aura')
  const unit = el(doc, 'span', 'i3d-device-climate-unit')
  const fascia = el(doc, 'i', 'i3d-device-climate-fascia')
  const brand = el(doc, 'span', 'i3d-device-climate-brand', 'AIR')
  const display = el(doc, 'strong', 'i3d-device-climate-display', 'OFF')
  const vent = el(doc, 'span', 'i3d-device-climate-vent')
  withTinyDots(doc, vent, 5)
  unit.append(glassSheen(doc), fascia, brand, display, statusLed(doc), vent)
  const airflow = el(doc, 'span', 'i3d-device-climate-airflow')
  withTinyDots(doc, airflow, 5)
  drawing.append(aura, unit, airflow)
  return { drawing, display }
}

function buildWaterHeaterDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--climate is-water-heater')
  const aura = el(doc, 'i', 'i3d-device-heater-aura')
  const tank = el(doc, 'span', 'i3d-device-heater-tank')
  const gauge = el(doc, 'span', 'i3d-device-heater-gauge')
  gauge.append(el(doc, 'i', ''))
  const display = el(doc, 'strong', 'i3d-device-climate-display', 'OFF')
  tank.append(
    glassSheen(doc),
    el(doc, 'i', 'i3d-device-heater-band left'),
    el(doc, 'i', 'i3d-device-heater-band right'),
    el(doc, 'i', 'i3d-device-heater-panel'),
    display,
    gauge,
    statusLed(doc),
  )
  const waves = el(doc, 'span', 'i3d-device-heater-waves')
  withTinyDots(doc, waves, 3)
  drawing.append(aura, tank, waves)
  return { drawing, display }
}

function buildBathHeaterDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--climate is-bath-heater')
  const aura = el(doc, 'i', 'i3d-device-bath-aura')
  const panel = el(doc, 'span', 'i3d-device-bath-panel')
  const lamps = el(doc, 'span', 'i3d-device-bath-lamps')
  withTinyDots(doc, lamps, 4, 'i3d-device-bath-lamp')
  const display = el(doc, 'strong', 'i3d-device-climate-display', 'OFF')
  const vent = el(doc, 'span', 'i3d-device-bath-vent')
  withTinyDots(doc, vent, 4)
  panel.append(glassSheen(doc), lamps, display, statusLed(doc), vent)
  const heat = el(doc, 'span', 'i3d-device-bath-heat')
  withTinyDots(doc, heat, 3)
  drawing.append(aura, panel, heat)
  return { drawing, display }
}

function buildPurifierDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--climate is-purifier')
  const aura = el(doc, 'i', 'i3d-device-purifier-aura')
  const body = el(doc, 'span', 'i3d-device-purifier-body')
  body.append(
    el(doc, 'i', 'i3d-device-purifier-top'),
    el(doc, 'i', 'i3d-device-purifier-band'),
    el(doc, 'i', 'i3d-device-purifier-vent'),
    el(doc, 'i', 'i3d-device-purifier-ring'),
    el(doc, 'i', 'i3d-device-purifier-display'),
    statusLed(doc),
    glassSheen(doc),
  )
  const airflow = el(doc, 'span', 'i3d-device-climate-airflow')
  withTinyDots(doc, airflow, 5)
  drawing.append(aura, body, airflow)
  return { drawing, display: null }
}

function buildFanDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--climate is-fan')
  const aura = el(doc, 'i', 'i3d-device-fan-aura')
  const body = el(doc, 'span', 'i3d-device-fan-body')
  const ring = el(doc, 'i', 'i3d-device-fan-ring')
  const rotor = el(doc, 'span', 'i3d-device-fan-rotor')
  for (let index = 0; index < 3; index += 1) rotor.append(el(doc, 'i', 'i3d-device-fan-blade'))
  rotor.append(el(doc, 'i', 'i3d-device-fan-hub'))
  body.append(glassSheen(doc), ring, rotor, el(doc, 'i', 'i3d-device-fan-stem'), el(doc, 'i', 'i3d-device-fan-base'))
  drawing.append(aura, body)
  return { drawing, display: null }
}

/** 吊扇：对齐场景里的吊扇模型 —— 顶部吸顶罩 + 吊杆 + 三片扇叶 + 电机壳体 + 底部灯盘。 */
function buildCeilingFanDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--ceiling-fan')
  const aura = el(doc, 'i', 'i3d-device-ceiling-fan-aura')
  const body = el(doc, 'span', 'i3d-device-ceiling-fan-body')
  body.append(el(doc, 'i', 'i3d-device-ceiling-fan-canopy'), el(doc, 'i', 'i3d-device-ceiling-fan-rod'))
  const rotor = el(doc, 'span', 'i3d-device-ceiling-fan-rotor')
  for (let index = 0; index < 3; index += 1) rotor.append(el(doc, 'i', 'i3d-device-ceiling-fan-blade'))
  body.append(rotor, el(doc, 'i', 'i3d-device-ceiling-fan-motor'), el(doc, 'i', 'i3d-device-ceiling-fan-light'))
  drawing.append(aura, body)
  return { drawing, display: null }
}

/** 排气扇：对齐场景里的排气扇模型 —— 方形面板 + 圆形风道 + 三片叶轮 + 四角螺丝。 */
function buildExhaustFanDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--exhaust-fan')
  const aura = el(doc, 'i', 'i3d-device-exhaust-fan-aura')
  const body = el(doc, 'span', 'i3d-device-exhaust-fan-body')
  body.append(glassSheen(doc), el(doc, 'i', 'i3d-device-exhaust-fan-bore'))
  const rotor = el(doc, 'span', 'i3d-device-exhaust-fan-rotor')
  for (let index = 0; index < 3; index += 1) rotor.append(el(doc, 'i', 'i3d-device-exhaust-fan-blade'))
  rotor.append(el(doc, 'i', 'i3d-device-exhaust-fan-hub'))
  const screws = el(doc, 'span', 'i3d-device-exhaust-fan-screws')
  withTinyDots(doc, screws, 4)
  body.append(rotor, screws)
  drawing.append(aura, body)
  return { drawing, display: null }
}

/** 梦幻帘完全收拢时相邻叶片的堆叠步距（px）：取略小于叶片间距的值，让收拢后的叶片互相压住而不是完全重合成一条线。 */
const SLAT_GATHER_STEP_PX = 6.5

function buildCoverDrawing(doc: Document, kind: StageDeviceVisualKind) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--cover')
  drawing.classList.toggle('is-airer', kind === 'airer')
  const windowPane = el(doc, 'i', 'i3d-device-cover-window')
  const rail = el(doc, 'i', 'i3d-device-cover-rail')
  const left = el(doc, 'i', 'i3d-device-cover-panel left')
  const right = el(doc, 'i', 'i3d-device-cover-panel right')
  const slats = el(doc, 'span', 'i3d-device-cover-slats')
  // 叶片数固定 13：再密会在窗洞里糊成一片，再疏则看不出「帘」。
  const slatTotal = 13
  for (let i = 0; i < slatTotal; i += 1) {
    const slat = el(doc, 'span', 'i3d-device-cover-slat')
    slat.style.setProperty('--i3d-cover-slat-index', String(i))
    // 叶片本体单独一层 <i>：翻转角度（rotateY）只作用在它上面，外层负责收拢位移。
    slat.append(el(doc, 'i', ''))
    slats.append(slat)
  }
  drawing.append(windowPane, rail, left, right, slats)
  if (kind === 'airer') {
    const airer = el(doc, 'span', 'i3d-device-airer')
    airer.append(
      el(doc, 'i', 'i3d-device-airer-glow'),
      el(doc, 'i', 'i3d-device-airer-lamp'),
      el(doc, 'span', 'i3d-device-airer-rack'),
    )
    const rack = airer.querySelector('.i3d-device-airer-rack')!
    for (let i = 0; i < 3; i += 1) rack.append(el(doc, 'i'))
    drawing.append(airer)
  }
  return { drawing }
}

/** 壁挂炉：壁挂机身 + 温度屏 + 燃烧窗/火焰 + 水路散热波纹 + 循环泵。 */
function buildBoilerDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--boiler')
  const aura = el(doc, 'i', 'i3d-device-boiler-aura')
  const body = el(doc, 'span', 'i3d-device-boiler-body')
  const panel = el(doc, 'span', 'i3d-device-boiler-panel')
  const display = el(doc, 'strong', 'i3d-device-boiler-display', 'OFF')
  panel.append(display, statusLed(doc))
  const window = el(doc, 'span', 'i3d-device-boiler-window')
  const flame = el(doc, 'span', 'i3d-device-boiler-flame')
  for (let index = 0; index < 3; index += 1) flame.append(el(doc, 'i', 'i3d-device-boiler-flame-tongue'))
  window.append(flame)
  const pump = el(doc, 'span', 'i3d-device-boiler-pump')
  pump.append(el(doc, 'i', 'i3d-device-boiler-pump-hub'))
  const pipes = el(doc, 'span', 'i3d-device-boiler-pipes')
  body.append(glassSheen(doc), panel, window, pump, pipes)
  const circuit = el(doc, 'span', 'i3d-device-boiler-circuit')
  const waves = el(doc, 'span', 'i3d-device-boiler-waves')
  withTinyDots(doc, waves, 3)
  drawing.append(aura, body, circuit, waves)
  return { drawing, display }
}

/** 投影仪：机身 + 镜头 + 光束 + 扫描线。 */
function buildProjectorDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--projector')
  const aura = el(doc, 'i', 'i3d-device-projector-aura')
  const beam = el(doc, 'span', 'i3d-device-projector-beam')
  const scan = el(doc, 'span', 'i3d-device-projector-scan')
  const body = el(doc, 'span', 'i3d-device-projector-body')
  const lens = el(doc, 'span', 'i3d-device-projector-lens')
  lens.append(el(doc, 'i', 'i3d-device-projector-lens-glass'), el(doc, 'i', 'i3d-device-projector-lens-core'))
  body.append(
    glassSheen(doc),
    lens,
    el(doc, 'i', 'i3d-device-projector-vent'),
    el(doc, 'i', 'i3d-device-projector-feet'),
    statusLed(doc),
  )
  drawing.append(aura, beam, scan, body)
  return { drawing, display: null }
}

function buildTelevisionDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--television')
  const glow = el(doc, 'i', 'i3d-device-tv-glow')
  const bezel = el(doc, 'span', 'i3d-device-tv-bezel')
  const screen = el(doc, 'span', 'i3d-device-tv-screen')
  const artwork = el(doc, 'img', 'i3d-device-tv-artwork') as HTMLImageElement
  artwork.alt = ''
  artwork.hidden = true
  screen.append(
    artwork,
    el(doc, 'i', 'i3d-device-tv-sheen'),
    el(doc, 'i', 'i3d-device-tv-scan'),
    el(doc, 'i', 'i3d-device-tv-progress'),
  )
  bezel.append(glassSheen(doc), screen)
  const stand = el(doc, 'i', 'i3d-device-tv-stand')
  const led = el(doc, 'i', 'i3d-device-tv-led')
  drawing.append(glow, bezel, stand, led)
  return { drawing, artwork }
}

function buildSpeakerDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--speaker')
  const aura = el(doc, 'i', 'i3d-device-speaker-aura')
  const waves = el(doc, 'span', 'i3d-device-speaker-waves')
  for (let index = 0; index < 3; index += 1) waves.append(el(doc, 'i', 'i3d-device-speaker-ring'))
  const body = el(doc, 'span', 'i3d-device-speaker-body')
  const disc = el(doc, 'span', 'i3d-device-speaker-disc')
  const artwork = el(doc, 'img', 'i3d-device-speaker-artwork') as HTMLImageElement
  artwork.alt = ''
  artwork.hidden = true
  disc.append(artwork, el(doc, 'i', 'i3d-device-speaker-groove'))
  body.append(
    el(doc, 'i', 'i3d-device-speaker-grille'),
    el(doc, 'i', 'i3d-device-speaker-tweeter'),
    disc,
    el(doc, 'i', 'i3d-device-speaker-light'),
    el(doc, 'i', 'i3d-device-speaker-progress'),
    glassSheen(doc),
  )
  drawing.append(aura, waves, body)
  return { drawing, artwork }
}

function buildLockDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--lock')
  const aura = el(doc, 'i', 'i3d-device-lock-aura')
  const shackle = el(doc, 'i', 'i3d-device-lock-shackle')
  const body = el(doc, 'span', 'i3d-device-lock-body')
  body.append(glassSheen(doc), el(doc, 'i', 'i3d-device-lock-keyhole'), statusLed(doc))
  drawing.append(aura, shackle, body)
  return { drawing }
}

function buildNasDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--nas')
  const aura = el(doc, 'i', 'i3d-device-nas-aura')
  const chassis = el(doc, 'span', 'i3d-device-nas-chassis')
  const bays = el(doc, 'span', 'i3d-device-nas-bays')
  for (let i = 0; i < 4; i += 1) bays.append(el(doc, 'i', 'i3d-device-nas-bay'))
  chassis.append(
    glassSheen(doc),
    el(doc, 'i', 'i3d-device-nas-panel'),
    bays,
    statusLed(doc, 'i3d-device-nas-led'),
    el(doc, 'i', 'i3d-device-nas-power'),
  )
  drawing.append(aura, el(doc, 'i', 'i3d-device-nas-feet'), chassis)
  return { drawing }
}

/** 冰箱图形：对齐场景里的对开门冰箱模型 —— 上冷藏室左右对开门，下冷冻室两层抽屉。各开口的开合由 `fridgeOpenings` 驱动，门磁变化时随时重绘。 */
function buildFridgeDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--fridge')
  const body = el(doc, 'span', 'i3d-device-fridge-body')

  const upperCompartment = el(doc, 'span', 'i3d-device-fridge-compartment top')
  upperCompartment.append(el(doc, 'i', 'i3d-device-fridge-cavity'))
  for (const side of ['left', 'right']) {
    const door = el(doc, 'span', 'i3d-device-fridge-door ' + side)
    door.append(el(doc, 'i', 'i3d-device-fridge-handle'))
    upperCompartment.append(door)
  }

  const lowerCompartment = el(doc, 'span', 'i3d-device-fridge-compartment bottom')
  lowerCompartment.append(el(doc, 'i', 'i3d-device-fridge-cavity'))
  for (const layer of ['top', 'bottom']) {
    const drawer = el(doc, 'span', 'i3d-device-fridge-drawer ' + layer)
    drawer.append(el(doc, 'i', 'i3d-device-fridge-handle'))
    lowerCompartment.append(drawer)
  }

  body.append(upperCompartment, lowerCompartment, glassSheen(doc))
  drawing.append(body)
  return { drawing }
}

/** 冰箱图形的无障碍描述：把各开口开合说清楚，而不是笼统的「已开启 / 已关闭」。 */
function fridgeOpeningsAria(openings: StageDeviceVisualState['fridgeOpenings'], available: boolean) {
  if (!available) return '，状态未知'
  const openLabels: string[] = []
  if (openings?.left) openLabels.push('上左门打开')
  if (openings?.right) openLabels.push('上右门打开')
  if (openings?.top) openLabels.push('下上抽屉打开')
  if (openings?.bottom) openLabels.push('下下抽屉打开')
  return openLabels.length ? '，' + openLabels.join('，') : '，全部关闭'
}

function buildGenericDrawing(doc: Document) {
  const drawing = el(doc, 'span', 'i3d-device-drawing i3d-device-drawing--generic')
  const aura = el(doc, 'i', 'i3d-device-generic-aura')
  const body = el(doc, 'span', 'i3d-device-generic-body')
  body.append(
    glassSheen(doc),
    el(doc, 'i', 'i3d-device-generic-ring'),
    el(doc, 'i', 'i3d-device-generic-badge'),
    statusLed(doc),
  )
  drawing.append(aura, body)
  return { drawing }
}

function buildDrawing(doc: Document, kind: StageDeviceVisualKind) {
  switch (kind) {
    case 'climate':
      return buildClimateDrawing(doc)
    case 'water-heater':
      return buildWaterHeaterDrawing(doc)
    case 'bath-heater':
      return buildBathHeaterDrawing(doc)
    case 'air-purifier':
      return buildPurifierDrawing(doc)
    case 'fan':
      return buildFanDrawing(doc)
    case 'ceiling-fan':
      return buildCeilingFanDrawing(doc)
    case 'exhaust-fan':
      return buildExhaustFanDrawing(doc)
    case 'cover':
    case 'airer':
      return buildCoverDrawing(doc, kind)
    case 'boiler':
      return buildBoilerDrawing(doc)
    case 'television':
      return buildTelevisionDrawing(doc)
    case 'projector':
      return buildProjectorDrawing(doc)
    case 'speaker':
      return buildSpeakerDrawing(doc)
    case 'lock':
      return buildLockDrawing(doc)
    case 'nas':
      return buildNasDrawing(doc)
    case 'fridge':
      return buildFridgeDrawing(doc)
    case 'generic':
      return buildGenericDrawing(doc)
    default: {
      const modelBuilder = MODEL_BUILDERS[kind]
      if (modelBuilder) return renderModelDrawing(doc, kind, modelBuilder)
      return buildGenericDrawing(doc)
    }
  }
}

export function resolveClimateVisualKind(item: any, deviceState: any = {}): StageDeviceVisualKind {
  if (
    item?.heatingBoiler === true ||
    item?.climateType === 'heating-boiler' ||
    item?.climateKind === 'boiler' ||
    item?.type === 'heating-boiler'
  )
    return 'boiler'
  if (item?.waterHeater || deviceState?.waterHeater) return 'water-heater'
  if (item?.climateType === 'bath-heater') return 'bath-heater'
  if (item?.exhaustFan) return 'exhaust-fan'
  if (item?.pedestalFan) return item?.ceilingFan ? 'ceiling-fan' : 'fan'
  if (item?.airPurifier || deviceState?.purifier) return 'air-purifier'
  return 'climate'
}

export function createStageDeviceVisual({
  kind: initialKind = 'generic',
  document: ownerDocument = globalThis.document,
  onActivate = undefined,
}: CreateStageDeviceVisualOptions = {}) {
  const root = el(ownerDocument, 'button', 'i3d-device-visual') as HTMLButtonElement
  root.type = 'button'
  root.setAttribute('aria-hidden', 'false')
  const hasOnActivate = typeof onActivate === 'function'

  let kind: StageDeviceVisualKind = initialKind
  let displayEl: HTMLElement | null = null
  let artworkEl: HTMLImageElement | null = null
  let artworkUrl = ''
  let disposed = false

  function mountDrawing(nextKind: StageDeviceVisualKind) {
    kind = nextKind
    root.replaceChildren()
    root.dataset.visualKind = kind
    root.className = 'i3d-device-visual i3d-device-visual--' + kind
    const built = buildDrawing(ownerDocument, kind) as any
    built.drawing.setAttribute('aria-hidden', 'true')
    root.append(built.drawing)
    displayEl = built.display || null
    artworkEl = built.artwork || null
    artworkUrl = ''
  }

  mountDrawing(initialKind)

  root.addEventListener('click', (event) => {
    if (disposed || root.disabled || root.classList.contains('is-decorative')) return
    event.preventDefault()
    onActivate?.()
  })

  function sync(state: StageDeviceVisualState = {}) {
    if (disposed) return
    if (state.kind && state.kind !== kind) mountDrawing(state.kind)
    if (state.hidden != null) root.hidden = !!state.hidden

    const available = state.available !== false
    const isOn = !!state.on && available
    const ambient = !!state.ambient && available
    const running = !!state.running && available
    const moving = !!state.moving && available
    const playing = !!state.playing && available
    const busy = !!state.busy && available
    // 没有 onActivate 的角标纯属装饰：禁用并移出焦点顺序，避免屏幕阅读器把它读成可点击按钮。
    // 指令在途（busy）只播呼吸动画并标 aria-busy，不改可交互/焦点状态，避免角标被移出无障碍树。
    const interactive = hasOnActivate && state.interactive !== false && available && !state.disabled
    const active = isOn || ambient || running || moving || playing
    const nextVisualMode = !available ? 'off' : String(state.visualMode || state.mode || (isOn ? 'on' : 'off'))

    // 门锁图形只认这几档语义；缺失或无法识别时一律当「未知」，绝不默认成「已解锁」。否则「没绑定锁实体 / 状态 unknown / 设备不可用」的卡片会摆出开锁图，和实际不符。
    const lockVisualState =
      kind === 'lock' && available
        ? LOCK_VISUAL_STATES.has(String(state.lockState))
          ? String(state.lockState)
          : state.locked
            ? 'locked'
            : 'unknown'
        : kind === 'lock'
          ? 'unknown'
          : ''

    root.classList.toggle('is-on', isOn || ambient)
    root.classList.toggle('is-ambient', ambient)
    root.classList.toggle('is-running', running)
    root.classList.toggle('is-unavailable', !available)
    root.classList.toggle('is-busy', busy)
    root.setAttribute('aria-busy', String(busy))
    root.classList.toggle('is-playing', playing)
    root.classList.toggle('is-moving', moving)
    root.classList.toggle('is-flowing', !!state.flowing && available)
    root.classList.toggle('is-locked', lockVisualState === 'locked')
    root.classList.toggle('is-jammed', lockVisualState === 'jammed' || !!state.jammed)
    root.classList.toggle('is-light-on', !!state.lightOn && available)
    root.classList.toggle('is-decorative', !interactive)
    root.disabled = !interactive
    root.tabIndex = interactive ? 0 : -1
    // 锁具 / 冰箱 / 不可用设备保留可读标签（状态由弹窗正文播报）；其余装饰角标在无法交互时整体隐藏。
    if (!interactive && available && kind !== 'lock' && kind !== 'fridge') root.setAttribute('aria-hidden', 'true')
    else root.setAttribute('aria-hidden', 'false')
    if (state.accent && state.accent.trim()) root.style.setProperty('--i3d-device-accent', state.accent.trim())
    else root.style.removeProperty('--i3d-device-accent')
    root.dataset.visualMode = nextVisualMode
    if (CLIMATE_VISUAL_KINDS.has(kind)) root.dataset.climateMode = nextVisualMode
    else delete root.dataset.climateMode
    if (state.status) root.dataset.status = state.status
    else delete root.dataset.status
    if (kind === 'lock') root.dataset.lockState = lockVisualState
    else delete root.dataset.lockState

    const rawPosition = available ? finiteNumber(state.position) : null
    const isDream = !!state.dream && kind === 'cover'
    let coverOpen = 0
    let coverTilt = 0
    let coverBladeOpen = 0
    if (kind === 'cover' || kind === 'airer') {
      const position = Math.max(0, Math.min(100, rawPosition ?? (isOn ? 100 : 0)))
      coverOpen = isDream ? (isOn ? Math.max(position / 100, 0.08) : 0) : position / 100
      coverTilt = Math.max(0, Math.min(100, finiteNumber(state.tiltPosition) ?? (isDream ? 50 : position))) / 100
      // 叶片开度：50%（90° 打开）透光最大，两端闭合
      coverBladeOpen = isDream ? 1 - Math.min(1, Math.abs(coverTilt * 100 - 50) / 50) : coverOpen
    }

    const levelFallback = kind === 'cover' || kind === 'airer' ? coverOpen : isOn || running || playing ? 0.65 : 0
    const intensityFallback = active || (kind === 'nas' && available && state.status === 'normal') ? 1 : 0
    // 不可用 / 离线设备绝不保留任何来自旧状态的亮度、强度或进度，统一归零，避免视觉层继续“发光/走进度”。
    const level = available ? clamp01(state.level ?? state.volume ?? state.load, levelFallback) : 0
    const intensity = available ? clamp01(state.intensity, intensityFallback) : 0
    const progressFallback = kind === 'cover' || kind === 'airer' ? coverOpen : 0
    const progress = available ? clamp01(state.progress, progressFallback) : 0
    const temperature = available ? (finiteNumber(state.temperature) ?? finiteNumber(state.targetTemperature)) : null

    root.style.setProperty('--i3d-device-intensity', String(intensity))
    root.style.setProperty('--i3d-device-level', String(level))
    root.style.setProperty('--i3d-device-progress', String(progress))
    if (state.lightTemperature != null) {
      root.style.setProperty('--i3d-device-light-temperature', String(clamp01(state.lightTemperature)))
    } else {
      root.style.removeProperty('--i3d-device-light-temperature')
    }

    if (DISPLAY_VISUAL_KINDS.has(kind) && displayEl) {
      const finite = temperature !== null
      displayEl.textContent = isOn
        ? finite
          ? temperature + '°'
          : compactDisplayText(state.displayText, state.mode, running || moving)
        : 'OFF'
      displayEl.title = isOn && finite ? temperature + '°C' : ''
    }

    if (kind === 'cover' || kind === 'airer') {
      const position = Math.max(0, Math.min(100, rawPosition ?? (isOn ? 100 : 0)))
      const tilt = Math.max(0, Math.min(100, finiteNumber(state.tiltPosition) ?? (isDream ? 50 : position)))
      root.style.setProperty('--i3d-cover-open', String(coverOpen))
      root.style.setProperty('--i3d-cover-blade-open', String(coverBladeOpen))
      // 梦幻帘：叶片翻转角度按 1.8°/格线性换算，50% 正好 90°。
      root.style.setProperty('--i3d-cover-slat-angle', tilt * 1.8 + 'deg')
      // 轨道开合（0–1）驱动叶片往收拢侧聚拢；普通窗帘恒为 0。
      const retractRatio = isDream ? Math.max(0, Math.min(1, position / 100)) : 0
      root.style.setProperty('--i3d-cover-retract-ratio', String(retractRatio))
      const direction = state.coverDirection || 'split'
      // 每片叶片的收拢位移：左收从左起、右收从右起、对开从中间往两边。
      const slatElements = root.querySelectorAll('.i3d-device-cover-slat'),
        slatLastIndex = slatElements.length - 1
      for (let slatIndex = 0; slatIndex <= slatLastIndex; slatIndex += 1) {
        const slatGatherPx =
          direction === 'left'
            ? -slatIndex * SLAT_GATHER_STEP_PX
            : direction === 'right'
              ? (slatLastIndex - slatIndex) * SLAT_GATHER_STEP_PX
              : slatIndex <= slatLastIndex / 2
                ? -slatIndex * SLAT_GATHER_STEP_PX
                : (slatLastIndex - slatIndex) * SLAT_GATHER_STEP_PX
        ;(slatElements[slatIndex] as HTMLElement).style.setProperty('--i3d-cover-slat-gather', slatGatherPx + 'px')
      }
      root.classList.toggle('is-dream', isDream)
      root.classList.toggle('direction-left', direction === 'left')
      root.classList.toggle('direction-right', direction === 'right')
      root.classList.toggle('direction-split', direction === 'split' || !['left', 'right'].includes(direction))
      root.classList.toggle('is-cover-open', isDream ? isOn : coverOpen > 0.08)
      root.classList.toggle('is-cover-closed', isDream ? !isOn : coverOpen < 0.08)
      root.classList.toggle('is-tilt-center', isDream && Math.abs(tilt - 50) <= 2)
      root.classList.toggle('is-tilt-reversed', isDream && tilt > 50)
      const drawing = root.querySelector('.i3d-device-drawing--cover')
      drawing?.classList.toggle('is-dream', isDream)
    }

    if (kind === 'fridge') {
      const openings = state.fridgeOpenings || {}
      const doorLeftOpen = available && !!openings.left
      const doorRightOpen = available && !!openings.right
      const drawerTopOpen = available && !!openings.top
      const drawerBottomOpen = available && !!openings.bottom
      root.classList.toggle('fridge-door-left-open', doorLeftOpen)
      root.classList.toggle('fridge-door-right-open', doorRightOpen)
      root.classList.toggle('fridge-drawer-top-open', drawerTopOpen)
      root.classList.toggle('fridge-drawer-bottom-open', drawerBottomOpen)
      // 任一开口打开 → 内腔亮灯，和实体冰箱开门亮灯一致。
      root.classList.toggle('is-fridge-opening', !!(doorLeftOpen || doorRightOpen || drawerTopOpen || drawerBottomOpen))
    } else {
      root.classList.remove(
        'fridge-door-left-open',
        'fridge-door-right-open',
        'fridge-drawer-top-open',
        'fridge-drawer-bottom-open',
        'is-fridge-opening',
      )
    }

    if ((kind === 'speaker' || kind === 'television') && artworkEl) {
      const nextUrl = available ? state.artworkUrl || '' : ''
      if (nextUrl !== artworkUrl) {
        artworkUrl = nextUrl
        artworkEl.classList.remove('is-visible')
        if (artworkUrl) {
          artworkEl.hidden = true
          artworkEl.onload = () => {
            if (artworkUrl === nextUrl && artworkEl) {
              artworkEl.hidden = false
              artworkEl.classList.add('is-visible')
            }
          }
          artworkEl.onerror = () => {
            if (artworkUrl === nextUrl && artworkEl) {
              artworkEl.hidden = true
              artworkEl.classList.remove('is-visible')
            }
          }
          artworkEl.src = artworkUrl
        } else {
          artworkEl.onload = null
          artworkEl.onerror = null
          artworkEl.removeAttribute('src')
          artworkEl.hidden = true
        }
      }
      artworkEl.classList.toggle('is-visible', !!artworkUrl && !artworkEl.hidden)
    }

    const label = state.label || kind
    // 只有可切换的主操作按钮才声明 aria-pressed；锁 / 冰箱 / 不可用态只保留描述性标签。
    if (interactive && kind !== 'lock' && kind !== 'fridge') root.setAttribute('aria-pressed', String(isOn))
    else root.removeAttribute('aria-pressed')
    const busyText = busy ? '，指令同步中' : ''
    root.setAttribute(
      'aria-label',
      !available
        ? label + '不可用'
        : kind === 'lock'
          ? label + (LOCK_STATE_ARIA[lockVisualState] || '，锁状态未知') + busyText
          : kind === 'fridge'
            ? label + fridgeOpeningsAria(state.fridgeOpenings, available)
            : interactive
              ? label + (isOn ? '，点击关闭' : '，点击开启') + busyText
              : label + (isOn ? '，已开启' : '，已关闭') + (playing ? '，正在播放' : busyText),
    )
  }

  return {
    root,
    get kind() {
      return kind
    },
    setKind(nextKind: StageDeviceVisualKind) {
      if (nextKind !== kind) mountDrawing(nextKind)
    },
    sync,
    dispose() {
      if (disposed) return
      disposed = true
      if (artworkEl) {
        artworkEl.onload = null
        artworkEl.onerror = null
        artworkEl.removeAttribute('src')
      }
      root.remove()
    },
  }
}
