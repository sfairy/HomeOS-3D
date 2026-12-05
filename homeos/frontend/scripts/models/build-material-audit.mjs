#!/usr/bin/env bun
/**
 * 从磁盘 GLB + 运行时角色解析器**重建材质审计快照**
 * （`homeos/frontend/scripts/models/specs/model-material-audit.json`，**入库**）。
 *
 * 背景：`build-slot-contracts.mjs` 的唯一外部输入是这份快照，而生成它的旧审计脚本
 * 已随 `ops/checks` 瘦身一起被删掉。快照一旦丢失，契约与规格就只能停在旧版本 ——
 * 新加的模型（`outdoor-camera` / `spiral-stairs`）会永远进不了门禁。
 *
 * 本脚本不复制「人工裁定」：
 * - `role` / `roleSource` / `surface` 一律**调用运行时解析器**（`resolveModelMaterialRole`
 *   + 配方里的 `surface`），保证审计口径与出图口径同源；
 * - 已有的 `target`（美术设定的目标 PBR 值）**沿用上一版契约**，只在名字对不上时留空 ——
 *   那是设计意图，不能靠代码推导；
 * - `embedded` 等几何事实全部从 GLB 现场读。
 *
 * **输出是确定性的**：`generatedAt` 默认沿用已有快照里的时间戳（只有 `--stamp` 才刷新），
 * 所以内容没变时重新生成不会改一个字节 —— 仓库里的这份快照才能参与「是否最新」的比对。
 *
 * 用法：
 *   bun scripts/models/build-material-audit.mjs            # dry-run，打印统计
 *   bun scripts/models/build-material-audit.mjs --write    # 写入入库位置
 *   bun scripts/models/build-material-audit.mjs --write --stamp   # 同时刷新 generatedAt
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  collectModelVariants,
  listModelFiles,
  modelsDir,
  parseModelPath,
  readGlbFile,
  repoRoot,
  specsDir,
} from './lib/glb-io.mjs'
import { legacyMaterialAuditFile, materialAuditFile, repoRelative } from './lib/model-audit-paths.mjs'

const frontendSrc = path.join(repoRoot, 'homeos/frontend/src/studio/authoring')
const { resolveModelFamily, resolveModelMaterialRole, materialRoleRecipeFor } = await import(
  path.join(frontendSrc, 'materials/model-material-roles.ts')
)
const { materialPbrIsReplaced } = await import(path.join(frontendSrc, 'materials/material-pipeline.ts'))

const contractsPath = path.join(specsDir, 'model-slot-contracts.json')
const write = process.argv.includes('--write')
const stamp = process.argv.includes('--stamp')
/** `--check`：不写盘，只比对「已提交的快照」是否等于「重新生成的结果」。 */
const checkOnly = process.argv.includes('--check')

/**
 * 输出时间戳：默认沿用已有快照（或旧位置快照）的 `generatedAt`。
 *
 * 每次都用 `now()` 会让「重新生成」在内容未变时也产生 diff，入库的这份快照就再也
 * 没法参与「是否最新」的比对。`--stamp` 才是显式的「我要刷新版本戳」。
 */
function resolveGeneratedAt() {
  if (stamp) return new Date().toISOString()
  for (const candidate of [materialAuditFile, legacyMaterialAuditFile]) {
    try {
      const previous = JSON.parse(fs.readFileSync(candidate, 'utf8'))
      if (typeof previous?.generatedAt === 'string' && previous.generatedAt) return previous.generatedAt
    } catch {
      /* 没有旧快照 / 解析失败：落到下面 */
    }
  }
  return new Date().toISOString()
}

/**
 * 磁盘相对路径 / 磁盘 id → **运行时 itemType**。
 *
 * 不能直接用 `parseModelPath().id`：那是磁盘 stem 归一出来的 id
 * （`steel-stairs` / `air-outlet` / `pipeline-water-purifier`），而运行时注册表
 * （`ALL_ITEM_MODELS`）用的是 `steelstairs` / `airoutlet` / `pipelinewaterpurifier`。
 * 用磁盘 id 写契约会把这份漂移固化下来，材质家族 / 档位组 / 主题槽三张表全部命中不了。
 */
const { ALL_ITEM_MODELS } = await import(path.join(frontendSrc, 'loaders/external-models/all-item-models.ts'))
const { modelAssetUrl } = await import(path.join(frontendSrc, 'loaders/external-models/model-asset-folders.ts'))

const MODELS_URL_PREFIX = '/static/3d-studio/models/'

function relativeModelPathOf(url) {
  if (typeof url !== 'string') return null
  const index = url.indexOf(MODELS_URL_PREFIX)
  if (index < 0) return null
  return decodeURIComponent(url.slice(index + MODELS_URL_PREFIX.length).split('?')[0])
}

/** 磁盘相对路径 → 运行时 itemType，以及「磁盘 id → 运行时 itemType」。 */
function buildItemTypeIndex() {
  const byPath = new Map()
  const byDiskId = new Map()
  for (const [itemType, definition] of Object.entries(ALL_ITEM_MODELS)) {
    // 直接读注册表里**真正会上场**的 URL，而不是自己按 id 拼路径：
    // 楼梯 / 车辆 / 管线机 / 柱体形状这些的 URL 是显式写死的，拼路径拼不出来。
    const urls = [definition?.url, definition?.fallbackUrl]
    for (const variant of ['lite', 'full']) {
      try {
        urls.push(modelAssetUrl(itemType, variant))
      } catch {
        /* 未登记资产目录：跳过 */
      }
    }
    for (const url of urls) {
      const relativePath = relativeModelPathOf(url)
      if (!relativePath) continue
      if (!byPath.has(relativePath)) byPath.set(relativePath, itemType)
      const diskId = parseModelPath(relativePath).id
      if (diskId && !byDiskId.has(diskId)) byDiskId.set(diskId, itemType)
    }
  }
  return { byPath, byDiskId }
}

/** 上一版契约里的 `target`（美术意图）与 `surface`，按 `itemType|小写材质名` 索引。 */
function readPreviousTargets() {
  const targets = new Map()
  const surfaces = new Map()
  if (!fs.existsSync(contractsPath)) return { targets, surfaces }
  const payload = JSON.parse(fs.readFileSync(contractsPath, 'utf8'))
  for (const model of payload.models ?? []) {
    for (const slot of model.slots ?? []) {
      const key = `${model.itemType}|${String(slot.name).toLowerCase()}`
      if (slot.target) {
        // 契约里的 `target` 是扁平写法（`roughness` / `metalness`），审计快照用的是
        // GLTF 字段名（`roughnessFactor` / `metallicFactor`）—— 契约生成器读后者，
        // 直接沿用扁平对象会让重新生成后的 target 丢掉粗糙度 / 金属度。
        targets.set(key, {
          baseColorHex: slot.target.baseColorHex ?? null,
          roughnessFactor: slot.target.roughness ?? null,
          metallicFactor: slot.target.metalness ?? null,
          alphaMode: slot.target.alphaMode ?? 'OPAQUE',
          opacity: slot.target.opacity ?? 1,
          emissiveHex: slot.target.emissiveHex ?? null,
          doubleSided: slot.target.doubleSided === true,
        })
      }
      if (slot.surface) surfaces.set(key, slot.surface)
    }
  }
  return { targets, surfaces }
}

/**
 * 「明度候选」词（导出器的统一命名：`<模型>-candidate-<token>`）。
 *
 * `glass` 不在其中：它是**真实构件词**（玻璃面），名字直接给出角色，置信度最高。
 */
const LIGHTNESS_TOKENS = new Set(['body', 'dark', 'soft', 'light', 'accent'])

/**
 * 命名语义分类（契约里的 `confidence` / `basis` 由它推导）。
 *
 * 这段逻辑在旧审计脚本里；脚本被删掉后需要在这里复现，否则重新生成的契约会
 * 把所有槽位的置信度统一打成 0.5，把「哪些角色是靠名字判出来的」这条线索丢掉。
 *
 * 判据是「名字里的词 vs 最终角色」：
 * - 词就是角色 → 名字直接给出角色（semantic，最高置信）；
 * - 词是明度候选（`dark` / `soft` / `light` / `accent` / `body` / `glass`）而角色不是它
 *   → 角色是被语义表**还原**出来的（lightness-remapped）；
 * - 词只有序号 / 是符号缩写 → 靠几何推断。
 */
function namingOf(materialName, role) {
  const lower = String(materialName || '').toLowerCase()
  if (/^material-\d+$/.test(lower) || /-material-\d+$/.test(lower)) return { semantics: 'indexed', action: 'keep' }
  if (/[*[\]#]/.test(lower) || /^om\.cn_/.test(lower)) return { semantics: 'opaque', action: 'rename' }
  const token =
    lower
      .split(/[-_\s]/)
      .filter(Boolean)
      .pop() || ''
  return { semantics: LIGHTNESS_TOKENS.has(token) ? 'lightness-remapped' : 'semantic', action: 'keep' }
}

/**
 * 枚举一件 GLB 的材质。
 *
 * `used` 按「有没有 primitive 引用」判定 —— 契约里的 `required` 直接取它的反：
 * 导出后残留的孤立材质不该被当成必修项。
 */
function readGlbMaterials(relativePath) {
  const { json } = readGlbFile(path.join(modelsDir, relativePath))
  const materials = json.materials ?? []
  const usedIndices = new Set()
  const primitiveCount = new Map()
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      if (typeof primitive.material !== 'number') continue
      usedIndices.add(primitive.material)
      primitiveCount.set(primitive.material, (primitiveCount.get(primitive.material) ?? 0) + 1)
    }
  }
  return materials.map((material, index) => {
    const pbr = material.pbrMetallicRoughness ?? {}
    const alphaMode = material.alphaMode ?? 'OPAQUE'
    /**
     * 数值**不做预先取整**：契约生成器会按自己的口径取整（3 位）。
     * 这里先 round(4) 再被 round(3) 会二次取整 —— `0.6795424 → 0.6795 → 0.679`，
     * 与直接 `0.6795424 → 0.680` 结果不同，会让整份契约出现一片纯数值抖动。
     */
    return {
      index,
      name: String(material.name ?? ''),
      used: usedIndices.has(index),
      primitiveCount: primitiveCount.get(index) ?? 0,
      baseColorFactor: Array.isArray(pbr.baseColorFactor) ? [...pbr.baseColorFactor] : null,
      roughnessFactor: pbr.roughnessFactor ?? 1,
      metallicFactor: pbr.metallicFactor ?? 1,
      emissiveFactor: Array.isArray(material.emissiveFactor) ? [...material.emissiveFactor] : null,
      alphaMode,
      alphaCutoff: material.alphaCutoff,
      doubleSided: material.doubleSided === true,
      hasBaseColorTexture: Boolean(pbr.baseColorTexture),
      hasNormalTexture: Boolean(material.normalTexture),
    }
  })
}

function main() {
  const variants = collectModelVariants(listModelFiles())
  const { byPath: itemTypeByPath, byDiskId } = buildItemTypeIndex()
  const previous = readPreviousTargets()
  const previousTargets = previous.targets
  const previousSurfaces = previous.surfaces
  const models = []
  let deadMaterials = 0
  let atlasMaterials = 0
  const unmapped = []

  for (const [diskId, paths] of [...variants.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    // 以运行时真正加载的 lite 为准；没有 lite 时退回完整件。
    const sourcePath = paths.lite ?? paths.full
    if (!sourcePath) continue
    // 运行时 itemType 才是权威键：磁盘 id 与它可能不同（楼梯 / 管线机 / 车辆）。
    const itemType =
      itemTypeByPath.get(sourcePath) ??
      (paths.full ? itemTypeByPath.get(paths.full) : null) ??
      byDiskId.get(diskId) ??
      diskId
    if (!ALL_ITEM_MODELS[itemType]) unmapped.push(diskId)
    let materials
    try {
      materials = readGlbMaterials(sourcePath)
    } catch {
      continue
    }
    const family = resolveModelFamily(itemType)
    const auditMaterials = materials.map((material) => {
      if (!material.used) deadMaterials += 1
      if (material.hasBaseColorTexture) atlasMaterials += 1
      const resolution = resolveModelMaterialRole(itemType, material.name, material.index)
      const recipe = materialRoleRecipeFor(itemType, material.name, null, material.index)
      const key = `${itemType}|${material.name.toLowerCase()}`
      return {
        index: material.index,
        name: material.name,
        role: resolution.role,
        roleSource: resolution.source,
        naming: namingOf(material.name, resolution.role),
        // 配方给不出 surface 时沿用上一版契约（枚举值来自角色表，不是推导出来的）。
        surface: recipe?.surface ?? previousSurfaces.get(key) ?? null,
        used: material.used,
        primitiveCount: material.primitiveCount,
        alphaMode: material.alphaMode,
        // `?? null`：`undefined` 会在 JSON 里整键消失，契约字段就成了「缺键」而不是「显式无值」。
        alphaCutoff: material.alphaCutoff ?? null,
        doubleSided: material.doubleSided,
        emissiveFactor: material.emissiveFactor,
        baseColorFactor: material.baseColorFactor,
        roughnessFactor: material.roughnessFactor,
        metallicFactor: material.metallicFactor,
        hasBaseColorTexture: material.hasBaseColorTexture,
        hasNormalTexture: material.hasNormalTexture,
        /** 该槽的 PBR 是否会被运行时整块重建（重建时 GLB 里的数值不会被读）。 */
        pbrReplacedByRuntime: materialPbrIsReplaced(itemType, material.name),
        target: previousTargets.get(key) ?? null,
      }
    })
    models.push({
      // `id` 保留**磁盘 id**：契约生成器要靠它去 `collectModelVariants()` 里找 GLB
      // 以取几何指纹（磁盘 id 与运行时 itemType 不一定相同，见上）。
      id: diskId,
      diskId,
      itemType,
      family,
      source: parseModelPath(sourcePath).variant,
      variants: {
        lite: paths.lite ? path.relative(repoRoot, path.join(modelsDir, paths.lite)) : null,
        full: paths.full ? path.relative(repoRoot, path.join(modelsDir, paths.full)) : null,
      },
      expectedSlotCount: auditMaterials.length,
      materials: auditMaterials,
    })
  }

  if (unmapped.length) console.warn(`未在运行时注册表登记的磁盘模型：${unmapped.join(', ')}`)

  const payload = {
    schemaVersion: 1,
    generatedAt: resolveGeneratedAt(),
    unit: 'm',
    note:
      '由 scripts/models/build-material-audit.mjs 从磁盘 GLB + 运行时角色解析器合成；' +
      'target 沿用上一版契约（美术意图不可推导）。',
    totals: {
      models: models.length,
      materials: models.reduce((sum, model) => sum + model.materials.length, 0),
      deadMaterials,
      atlasMaterials,
    },
    models,
  }
  console.log(JSON.stringify(payload.totals, null, 2))
  if (checkOnly) {
    const nextBytes = `${JSON.stringify(payload, null, 2)}\n`
    const previousBytes = fs.existsSync(materialAuditFile) ? fs.readFileSync(materialAuditFile, 'utf8') : ''
    if (previousBytes !== nextBytes) {
      console.error('✗ 材质审计快照与磁盘 GLB 不一致：请运行 bun run build:material-audit')
      process.exit(1)
    }
    console.log('✓ 材质审计快照与磁盘 GLB 一致')
    return
  }
  if (!write) {
    console.log('（dry-run，加 --write 落盘）')
    return
  }
  fs.mkdirSync(path.dirname(materialAuditFile), { recursive: true })
  fs.writeFileSync(materialAuditFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  console.log(`已写入 ${repoRelative(materialAuditFile)}`)
  // 旧位置的快照不再更新：两份内容不同时会让人误以为契约取自旧快照。
  if (fs.existsSync(legacyMaterialAuditFile)) {
    console.log(`（旧位置 ${repoRelative(legacyMaterialAuditFile)} 已存在但不再更新，可删除）`)
  }
}

main()
