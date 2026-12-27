/** 3D 弹窗与传感器深度修复：语义态、伴随刷新、环境布局/新鲜度、弹窗无滚动、告警卡片 kind 与静态守卫。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  layoutEnvironmentReadings,
  environmentStateTimestampMs,
  environmentMetricTone,
} from '../../../../homeos/frontend/src/studio/bridge/temperature-humidity'
import { popupPlacement } from '../../../../homeos/frontend/src/studio/bridge/presets'
import {
  presenceSensorPresentation,
  presenceSensorStateClassNames,
} from '../../../../homeos/frontend/src/studio/renderer/controls/presence-runtime'
import { runtimeEntityIdsForComponent } from '../../../../homeos/frontend/src/studio/renderer/runtime-panels'
import { createStageDeviceVisual } from '../../../../homeos/frontend/src/studio/runtime/core/stage-device-visual'
import { renderSecurityAlarmCard } from '../../../../homeos/frontend/src/studio/runtime/security/security'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..')
const read = (relativePath: string) => fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8')

// ── 1. 2D 燃气 / 烟感枚举态映射、语义 tone 与 class
function gas(state: string) {
  return presenceSensorPresentation({ state }, 'auto', { sensorKind: 'natural-gas' })
}
function smoke(state: string) {
  return presenceSensorPresentation({ state }, 'auto', { sensorKind: 'smoke' })
}
function classesOf(kind: string, state: string) {
  return presenceSensorStateClassNames(kind, presenceSensorPresentation({ state }, 'auto', { sensorKind: kind }))
}

assert.deepEqual(
  { key: gas('监测正常').key, tone: gas('监测正常').tone, alert: gas('监测正常').alert },
  { key: 'clear', tone: 'positive', alert: false },
)
assert.equal(gas('监测中').key, 'clear')
assert.equal(gas('预热').key, 'warming')
assert.equal(gas('预热').tone, 'warning')
assert.equal(gas('预热').working, true)
assert.equal(gas('自检').key, 'testing')
assert.equal(gas('自检').tone, 'warning')
assert.equal(gas('设备故障').key, 'fault')
assert.equal(gas('设备故障').tone, 'danger')
assert.equal(gas('设备故障').fault, true)
assert.equal(gas('传感器寿命到期').key, 'expired')
assert.equal(gas('传感器寿命到期').tone, 'danger')
assert.equal(gas('天然气泄漏报警').key, 'alert')
assert.equal(gas('天然气泄漏报警').tone, 'warning')
assert.equal(gas('天然气泄漏报警').alert, true)
assert.equal(gas('on').key, 'alert')
assert.equal(gas('on').tone, 'warning')
assert.equal(gas('unavailable').key, 'unavailable')
assert.equal(gas('unavailable').tone, 'muted')
assert.equal(gas('unavailable').alert, false)

assert.equal(smoke('监测正常').key, 'clear')
assert.equal(smoke('监测正常').tone, 'positive')
assert.equal(smoke('烟雾告警').key, 'alert')
assert.equal(smoke('烟雾告警').tone, 'danger')
assert.equal(smoke('烟雾告警').alert, true)
assert.equal(smoke('温度过高').key, 'alert')
assert.equal(smoke('温度过高').tone, 'danger')
assert.equal(smoke('设备故障').key, 'fault')
assert.equal(smoke('设备故障').tone, 'danger')
assert.equal(smoke('设备故障').fault, true)
assert.equal(smoke('烟室积灰').key, 'dirty')
assert.equal(smoke('烟室积灰').tone, 'warning')
assert.equal(smoke('on').tone, 'danger')
assert.equal(smoke('unavailable').tone, 'muted')

const gasAlertClasses = classesOf('natural-gas', '天然气泄漏报警')
assert.ok(gasAlertClasses.includes('is-alert'))
assert.ok(gasAlertClasses.includes('is-warning'), '燃气泄漏应带 warning 琥珀语义')
assert.ok(!gasAlertClasses.includes('is-fault'))
const smokeAlertClasses = classesOf('smoke', '烟雾告警')
assert.ok(smokeAlertClasses.includes('is-alert'))
assert.ok(!smokeAlertClasses.includes('is-warning'), '烟感报警保持 danger，不应混入 warning')
const gasWarmClasses = classesOf('natural-gas', '预热')
assert.ok(gasWarmClasses.includes('is-warming'))
assert.ok(gasWarmClasses.includes('is-warning'))
assert.ok(gasWarmClasses.includes('is-working'))
const gasFaultClasses = classesOf('natural-gas', '设备故障')
assert.ok(gasFaultClasses.includes('is-fault'))
assert.ok(!gasFaultClasses.includes('is-warning'), '故障保持 danger，不混入 warning')

// ── 2. 运动伴随实体纳入 2D 组件依赖索引
const states = new Map<string, Record<string, unknown>>([
  ['event.kitchen_motion', { state: '2026-01-01T23:00:00Z', attributes: { event_type: 'motion_detected' } }],
  ['sensor.kitchen_no_motion_timeout', { state: '120', attributes: { unit_of_measurement: 's' } }],
  ['sensor.kitchen_no_motion_duration', { state: '30', attributes: { unit_of_measurement: 'min' } }],
])
const metadata = new Map<string, Record<string, unknown>>([
  [
    'event.kitchen_motion',
    { entityId: 'event.kitchen_motion', deviceId: 'device-kitchen', domain: 'event', name: '厨房人体移动' },
  ],
  [
    'sensor.kitchen_no_motion_timeout',
    {
      entityId: 'sensor.kitchen_no_motion_timeout',
      deviceId: 'device-kitchen',
      domain: 'sensor',
      name: '自定义无人移动超时时间',
    },
  ],
  [
    'sensor.kitchen_no_motion_duration',
    {
      entityId: 'sensor.kitchen_no_motion_duration',
      deviceId: 'device-kitchen',
      domain: 'sensor',
      name: '无移动状态持续时间',
    },
  ],
])
const fakePanelRenderer = {
  states,
  entityMetadata: metadata,
  powerEntityId: () => '',
  deviceProfile: () => ({ roles: {} }),
} as unknown as Parameters<typeof runtimeEntityIdsForComponent>[0]
const dependencyIds = runtimeEntityIdsForComponent(fakePanelRenderer, {
  id: 'presence-1',
  type: 'presence-sensor',
  bindings: { entity: { entityId: 'event.kitchen_motion' } },
  properties: {},
})
assert.ok(dependencyIds.includes('event.kitchen_motion'))
assert.ok(dependencyIds.includes('sensor.kitchen_no_motion_timeout'), '自定义无人移动超时实体应进入组件依赖索引')
assert.ok(dependencyIds.includes('sensor.kitchen_no_motion_duration'), '无移动状态持续时间实体应进入组件依赖索引')

// ── 3. 环境卡片布局：自然宽度、列数、堆叠、长数字、字体切换重算、无 minWidth 副作用
type FakeStyleMap = Record<string, string>
function createEnvironmentFixture(options: {
  width?: number
  columns?: number
  cells?: Array<{ label: string; number: string; widths?: [number, number, number, number] }>
  hostFontFamily?: string
  hostFontSize?: string
  paddingLeft?: number
  paddingRight?: number
  theme?: string
}) {
  const hostFontFamily = options.hostFontFamily ?? 'PingFang SC'
  const hostFontSize = options.hostFontSize ?? '16px'
  const paddingLeft = options.paddingLeft ?? 10
  const paddingRight = options.paddingRight ?? 10
  const cells = options.cells ?? [
    { label: '温度', number: '24.6' },
    { label: '湿度', number: '58' },
    { label: 'PM2.5', number: '12' },
    { label: 'CO₂', number: '620' },
  ]
  const classSet = (initial = '') => {
    const set = new Set(initial.split(/\s+/).filter(Boolean))
    return {
      add: (...names: string[]) => names.forEach((name) => set.add(name)),
      remove: (...names: string[]) => names.forEach((name) => set.delete(name)),
      toggle: (name: string, force?: boolean) => {
        const next = force === undefined ? !set.has(name) : force
        if (next) set.add(name)
        else set.delete(name)
        return next
      },
      contains: (name: string) => set.has(name),
    }
  }
  const makeStyle = (entries: FakeStyleMap = {}) => {
    const values: FakeStyleMap = { ...entries }
    return {
      get width() {
        return values.width ?? ''
      },
      set width(value: string) {
        values.width = value
      },
      get fontSize() {
        return values.fontSize ?? ''
      },
      set fontSize(value: string) {
        values.fontSize = value
      },
      get minWidth() {
        return values.minWidth
      },
      set minWidth(value: string) {
        values.minWidth = value
      },
      get gridTemplateColumns() {
        return values.gridTemplateColumns ?? ''
      },
      set gridTemplateColumns(value: string) {
        values.gridTemplateColumns = value
      },
      setProperty(name: string, value: string) {
        values[name] = value
      },
      getPropertyValue(name: string) {
        return values[name] ?? ''
      },
      values,
    }
  }
  const selectorStyle = makeStyle({ columnGap: '6px', rowGap: '4px' })
  const childElements = cells.map((cell) => {
    const widths = cell.widths ?? [18, 26, 42, 14]
    const children = widths.map((offsetWidth, index) => ({
      offsetWidth,
      hidden: false,
      classList: classSet(index === 3 ? 'i3d-meter-unit' : index === 2 ? 'i3d-meter-number' : ''),
    }))
    return {
      offsetWidth: widths.reduce((sum, width) => sum + width, 0) + 18,
      hidden: false,
      textContent: cell.label + cell.number,
      children,
      classList: classSet('i3d-meter-reading'),
      style: makeStyle(),
    }
  })
  const selector = {
    children: childElements,
    clientWidth: options.width ?? 300,
    classList: classSet('i3d-temperature-humidity-values'),
    style: selectorStyle,
    dataset: {} as Record<string, string>,
  }
  const hostClassList = classSet('i3d-temperature-humidity-card')
  const hostStyle = makeStyle({ width: (options.width ?? 300) + 'px' })
  const themeScope = options.theme
    ? { getAttribute: (name: string) => (name === 'data-scene-style' ? options.theme : null) }
    : null
  let currentFontFamily = hostFontFamily
  let currentFontSize = hostFontSize
  const defaultView = {
    getComputedStyle(target: unknown) {
      if (target === host) {
        return {
          fontSize: currentFontSize,
          fontFamily: currentFontFamily,
          fontWeight: '600',
          zoom: '1',
          paddingLeft: paddingLeft + 'px',
          paddingRight: paddingRight + 'px',
          borderLeftWidth: '0px',
          borderRightWidth: '0px',
          columnGap: '0px',
          rowGap: '0px',
        }
      }
      if (target === selector) return selectorStyle
      return { columnGap: '4px' }
    },
  }
  const host = {
    isConnected: true,
    style: hostStyle,
    classList: hostClassList,
    dataset: {} as Record<string, string>,
    offsetWidth: options.width ?? 300,
    scrollWidth: (options.width ?? 300) + paddingLeft + paddingRight,
    ownerDocument: {
      fonts: { status: 'loaded', ready: Promise.resolve() },
      defaultView,
    },
    closest: () => themeScope,
    querySelector: (querySelector: string) => (querySelector === '.i3d-temperature-humidity-values' ? selector : null),
  }
  return {
    host,
    selector,
    childElements,
    updateFont(fontFamily: string, fontSize?: string) {
      currentFontFamily = fontFamily
      if (fontSize) currentFontSize = fontSize
    },
  }
}

const envFixture = createEnvironmentFixture({ width: 300 })
const requiredWidth = layoutEnvironmentReadings(envFixture.host, 0)
assert.ok(requiredWidth >= 320, '返回宽度应包含左右内边距，供 marker 同步命中尺寸')
assert.equal(envFixture.selector.style.gridTemplateColumns, 'repeat(2, minmax(0, 1fr))')
assert.equal(envFixture.host.style.values.minWidth, undefined, '布局引擎不得写入 host minWidth 副作用')

const narrowFixture = createEnvironmentFixture({ width: 90 })
layoutEnvironmentReadings(narrowFixture.host, 2)
assert.equal(narrowFixture.selector.style.gridTemplateColumns, 'repeat(2, minmax(0, 1fr))')
assert.ok(narrowFixture.selector.classList.contains('is-meter-narrow'))
assert.ok(narrowFixture.selector.classList.contains('is-meter-stacked'), '窄容器应进入堆叠布局')

const longNumberFixture = createEnvironmentFixture({
  width: 300,
  cells: [
    { label: '温度', number: '123456.7', widths: [18, 26, 180, 14] },
    { label: '湿度', number: '58.5', widths: [18, 26, 180, 14] },
  ],
})
layoutEnvironmentReadings(longNumberFixture.host, 0)
assert.equal(
  longNumberFixture.selector.style.gridTemplateColumns,
  'repeat(1, minmax(0, 1fr))',
  '超长数字应减少列数避免挤压',
)

const forcedColumnsFixture = createEnvironmentFixture({ width: 300 })
layoutEnvironmentReadings(forcedColumnsFixture.host, 3)
assert.equal(forcedColumnsFixture.selector.style.gridTemplateColumns, 'repeat(3, minmax(0, 1fr))')
assert.equal(forcedColumnsFixture.selector.style.getPropertyValue('--meter-unit-width'), '14px')

const fontSwitchFixture = createEnvironmentFixture({ width: 300 })
layoutEnvironmentReadings(fontSwitchFixture.host, 0)
assert.equal(fontSwitchFixture.selector.style.gridTemplateColumns, 'repeat(2, minmax(0, 1fr))')
const beforeFontSwitch = layoutEnvironmentReadings(fontSwitchFixture.host, 0)
fontSwitchFixture.updateFont('Wide Display Font', '20px')
fontSwitchFixture.childElements.forEach((cell) => {
  cell.children[2].offsetWidth = 96
  cell.offsetWidth = 18 + 26 + 96 + 14 + 18
})
const afterFontSwitch = layoutEnvironmentReadings(fontSwitchFixture.host, 0)
assert.equal(fontSwitchFixture.selector.style.gridTemplateColumns, 'repeat(1, minmax(0, 1fr))')
assert.ok(afterFontSwitch >= beforeFontSwitch)

// ── 3b. 环境语义色：按实际场景阈值分档 + 单位归一化
assert.equal(environmentMetricTone('temperature', -15.5, '°C'), 'cold')
assert.equal(environmentMetricTone('temperature', 17, '°C'), 'cold')
assert.equal(environmentMetricTone('temperature', -15.5, '°F'), 'cold')
assert.equal(environmentMetricTone('temperature', 297.15, 'K'), 'good', '开尔文温标应先折算成摄氏度')
assert.equal(environmentMetricTone('temperature', 80, '°F'), 'warn', '华氏温标高温应落在偏热档')
assert.equal(environmentMetricTone('temperature', 22, '°C'), 'good')
assert.equal(environmentMetricTone('temperature', 28, '°C'), 'warn')
assert.equal(environmentMetricTone('temperature', 31, '°C'), 'bad')
assert.equal(environmentMetricTone('humidity', 28, '%'), 'warn')
assert.equal(environmentMetricTone('humidity', 65, '%'), 'warn', '达到霉菌风险阈值 65% 即进入提醒')
assert.equal(environmentMetricTone('humidity', 76, '%'), 'warn')
assert.equal(environmentMetricTone('humidity', 81, '%'), 'bad')
assert.equal(environmentMetricTone('humidity', 24, '%'), 'bad')
assert.equal(environmentMetricTone('pm25', 35, 'µg/m³'), 'good')
assert.equal(environmentMetricTone('pm25', 60, 'µg/m³'), 'warn')
assert.equal(environmentMetricTone('pm25', 157, 'µg/m³'), 'bad')
assert.equal(environmentMetricTone('pm25', 0.08, 'mg/m³'), 'bad', 'mg/m³ 应折算为 μg/m³ 后判档')
assert.equal(environmentMetricTone('pm10', 40, 'μg/m³'), 'good', '希腊字母 μ 单位应识别为微克')
assert.equal(environmentMetricTone('pm10', 120, 'μg/m³'), 'warn')
assert.equal(environmentMetricTone('pm10', 180, 'μg/m³'), 'bad')
assert.equal(environmentMetricTone('co2', 800, 'ppm'), 'good')
assert.equal(environmentMetricTone('co2', 1200, 'ppm'), 'warn')
assert.equal(environmentMetricTone('co2', 1600, 'ppm'), 'bad')
assert.equal(environmentMetricTone('co2', 0.08, '%'), 'good', '百分比 CO₂ 应折算为 ppm')
assert.equal(environmentMetricTone('formaldehyde', 50, 'μg/m³'), 'good', '希腊字母 μ 的 μg/m³ 应按微克档判')
assert.equal(environmentMetricTone('formaldehyde', 0.09, 'mg/m³'), 'warn')
assert.equal(environmentMetricTone('formaldehyde', 0.12, 'mg/m³'), 'bad')
assert.equal(environmentMetricTone('formaldehyde', 70, 'ppb'), 'warn', 'ppb 应折算为 μg/m³ 后判档')
assert.equal(environmentMetricTone('tvoc', 300, 'μg/m³'), 'good')
assert.equal(environmentMetricTone('tvoc', 800, 'µg/m³'), 'warn')
assert.equal(environmentMetricTone('tvoc', 1.2, 'mg/m³'), 'bad')
assert.equal(environmentMetricTone('tvoc', 100, 'ppb'), 'good', '常用 ppb 上报的 TVOC 不应被误判为超标')
assert.equal(environmentMetricTone('tvoc', 300, 'ppb'), 'bad')
assert.equal(environmentMetricTone('aqi', 40, ''), 'good')
assert.equal(environmentMetricTone('aqi', 120, ''), 'warn', 'AQI 轻度污染（101–150）归入提醒')
assert.equal(environmentMetricTone('aqi', 157, ''), 'bad')
assert.equal(environmentMetricTone('illuminance', 10, 'lx'), 'bad')
assert.equal(environmentMetricTone('illuminance', 50, 'lx'), 'warn')
assert.equal(environmentMetricTone('illuminance', 1500, 'lx'), 'good')
assert.equal(environmentMetricTone('illuminance', 8000, 'lx'), 'warn')
assert.equal(environmentMetricTone('temperature', '--', '°C'), 'unknown')

// ── 4. 环境状态时间戳优先 last_reported，减少同值上报伪过期
assert.equal(
  environmentStateTimestampMs({
    state: '24',
    last_reported: '2026-01-02T10:00:00Z',
    last_updated: '2026-01-02T09:00:00Z',
    last_changed: '2026-01-01T10:00:00Z',
  }),
  Date.parse('2026-01-02T10:00:00Z'),
)
assert.equal(
  environmentStateTimestampMs({
    state: '24',
    last_reported: 'not-a-date',
    last_updated: '2026-01-02T09:30:00Z',
  }),
  Date.parse('2026-01-02T09:30:00Z'),
)
assert.equal(environmentStateTimestampMs({ state: '24' }), null)
assert.equal(environmentStateTimestampMs(null), null)

// ── 5. 弹窗定位：自然高度超视口时缩小整体 scale，内容高度不被裁切
const tallPopup = popupPlacement({
  width: 1000,
  height: 800,
  panelWidth: 400,
  panelHeight: 1600,
  defaultTop: 12,
  defaultRight: 16,
  defaultScale: 1,
  settings: {},
  fitContent: true,
  fitHeight: 1600,
  minContentHeight: 1600,
})
assert.ok(tallPopup.scale < 1, '超高弹窗必须整体缩小')
assert.ok(tallPopup.maxHeight >= 1600, '弹窗内容最大高度应覆盖自然高度，不产生内部滚动')
assert.ok(tallPopup.height <= 800 - tallPopup.margin * 2 + 0.01)
assert.ok(tallPopup.left >= tallPopup.margin - 0.01)
assert.ok(tallPopup.top >= tallPopup.margin - 0.01)
assert.ok(tallPopup.top + tallPopup.height <= 800 - tallPopup.margin + 0.01)

const smallPopup = popupPlacement({
  width: 1000,
  height: 800,
  panelWidth: 400,
  panelHeight: 500,
  fitContent: true,
  fitHeight: 500,
  minContentHeight: 500,
})
assert.ok(smallPopup.scale <= 1)
assert.ok(smallPopup.width <= 400 + 0.01)

// ── 6. createStageDeviceVisual：无 onActivate 装饰禁用、aria-pressed 仅切换主操作、无内联 color
class FakeClassList {
  private set: Set<string>
  constructor(initial = '') {
    this.set = new Set(initial.split(/\s+/).filter(Boolean))
  }
  sync(className: string) {
    this.set = new Set(className.split(/\s+/).filter(Boolean))
  }
  add(...names: string[]) {
    names.forEach((name) => this.set.add(name))
  }
  remove(...names: string[]) {
    names.forEach((name) => this.set.delete(name))
  }
  toggle(name: string, force?: boolean) {
    const next = force === undefined ? !this.set.has(name) : force
    if (next) this.set.add(name)
    else this.set.delete(name)
    return next
  }
  contains(name: string) {
    return this.set.has(name)
  }
}
class FakeElement {
  tagName: string
  ownerDocument: FakeDocument
  classNameValue = ''
  classList = new FakeClassList()
  attributes = new Map<string, string>()
  dataset: Record<string, string> = {}
  children: FakeElement[] = []
  listeners = new Map<string, Array<(event: unknown) => void>>()
  hidden = false
  disabled = false
  tabIndex = 0
  textContent = ''
  title = ''
  styleValues: Record<string, string> = {}
  style: {
    setProperty: (name: string, value: string) => void
    removeProperty: (name: string) => void
    getPropertyValue: (name: string) => string
    color?: string
  }
  constructor(ownerDocument: FakeDocument, tagName: string) {
    this.ownerDocument = ownerDocument
    this.tagName = tagName.toUpperCase()
    const styleValues = this.styleValues
    this.style = {
      setProperty(name: string, value: string) {
        styleValues[name] = value
      },
      removeProperty(name: string) {
        delete styleValues[name]
      },
      getPropertyValue(name: string) {
        return styleValues[name] ?? ''
      },
    }
  }
  get className() {
    return this.classNameValue
  }
  set className(value: string) {
    this.classNameValue = value
    this.classList.sync(value)
  }
  append(...nodes: FakeElement[]) {
    this.children.push(...nodes)
  }
  replaceChildren(...nodes: FakeElement[]) {
    this.children = [...nodes]
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null
  }
  removeAttribute(name: string) {
    this.attributes.delete(name)
  }
  addEventListener(type: string, callback: (event: unknown) => void) {
    const list = this.listeners.get(type) || []
    list.push(callback)
    this.listeners.set(type, list)
  }
  remove() {}
  querySelectorAll() {
    return []
  }
  querySelector(selector: string) {
    return this.querySelectorTree(selector)
  }
  dispatchClick() {
    for (const listener of this.listeners.get('click') || []) {
      listener({ preventDefault() {} })
    }
  }
  private matches(selector: string) {
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1))
    if (/^[a-z][a-z0-9-]*$/i.test(selector)) return this.tagName === selector.toUpperCase()
    return false
  }
  private querySelectorTree(selector: string): FakeElement | null {
    for (const child of this.children) {
      if (child.matches(selector)) return child
      const nested = child.querySelectorTree(selector)
      if (nested) return nested
    }
    return null
  }
}
class FakeDocument {
  createElement(tagName: string) {
    return new FakeElement(this, tagName)
  }
}

const fakeDocument = new FakeDocument()
const fakeDocumentRef = fakeDocument as unknown as Document
const decorativeVisual = createStageDeviceVisual({ kind: 'generic', document: fakeDocumentRef })
decorativeVisual.sync({ available: true, on: true, label: '通用插座' })
const decorativeRoot = decorativeVisual.root as unknown as FakeElement
assert.equal(decorativeRoot.disabled, true)
assert.equal(decorativeRoot.tabIndex, -1)
assert.ok(decorativeRoot.classList.contains('is-decorative'))
assert.equal(decorativeRoot.getAttribute('aria-hidden'), 'true')
assert.equal(decorativeRoot.getAttribute('aria-pressed'), null, '不可交互角标不应声明 aria-pressed')
assert.equal(decorativeRoot.style.color, undefined, '通用设备不得写入内联 style.color')

let activationCount = 0
const toggleVisual = createStageDeviceVisual({
  kind: 'generic',
  document: fakeDocumentRef,
  onActivate: () => {
    activationCount += 1
  },
})
toggleVisual.sync({
  available: true,
  on: true,
  label: '通用插座',
  level: 0.5,
  progress: 0.25,
  temperature: 24,
  volume: 0.7,
  lightTemperature: 0.3,
  accent: 'var(--wk-accent)',
  busy: true,
})
const toggleRoot = toggleVisual.root as unknown as FakeElement
assert.equal(toggleRoot.disabled, false)
assert.equal(toggleRoot.tabIndex, 0)
assert.equal(toggleRoot.getAttribute('aria-pressed'), 'true')
assert.ok(toggleRoot.classList.contains('is-busy'))
assert.equal(toggleRoot.getAttribute('aria-busy'), 'true')
assert.equal(toggleRoot.styleValues['--i3d-device-level'], '0.5')
assert.equal(toggleRoot.styleValues['--i3d-device-progress'], '0.25')
assert.equal(toggleRoot.styleValues['--i3d-device-intensity'], '1')
assert.equal(toggleRoot.styleValues['--i3d-device-light-temperature'], '0.3')
assert.equal(toggleRoot.styleValues['--i3d-device-accent'], 'var(--wk-accent)')
assert.equal(toggleRoot.style.color, undefined, '切换按钮同样不得写入内联 style.color')
toggleRoot.dispatchClick()
assert.equal(activationCount, 1)
toggleVisual.sync({ available: true, on: false, label: '通用插座' })
assert.equal(toggleRoot.getAttribute('aria-pressed'), 'false')
toggleVisual.sync({ available: true, on: false, interactive: false, label: '通用插座' })
assert.equal(toggleRoot.getAttribute('aria-pressed'), null)
assert.equal(toggleRoot.disabled, true)

const lockVisual = createStageDeviceVisual({
  kind: 'lock',
  document: fakeDocumentRef,
  onActivate: () => {},
})
lockVisual.sync({ available: true, locked: true, lockState: 'locked', label: '入户门锁' })
const lockRoot = lockVisual.root as unknown as FakeElement
assert.equal(lockRoot.getAttribute('aria-pressed'), null, '锁具不是开关切换语义，不得声明 aria-pressed')
assert.match(lockRoot.getAttribute('aria-label') || '', /入户门锁.+已上锁/)
assert.equal(lockRoot.getAttribute('aria-hidden'), 'false')

// ── 7. 告警卡片 data-kind 与燃气语义（DOM 渲染 + CSS 令牌）
const alarmHost = new FakeElement(fakeDocument, 'div')
renderSecurityAlarmCard(
  alarmHost as unknown as HTMLElement,
  { kind: 'gas', entityId: 'binary_sensor.kitchen_gas', label: '厨房燃气', size: 340, fontSize: 21 },
  { 'binary_sensor.kitchen_gas': { state: 'on' } },
)
const alarmCard = alarmHost.querySelector('.i3d-alarm-card')!
assert.equal(alarmCard.dataset.kind, 'gas')
assert.equal(alarmCard.dataset.status, 'alarm')
assert.match(alarmHost.getAttribute('aria-label') || '', /厨房燃气/)
assert.equal(alarmCard.style.width, '340px')

const smokeHost = new FakeElement(fakeDocument, 'div')
renderSecurityAlarmCard(
  smokeHost as unknown as HTMLElement,
  { kind: 'smoke', entityId: 'binary_sensor.kitchen_smoke', label: '厨房烟感', size: 340, fontSize: 21 },
  { 'binary_sensor.kitchen_smoke': { state: 'on' } },
)
const smokeCard = smokeHost.querySelector('.i3d-alarm-card')!
assert.equal(smokeCard.dataset.kind, 'smoke')
assert.equal(smokeCard.dataset.status, 'alarm')

const alarmCss = read('homeos/frontend/src/studio/runtime/core/styles/stage-alarm-security.css')
assert.match(alarmCss, /\[data-kind="gas"\]\[data-status="alarm"\]/)
assert.match(
  alarmCss,
  /\[data-kind="gas"\]\[data-status="alarm"\][\s\S]{0,180}--alarm-tone:\s*var\(--i3d-alarm-warning\)/,
)
const alarmToneAssignments = [...alarmCss.matchAll(/--alarm-tone:\s*([^;]+);/g)].map((match) => match[1].trim())
assert.ok(alarmToneAssignments.length > 0)
assert.ok(
  alarmToneAssignments.every((value) => value.startsWith('var(--')),
  '--alarm-tone 全部走语义变量，不再硬编码色值',
)
assert.match(alarmCss, /\[data-scene-style="warm-wood"\][\s\S]*?--i3d-alarm-warning:/)
assert.doesNotMatch(
  alarmCss,
  /warm-wood"\][\s\S]{0,400}?\.i3d-alarm-card:is\(\[data-status="alarm"\]/,
  '暖木主题不应再用宽泛 alarm 规则把燃气告警覆盖成 danger 红色',
)

const stageSensorsCss = read('homeos/frontend/src/studio/runtime/core/styles/stage-sensors.css')
for (const tone of ['good', 'warn', 'bad', 'unknown']) {
  assert.match(
    stageSensorsCss,
    new RegExp(`\\.is-tone-${tone}\\s*>\\s*\\.i3d-meter-icon`),
    `指标图标应联动 ${tone} 语义色`,
  )
}
assert.match(stageSensorsCss, /\.is-tone-cold\s*>\s*\.i3d-meter-icon/, '偏冷读数应联动冰蓝语义图标')
assert.match(stageSensorsCss, /\.is-tone-cold\s+\.i3d-meter-number/, '偏冷读数应使用冰蓝语义数字色')
assert.match(
  stageSensorsCss,
  /\.i3d-meter-reading\.is-tone-good\s+\.i3d-meter-number\s*\{\s*color:\s*var\(--wk-sensor-active-text/,
  '环境读数良好态应使用绿色语义数字色',
)
assert.match(
  stageSensorsCss,
  /\.i3d-meter-reading\.is-tone-good\s*>\s*\.i3d-meter-icon[\s\S]{0,160}?color:\s*var\(--wk-sensor-active,/,
  '环境读数良好态图标应使用绿色语义色',
)
assert.notEqual(
  environmentMetricTone('temperature', 24, '°C'),
  environmentMetricTone('temperature', -15.5, '°C'),
  '舒适与偏冷应分属不同阈值档位，显示不同颜色',
)
assert.match(stageSensorsCss, /\.i3d-environment-badge\.is-offline/)
assert.match(stageSensorsCss, /\.i3d-environment-badge\.is-stale/)
assert.doesNotMatch(stageSensorsCss, /\.is-temperature[^{}]*\.i3d-meter-icon/, '温度图标不应强制覆盖为 accent')

// ── 8. 3D 弹窗无滚动结构静态 guard
const popupBodyFiles = [
  'homeos/frontend/src/studio/runtime/security/security.ts',
  'homeos/frontend/src/studio/runtime/core/stage/index.ts',
  'homeos/frontend/src/studio/runtime/devices/nas/nas.ts',
  'homeos/frontend/src/studio/runtime/devices/speaker/speaker.ts',
  'homeos/frontend/src/studio/runtime/devices/television/television.ts',
  'homeos/frontend/src/studio/runtime/devices/cover/cover-panel.ts',
  'homeos/frontend/src/studio/runtime/devices/climate/climate.ts',
  'homeos/frontend/src/studio/runtime/devices/device/device.ts',
]
for (const file of popupBodyFiles) {
  assert.match(read(file), /'i3d-popup-body/i, `${file} 应包含自然高度 .i3d-popup-body 容器`)
}

const runtimeRawRoot = path.join(REPO_ROOT, 'homeos/frontend/src/studio/runtime')
const runtimeCssFiles: string[] = []
const collectCss = (directory: string) => {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) collectCss(fullPath)
    else if (entry.name.endsWith('.css')) runtimeCssFiles.push(fullPath)
  }
}
collectCss(runtimeRawRoot)
for (const cssFile of runtimeCssFiles) {
  const css = fs.readFileSync(cssFile, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  assert.doesNotMatch(css, /--i3d-control-max-height/, `${path.basename(cssFile)} 不应再以 max-height 变量裁剪弹窗`)
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1]
    const declarations = match[2]
    if (!selector.includes('.i3d-popup-body')) continue
    assert.doesNotMatch(
      declarations,
      /overflow-y\s*:\s*(auto|scroll)|scrollbar-gutter\s*:\s*stable|max-height\s*:\s*var\(--i3d-control-max-height\)/,
      `${path.relative(REPO_ROOT, cssFile)} 的 .i3d-popup-body 不应产生内部滚动/裁切`,
    )
  }
}
const popupLayoutCss = read('homeos/frontend/src/studio/runtime/core/styles/stage-popup-layout.css')
assert.match(
  popupLayoutCss,
  /\.i3d-popup-body\s*\{[^}]*overflow:\s*visible/,
  '.i3d-popup-body 应按内容自然展开（overflow: visible）',
)
assert.doesNotMatch(popupLayoutCss, /overflow-y\s*:\s*(auto|scroll)|scrollbar-gutter\s*:\s*stable/)

// ── 9. 环境/车辆卡片 ARIA 归属、键盘激活、电池不参与过期判断 & 布局宽度同步
const markerHandlersSource = read('homeos/frontend/src/studio/runtime/core/stage/marker-handlers.ts')
assert.match(markerHandlersSource, /const ownsOwnMarkerAria\s*=/)
assert.match(markerHandlersSource, /!ownsOwnMarkerAria\s*&&\s*setMarkerAttr\(syncMarkerElement,\s*'aria-label'/)
assert.match(markerHandlersSource, /!ownsOwnMarkerAria\s*&&[\s\S]{0,80}setMarkerAttr\(syncMarkerElement,\s*'title'/)
assert.match(markerHandlersSource, /is-tone-cold/, '环境卡片应切换 cold 语义 class')
assert.match(markerHandlersSource, /\['Enter',\s*' '\]\.includes\(markerKeyEvent\.key\)/)
assert.match(markerHandlersSource, /\['temperature-humidity',\s*'smallcar'\]\.includes\(syncMarkerItem\.deviceKind\)/)
assert.match(markerHandlersSource, /isEnvironmentInteractive \? 'button' : 'group'/)
assert.match(markerHandlersSource, /isCarInteractive \? 'button' : 'group'/)
assert.match(
  markerHandlersSource,
  /metricConfiguredStates\.length > 0\s*\?\s*metricConfiguredStates\s*:\s*syncMarkerItem\.batteryEntityId\s*\?\s*\[batteryStateEntry\]\s*:\s*\[\]/,
  '电池仅在无环境指标时兜底参与新鲜度统计',
)
assert.match(markerHandlersSource, /layoutEnvironmentReadings\(selector, syncMarkerItem\.columns\)/)
assert.match(markerHandlersSource, /finalMarkerWidth = environmentLayoutWidth \* scaleXFactor/)

console.log(
  'popup-sensor-deep-fix: 枚举态映射 / 伴随依赖 / 环境布局与时间戳 / 弹窗拟合与无滚动守卫 / 角标交互 / 告警 kind 通过',
)
