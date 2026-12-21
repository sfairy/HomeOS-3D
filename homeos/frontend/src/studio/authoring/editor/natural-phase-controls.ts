/** 自然木语光影相位控件同步（叶子模块：不依赖灯光/材质运行时，避免 lighting/preview-style-state 形成静态环）。 */
import { normalizeNaturalPhase, normalizeSceneStyle } from '@/studio/shared/scene-styles'

export type NaturalPhaseControlRuntime = Record<string, any> & {
  appCtx?: {
    sceneStyle: string
    naturalPhase?: string
    materialThemePreviewing?: boolean
    previewLightingMode?: string
    regionLightController?: unknown
  }
}

/** 同步绘制页与导出面板的「自然木语光影相位」选择器（对齐上游 `uh()` / `L0()` 的显隐与取值规则）。 */
export function syncNaturalPhaseControls(runtime: NaturalPhaseControlRuntime): void {
  if (typeof document === 'undefined') return
  const appCtx = runtime?.appCtx
  if (!appCtx) return
  const style = normalizeSceneStyle(appCtx.sceneStyle)
  const phase = normalizeNaturalPhase(appCtx.naturalPhase)
  const embedded = Boolean(
    runtime.isEmbedStageMode || runtime.isEmbeddedStage || runtime.isAutoDiagramEmbed || appCtx.materialThemePreviewing,
  )
  const regionActive = appCtx.previewLightingMode === 'region' || Boolean(appCtx.regionLightController)
  const editorControl = document.getElementById('drawing-natural-phase-control')
  const editorChoice = document.getElementById('drawing-natural-phase') as (HTMLElement & { value?: string }) | null
  const modeRow = document.getElementById('drawing-lighting-row')
  if (editorControl) {
    const rowHidden = embedded || modeRow?.hidden === true
    editorControl.hidden = rowHidden || !regionActive || style !== 'natural-wood'
  }
  if (editorChoice) editorChoice.value = phase
  const exportControl = document.getElementById('export-natural-phase-control')
  const exportChoice = document.getElementById('export-natural-phase') as (HTMLElement & { value?: string }) | null
  if (exportControl) exportControl.hidden = style !== 'natural-wood' || !regionActive
  if (exportChoice) exportChoice.value = phase
}
