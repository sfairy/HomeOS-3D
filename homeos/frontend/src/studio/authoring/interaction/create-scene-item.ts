import { isCourtyardPlanItem } from '../plan/courtyard-palette'

import { anchorGate, syncCourtyardGates } from '../plan/courtyard-geometry'

import { normalizeCurtainTrack } from '@/studio/shared/scene/curtain-track'

import { DEFAULT_STRIP_AXIS } from '../items/item-posture'
import { DEFAULT_STRIP_MOUNT, defaultStripElevation } from '../lights/strip-light'
import { itemTypeCatalog, lampItemTypeSet, openStairTypeSet, roundTableTypeSet } from '../items/item-catalog'
import { snapExhaustFan } from '../items/models'

import type { SceneItemSizeOverrides } from '../app/app-types'
import { generateId } from '../editor/naming'
import { lightPresetCatalog, autoLightKelvin } from '../lights/app-light-data'
import { planLabelDefaultColor } from '../scene/payload/scene-payload'
import { canFollowFloor, defaultHeightBase } from '../plan/levels-trial'

import type { StudioAppContext } from '../app/app-context'
export interface CreateSceneItemDeps {
  appCtx: StudioAppContext
  applyPlacementChange: any
  captureUndoSnapshot: any
  ensureCalibrationReady: any
  finalizeAddedItem: any
  getChargingLightGroups: any
  getLightGroups: any
  getPixelsPerMeter: any
  getScreenLightGroups: any
  markDocumentDirty: any
  pushUndoEntry: any
  refreshScopeItems: any
  resolvePreviewScope: any
  selectSceneObject: any
  selectStudioTool: any
  showToast: any
  validateSelectionChange: any
}

export function createSceneItem(
  deps: CreateSceneItemDeps,
  sceneItemType: any,
  itemPosition: any,
  sizeOverrides: SceneItemSizeOverrides = {},
) {
  const {
    appCtx,
    applyPlacementChange,
    captureUndoSnapshot,
    ensureCalibrationReady,
    finalizeAddedItem,
    getChargingLightGroups,
    getLightGroups,
    getPixelsPerMeter,
    getScreenLightGroups,
    markDocumentDirty,
    pushUndoEntry,
    refreshScopeItems,
    resolvePreviewScope,
    selectSceneObject,
    selectStudioTool,
    showToast,
    validateSelectionChange,
  } = deps

  const typeDefinition = (itemTypeCatalog as any)[sceneItemType]
  if (!typeDefinition || !ensureCalibrationReady()) return
  if (
    appCtx.activeLibraryCategory === 'courtyard' &&
    !isCourtyardPlanItem({
      type: sceneItemType,
    })
  ) {
    showToast('庭院编辑中其他对象已锁定，请先切换分类。')
    return
  }
  const lightPreset = (lightPresetCatalog as any)[sceneItemType] || lightPresetCatalog.downlight,
    targetLightGroup = lampItemTypeSet.has(sceneItemType) ? getLightGroups() : null,
    undoSnapshot = captureUndoSnapshot(),
    createdItem = {
      id: generateId('item'),
      type: sceneItemType,
      // 资产类字段（用户装饰的 assetId / name）由调用方经 `extraFields` 带入。用 `Object.assign` 而不是 `...(x ?? {})`：后者会多一个 `??` 分支，而这个函数已经很长。
      ...Object.assign({}, sizeOverrides.extraFields),
      x: itemPosition.x,
      y: itemPosition.y,
      rotation: 0,
      width: sizeOverrides.width ?? typeDefinition.width,
      depth: sizeOverrides.depth ?? typeDefinition.depth,
      height: typeDefinition.height,
      elevation: typeDefinition.elevation || 0,
      color: typeDefinition.color,
      ...(sceneItemType === 'planlabel'
        ? {
            title: '家庭总览',
            subtitle: 'HOME PLAN',
            titleSpacing: 1.05,
            subtitleSpacing: 0.08,
            lineLength: 0.86,
            labelColor: planLabelDefaultColor,
          }
        : {}),
      ...(['camera', 'presence'].includes(sceneItemType)
        ? {
            verticalRotation: 0,
          }
        : {}),
      ...(sceneItemType === 'tv'
        ? {
            screenEnabled: true,
            screenLayerName: '电视画面 ' + (getScreenLightGroups().length + 1),
            tvMountStyle: 'standard',
          }
        : {}),
      ...(['smallcar', 'suv', 'scooter'].includes(sceneItemType)
        ? {
            chargingEnabled: false,
            chargingLayerName: '汽车充电 ' + (getChargingLightGroups().length + 1),
          }
        : {}),
      ...(sceneItemType === 'curtain'
        ? {
            curtainPosition: 'split',
            ...normalizeCurtainTrack({
              curtainFabric: 'cloth',
            }),
          }
        : {}),
      ...(openStairTypeSet.has(sceneItemType)
        ? {
            stairDirection: 'right',
          }
        : {}),
      ...(sceneItemType === 'shoecabinet'
        ? {
            shoeCabinetMirrored: false,
          }
        : {}),
      ...(sceneItemType === 'pillar'
        ? {
            pillarShape: typeDefinition.pillarShape,
            pillarAxis: typeDefinition.pillarAxis,
          }
        : {}),
      ...(sceneItemType === 'fridge'
        ? {
            fridgeStyle: 'standard',
          }
        : {}),
      ...(sceneItemType === 'robotvacuum'
        ? {
            vacuumDockStyle: 'standard',
          }
        : {}),
      ...(sceneItemType === 'pet-fountain'
        ? {
            fountainPad: false,
          }
        : {}),
      ...(sceneItemType === 'pipelinewaterpurifier'
        ? {
            pipelineDispenserStyle: 'original',
          }
        : {}),
      ...(sceneItemType === 'mural'
        ? {
            muralStyle: typeDefinition.muralStyle || 'bauhaus',
          }
        : {}),
      ...(sceneItemType === 'featurewall'
        ? {
            wallStyle: typeDefinition.wallStyle || 'marble',
          }
        : {}),
      ...(sceneItemType === 'sofa-l'
        ? {
            sofaChaiseSide: 'right',
          }
        : {}),
      ...(roundTableTypeSet.has(sceneItemType)
        ? {
            roundTableTurntable: false,
          }
        : {}),
      ...(lampItemTypeSet.has(sceneItemType)
        ? {
            lightGroupId: targetLightGroup!.id,
            verticalRotation: 0,
            ...(sceneItemType === 'striplight'
              ? {
                  stripMount: DEFAULT_STRIP_MOUNT,
                  stripAxis: DEFAULT_STRIP_AXIS,
                  stripRollRotation: 0,
                  lightSourceVisible: true,
                  elevation: defaultStripElevation(appCtx.studioState.settings?.wallHeight),
                }
              : {}),
            // 色温先按灯组名分档（卧室 2700 / 客厅餐厅 3000 / 厨卫书房 4000）：建灯时"默认灯组"没有房间关键词，就还是出厂色温，不会误改。
            lightTemperature: autoLightKelvin(sceneItemType, targetLightGroup?.name, lightPreset.temperature),
            lightBrightness: lightPreset.brightness,
            lightRange: lightPreset.range,
            lightAngle: lightPreset.angle,
          }
        : {}),
    }
  canFollowFloor(createdItem) && ((createdItem as any).heightBase = defaultHeightBase(createdItem))
  sceneItemType === 'exhaust-fan' &&
    snapExhaustFan(createdItem, appCtx.studioState.walls, getPixelsPerMeter(), { orient: true })
  pushUndoEntry([createdItem])
  finalizeAddedItem(createdItem)
  anchorGate(createdItem, appCtx.studioState.items, getPixelsPerMeter(), 24 / appCtx.planView.zoom)
  appCtx.studioState.items.push(createdItem)
  syncCourtyardGates(appCtx.studioState.items, getPixelsPerMeter())
  validateSelectionChange(undoSnapshot) &&
    (applyPlacementChange(undoSnapshot),
    selectSceneObject('item', createdItem.id),
    appCtx.activeToolName !== 'courtyard-gate' && selectStudioTool('select'),
    refreshScopeItems(resolvePreviewScope(createdItem)),
    markDocumentDirty())
}
