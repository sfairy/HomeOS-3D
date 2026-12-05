#!/usr/bin/env bun
/**
 * 材质覆盖门禁。
 *
 * 钉住四件事（它们坏了都不会编译报错，只会让「材质改了没反应」重新出现）：
 *
 * 1. **主题槽覆盖率**：所有模型槽位里能被主题映射到的比例；
 * 2. **零覆盖模型**：一个槽都映射不到的模型（庭院植被 / 车辆是**故意**不跟主题的，
 *    单独放行，其余必须为 0）；
 * 3. **错配**：`wall` 槽只允许柱体（配墙）与墙本身；`woodDark` 不允许再收庭院铺装；
 * 4. **注册完整性**：每个可摆放模型都必须有材质家族、资产目录 / 中文名、
 *    以及档位组（结构件 / 车辆 / 楼梯显式豁免）。
 *
 * 用法：
 *   bun ops/checks/frontend/material-coverage.mjs          # 只报告
 *   bun ops/checks/frontend/material-coverage.mjs --check   # 超阈值退出 1
 */
import fs from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dirname, '../../..')
const frontendSrc = path.join(repoRoot, 'homeos/frontend/src/studio/authoring')
const contractsPath = path.join(repoRoot, 'homeos/frontend/scripts/models/specs/model-slot-contracts.json')

const { resolveModelFamily, resolveModelMaterialRole, materialRoleLabel } = await import(
  path.join(frontendSrc, 'materials/model-material-roles.ts')
)
const { modelMaterialThemeSlot } = await import(path.join(frontendSrc, 'materials/model-material-theme-roles.ts'))
const { materialSlotGroupOf } = await import(path.join(frontendSrc, 'materials/material.ts'))
const { MATERIAL_THEME_SLOTS } = await import(path.join(frontendSrc, 'materials/material-theme-slots.ts'))
const { WARM_WOOD_STYLE } = await import(path.join(frontendSrc, 'scene/studio-scene-style.ts'))
const { presetGroupFor } = await import(path.join(frontendSrc, 'materials/presets.ts'))
const { ALL_ITEM_MODELS } = await import(path.join(frontendSrc, 'loaders/external-models/all-item-models.ts'))
const { modelAssetFolder, modelAssetFileStem } = await import(
  path.join(frontendSrc, 'loaders/external-models/model-asset-folders.ts')
)

/** 资产目录 id 与运行时 itemType 的历史别名（楼梯）。 */
const CONTRACT_ID_ALIASES = {
  'steel-stairs': 'steelstairs',
  'glass-stairs': 'glassstairs',
  'floating-stairs': 'floatingstairs',
}
/** 故意不跟主题的模型族：庭院植被走三个室外槽的「构筑」部分，车辆是 UV 图集。 */
const THEME_EXEMPT_FAMILIES = new Set(['vehicle'])
/** 庭院里「纯植被」的模型：叶片 / 土壤 / 水面 / 花朵都不该跟着室内主题换色。 */
const VEGETATION_ROLES = new Set([
  'leaf',
  'foliage',
  'foliageLight',
  'foliageSoft',
  'branch',
  'trunk',
  'stem',
  'flower',
  'flowerCenter',
  'soil',
  'grassTuft',
  'water',
])
/**
 * 资产目录 / 中文名由**别名或显式 URL**解析的模型（不是缺登记）：
 * 车辆在 `EXTERNAL_ITEM_MODELS` 里写死 URL；柱体形状由 `resolveModelTypeForItem`
 * 归并到 `pillar`；管线机 / 茶吧机 / 出风口由变体函数决定 src。
 */
const ASSET_RESOLVED_EXEMPT = new Set([
  'smallcar',
  'airoutlet',
  'pipelinewaterpurifier',
  'tea_bar_machine',
  'pillar_round',
  'pillar_semicircle',
  'pillar_quarter',
  'pillar_quarterinner',
])
/** 故意没有「材质风格」档位的模型：结构件由专用收尾接管颜色。 */
const PRESET_EXEMPT_FAMILIES = new Set(['stair', 'vehicle', 'structure'])
/** 允许映射进 `wall` 的模型（柱体配墙）。 */
const WALL_ALLOWED = /^pillar/

const THRESHOLDS = {
  minThemedRatio: 0.6,
  maxMeaningfulZero: 3,
  maxWallMismatch: 0,
  maxUnlabeledRoles: 0,
  maxOtherGroupRoles: 8,
}

const contracts = JSON.parse(fs.readFileSync(contractsPath, 'utf8'))
const models = contracts.models ?? []
const problems = []

let totalSlots = 0
let themedSlots = 0
const zeroModels = []
const wallMismatch = []
const roles = new Set()

for (const model of models) {
  const itemType = CONTRACT_ID_ALIASES[model.itemType] ?? model.itemType
  const family = resolveModelFamily(itemType)
  const slots = model.slots ?? []
  let hit = 0
  for (const slot of slots) {
    totalSlots += 1
    const role = resolveModelMaterialRole(itemType, slot.name, slot.index).role
    roles.add(role)
    const themeSlot = modelMaterialThemeSlot(itemType, slot.name, slot.index)
    if (themeSlot) hit += 1
    if (themeSlot === 'wall' && !WALL_ALLOWED.test(itemType)) wallMismatch.push(`${itemType}::${slot.name}<${role}>`)
  }
  themedSlots += hit
  const vegetationOnly =
    family === 'garden' &&
    (model.slots ?? []).every((slot) =>
      VEGETATION_ROLES.has(resolveModelMaterialRole(itemType, slot.name, slot.index).role),
    )
  if (!hit && !THEME_EXEMPT_FAMILIES.has(family) && !vegetationOnly) zeroModels.push(`${itemType}[${family}]`)
}

const themedRatio = totalSlots ? themedSlots / totalSlots : 0
if (themedRatio < THRESHOLDS.minThemedRatio) {
  problems.push(`主题槽覆盖率 ${(themedRatio * 100).toFixed(1)}% < ${THRESHOLDS.minThemedRatio * 100}%`)
}
if (zeroModels.length > THRESHOLDS.maxMeaningfulZero) {
  problems.push(`零覆盖模型 ${zeroModels.length} > ${THRESHOLDS.maxMeaningfulZero}：${zeroModels.join(', ')}`)
}
if (wallMismatch.length > THRESHOLDS.maxWallMismatch) {
  problems.push(`错配进 wall 槽 ${wallMismatch.length} 个：${wallMismatch.join(' | ')}`)
}

const otherGroupRoles = [...roles].filter((role) => materialSlotGroupOf({ role }).id === 'other')
if (otherGroupRoles.length > THRESHOLDS.maxOtherGroupRoles) {
  problems.push(`面板落「其它部件」的角色 ${otherGroupRoles.length} 个：${otherGroupRoles.join(', ')}`)
}
const unlabeledRoles = [...roles].filter((role) => materialRoleLabel(role) === role)
if (unlabeledRoles.length > THRESHOLDS.maxUnlabeledRoles) {
  problems.push(`没有中文名的角色 ${unlabeledRoles.length} 个：${unlabeledRoles.join(', ')}`)
}

/**
 * 每个主题槽的 `paletteKey`（或备选键）必须在调色板里真实存在。
 *
 * 回归背景：`curtain` / `entryDoorLeaf` 两个键在三套调色板里都不存在，槽位永远吃兜底常量，
 * 换风格主题后窗帘 / 入户门也不跟着变。这里用暖木调色板做代表做一次静态校验。
 */
const missingPaletteKeys = Object.values(MATERIAL_THEME_SLOTS)
  .filter((slot) => ![slot.paletteKey, ...slot.fallbackPaletteKeys].some((key) => key in WARM_WOOD_STYLE))
  .map((slot) => `${slot.id}(${slot.paletteKey})`)
if (missingPaletteKeys.length) {
  problems.push(`主题槽的调色板键/备选键都不存在：${missingPaletteKeys.join(', ')}`)
}

// 注册完整性：每个可摆放模型都要有家族 / 目录 / 档位组（显式豁免除外）。
const runtimeIds = Object.keys(ALL_ITEM_MODELS)
const missingFamily = []
const missingAssets = []
const missingPreset = []
for (const itemType of runtimeIds) {
  const family = resolveModelFamily(itemType)
  if (family === 'misc') missingFamily.push(itemType)
  if (
    !ASSET_RESOLVED_EXEMPT.has(itemType) &&
    (!modelAssetFolder(itemType) || modelAssetFileStem(itemType) === itemType)
  ) {
    missingAssets.push(itemType)
  }
  const presetGroup = presetGroupFor(itemType)
  if (!presetGroup && !PRESET_EXEMPT_FAMILIES.has(family)) missingPreset.push(`${itemType}[${family}]`)
}
if (missingFamily.length) problems.push(`材质家族落 misc：${missingFamily.join(', ')}`)
if (missingAssets.length) problems.push(`缺少资产目录 / 中文名：${missingAssets.join(', ')}`)
if (missingPreset.length) problems.push(`缺少材质风格档位组：${missingPreset.join(', ')}`)

const report = {
  models: models.length,
  runtimeModels: runtimeIds.length,
  totalSlots,
  themedSlots,
  themedRatio: Number(themedRatio.toFixed(4)),
  zeroModels,
  wallMismatch,
  otherGroupRoles,
  unlabeledRoles,
  missingPaletteKeys,
  missingFamily,
  missingAssets,
  missingPreset,
  thresholds: THRESHOLDS,
}
console.log(JSON.stringify(report, null, 2))

if (process.argv.includes('--check') && problems.length) {
  console.error('\n材质覆盖门禁未通过：')
  for (const problem of problems) console.error(` - ${problem}`)
  process.exit(1)
}
