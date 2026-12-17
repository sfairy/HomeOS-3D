import { anchorGate, syncCourtyardGates, remapCourtyardAttachments } from '../plan/courtyard-geometry'
import { airerDimensions } from '../items/models'
import { setPipelineDispenserStyle } from '../items/pipeline-dispenser'
import { solarDimensions, solarSettings } from '../items/solar-panel'
import { fanDimensions } from '../items/models'
import { normalizeMuralArtStyle, normalizeFeatureWallStyle } from '../materials/surface'
import { normalizeCurtainTrack, curtainFootprintDepth } from '@/studio/shared/scene/curtain-track'
import { clamp, clampWindowT, defaultDoorOpening } from '../plan/geometry'
import {
  finite,
  itemMinimumHeight,
  itemMinimumElevation,
  itemMinimumFootprint,
  normalizeFullRotation,
  normalizeLabelText,
  isCourtyardDrawing,
} from '../loaders/normalization'
import { normalizeModelRemark } from '@/studio/shared/model-remarks'
import { normalizePillarAxis, normalizePillarShape } from '../items/item-posture'
import { applyStripInspectorPose, applyStripMountSelection } from '../lights/strip-light'
import {
  itemTypeCatalog,
  lampItemTypeSet,
  openStairTypeSet,
  roundTableTypeSet,
  sofaMinDimensions,
  tvMountStyleSet,
} from '../items/item-catalog'
import { syncLightShapeAndRepaint } from '../lights/light-areas'
import { STORAGE_SECTION_TYPES, storageSectionStyle } from '../items/storage-sections'
import { supportsItemThreeRotation } from '../items/item-pose'
import { setTvMountStyle } from '../items/models'
import { type StudioControlElement } from '../app-types'
import { lightPresetCatalog, lightAngleLimitForType } from '../lights/app-light-data'
import { doorTypeCatalog, normalizePlanLabelColor } from '../scene/payload/scene-payload'
import { type StudioAppContext } from '../app-context'
import { type StudioAppRuntime } from '../app-runtime/contract'
import { snapItemToSurface } from '../items/placement/surface-snap'
import { layoutFromRegionsInMeters, remapSupports, trialPlacements } from '../plan/levels-trial'
import { snapExhaustFan } from '../items/models'
import { isCourtyardPlanItem, courtyardToolAllowed } from '../plan/courtyard-palette'
import * as THREE from '/static/vendor/three/0.187.0/three.module.min.js'
import { patchStudioFacadeState } from '@/studio/engine/facades'
import { generateId } from '../editor-ui/naming'
import {
  floorRegionFacadeValue,
  installFloorRegionToolBindings,
  resetFloorRegionToolIfLeaving,
} from './floor-region-tools'

/**
 * 输入框的空值语义是「沿用门型默认」，必须删字段而不是写 0；
 * 有值时按 0–100 收口，越界输入回落门型默认。
 */
function applyDoorOpeningInput(door: { defaultOpening?: number; doorType?: string }, input: HTMLInputElement) {
  if (input.value === '') {
    delete door.defaultOpening
    return
  }
  door.defaultOpening = clamp(finite(input.value, defaultDoorOpening(door)), 0, 100)
}
/** 灯具提交时的高：灯带的高（截面厚度）由用户在尺寸里设，其余灯具回到目录默认值。 */
function lampItemHeight(lamp: { type: string; height?: number }) {
  return lamp.type === 'striplight'
    ? lamp.height
    : (itemTypeCatalog as Record<string, { height?: number }>)[lamp.type]?.height
}
export interface ApplyToolSettingDeps {
  appCtx: StudioAppContext
  applyPlacementChange: any
  captureUndoSnapshot: any
  getLightGroups: any
  getPixelsPerMeter: any
  getSelectedObject: any
  isSelectionAllowed: any
  itemLightSourceVisibleInput: any
  itemStripRollInput: any
  markDocumentDirty: any
  refreshScopeItems: any
  refreshStudioUi: any
  resolvePreviewScope: any
  selectElement: any
  validateSelectionChange: any
}

export function applyToolSetting(deps: ApplyToolSettingDeps, selectedToolName: any) {
  const {
    appCtx,
    applyPlacementChange,
    captureUndoSnapshot,
    getLightGroups,
    getPixelsPerMeter,
    getSelectedObject,
    isSelectionAllowed,
    itemLightSourceVisibleInput,
    itemStripRollInput,
    markDocumentDirty,
    refreshScopeItems,
    refreshStudioUi,
    resolvePreviewScope,
    selectElement,
    validateSelectionChange,
  } = deps

  const toolPlacedElement = getSelectedObject()
  if (!toolPlacedElement || appCtx.selectedItem?.kind !== selectedToolName || !isSelectionAllowed(appCtx.selectedItem))
    return
  const previewScope =
      selectedToolName === 'item'
        ? resolvePreviewScope(toolPlacedElement)
        : ['door', 'window', 'railing'].includes(selectedToolName)
          ? 'architecture'
          : 'all',
    undoSnapshot = captureUndoSnapshot()
  /** 立柱切到半圆时进深被咬合过，末尾要回刷检查器里的进深输入。 */
  let pillarDepthSnapped = false
  /** 灯带换了安装方式：建议离地高度和倾斜 / 翻滚输入的显隐都变了，末尾同样要回刷检查器。 */
  let stripMountChanged = false
  // 模型备注是编辑期元数据：与几何字段同源提交，但空串要**删键**而不是留空串，
  // 否则 `withoutModelRemarks` 之外的比较（保存载荷 / 场景同步）会把「从没写过备注」
  // 和「清空过备注」当成两种不同状态。
  if (selectedToolName === 'item' || selectedToolName === 'door') {
    const modelRemarkInput = selectElement('#model-remark')
    if (modelRemarkInput && !modelRemarkInput.closest('[hidden]')) {
      const nextModelRemark = normalizeModelRemark(modelRemarkInput.value)
      modelRemarkInput.value = nextModelRemark
      if (nextModelRemark !== (toolPlacedElement.remark || '')) {
        if (nextModelRemark) toolPlacedElement.remark = nextModelRemark
        else delete toolPlacedElement.remark
      }
    }
  }
  if (selectedToolName === 'wall')
    (toolPlacedElement.height = clamp(finite(selectElement('#wall-height').value, toolPlacedElement.height), 0.01, 6)),
      (toolPlacedElement.thickness = clamp(
        finite(selectElement('#wall-thickness').value, toolPlacedElement.thickness),
        0.01,
        3,
      )),
      (toolPlacedElement.opacity =
        selectElement('#wall-opacity-mode').value === 'custom'
          ? clamp(finite(selectElement('#wall-opacity').value, appCtx.studioState.settings.wallOpacity * 100), 0, 100) /
            100
          : null),
      (toolPlacedElement.allowOpenEnd = selectElement('#wall-open-end-mode').value === 'allowed'),
      (appCtx.studioState.settings.wallHeight = toolPlacedElement.height),
      (appCtx.studioState.settings.wallThickness = toolPlacedElement.thickness)
  else {
    if (selectedToolName === 'window') {
      ;(toolPlacedElement.width = clamp(
        finite(selectElement('#window-width').value, toolPlacedElement.width),
        0.3,
        20,
      )),
        (toolPlacedElement.height = clamp(
          finite(selectElement('#window-height').value, toolPlacedElement.height),
          0.3,
          20,
        )),
        (toolPlacedElement.sill = clamp(finite(selectElement('#window-sill').value, toolPlacedElement.sill), 0, 20)),
        (toolPlacedElement.hasDivider = selectElement('#window-divider').value !== 'without')
      const toolAnchorWallRecord = appCtx.studioState.walls.find(
        (toolAnchorWall) => toolAnchorWall.id === toolPlacedElement.wallId,
      )
      toolAnchorWallRecord &&
        (toolPlacedElement.t = clampWindowT(toolAnchorWallRecord, toolPlacedElement, getPixelsPerMeter()))
    } else {
      if (selectedToolName === 'door') {
        ;(toolPlacedElement.doorType = Object.hasOwn(doorTypeCatalog, selectElement('#door-type').value)
          ? selectElement('#door-type').value
          : 'solid'),
          (toolPlacedElement.width = clamp(
            finite(selectElement('#door-width').value, toolPlacedElement.width),
            0.55,
            20,
          )),
          (toolPlacedElement.height = clamp(
            finite(selectElement('#door-height').value, toolPlacedElement.height),
            1.8,
            20,
          ))
        applyDoorOpeningInput(toolPlacedElement, selectElement('#door-default-opening'))
        const toolWindowWallRecord = appCtx.studioState.walls.find(
          (toolWindowWall) => toolWindowWall.id === toolPlacedElement.wallId,
        )
        toolWindowWallRecord &&
          (toolPlacedElement.t = clampWindowT(toolWindowWallRecord, toolPlacedElement, getPixelsPerMeter()))
      } else {
        if (selectedToolName === 'railing') {
          ;(toolPlacedElement.width = clamp(
            finite(selectElement('#railing-width').value, toolPlacedElement.width),
            0.3,
            20,
          )),
            (toolPlacedElement.height = clamp(
              finite(selectElement('#railing-height').value, toolPlacedElement.height),
              0.5,
              3,
            ))
          const toolDoorWallRecord = appCtx.studioState.walls.find(
            (toolDoorWall) => toolDoorWall.id === toolPlacedElement.wallId,
          )
          toolDoorWallRecord &&
            (toolPlacedElement.t = clampWindowT(toolDoorWallRecord, toolPlacedElement, getPixelsPerMeter()))
        } else {
          const toolPpm = getPixelsPerMeter() || 1
          if (
            ((toolPlacedElement.x = finite(selectElement('#item-x').value, toolPlacedElement.x / toolPpm) * toolPpm),
            (toolPlacedElement.y = finite(selectElement('#item-y').value, toolPlacedElement.y / toolPpm) * toolPpm),
            toolPlacedElement.type === 'fan' &&
              Object.assign(
                toolPlacedElement,
                fanDimensions({
                  ...toolPlacedElement,
                  fanHeight: Number(selectElement('#fan-model-height').value),
                  fanScale: Number(selectElement('#fan-model-scale').value) / 100,
                }),
              ),
            (toolPlacedElement.width = clamp(
              finite(selectElement('#item-width').value, toolPlacedElement.width),
              itemMinimumFootprint(toolPlacedElement.type),
              8,
            )),
            (toolPlacedElement.height = clamp(
              finite(selectElement('#item-height').value, toolPlacedElement.height),
              itemMinimumHeight(toolPlacedElement.type),
              6,
            )),
            (toolPlacedElement.depth = clamp(
              finite(selectElement('#item-depth').value, toolPlacedElement.depth),
              itemMinimumFootprint(toolPlacedElement.type),
              8,
            )),
            toolPlacedElement.type === 'robotvacuum' &&
              (toolPlacedElement.vacuumDockStyle =
                selectElement('#vacuum-dock-style').value === 'slim' ? 'slim' : 'standard'),
            toolPlacedElement.type === 'pet-fountain' &&
              (toolPlacedElement.fountainPad = selectElement('#fountain-pad').value === 'on'),
            toolPlacedElement.type === 'solar-panel' &&
              (() => {
                const currentSolarSettings = solarSettings(toolPlacedElement),
                  nextSolarInput = {
                    solarColumns: Number(selectElement('#solarColumns').value),
                    solarRows: Number(selectElement('#solarRows').value),
                    solarTilt: Number(selectElement('#solarTilt').value),
                    solarBase: Number(selectElement('#solarBase').value),
                    solarFinish: selectElement('#solarFinish').value === 'black' ? 'black' : 'blue',
                  },
                  nextSolarSettings = solarSettings({ ...currentSolarSettings, ...nextSolarInput }),
                  solarSettingChanged = (Object.keys(nextSolarSettings) as Array<keyof typeof nextSolarSettings>).some(
                    (solarSettingKey) => nextSolarSettings[solarSettingKey] !== currentSolarSettings[solarSettingKey],
                  )
                if (solarSettingChanged) {
                  const nextSolarDimensions = solarDimensions(toolPlacedElement, nextSolarSettings)
                  toolPlacedElement.width = nextSolarDimensions.width
                  toolPlacedElement.depth = nextSolarDimensions.depth
                  toolPlacedElement.height = nextSolarDimensions.height
                } else {
                  nextSolarSettings.solarBase = Math.min(nextSolarSettings.solarBase, toolPlacedElement.height * 0.9)
                  nextSolarSettings.solarTilt = clamp(
                    Math.round(
                      (Math.atan2(
                        Math.max(0, toolPlacedElement.height - nextSolarSettings.solarBase - 0.05),
                        toolPlacedElement.depth,
                      ) *
                        180) /
                        Math.PI,
                    ),
                    0,
                    85,
                  )
                }
                Object.assign(toolPlacedElement, nextSolarSettings)
              })(),
            toolPlacedElement.type === 'sofa-l' &&
              (toolPlacedElement.sofaChaiseSide =
                selectElement('#sofa-chaise-side').value === 'left' ? 'left' : 'right'),
            toolPlacedElement.type === 'fan' && Object.assign(toolPlacedElement, fanDimensions(toolPlacedElement)),
            (toolPlacedElement.elevation = clamp(
              finite(selectElement('#item-elevation').value, toolPlacedElement.elevation || 0),
              itemMinimumElevation(toolPlacedElement.type),
              6,
            )),
            toolPlacedElement.type === 'airer' &&
              Object.assign(
                toolPlacedElement,
                airerDimensions({
                  ...toolPlacedElement,
                  airerStyle: selectElement('#airer-style').value === 'single' ? 'single' : 'double',
                  airerExtension: Number(selectElement('#airer-extension').value),
                  airerPreview: Number(selectElement('#airer-preview').value),
                }),
              ),
            (toolPlacedElement.rotation =
              toolPlacedElement.type === 'striplight'
                ? normalizeFullRotation(selectElement('#item-rotation').value, toolPlacedElement.rotation)
                : finite(selectElement('#item-rotation').value, toolPlacedElement.rotation)),
            toolPlacedElement.type === 'planlabel' &&
              ((toolPlacedElement.title = normalizeLabelText(selectElement('#label-title').value, '家庭总览', 24)),
              (toolPlacedElement.subtitle = normalizeLabelText(
                selectElement('#label-subtitle').value,
                'HOME PLAN',
                36,
              )),
              (toolPlacedElement.titleSpacing = clamp(
                finite(selectElement('#label-title-spacing').value, 105) / 100,
                0,
                1.8,
              )),
              (toolPlacedElement.subtitleSpacing = clamp(
                finite(selectElement('#label-subtitle-spacing').value, 8) / 100,
                0,
                0.6,
              )),
              (toolPlacedElement.lineLength = clamp(
                finite(selectElement('#label-line-length').value, 86) / 100,
                0.3,
                1,
              )),
              (toolPlacedElement.labelColor = normalizePlanLabelColor(selectElement('#label-color').value)),
              (toolPlacedElement.height = 0.01),
              (toolPlacedElement.elevation = 0)),
            toolPlacedElement.type === 'curtain')
          ) {
            toolPlacedElement.curtainPosition = ['left', 'right', 'split'].includes(
              selectElement('#curtain-position').value,
            )
              ? selectElement('#curtain-position').value
              : 'split'
            const curtainTrack = normalizeCurtainTrack(toolPlacedElement).curtainTrack
            ;(toolPlacedElement.curtainForm =
              selectElement('#curtain-form').value === 'roller' ? 'roller' : 'standard'),
              Object.assign(
                toolPlacedElement,
                normalizeCurtainTrack({
                  curtainForm: toolPlacedElement.curtainForm,
                  curtainTrack: selectElement('#curtain-track').value,
                  curtainCorner: selectElement('#curtain-corner').value,
                  curtainLeftLength: selectElement('#curtain-left-length').value,
                  curtainRightLength: selectElement('#curtain-right-length').value,
                  curtainMeet: selectElement('#curtain-meet').value,
                  curtainPreview: selectElement('#curtain-preview').value,
                  curtainFabric: selectElement('#curtain-fabric').value,
                }),
              ),
              curtainTrack !== 'straight' &&
                toolPlacedElement.curtainTrack === 'straight' &&
                (toolPlacedElement.depth = 0.18),
              (toolPlacedElement.depth = curtainFootprintDepth(toolPlacedElement))
          }
          if (
            (roundTableTypeSet.has(toolPlacedElement.type) &&
              (toolPlacedElement.roundTableTurntable = selectElement('#round-table-turntable').value === 'with'),
            toolPlacedElement.type === 'fridge' &&
              (toolPlacedElement.fridgeStyle =
                document.querySelector<StudioControlElement>('input[name="fridge-style"]:checked')?.value === 'double'
                  ? 'double'
                  : 'standard'),
            openStairTypeSet.has(toolPlacedElement.type) &&
              (toolPlacedElement.stairDirection = ['left', 'right'].includes(selectElement('#stair-direction').value)
                ? selectElement('#stair-direction').value
                : 'right'),
            toolPlacedElement.type === 'pillar' &&
              (() => {
                const nextPillarShape = normalizePillarShape(selectElement('#pillar-shape').value),
                  previousPillarShape = normalizePillarShape(toolPlacedElement.pillarShape)
                ;(toolPlacedElement.pillarShape = nextPillarShape),
                  (toolPlacedElement.pillarAxis = normalizePillarAxis(selectElement('#pillar-axis').value))
                /**
                 * 刚切到「半圆」时把进深咬到半宽：真半圆的深度只能是半径，
                 * 而占位框是 width × depth 的矩形 —— 进深留在 0.45 会把半径 0.225 的
                 * 圆弧沿 Z 拉成半椭圆（深 = 直径），看上去像被压扁的桶。
                 * 只在**切入**那一下就咬合；之后手动改进深仍是半椭圆（平面轮廓与 3D 同源）。
                 */
                if (nextPillarShape !== 'semicircle' || previousPillarShape === 'semicircle') return
                const snappedDepth = clamp(toolPlacedElement.width / 2, itemMinimumFootprint(toolPlacedElement.type), 8)
                if (Math.abs(snappedDepth - toolPlacedElement.depth) < 0.001) return
                toolPlacedElement.depth = snappedDepth
                pillarDepthSnapped = true
              })(),
            toolPlacedElement.type === 'pipelinewaterpurifier' &&
              setPipelineDispenserStyle(toolPlacedElement, selectElement('#pipeline-dispenser-style').value),
            toolPlacedElement.type === 'striplight' &&
              (stripMountChanged = applyStripMountSelection(
                toolPlacedElement,
                selectElement('#strip-mount').value,
                appCtx.studioState.settings?.wallHeight,
              )),
            toolPlacedElement.type === 'mural' &&
              (toolPlacedElement.muralStyle = normalizeMuralArtStyle(selectElement('#mural-style').value)),
            toolPlacedElement.type === 'featurewall' &&
              (toolPlacedElement.wallStyle = normalizeFeatureWallStyle(selectElement('#featurewall-style').value)),
            toolPlacedElement.type === 'tv')
          ) {
            const currentTvMountStyle = tvMountStyleSet.has(toolPlacedElement.tvMountStyle)
                ? toolPlacedElement.tvMountStyle
                : 'standard',
              tvMountStyleValue = tvMountStyleSet.has(selectElement('#tv-mount-style').value)
                ? selectElement('#tv-mount-style').value
                : 'standard'
            // 移动支架与**四脚落地支架**都有「落地最小尺寸」，切换逻辑收敛到
            // `setTvMountStyle`（含「离开落地件时回落到标准尺寸」「落地档 elevation 归零」）。
            currentTvMountStyle !== tvMountStyleValue &&
              setTvMountStyle(toolPlacedElement, tvMountStyleValue, sofaMinDimensions)
          }
          // 智能屏安装方式：无条件调用，判断类型与是否需要换模型都在 helper 里。
          syncSmartDisplayMount(toolPlacedElement, selectElement('#smart-display-mount').value)
          STORAGE_SECTION_TYPES.has(toolPlacedElement.type) &&
            (toolPlacedElement.cabinetSections = storageSectionStyle({
              type: toolPlacedElement.type,
              cabinetSections: selectElement('#storage-section').value,
            }))
          if (lampItemTypeSet.has(toolPlacedElement.type)) {
            const lightPreset = (lightPresetCatalog as any)[toolPlacedElement.type] || lightPresetCatalog.downlight
            ;(toolPlacedElement.verticalRotation =
              toolPlacedElement.type === 'striplight'
                ? normalizeFullRotation(
                    selectElement('#item-vertical-rotation').value,
                    toolPlacedElement.verticalRotation || 0,
                  )
                : clamp(
                    finite(selectElement('#item-vertical-rotation').value, toolPlacedElement.verticalRotation || 0),
                    -90,
                    90,
                  )),
              // 手调安装倾斜 / 出光方向 → 自动落成「自定义角度」，安装方式下拉要跟着回刷。
              // 同一笔提交里换过安装方式时以安装方式为准（见 helper 的 `mountChanged`）。
              toolPlacedElement.type === 'striplight' &&
                (stripMountChanged = applyStripInspectorPose(
                  toolPlacedElement,
                  itemStripRollInput.value,
                  itemLightSourceVisibleInput.checked,
                  stripMountChanged,
                )),
              (toolPlacedElement.lightGroupId = appCtx.studioState.lightGroups.some(
                (matchingLightGroup) => matchingLightGroup.id === selectElement('#light-group').value,
              )
                ? selectElement('#light-group').value
                : getLightGroups().id),
              (toolPlacedElement.lightTemperature = clamp(
                finite(selectElement('#light-temperature').value, lightPreset.temperature),
                2200,
                6500,
              )),
              (toolPlacedElement.lightBrightness = clamp(
                finite(selectElement('#light-brightness').value, lightPreset.brightness),
                0,
                100,
              )),
              (toolPlacedElement.lightRange = clamp(
                finite(selectElement('#light-range').value, lightPreset.range),
                0.5,
                10,
              )),
              (toolPlacedElement.lightAngle = clamp(
                finite(selectElement('#light-angle').value, lightPreset.angle),
                15,
                lightAngleLimitForType(toolPlacedElement.type),
              )),
              (toolPlacedElement.height = lampItemHeight(toolPlacedElement))
          } else
            ['camera', 'presence', 'outdoor-camera'].includes(toolPlacedElement.type) &&
              (toolPlacedElement.verticalRotation = clamp(
                finite(selectElement('#item-vertical-rotation').value, toolPlacedElement.verticalRotation || 0),
                -180,
                180,
              ))
          // 三轴物件：同一对输入框承载「左右倾斜 / 前后俯仰」。
          // 灯类走上面的分支（`verticalRotation` 是安装倾斜 / 出光角度，语义不同）。
          if (!lampItemTypeSet.has(toolPlacedElement.type) && supportsItemThreeRotation(toolPlacedElement)) {
            toolPlacedElement.verticalRotation = clamp(
              finite(selectElement('#item-vertical-rotation').value, toolPlacedElement.verticalRotation || 0),
              -90,
              90,
            )
            toolPlacedElement.rollRotation = normalizeFullRotation(
              finite(itemStripRollInput.value, toolPlacedElement.rollRotation || 0),
            )
          }
        }
      }
    }
  }
  if (
    (selectedToolName === 'item' &&
      toolPlacedElement.type.startsWith('garden-gate') &&
      (anchorGate(toolPlacedElement, appCtx.studioState.items, getPixelsPerMeter(), 24 / appCtx.planView.zoom),
      syncCourtyardGates(appCtx.studioState.items, getPixelsPerMeter())),
    !validateSelectionChange(undoSnapshot))
  ) {
    refreshStudioUi(true), refreshScopeItems(previewScope)
    return
  }
  applyPlacementChange(undoSnapshot),
    (pillarDepthSnapped || stripMountChanged) && refreshStudioUi(false),
    // 照射范围/光束角只存在于灯对象上，重建被推迟（手动预览）时不会有任何画面变化；
    // 这里补一次就地同步 + 重绘，让这两个参数提交即生效（非灯具时内部直接返回 0）。
    syncLightShapeAndRepaint(appCtx, [toolPlacedElement]),
    refreshScopeItems(previewScope),
    markDocumentDirty()
}

type SmartDisplayMount = 'tabletop' | 'wall'

/** 智能屏两种安装方式对应的 item type（模型与外形随之一并切换）。 */
const SMART_DISPLAY_TYPES = {
  tabletop: 'smart-display',
  wall: 'smart-display-wall',
} as const satisfies Record<SmartDisplayMount, keyof typeof itemTypeCatalog>

/** 只读需要的字段：不引入宽类型，也就能对尺寸做静态检查。 */
interface SmartDisplayItem {
  type: string
  width: number
  height: number
  depth: number
  elevation: number
  smartDisplayMount?: string
}

/** 从下拉值读出安装方式（任何非法值都按桌面款处理）。 */
function syncSmartDisplayMount(item: SmartDisplayItem, rawMount: unknown): void {
  if (!item.type.startsWith('smart-display')) return
  applySmartDisplayMount(item, rawMount === 'wall' ? 'wall' : 'tabletop')
}

/**
 * 切换智能屏的安装方式。
 *
 * 与一致的只有「等比例缩放」这一步：新尺寸 = 旧尺寸 × (新模板 / 旧模板)，
 * 这样用户把屏幕拉宽过之后，切到壁挂仍然是同样的长宽比，而不是跳回模板默认值。
 * 离地高度跟着模板走：桌面款放在柜面上、壁挂款贴墙抬高，不跟着缩放（否则壁挂会贴地）。
 */
function applySmartDisplayMount(item: SmartDisplayItem, nextMount: SmartDisplayMount): void {
  const currentMount: SmartDisplayMount =
    item.smartDisplayMount === 'wall' || item.type === 'smart-display-wall' ? 'wall' : 'tabletop'
  if (currentMount !== nextMount) {
    const previousDefinition = itemTypeCatalog[SMART_DISPLAY_TYPES[currentMount]]
    const nextDefinition = itemTypeCatalog[SMART_DISPLAY_TYPES[nextMount]]
    const previousSize = [previousDefinition.width, previousDefinition.height, previousDefinition.depth]
    const nextSize = [nextDefinition.width, nextDefinition.height, nextDefinition.depth]
    const currentSize = [Number(item.width || 0), Number(item.height || 0), Number(item.depth || 0)]
    const scaled = nextSize.map((value, index) =>
      previousSize[index] > 0 ? (value * currentSize[index]) / previousSize[index] : value,
    )
    ;[item.width, item.height, item.depth] = scaled
    item.type = SMART_DISPLAY_TYPES[nextMount]
    item.elevation = nextDefinition.elevation
  }
  item.smartDisplayMount = nextMount
}

export function setDrawingToolGroupOpen(
  _runtime: StudioAppRuntime,
  drawingToolSection: any,
  isDrawingToolGroupOpen: any,
) {
  const drawingToolToggle = drawingToolSection.querySelector('.drawing-tool-toggle')
  const drawingToolPanel = drawingToolSection.querySelector('.drawing-tool-buttons')
  if (!drawingToolToggle || !drawingToolPanel) return
  drawingToolSection.classList.toggle('open', isDrawingToolGroupOpen),
    (drawingToolPanel.hidden = !isDrawingToolGroupOpen),
    drawingToolToggle.setAttribute('aria-expanded', String(isDrawingToolGroupOpen))
}

export function closeDrawingToolGroups(runtime: StudioAppRuntime, drawingToolGroupToKeep: any = null) {
  for (const drawingToolSection of runtime.drawingToolSections)
    if (drawingToolSection !== drawingToolGroupToKeep) runtime.setDrawingToolGroupOpen(drawingToolSection, false)
}

export function syncDrawingToolGroupStates(runtime: StudioAppRuntime) {
  for (const drawingToolSection of runtime.drawingToolSections as HTMLElement[]) {
    const activeDrawingToolBadge = drawingToolSection.querySelector<StudioControlElement>('.drawing-tool-active')
    if (!activeDrawingToolBadge) continue
    const activeDrawingToolButton = drawingToolSection.querySelector<StudioControlElement>('.tool-button.active')
    activeDrawingToolBadge.textContent = ''
    if (activeDrawingToolButton) {
      const activeDrawingToolIcon = activeDrawingToolButton.querySelector('i')
      const activeDrawingToolLabel = activeDrawingToolButton.querySelector('span')
      if (activeDrawingToolIcon) {
        const badgeIcon = activeDrawingToolIcon.cloneNode(true) as HTMLElement
        const iconSource = getComputedStyle(activeDrawingToolIcon).getPropertyValue('--hb-ui-icon-source')
        if (iconSource) badgeIcon.style.setProperty('--hb-ui-icon-source', iconSource)
        activeDrawingToolBadge.append(badgeIcon)
      }
      if (activeDrawingToolLabel?.textContent) activeDrawingToolBadge.append(activeDrawingToolLabel.textContent)
    }
    ;(activeDrawingToolBadge.hidden = !activeDrawingToolButton),
      drawingToolSection.classList.toggle('has-active', Boolean(activeDrawingToolButton))
  }
}

export function selectStudioTool(runtime: StudioAppRuntime, toolId: any) {
  if (!(runtime.toolHelpMessages as any)[toolId]) return
  if (
    (toolId.startsWith('courtyard-') &&
      runtime.appCtx.activeLibraryCategory !== 'courtyard' &&
      runtime.setAssetCategory('courtyard'),
    runtime.appCtx.activeLibraryCategory === 'courtyard' && !courtyardToolAllowed(toolId))
  ) {
    runtime.showToast('庭院编辑中户型已锁定，请先切回家居或电器。')
    return
  }

  if (runtime.appCtx.activeLibraryCategory === 'light' && toolId !== 'select' && toolId !== 'pan') {
    runtime.showToast('灯光编辑中户型已锁定，请先切回家居、电器或庭院。')
    return
  }
  const shouldWarnOpenWall =
    runtime.appCtx.activeToolName === 'wall' && toolId !== 'wall' && runtime.appCtx.wallSegmentCount > 0
  ;(runtime.appCtx.activeToolName = toolId),
    runtime.planPainter?.setTool(toolId),
    (runtime.planCanvasElement.dataset.tool = toolId),
    (runtime.planCanvasElement.style.cursor = '')
  for (const toolButton of runtime.toolButtons)
    toolButton.classList.toggle('active', toolButton.dataset.tool === toolId),
      toolButton.setAttribute('aria-pressed', String(toolButton.dataset.tool === toolId))
  patchStudioFacadeState({ activeTool: toolId })
  // 换工具必须清空地面选区/分割线，否则分割线会跟着带到下一个工具里。
  resetFloorRegionToolIfLeaving(toolId)
  // 无条件安装（内部幂等）：这里加 `if` 会让 `selectStudioTool` 超复杂度基线。
  installFloorRegionToolBindings(runtime)
  patchStudioFacadeState({ floorRegion: floorRegionFacadeValue(0) })
  runtime.closeDrawingToolGroups(),
    runtime.syncDrawingToolGroupStates(),
    ([runtime.activeToolLabel.textContent, runtime.toolHelpElement.textContent] =
      runtime.appCtx.activeLibraryCategory === 'light' && toolId === 'select'
        ? ['灯光编辑', '户型已锁定；框选多盏灯后可整体拖动，Shift 锁轴，Option/Alt 复制']
        : runtime.appCtx.activeLibraryCategory === 'courtyard' && toolId === 'select'
          ? ['庭院编辑', '其他对象已锁定；可选择、移动、框选庭院对象，切换分类恢复编辑']
          : (runtime.toolHelpMessages as any)[toolId]),
    (runtime.finishWallButton.hidden = toolId !== 'wall' || !runtime.appCtx.segmentStartPoint),
    toolId !== 'wall' && runtime.refreshPreviewScene(),
    toolId !== 'scale' && (runtime.appCtx.previewEndPoint = null),
    (runtime.appCtx.snapHit = null),
    (runtime.appCtx.windowPlacement = null),
    (runtime.appCtx.doorPlacement = null),
    (runtime.appCtx.railingPlacement = null),
    runtime.refreshStudioView(),
    shouldWarnOpenWall &&
      runtime.showToast('当前墙线未闭合，不会生成地面；如果绘制的是隔墙，可以忽略此提醒。', 'warning')
}

export function ensureCalibrationReady(runtime: StudioAppRuntime, fallbackToolId = 'scale') {
  return runtime.getPixelsPerMeter()
    ? true
    : (runtime.showToast('请先画一条参考线并填写真实长度。', 'error'), runtime.selectStudioTool(fallbackToolId), false)
}

export function clearSelection(runtime: StudioAppRuntime) {
  if (
    ((runtime.appCtx.selectedItems = runtime.appCtx.selectedItems.filter(runtime.isSelectionAllowed)),
    runtime.appCtx.selectedItem &&
      !runtime.isSelectionAllowed(runtime.appCtx.selectedItem) &&
      runtime.refreshSelection(),
    runtime.appCtx.selectedItems.length)
  ) {
    const currentPreviewScope = runtime.getCurrentPreviewScope()
    runtime.deselectAll()
    const clearSelectionWallIdSet = new Set(
        runtime.appCtx.selectedItems
          .filter((wallDrawingEntry: any) => wallDrawingEntry.kind === 'wall')
          .map((wallDrawing: any) => wallDrawing.id),
      ),
      windowIdSet = new Set(
        runtime.appCtx.selectedItems
          .filter((windowDrawingEntry: any) => windowDrawingEntry.kind === 'window')
          .map((windowDrawing: any) => windowDrawing.id),
      ),
      doorIdSet = new Set(
        runtime.appCtx.selectedItems
          .filter((doorDrawingEntry: any) => doorDrawingEntry.kind === 'door')
          .map((doorDrawing: any) => doorDrawing.id),
      ),
      railingIdSet = new Set(
        runtime.appCtx.selectedItems
          .filter((railingDrawingEntry: any) => railingDrawingEntry.kind === 'railing')
          .map((railingDrawing: any) => railingDrawing.id),
      ),
      itemIdSet = new Set(
        runtime.appCtx.selectedItems
          .filter((itemDrawingEntry: any) => itemDrawingEntry.kind === 'item')
          .map((itemDrawing: any) => itemDrawing.id),
      )
    ;(runtime.appCtx.studioState.walls = runtime.appCtx.studioState.walls.filter(
      (removedWall) => !clearSelectionWallIdSet.has(removedWall.id),
    )),
      (runtime.appCtx.studioState.windows = runtime.appCtx.studioState.windows.filter(
        (windowItem) => !windowIdSet.has(windowItem.id) && !clearSelectionWallIdSet.has(windowItem.wallId),
      )),
      (runtime.appCtx.studioState.doors = runtime.appCtx.studioState.doors.filter(
        (doorItem) => !doorIdSet.has(doorItem.id) && !clearSelectionWallIdSet.has(doorItem.wallId),
      )),
      (runtime.appCtx.studioState.railings = runtime.appCtx.studioState.railings.filter(
        (railingItem) => !railingIdSet.has(railingItem.id) && !clearSelectionWallIdSet.has(railingItem.wallId),
      )),
      (runtime.appCtx.studioState.items = runtime.appCtx.studioState.items.filter(
        (removedItem) => !itemIdSet.has(removedItem.id),
      )),
      clearSelectionWallIdSet.size && runtime.rebuildWallIndex(),
      runtime.refreshSelection(),
      runtime.refreshScopeItems(currentPreviewScope),
      runtime.markDocumentDirty()
    return
  }
  const selectedObject = runtime.getSelectedObject()
  if (!selectedObject || !runtime.appCtx.selectedItem) return
  const currentPreviewScope = runtime.getCurrentPreviewScope()
  runtime.deselectAll(),
    runtime.appCtx.selectedItem.kind === 'wall'
      ? ((runtime.appCtx.studioState.walls = runtime.appCtx.studioState.walls.filter(
          (wallById) => wallById.id !== selectedObject.id,
        )),
        (runtime.appCtx.studioState.windows = runtime.appCtx.studioState.windows.filter(
          (windowByWallId) => windowByWallId.wallId !== selectedObject.id,
        )),
        (runtime.appCtx.studioState.doors = runtime.appCtx.studioState.doors.filter(
          (doorByWallId) => doorByWallId.wallId !== selectedObject.id,
        )),
        (runtime.appCtx.studioState.railings = runtime.appCtx.studioState.railings.filter(
          (railingByWallId) => railingByWallId.wallId !== selectedObject.id,
        )),
        runtime.rebuildWallIndex())
      : runtime.appCtx.selectedItem.kind === 'window'
        ? (runtime.appCtx.studioState.windows = runtime.appCtx.studioState.windows.filter(
            (windowById) => windowById.id !== selectedObject.id,
          ))
        : runtime.appCtx.selectedItem.kind === 'door'
          ? (runtime.appCtx.studioState.doors = runtime.appCtx.studioState.doors.filter(
              (doorById) => doorById.id !== selectedObject.id,
            ))
          : runtime.appCtx.selectedItem.kind === 'railing'
            ? (runtime.appCtx.studioState.railings = runtime.appCtx.studioState.railings.filter(
                (railingById) => railingById.id !== selectedObject.id,
              ))
            : (runtime.appCtx.studioState.items = runtime.appCtx.studioState.items.filter(
                (excludedItem) => excludedItem.id !== selectedObject.id,
              )),
    runtime.refreshSelection(),
    runtime.refreshScopeItems(currentPreviewScope),
    runtime.markDocumentDirty()
}

/**
 * 落台（拖动松手 / 新建物件 / 属性面板的「贴合台面」共用的唯一入口）。
 *
 * `explicit` 对应用户**主动**要求贴台面（属性面板那个按钮）：此时忽略「吸附」总开关与
 * `snapSurfaces` 设置 —— 与 `h0(..., { explicit: true })` 同口径。用户把吸附关掉
 * 是不想要「拖到哪都自动吸」，不是禁止「点一下贴上去」。
 */
export function finalizeAddedItem(
  runtime: StudioAppRuntime,
  addedItem: any,
  movingIds = [addedItem.id],
  explicit = false,
) {
  /**
   * 排气扇只吸墙、不参与台面吸附（在这里明确 `return`）。
   * 朝向保持拖动后的状态，只有新建路径才会先按墙走向对齐。
   */
  if (addedItem?.type === 'exhaust-fan') {
    snapExhaustFan(addedItem, runtime.appCtx.studioState.walls, runtime.getPixelsPerMeter())
    return null
  }
  // 量高度用的支撑物模型只活这一笔操作：不传缓存时每个候选都会 clone 一份且无人释放。
  const surfaceModels = new Map<string, unknown>()
  const floorRegions = runtime.getActiveFloor()?.floorRegions || []
  const pixelsPerMeter = runtime.getPixelsPerMeter() || 100
  const layout = layoutFromRegionsInMeters(floorRegions, pixelsPerMeter)
  const hasLevels = floorRegions.some((region: any) => region?.levelCm)
  const centerOf = (item: any) => ({
    x: (Number(item?.x) || 0) / pixelsPerMeter,
    z: (Number(item?.y) || 0) / pixelsPerMeter,
  })
  const floorLevelOf = (item: any) =>
    hasLevels && item && Number.isFinite(item.x) && Number.isFinite(item.y)
      ? (layout.at(item.x / pixelsPerMeter, item.y / pixelsPerMeter) ?? 0)
      : 0
  const placements = hasLevels ? trialPlacements(layout, runtime.appCtx.studioState.items, centerOf) : null
  const effectiveElevationOf = (item: any) => (Number(item?.elevation) || 0) + (placements?.get(item?.id)?.offset ?? 0)
  const previousSupport = addedItem?.trialSupport
  try {
    const snapped = snapItemToSurface({
      THREE,
      item: addedItem,
      items: runtime.appCtx.studioState.items,
      pixelsPerMeter: runtime.getPixelsPerMeter(),
      enabled: explicit || (runtime.isSnapEnabled() && runtime.appCtx.studioState.settings.snapSurfaces !== false),
      movingIds: movingIds,
      modelCache: surfaceModels,
      floorLevelOf,
      effectiveElevationOf,
      mountModel: (mountedModelItem: any, externalModel: any) =>
        runtime.externalModelRegistry.addExternalItemModel(
          mountedModelItem,
          externalModel,
          runtime.materialLoadOptionsForItem(mountedModelItem),
        ),
    })
    if (snapped && hasLevels && snapped.supportId) {
      addedItem.trialSupport = snapped.supportId
    } else if (snapped || previousSupport) {
      // 拖离台面回到地面（或本层无高差）：清除旧的支撑关联。
      delete addedItem.trialSupport
    }
    return snapped
  } finally {
    for (const surfaceModel of surfaceModels.values()) {
      surfaceModel && runtime.disposeObjectTree?.(surfaceModel)
    }
    surfaceModels.clear()
  }
}

export function duplicateSelection(runtime: StudioAppRuntime) {
  const duplicateSourceIdSet = new Set([
      ...(runtime.appCtx.selectedItem?.kind === 'item' ? [runtime.appCtx.selectedItem.id] : []),
      ...runtime.appCtx.selectedItems
        .filter((duplicateDrawingEntry: any) => duplicateDrawingEntry.kind === 'item')
        .map((duplicateDrawing: any) => duplicateDrawing.id),
    ]),
    duplicateItems = runtime.appCtx.studioState.items.filter(
      (filteredSceneItem) =>
        duplicateSourceIdSet.has(filteredSceneItem.id) && runtime.isPlanItemVisible(filteredSceneItem),
    )
  if (!duplicateItems.length) {
    runtime.showToast('请先选择要复制的灯具、家具或电器。')
    return
  }
  const undoSnapshot = runtime.captureUndoSnapshot(),
    duplicateOffset = (runtime.getPixelsPerMeter() || 100) * 0.12,
    duplicateClones = duplicateItems.map((sourceItem) => ({
      ...structuredClone(sourceItem),
      id: generateId('item'),
      x: sourceItem.x + duplicateOffset,
      y: sourceItem.y + duplicateOffset,
    }))
  remapCourtyardAttachments(duplicateItems, duplicateClones),
    duplicateClones.some((clonedItem) => clonedItem.trialSupport) && remapSupports(duplicateItems, duplicateClones),
    runtime.pushUndoEntry(duplicateClones),
    runtime.appCtx.studioState.items.push(...duplicateClones),
    runtime.validateSelectionChange(undoSnapshot) &&
      (runtime.applyPlacementChange(undoSnapshot),
      duplicateClones.length === 1
        ? runtime.selectSceneObject('item', duplicateClones[0].id)
        : ((runtime.appCtx.selectedItem = null),
          (runtime.appCtx.selectedItems = duplicateClones.map((clonedItem) => ({
            kind: 'item',
            id: clonedItem.id,
          })))),
      runtime.refreshScopeItems(
        runtime.classifySelectionScope(
          duplicateClones.map((clonedItemRecord) => ({
            kind: 'item',
            id: clonedItemRecord.id,
          })),
        ),
      ),
      runtime.markDocumentDirty(),
      runtime.syncStudioClipboardFacade(),
      runtime.showToast('已复制 ' + duplicateClones.length + ' 个物件。'))
}

export function collectSelectedPlanItems(runtime: StudioAppRuntime) {
  const planItemIdSet = new Set([
    ...(runtime.appCtx.selectedItem?.kind === 'item' ? [runtime.appCtx.selectedItem.id] : []),
    ...runtime.appCtx.selectedItems
      .filter((planDrawingEntry: any) => planDrawingEntry.kind === 'item')
      .map((planDrawing: any) => planDrawing.id),
  ])
  return runtime.appCtx.studioState.items.filter(
    (candidateSceneItem) => planItemIdSet.has(candidateSceneItem.id) && runtime.isPlanItemVisible(candidateSceneItem),
  )
}

export function mirrorSelection(runtime: StudioAppRuntime) {
  const selectedPlanItems = runtime.collectSelectedPlanItems()
  if (!selectedPlanItems.length) {
    runtime.showToast('请先选择要复制的灯具、家具或电器。')
    return
  }
  runtime.appCtx.clipboardItems = selectedPlanItems.map((mirroredSourceItem: any) =>
    structuredClone(mirroredSourceItem),
  )
  const activeFloor = runtime.getActiveFloor()
  ;(runtime.appCtx.clipboardSourceFloor = {
    id: activeFloor.id,
    originX: activeFloor.originX,
    originY: activeFloor.originY,
    offsetX: activeFloor.offsetX,
    offsetZ: activeFloor.offsetZ,
    rotation: activeFloor.rotation,
    scene: {
      calibration: structuredClone(runtime.appCtx.studioState.calibration),
    },
  }),
    (runtime.appCtx.pasteOffsetFactor = 0),
    runtime.syncStudioClipboardFacade(),
    runtime.showToast('已复制 ' + runtime.appCtx.clipboardItems.length + ' 个物件，按 ⌘/Ctrl+V 粘贴。')
}

export function rotateSelection(runtime: StudioAppRuntime) {
  if (!runtime.appCtx.clipboardItems.length) {
    runtime.showToast('暂无可粘贴的物件。')
    return
  }
  if (
    runtime.appCtx.clipboardItems.some(
      (validatedPlanItem: any) => validatedPlanItem.type === 'flooropening' || isCourtyardDrawing(validatedPlanItem),
    ) &&
    !runtime.ensureCalibrationReady()
  )
    return
  if (
    runtime.appCtx.activeLibraryCategory === 'courtyard' &&
    runtime.appCtx.clipboardItems.some((courtyardPlanItem: any) => !isCourtyardPlanItem(courtyardPlanItem))
  ) {
    runtime.showToast('庭院编辑中只能粘贴庭院对象，请先切换分类。')
    return
  }
  const every = runtime.appCtx.clipboardItems.every((planItemEntry: any) => lampItemTypeSet.has(planItemEntry.type))
  every && runtime.appCtx.activeLibraryCategory !== 'light'
    ? runtime.setAssetCategory('light')
    : !every && runtime.appCtx.activeLibraryCategory === 'light' && runtime.setAssetCategory('home')
  const undoSnapshot = runtime.captureUndoSnapshot()
  runtime.appCtx.pasteOffsetFactor += 1
  const selectionOffset = (runtime.getPixelsPerMeter() || 100) * 0.12 * runtime.appCtx.pasteOffsetFactor,
    movedClones = runtime.appCtx.clipboardItems.map((movedSourceItem: any) => ({
      ...structuredClone(movedSourceItem),
      id: generateId('item'),
      x: movedSourceItem.x + selectionOffset,
      y: movedSourceItem.y + selectionOffset,
      ...((movedSourceItem.type === 'flooropening' ||
        isCourtyardDrawing(movedSourceItem) ||
        movedSourceItem.courtyardGate) &&
      runtime.appCtx.clipboardSourceFloor &&
      runtime.appCtx.clipboardSourceFloor.id !== runtime.getActiveFloor().id
        ? {
            ...runtime.worldPointForFloor(
              movedSourceItem,
              runtime.appCtx.clipboardSourceFloor,
              runtime.getActiveFloor(),
            ),
            rotation:
              movedSourceItem.rotation +
              finite(runtime.appCtx.clipboardSourceFloor.rotation, 0) -
              finite(runtime.getActiveFloor().rotation, 0),
          }
        : {}),
      ...(lampItemTypeSet.has(movedSourceItem.type) &&
      !runtime.appCtx.studioState.lightGroups.some((lightGroup) => lightGroup.id === movedSourceItem.lightGroupId)
        ? {
            lightGroupId: runtime.getLightGroups().id,
          }
        : {}),
    }))
  remapCourtyardAttachments(runtime.appCtx.clipboardItems, movedClones),
    movedClones.some((clonedItem: any) => clonedItem.trialSupport) &&
      remapSupports(runtime.appCtx.clipboardItems, movedClones),
    runtime.pushUndoEntry(movedClones),
    runtime.appCtx.studioState.items.push(...movedClones),
    runtime.validateSelectionChange(undoSnapshot) &&
      (runtime.applyPlacementChange(undoSnapshot),
      movedClones.length === 1
        ? runtime.selectSceneObject('item', movedClones[0].id)
        : ((runtime.appCtx.selectedItem = null),
          (runtime.appCtx.selectedItems = movedClones.map((movedItem: any) => ({
            kind: 'item',
            id: movedItem.id,
          })))),
      runtime.refreshScopeItems(
        runtime.classifySelectionScope(
          movedClones.map((movedItemRecord: any) => ({
            kind: 'item',
            id: movedItemRecord.id,
          })),
        ),
      ),
      runtime.markDocumentDirty(),
      runtime.syncStudioClipboardFacade(),
      runtime.showToast('已粘贴 ' + movedClones.length + ' 个物件。'))
}
