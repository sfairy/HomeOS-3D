/** 场景风格（默认 / 暖阳原木 / 自然木语）的唯一真源。 */

export type SceneStyleId = 'default' | 'warm-wood' | 'natural-wood'

/** id 与中文标签。顺序即选择器顺序，第一个是默认值。 */
export const SCENE_STYLES: ReadonlyArray<readonly [SceneStyleId, string]> = Object.freeze([
  ['default', '深蓝静境'],
  ['warm-wood', '暖阳原木'],
  ['natural-wood', '自然木语'],
]) as ReadonlyArray<readonly [SceneStyleId, string]>

/** 任意输入 → 合法风格 id（未知一律回落默认，绝不抛错）。 */
export function normalizeSceneStyle(value: unknown): SceneStyleId {
  return SCENE_STYLES.some(([id]) => id === value) ? (value as SceneStyleId) : 'default'
}

/** 自然木语光影相位（与上游 `normalizeNaturalPhase` 同口径）。 */
export type NaturalPhaseId = 'warm-sunlight' | 'warm-dusk'

/** 任意输入 → 合法相位 id（未知一律回落白天档，绝不抛错）。 */
export function normalizeNaturalPhase(value: unknown): NaturalPhaseId {
  return value === 'warm-dusk' ? 'warm-dusk' : 'warm-sunlight'
}

/** 「暖色系」判定：暖阳原木与自然木语共用同一批暖色材质分支，但背景与光照预设不同。需要区分两者时**不要**再写 `=== 'warm-wood'`：这条已经漏过一次自然木语。 */
export function isWarmSceneStyle(value: unknown): boolean {
  const style = normalizeSceneStyle(value)
  return style === 'warm-wood' || style === 'natural-wood'
}

/** 选择器/面板上显示的风格名。 */
export function sceneStyleLabel(value: unknown): string {
  const style = normalizeSceneStyle(value)
  return SCENE_STYLES.find(([id]) => id === style)?.[1] ?? '深蓝静境'
}

/** 背景主题选项：自然木语用「纸上林庭 / 暮林静影」，暖阳原木仍用「暖阳微光 / 暖阳暮色」。值是写进户型/控件配置的稳定 id（`warm-sunlight` / `warm-dusk`），中文名只是展示。 */
export function warmBackgroundChoices(value: unknown): Array<[string, string]> {
  return normalizeSceneStyle(value) === 'natural-wood'
    ? [
        ['warm-sunlight', '纸上林庭'],
        ['warm-dusk', '暮林静影'],
      ]
    : [
        ['warm-sunlight', '暖阳微光'],
        ['warm-dusk', '暖阳暮色'],
      ]
}
