/**
 * 场景里「按槽位批量套用主题」的薄层（上游 `material-theme-batches.js` 的本仓库口径）。
 *
 * 上游用顶点属性 `hbMaterialRole` 让一批合并网格在同一次 draw call 里按角色选色。
 * 本仓库的盒体/建筑网格本身就是「一份材质一个合并几何」（`scene/box-mesh.ts`），
 * 所以不需要顶点属性 —— 只需把**网格 → 槽位**的标记写在 `userData.hbMaterialSlot`
 * 上，然后由 :func:`applyMaterialThemeToTree` 统一套用。
 *
 * 为什么不按材质名猜：墙顶切面与墙身共用一份墙体材质的地方很多，按名字猜会把
 * 踢脚线一起刷成墙色。显式标槽位是唯一不会误伤的做法。
 */

import { isMaterialThemeSlot, type MaterialThemeSlotId, pickMaterialThemeSlot } from './material-theme-slots'
import type { MaterialThemeController } from './material-theme'

/**
 * 整块楼板这类「一块面可能对应多个槽」的材质：主槽没被主题覆盖时，退回备选槽。
 *
 * 现状：没有手工分区的户型只有一块整板，铺面类型（木地板 / 瓷砖）在文档里并不存在
 * （只有分区板带 `finish`）。所以整板同时声明 `floorWood` 与备选 `floorTile`，
 * 主题改哪个就跟着哪个，不会出现「选了瓷砖地面完全没反应」。
 */
function resolveThemeSlotForMaterial(
  material: any,
  fallbackSlot: MaterialThemeSlotId | null,
  controller: MaterialThemeController,
): MaterialThemeSlotId | null {
  const primary = material?.userData?.hbMaterialSlot
  const slot = isMaterialThemeSlot(primary) ? primary : fallbackSlot
  if (!slot || controller.hasSlotOverride(slot)) return slot
  const alternatives = material?.userData?.hbMaterialSlotAlternatives
  if (!Array.isArray(alternatives)) return slot
  for (const alternative of alternatives) {
    if (isMaterialThemeSlot(alternative) && controller.hasSlotOverride(alternative)) return alternative
  }
  return slot
}

/** 给网格（或几何组）标一个材质主题槽位。 */
export function tagMaterialThemeSlot<T>(object: T, slotId: MaterialThemeSlotId | null): T {
  const target = object as { userData?: Record<string, unknown> } | null
  if (target?.userData && slotId) target.userData.hbMaterialSlot = slotId
  return object
}

/** 读网格上标的槽位（材料上标的也认，便于共享材质只标一次）。 */
export function readMaterialThemeSlot(mesh: any): MaterialThemeSlotId | null {
  const fromMesh = mesh?.userData?.hbMaterialSlot
  if (isMaterialThemeSlot(fromMesh)) return fromMesh
  const material = Array.isArray(mesh?.material) ? mesh.material[0] : mesh?.material
  const fromMaterial = material?.userData?.hbMaterialSlot
  if (isMaterialThemeSlot(fromMaterial)) return fromMaterial
  // 多槽（合批）网格：按顶点属性 `hbMaterialRole` 选第一个角色。
  return pickMaterialThemeSlot(mesh, 0)
}

export interface MaterialThemeTreeResult {
  /** 真正被改写的材质数（同材质共享，只记一次）。 */
  applied: number
  /** 没有标槽位、因而被跳过的网格数。 */
  skipped: number
}

/**
 * 遍历整棵树，把主题套到所有标了槽位的材质上。
 *
 * 幂等：同一份材质（共享）只处理一次；切换主题后重新调用即可。
 * 调用方应在「场景重建」之后调用一次，或在主题变更后对现存树调用一次 + `requestFrame`。
 */
export function applyMaterialThemeToTree(
  three: any,
  root: any,
  controller: MaterialThemeController,
  palette?: Record<string, unknown> | null,
): MaterialThemeTreeResult {
  const result: MaterialThemeTreeResult = { applied: 0, skipped: 0 }
  if (!root) return result
  const seen = new Set<object>()
  root.traverse?.((object: any) => {
    if (!object?.isMesh && !object?.isInstancedMesh) return
    const materials = Array.isArray(object.material) ? object.material : [object.material]
    for (const material of materials) {
      if (!material) continue
      // 槽位**逐材质**判：墙体的材质数组是 `[隐藏遮罩, 墙面]`，只有第二份标了槽；
      // 只看 `materials[0]` 会把整面墙判成「没标槽位」而跳过（改了墙色没反应）。
      const materialSlot = material.userData?.hbMaterialSlot
      const fallbackSlot = isMaterialThemeSlot(materialSlot) ? materialSlot : readMaterialThemeSlot(object)
      const slot = resolveThemeSlotForMaterial(material, fallbackSlot, controller)
      if (!slot) {
        result.skipped += 1
        continue
      }
      if (seen.has(material)) continue
      seen.add(material)
      if (controller.applyToMaterial(three, material, slot, palette)) result.applied += 1
    }
  })
  return result
}

/** 收集树里所有已标槽位的材质（工作台预览与排障用）。 */
export function collectMaterialThemeMaterials(root: any): Map<MaterialThemeSlotId, Set<object>> {
  const collected = new Map<MaterialThemeSlotId, Set<object>>()
  root?.traverse?.((object: any) => {
    if (!object?.isMesh) return
    const slot = readMaterialThemeSlot(object)
    if (!slot) return
    const materials = Array.isArray(object.material) ? object.material : [object.material]
    let bucket = collected.get(slot)
    if (!bucket) {
      bucket = new Set()
      collected.set(slot, bucket)
    }
    for (const material of materials) if (material) bucket.add(material)
  })
  return collected
}
