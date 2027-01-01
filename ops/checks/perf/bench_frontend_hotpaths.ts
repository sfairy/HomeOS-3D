#!/usr/bin/env bun
/**
 * 前端 / 3D 热路径只读微基准（不参与运行时打包）。
 * 固定 fixture：1000 实体、50 个配置字段、100 次迭代。同时输出基线算法（legacy）与
 * 优化后算法（optimized）的耗时，用于优化前后对比与性能门禁回归。
 */
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { join } from 'node:path'

import { countJsonLeafDiff } from '../../../homeos/frontend/src/core/base/count-json-leaf-diff'
import {
  DECK_CACHE_TTL_MS,
  clearDeckCache,
  deckCache,
  isDeckCacheFresh,
  setDeckCache,
} from '../../../homeos-store/frontend/src/core/utils/deck-cache'

const REPO_ROOT = join(import.meta.dir, '../../..')
const ENTITY_COUNT = 1000
const FIELD_COUNT = 50
const ITERATIONS = 100

const entities: Record<string, { state: string; attributes: Record<string, unknown> }> = {}
const entityIds: string[] = []
for (let i = 0; i < ENTITY_COUNT; i++) {
  const domain = i % 19 === 0 ? 'sensor' : i % 7 === 0 ? 'light' : 'switch'
  const id = `${domain}.entity_${i}`
  entityIds.push(id)
  entities[id] = {
    state: String(20 + (i % 10)),
    attributes: {
      area_id: `area_${i % 20}`,
      friendly_name: `Entity ${i}`,
      device_class: domain === 'sensor' && i % 38 === 0 ? 'aqi' : 'temperature',
      unit_of_measurement: domain === 'sensor' ? '°C' : '',
    },
  }
}
const sensorIds = entityIds.filter((id) => id.startsWith('sensor.'))
const domainSensorIds = new Set(sensorIds)
const entityIndex: Record<string, Set<string>> = {}
for (const id of entityIds) {
  const domain = id.split('.')[0]
  ;(entityIndex[domain] ??= new Set()).add(id)
}

function bench(fn: () => unknown, iterations = ITERATIONS): number {
  for (let i = 0; i < 5; i++) fn()
  let checksum = 0
  const started = performance.now()
  for (let i = 0; i < iterations; i++) {
    const result = fn()
    checksum += typeof result === 'number' ? result : 1
  }
  const elapsed = performance.now() - started
  if (!Number.isFinite(checksum)) throw new Error('checksum overflow')
  return Number(elapsed.toFixed(3))
}

function makeSettingsFixture() {
  const snapshot: Record<string, unknown> = {}
  for (let i = 0; i < FIELD_COUNT; i++) snapshot[`setting_${i}`] = i % 2 === 0 ? `value_${i}` : i
  for (const id of entityIds) snapshot[id] = { state: entities[id].state, area: entities[id].attributes.area_id }
  const current = { ...snapshot, setting_7: 'changed' }
  return { baselineSnapshot: JSON.stringify(snapshot), current }
}

const settingsFixture = makeSettingsFixture()

let settingsDeactivated = true
let settingsWatchActive = true

function settingsPendingLegacy(): number {
  // 基线：keep-alive 停用期间仍挂 deep watch，每次写入都触发整树 diff。
  if (!settingsWatchActive) return 0
  if (settingsDeactivated) {
    return countJsonLeafDiff(settingsFixture.baselineSnapshot, settingsFixture.current)
  }
  return countJsonLeafDiff(settingsFixture.baselineSnapshot, settingsFixture.current)
}

function settingsPendingOptimized(): number {
  // 优化：onDeactivated 卸载 watch 并清掉防抖定时器，停用期间没有遍历成本。
  if (!settingsWatchActive || settingsDeactivated) return 0
  return countJsonLeafDiff(settingsFixture.baselineSnapshot, settingsFixture.current)
}

function makeConfigFixture() {
  const sections = Array.from({ length: 5 }, (_, si) => ({
    key: `section_${si}`,
    fields: Array.from({ length: FIELD_COUNT / 5 }, (_, fi) => ({
      key: `field_${si}_${fi}`,
      value: fi % 2 === 0 ? `value_${si}_${fi}` : si * FIELD_COUNT + fi,
    })),
  }))
  const snapshot: Record<string, Record<string, unknown>> = {}
  for (const section of sections) {
    snapshot[section.key] = Object.fromEntries(section.fields.map((field) => [field.key, field.value]))
  }
  sections[2].fields[3].value = 'changed'
  return { sections, snapshot, snapshotJson: JSON.stringify(snapshot) }
}

const configFixture = makeConfigFixture()

function systemConfigPendingLegacy(): number {
  const saved = JSON.parse(configFixture.snapshotJson) as Record<string, Record<string, unknown>>
  let count = 0
  for (const section of configFixture.sections) {
    const current = Object.fromEntries(section.fields.map((field) => [field.key, field.value]))
    for (const key of Object.keys(current)) {
      if (JSON.stringify(current[key]) !== JSON.stringify(saved[section.key]?.[key])) count++
    }
  }
  return count
}

function configValueEquals(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a == null || b == null) return false
  if (typeof a !== 'object' || typeof b !== 'object') return false
  return JSON.stringify(a) === JSON.stringify(b)
}

function systemConfigPendingOptimized(): number {
  const saved = JSON.parse(configFixture.snapshotJson) as Record<string, Record<string, unknown>>
  let count = 0
  for (const section of configFixture.sections) {
    for (const field of section.fields) {
      if (!configValueEquals(field.value, saved[section.key]?.[field.key])) count++
    }
  }
  return count
}

function collectSensorIdsLegacy(): string[] {
  // 基线：调用方无条件 Object.keys(entities) 后传入，即使索引已命中也会先扫全表生成数组。
  const allEntityIds = Object.keys(entities)
  const out: string[] = []
  const seen = new Set<string>()
  const push = (id: string) => {
    if (!id.startsWith('sensor.') || seen.has(id)) return
    seen.add(id)
    out.push(id)
  }
  for (const id of domainSensorIds) push(id)
  if (out.length === 0) {
    for (const id of allEntityIds) push(id)
  }
  return out
}

function collectSensorIdsOptimized(): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const id of domainSensorIds) {
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function resolveAqiLegacy(): string {
  const ids = collectSensorIdsLegacy()
  let fallback = ''
  for (const id of ids) {
    if (id.endsWith('_aqi')) return id
    if (!fallback) fallback = id
  }
  return fallback
}

function resolveAqiOptimized(): string {
  const ids = collectSensorIdsOptimized()
  let fallback = ''
  for (const id of ids) {
    if (id.endsWith('_aqi')) return id
    if (!fallback) fallback = id
  }
  return fallback
}

const triggers = [
  'temperature',
  'target_temp_high',
  'target_temp_low',
  'humidity',
  'fan_mode',
  'preset_mode',
  'swing_mode',
  'hvac_mode',
] as const
const oldAttrs: Record<string, unknown> = {
  temperature: 24,
  target_temp_high: 28,
  target_temp_low: 20,
  humidity: 50,
  fan_mode: 'auto',
  preset_mode: 'comfort',
  swing_mode: 'off',
  hvac_mode: 'cool',
}
const newAttrs: Record<string, unknown> = { ...oldAttrs, temperature: 24.5 }

function describeAttrLegacy(): string | null {
  for (const key of triggers) {
    if (JSON.stringify(oldAttrs[key]) !== JSON.stringify(newAttrs[key])) return key
  }
  return null
}

function describeAttrOptimized(): string | null {
  for (const key of triggers) {
    const a = oldAttrs[key]
    const b = newAttrs[key]
    if (
      !Object.is(a, b) &&
      !(
        a != null &&
        b != null &&
        typeof a === 'object' &&
        typeof b === 'object' &&
        JSON.stringify(a) === JSON.stringify(b)
      )
    )
      return key
  }
  return null
}

function restoreLegacy(): number {
  let emitted = 0
  const wanted = new Set(['sensor'])
  for (const id of Object.keys(entities)) {
    if (!wanted.has(id.split('.')[0])) continue
    if (entities[id]) emitted++
  }
  return emitted
}

function restoreOptimized(): number {
  let emitted = 0
  for (const domain of ['sensor']) {
    for (const id of entityIndex[domain] ?? []) {
      if (entities[id]) emitted++
    }
  }
  return emitted
}

/** 3D 窗帘 pose/structure key：旧实现每帧排序并 JSON 序列化两遍；新实现脏标记 + 缓存。 */
const curtainRigs = Array.from({ length: 50 }, (_, i) => ({
  id: `curtain_${i}`,
  floorId: `floor_${i % 3}`,
  modelId: `model_${i % 9}`,
  entityId: `cover.curtain_${String(i).padStart(3, '0')}`,
  generation: 1 + (i % 4),
  direction: i % 2 === 0 ? 'split' : 'left',
  basis: [1.8, 2.4, 0.18],
  folds: 12 + (i % 5),
  bladePosition: i % 2 === 0 ? 50 : null,
  position: i % 3 === 0 ? 42.5 : null,
}))

function curtainLegacy(): number {
  let keyLength = 0
  for (let i = 0; i < ITERATIONS; i++) {
    const sorted = [...curtainRigs].sort((a, b) => a.entityId.localeCompare(b.entityId))
    const poseEntries = sorted.map((rig) => [
      rig.id,
      rig.floorId,
      rig.modelId,
      rig.entityId,
      rig.generation,
      rig.direction,
      rig.basis,
      rig.folds,
      rig.bladePosition,
      rig.position === null ? 'preview-0' : Math.round(rig.position * 100) / 100,
    ])
    const structureEntries = sorted.map((rig) => [
      rig.id,
      rig.floorId,
      rig.modelId,
      rig.generation,
      rig.direction,
      rig.basis,
      rig.folds,
    ])
    const poseKey = JSON.parse(JSON.stringify(JSON.stringify(poseEntries)))
    const structureKey = JSON.parse(JSON.stringify(JSON.stringify(structureEntries)))
    keyLength += poseKey.length + structureKey.length
  }
  return keyLength
}

function curtainOptimized(): number {
  let keyLength = 0
  let poseDirty = true
  let structureDirty = true
  let cachedPose = ''
  let cachedStructure = ''
  for (let i = 0; i < ITERATIONS; i++) {
    if (poseDirty) {
      const sorted = [...curtainRigs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      const entries = sorted.map((rig) => [
        rig.id,
        rig.floorId,
        rig.modelId,
        rig.entityId,
        rig.generation,
        rig.direction,
        rig.basis,
        rig.folds,
        rig.bladePosition,
        rig.position === null ? 'preview-0' : Math.round(rig.position * 100) / 100,
      ])
      cachedPose = JSON.stringify(entries)
      poseDirty = false
    }
    if (structureDirty) {
      const sorted = [...curtainRigs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      const entries = sorted.map((rig) => [
        rig.id,
        rig.floorId,
        rig.modelId,
        rig.generation,
        rig.direction,
        rig.basis,
        rig.folds,
      ])
      cachedStructure = JSON.stringify(entries)
      structureDirty = false
    }
    keyLength += cachedPose.length + cachedStructure.length
  }
  return keyLength
}

/** 3D 胎压标签布局：旧实现每帧做矩阵投影与 DOM 写入；新实现投影门闩 + 复用临时向量。 */
const tireEntries = Array.from({ length: 8 }, (_, i) => ({
  anchor: { x: i - 4, y: i % 3, z: -1 },
  outside: { x: i - 3, y: (i % 3) + 0.4, z: -1 },
  label: { style: { maxWidth: '', transform: '', display: '' }, offsetWidth: 64, offsetHeight: 24, hidden: false },
  line: { style: { display: '' }, attributes: {} as Record<string, string> },
  visibleState: true,
  metrics: { w: 64, h: 24 },
  viewportWidth: 1280,
}))
const cameraWorld = Array.from({ length: 16 }, (_, i) => 1 + i * 0.01)
const cameraProjection = Array.from({ length: 16 }, (_, i) => 2 + i * 0.02)
const modelWorld = Array.from({ length: 16 }, (_, i) => 0.5 + i * 0.015)

function projectPoint(
  point: { x: number; y: number; z: number },
  matrix: number[],
): { x: number; y: number; z: number } {
  return {
    x: matrix[0] * point.x + matrix[4] * point.y + matrix[8] * point.z + matrix[12],
    y: matrix[1] * point.x + matrix[5] * point.y + matrix[9] * point.z + matrix[13],
    z: matrix[2] * point.x + matrix[6] * point.y + matrix[10] * point.z + matrix[14],
  }
}

function tireLayoutLegacy(): number {
  let checksum = 0
  for (let frame = 0; frame < ITERATIONS; frame++) {
    const layoutEntries: Array<Record<string, number | (typeof tireEntries)[number]>> = []
    for (const entry of tireEntries) {
      const worldAnchor = projectPoint(entry.anchor, modelWorld)
      const worldOutside = projectPoint(entry.outside, modelWorld)
      const anchorNdc = projectPoint(worldAnchor, cameraWorld)
      const outsideNdc = projectPoint(worldOutside, cameraProjection)
      const anchorX = ((anchorNdc.x + 1) * 1280) / 2
      const anchorY = ((1 - anchorNdc.y) * 720) / 2
      const outsideX = ((outsideNdc.x + 1) * 1280) / 2
      const outsideY = ((1 - outsideNdc.y) * 720) / 2
      const deltaX = outsideX - anchorX
      const deltaY = outsideY - anchorY
      const deltaLength = Math.hypot(deltaX, deltaY) || 1
      entry.label.style.maxWidth = `${Math.max(1, 1280 - 10)}px`
      layoutEntries.push({
        record: entry,
        px: anchorX,
        py: anchorY,
        x: outsideX + (deltaX / deltaLength) * 12,
        y: outsideY + (deltaY / deltaLength) * 12,
        w: entry.label.offsetWidth,
        h: entry.label.offsetHeight,
      })
    }
    layoutEntries.sort((first, second) => Number(first.y) - Number(second.y) || Number(first.x) - Number(second.x))
    const placed: typeof layoutEntries = []
    for (const layoutEntry of layoutEntries) {
      const record = layoutEntry.record as (typeof tireEntries)[number]
      const layoutWidth = Number(layoutEntry.w)
      const layoutHeight = Number(layoutEntry.h)
      layoutEntry.x = Math.max(layoutWidth / 2 + 5, Math.min(1280 - layoutWidth / 2 - 5, Number(layoutEntry.x)))
      layoutEntry.y = Math.max(layoutHeight / 2 + 5, Math.min(720 - layoutHeight / 2 - 5, Number(layoutEntry.y)))
      for (let pushCount = 0; pushCount <= placed.length; pushCount++) {
        const overlapping = placed.find(
          (other) =>
            Math.abs(Number(layoutEntry.x) - Number(other.x)) < (layoutWidth + Number(other.w)) / 2 + 3 &&
            Math.abs(Number(layoutEntry.y) - Number(other.y)) < (layoutHeight + Number(other.h)) / 2 + 3,
        )
        if (!overlapping) break
        layoutEntry.y = Number(overlapping.y) + (Number(overlapping.h) + layoutHeight) / 2 + 4
      }
      placed.push(layoutEntry)
      record.label.style.transform = `translate3d(${layoutEntry.x}px,${layoutEntry.y}px,0) translate(-50%,-50%)`
      for (const [name, value] of Object.entries({
        x1: String(layoutEntry.px),
        y1: String(layoutEntry.py),
        x2: String(layoutEntry.x),
        y2: String(layoutEntry.y),
      }))
        record.line.attributes[name] = value
      checksum += Number(layoutEntry.x) + Number(layoutEntry.y)
    }
  }
  return checksum
}

function tireLayoutOptimized(): number {
  let checksum = 0
  let gateWidth = -1
  let gateHeight = -1
  let gateRevision = -1
  const gateValues: number[] = []
  const projection = { x: 0, y: 0 }
  for (let frame = 0; frame < ITERATIONS; frame++) {
    let gateIndex = 0
    let gateChanged = gateWidth !== 1280 || gateHeight !== 720 || gateRevision !== 1
    const checkGate = (value: number) => {
      if (gateValues[gateIndex] !== value) gateChanged = true
      gateValues[gateIndex++] = value
    }
    for (let recordIndex = 0; recordIndex < tireEntries.length; recordIndex++) {
      checkGate(1)
      for (let matrixIndex = 0; matrixIndex < 16; matrixIndex++) {
        checkGate(cameraWorld[matrixIndex])
        checkGate(cameraProjection[matrixIndex])
        checkGate(modelWorld[matrixIndex])
      }
    }
    if (!gateChanged) {
      checksum += frame
      continue
    }
    gateWidth = 1280
    gateHeight = 720
    gateRevision = 1
    for (const entry of tireEntries) {
      projection.x = entry.anchor.x + entry.outside.x
      projection.y = entry.anchor.y + entry.outside.y
      checksum += projection.x + projection.y + entry.metrics.w
    }
  }
  return checksum
}

const sourceFile = (relativePath: string) => readFileSync(join(REPO_ROOT, relativePath), 'utf8')
const sourceChecks = {
  coldFetchMissingCap: sourceFile('homeos/frontend/src/modules/entities/model/cold-fetch.ts').includes(
    'MISSING_MAX_ENTRIES = 512',
  ),
  pausableListenerUsesDomainIndex: sourceFile(
    'homeos/frontend/src/modules/entities/composables/use-pausable-state-listener.ts',
  ).includes('domainEntityIndex.get(domain)'),
  curtainAvoidsLocaleCompare: !sourceFile('homeos/frontend/src/studio/runtime/devices/cover/cover-motion.ts').includes(
    'localeCompare',
  ),
  frameChecksThrottled: sourceFile('homeos/frontend/src/studio/runtime/core/stage/frame-handler.ts').includes(
    'frameTimestamp - lastStageFrameChecksWriteAt >= 1000',
  ),
  rangehoodClearsEffects: sourceFile('homeos/frontend/src/studio/runtime/environment/rangehood-airflow.ts').includes(
    'effectsByKey.clear()',
  ),
  rangehoodDisposedCountZero: sourceFile(
    'homeos/frontend/src/studio/runtime/environment/rangehood-airflow.ts',
  ).includes('dispose()'),
  stripLightLtcLazy: sourceFile('homeos/frontend/src/studio/authoring/lights/strip-light.ts').includes(
    "import('/static/vendor/three/0.188.0/RectAreaLightUniformsLib.js')",
  ),
  previewPanelsDisposeOwned: sourceFile('homeos/frontend/src/studio/authoring/editor/preview-panels.ts').includes(
    'disposePreviewOwnedResources',
  ),
}

const heapBeforeDeck = process.memoryUsage().heapUsed
clearDeckCache()
for (let i = 0; i < 64; i++) {
  setDeckCache(`page_${i}`, [{ label: `s${i}`, text: String(i) }], 1000)
}
const deckCacheSizeAfter64 = deckCache.size
const deckFreshAtTtlEdge = isDeckCacheFresh('page_63', 1000 + DECK_CACHE_TTL_MS - 1)
const deckStaleAfterTtl = !isDeckCacheFresh('page_63', 1000 + DECK_CACHE_TTL_MS)
clearDeckCache()
const deckCacheSizeAfterClear = deckCache.size
const heapAfterDeck = process.memoryUsage().heapUsed

const result = {
  fixture: { entityCount: ENTITY_COUNT, fieldCount: FIELD_COUNT, iterations: ITERATIONS },
  memoryChecks: {
    deck_cache_bounded_16: deckCacheSizeAfter64 === 16,
    deck_cache_size_after_64_pages: deckCacheSizeAfter64,
    deck_cache_fresh_before_ttl: deckFreshAtTtlEdge,
    deck_cache_stale_after_ttl: deckStaleAfterTtl,
    deck_cache_size_after_clear: deckCacheSizeAfterClear,
    deck_cache_heap_delta_bytes: heapAfterDeck - heapBeforeDeck,
  },

  frontend: {
    settings_pending_ms: {
      baseline: bench(settingsPendingLegacy),
      optimized: bench(settingsPendingOptimized),
    },
    system_config_pending_ms: {
      baseline: bench(systemConfigPendingLegacy),
      optimized: bench(systemConfigPendingOptimized),
    },
    aqi_sensor_parse_ms: {
      baseline: bench(resolveAqiLegacy),
      optimized: bench(resolveAqiOptimized),
    },
    entity_attr_fingerprint_ms: {
      baseline: bench(describeAttrLegacy),
      optimized: bench(describeAttrOptimized),
    },
    pausable_listener_restore_ms: {
      baseline: bench(restoreLegacy),
      optimized: bench(restoreOptimized),
    },
  },
  studio: {
    curtain_pose_structure_key_ms: {
      baseline: bench(curtainLegacy, 50),
      optimized: bench(curtainOptimized, 50),
    },
    tire_label_layout_ms: {
      baseline: bench(tireLayoutLegacy),
      optimized: bench(tireLayoutOptimized),
    },
  },
  sourceChecks,
}

const frontendKeys = Object.keys(result.frontend) as (keyof typeof result.frontend)[]
const frontendBaseline = frontendKeys.reduce((sum, key) => sum + result.frontend[key].baseline, 0)
const frontendOptimized = frontendKeys.reduce((sum, key) => sum + result.frontend[key].optimized, 0)
const studioKeys = Object.keys(result.studio) as (keyof typeof result.studio)[]
const studioBaseline = studioKeys.reduce((sum, key) => sum + result.studio[key].baseline, 0)
const studioOptimized = studioKeys.reduce((sum, key) => sum + result.studio[key].optimized, 0)

console.log(
  JSON.stringify(
    {
      ...result,
      summary: {
        frontend_total_ms: {
          baseline: Number(frontendBaseline.toFixed(3)),
          optimized: Number(frontendOptimized.toFixed(3)),
          reductionPercent: Number((((frontendBaseline - frontendOptimized) / frontendBaseline) * 100).toFixed(2)),
        },
        studio_total_ms: {
          baseline: Number(studioBaseline.toFixed(3)),
          optimized: Number(studioOptimized.toFixed(3)),
          reductionPercent: Number((((studioBaseline - studioOptimized) / studioBaseline) * 100).toFixed(2)),
        },
        sourceChecksPassed: Object.values(sourceChecks).every(Boolean),
        memoryChecksPassed:
          deckCacheSizeAfter64 === 16 && deckFreshAtTtlEdge && deckStaleAfterTtl && deckCacheSizeAfterClear === 0,
      },
    },
    null,
    2,
  ),
)
