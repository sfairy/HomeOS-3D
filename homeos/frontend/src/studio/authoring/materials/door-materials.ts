import {
  doorMaterialPartIndex,
  doorMaterialPartRolesForType,
  resolveMaterialPaletteColor,
} from './model-material-roles'
import {
  MATERIAL_STYLE_AUTO,
  materialStylePaletteColors,
  materialStyleRecipeFor,
  normalizeMaterialStyle,
} from './material'
import { normalizeMaterialOverrides, normalizeMaterialSurfaceOverrides } from '../scene/payload/studio-scene-payload'
import { materialThemeSlotBaseColor, hexToColor } from './material-theme-slots'
import { materialThemeController } from './material-theme'
import { type DoorPartMaterial } from '../app-types'

export function resolveDoorPartMaterials(doorRecord: any, themePalette: any): Record<string, DoorPartMaterial> {
  const doorType = doorRecord?.doorType || 'solid',
    doorStyleId = normalizeMaterialStyle('door', doorRecord?.materialStyle),
    doorPalette = {
      ...themePalette,
      ...materialStylePaletteColors('door', doorStyleId),
    }
  doorStyleId !== MATERIAL_STYLE_AUTO && (doorPalette.materialStyle = doorStyleId)
  const overrideColors = normalizeMaterialOverrides(doorRecord?.materialOverrides) || {},
    surfaceOverrides = normalizeMaterialSurfaceOverrides(doorRecord?.materialSurfaceOverrides),
    partMaterials: Record<string, DoorPartMaterial> = {}
  for (const role of doorMaterialPartRolesForType(doorType)) {
    const partIndex = doorMaterialPartIndex(role),
      materialName = 'door-material-' + partIndex,
      styleRecipe = materialStyleRecipeFor('door', materialName, doorPalette, partIndex),
      overrideColor = overrideColors[materialName],
      overrideColorValue = overrideColor ? Number.parseInt(overrideColor.slice(1), 16) : undefined,
      slotSurfaceOverride = surfaceOverrides[materialName] || {}
    partMaterials[role] = {
      role,
      materialName,
      /** 画面用的色号：逐门覆盖色 > 档位配方 > 主题键。 */
      colorValue:
        overrideColorValue !== undefined
          ? overrideColorValue
          : (styleRecipe?.colorValue ?? doorPartThemeColor(doorType, role, doorPalette)),
      overrideColor: overrideColor || '',

      roughness: slotSurfaceOverride.roughness ?? styleRecipe?.roughness,
      metalness: slotSurfaceOverride.metalness ?? styleRecipe?.metalness,
      transparent: styleRecipe?.transparent === true,
      opacity: styleRecipe?.opacity ?? 1,
      depthWrite: styleRecipe?.depthWrite !== false,
      emissiveValue: styleRecipe?.emissiveValue,
      emissiveIntensity: styleRecipe?.emissiveIntensity,
    }
  }
  return partMaterials
}

export function describeDoorMaterials(backgroundSettings: () => any, doorRecord: any) {
  const themePalette = backgroundSettings(),
    partMaterials = resolveDoorPartMaterials(doorRecord, themePalette),
    surfaceOverrides = normalizeMaterialSurfaceOverrides(doorRecord?.materialSurfaceOverrides)
  return doorMaterialPartRolesForType(doorRecord?.doorType).map((role) => {
    const partMaterial = partMaterials[role]
    return {
      name: partMaterial.materialName,
      role,
      roleSource: 'role-table',
      slot: doorMaterialPartIndex(role),
      /** 门永远由角色表出图：没有「沿用模型自带色」这种情况。 */
      fromPalette: true,
      color: '#' + (partMaterial.colorValue & 0xffffff).toString(16).padStart(6, '0'),
      roughness: partMaterial.roughness ?? 0.58,
      metalness: partMaterial.metalness ?? 0.08,
      transparent: partMaterial.transparent === true,
      opacity: partMaterial.opacity ?? 1,
      emissive: '',
      emissiveIntensity: 0,
      depthWrite: partMaterial.depthWrite !== false,
      overrideColor: partMaterial.overrideColor,
      surfaceOverride: surfaceOverrides[partMaterial.materialName] || null,
      slab: '',
    }
  })
}

/**
 * 门的部件在材质主题里「跟哪个槽」。
 *
 * 只有门框 / 门扇 / 收边跟随门窗槽：玻璃有自己的透明配方，五金 / 卷帘 / 帘片
 * 分别由 `metal` / `rollerCurtain` / `rollerSlat` 调色板键与档位配方决定，
 * 强行跟着门色会把把手和帘片一起刷成门板色。
 */
const DOOR_ROLES_FOLLOWING_THEME_SLOT: ReadonlySet<string> = new Set(['frame', 'door', 'trim'])

export function doorPartThemeColor(doorType: string, role: string, palette: any) {
  /** 入户门与入户子母门共用一套深色门扇 + 浅色五金。 */
  const isEntryDoor = doorType === 'entry' || doorType === 'entry-child-mother'
  /**
   * 材质主题优先于调色板键：用户在工作台里给「室内门与门套 / 入户门」选的颜色
   * 必须真的落到门上。门的几何是程序化拼出来的、不走 GLB 材质流水线，
   * 主题的 `applyToMaterial` 永远不会碰到它 —— 只能在这里取一次。
   * 逐门档位（`DOOR_STYLES`）在调用方更靠前，仍会盖住这里（主题 < 单件档位）。
   */
  if (DOOR_ROLES_FOLLOWING_THEME_SLOT.has(role)) {
    const doorSlotId = isEntryDoor ? 'entryDoor' : 'interiorDoor'
    const themeController = materialThemeController()
    if (themeController.hasSlotOverride(doorSlotId)) {
      const themedColor = hexToColor(themeController.resolveSlot(doorSlotId, palette).color)
      if (themedColor !== null) return themedColor
    }
  }
  const themeKeys = {
    frame:
      doorType === 'solid' || doorType === 'frame-only'
        ? ['solidDoorFrame', 'doorFrame', 'frame']
        : isEntryDoor
          ? ['entryDoorFrame', 'doorFrame', 'frame']
          : ['doorFrame', 'frame'],
    door: isEntryDoor ? ['furnitureDark'] : ['doorLeaf'],
    glass: ['glass'],
    metal: isEntryDoor ? ['furnitureLight'] : ['furnitureDark'],
    shutter: ['rollerCurtain', 'furnitureSoft'],
    slat: ['rollerSlat', 'furnitureDark'],
    trim: ['furnitureSoft', 'furnitureDark'],
  }[role]
  if (!themeKeys) return resolveMaterialPaletteColor(palette, 'furniture')

  for (const themeKey of themeKeys) {
    const colorValue = palette?.[themeKey]
    if (typeof colorValue === 'number') return colorValue
  }
  // 主题槽兜底：调色板里没有门的专属键时，用材质主题的 `interiorDoor` / `entryDoor`
  // 基底色，而不是笼统的家具色 —— 否则门窗永远不跟材质主题走。
  return (
    materialThemeDoorColor(isEntryDoor ? 'entryDoor' : 'interiorDoor') ??
    resolveMaterialPaletteColor(palette, themeKeys[themeKeys.length - 1])
  )
}

/** 主题槽基底色 → number（供程序化门几何使用）。 */
function materialThemeDoorColor(slotId: 'interiorDoor' | 'entryDoor'): number | null {
  const value = materialThemeSlotBaseColor(slotId)
  return Number.isFinite(value) ? value : null
}
