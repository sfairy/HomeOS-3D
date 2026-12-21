import { type StudioAppRuntime } from '../app/runtime/contract'
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { type StudioAppContext } from '../app/app-context'
import { createNaturalWoodMaterials, type NaturalWoodMaterialLibrary } from '../materials/natural-wood/materials'
import { createNaturalWoodEnvironment } from '../materials/natural-wood/environment'
import { reportDegradation } from '../../shared/degradation'
import { setActiveNaturalWoodLibrary } from '../materials/natural-wood/model-theme'
import { applyNaturalPhase, syncExportSceneStyleLabel, syncPreviewStyleSelect } from './preview-style-state'
import { normalizeSceneStyle } from '@/studio/shared/scene-styles'

export {
  applyNaturalPhase,
  applyPreviewStyle,
  persistSceneStylePreference,
  previewNaturalPhaseOrDefault,
  previewStyleOrDefault,
  readPreviewNaturalPhase,
  syncExportSceneStyleLabel,
  syncNaturalPhaseControls,
  syncPreviewStyleSelect,
  type ApplyNaturalPhaseOptions,
  type ApplyPreviewStyleOptions,
  type PreviewStyleState,
} from './preview-style-state'

/** 绑定 `#editor-scene-style` 与导出方案下拉的变更事件。 */
export function bindPreviewStyleSelect(runtime: StudioAppRuntime): void {
  const select = globalThis.document.getElementById('editor-scene-style') as HTMLSelectElement | null
  if (select) {
    syncPreviewStyleSelect(runtime)
    select.addEventListener('change', () => {
      if (runtime.isEmbeddedStage || runtime.appCtx.materialThemePreviewing) {
        syncPreviewStyleSelect(runtime)
        return
      }
      const requested = select.value
      void import('../materials/material-theme-binding').then((binding) =>
        binding.changeEditorSceneStyleEntry(runtime, requested),
      )
    })
  }
  const exportSelect = globalThis.document.getElementById('export-scene-style-select') as HTMLSelectElement | null
  const exportPhaseSelect = globalThis.document.getElementById('export-natural-phase') as HTMLSelectElement | null
  if (exportSelect) {
    syncExportSceneStyleLabel(runtime)
    if (exportSelect.dataset.materialThemeStyleBound !== '1') {
      exportSelect.dataset.materialThemeStyleBound = '1'
      exportSelect.addEventListener('change', () => {
        if (exportSelect.disabled || runtime.isEmbeddedStage || runtime.appCtx.materialThemePreviewing) {
          syncExportSceneStyleLabel(runtime)
          return
        }
        void import('../materials/material-theme-binding').then((binding) =>
          binding.changeEditorSceneStyleEntry(runtime, exportSelect.value, {
            naturalPhase: exportPhaseSelect?.value || runtime.appCtx.naturalPhase,
          }),
        )
      })
    }
  }
  const naturalPhaseSelect = globalThis.document.getElementById('drawing-natural-phase') as HTMLSelectElement | null
  if (naturalPhaseSelect && naturalPhaseSelect.dataset.previewNaturalPhaseBound !== '1') {
    naturalPhaseSelect.dataset.previewNaturalPhaseBound = '1'
    naturalPhaseSelect.addEventListener('change', () => {
      const appCtx = runtime.appCtx
      if (
        runtime.isEmbeddedStage ||
        appCtx.materialThemePreviewing ||
        normalizeSceneStyle(appCtx.sceneStyle) !== 'natural-wood'
      ) {
        syncPreviewStyleSelect(runtime)
        return
      }
      applyNaturalPhase(runtime, naturalPhaseSelect.value, { persist: true, transition: true })
    })
  }
  if (exportPhaseSelect && exportPhaseSelect.dataset.bound !== '1') {
    exportPhaseSelect.dataset.bound = '1'
    exportPhaseSelect.addEventListener('change', () => {
      const appCtx = runtime.appCtx
      if (runtime.isEmbeddedStage || appCtx.materialThemePreviewing) {
        syncExportSceneStyleLabel(runtime)
        return
      }
      const requested = exportSelect?.value || normalizeSceneStyle(appCtx.sceneStyle)
      void import('../materials/material-theme-binding').then((binding) =>
        binding.changeEditorSceneStyleEntry(runtime, requested, { naturalPhase: exportPhaseSelect.value }),
      )
    })
  }
}

/** 自然木语主题的运行时装配（贴图预载 + 材质库 + PMREM 环境）。 */

interface NaturalWoodRuntime {
  /** 材质库；未启用时为 `null`（调用方用可选链）。 */
  readonly library: NaturalWoodMaterialLibrary | null
  /** 按当前风格启停：`natural-wood` 时预载贴图并打开环境反射。 */
  sync: (sceneStyle: string, backgroundTheme?: string) => void
  dispose: () => void
}

function createNaturalWoodRuntime(appCtx: StudioAppContext): NaturalWoodRuntime {
  let library: NaturalWoodMaterialLibrary | null = null
  let environment: ReturnType<typeof createNaturalWoodEnvironment> | null = null
  let activeStyle: string | null = null
  let textureLoading = false

  function ensureLibrary(): NaturalWoodMaterialLibrary {
    library ??= createNaturalWoodMaterials(THREE as never)
    setActiveNaturalWoodLibrary(library)
    return library
  }

  function loadTextures(): void {
    if (textureLoading || !library) return
    textureLoading = true
    const anisotropy = Math.min(8, appCtx.threeRenderer?.capabilities?.getMaxAnisotropy?.() || 4)
    // 贴图加载失败不阻塞场景：程序化分支仍能出细节（见 natural-wood-materials 的 catch）。
    void library.loadTextures({ anisotropy }).catch((loadError: unknown) => {
      reportDegradation(
        {
          code: 'STUDIO_NATURAL_WOOD_TEXTURE_FALLBACK',
          category: '3D 图形',
          phase: 'studio-natural-wood-textures',
          message: '自然木语贴图加载失败，已改用程序化纹理。',
          hint: '木纹与皮革会缺少真实纹理细节；检查静态资源是否可访问后重新打开编辑器。',
          recoveredMessage: '自然木语贴图已就绪。',
        },
        loadError,
      )
    })
  }

  return {
    get library() {
      return library
    },
    sync(sceneStyle, backgroundTheme) {
      const isNatural = sceneStyle === 'natural-wood'
      if (isNatural === (activeStyle === 'natural-wood')) {
        // 同一风格下只更新背景主题（白天 / 傍晚影响环境强度）。
        if (isNatural) environment?.configure(true, { phase: backgroundTheme })
        return
      }
      activeStyle = sceneStyle
      if (!isNatural) {
        environment?.configure(false)
        return
      }
      ensureLibrary()
      loadTextures()
      const scene = appCtx.threeScene
      const renderer = appCtx.threeRenderer
      if (!scene || !renderer) return
      environment ??= createNaturalWoodEnvironment(THREE as never, renderer, scene)
      environment.configure(true, { phase: backgroundTheme })
    },
    dispose() {
      environment?.dispose()
      environment = null
      setActiveNaturalWoodLibrary(null)
      library?.dispose()
      library = null
      activeStyle = null
    },
  }
}

/** 按 `appCtx` 取（或首次创建）自然木语运行时。用 WeakMap 而不是在 boot 里持有 `const`：boot 已贴着行数预算，且「一份运行时对应一个 appCtx」本来就是它的真实语义（SPA 内可能重建舞台）。 */
const runtimesByAppCtx = new WeakMap<object, NaturalWoodRuntime>()

export function naturalWoodRuntimeFor(appCtx: StudioAppContext): NaturalWoodRuntime {
  const existing = runtimesByAppCtx.get(appCtx)
  if (existing) return existing
  const created = createNaturalWoodRuntime(appCtx)
  runtimesByAppCtx.set(appCtx, created)
  return created
}

/** 载入草稿后按当前风格补一次启停（风格在载入时就已经是自然木语的情形）。 */
export function syncNaturalWoodForAppCtx(appCtx: StudioAppContext, sceneStyle: string, backgroundTheme?: string): void {
  naturalWoodRuntimeFor(appCtx).sync(sceneStyle, backgroundTheme)
}
