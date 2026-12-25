import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { nextAnimationFrame } from '@/studio/shared/viewport-transition'
import { StudioAppRuntime } from '../app/runtime/contract'
import { decorateWarmFloor } from './studio-scene-style'
import { DEFAULT_BASE_LIGHTING, finite, isCourtyardDrawing, normalizeBaseLighting } from '../loaders/normalization'
import { SceneRebuildOptions } from '../app/app-types'
import { courtyardBoundaryPoints, sceneContentBounds, sceneModelOrigin } from '../plan/courtyard-geometry'
import { tagMaterialThemeSlot } from '../materials/material-theme-batches'
import { precompileShaderPrograms, scheduleIdleShaderPrecompileFill } from './shader-precompile'
import { scheduleNearbyModelUpgradesAfterReady } from '../app/persistence'

export function syncGlobalControls(runtime: StudioAppRuntime) {
  if (runtime.appCtx.studioProject) {
    runtime.floorListElement.replaceChildren()
    for (const floorRowRecord of runtime.appCtx.studioProject.floors) {
      const element = document.createElement('div')
      element.className =
        'floor-row' +
        (floorRowRecord.id === runtime.appCtx.activeFloorId ? ' active' : '') +
        (floorRowRecord.aligned ? '' : ' unaligned')
      element.dataset.floorId = floorRowRecord.id
      element.draggable = true
      element.setAttribute(
        'aria-label',
        floorRowRecord.name +
          '，' +
          (floorRowRecord.id === runtime.appCtx.activeFloorId ? '当前楼层，' : '') +
          '长按拖动排序，右键可复制、重命名或删除',
      )
      let isFloorDropAfter = false,
        longPressTimeoutId: any = null
      const cancelLongPress = () => {
        longPressTimeoutId && clearTimeout(longPressTimeoutId)
        longPressTimeoutId = null
        isFloorDropAfter = false
        element.classList.remove('drag-ready')
      }
      element.addEventListener('pointerdown', (pointerDownEvent) => {
        pointerDownEvent.button !== 0 ||
          (pointerDownEvent.target instanceof Element && pointerDownEvent.target.closest('button')) ||
          (cancelLongPress(),
          (longPressTimeoutId = setTimeout(() => {
            ;(longPressTimeoutId = null), (isFloorDropAfter = true), element.classList.add('drag-ready')
          }, 280)))
      })
      element.addEventListener('pointerup', cancelLongPress)
      element.addEventListener('pointercancel', cancelLongPress)
      element.addEventListener('dragstart', (dragStartEvent) => {
        if (!isFloorDropAfter) {
          dragStartEvent.preventDefault(), cancelLongPress()
          return
        }
        ;(runtime.appCtx.movingFloorId = floorRowRecord.id),
          element.classList.remove('drag-ready'),
          element.classList.add('dragging'),
          (dragStartEvent.dataTransfer!.effectAllowed = 'move'),
          dragStartEvent.dataTransfer!.setData('application/x-homeos-floor', floorRowRecord.id)
      })
      element.addEventListener('dragend', () => {
        ;(runtime.appCtx.movingFloorId = ''),
          element.classList.remove('dragging'),
          cancelLongPress(),
          runtime.clearDropIndicator()
      })
      element.addEventListener('dragover', (dragOverEvent) => {
        if (!runtime.appCtx.movingFloorId || runtime.appCtx.movingFloorId === floorRowRecord.id) return
        dragOverEvent.preventDefault(), runtime.clearDropIndicator()
        const isDropAfterPointer =
          dragOverEvent.clientY >= element.getBoundingClientRect().top + element.getBoundingClientRect().height / 2
        ;(element.dataset.dropPosition = isDropAfterPointer ? 'after' : 'before'),
          element.classList.add(isDropAfterPointer ? 'drop-after' : 'drop-before'),
          dragOverEvent.dataTransfer && (dragOverEvent.dataTransfer.dropEffect = 'move')
      })
      element.addEventListener('drop', (dropEvent) => {
        if (!runtime.appCtx.movingFloorId || runtime.appCtx.movingFloorId === floorRowRecord.id) return
        dropEvent.preventDefault()
        const movingFloorId = runtime.appCtx.movingFloorId,
          isDropPositionAfter = element.dataset.dropPosition === 'after'
        ;(runtime.appCtx.movingFloorId = ''),
          runtime.clearDropIndicator(),
          runtime.moveFloorRow(movingFloorId, floorRowRecord.id, isDropPositionAfter)
      })
      const floorSwitchButton = document.createElement('button')
      floorSwitchButton.type = 'button'
      floorSwitchButton.textContent = floorRowRecord.id === runtime.appCtx.activeFloorId ? '●' : '○'
      floorSwitchButton.title = '切换到' + floorRowRecord.name
      floorSwitchButton.addEventListener('click', (switchClickEvent) => {
        switchClickEvent.stopPropagation(),
          runtime.selectFloor(floorRowRecord.id, {
            persist: true,
          })
      })
      const floorNameLabel = document.createElement('span')
      floorNameLabel.textContent = floorRowRecord.name
      floorNameLabel.title = '长按后拖动可调整楼层顺序，右键可复制、重命名或删除楼层'
      const floorStatusNote = document.createElement('small'),
        floorRowIndex = runtime.appCtx.studioProject.floors.findIndex(
          (floorIndexEntry: any) => floorIndexEntry.id === floorRowRecord.id,
        )
      floorStatusNote.textContent = floorRowIndex === 0 ? '基准' : floorRowRecord.aligned ? '已对齐' : '待对齐'
      element.addEventListener('click', () => {
        runtime.selectFloor(floorRowRecord.id, {
          persist: true,
        })
      })
      element.addEventListener('contextmenu', (rowActionMenuEvent) => {
        rowActionMenuEvent.preventDefault(), runtime.showFloorActionMenu(floorRowRecord, rowActionMenuEvent)
      })
      element.append(floorSwitchButton, floorNameLabel, floorStatusNote)
      runtime.floorListElement.append(element)
    }
    runtime.renderFloorList()
  }
}

export function requestSceneRebuild(runtime: StudioAppRuntime, rebuildOptions: SceneRebuildOptions = {}) {
  if (typeof runtime.appCtx.isSceneStillLoading < 'u' && runtime.appCtx.isSceneStillLoading) {
    runtime.assetLoaderState.revision++
    return
  }
  const isForcedRebuild = rebuildOptions.force === true,
    isExternalOnlyRebuild = rebuildOptions.externalModelsOnly === true,
    scope =
      typeof rebuildOptions.scope === 'string' && ['items', 'lights', 'architecture'].includes(rebuildOptions.scope)
        ? rebuildOptions.scope
        : 'all'
  if (!runtime.getPreviewSyncMode() && !isForcedRebuild) {
    rebuildOptions.transient !== true && (runtime.appCtx.isSceneDirty = true)
    runtime.refreshPreviewSync()
    return
  }
  isForcedRebuild
    ? ((runtime.appCtx.isMaterialPrecompilePending = true),
      isExternalOnlyRebuild || (runtime.dirtyFloorIdSet.add('all'), (runtime.appCtx.hasAllFloorsSelected = true)))
    : (runtime.dirtyFloorIdSet.add(scope), scope === 'all' && (runtime.appCtx.hasAllFloorsSelected = true))
  isExternalOnlyRebuild && (runtime.appCtx.isRuntimeWarmupDone = true)
  rebuildOptions.precompile === true && (runtime.appCtx.isRendererLost = true)
  rebuildOptions.preserveLightCache !== true && (runtime.appCtx.isLightCachePreserved = true)
  !runtime.appCtx.isPrecompileBlocked &&
    ((runtime.appCtx.isPrecompileBlocked = true),
    requestAnimationFrame(() => {
      if (
        ((runtime.appCtx.isPrecompileBlocked = false),
        runtime.appCtx.isWindowHidden && !runtime.appCtx.isMaterialPrecompilePending)
      )
        return
      const previewSyncMode = runtime.getPreviewSyncMode() || runtime.appCtx.isMaterialPrecompilePending
      if (((runtime.appCtx.isMaterialPrecompilePending = false), !previewSyncMode)) {
        ;(runtime.appCtx.isSceneDirty = true), runtime.refreshPreviewSync()
        return
      }
      const rebuildScopeSet = new Set(runtime.dirtyFloorIdSet)
      runtime.dirtyFloorIdSet.clear()
      const hasAllFloorsSelected = runtime.appCtx.hasAllFloorsSelected || rebuildScopeSet.has('all')
      runtime.appCtx.hasAllFloorsSelected = false
      const shouldPreserveLightCacheOnRebuild = !runtime.appCtx.isLightCachePreserved
      runtime.appCtx.isLightCachePreserved = false
      const isWarmupDone = typeof runtime.appCtx.isRuntimeWarmupDone < 'u' && runtime.appCtx.isRuntimeWarmupDone
      typeof runtime.appCtx.isRuntimeWarmupDone < 'u' && (runtime.appCtx.isRuntimeWarmupDone = false),
        typeof runtime.stageLoadTiming == 'function' && runtime.stageLoadTiming('rebuild-start'),
        isWarmupDone &&
        !hasAllFloorsSelected &&
        !rebuildScopeSet.has('architecture') &&
        !rebuildScopeSet.has('lights') &&
        runtime.appCtx.sceneRootNode?.children?.length
          ? (runtime.getPreviewFloorMode() === 'all'
              ? runtime.buildLayerForFloor('items', {
                  preserveLightCache: false,
                })
              : (runtime.buildFloorAtIndex(new Set(['items']), {
                  preserveLightCache: false,
                }),
                true)) ||
            runtime.rebuildFloorLayers({
              preserveLightCache: shouldPreserveLightCacheOnRebuild,
            })
          : hasAllFloorsSelected || !runtime.appCtx.studioState.walls.length
            ? runtime.rebuildFloorLayers({
                preserveLightCache: shouldPreserveLightCacheOnRebuild,
              })
            : runtime.buildFloorAtIndex(rebuildScopeSet, {
                preserveLightCache: shouldPreserveLightCacheOnRebuild,
                allowTransforms: !isWarmupDone && rebuildScopeSet.size === 1 && rebuildScopeSet.has('items'),
              }),
        typeof runtime.stageLoadTiming == 'function' && runtime.stageLoadTiming('rebuild-end')
      const rendererLost = runtime.appCtx.isRendererLost
      ;(runtime.appCtx.isRendererLost = false),
        runtime.updateExternalModelDataset(),
        (rendererLost || runtime.collectSharedMaterials().length) && runtime.scheduleExternalPrecompile(),
        (runtime.appCtx.isSceneDirty = false),
        runtime.refreshPreviewSync(),
        runtime.appCtx.threeRenderer &&
          runtime.appCtx.threeScene &&
          runtime.appCtx.threeCamera &&
          !runtime.appCtx.isWindowHidden &&
          void warmVisibleSceneShaders(runtime)
    }))
}

export function getSceneContentBounds(runtime: StudioAppRuntime) {
  return sceneContentBounds(runtime.appCtx.studioState)
}

export function computeCourtyardBounds(runtime: StudioAppRuntime, { physicalStack: isPhysicalStack = false } = {}) {
  if (!runtime.appCtx.studioProject?.floors?.length) return null
  const isAllFloors = runtime.getPreviewFloorMode() === 'all',
    candidateFloors = isAllFloors
      ? [...runtime.appCtx.studioProject.floors].sort((floorA, floorB) => floorA.elevation - floorB.elevation)
      : runtime.appCtx.studioProject.floors.filter(
          (isPhysicalStackFloorMatch: any) => isPhysicalStackFloorMatch.id === runtime.appCtx.activeFloorId,
        )
  if (
    !candidateFloors.some((isPhysicalStackFloorCandidate: any) =>
      isPhysicalStackFloorCandidate.scene.items.some(isCourtyardDrawing),
    )
  )
    return null
  const courtyardBoundsBox = new THREE.Box3(),
    floorGapMeters = runtime.appCtx.pendingRuntimeSettings
      ? finite(runtime.appCtx.studioProject.exportFloorGap, 3)
      : finite(runtime.appCtx.studioProject.previewFloorGap, 3)
  return (
    candidateFloors.forEach((isPhysicalStackFloorEntry: any, isPhysicalStackFloorIndex: any) => {
      const isPhysicalStackPixelsPerMeter = isPhysicalStackFloorEntry.scene.calibration?.pixelsPerMeter || 100,
        isPhysicalStackFloorModelOrigin = sceneModelOrigin(isPhysicalStackFloorEntry.scene, isPhysicalStackFloorEntry),
        floorElevationOffset = isAllFloors
          ? isPhysicalStack
            ? isPhysicalStackFloorEntry.elevation - candidateFloors[0].elevation
            : isPhysicalStackFloorIndex * floorGapMeters
          : 0,
        maxCourtyardHeight = Math.max(
          0,
          ...isPhysicalStackFloorEntry.scene.walls.map((isPhysicalStackWallEntry: any) =>
            finite(isPhysicalStackWallEntry.height, isPhysicalStackFloorEntry.scene.settings?.wallHeight || 2.8),
          ),
          ...isPhysicalStackFloorEntry.scene.items
            .filter(isCourtyardDrawing)
            .map(
              (courtyardLevelDrawing: any) =>
                finite(courtyardLevelDrawing.elevation, 0) + finite(courtyardLevelDrawing.height, 0),
            ),
        )
      for (const courtyardBoundaryPoint of courtyardBoundaryPoints(
        isPhysicalStackFloorEntry.scene,
        isPhysicalStackPixelsPerMeter,
      )) {
        const courtyardWorldPoint = isAllFloors
          ? runtime.planToWorldPoint(isPhysicalStackFloorEntry, courtyardBoundaryPoint)
          : {
              x: (courtyardBoundaryPoint.x - isPhysicalStackFloorModelOrigin.x) / isPhysicalStackPixelsPerMeter,
              z: (courtyardBoundaryPoint.y - isPhysicalStackFloorModelOrigin.y) / isPhysicalStackPixelsPerMeter,
            }
        courtyardBoundsBox.expandByPoint(
          new THREE.Vector3(courtyardWorldPoint.x, floorElevationOffset, courtyardWorldPoint.z),
        )
        courtyardBoundsBox.expandByPoint(
          new THREE.Vector3(courtyardWorldPoint.x, floorElevationOffset + maxCourtyardHeight, courtyardWorldPoint.z),
        )
      }
    }),
    courtyardBoundsBox.isEmpty() ? null : courtyardBoundsBox
  )
}

export function createFloorMaterial(runtime: StudioAppRuntime, slot: 'floorWood' | 'wallTop' = 'floorWood') {
  const backgroundSettingsSnapshot = runtime.backgroundSettings(),
    floorMaterial = new THREE.MeshStandardMaterial({
      color: backgroundSettingsSnapshot.floor,
      roughness: 0.96,
      metalness: 0,
      emissive: backgroundSettingsSnapshot.floor,
      emissiveIntensity: 0.025,
    })
  // 材质主题：整块楼板同时对应「室内木地板 / 瓷砖石材」两个槽。
  // 没有手工分区的户型只有这一块整板，而文档里并不存在「整层铺面类型」这个字段，
  // 所以按「主槽 floorWood + 备选 floorTile」标记，由主题里实际改过的那个槽决定
  // （见 `material-theme-batches` 的备选槽选择）。只标 floorWood 会让选瓷砖地面完全没反应。
  tagMaterialThemeSlot(floorMaterial, slot)
  slot === 'floorWood' && (floorMaterial.userData.hbMaterialSlotAlternatives = ['floorTile'])
  return (decorateWarmFloor(floorMaterial, backgroundSettingsSnapshot), floorMaterial)
}

/**
 * Q01/Q03：场景就绪后的着色器 idle fill + 近场 lite→full 调度。
 *
 * 从 `waitForSceneReady` 拆出，压 `scene-layers-and-floor-build` 行数。
 */

type WarmupRuntime = Parameters<typeof scheduleNearbyModelUpgradesAfterReady>[0]['runtime']

/** 首屏可见预热的时间上限：不卡死异常驱动，但给足逐批链接的完成窗口，避免剩余 program 退回首帧一次性按需编译。 */
const sceneVisibleWarmupBudgetMs = 6000
const visibleSceneWarmupGenerations = new WeakMap<object, number>()

/**
 * 首屏 / 场景重建后的可见优先预热（带渲染闸门）：
 * 逐批提交并在批间等待 program 链接，主渲染在预热完成前主动让出，
 * 避免首次 `renderer.render` 把整场景着色器一次性压进 GPU 进程。
 */
export function warmVisibleSceneShaders(runtime: StudioAppRuntime) {
  const renderer = runtime.appCtx.threeRenderer,
    scene = runtime.appCtx.threeScene,
    camera = runtime.appCtx.threeCamera
  if (!renderer || !scene || !camera) return Promise.resolve(false)
  const generation = (visibleSceneWarmupGenerations.get(runtime) ?? 0) + 1
  visibleSceneWarmupGenerations.set(runtime, generation)
  const isWarmupCurrent = () =>
    visibleSceneWarmupGenerations.get(runtime) === generation &&
    !runtime.appCtx.isDisposed &&
    !runtime.assetLoaderState.disposed
  return precompileShaderPrograms(renderer, scene, camera, isWarmupCurrent, {
    visibleOnly: true,
    gateRender: true,
    pollInterval: 16,
    budgetMs: sceneVisibleWarmupBudgetMs,
  }).catch(() => false)
}

/** 可见优先预编译 → idle fill → 近场模型升级。 */
async function completeSceneReadyWarmup(params: {
  runtime: WarmupRuntime
  floors: Parameters<typeof precompileShaderPrograms>[0]
  scene: Parameters<typeof precompileShaderPrograms>[1]
  camera: Parameters<typeof precompileShaderPrograms>[2]
  sceneRoot: unknown
  isSceneStable: () => boolean
}): Promise<void> {
  const { runtime, floors, scene, camera, sceneRoot, isSceneStable } = params
  try {
    // Q01：可见优先 → 尽快让出首帧；非可见 program 交给 idle fill。
    await precompileShaderPrograms(floors, scene, camera, isSceneStable, {
      visibleOnly: true,
      gateRender: true,
      pollInterval: 16,
      budgetMs: sceneVisibleWarmupBudgetMs,
    })
  } catch {
    /* 着色器预编译是预热优化：失败时退回按需编译，不影响渲染正确性 */
  }
  scheduleIdleShaderPrecompileFill(floors, scene, camera, isSceneStable)
  // Q03：首帧后闲时对近场 lite→full（聚焦类型若有则优先）
  scheduleNearbyModelUpgradesAfterReady({
    runtime,
    isSceneStable,
    camera,
    sceneRoot,
  })
}

export async function waitForSceneRevision(runtime: StudioAppRuntime) {
  const sceneAtStart = runtime.appCtx.studioProject,
    rootAtStart = runtime.appCtx.sceneRootNode,
    isSceneRevisionCurrent = () =>
      !runtime.assetLoaderState.disposed &&
      sceneAtStart === runtime.appCtx.studioProject &&
      rootAtStart === runtime.appCtx.sceneRootNode
  for (; isSceneRevisionCurrent(); ) {
    const revision = runtime.assetLoaderState.revision,
      floorsBuildTask = runtime.buildFloorsAsync()
    try {
      let shouldWaitForScene = false
      for (; isSceneRevisionCurrent() && revision === runtime.assetLoaderState.revision; ) {
        if (floorsBuildTask.next().done) {
          shouldWaitForScene = true
          break
        }
        // 用带超时兜底的等帧：页签不可见时 rAF 不触发，否则首屏构建循环会停在这里，presented 永远发不出去（宿主 45s 后误报慢加载）。
        await nextAnimationFrame()
      }
      if (shouldWaitForScene) {
        runtime.appCtx.isSceneStillLoading = false
        runtime.updateExternalModelDataset()
        runtime.scheduleExternalPrecompile()
        runtime.appCtx.isSceneDirty = false
        runtime.refreshPreviewSync()
        // 首屏先逐批完成可见着色器预热（渲染帧让出），再交给 whenPresented 做首次整帧渲染。
        await warmVisibleSceneShaders(runtime)
        return true
      }
    } finally {
      floorsBuildTask.return()
    }
  }
  return false
}

export async function waitForSceneReady(runtime: StudioAppRuntime, sceneWaitTimeout: any = null) {
  if (!runtime.isEmbedStageMode || !runtime.appCtx.regionLightController || !runtime.appCtx.threeRenderer) return
  const sceneSnapshotRef = runtime.appCtx.sceneRootNode,
    floorsSnapshotRef = runtime.appCtx.threeRenderer,
    threeScene = runtime.appCtx.threeScene,
    cameraSnapshotRef = runtime.appCtx.threeCamera,
    sceneRevision = runtime.appCtx.sceneRevisionCount,
    isSceneStable = () =>
      !runtime.assetLoaderState.disposed &&
      !runtime.appCtx.isDisposed &&
      !document.hidden &&
      runtime.appCtx.isHighDetailQuality &&
      runtime.appCtx.sceneRootNode === sceneSnapshotRef &&
      runtime.appCtx.threeRenderer === floorsSnapshotRef &&
      runtime.appCtx.threeScene === threeScene &&
      runtime.appCtx.threeCamera === cameraSnapshotRef &&
      runtime.appCtx.sceneRevisionCount === sceneRevision
  threeScene.updateMatrixWorld(true)
  runtime.appCtx.regionLightController.sync(cameraSnapshotRef)
  sceneWaitTimeout?.preparePresentationMaterials?.(
    sceneSnapshotRef,
    sceneRevision + ':' + runtime.appCtx.curtainFrameKey,
  )
  await completeSceneReadyWarmup({
    runtime,
    floors: floorsSnapshotRef,
    scene: threeScene,
    camera: cameraSnapshotRef,
    sceneRoot: sceneSnapshotRef,
    isSceneStable,
  })
}

export function postBridgeState(runtime: StudioAppRuntime, bridgeStateName = 'ready', bridgeMessage = '') {
  !runtime.isAutoDiagramEmbed ||
    !runtime.autoDiagramComponentId ||
    window.parent === window ||
    !runtime.appCtx.studioProject ||
    window.parent.postMessage(
      {
        type: 'homeos-floorplan-auto-diagram-base-lighting-state',
        componentId: runtime.autoDiagramComponentId,
        status: bridgeStateName,
        // 失败原因由父页面直接显示在面板状态行（`data.message`）。
        ...(bridgeMessage ? { message: bridgeMessage } : {}),
        lighting: normalizeBaseLighting(runtime.appCtx.baseLightingSettings),
        savedLighting: normalizeBaseLighting(runtime.appCtx.studioProject.baseLighting),
        defaults: normalizeBaseLighting(DEFAULT_BASE_LIGHTING),
      },
      window.location.origin,
    )
}

export function postBridgeFloors(runtime: StudioAppRuntime) {
  !runtime.isAutoDiagramEmbed ||
    !runtime.autoDiagramComponentId ||
    window.parent === window ||
    !runtime.appCtx.studioProject ||
    window.parent.postMessage(
      {
        type: 'homeos-floorplan-auto-diagram-floor-state',
        componentId: runtime.autoDiagramComponentId,
        floors: runtime.appCtx.studioProject.floors.map((bridgeFloorEntry: any) => ({
          id: bridgeFloorEntry.id,
          name: bridgeFloorEntry.name,
        })),
        floorSelection:
          runtime.getPreviewFloorMode() === 'all'
            ? 'all'
            : runtime.getActiveFloor()?.id || runtime.appCtx.activeFloorId,
      },
      window.location.origin,
    )
}
