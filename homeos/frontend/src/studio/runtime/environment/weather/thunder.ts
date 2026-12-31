import { WEATHER_FLASH_SECONDS, weatherFlashEnvelope, weatherFlashVisible } from '@/studio/platform/weather-flash'

import type { WeatherFrame } from './frame'

const FIRST_DELAY_MIN = 1.2
const FIRST_DELAY_MAX = 2.4
const BURST_GAP_MIN = 0.16
const BURST_GAP_MAX = 0.46
const QUIET_GAP_MIN = 3.6
const QUIET_GAP_MAX = 8.4
const BURST_STRIKES_MIN = 2
const BURST_STRIKES_MAX = 4
const STRIKE_GAIN_MIN = 0.72
const STRIKE_GAIN_MAX = 1
const GROUND_GLOW_RADIUS = 0.055
const MAX_CHANNELS = 32
const MAX_POINTS = 1600
const MAX_LEVEL = 3

const RANDOM = (from: number, to: number) => from + Math.random() * (to - from)
const RANDOM_INT = (from: number, to: number) => Math.floor(RANDOM(from, to + 1))

type Bolt = {
  points: number[][]
  level: number
  strength: number
}

type BoltSet = {
  bolts: Bolt[]
  terminus: readonly [number, number]
  origin: readonly [number, number]
}

function subdivide(
  from: number[],
  to: number[],
  spread: number,
  depth: number,
  budget: { points: number },
): number[][] {
  if (!depth || budget.points <= 2) return [from, to]
  const mid = [
    (from[0] + to[0]) / 2 + RANDOM(-spread, spread),
    (from[1] + to[1]) / 2 + RANDOM(-spread * 0.2, spread * 0.2),
  ]
  budget.points -= 1
  const left = subdivide(from, mid, spread * 0.48, depth - 1, budget)
  const right = subdivide(mid, to, spread * 0.48, depth - 1, budget)
  return [...left.slice(0, -1), ...right]
}

function buildBolts(): BoltSet {
  const originX = RANDOM(0.16, 0.74)
  const originY = -0.04
  const endX = Math.min(0.94, Math.max(0.06, originX + RANDOM(-0.16, 0.18)))
  const endY = RANDOM(0.44, 0.6)
  const budget = { points: MAX_POINTS }
  const trunk = subdivide([originX, originY], [endX, endY], 0.05, 5, budget)
  const bolts: Bolt[] = [{ points: trunk, level: 0, strength: 1 }]
  const queue: Array<{ bolt: Bolt; depth: number }> = [{ bolt: bolts[0], depth: 0 }]
  while (queue.length && bolts.length < MAX_CHANNELS && budget.points > 8) {
    const { bolt, depth } = queue.shift()!
    if (depth >= MAX_LEVEL || bolt.strength < 0.16) continue
    const forkCount = RANDOM_INT(1, 3)
    for (let index = 0; index < forkCount && bolts.length < MAX_CHANNELS; index++) {
      const pointIndex = RANDOM_INT(
        Math.max(1, Math.floor(bolt.points.length * 0.18)),
        Math.max(2, Math.floor(bolt.points.length * 0.86)),
      )
      const fork = bolt.points[Math.min(pointIndex, bolt.points.length - 2)]
      if (!fork) continue
      const direction = Math.random() < 0.5 ? -1 : 1
      const length = RANDOM(0.055, 0.15) * (1 - depth * 0.18)
      const branchEnd = [
        Math.max(0.02, Math.min(0.98, fork[0] + direction * RANDOM(0.03, 0.12) * length * 9)),
        fork[1] + length,
      ]
      const branchPoints = subdivide(fork, branchEnd, 0.025 * (1 - depth * 0.15), 3 + (MAX_LEVEL - depth), budget)
      if (branchPoints.length < 2) continue
      const child: Bolt = { points: branchPoints, level: depth + 1, strength: bolt.strength * RANDOM(0.45, 0.72) }
      bolts.push(child)
      queue.push({ bolt: child, depth: depth + 1 })
    }
  }
  return {
    bolts,
    terminus: [endX, endY],
    origin: [originX, originY],
  }
}

type BoltPalette = {
  main: string
  mixed: string
  dark: string
  glow: string
  glowAlpha: [number, number, number]
  widthScale: [number, number, number]
}

const DARK_BOLT_PALETTE: BoltPalette = {
  main: '#fff6dd',
  mixed: '#e8ecff',
  dark: '#bfc8e8',
  glow: '255,246,221',
  glowAlpha: [0.032, 0.018, 0.01],
  widthScale: [1.5, 1, 1],
}

const LIGHT_BOLT_PALETTE: BoltPalette = {
  main: '#5775a4',
  mixed: '#7f91d4',
  dark: '#cbdcf0',
  glow: '87,117,164',
  glowAlpha: [0.05, 0.025, 0.012],
  widthScale: [1.9, 1.25, 1],
}

function strokeBolt(frame: WeatherFrame, bolt: number[][], lineWidth: number, alpha: number) {
  frame.ctx.globalAlpha = alpha
  frame.ctx.lineWidth = lineWidth
  frame.ctx.beginPath()
  bolt.forEach(([x, y], pointIndex) =>
    pointIndex
      ? frame.ctx.lineTo(x * frame.width, y * frame.height)
      : frame.ctx.moveTo(x * frame.width, y * frame.height),
  )
  frame.ctx.stroke()
}

function drawBolts(frame: WeatherFrame, bolts: Bolt[], intensity: number, palette: BoltPalette) {
  const coreAlpha = Math.min(1, intensity * 1.9)
  // 按层级分别叠加外晕/中层/内芯：主干最亮，支叉逐级衰减。
  for (const bolt of bolts) {
    const level = Math.min(MAX_LEVEL, bolt.level)
    const levelAlpha = Math.pow(bolt.strength, 0.8)
    const widthBase = 1.5 - level * 0.26
    const passes = [
      {
        color: palette.dark,
        width: widthBase * 6.5 * palette.widthScale[0],
        alpha: palette.glowAlpha[0] * 4 * intensity,
      },
      {
        color: palette.mixed,
        width: widthBase * 3 * palette.widthScale[1],
        alpha: palette.glowAlpha[1] * 12 * intensity,
      },
      { color: palette.main, width: widthBase * 1.4 * palette.widthScale[2], alpha: coreAlpha * 0.32 },
    ]
    frame.ctx.strokeStyle = palette.main
    for (const pass of passes) {
      frame.ctx.strokeStyle = pass.color
      strokeBolt(frame, bolt.points, pass.width, Math.min(1, pass.alpha * levelAlpha))
    }
    if (level === 0) {
      frame.ctx.strokeStyle = '#ffffff'
      strokeBolt(frame, bolt.points, 1.05, Math.min(0.9, intensity * 0.55))
    }
  }
}

function drawGroundGlow(frame: WeatherFrame, set: BoltSet, intensity: number, palette: BoltPalette) {
  const sprite = frame.sprites.glowSprite(palette.glow)
  if (!sprite) return
  const { ctx, width, height } = frame
  const radius = Math.min(width, height) * GROUND_GLOW_RADIUS * (0.8 + intensity * 0.5)
  const x = set.terminus[0] * width
  const y = set.terminus[1] * height
  ctx.save()
  ctx.globalAlpha = Math.min(1, intensity * 0.72)
  ctx.drawImage(sprite, x - radius, y - radius * 0.42, radius * 2, radius * 0.84)
  ctx.restore()
}

function drawCloudGlow(frame: WeatherFrame, set: BoltSet, intensity: number, palette: BoltPalette) {
  const sprite = frame.sprites.glowSprite(palette.glow)
  if (!sprite) return
  const { ctx, width, height } = frame
  const radius = width * 0.16 * (0.7 + intensity * 0.6)
  const x = set.origin[0] * width
  const y = Math.max(0, set.origin[1] * height) + height * 0.02
  ctx.save()
  ctx.globalAlpha = intensity * 0.34
  ctx.drawImage(sprite, x - radius / 2, y - radius / 4, radius, radius / 2)
  ctx.restore()
}

function drawRadialFlash(frame: WeatherFrame, set: BoltSet, intensity: number, palette: BoltPalette) {
  const { ctx, width, height } = frame
  const x = set.origin[0] * width
  const y = Math.max(0, set.origin[1] * height) + height * 0.12
  const radius = Math.max(width, height) * (0.34 + intensity * 0.22)
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius)
  const [r, g, b] = palette.glow.split(',').map((part) => part.trim())
  const strong = palette === LIGHT_BOLT_PALETTE ? 0.1 : 0.08
  gradient.addColorStop(0, `rgba(${r},${g},${b},${strong * intensity})`)
  gradient.addColorStop(0.45, `rgba(${r},${g},${b},${strong * 0.35 * intensity})`)
  gradient.addColorStop(1, `rgba(${r},${g},${b},0)`)
  ctx.save()
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, width, height)
  ctx.restore()
}

type ThunderRendererOptions = {
  onStrike?: (intensity: number) => void
}

export function createThunderRenderer(options: ThunderRendererOptions = {}) {
  let gapSeconds = RANDOM(FIRST_DELAY_MIN, FIRST_DELAY_MAX)
  let remainingSeconds = 0
  let intensity = 0
  let strikeGain = 1
  let strikesLeft = 0
  let boltSet: BoltSet | null = null

  function reset() {
    gapSeconds = RANDOM(FIRST_DELAY_MIN, FIRST_DELAY_MAX)
    remainingSeconds = 0
    intensity = 0
    strikeGain = 1
    strikesLeft = 0
    boltSet = null
  }

  function strike() {
    boltSet = buildBolts()
    remainingSeconds = WEATHER_FLASH_SECONDS
    strikeGain = RANDOM(STRIKE_GAIN_MIN, STRIKE_GAIN_MAX)
    if (strikesLeft <= 0) strikesLeft = RANDOM_INT(BURST_STRIKES_MIN, BURST_STRIKES_MAX)
    strikesLeft -= 1
    gapSeconds = strikesLeft > 0 ? RANDOM(BURST_GAP_MIN, BURST_GAP_MAX) : RANDOM(QUIET_GAP_MIN, QUIET_GAP_MAX)
    options.onStrike?.(strikeGain)
  }

  return {
    advance(frame: WeatherFrame, enabled: boolean) {
      if (!enabled || frame.reducedMotion) {
        remainingSeconds = 0
        intensity = 0
        return 0
      }
      gapSeconds -= frame.deltaSeconds
      if (gapSeconds <= 0) strike()
      remainingSeconds = Math.max(0, remainingSeconds - frame.deltaSeconds)
      intensity = remainingSeconds > 0 ? weatherFlashEnvelope(WEATHER_FLASH_SECONDS - remainingSeconds, strikeGain) : 0
      return intensity
    },
    draw(frame: WeatherFrame) {
      if (!weatherFlashVisible(intensity) || !boltSet) return
      const palette = frame.lightTheme ? LIGHT_BOLT_PALETTE : DARK_BOLT_PALETTE
      frame.ctx.save()
      frame.ctx.lineJoin = 'round'
      frame.ctx.lineCap = 'round'
      drawRadialFlash(frame, boltSet, intensity, palette)
      drawCloudGlow(frame, boltSet, intensity, palette)
      drawBolts(frame, boltSet.bolts, intensity, palette)
      drawGroundGlow(frame, boltSet, intensity, palette)
      frame.ctx.restore()
      frame.ctx.globalAlpha = 1
    },
    reset,
  }
}
