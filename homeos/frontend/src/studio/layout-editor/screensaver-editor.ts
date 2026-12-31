/** 仪表盘屏保设置弹窗：移植自上游 1.0.2 `screensaver-editor.js`。 */

import {
  SAVER_DEFAULTS,
  SAVER_MINUTES,
  SAVER_PALETTES,
  SAVER_STYLES,
  createSaverFace,
} from '@/studio/renderer/screensaver/faces'
import { mountScreensaver, type ScreensaverHandle } from '@/studio/renderer/screensaver/engine'

const PREVIEW_DATE = new Date(2026, 0, 1, 21, 36)

export function createScreensaverEditor({
  current,
  apply,
  previewStates,
  previewContainer,
}: {
  current: () => any
  apply: (source: any, draft: any) => Promise<boolean | void> | boolean | void
  previewStates?: () => Map<string, any> | undefined
  previewContainer?: () => Element | null | undefined
}) {
  const byId = (suffix: string) => document.getElementById('screensaver-' + suffix)
  const openButton = byId('open')
  const dialog = byId('dialog') as HTMLDialogElement | null
  const form = byId('form') as HTMLFormElement | null
  const enabled = byId('enabled')
  const silk = byId('silk')
  const arrival = byId('arrival')
  const error = byId('error')
  const submit = form?.querySelector<HTMLButtonElement>('[type=submit]') ?? null
  const previews = new Map<string, any>()
  let state: { source: any; draft: any; saving?: boolean } | null = null
  let preview: ScreensaverHandle | null = null
  const defaults = SAVER_DEFAULTS as Record<string, any>

  const refreshPreview = () => {
    preview?.destroy()
    preview = null
    const doc = current()
    const config = doc?.screensaver
    if (!doc || !config?.enabled) return
    const container = previewContainer?.() || document.body
    preview = mountScreensaver(container, { container, mount: document.body, states: previewStates?.() }, config)
  }

  function drawPreview(style: string) {
    const target = dialog?.querySelector(`[data-choices="style"] [value="${style}"] .saver-swatch`)
    previews.get(style)?.dispose()
    if (!target || !state) return
    const face = createSaverFace(target, { ...state.draft, style, motion: false })
    previews.set(style, face)
    face.update(PREVIEW_DATE, 'night')
  }

  function syncForm() {
    if (!state) return
    const { draft } = state
    enabled?.setAttribute('aria-checked', String(!!draft.enabled))
    for (const button of form?.querySelectorAll<HTMLButtonElement>('[data-choices] button') || []) {
      const group = button.parentElement?.dataset.choices || ''
      button.setAttribute('aria-pressed', String(button.value === String(draft[group])))
    }
    if (silk) silk.hidden = draft.style !== 'silk'
    if (arrival) arrival.hidden = draft.style !== 'arrival'
  }

  const choices: Record<string, [any, string][]> = {
    style: [...SAVER_STYLES.entries()],
    palette: [...SAVER_PALETTES.entries()],
    scene: [
      ['city', '江边城市'],
      ['cabin', '山间住宅'],
    ],
    motion: [
      [true, '流动'],
      [false, '静止'],
    ],
    idleMinutes: SAVER_MINUTES.map((minutes) => [minutes, `${minutes} 分钟`]),
  }
  for (const group of form?.querySelectorAll<HTMLElement>('[data-choices]') || []) {
    const name = group.dataset.choices || ''
    for (const [value, label] of choices[name] || []) {
      const button = document.createElement('button')
      button.type = 'button'
      button.value = String(value)
      if (name === 'style') {
        const swatch = document.createElement('span')
        swatch.className = 'saver-swatch'
        swatch.setAttribute('aria-hidden', 'true')
        button.append(swatch)
      }
      button.append(label)
      button.addEventListener('click', () => {
        if (!state || state.saving) return
        state.draft[name] = value
        if (name === 'palette' || name === 'scene') drawPreview(name === 'scene' ? 'arrival' : 'silk')
        syncForm()
      })
      group.append(button)
    }
  }

  function close() {
    state = null
    for (const face of previews.values()) face.dispose()
    previews.clear()
    if (dialog?.open) dialog.close()
  }

  dialog?.addEventListener('cancel', (event) => {
    event.preventDefault()
    if (!state?.saving) close()
  })
  dialog?.addEventListener('close', () => {
    if (!dialog.open) close()
  })
  for (const button of dialog?.querySelectorAll('[data-cancel]') || []) {
    button.addEventListener('click', () => {
      if (!state?.saving) close()
    })
  }
  enabled?.addEventListener('click', () => {
    if (!state || state.saving) return
    state.draft.enabled = !state.draft.enabled
    syncForm()
  })
  openButton?.addEventListener('click', () => {
    const doc = current()
    if (!doc || dialog?.open) return
    if (error) error.hidden = true
    if (submit) submit.disabled = false
    state = { source: doc, draft: { ...defaults, ...(doc.screensaver || {}) } }
    syncForm()
    dialog?.showModal()
    const body = dialog?.querySelector('.screensaver-body') as HTMLElement | null
    if (body) body.scrollTop = 0
    for (const style of SAVER_STYLES.keys()) drawPreview(style)
  })
  form?.addEventListener('submit', async (event) => {
    event.preventDefault()
    const active = state
    if (!active || active.saving) return
    const original = { ...defaults, ...(active.source.screensaver || {}) }
    if (!Object.keys(defaults).some((key) => active.draft[key] !== original[key])) {
      close()
      return
    }
    active.saving = true
    if (submit) submit.disabled = true
    for (const button of dialog?.querySelectorAll<HTMLButtonElement>('[data-cancel]') || []) button.disabled = true
    if (error) error.hidden = true
    try {
      const applied = await apply(active.source, { ...active.draft })
      if (applied === false) throw new Error('仪表盘已更新，请重新打开屏保设置。')
      if (state === active) close()
    } catch (caught: any) {
      if (state !== active) return
      if (error) {
        error.textContent = caught?.message || '保存失败，请重试。'
        error.hidden = false
        error.scrollIntoView({ block: 'nearest' })
      }
    } finally {
      if (state === active) {
        active.saving = false
        if (submit) submit.disabled = false
        for (const button of dialog?.querySelectorAll<HTMLButtonElement>('[data-cancel]') || []) {
          button.disabled = false
        }
      }
    }
  })

  return {
    sync() {
      const doc = current()
      if (openButton) openButton.hidden = !doc
      if (state && state.source.projectId !== doc?.projectId) close()
      refreshPreview()
    },
    destroy() {
      close()
      preview?.destroy()
      preview = null
    },
  }
}
