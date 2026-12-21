import type { ItemModelFamily } from './_types'
import { buildBath } from './sanitary'
import { buildBoiler } from './sanitary'
import { buildBathHeater } from './sanitary'
import { buildLightingGlass } from './sanitary'
import { buildShowerBasin } from './sanitary'
import { buildLiving } from './living'
import { buildKitchen } from './rooms'
import { buildMediaBath } from './rooms'
import { buildWorkspace } from './rooms'
import { buildDecor } from './rooms'
import { buildStorageLower } from './storage'
import { buildStorageUpper } from './storage'
import { buildMisc } from './support-item-builders'
import { buildLaundry } from './support-item-builders'
import { buildClimateSecurity } from './support-item-builders'
import { buildWaterTea } from './support-item-builders'
export type { StudioItemModelDeps, ItemModelScope, ItemModelLocals, ItemModelFamily } from './_types'
/** 物品模型分派族：bath。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

export const ITEM_MODEL_FAMILIES: ReadonlyArray<ItemModelFamily> = [
  buildMisc,
  buildLiving,
  buildStorageLower,
  buildStorageUpper,
  buildKitchen,
  buildWaterTea,
  buildLaundry,
  buildClimateSecurity,
  buildMediaBath,
  buildWorkspace,
  buildBath,
  buildBoiler,
  buildBathHeater,
  buildLightingGlass,
  buildShowerBasin,
  buildDecor,
]

/** 物品模型分派族：kitchen。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

/** 物品模型分派族：water-tea。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

/** 管线机（含「矩形双出水」外观变体）共用的机身形体族。物品类型在切换款式后仍是 `pipelinewaterpurifier`，变体只通过模型类型体现；这里把变体类型一并纳入，保证按模型类型分派的路径也落在同一族里。 */
