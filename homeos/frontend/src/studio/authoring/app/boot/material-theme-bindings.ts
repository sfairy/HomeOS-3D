/** 材质主题的两个全局回调接线（原 `app-boot.ts` 引导体内）：贴图失败 → 诊断、主题取色 → 场景调色板。 */

import {
  setMaterialThemeScenePaletteProvider,
  setMaterialThemeTextureErrorReporter,
} from '../../materials/material-theme'

/** 接线需要的外部状态：诊断上报 + 场景调色板读取（每次读取时现算，失败返回 null）。 */
export interface MaterialThemeWiringDeps {
  emitRuntimeDiagnostic: (kind: string, payload: any) => void
  readBackgroundSettings: () => any
}

export function wireMaterialThemeDiagnostics(deps: MaterialThemeWiringDeps): void {
  // 材质贴图失败 → 诊断（宿主机收敛成短码 `3D-M01`「部分材质未能载入，已使用基础外观」）。
  setMaterialThemeTextureErrorReporter((textureId: string) => {
    try {
      deps.emitRuntimeDiagnostic('material-warning', { materialTextureId: textureId })
    } catch {
      /* 诊断上报 best-effort：失败不能反过来影响渲染 */
    }
  })
  // 主题取色用的场景调色板：工作台「继承基底」、2D 导图墙色、程序化门都只有 slotId，不注册会退回槽位兜底常量（`floor` 深蓝 / `wall` 橄榄）。
  setMaterialThemeScenePaletteProvider(() => {
    try {
      return deps.readBackgroundSettings()
    } catch {
      return null
    }
  })
}
