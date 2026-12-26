import {
  coverSupportsService,
  coverTiltEndpoints,
  coverTiltLegend,
  reportedCoverPosition,
  type CoverTiltEndpoints,
} from '@/studio/renderer/controls/cover-runtime'
import { setValueTone } from '../device/semantic-resolver'

export function paintCoverSlats(element: HTMLElement, positionPercent: number, endpoints?: CoverTiltEndpoints) {
  let angle = positionPercent * 1.8
  if (endpoints?.declared) {
    const { open, closed } = endpoints
    angle = 90
    if (positionPercent < open && closed.includes(0)) angle = (90 * positionPercent) / open
    if (positionPercent > open && closed.includes(100)) angle += (90 * (positionPercent - open)) / (100 - open)
  }
  element.style.setProperty('--hb-cover-slat-angle', `${angle}deg`)
  element.classList.toggle('is-tilt-reversed', angle > 90)
  element.classList.toggle('is-tilt-center', Math.abs(angle - 90) <= 3.6)
}

export type CoverPositionRow = {
  root: HTMLElement
  output: HTMLOutputElement
  slider: HTMLInputElement
  setLegend: (items: string[]) => void
}

export function createCoverPositionRow(labelText: string, legendItems: string[]): CoverPositionRow {
  const root = document.createElement('label')
  root.className = 'hb-cover-details-position hb-aligned-range'
  const heading = document.createElement('span')
  heading.className = 'hb-cover-details-position-heading'
  const label = document.createElement('strong')
  label.textContent = labelText
  const output = document.createElement('output')
  heading.append(label, output)
  const slider = document.createElement('input')
  Object.assign(slider, { type: 'range', min: '0', max: '100', step: '1' })
  slider.classList.add('hb-range')
  slider.setAttribute('aria-label', labelText)
  const legend = document.createElement('span')
  legend.className = 'hb-cover-details-position-legend'
  let lastLegend = ''
  function setLegend(items: string[]) {
    const key = items.join('|')
    if (lastLegend === key) return
    lastLegend = key
    legend.replaceChildren(
      ...items.map((text) => Object.assign(document.createElement('small'), { textContent: text })),
    )
  }
  setLegend(legendItems)
  root.append(heading, slider, legend)
  return { root, output, slider, setLegend }
}

export type NativeCoverTiltControls = {
  root: HTMLElement
  sync: (reportedState: any, visible: boolean, available: boolean, interactive: boolean) => void
}

export function createNativeCoverTiltControls(
  sendTilt: (service: string, data: Record<string, any>) => void | Promise<void>,
): NativeCoverTiltControls {
  const root = document.createElement('section')
  root.className = 'hb-native-cover-tilt'
  root.setAttribute('aria-label', '叶片控制')
  const row = createCoverPositionRow('叶片角度', [])
  const actions = document.createElement('div')
  actions.className = 'hb-cover-details-actions'
  const buttons: HTMLButtonElement[] = []
  for (const [service, label] of [
    ['close_cover_tilt', '关闭叶片'],
    ['stop_cover_tilt', '暂停叶片'],
    ['open_cover_tilt', '打开叶片'],
  ] as const) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.coverAction = service
    button.textContent = label
    button.addEventListener('click', () => {
      if (button.disabled) return
      void sendTilt(service, {})
    })
    buttons.push(button)
    actions.append(button)
  }
  root.append(row.root, actions)
  let reportedValue: number | null = null
  let draftValue: number | null = null
  function renderValue() {
    const value = draftValue ?? reportedValue
    row.slider.value = String(value ?? 0)
    row.output.textContent = value === null ? '未知' : `${value}%`
    setValueTone(row.output, value === null ? 'muted' : 'active', 'number')
    row.root.style.setProperty('--hb-cover-position-progress', `${value ?? 0}%`)
  }
  function cancelDraft() {
    draftValue = null
    renderValue()
  }
  row.slider.addEventListener('input', () => {
    if (row.slider.disabled) return
    draftValue = reportedCoverPosition(row.slider.value)
    renderValue()
  })
  row.slider.addEventListener('change', () => {
    const value = draftValue
    cancelDraft()
    if (row.slider.disabled || !Number.isInteger(value)) return
    void sendTilt('set_cover_tilt_position', { tilt_position: value })
  })
  row.slider.addEventListener('pointercancel', cancelDraft)
  row.slider.addEventListener('blur', cancelDraft)
  function sync(state: any, visible: boolean, available: boolean, interactive: boolean) {
    root.hidden = !visible
    reportedValue = available ? reportedCoverPosition(state?.attributes?.current_tilt_position) : null
    const supported = coverSupportsService(state?.attributes, 'set_cover_tilt_position')
    row.slider.disabled = !visible || !available || !interactive || !supported
    if (row.slider.disabled) draftValue = null
    row.root.hidden = reportedValue === null && !supported
    row.setLegend(coverTiltLegend(coverTiltEndpoints(state?.attributes || {})))
    renderValue()
    for (const button of buttons) {
      button.hidden = !coverSupportsService(state?.attributes, button.dataset.coverAction!)
      button.disabled = !visible || !available || !interactive || button.hidden
    }
    actions.hidden = buttons.every((button) => button.hidden)
  }
  return { root, sync }
}
