import { DECOR_THEMES } from '../items/decor-models'
import { WARM_WOOD_STYLE } from '../scene/studio-scene-style'

const COURTYARD_THEMES = Object.freeze({
  default: Object.freeze({
    ...DECOR_THEMES.default,
    water: DECOR_THEMES.default.accent,
  }),
  warm: Object.freeze({
    ...DECOR_THEMES.warm,
    water: WARM_WOOD_STYLE.glass,
  }),
})
const pavingOrWaterBaseSet = new Set([
    'garden-paving',
    'garden-stepping',
    'garden-rocks',
    'garden-pond',
    'garden-fountain',
    'garden-pool',
    'garden-rock-water',
    'garden-flowerbed',
    'garden-low-wall',
    'garden-gate-post',
    'garden-steps',
    'garden-retaining-wall',
    'garden-firepit',
    'garden-round-planter',
    'garden-large-planter',
  ]),
  planterBaseSet = new Set([
    'garden-planter',
    'garden-hedge',
    'garden-flowerbed',
    'garden-raised-bed',
    'garden-vegetable-bed',
    'garden-round-planter',
    'garden-large-planter',
  ])

export const COURTYARD_VARIANT_BASES = Object.freeze({
  'garden-tree-rounded': 'garden-tree',
  'garden-tree-columnar': 'garden-tree',
  'garden-tree-multistem': 'garden-tree',
  'garden-conifer-layered': 'garden-conifer',
  'garden-shrub-low': 'garden-shrub',
  'garden-shrub-flowering': 'garden-shrub',
  'garden-hedge-round': 'garden-hedge',
  'garden-bamboo-dense': 'garden-bamboo',
  'garden-flowers-wild': 'garden-flowers',
  'garden-grass-low': 'garden-grass-clump',
  'garden-fence-horizontal': 'garden-fence',
  'garden-fence-metal': 'garden-gate',
  'garden-fence-lattice': 'garden-fence',
  'garden-low-wall-brick': 'garden-low-wall',
  'garden-low-wall-slat': 'garden-low-wall',
  'garden-gate-solid': 'garden-gate',
  'garden-gate-arch': 'garden-gate',
  'garden-bench-backless': 'garden-bench',
  'garden-bench-curved': 'garden-bench',
  'garden-chair-bistro': 'garden-chair',
  'garden-table-round': 'garden-table',
  'garden-table-picnic': 'garden-table',
  'garden-pergola-shade': 'garden-pergola',
  'garden-gazebo-hex': 'garden-gazebo',
  'garden-umbrella-square': 'garden-umbrella',
  'garden-planter-square': 'garden-round-planter',
  'garden-planter-trough': 'garden-planter',
  'garden-pond-round': 'garden-pond',
  'garden-fountain-wall': 'garden-fountain',
  'garden-barbecue-kettle': 'garden-barbecue',
})
const paletteByKey = new Map()
export function courtyardPalette(variant: any, theme: any) {
  variant = (COURTYARD_VARIANT_BASES as any)[variant] || variant
  const cacheKey = theme + ':' + variant
  if (paletteByKey.has(cacheKey)) return paletteByKey.get(cacheKey)
  const palette = {
    ...(COURTYARD_THEMES as any)[theme],
  }
  theme === 'warm'
    ? ((palette.dark = WARM_WOOD_STYLE.floorLampBody),
      variant === 'garden-lawn' && (palette.leaf = WARM_WOOD_STYLE.diningSage),
      ['garden-hedge', 'garden-shrub', 'garden-round-planter', 'garden-large-planter'].includes(variant) &&
        (palette.leaf = WARM_WOOD_STYLE.furnitureSoft),
      variant === 'garden-grass-clump' &&
        ((palette.leaf = WARM_WOOD_STYLE.diningSage), (palette.accent = WARM_WOOD_STYLE.joineryAccent)),
      ['garden-low-wall', 'garden-gate-post', 'garden-steps', 'garden-retaining-wall'].includes(variant) &&
        (palette.base = WARM_WOOD_STYLE.wall),
      variant === 'garden-deck' && (palette.base = WARM_WOOD_STYLE.woodLight),
      variant === 'garden-fence' && (palette.base = WARM_WOOD_STYLE.cabinetWood),
      ['garden-gazebo', 'garden-storage-shed'].includes(variant) && (palette.dark = WARM_WOOD_STYLE.woodDark),
      pavingOrWaterBaseSet.has(variant) && (palette.light = WARM_WOOD_STYLE.countertop),
      planterBaseSet.has(variant) && (palette.dark = WARM_WOOD_STYLE.furnitureDark))
    : // `leaf` 必须是叶子色，之前那条覆盖让「草坪」出成了蓝灰。现在直接继承 `DECOR_THEMES.default.leaf`
      // （= 默认主题语义键 `leafColor`）。
      undefined
  const frozenPalette = Object.freeze(palette)
  return (paletteByKey.set(cacheKey, frozenPalette), frozenPalette)
}
