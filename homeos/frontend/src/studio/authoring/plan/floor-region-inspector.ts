import {
  type FloorFinish,
  type FloorToneStyle,
  FLOOR_TONE_LIMIT,
  FLOOR_TONE_STYLES,
  clampFloorTone,
  floorFinishToneKind,
} from './floor-finish'

/** 检查器里三个铺面按钮的顺序（与标记一致）。 */
export const FLOOR_FINISH_BUTTONS: readonly FloorFinish[] = Object.freeze(['theme', 'wood', 'tile'])

/** 全部铺面按钮的文案与显隐。 */
export type FloorFinishButtonCopy = {
  finish: FloorFinish
  label: string
  hidden: boolean
  pressed: boolean
}

/** 检查器要贴到 DOM 上的全部内容。 */
export type FloorRegionInspectorView = {
  /** 三个铺面按钮（顺序同 `FLOOR_FINISH_BUTTONS`）。 */
  buttons: FloorFinishButtonCopy[]
  /** 深浅输入是否可见（未选中分区 / 铺面不支持调色时隐藏）。 */
  toneVisible: boolean
  /** 深浅输入的值（整数档位）。 */
  toneValue: number
  /** 深浅输入的上下限，供 DOM 的 `min` / `max` 属性直接用。 */
  toneMin: number
  toneMax: number
  /** 深浅这一行在说什么（「木地板深浅」/「瓷砖深浅」）。 */
  toneLabel: string
  /** 这一档归属于哪个主题（供 `data-floor-tone-style` 与提示文案使用）。 */
  toneStyle: FloorToneStyle
  /** 复位按钮是否禁用（已经是 0 档）。 */
  toneResetDisabled: boolean
  /** 「移除分区」是否可用（只剩一块时不可用）。 */
  canRemove: boolean
}

/** 该场景风格是否使用自然木语那套木纹 / 瓷砖配方。 */
export function isNaturalWoodStyle(sceneStyle: string | null | undefined): boolean {
  return sceneStyle === 'natural-wood'
}

/**
 * 铺面按钮文案。
 *
 * `theme` 在自然木语下叫「跟随主题」（它跟随的就是这套自然木语），
 * 其它风格下叫「原色」（跟随的是默认木色）。混用会让用户点错。
 */
export function floorFinishButtonLabel(finish: FloorFinish, sceneStyle: string | null | undefined): string {
  const naturalWood = isNaturalWoodStyle(sceneStyle)
  if (finish === 'wood') return '木地板'
  if (finish === 'tile') return naturalWood ? '瓷砖' : '浅色'
  return naturalWood ? '跟随主题' : '原色'
}

/** 瓷砖只在自然木语下可选（其它风格没有对应的瓷砖色档配方）。 */
export function floorFinishButtonHidden(finish: FloorFinish, sceneStyle: string | null | undefined): boolean {
  return finish === 'tile' && !isNaturalWoodStyle(sceneStyle)
}

/**
 * 算出检查器要显示的全部内容。
 *
 * 0.9.1 起色档是「分区 × 主题」的，所以入参直接是**当前主题下这块分区的档位**
 * （由 `regionToneForStyle` 解析），而不是整层的 `{wood,tile}` 表 —— 面板文案
 * 也从「本层同类铺面一起调整」改成「仅作用于当前所选区域」。
 *
 * @param selected 选中分区的状态；`null` 表示没选中（检查器整体已隐藏，这里只给出安全默认）
 * @param tone     当前主题下该分区实际生效的档位
 */
export function floorRegionInspectorView(
  selected: { finish: FloorFinish; canRemove: boolean } | null,
  tone: number,
  sceneStyle: string | null | undefined,
): FloorRegionInspectorView {
  const finish = selected?.finish ?? 'theme',
    toneKind = floorFinishToneKind(finish, String(sceneStyle || 'default')),
    supportsTone = finish === 'wood' || finish === 'tile',
    toneValue = supportsTone ? clampFloorTone(tone) : 0,
    toneStyle = normalizedToneStyle(sceneStyle)
  return {
    buttons: FLOOR_FINISH_BUTTONS.map((buttonFinish) => ({
      finish: buttonFinish,
      label: floorFinishButtonLabel(buttonFinish, sceneStyle),
      hidden: floorFinishButtonHidden(buttonFinish, sceneStyle),
      pressed: buttonFinish === finish,
    })),
    toneVisible: !!selected && supportsTone,
    toneValue,
    toneMin: -FLOOR_TONE_LIMIT,
    toneMax: FLOOR_TONE_LIMIT,
    toneLabel: (toneKind === 'tile' ? '瓷砖' : '木地板') + '深浅',
    toneStyle,
    toneResetDisabled: toneValue === 0,
    canRemove: selected?.canRemove === true,
  }
}

/** 场景风格 → 色档归属的主题（未知风格按 `default`，与渲染回退口径一致）。 */
export function normalizedToneStyle(sceneStyle: string | null | undefined): FloorToneStyle {
  const style = String(sceneStyle || 'default')
  return (FLOOR_TONE_STYLES as readonly string[]).includes(style) ? (style as FloorToneStyle) : 'default'
}

/** 把视图贴到检查器 DOM 上（幂等：同一份视图重复调用不会产生副作用）。 */
export function paintFloorRegionInspector(root: ParentNode, view: FloorRegionInspectorView): void {
  for (const button of view.buttons) {
    const buttonElement = root.querySelector<HTMLButtonElement>(`[data-floor-finish="${button.finish}"]`)
    if (!buttonElement) continue
    buttonElement.textContent = button.label
    buttonElement.hidden = button.hidden
    buttonElement.setAttribute('aria-pressed', String(button.pressed))
  }
  const toneFields = root.querySelector<HTMLElement>('[data-floor-tone-fields]'),
    toneInput = root.querySelector<HTMLInputElement>('#floor-tone-input'),
    toneReset = root.querySelector<HTMLButtonElement>('[data-floor-tone-reset]'),
    toneLabel = root.querySelector<HTMLElement>('[data-floor-tone-label]'),
    removeButton = root.querySelector<HTMLButtonElement>('[data-floor-region-remove]')
  if (toneFields) toneFields.hidden = !view.toneVisible
  if (toneInput) {
    // 只在值真的变了才写：正在输入的中间态（例如只打下「-」）不该被覆盖。
    if (toneInput !== root.ownerDocument?.activeElement && Number(toneInput.value) !== view.toneValue)
      toneInput.value = String(view.toneValue)
    toneInput.min = String(view.toneMin)
    toneInput.max = String(view.toneMax)
    toneInput.disabled = !view.toneVisible
  }
  if (toneReset) toneReset.disabled = view.toneResetDisabled
  if (toneLabel) toneLabel.textContent = view.toneLabel
  const toneFieldsElement = toneFields
  if (toneFieldsElement) toneFieldsElement.dataset.floorToneStyle = view.toneStyle
  if (removeButton) removeButton.disabled = !view.canRemove
}
