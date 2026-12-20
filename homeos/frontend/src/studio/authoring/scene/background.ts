/** 背景底图相关：载入、导入、按场景风格取视图设置、以及刷新工具栏与标题。切分依据是**零本文件私有依赖**：四个函数只通过 `runtime` 访问外部状态，其余全部是本文件已 import 的公共符号，因此搬走不需要改动任何调用点或重新组织内部顺序。 */

import type { BackgroundViewSettings, StudioAppRuntime } from '../app-runtime/contract'
import { isCourtyardDrawing } from '../loaders/normalization'
import { backgroundFailure, loadImportedImage, prepareBackground } from '../plan/background-import'
import type { BackgroundImportDiagnostics } from '../plan/background-import'
import { syncControlValue } from '../editor-ui/controls'
import { refreshStepChecklist } from '../editor-ui/onboarding'
import { NATURAL_WOOD_STYLE } from './natural-wood-style'
import { WARM_WOOD_STYLE } from './studio-scene-style'
import { defaultViewSettings } from './payload/view-settings'
import { materialThemeController } from '../materials/material-theme'
import { withRequestTimeout } from '@/studio/shared/util/request-timeout'

export async function loadBackgroundImage(runtime: StudioAppRuntime) {
  const backgroundLoadToken = ++runtime.appCtx.backgroundLoadRequestId
  if (((runtime.appCtx.backgroundImageSource = null), !runtime.appCtx.studioState.background?.url)) return
  const url = runtime.appCtx.studioState.background.url
  await new Promise<void>((resolveLoad) => {
    let isLoadResolved = false
    const handleLoadTimeout = () => {
        isLoadResolved || ((isLoadResolved = true), resolveLoad())
      },
      image = new Image(),
      loadTimeoutId = window.setTimeout(handleLoadTimeout, 2000)
    image.addEventListener(
      'load',
      () => {
        if (
          backgroundLoadToken !== runtime.appCtx.backgroundLoadRequestId ||
          runtime.appCtx.studioState.background?.url !== url
        ) {
          handleLoadTimeout()
          return
        }
        ;(runtime.appCtx.backgroundImageSource = image),
          window.clearTimeout(loadTimeoutId),
          isLoadResolved ? runtime.refreshStudioView() : handleLoadTimeout()
      },
      {
        once: true,
      },
    ),
      image.addEventListener(
        'error',
        () => {
          window.clearTimeout(loadTimeoutId),
            backgroundLoadToken === runtime.appCtx.backgroundLoadRequestId &&
              runtime.showToast('底图加载失败，请重新导入。', 'error'),
            handleLoadTimeout()
        },
        {
          once: true,
        },
      ),
      (image.src = url)
  })
}

export async function importBackgroundFile(runtime: StudioAppRuntime, backgroundFile: any) {
  if (!backgroundFile || runtime.importPlanButton.disabled) return
  const importOptions: BackgroundImportDiagnostics = {},
    activeFloor = runtime.getActiveFloor(),
    background = runtime.appCtx.studioState.background,
    backgroundImportErrorElement = runtime.selectElement('#background-import-error')
  ;(backgroundImportErrorElement.hidden = true),
    (runtime.importPlanButton.disabled = true),
    (runtime.importPlanButton.textContent = '处理中…')
  try {
    const preparedBackground = await prepareBackground(backgroundFile, importOptions)
    ;(importOptions.stage = '上传图片'), (runtime.importPlanButton.textContent = '上传中…')
    const uploadResponse = await withRequestTimeout(120000, (abortSignal) =>
      runtime.fetchStudioApi('/assets/user', {
        method: 'POST',
        body: preparedBackground.file,
        signal: abortSignal,
        headers: {
          'Content-Type': preparedBackground.file.type,
          'X-File-Name': encodeURIComponent(preparedBackground.file.name),
        },
      }),
    )
    ;(importOptions.stage = '加载底图'),
      (importOptions.uploadSize = uploadResponse.width + ' × ' + uploadResponse.height),
      (runtime.importPlanButton.textContent = '加载中…')
    const importedImage = await loadImportedImage(uploadResponse.url),
      importedWidth = importedImage.naturalWidth || uploadResponse.width,
      importedHeight = importedImage.naturalHeight || uploadResponse.height
    if (runtime.getActiveFloor() !== activeFloor || runtime.appCtx.studioState.background !== background) {
      runtime.showToast('当前户型已切换或底图已改变，请重新导入。', 'warning')
      return
    }
    runtime.deselectAll(),
      (runtime.appCtx.studioState.background = {
        assetId: uploadResponse.assetId,
        url: uploadResponse.url,
        name: uploadResponse.name,
        width: importedWidth,
        height: importedHeight,
      })
    const importedFloor = runtime.getActiveFloor()
    importedFloor &&
      !importedFloor.originInitialized &&
      ((importedFloor.originX = importedWidth / 2),
      (importedFloor.originY = importedHeight / 2),
      (importedFloor.originInitialized = true)),
      (runtime.appCtx.studioState.settings.backgroundVisible = true),
      ++runtime.appCtx.backgroundLoadRequestId,
      (runtime.appCtx.backgroundImageSource = importedImage),
      runtime.resetView(),
      runtime.refreshScopeItems(),
      runtime.markDocumentDirty(),
      runtime.selectStudioTool('scale')
    const adjustmentNote = preparedBackground.adjustments.join('，')
    runtime.showToast(
      (adjustmentNote ? adjustmentNote + '。' : '') + '底图已导入，请在图上画一条已知长度的参考线。',
      adjustmentNote ? 'warning' : '',
    )
  } catch (importError: any) {
    const failure = backgroundFailure(importError, importOptions)
    ;(runtime.selectElement('#background-import-message').textContent = failure.message),
      (runtime.selectElement('#background-import-details').value = failure.details),
      (backgroundImportErrorElement.hidden = false),
      runtime.showToast(failure.message, 'error')
  } finally {
    ;(runtime.importPlanButton.disabled = false), (runtime.importPlanButton.textContent = '导入')
  }
}

export function backgroundSettings(runtime: StudioAppRuntime): BackgroundViewSettings {
  const materialThemeRoles = materialThemeController().current() !== null
  const settings: BackgroundViewSettings =
    runtime.appCtx.sceneStyle === 'natural-wood'
      ? {
          ...defaultViewSettings,
          ...NATURAL_WOOD_STYLE,
        }
      : runtime.appCtx.sceneStyle === 'warm-wood'
        ? {
            ...defaultViewSettings,
            ...WARM_WOOD_STYLE,
          }
        : defaultViewSettings
  // 与上游 `Fn()` 同口径：有生效材质主题时才给程序化构建器打开角色槽位标注。
  return materialThemeRoles ? { ...settings, materialThemeRoles: true } : settings
}

export function refreshBackground(runtime: StudioAppRuntime) {
  const planTitleText = runtime.appCtx.studioState.items.some(
    (drawingItem) => isCourtyardDrawing(drawingItem) || drawingItem.type.startsWith('garden-'),
  )
    ? runtime.appCtx.studioState.walls.length
      ? '户型与庭院绘制'
      : '庭院绘制'
    : '户型图绘制'
  ;(runtime.projectNameElement.textContent = planTitleText),
    (document.title = planTitleText),
    runtime.syncSnapControls(),
    runtime.syncGlobalControls(),
    (runtime.toggleBackgroundButton.disabled = !runtime.appCtx.studioState.background),
    (runtime.toggleBackgroundButton.textContent = runtime.appCtx.studioState.settings.backgroundVisible
      ? '隐藏'
      : '显示'),
    (runtime.removePlanButton.disabled = !runtime.appCtx.studioState.background),
    syncControlValue(runtime.globalWallHeightInput, runtime.appCtx.studioState.settings.wallHeight.toFixed(2)),
    syncControlValue(runtime.globalWallThicknessInput, runtime.appCtx.studioState.settings.wallThickness.toFixed(2)),
    syncControlValue(runtime.globalWallOpacityInput, Math.round(runtime.appCtx.studioState.settings.wallOpacity * 100)),
    (runtime.toggleFloorEdgeButton.textContent =
      runtime.appCtx.studioState.settings.floorEdgeVisible === false ? '隐藏' : '显示'),
    runtime.toggleFloorEdgeButton.setAttribute(
      'aria-pressed',
      String(runtime.appCtx.studioState.settings.floorEdgeVisible !== false),
    ),
    (runtime.canvasEmptyElement.hidden = !!(
      runtime.appCtx.studioState.background ||
      runtime.appCtx.studioState.walls.length ||
      runtime.appCtx.studioState.items.length
    )),
    (runtime.sceneCountsElement.textContent =
      runtime.appCtx.studioState.walls.length +
      ' 墙 · ' +
      runtime.appCtx.studioState.windows.length +
      ' 窗 · ' +
      runtime.appCtx.studioState.doors.length +
      ' 门 · ' +
      runtime.appCtx.studioState.railings.length +
      ' 栏杆 · ' +
      runtime.appCtx.studioState.items.length +
      ' 物件'),
    runtime.syncLightGroupList(),
    runtime.applyPanelRatios(),
    runtime.applyDetailsRatio(),
    runtime.setCameraMode(runtime.getCameraMode()),
    runtime.setCameraView(runtime.getCameraView()),
    runtime.refreshPreviewSync(),
    runtime.refreshFloorControls(),
    runtime.refreshBaseLighting(),
    refreshStepChecklist(runtime.appCtx)
}
