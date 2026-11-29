/** 媒体播放器（media_player）控制口径：音量 0–1 ↔ 百分比 0–100。 */

export function volumeLevelToPercent(volume: unknown): number | null {
  const value = Number(volume)
  if (!Number.isFinite(value)) return null
  return Math.round(Math.min(1, Math.max(0, value)) * 100)
}

/**
 * 百分比（0–100）→ HA `volume_level`（0–1）。
 *
 * 与 :func:`volumeLevelToPercent` 严格互逆（0 → 0、100 → 1），保证「拖到 37%
 * 下发、回读仍是 37%」—— 乐观写入写的是 `* 100` 而不是 `* 2.55` 这类魔法数的根因。
 *
 * @param pct 0–100 的百分比；越界会被夹到边界
 * @returns 0–1 的音量值
 */
export function volumeLevelFromPercent(pct: number): number {
  if (!Number.isFinite(pct)) return 0
  return Math.min(1, Math.max(0, pct / 100))
}
