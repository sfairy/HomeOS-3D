import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { beginViewportTransition, createPlanCrossfade } from '@/studio/shared/viewport-transition'
import { sceneFloorStructureForRuntime } from './scene-floor-structure'
import { StudioAppRuntime } from '../app/runtime/contract'
import { finite } from '../loaders/normalization'
import { sceneModelOrigin } from '../plan/courtyard-geometry'
import { createFloorRecord } from './payload/document-payload'
import { trialPlacements } from '../plan/levels-trial'
import { createFloorCopy, reorderFloors } from '../plan/floor-actions'
import { generateId } from '../editor/naming'
import { confirmFloorDeletion } from '../editor/dialogs'
import { prepareFloorRoots } from './floor/transition'

export function getPreviewFloorMode(runtime: StudioAppRuntime) {
  return runtime.appCtx.studioProject?.previewFloorMode === 'all' && runtime.appCtx.studioProject.floors.length > 1
    ? 'all'
    : 'active'
}

export function updateFloorPreviewButtons(runtime: StudioAppRuntime) {
  const previewFloorMode = runtime.getPreviewFloorMode(),
    shouldEnableFloorPreview = (runtime.appCtx.studioProject?.floors.length || 0) > 1
  for (const floorPreviewButton of runtime.previewFloorControls) {
    const isActiveFloorPreviewButton = floorPreviewButton.dataset.previewFloor === previewFloorMode
    floorPreviewButton.classList.toggle('active', isActiveFloorPreviewButton)
    floorPreviewButton.setAttribute('aria-pressed', String(isActiveFloorPreviewButton))
    floorPreviewButton.disabled = floorPreviewButton.dataset.previewFloor === 'all' && !shouldEnableFloorPreview
  }
}

export function setPreviewFloor(
  runtime: StudioAppRuntime,
  previewFloorId: any,
  { persist: shouldPersistPreview = true } = {},
) {
  const transitionEnd = beginViewportTransition(
    runtime.selectElement?.('#preview-3d') as HTMLElement | null,
    previewFloorId === 'all' ? '正在切换到全楼叠层预览…' : '正在切换楼层预览…',
    { minVisibleMs: 260 },
  )
  runtime.appCtx.studioProject &&
    ((runtime.appCtx.studioProject.previewFloorMode =
      previewFloorId === 'all' && runtime.appCtx.studioProject.floors.length > 1 ? 'all' : 'active'),
    runtime.updateFloorPreviewButtons(),
    runtime.refreshFloorControls(),
    runtime.setCameraMode(runtime.getCameraMode(), {
      preserveView: false,
    }),
    Promise.allSettled(runtime.preloadDefaultModels()),
    runtime.rebuildFloorLayers(),
    runtime.updateCameraView(),
    // 切层 / 切「全楼」后刷新工作区提示（「全楼视图仅编辑当前楼层」）。
    runtime.refreshWorkspaceView?.(),
    shouldPersistPreview && runtime.markDocumentDirty())
  transitionEnd()
}

export function rebuildFloorLayers(runtime: StudioAppRuntime, floorRebuildOptions: Record<string, any> = {}) {
  if (runtime.appCtx.isSceneStillLoading) {
    runtime.assetLoaderState.revision++
    return
  }
  const canChunkFloorRoots =
    runtime.getPreviewFloorMode() === 'all' &&
    !runtime.appCtx.isExporting &&
    !floorRebuildOptions.sync &&
    typeof window !== 'undefined' &&
    typeof MessageChannel !== 'undefined'
  if (canChunkFloorRoots) {
    const previousPreparation = floorRootPreparations.get(runtime)
    previousPreparation?.abort.abort()
    const token = Symbol('floor-root-preparation')
    const abort = new AbortController()
    floorRootPreparations.set(runtime, { abort, token })
    prepareFloorRootsForRuntime(runtime, token, abort.signal, floorRebuildOptions).catch((error: any) => {
      floorRootPreparations.get(runtime)?.token === token && floorRootPreparations.delete(runtime)
      runtime.showToast?.('场景生成失败：' + (error?.message || error), 'error')
    })
    return
  }
  floorRootPreparations.get(runtime)?.abort.abort()
  floorRootPreparations.delete(runtime)
  // 预览重建期间先不销毁旧材质/几何，交给交接队列在渲染帧结束后统一回收。
  const rebuildFloors = () => {
    for (const _floorLayerEntry of runtime.buildFloorsAsync(floorRebuildOptions));
  }
  runtime.previewResources
    ? runtime.previewResources.run(
        rebuildFloors,
        !runtime.isEmbeddedStage && !runtime.appCtx.isRenderSuppressed && !document.hidden,
      )
    : rebuildFloors()
}

const floorRootPreparations = new WeakMap<StudioAppRuntime, { abort: AbortController; token: symbol }>()

async function prepareFloorRootsForRuntime(
  runtime: StudioAppRuntime,
  token: symbol,
  signal: AbortSignal,
  { preserveLightCache: preserveLightCacheSnapshot = false } = {},
): Promise<void> {
  const rootForFloors = runtime.appCtx.sceneRootNode
  if (!rootForFloors) return
  const viewModelForFloors = runtime.appCtx.studioState,
    activeFloorId = runtime.appCtx.activeFloorId,
    sceneOrigin = runtime.appCtx.sceneModelOrigin,
    floorsByElevation = [...runtime.appCtx.studioProject.floors].sort(
      (firstFloor, secondFloor) => firstFloor.elevation - secondFloor.elevation,
    ),
    floorGap = runtime.appCtx.pendingRuntimeSettings
      ? finite(runtime.appCtx.studioProject.exportFloorGap, 3)
      : finite(runtime.appCtx.studioProject.previewFloorGap, 3)
  runtime.stageLoadTiming('model-build')
  runtime.refreshBaseLighting()
  runtime.disposeFloorScene()
  runtime.refreshSceneRender({
    shadows: true,
    scene: true,
    preserveLightCache: preserveLightCacheSnapshot,
  })
  const isStillCurrent = () =>
    floorRootPreparations.get(runtime)?.token === token &&
    !signal.aborted &&
    runtime.appCtx.sceneRootNode === rootForFloors &&
    runtime.getPreviewFloorMode() === 'all' &&
    !runtime.appCtx.isExporting
  const result = await prepareFloorRoots({
    signal,
    current: isStillCurrent,
    missing: () => floorsByElevation.map((floorRecord) => floorRecord.id),
    create: (floorId: string) => {
      const floorRecord = floorsByElevation.find((candidate) => candidate.id === floorId)
      const floorGroupContainer = new THREE.Group()
      floorGroupContainer.name = 'floor-' + floorId
      floorGroupContainer.userData.floorId = floorId
      floorGroupContainer.userData.floorUnderfloorHeating = floorRecord?.underfloorHeating === true
      return {
        id: floorId,
        floorRecord,
        node: floorGroupContainer,
        built: false,
      }
    },
    steps: (record: any, stepIsCurrent: () => boolean) =>
      (function* (floorBuildRecord: any) {
        const floorRecord = floorBuildRecord.floorRecord,
          floorGroupContainer = floorBuildRecord.node
        try {
          runtime.appCtx.sceneRootNode = floorGroupContainer
          runtime.appCtx.studioState = floorRecord.scene
          runtime.appCtx.activeFloorId = floorRecord.id
          runtime.appCtx.sceneModelOrigin = {
            x: finite(floorRecord.originX, 0),
            y: finite(floorRecord.originY, 0),
          }
          runtime.buildStudioScene({
            preserveLightCache: preserveLightCacheSnapshot,
          })
          floorBuildRecord.built = true
        } catch (floorBuildError: any) {
          runtime.disposeObjectTree(floorGroupContainer)
          throw floorBuildError
        } finally {
          runtime.appCtx.sceneRootNode = rootForFloors
          runtime.appCtx.studioState = viewModelForFloors
          runtime.appCtx.activeFloorId = activeFloorId
          runtime.appCtx.sceneModelOrigin = sceneOrigin
        }
        yield
        stepIsCurrent()
      })(record),
    ready: (record: any) => record.built === true,
    release: (record: any) => {
      if (!record?.node?.parent) runtime.disposeObjectTree(record.node)
    },
    publish: (records: Map<string, any>) => {
      if (!isStillCurrent()) return
      for (const [floorSortIndex, floorRecord] of floorsByElevation.entries()) {
        const floorBuildRecord = records.get(floorRecord.id)
        if (!floorBuildRecord) continue
        const floorGroupContainer = floorBuildRecord.node
        if (floorSortIndex > 0) {
          for (const preserveLightCacheSnapshotFloorChildObject of [...floorGroupContainer.children])
            if (['background', 'grid'].includes(preserveLightCacheSnapshotFloorChildObject.userData?.exportRole)) {
              if (runtime.isEmbeddedStage) {
                preserveLightCacheSnapshotFloorChildObject.userData.floorBackgroundHidden = true
                preserveLightCacheSnapshotFloorChildObject.visible = false
                continue
              }
              floorGroupContainer.remove(preserveLightCacheSnapshotFloorChildObject)
              runtime.disposeObjectTree(preserveLightCacheSnapshotFloorChildObject)
            }
        }
        floorGroupContainer.position.set(
          finite(floorRecord.offsetX, 0),
          floorSortIndex * floorGap,
          finite(floorRecord.offsetZ, 0),
        )
        floorGroupContainer.rotation.y = -THREE.MathUtils.degToRad(finite(floorRecord.rotation, 0))
        rootForFloors.add(floorGroupContainer)
      }
      runtime.appCtx.sceneRootNode = rootForFloors
      runtime.appCtx.studioState = viewModelForFloors
      runtime.appCtx.activeFloorId = activeFloorId
      runtime.appCtx.sceneModelOrigin = sceneOrigin
      runtime.setupSceneShadows(rootForFloors, {
        rebuildAtlas: !preserveLightCacheSnapshot,
      })
      runtime.computeSceneExtent()
      runtime.refreshSceneRender({
        shadows: true,
        scene: true,
        preserveLightCache: preserveLightCacheSnapshot,
      })
    },
  })
  const wasStillCurrent = floorRootPreparations.get(runtime)?.token === token
  if (wasStillCurrent) floorRootPreparations.delete(runtime)
  if (result && wasStillCurrent && !result.commit()) {
    runtime.showToast?.('场景已变化，已取消过期的楼层生成。', 'warning')
  }
}

export function* buildFloorsAsync(
  runtime: StudioAppRuntime,
  { preserveLightCache: preserveLightCacheSnapshot = false } = {},
): Generator<any, void, unknown> {
  if (!runtime.appCtx.sceneRootNode) return
  if ((runtime.stageLoadTiming('model-build'), runtime.getPreviewFloorMode() !== 'all')) {
    runtime.buildStudioScene({
      preserveLightCache: preserveLightCacheSnapshot,
    })
    runtime.computeSceneExtent()
    return
  }
  const rootForFloors = runtime.appCtx.sceneRootNode,
    viewModelForFloors = runtime.appCtx.studioState,
    activeFloorId = runtime.appCtx.activeFloorId,
    sceneOrigin = runtime.appCtx.sceneModelOrigin
  runtime.refreshBaseLighting()
  runtime.disposeFloorScene()
  runtime.refreshSceneRender({
    shadows: true,
    scene: true,
    preserveLightCache: preserveLightCacheSnapshot,
  })
  const floorsByElevation = [...runtime.appCtx.studioProject.floors].sort(
      (firstFloor, secondFloor) => firstFloor.elevation - secondFloor.elevation,
    ),
    floorGap = runtime.appCtx.pendingRuntimeSettings
      ? finite(runtime.appCtx.studioProject.exportFloorGap, 3)
      : finite(runtime.appCtx.studioProject.previewFloorGap, 3)
  for (const [floorSortIndex, preserveLightCacheSnapshotFloorRecord] of floorsByElevation.entries()) {
    const floorGroupContainer = new THREE.Group()
    floorGroupContainer.name = 'floor-' + preserveLightCacheSnapshotFloorRecord.id
    floorGroupContainer.userData.floorId = preserveLightCacheSnapshotFloorRecord.id
    floorGroupContainer.userData.floorUnderfloorHeating =
      preserveLightCacheSnapshotFloorRecord.underfloorHeating === true
    try {
      runtime.appCtx.sceneRootNode = floorGroupContainer
      runtime.appCtx.studioState = preserveLightCacheSnapshotFloorRecord.scene
      runtime.appCtx.activeFloorId = preserveLightCacheSnapshotFloorRecord.id
      runtime.appCtx.sceneModelOrigin = {
        x: finite(preserveLightCacheSnapshotFloorRecord.originX, 0),
        y: finite(preserveLightCacheSnapshotFloorRecord.originY, 0),
      }
      runtime.buildStudioScene({
        preserveLightCache: preserveLightCacheSnapshot,
      })
    } catch (floorBuildError: any) {
      throw (runtime.disposeObjectTree(floorGroupContainer), floorBuildError)
    } finally {
      runtime.appCtx.sceneRootNode = rootForFloors
      runtime.appCtx.studioState = viewModelForFloors
      runtime.appCtx.activeFloorId = activeFloorId
      runtime.appCtx.sceneModelOrigin = sceneOrigin
    }
    if (floorSortIndex > 0) {
      for (const preserveLightCacheSnapshotFloorChildObject of [...floorGroupContainer.children])
        if (['background', 'grid'].includes(preserveLightCacheSnapshotFloorChildObject.userData?.exportRole)) {
          if (runtime.isEmbeddedStage) {
            preserveLightCacheSnapshotFloorChildObject.userData.floorBackgroundHidden = true
            preserveLightCacheSnapshotFloorChildObject.visible = false
            continue
          }
          floorGroupContainer.remove(preserveLightCacheSnapshotFloorChildObject)
          runtime.disposeObjectTree(preserveLightCacheSnapshotFloorChildObject)
        }
    }
    floorGroupContainer.position.set(
      finite(preserveLightCacheSnapshotFloorRecord.offsetX, 0),
      floorSortIndex * floorGap,
      finite(preserveLightCacheSnapshotFloorRecord.offsetZ, 0),
    )
    floorGroupContainer.rotation.y = -THREE.MathUtils.degToRad(
      finite(preserveLightCacheSnapshotFloorRecord.rotation, 0),
    )
    rootForFloors.add(floorGroupContainer)
    floorSortIndex < floorsByElevation.length - 1 && (yield)
  }
  runtime.appCtx.sceneRootNode = rootForFloors
  runtime.appCtx.studioState = viewModelForFloors
  runtime.appCtx.activeFloorId = activeFloorId
  runtime.appCtx.sceneModelOrigin = sceneOrigin
  runtime.setupSceneShadows(runtime.appCtx.sceneRootNode, {
    rebuildAtlas: !preserveLightCacheSnapshot,
  })
  runtime.computeSceneExtent()
  runtime.refreshSceneRender({
    shadows: true,
    scene: true,
    preserveLightCache: preserveLightCacheSnapshot,
  })
}

export function syncFloorGroups(runtime: StudioAppRuntime, layerKeySet: any) {
  if (!layerKeySet.size || !runtime.appCtx.sceneRootNode) return
  if (runtime.getPreviewFloorMode() !== 'all') {
    layerKeySet.has(runtime.appCtx.activeFloorId) && runtime.rebuildFloorLayers()
    return
  }
  const rootForFloorSync = runtime.appCtx.sceneRootNode,
    viewModelForFloorSync = runtime.appCtx.studioState,
    activeFloorId = runtime.appCtx.activeFloorId,
    sceneOrigin = runtime.appCtx.sceneModelOrigin,
    floorsForSync = [...runtime.appCtx.studioProject.floors].sort(
      (firstSortFloor, secondSortFloor) => firstSortFloor.elevation - secondSortFloor.elevation,
    )
  if (
    floorsForSync.some(
      (syncFloor) =>
        !rootForFloorSync.children.some(
          (existingFloorChild: any) => existingFloorChild.userData?.floorId === syncFloor.id,
        ),
    )
  ) {
    runtime.rebuildFloorLayers()
    return
  }
  try {
    for (const [floorSyncIndex, syncFloorRecord] of floorsForSync.entries())
      if (
        layerKeySet.has(syncFloorRecord.id) &&
        ((runtime.appCtx.sceneRootNode = rootForFloorSync.children.find(
          (matchingFloorChild: any) => matchingFloorChild.userData?.floorId === syncFloorRecord.id,
        )),
        (runtime.appCtx.studioState = syncFloorRecord.scene),
        (runtime.appCtx.activeFloorId = syncFloorRecord.id),
        (runtime.appCtx.sceneModelOrigin = {
          x: finite(syncFloorRecord.originX, 0),
          y: finite(syncFloorRecord.originY, 0),
        }),
        runtime.appCtx.sceneRootNode.position.set(
          finite(syncFloorRecord.offsetX, 0),
          floorSyncIndex * runtime.appCtx.studioProject.previewFloorGap,
          finite(syncFloorRecord.offsetZ, 0),
        ),
        runtime.appCtx.sceneRootNode.rotation.set(0, -THREE.MathUtils.degToRad(finite(syncFloorRecord.rotation, 0)), 0),
        runtime.appCtx.sceneRootNode.scale.set(1, 1, 1),
        runtime.buildStudioScene(),
        floorSyncIndex > 0)
      ) {
        for (const staleFloorChild of [...runtime.appCtx.sceneRootNode.children])
          if (['background', 'grid'].includes(staleFloorChild.userData?.exportRole)) {
            if (runtime.isEmbeddedStage) {
              staleFloorChild.userData.floorBackgroundHidden = true
              staleFloorChild.visible = false
              continue
            }
            runtime.appCtx.sceneRootNode.remove(staleFloorChild)
            runtime.disposeObjectTree(staleFloorChild)
          }
      }
  } finally {
    runtime.appCtx.sceneRootNode = rootForFloorSync
    runtime.appCtx.studioState = viewModelForFloorSync
    runtime.appCtx.activeFloorId = activeFloorId
    runtime.appCtx.sceneModelOrigin = sceneOrigin
  }
  runtime.setupSceneShadows(rootForFloorSync)
  runtime.computeSceneExtent()
}

export function createFloorWorldMapper(runtime: StudioAppRuntime) {
  const floorMapperPpm = runtime.getPixelsPerMeter()
  if (!floorMapperPpm) return null
  const sceneOrigin =
      runtime.appCtx.sceneModelOrigin || sceneModelOrigin(runtime.appCtx.studioState, runtime.getActiveFloor()),
    floorMapperOriginX = sceneOrigin.x,
    floorMapperOriginY = sceneOrigin.y
  const floorMapper = {
      ppm: floorMapperPpm,
      // 3D 视口编辑要在地图像素与世界米之间来回换算，原点必须一起返回，
      // 否则调用方只能再推导一遍（两处推导迟早会漂移）。
      origin: { x: floorMapperOriginX, y: floorMapperOriginY },
      floorSurfaceY: -0.008,
      floorPolygons: runtime.cachedWallPolygons(floorMapperPpm),
      toWorld: (mapperPoint: any) => ({
        x: (mapperPoint.x - floorMapperOriginX) / floorMapperPpm,
        z: (mapperPoint.y - floorMapperOriginY) / floorMapperPpm,
      }),
    },
    floorRegions = runtime.getActiveFloor()?.floorRegions || [],
    floorStructure = sceneFloorStructureForRuntime(
      runtime.appCtx,
      floorMapperPpm,
      floorMapper.toWorld,
      floorRegions,
      floorMapper.floorPolygons,
    ),
    levels = floorStructure.levels,
    placements = levels
      ? trialPlacements(levels, runtime.appCtx.studioState.items, (placementItem: any) => {
          const placementWorldPoint = floorMapper.toWorld({
            x: Number(placementItem.x) || 0,
            y: Number(placementItem.y) || 0,
          })
          return { x: placementWorldPoint.x, z: placementWorldPoint.z }
        })
      : null
  return {
    ...floorMapper,
    floorRegions,
    floorStructure,
    levels,
    levelState: levels
      ? {
          levels,
          placements,
          toWorld: floorMapper.toWorld,
          origin: floorMapper.origin,
        }
      : undefined,
  }
}

export function buildFloorAtIndex(runtime: StudioAppRuntime, requestedLayerSet: any, sceneLayerOptions: any) {
  const floorBuildRoot = runtime.appCtx.sceneRootNode,
    sceneOrigin = runtime.appCtx.sceneModelOrigin
  if (runtime.getPreviewFloorMode() === 'all') {
    const floorRecordAtId = runtime.appCtx.studioProject.floors.find(
        (candidateFloor: any) => candidateFloor.id === runtime.appCtx.activeFloorId,
      ),
      floorGroupAtId = floorBuildRoot?.children.find(
        (floorGroupChild: any) => floorGroupChild.userData?.floorId === runtime.appCtx.activeFloorId,
      )
    if (!floorRecordAtId || !floorGroupAtId) {
      runtime.rebuildFloorLayers(sceneLayerOptions)
      return
    }
    runtime.appCtx.sceneRootNode = floorGroupAtId
    runtime.appCtx.sceneModelOrigin = {
      x: finite(floorRecordAtId.originX, 0),
      y: finite(floorRecordAtId.originY, 0),
    }
  }
  try {
    const floorBuildOptions = {
      ...sceneLayerOptions,
      shadowRoot: floorBuildRoot,
    }
    requestedLayerSet.has('architecture') && runtime.buildArchitectureLayer(floorBuildOptions)
    requestedLayerSet.has('items') && runtime.buildItemsLayer(floorBuildOptions)
    requestedLayerSet.has('lights') && runtime.buildLightsLayer(floorBuildOptions)
  } finally {
    runtime.appCtx.sceneRootNode = floorBuildRoot
    runtime.appCtx.sceneModelOrigin = sceneOrigin
  }
}

export function buildLayerForFloor(
  runtime: StudioAppRuntime,
  floorLayerKey: any,
  layerFloorOptions: Record<string, any> = {},
) {
  const layerFloorRoot = runtime.appCtx.sceneRootNode,
    viewModelForLayer = runtime.appCtx.studioState,
    activeFloorId = runtime.appCtx.activeFloorId,
    sceneOrigin = runtime.appCtx.sceneModelOrigin,
    floorsForLayers = [...(runtime.appCtx.studioProject?.floors || [])].sort(
      (firstLayerFloor, secondLayerFloor) => firstLayerFloor.elevation - secondLayerFloor.elevation,
    )
  if (!layerFloorRoot || !floorsForLayers.length) return false
  try {
    for (const layerFloorRecord of floorsForLayers) {
      const layerFloorGroup = layerFloorRoot.children.find(
        (layerFloorChild: any) => layerFloorChild.userData?.floorId === layerFloorRecord.id,
      )
      if (!layerFloorGroup) return false
      runtime.appCtx.sceneRootNode = layerFloorGroup
      runtime.appCtx.studioState = layerFloorRecord.scene
      runtime.appCtx.activeFloorId = layerFloorRecord.id
      runtime.appCtx.sceneModelOrigin = {
        x: finite(layerFloorRecord.originX, 0),
        y: finite(layerFloorRecord.originY, 0),
      }
      runtime.buildLayerGroup(floorLayerKey, {
        ...layerFloorOptions,
        shadowRoot: layerFloorRoot,
      })
    }
  } finally {
    runtime.appCtx.sceneRootNode = layerFloorRoot
    runtime.appCtx.studioState = viewModelForLayer
    runtime.appCtx.activeFloorId = activeFloorId
    runtime.appCtx.sceneModelOrigin = sceneOrigin
  }
  return (runtime.computeSceneExtent(), true)
}

export function uniqueFloorName(runtime: StudioAppRuntime, baseName: any, currentFloorId = '') {
  const set = new Set(
    (runtime.appCtx.studioProject?.floors || [])
      .filter((otherFloor: any) => otherFloor.id !== currentFloorId)
      .map((otherFloorName: any) => otherFloorName.name),
  )
  if (!set.has(baseName)) return baseName
  let num = 2
  for (; set.has(baseName + ' ' + num); ) num += 1
  return baseName + ' ' + num
}

export function hideFloorActionMenu(runtime: StudioAppRuntime) {
  runtime.floorActionMenuElement.hidden = true
  runtime.appCtx.pendingFloorMenuId = ''
}

export function showFloorActionMenu(runtime: StudioAppRuntime, floorRow: any, menuOpenEvent: any) {
  runtime.appCtx.pendingFloorMenuId = floorRow.id
  const selector = runtime.floorActionMenuElement.querySelector('[data-floor-action="delete"]')
  selector.disabled = runtime.appCtx.studioProject.floors.length <= 1
  runtime.floorActionMenuElement.hidden = false
  runtime.floorActionMenuElement.style.left = Math.min(menuOpenEvent.clientX, window.innerWidth - 116) + 'px'
  runtime.floorActionMenuElement.style.top = Math.min(menuOpenEvent.clientY, window.innerHeight - 118) + 'px'
}

export async function floorActionHandler(runtime: StudioAppRuntime, floorToDelete: any) {
  if (!floorToDelete || runtime.appCtx.studioProject.floors.length <= 1) return
  if (await confirmFloorDeletion(floorToDelete.name)) await confirmFloorDelete(runtime, floorToDelete)
}

async function confirmFloorDelete(runtime: StudioAppRuntime, floorToDelete?: any) {
  const deletedFloor =
    floorToDelete ||
    runtime.appCtx.studioProject.floors.find(
      (floorEntryMatch: { id?: string }) => floorEntryMatch.id === runtime.appCtx.pendingFloorDeleteId,
    )
  runtime.appCtx.pendingFloorDeleteId = ''
  if (!deletedFloor || runtime.appCtx.studioProject.floors.length <= 1) return
  const deletedFloorIndex = runtime.appCtx.studioProject.floors.findIndex(
    (floorIndexMatch: any) => floorIndexMatch.id === deletedFloor.id,
  )
  if (deletedFloorIndex < 0) return
  runtime.appCtx.studioProject.floors.splice(deletedFloorIndex, 1)
  runtime.appCtx.studioProject.floors.forEach((elevationFloor: any, floorOrderIndex: any) => {
    elevationFloor.elevation = floorOrderIndex * runtime.appCtx.studioProject.defaultFloorHeight
  })
  const nextActiveFloor =
    runtime.appCtx.studioProject.floors[Math.max(0, deletedFloorIndex - 1)] || runtime.appCtx.studioProject.floors[0]
  await runtime.selectFloor(nextActiveFloor.id, {
    persist: false,
  })
  runtime.updateFloorPreviewButtons()
  runtime.markDocumentDirty()
  runtime.showToast('已删除“' + deletedFloor.name + '”。', 'success')
}

export function openFloorRenameDialog(runtime: StudioAppRuntime, floorToRename: any) {
  floorToRename &&
    ((runtime.appCtx.pendingFloorMenuId = floorToRename.id),
    (runtime.floorRenameInputElement.value = floorToRename.name),
    runtime.floorRenameDialogElement.showModal(),
    requestAnimationFrame(() => runtime.floorRenameInputElement.select()))
}

export function clearDropIndicator(runtime: StudioAppRuntime) {
  for (const dropIndicatorElement of runtime.floorListElement.querySelectorAll('.floor-row')) {
    dropIndicatorElement.classList.remove('drop-before', 'drop-after')
    delete dropIndicatorElement.dataset.dropPosition
  }
}

export function moveFloorRow(runtime: StudioAppRuntime, draggedFloorId: any, targetFloorId: any, dropAfterFlag: any) {
  const reorderedFloors = reorderFloors(
    runtime.appCtx.studioProject.floors,
    draggedFloorId,
    targetFloorId,
    dropAfterFlag,
    runtime.appCtx.studioProject.defaultFloorHeight,
  )
  if (reorderedFloors === runtime.appCtx.studioProject.floors) return
  const movedFloor = runtime.appCtx.studioProject.floors.find(
    (movedFloorMatch: any) => movedFloorMatch.id === draggedFloorId,
  )
  runtime.appCtx.studioProject.floors = reorderedFloors
  runtime.syncGlobalControls()
  runtime.updateFloorPreviewButtons()
  runtime.renderFloorList()
  runtime.requestSceneRebuild({
    force: true,
  })
  runtime.markDocumentDirty()
  movedFloor && runtime.showToast('已调整“' + movedFloor.name + '”的楼层顺序。', 'success')
}

export function renderFloorList(runtime: StudioAppRuntime) {
  const activeFloor = runtime.getActiveFloor(),
    activeFloorIndex = activeFloor
      ? runtime.appCtx.studioProject.floors.findIndex((activeFloorMatch: any) => activeFloorMatch.id === activeFloor.id)
      : -1,
    canAlignFloor = runtime.appCtx.studioProject.floors.length > 1 && activeFloorIndex > 0
  runtime.alignFloorButton.hidden = !canAlignFloor
  runtime.alignFloorButton.disabled = !canAlignFloor || !activeFloor?.scene?.calibration
  runtime.alignFloorButton.textContent = activeFloor?.aligned ? '重新对齐' : '对齐楼层'
  runtime.appCtx.alignmentState?.stage === 'reference'
    ? ((runtime.activeToolLabel.textContent = '楼层对齐 · 参照层'),
      (runtime.toolHelpElement.textContent =
        '点击' + runtime.appCtx.alignmentState.referenceFloor.name + '上的楼梯角、墙角或柱点；Esc 取消'))
    : runtime.appCtx.alignmentState?.stage === 'current' &&
      ((runtime.activeToolLabel.textContent = '楼层对齐 · 当前层'),
      (runtime.toolHelpElement.textContent = '点击' + activeFloor.name + '上的相同位置；系统会自动重合上下楼层'))
  /*
   * 楼层对齐状态挂到画布宿主上，供 CSS 决定「工具徽标要不要出现」。
   *
   * 3D 为主的布局里平面退成右栏副视图，那颗常驻的「选择工具」胶囊只是占地方
   * （副视图里工具组本来就隐藏，切过来时也强制回到选择工具），所以默认整块隐藏；
   * 但**对齐流程必须露出来**：那两个阶段除了这颗胶囊没有任何屏幕上的步骤提示。
   * 这里只写一个 data 属性，可见性完全交给 `studio-plan-secondary.css`，不在 JS 里改 style。
   *
   * 必须用 `delete` / 赋值 `'true'`：写成 `= ''` 会留下一个**空属性**，
   * CSS 的 `[data-floor-align]` 只判断「属性在不在」，空串照样命中 ——
   * 结果是徽标永远显示（实测这一版就是这样，display 一直是 flex）。
   */
  if (runtime.appCtx.alignmentState) runtime.planStageElement.dataset.floorAlign = 'true'
  else delete runtime.planStageElement.dataset.floorAlign
}

export async function selectFloor(
  runtime: StudioAppRuntime,
  targetFloorIdSelection: any,
  { persist: didFloorChange = false } = {},
) {
  const targetFloor = runtime.appCtx.studioProject?.floors.find(
    (floorLookup: any) => floorLookup.id === targetFloorIdSelection,
  )
  if (!targetFloor) return
  const planCanvas = (globalThis.document.getElementById('plan-canvas') as HTMLCanvasElement | null) ?? null
  const planCrossfadeEnd = createPlanCrossfade(planCanvas)
  const transitionEnd = beginViewportTransition(
    runtime.selectElement?.('#preview-3d') as HTMLElement | null,
    `正在切换到「${String(targetFloor.name || '楼层')}」…`,
    { minVisibleMs: 240 },
  )
  const selectionRequestId = ++runtime.appCtx.floorSelectionRequestId,
    overviewCamera = runtime.getPreviewFloorMode() === 'all' ? runtime.captureOverviewCamera() : null
  runtime.appCtx.alignmentState?.floorId !== targetFloor.id && (runtime.appCtx.alignmentState = null)
  runtime.appCtx.activeFloorId = targetFloor.id
  runtime.appCtx.studioProject.activeFloorId = targetFloor.id
  runtime.appCtx.studioState = targetFloor.scene
  runtime.appCtx.activeLightGroupId = ''
  runtime.refreshSelection()
  runtime.refreshPreviewScene()
  runtime.planPainter?.setTool(runtime.appCtx.activeToolName)
  runtime.appCtx.previewEndPoint = null
  // C5：切楼层不再清空撤销 / 重做栈（历史是跨楼层的文档补丁）。
  runtime.appCtx.planView.rotation = runtime.appCtx.studioState.settings.planViewRotation
  Promise.allSettled(runtime.preloadDefaultModels())
  const backgroundImage = runtime.loadBackgroundImage()
  runtime.isEmbeddedStage || (await backgroundImage)
  !(selectionRequestId !== runtime.appCtx.floorSelectionRequestId || runtime.appCtx.activeFloorId !== targetFloor.id) &&
    (runtime.refreshScopeItems(),
    runtime.renderFloorList(),
    runtime.resetView(),
    requestAnimationFrame(() => {
      if (
        !(
          selectionRequestId !== runtime.appCtx.floorSelectionRequestId ||
          runtime.appCtx.activeFloorId !== targetFloor.id
        )
      ) {
        if (runtime.getPreviewFloorMode() === 'all') {
          overviewCamera && runtime.applyCameraState(overviewCamera, overviewCamera.viewportAspect),
            runtime.syncCameraModeControls(runtime.getCameraMode()),
            runtime.syncCameraViewControls(runtime.getCameraView())
          return
        }
        if (runtime.appCtx.studioState.settings.fixedCameraView) {
          runtime.applyCameraSnapshot({
            recordChange: false,
            silent: true,
          })
          return
        }
        runtime.setCameraMode(runtime.getCameraMode(), {
          preserveView: false,
        }),
          runtime.updateCameraView()
      }
    }),
    didFloorChange && runtime.markDocumentDirty())
  planCrossfadeEnd()
  transitionEnd()
}

export async function copyFloor(runtime: StudioAppRuntime, sourceFloor: { id: string } | undefined) {
  if (!sourceFloor || runtime.isEmbeddedStage) return
  let copiedFloor: ReturnType<typeof createFloorCopy> | undefined
  try {
    copiedFloor = createFloorCopy(runtime.appCtx.studioProject.floors, sourceFloor.id, {
      newId: generateId,
      floorHeight: runtime.appCtx.studioProject.defaultFloorHeight,
    })
  } catch (copyError) {
    runtime.showToast(copyError instanceof Error ? copyError.message : '楼层复制失败。', 'error')
    return
  }
  if (!copiedFloor) return
  runtime.appCtx.studioProject.floors.push(copiedFloor)
  const floorSelection = runtime.selectFloor(copiedFloor.id, { persist: false })
  runtime.markDocumentDirty()
  runtime.updateFloorPreviewButtons()
  await floorSelection
  runtime.appCtx.activeFloorId === copiedFloor.id &&
    runtime.showToast(`已复制为“${copiedFloor.name}”，绘图位置保持一致，设备关联需重新配置。`, 'success')
  runtime.selectStudioTool('select')
}

export async function addNewFloor(runtime: StudioAppRuntime) {
  const newFloorRecord = createFloorRecord(runtime.studioDocumentDeps(), runtime.appCtx.studioProject.floors.length)
  newFloorRecord.name = runtime.uniqueFloorName(newFloorRecord.name)
  runtime.appCtx.studioProject.floors.push(newFloorRecord)
  runtime.updateFloorPreviewButtons()
  await runtime.selectFloor(newFloorRecord.id, {
    persist: false,
  })
  runtime.markDocumentDirty()
  runtime.showToast('已新增“' + newFloorRecord.name + '”，导入并校准后会设置上下层参照点。', 'success')
  runtime.selectStudioTool('select')
}
