import { type StudioAppRuntime } from '../app-runtime/contract'
import { describeDoorMaterials } from './door-materials'
import {
  buildCustomMaterialStyleRecord,
  customMaterialStyleId,
  materialStyleGroupFor,
  materialStylePresetFor,
  normalizeMaterialStyle,
  MATERIAL_STYLE_AUTO,
  registerCustomMaterialStyles,
  isMaterialStyleCapable,
  materialStyleAutoLabel,
  materialStyleLabel,
  materialStyleOptionsFor,
  materialStyleOptionsSignature,
  materialStylePresetSwatchColors,
} from './material'
import { normalizeMaterialSurfaceOverrides } from '../scene/payload/studio-scene-payload'
import { doorMaterialPartRolesForType, materialRoleLabel } from './model-material-roles'
import { materialThemeController } from './material-theme'
import { materialSlotGroupOf } from './material'
import { materialSlabLabel } from '../ui/naming'
import { materialSlotGroupView } from '../ui/asset-library'
import { domElement } from '@/studio/shared/util/dom'
import { syncHtmlRangeProgress as syncHtmlRangeProgress2 } from '@/studio/shared/util/range-progress'

/** 把当前物件的出图结果存成一档个人预设（同名同组覆盖）。 */
export function saveCurrentItemMaterialStyle(runtime: StudioAppRuntime, label: any) {
  const materialEditTarget = runtime.selectedMaterialEditTarget(),
    modelItem = materialEditTarget?.record
  if (!modelItem) return ''
  const modelType = runtime.materialEditModelType(modelItem, materialEditTarget.kind),
    presetGroup = materialStyleGroupFor(modelType)
  if (!presetGroup) return ''
  const materialSlotEntries =
    materialEditTarget.kind === 'door'
      ? describeDoorMaterials(runtime.backgroundSettings, modelItem)
      : runtime.externalModelRegistry.describeItemMaterials(modelItem, runtime.materialLoadOptionsForItem(modelItem))
  if (!materialSlotEntries) return ''
  const currentStyle = normalizeMaterialStyle(modelType, modelItem.materialStyle),
    customId = customMaterialStyleId(presetGroup, label),
    customRecord = buildCustomMaterialStyleRecord(
      customId,
      label,
      presetGroup,
      materialSlotEntries.map((slotEntry: any) => ({
        role: slotEntry.role,
        color: slotEntry.color || '#888888',
        roughness: slotEntry.roughness,
        metalness: slotEntry.metalness,

        slab: slotEntry.slab || '',
      })),
      materialStylePresetFor(modelType, currentStyle),
    )
  if (!customRecord) return ''
  const remainingRecords = runtime
    .loadCustomMaterialStyles()
    .filter((customStyleRecord: any) => customStyleRecord.id !== customId)
  const nextRecords = [...remainingRecords, customRecord]
  runtime.writeStoredCustomMaterialStyles(nextRecords),
    runtime.loadCustomMaterialStyles(),
    (runtime.appCtx.materialStyleOptionSignature = ''),
    (runtime.appCtx.materialSlotPanelSignature = '')

  runtime.setItemMaterialStyle(customId)
  return label
}

/** 删除一档个人预设； */
export function deleteCustomMaterialStyle(runtime: StudioAppRuntime, styleId: any) {
  if (!String(styleId).startsWith('custom:')) return
  const affectedItems = runtime.appCtx.studioState.items.filter((sceneItem) => sceneItem.materialStyle === styleId),
    affectedDoors = runtime.appCtx.studioState.doors.filter((sceneDoor) => sceneDoor.materialStyle === styleId)

  /**
   * 撤销快照要**先于**存储写入拍。
   *
   * 早期先写 localStorage 再 capture：撤销只把物件上的 `materialStyle` 还原，被删掉的
   * 个人预设本身回不来，于是「撤销」之后档位 id 指向一个不存在的预设（被
   * `normalizeMaterialStyle` 静默打回 `auto`），用户看到的是「撤销没用」。
   * 快照必须在写存储之前拍，撤销时连存储一起回滚。
   */
  const undoSnapshot = runtime.captureUndoSnapshot()
  const previousRecords = runtime.loadCustomMaterialStyles()
  const nextRecords = previousRecords.filter((customStyleRecord: any) => customStyleRecord.id !== styleId)
  runtime.writeStoredCustomMaterialStyles(nextRecords)
  runtime.loadCustomMaterialStyles()
  runtime.appCtx.materialStyleOptionSignature = ''

  if (!affectedItems.length && !affectedDoors.length) {
    runtime.appCtx.materialSlotPanelSignature = ''
    return
  }
  for (const affectedItem of affectedItems) delete affectedItem.materialStyle
  for (const affectedDoor of affectedDoors) delete affectedDoor.materialStyle
  runtime.applyPlacementChange(undoSnapshot),
    affectedItems.length && runtime.refreshScopeItems('items'),
    affectedDoors.length && runtime.refreshScopeItems('architecture'),
    runtime.markDocumentDirty()
}

/** 「应用到同类物件」：把当前物件的档位、逐槽颜色与表面参数复制给场景里同模型的其它物件。 */
export function applyMaterialToSameModelItems(runtime: StudioAppRuntime) {
  const materialEditTarget = runtime.selectedMaterialEditTarget(),
    modelItem = materialEditTarget?.record
  if (!modelItem) return 0
  const peerItems = runtime.materialSameModelPeerRecords(materialEditTarget)
  if (!peerItems.length) return 0
  const materialOverrides = modelItem.materialOverrides ? { ...modelItem.materialOverrides } : null,
    materialSurfaceOverrides = Object.keys(normalizeMaterialSurfaceOverrides(modelItem.materialSurfaceOverrides)).length
      ? normalizeMaterialSurfaceOverrides(modelItem.materialSurfaceOverrides)
      : null,
    materialStyle = modelItem.materialStyle || null
  const undoSnapshot = runtime.captureUndoSnapshot()
  for (const peerItem of peerItems)
    materialStyle ? (peerItem.materialStyle = materialStyle) : delete peerItem.materialStyle,
      materialOverrides ? (peerItem.materialOverrides = { ...materialOverrides }) : delete peerItem.materialOverrides,
      materialSurfaceOverrides
        ? (peerItem.materialSurfaceOverrides = { ...materialSurfaceOverrides })
        : delete peerItem.materialSurfaceOverrides
  return (
    (runtime.appCtx.materialSlotPanelSignature = ''),
    runtime.applyPlacementChange(undoSnapshot),
    runtime.refreshScopeItems(
      materialEditTarget.kind === 'door' ? 'architecture' : runtime.resolvePreviewScope(materialEditTarget.record),
    ),
    runtime.markDocumentDirty(),
    peerItems.length
  )
}

export function refreshScopeItems(runtime: StudioAppRuntime, scopeFilter = 'all') {
  runtime.refreshBackground(),
    runtime.refreshStudioUi(),
    runtime.refreshStudioView(),
    scopeFilter !== 'none' &&
      runtime.requestSceneRebuild({
        scope: scopeFilter,
      })
}

/** 场景里同款物件的其它数量（「应用到同类」的按钮状态与提示用）：家具按模型比，门按门型比。 */
export function materialSameModelPeerCount(runtime: StudioAppRuntime, target: any) {
  return runtime.materialSameModelPeerRecords(target).length
}

/** 材质编辑用的「模型类型」：家具取注册表里的模型类型，门就是 `door` —— 门的档位组与角色表都以 `door` 为键（门型差异由部件表处理，不另开模型类型）。 */
export function materialEditModelType(runtime: StudioAppRuntime, record: any, kind: any) {
  return kind === 'door' ? 'door' : runtime.externalModelRegistry.modelTypeForItem(record)
}

/** 当前选中对象里那一个「可做材质编辑」的：家具（GLB 模型）或门（户型洞口）。 */
export function selectedMaterialEditTarget(runtime: StudioAppRuntime) {
  const selectedObject = runtime.getSelectedObject()
  if (!selectedObject || !runtime.isSelectionAllowed(runtime.appCtx.selectedItem)) return null
  if (runtime.appCtx.selectedItem?.kind === 'item') return { kind: 'item', record: selectedObject }
  if (runtime.appCtx.selectedItem?.kind === 'door') return { kind: 'door', record: selectedObject }
  return null
}

/** 同款物件的其它成员：家具按 itemType 比，门按 **doorType** 比 —— 门的「同款」就是同一种门型（实木门与推拉门的部件都不一样，互相套用材质只会套出一堆无主的覆盖色）。 */
export function materialSameModelPeerRecords(runtime: StudioAppRuntime, target: any) {
  if (!target) return []
  if (target.kind === 'door') {
    const doorType = target.record?.doorType || 'solid'
    return runtime.appCtx.studioState.doors.filter(
      (sceneDoor) => sceneDoor.id !== target.record.id && (sceneDoor.doorType || 'solid') === doorType,
    )
  }
  const modelType = runtime.materialEditModelType(target.record, target.kind)
  if (!modelType) return []
  return runtime.appCtx.studioState.items.filter(
    (sceneItem) =>
      sceneItem !== target.record &&
      sceneItem?.id !== target.record?.id &&
      runtime.externalModelRegistry.modelTypeForItem(sceneItem) === modelType,
  )
}

/** 逐物件材质编辑的公共收尾：只调用一次 `captureUndoSnapshot`，改动为真才落撤销 / 重建。 */
export function commitItemMaterialEdit(runtime: StudioAppRuntime, mutationFunction: any) {
  const materialEditTarget = runtime.selectedMaterialEditTarget()
  if (!materialEditTarget) return false
  const undoSnapshot = runtime.captureUndoSnapshot()
  if (!mutationFunction(materialEditTarget.record, materialEditTarget.kind)) return false
  return (
    (runtime.appCtx.materialSlotPanelSignature = ''),
    runtime.applyPlacementChange(undoSnapshot),
    runtime.refreshScopeItems(
      materialEditTarget.kind === 'door' ? 'architecture' : runtime.resolvePreviewScope(materialEditTarget.record),
    ),
    runtime.markDocumentDirty(),
    true
  )
}

/** 写入 / 清除逐物件材质覆盖色。 */
/**
 * 一条面板行可能代表**多个 GLB 材质**：车辆按语义槽位归并后，同一行里颜色/参数一致的
 * 材质并成了一个色块（见 `VEHICLE_MATERIAL_SLOTS`）。写回时按色块展开成真实材质名列表，
 * 否则改色只会命中分格里的第一个材质。
 */
function materialSlotWriteTargets(slotEntries: any, materialName: any) {
  const slotEntry = Array.isArray(slotEntries)
    ? slotEntries.find((candidate: any) => candidate.name === materialName || candidate.members?.includes(materialName))
    : null
  const variant = slotEntry?.variants?.find(
    (candidate: any) => candidate.name === materialName || candidate.names?.includes(materialName),
  )
  return {
    names: variant?.names?.length ? variant.names : [materialName],
    hasAtlas: Boolean(variant ? variant.hasAtlas : slotEntry?.hasAtlas),
  }
}

export function setItemMaterialOverride(runtime: StudioAppRuntime, materialName: any, overrideColor: any) {
  runtime.commitItemMaterialEdit((modelItem: any) => {
    // 图集槽位不接受手动改色：颜色由整张 UV 图集提供，写进去只会把图集盖成一块纯色。
    const slotEntries = materialName
        ? runtime.externalModelRegistry.describeItemMaterials(modelItem, runtime.materialLoadOptionsForItem(modelItem))
        : null,
      writeTargets = materialName ? materialSlotWriteTargets(slotEntries, materialName) : { names: [], hasAtlas: false }
    if (materialName && writeTargets.hasAtlas) return false
    const previousOverrides =
        modelItem.materialOverrides &&
        typeof modelItem.materialOverrides == 'object' &&
        !Array.isArray(modelItem.materialOverrides)
          ? { ...modelItem.materialOverrides }
          : {},
      nextOverrides = { ...previousOverrides },
      isOverrideColor = typeof overrideColor == 'string' && /^#[0-9a-f]{6}$/i.test(overrideColor)
    if (!materialName) for (const overrideKey of Object.keys(nextOverrides)) delete nextOverrides[overrideKey]
    else if (isOverrideColor)
      for (const targetName of writeTargets.names) nextOverrides[targetName] = overrideColor.toLowerCase()
    else for (const targetName of writeTargets.names) delete nextOverrides[targetName]
    const touchedKeys = new Set([...Object.keys(previousOverrides), ...Object.keys(nextOverrides)])
    if (![...touchedKeys].some((touchedKey) => previousOverrides[touchedKey] !== nextOverrides[touchedKey]))
      return false
    const normalizedOverrides = Object.fromEntries(
      Object.entries(nextOverrides).sort(([keyA], [keyB]) => (keyA < keyB ? -1 : keyA > keyB ? 1 : 0)),
    )
    Object.keys(normalizedOverrides).length
      ? (modelItem.materialOverrides = normalizedOverrides)
      : delete modelItem.materialOverrides
    return true
  })
}

/** 写入 / 清除「材质风格」档位（`item.materialStyle`）。 */
export function setItemMaterialStyle(runtime: StudioAppRuntime, styleValue: any) {
  runtime.commitItemMaterialEdit((modelItem: any, materialEditTargetKind: any) => {
    const modelType = runtime.materialEditModelType(modelItem, materialEditTargetKind),
      previousStyle = normalizeMaterialStyle(modelType, modelItem.materialStyle),
      nextStyle = normalizeMaterialStyle(modelType, styleValue)
    if (nextStyle === previousStyle) return false
    nextStyle === MATERIAL_STYLE_AUTO ? delete modelItem.materialStyle : (modelItem.materialStyle = nextStyle)
    return true
  })
}

/** 「全部跟随主题」：档位与逐槽覆盖色一起清掉（面板上那颗按钮的语义就是全复位）。 */
export function resetItemMaterialAll(runtime: StudioAppRuntime) {
  runtime.commitItemMaterialEdit((modelItem: any, materialEditTargetKind: any) => {
    const modelType = runtime.materialEditModelType(modelItem, materialEditTargetKind),
      hasOverrides = Boolean(
        modelItem.materialOverrides &&
          typeof modelItem.materialOverrides == 'object' &&
          Object.keys(modelItem.materialOverrides).length,
      ),
      hasSurfaceOverrides = Boolean(
        Object.keys(normalizeMaterialSurfaceOverrides(modelItem.materialSurfaceOverrides)).length,
      ),
      hasMaterialStyle = normalizeMaterialStyle(modelType, modelItem.materialStyle) !== MATERIAL_STYLE_AUTO
    if (!hasOverrides && !hasSurfaceOverrides && !hasMaterialStyle) return false
    delete modelItem.materialOverrides, delete modelItem.materialSurfaceOverrides, delete modelItem.materialStyle
    return true
  })
}

/** 写入 / 清除某个槽位的表面参数覆盖（`item.materialSurfaceOverrides`）。 */
export function setItemMaterialSurfaceOverride(
  runtime: StudioAppRuntime,
  materialName: any,
  surfaceKey: any,
  surfaceValue: any,
) {
  if (!materialName || !['roughness', 'metalness'].includes(surfaceKey)) return
  runtime.commitItemMaterialEdit((modelItem: any) => {
    // 归并后的色块代表多个真实材质，参数要写到该格的全部材质上。
    const surfaceTargetNames = materialSlotWriteTargets(
        runtime.externalModelRegistry.describeItemMaterials(modelItem, runtime.materialLoadOptionsForItem(modelItem)),
        materialName,
      ).names,
      previousSurfaceOverrides = normalizeMaterialSurfaceOverrides(modelItem.materialSurfaceOverrides),
      isSurfaceNumber = typeof surfaceValue == 'number' && Number.isFinite(surfaceValue),
      nextSurfaceOverrides = { ...previousSurfaceOverrides }
    for (const targetName of surfaceTargetNames) {
      const previousSlotOverride = previousSurfaceOverrides[targetName] || {},
        nextSlotOverride = { ...previousSlotOverride }
      isSurfaceNumber
        ? (nextSlotOverride[surfaceKey] = Math.round(Math.min(1, Math.max(0, surfaceValue)) * 100) / 100)
        : delete nextSlotOverride[surfaceKey]
      Object.keys(nextSlotOverride).length
        ? (nextSurfaceOverrides[targetName] = nextSlotOverride)
        : delete nextSurfaceOverrides[targetName]
    }
    const normalizedSurfaceOverrides = normalizeMaterialSurfaceOverrides(nextSurfaceOverrides)
    if (JSON.stringify(normalizedSurfaceOverrides) === JSON.stringify(previousSurfaceOverrides)) return false
    return (
      Object.keys(normalizedSurfaceOverrides).length
        ? (modelItem.materialSurfaceOverrides = normalizedSurfaceOverrides)
        : delete modelItem.materialSurfaceOverrides,
      true
    )
  })
}

export function readStoredCustomMaterialStyles(runtime: StudioAppRuntime) {
  try {
    return JSON.parse(window.localStorage.getItem(runtime.MATERIAL_STYLE_CUSTOM_STORAGE_KEY) || '[]')
  } catch {
    return []
  }
}

/** 把存储里的个人预设装进档位表； */
export function loadCustomMaterialStyles(runtime: StudioAppRuntime) {
  const acceptedRecords = registerCustomMaterialStyles(runtime.readStoredCustomMaterialStyles())
  return acceptedRecords
}

/** 个人预设只装一次：档位表的查询是热路径（每次刷新面板都要走），不能每次读 localStorage。 */
export function ensureCustomMaterialStylesLoaded(runtime: StudioAppRuntime) {
  runtime.appCtx.areCustomMaterialStylesLoaded ||
    ((runtime.appCtx.areCustomMaterialStylesLoaded = true), runtime.loadCustomMaterialStyles())
}

export function writeStoredCustomMaterialStyles(runtime: StudioAppRuntime, records: any) {
  try {
    window.localStorage.setItem(runtime.MATERIAL_STYLE_CUSTOM_STORAGE_KEY, JSON.stringify(records))
  } catch {
    /* 存储写入是 best-effort：隐私模式 / 配额 / 序列化失败都不应影响本次渲染 */
  }
}

export function materialSlotPanelSignatureFor(runtime: StudioAppRuntime, modelItem: any, materialSlotEntries: any) {
  return [
    modelItem?.id || '',
    runtime.appCtx.sceneStyle,
    // 主题身份也算面板签名：应用 / 切换主题会改每个槽的实际显色，
    // 不参与签名的话已选物件的「材质属性」面板会停在旧颜色上。
    materialThemeController().contentSignature(),
    materialSlotEntries === null ? 'pending' : 'ready',
    JSON.stringify(modelItem?.materialOverrides || {}),
    JSON.stringify(normalizeMaterialSurfaceOverrides(modelItem?.materialSurfaceOverrides)),
    String(modelItem?.materialStyle || ''),
    runtime.appCtx.materialSlotGroupFilter,
    runtime.appCtx.materialStyleOptionSignature,
    materialSlotEntries ? materialSlotEntries.map((slotEntry: any) => slotEntry.name).join(',') : '',
  ].join('|')
}

/** 一枚色卡上排的 3–4 格调色板缩略。 */
export function materialStyleSwatchColors(
  runtime: StudioAppRuntime,
  preset: any,
  fallbackPalette: any,
  slotRoles: any,
  modelType?: string,
) {
  return materialStylePresetSwatchColors(preset, fallbackPalette || runtime.backgroundSettings(), {
    roles: slotRoles,
    // 必须带模型类型：`vanity` 的立式镜、`tv_standard` 的机身、`side-table` 的台面
    // 都是逐模型覆写，不带类型色卡只会画通用角色色，和实际出图对不上。
    modelType,
  })
}

/** 重建「材质风格」色卡条：档位表随模型类型变化（沙发是布艺 / 皮革组、柜类是木作组…），所以色卡不写死在标记里； */
export function syncMaterialStyleStrip(runtime: StudioAppRuntime, modelItem: any, modelType: any, slotRoles: any) {
  if (!runtime.materialStyleStripElement) return
  runtime.ensureCustomMaterialStylesLoaded()
  const presetOptions = isMaterialStyleCapable(modelType) ? materialStyleOptionsFor(modelType) : [],
    optionSignature = materialStyleOptionsSignature(modelType, slotRoles),
    itemPalette = runtime.backgroundSettings()
  if (optionSignature !== runtime.appCtx.materialStyleOptionSignature) {
    runtime.appCtx.materialStyleOptionSignature = optionSignature
    const chipFragment = document.createDocumentFragment(),
      autoChip = createMaterialStyleChip(
        MATERIAL_STYLE_AUTO,
        materialStyleAutoLabel(modelType),
        runtime.materialStyleSwatchColors(null, itemPalette, slotRoles, modelType),
        false,
      )
    chipFragment.append(autoChip)
    for (const presetOption of presetOptions)
      chipFragment.append(
        createMaterialStyleChip(
          presetOption.id,
          presetOption.label,
          runtime.materialStyleSwatchColors(presetOption, itemPalette, slotRoles, modelType),
          presetOption.id.startsWith('custom:'),
        ),
      )
    runtime.materialStyleStripElement.replaceChildren(chipFragment)
  }
  const selectedStyle = normalizeMaterialStyle(modelType, modelItem?.materialStyle)
  for (const styleChip of runtime.materialStyleStripElement.children) {
    const isActive = styleChip.dataset.materialStyleId === selectedStyle
    styleChip.classList.toggle('is-active', isActive),
      styleChip.setAttribute('aria-checked', String(isActive)),
      styleChip.setAttribute('tabindex', isActive ? '0' : '-1')
  }
  const hasPresets = presetOptions.length > 0
  runtime.materialStyleStripElement.hidden = !hasPresets
  runtime.materialStyleFieldElement && (runtime.materialStyleFieldElement.hidden = !hasPresets)
  runtime.materialStyleDeleteButton && (runtime.materialStyleDeleteButton.hidden = !selectedStyle.startsWith('custom:'))
}

/** 一枚色卡：上方调色板缩略，下方档位名。 */

/** 过滤后的槽位 + 当前可选的族（少于两族时不给筛选条，避免为 5 个槽位加一排芯片）。 */
export function renderMaterialSlotGroupChips(runtime: StudioAppRuntime, groupView: any) {
  if (!runtime.materialSlotGroupsElement) return
  if (!groupView.isFilterable) {
    ;(runtime.materialSlotGroupsElement.hidden = true), runtime.materialSlotGroupsElement.replaceChildren()
    return
  }
  const chipFragment = document.createDocumentFragment(),
    chipEntries = [{ id: '', label: '全部' }, ...groupView.groups]
  for (const chipEntry of chipEntries) {
    const groupChip = document.createElement('button')
    ;(groupChip.type = 'button'),
      (groupChip.className =
        'material-slot-group-chip' + (chipEntry.id === groupView.activeGroupId ? ' is-active' : '')),
      (groupChip.dataset.materialSlotGroup = chipEntry.id),
      (groupChip.textContent = chipEntry.label),
      groupChip.addEventListener('click', () => runtime.setMaterialSlotGroupFilter(chipEntry.id)),
      chipFragment.append(groupChip)
  }
  runtime.materialSlotGroupsElement.replaceChildren(chipFragment),
    (runtime.materialSlotGroupsElement.hidden = false),
    runtime.materialSlotGroupsElement.classList.toggle('is-filtering', Boolean(groupView.activeGroupId))
}

/** 切槽位筛选：清面板签名逼下一次刷新重画（筛选是纯展示状态，不进文档、不进撤销）。 */
export function setMaterialSlotGroupFilter(runtime: StudioAppRuntime, groupId: any) {
  groupId === runtime.appCtx.materialSlotGroupFilter ||
    ((runtime.appCtx.materialSlotGroupFilter = groupId),
    (runtime.appCtx.materialSlotPanelSignature = ''),
    runtime.refreshStudioUi())
}

/** 一行只读表面参数：粗糙 / 金属 / 透明 / 自发光。 */
export function materialSlotMetaText(_runtime: StudioAppRuntime, slotEntry: any) {
  const metaParts = ['粗糙 ' + slotEntry.roughness.toFixed(2), '金属 ' + slotEntry.metalness.toFixed(2)]
  slotEntry.slab && metaParts.push(materialSlabLabel(slotEntry.slab) + '整图')
  ;(slotEntry.transparent || slotEntry.opacity < 1) &&
    metaParts.push('透明 ' + Math.round(slotEntry.opacity * 100) + '%')
  slotEntry.emissive &&
    slotEntry.emissive !== '#000000' &&
    slotEntry.emissiveIntensity > 0 &&
    metaParts.push('自发光 ' + Math.round(slotEntry.emissiveIntensity * 100) + '%')
  return metaParts.join(' · ')
}

/** 门的材质部件表（部件顺序 `DOOR_MATERIAL_PARTS` / 各门型部件 / 部件索引）统一放在`materials/model-material-roles.ts`：运行时出图、材质面板与 CI 校验脚本共用同一份事实（门没有 GLB 可扫，槽位全靠这张表定义），门型增删部件时不会两边各… */

/** 门部件「跟随主题」时读的调色板键（返回色号）。 */
/** 门的逐部件材质 —— 出图与面板**同源**的那一份（改这里就等于同时改画面与检查面板）。 */
/** 画面上的门部件色：选中时叠一层主题 accent（沿用架构构件「选中即高亮」的老规矩），但**只叠一半** —— 从前的写法是把整扇门刷成 accent，于是编辑材质时画面上永远是一片高亮色，看不出自己改了什么（「选了风格没变化」）。 */
export function doorPartDisplayColor(
  _runtime: StudioAppRuntime,
  partMaterial: any,
  isSelected: boolean,
  themePalette: any,
) {
  const partColorValue = partMaterial?.colorValue
  if (!isSelected || typeof partColorValue !== 'number') return partColorValue
  const accentColor = themePalette?.accent
  if (typeof accentColor !== 'number') return partColorValue
  const mixChannel = (shift: number) => {
    const partChannel = (partColorValue >> shift) & 255,
      accentChannel = (accentColor >> shift) & 255
    return Math.round(partChannel + (accentChannel - partChannel) * 0.5)
  }
  return (mixChannel(16) << 16) | (mixChannel(8) << 8) | mixChannel(0)
}

/** 门部件材质 → `addArchitectureMesh` 的 options。 */
export function doorPartMeshOptions(_runtime: StudioAppRuntime, partMaterial: any, baseOptions: any) {
  if (!partMaterial) return baseOptions
  const meshOptions = { ...baseOptions }
  partMaterial.roughness !== undefined && (meshOptions.roughness = partMaterial.roughness)
  partMaterial.metalness !== undefined && (meshOptions.metalness = partMaterial.metalness)
  partMaterial.transparent &&
    ((meshOptions.transparent = true),
    (meshOptions.opacity = partMaterial.opacity),
    (meshOptions.depthWrite = partMaterial.depthWrite))
  partMaterial.emissiveValue !== undefined &&
    ((meshOptions.emissive = partMaterial.emissiveValue),
    (meshOptions.emissiveIntensity = partMaterial.emissiveIntensity ?? 0.5))
  return meshOptions
}

/** 门的「材质属性」槽位表：形状与 `loader.describeItemMaterials` 的输出一致，于是同一块面板 DOM、同一套写入函数与同一份色卡逻辑都能直接复用。 */
/** 同款门（同 doorType）的其它扇数：面板上「应用到同类」的可点状态。 */
export function doorMaterialPeerCount(runtime: StudioAppRuntime, doorRecord: any) {
  return runtime.materialSameModelPeerCount({ kind: 'door', record: doorRecord })
}

/** 重建「材质属性」面板的门版本：与 `renderMaterialSlotPanel` 共用色卡条 / 槽位行 / 动作按钮，只有槽位来源不同（门是程序化部件，家具是 GLB 材质槽）。 */
export function renderDoorMaterialPanel(runtime: StudioAppRuntime, doorRecord: any) {
  if (!runtime.materialFieldsElement || !runtime.materialSlotListElement || !doorRecord) return
  const doorPartRoles = doorMaterialPartRolesForType(doorRecord.doorType)
  runtime.materialFieldsElement.hidden = false
  runtime.syncMaterialStyleStrip(doorRecord, 'door', doorPartRoles)
  const materialSlotEntries = describeDoorMaterials(runtime.backgroundSettings, doorRecord),
    panelSignature = runtime.materialSlotPanelSignatureFor(doorRecord, materialSlotEntries)
  if (panelSignature === runtime.appCtx.materialSlotPanelSignature) return
  runtime.appCtx.materialSlotPanelSignature = panelSignature
  runtime.appCtx.isMaterialSlotPanelPending = false

  for (const expandedSlotName of [...runtime.appCtx.expandedMaterialSurfaceSlots])
    materialSlotEntries.some((slotEntry) => slotEntry.name === expandedSlotName) ||
      runtime.appCtx.expandedMaterialSurfaceSlots.delete(expandedSlotName)
  const overrideCount = materialSlotEntries.filter((slotEntry) => Boolean(slotEntry.overrideColor)).length,
    surfaceOverrideCount = materialSlotEntries.filter((slotEntry) => Boolean(slotEntry.surfaceOverride)).length,
    doorMaterialStyle = normalizeMaterialStyle('door', doorRecord.materialStyle),
    hasMaterialStyle = doorMaterialStyle !== MATERIAL_STYLE_AUTO,
    peerCount = runtime.doorMaterialPeerCount(doorRecord),
    groupView = materialSlotGroupView(runtime.appCtx, materialSlotEntries)
  runtime.materialSummaryElement.textContent =
    (hasMaterialStyle ? materialStyleLabel('door', doorMaterialStyle) + ' · ' : '') +
    materialSlotEntries.length +
    ' 个材质部件 · ' +
    runtime.materialCoverageSummary(overrideCount, surfaceOverrideCount)
  ;(runtime.materialResetAllButton.disabled = !overrideCount && !surfaceOverrideCount && !hasMaterialStyle),
    (runtime.materialSavePresetButton.disabled = false),
    (runtime.materialApplySameButton.disabled = !peerCount),
    (runtime.materialApplySameButton.title = peerCount
      ? '把当前档位与逐部件改动复制给其它 ' + peerCount + ' 扇同款门'
      : '场景里没有其它同款门')
  runtime.renderMaterialSlotGroupChips(groupView)
  const slotRowFragment = document.createDocumentFragment()
  for (const slotEntry of groupView.visibleSlotEntries) slotRowFragment.append(runtime.createMaterialSlotRow(slotEntry))
  if (!groupView.visibleSlotEntries.length) {
    const emptyElement = document.createElement('p')
    ;(emptyElement.className = 'material-slot-empty'),
      (emptyElement.textContent = '这一族里没有部件。'),
      slotRowFragment.append(emptyElement)
  }
  runtime.materialSlotListElement.replaceChildren(slotRowFragment)
}

/** 重建「材质属性」检查面板：先给「材质风格」预设下拉（选一档 = 整套角色换料），再列出选中物件的每个 GLB 材质槽位 → 角色 → 当前显色与表面。 */
export function renderMaterialSlotPanel(runtime: StudioAppRuntime, modelItem: any) {
  if (!runtime.materialFieldsElement || !runtime.materialSlotListElement) return
  const hasExternalModel = Boolean(modelItem && runtime.externalModelRegistry.hasExternalModelForItem(modelItem))
  runtime.materialFieldsElement.hidden = !hasExternalModel
  if (!hasExternalModel) {
    ;(runtime.appCtx.materialSlotPanelSignature = ''),
      (runtime.appCtx.materialStyleOptionSignature = ''),
      runtime.materialSlotListElement.replaceChildren()
    return
  }
  const itemModelType = runtime.externalModelRegistry.modelTypeForItem(modelItem)

  const materialSlotEntries = runtime.externalModelRegistry.describeItemMaterials(
      modelItem,
      runtime.materialLoadOptionsForItem(modelItem),
    ),
    slotRoles = materialSlotEntries ? materialSlotEntries.map((slotEntry: any) => slotEntry.role) : null
  runtime.syncMaterialStyleStrip(modelItem, itemModelType, slotRoles)
  const panelSignature = runtime.materialSlotPanelSignatureFor(modelItem, materialSlotEntries)
  if (panelSignature === runtime.appCtx.materialSlotPanelSignature) return
  runtime.appCtx.materialSlotPanelSignature = panelSignature
  if (!materialSlotEntries) {
    ;(runtime.appCtx.isMaterialSlotPanelPending = true),
      (runtime.materialSummaryElement.textContent = '模型加载中，稍后自动刷新…'),
      runtime.materialSlotListElement.replaceChildren(),
      (runtime.materialResetAllButton.disabled = true),
      (runtime.materialSavePresetButton.disabled = true),
      (runtime.materialApplySameButton.disabled = true),
      runtime.materialSlotGroupsElement && (runtime.materialSlotGroupsElement.hidden = true)
    return
  }
  runtime.appCtx.isMaterialSlotPanelPending = false

  for (const expandedSlotName of [...runtime.appCtx.expandedMaterialSurfaceSlots])
    materialSlotEntries.some((slotEntry: any) => slotEntry.name === expandedSlotName) ||
      runtime.appCtx.expandedMaterialSurfaceSlots.delete(expandedSlotName)
  const overrideCount = materialSlotEntries.reduce(
      (count: number, slotEntry: any) =>
        count +
        (Array.isArray(slotEntry.variants) && slotEntry.variants.length
          ? slotEntry.variants.filter((slotVariant: any) => Boolean(slotVariant.overrideColor)).length
          : Number(Boolean(slotEntry.overrideColor))),
      0,
    ),
    surfaceOverrideCount = materialSlotEntries.reduce(
      (count: number, slotEntry: any) =>
        count +
        (Array.isArray(slotEntry.variants) && slotEntry.variants.length
          ? slotEntry.variants.filter((slotVariant: any) => Boolean(slotVariant.surfaceOverride)).length
          : Number(Boolean(slotEntry.surfaceOverride))),
      0,
    ),
    itemMaterialStyle = normalizeMaterialStyle(itemModelType, modelItem?.materialStyle),
    hasMaterialStyle = itemMaterialStyle !== MATERIAL_STYLE_AUTO,
    peerCount = runtime.materialSameModelPeerCount({ kind: 'item', record: modelItem }),
    groupView = materialSlotGroupView(runtime.appCtx, materialSlotEntries)
  runtime.materialSummaryElement.textContent =
    (hasMaterialStyle ? materialStyleLabel(itemModelType, itemMaterialStyle) + ' · ' : '') +
    materialSlotEntries.length +
    ' 个材质槽位 · ' +
    runtime.materialCoverageSummary(overrideCount, surfaceOverrideCount)
  ;(runtime.materialResetAllButton.disabled = !overrideCount && !surfaceOverrideCount && !hasMaterialStyle),
    (runtime.materialSavePresetButton.disabled = false),
    (runtime.materialApplySameButton.disabled = !peerCount),
    (runtime.materialApplySameButton.title = peerCount
      ? '把当前档位与逐槽改动复制给其它 ' + peerCount + ' 件同模型物件'
      : '场景里没有其它同模型物件')
  runtime.renderMaterialSlotGroupChips(groupView)
  const showGroupLabels = !groupView.activeGroupId && groupView.isFilterable && materialSlotEntries.length >= 8,
    slotRowFragment = document.createDocumentFragment()
  let lastGroupId = ''
  for (const slotEntry of groupView.visibleSlotEntries) {
    const slotGroup = materialSlotGroupOf(slotEntry)
    if (showGroupLabels && slotGroup.id !== lastGroupId) {
      lastGroupId = slotGroup.id
      const groupLabelElement = document.createElement('div')
      ;(groupLabelElement.className = 'material-slot-group-label'),
        (groupLabelElement.textContent = slotGroup.label),
        slotRowFragment.append(groupLabelElement)
    }
    slotRowFragment.append(runtime.createMaterialSlotRow(slotEntry))
  }
  if (!groupView.visibleSlotEntries.length) {
    const emptyElement = document.createElement('p')
    ;(emptyElement.className = 'material-slot-empty'),
      (emptyElement.textContent = '这一族里没有槽位。'),
      slotRowFragment.append(emptyElement)
  }
  runtime.materialSlotListElement.replaceChildren(slotRowFragment)
}

/** 一行覆盖情况的说法：颜色改了几处、表面参数改了几处，都没改就说跟随主题。 */
export function materialCoverageSummary(_runtime: StudioAppRuntime, overrideCount: any, surfaceOverrideCount: any) {
  const changeParts: any[] = []
  overrideCount && changeParts.push('改色 ' + overrideCount)
  surfaceOverrideCount && changeParts.push('改参数 ' + surfaceOverrideCount)
  return changeParts.length ? changeParts.join(' · ') : '全部跟随主题'
}

/** 一条槽位行：左边角色 / 槽位号 / GLB 名，右边色块 + 十六进制 + 参数 + 复位。 */
export function createMaterialSlotRow(runtime: StudioAppRuntime, slotEntry: any) {
  /**
   * 归并行（车辆语义槽位）里一个色块可能代表多个 GLB 材质：
   * 主控件绑第一格，其余分格各出一组小色块，写回按分格展开（见 `materialSlotWriteTargets`）。
   */
  const slotVariants = Array.isArray(slotEntry.variants) && slotEntry.variants.length ? slotEntry.variants : null,
    primaryVariant = slotVariants?.[0] || slotEntry,
    /** 控件上的写入键：分格里第一个真实材质名（`setItemMaterialOverride` 会展开整格）。 */
    slotWriteName = primaryVariant.name || slotEntry.name,
    displayedColor = (slotEntry.overrideColor || slotEntry.color || '#000000').toLowerCase(),
    surfaceOverride = slotEntry.surfaceOverride || null,
    hasOverride = Boolean(slotEntry.overrideColor),
    hasSurfaceOverride = Boolean(surfaceOverride),
    isSurfaceExpanded = runtime.appCtx.expandedMaterialSurfaceSlots.has(slotEntry.name),
    slotRow = document.createElement('div'),
    slotLineElement = document.createElement('div'),
    slotTextElement = document.createElement('span'),
    roleElement = document.createElement('span'),
    nameElement = document.createElement('span'),
    slabBadgeElement = document.createElement('span'),
    atlasBadgeElement = document.createElement('span'),
    controlsElement = document.createElement('span'),
    colorInputElement = document.createElement('input'),
    hexInputElement = document.createElement('input'),
    surfaceToggleButton = document.createElement('button'),
    resetButtonElement = document.createElement('button')
  return (
    (slotRow.className =
      'material-slot' + (hasOverride ? ' is-overridden' : '') + (hasSurfaceOverride ? ' has-surface-override' : '')),
    (slotRow.dataset.materialSlot = slotEntry.name),
    (slotRow.title = runtime.materialSlotMetaText(slotEntry)),
    (slotLineElement.className = 'material-slot-line'),
    (slotTextElement.className = 'material-slot-text'),
    (roleElement.className = 'material-slot-role'),
    (roleElement.textContent =
      (slotEntry.label || materialRoleLabel(slotEntry.role)) +
      (Number.isFinite(slotEntry.slot) ? ' · #' + slotEntry.slot : '')),
    (nameElement.className = 'material-slot-name'),
    (nameElement.textContent =
      Array.isArray(slotEntry.members) && slotEntry.members.length > 1
        ? slotEntry.members.join(' / ')
        : slotEntry.name),
    (nameElement.title =
      (Array.isArray(slotEntry.members) && slotEntry.members.length ? slotEntry.members.join(' / ') : slotEntry.name) +
      (slotEntry.fromPalette ? '（跟随主题调色板）' : '（沿用模型自带颜色）')),
    (slabBadgeElement.className = 'material-slot-slab'),
    (slabBadgeElement.textContent = materialSlabLabel(slotEntry.slab)),
    (slabBadgeElement.title =
      materialSlabLabel(slotEntry.slab) + '整图：这一槽会贴一张自带的石材纹路（颜色仍可调，纹路不受影响）'),
    slotEntry.slab || (slabBadgeElement.hidden = true),
    /**
     * 图集槽位：颜色是贴图烘焙出来的（车漆 / 玻璃 / 尾灯 / 轮毂都在同一张 UV 图集里），
     * 换一个纯色只会把整张图集盖掉 —— 所以这里**不给改色**，只留表面参数。
     */
    (atlasBadgeElement.className = 'material-slot-slab'),
    (atlasBadgeElement.textContent = '图集'),
    (atlasBadgeElement.title =
      '该槽位的颜色由模型自带的 UV 图集贴图提供（车漆 / 玻璃 / 灯组等都在同一张图上），' +
      '改色会覆盖整张图集，因此只开放粗糙度与金属度'),
    slotEntry.hasAtlas || (atlasBadgeElement.hidden = true),
    (controlsElement.className = 'material-slot-controls'),
    (colorInputElement.type = 'color'),
    (colorInputElement.className = 'material-slot-color'),
    (colorInputElement.dataset.materialSlotColor = slotWriteName),
    (colorInputElement.value = displayedColor),
    (colorInputElement.disabled = Boolean(slotEntry.hasAtlas)),
    (colorInputElement.title = slotEntry.hasAtlas
      ? '该槽位颜色来自模型自带图集，不能改色；可展开「参数」调粗糙度 / 金属度'
      : '点开取色器给这个槽位指定颜色；改完写进当前物件'),
    (hexInputElement.type = 'text'),
    (hexInputElement.className = 'material-slot-hex'),
    (hexInputElement.dataset.materialSlotHex = slotWriteName),
    (hexInputElement.value = displayedColor),
    (hexInputElement.spellcheck = false),
    (hexInputElement.maxLength = 7),
    (hexInputElement.disabled = Boolean(slotEntry.hasAtlas)),
    (hexInputElement.title = slotEntry.hasAtlas
      ? '该槽位颜色来自模型自带图集，不能改色'
      : '可以直接粘贴十六进制色值，回车或离开输入框生效'),
    (surfaceToggleButton.type = 'button'),
    (surfaceToggleButton.className = 'material-slot-surface-toggle'),
    (surfaceToggleButton.dataset.materialSlotSurfaceToggle = slotEntry.name),
    surfaceToggleButton.setAttribute('aria-expanded', String(isSurfaceExpanded)),
    (surfaceToggleButton.textContent = hasSurfaceOverride ? '参数 •' : '参数'),
    (surfaceToggleButton.title = '调整该槽位的粗糙度与金属度（当前 ' + runtime.materialSlotMetaText(slotEntry) + '）'),
    (resetButtonElement.type = 'button'),
    (resetButtonElement.className = 'material-slot-reset'),
    (resetButtonElement.dataset.materialSlotReset = slotWriteName),
    (resetButtonElement.textContent = '↺'),
    (resetButtonElement.disabled = !hasOverride || Boolean(slotEntry.hasAtlas)),
    (resetButtonElement.title = slotEntry.hasAtlas
      ? '该槽位颜色来自模型自带图集，没有可清除的手动颜色'
      : hasOverride
        ? '清除该槽位的手动颜色'
        : '该槽位当前就跟随主题'),
    controlsElement.append(colorInputElement, hexInputElement, surfaceToggleButton, resetButtonElement),
    slotTextElement.append(roleElement, nameElement, slabBadgeElement, atlasBadgeElement),
    slotLineElement.append(slotTextElement, controlsElement),
    slotRow.append(slotLineElement),
    slotVariants &&
      slotVariants.length > 1 &&
      slotRow.append(createMaterialSlotVariantList(runtime, slotVariants.slice(1))),
    slotRow.append(createMaterialSlotSurfacePanel(slotEntry, isSurfaceExpanded)),
    slotRow
  )
}

/**
 * 归并行里的其余色块：一行「灯罩与灯组」里前灯罩是白的、尾灯罩是红的、灯组外壳是暗的，
 * 三格各自一格色块，改哪格只写哪格里的材质（不会把尾灯刷成前灯色）。
 */
export function createMaterialSlotVariantList(runtime: StudioAppRuntime, slotVariants: any[]) {
  const variantListElement = domElement(document, 'div', 'material-slot-variants')
  for (const slotVariant of slotVariants) {
    const variantElement = document.createElement('span'),
      variantNameElement = document.createElement('span'),
      variantColorInput = document.createElement('input'),
      variantHexInput = document.createElement('input'),
      variantColor = (slotVariant.overrideColor || slotVariant.color || '#000000').toLowerCase(),
      variantAtlas = Boolean(slotVariant.hasAtlas),
      variantWriteName = slotVariant.name
    ;(variantElement.className = 'material-slot-variant' + (slotVariant.overrideColor ? ' is-overridden' : '')),
      (variantNameElement.className = 'material-slot-variant-name'),
      (variantNameElement.textContent = slotVariant.names?.join(' / ') || variantWriteName),
      (variantNameElement.title =
        (slotVariant.names?.join(' / ') || variantWriteName) + ' · ' + runtime.materialSlotMetaText(slotVariant)),
      (variantColorInput.type = 'color'),
      (variantColorInput.className = 'material-slot-color'),
      (variantColorInput.dataset.materialSlotColor = variantWriteName),
      (variantColorInput.value = variantColor),
      (variantColorInput.disabled = variantAtlas),
      (variantColorInput.title = variantAtlas
        ? '该格颜色来自模型自带图集，不能改色'
        : '点开取色器改这一格的颜色（只会写到这一格里的材质）'),
      (variantHexInput.type = 'text'),
      (variantHexInput.className = 'material-slot-hex'),
      (variantHexInput.dataset.materialSlotHex = variantWriteName),
      (variantHexInput.value = variantColor),
      (variantHexInput.spellcheck = false),
      (variantHexInput.maxLength = 7),
      (variantHexInput.disabled = variantAtlas),
      (variantHexInput.title = variantAtlas ? '该格颜色来自模型自带图集，不能改色' : '直接填十六进制色值'),
      variantElement.append(variantNameElement, variantColorInput, variantHexInput),
      variantListElement.append(variantElement)
  }
  return variantListElement
}

export function createMaterialSlotSurfacePanel(slotEntry: any, isSurfaceExpanded: any) {
  const surfacePanelElement = domElement(document, 'div', 'material-slot-surface')
  surfacePanelElement.dataset.materialSlotSurface = slotEntry.name
  surfacePanelElement.hidden = !isSurfaceExpanded
  for (const surfaceField of [
    { key: 'roughness', label: '粗糙度', value: slotEntry.roughness },
    { key: 'metalness', label: '金属度', value: slotEntry.metalness },
  ]) {
    const fieldLabelElement = document.createElement('label'),
      rangeInputElement = document.createElement('input'),
      outputElement = document.createElement('output')
    ;(fieldLabelElement.className = 'material-slot-surface-field'),
      (fieldLabelElement.textContent = surfaceField.label),
      (rangeInputElement.type = 'range'),
      (rangeInputElement.min = '0'),
      (rangeInputElement.max = '1'),
      (rangeInputElement.step = '0.01'),
      (rangeInputElement.value = String(Math.min(1, Math.max(0, Number(surfaceField.value) || 0)))),
      (rangeInputElement.dataset.materialSlotSurfaceKey = surfaceField.key),
      (rangeInputElement.dataset.materialSlotSurfaceName = slotEntry.name),
      /* 统一滑条观感（几何/配色）由 main.css 的 `hos-range-ui` 提供，本处不再写几何。 */
      rangeInputElement.classList.add('hos-range-ui'),
      (outputElement.textContent = Number(rangeInputElement.value).toFixed(2)),
      /* 自绘轨道靠 `--progress-pct` 铺左侧金色段：初值先写一次，否则整条都是灰槽。 */
      syncHtmlRangeProgress2(rangeInputElement),
      fieldLabelElement.append(rangeInputElement, outputElement),
      surfacePanelElement.append(fieldLabelElement)
  }
  const surfaceResetButton = document.createElement('button')
  return (
    (surfaceResetButton.type = 'button'),
    (surfaceResetButton.className = 'material-slot-surface-reset'),
    (surfaceResetButton.dataset.materialSlotSurfaceReset = slotEntry.name),
    (surfaceResetButton.textContent = '跟随档位（清除这两项改动）'),
    surfacePanelElement.append(surfaceResetButton),
    surfacePanelElement
  )
}

export function createMaterialStyleChip(styleId: any, styleLabel: any, swatchColors: any, isCustom: any) {
  const styleChip = document.createElement('button'),
    swatchStrip = document.createElement('span'),
    labelElement = document.createElement('span')
  return (
    (styleChip.type = 'button'),
    (styleChip.className = 'material-style-chip' + (isCustom ? ' is-custom' : '')),
    (styleChip.dataset.materialStyleId = styleId),
    styleChip.setAttribute('role', 'radio'),
    styleChip.setAttribute('aria-checked', 'false'),
    styleChip.setAttribute('tabindex', '-1'),
    (styleChip.title = styleLabel + (isCustom ? '（个人预设）' : '')),
    (swatchStrip.className = 'material-style-chip-swatches'),
    swatchStrip.append(
      ...swatchColors.map((swatchColor: any) => {
        const swatchCell = document.createElement('i')
        return ((swatchCell.style.background = swatchColor), swatchCell)
      }),
    ),
    (labelElement.className = 'material-style-chip-label'),
    (labelElement.textContent = styleLabel),
    styleChip.append(swatchStrip, labelElement),
    styleChip
  )
}
