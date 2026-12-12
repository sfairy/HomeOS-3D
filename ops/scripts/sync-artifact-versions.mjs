#!/usr/bin/env node
/**
 * 产物版本号的单一真源：`ops/contracts/artifact-versions.json`。
 *
 * 背景：同一个「仪表盘文档版本」此前有四处各写一个数字 ——
 * - 前端 `studio/authoring/scene/payload/document-payload.ts` 写 `schemaVersion: 8`
 * - 前端 `studio/authoring/scene/payload/scene-payload.ts` 写 `schemaVersion: 2`
 * - 前端 `studio/authoring/export/export.ts` 写 `schemaVersion: 3`
 * - 后端 `domains/studio3d/draft_repository.py` 写 `DEFAULT_SCHEMA_VERSION = 8`
 *
 * 任一处改动都不会被另外三处发现，而它们的值会写进用户数据。这里把四者收成一份 JSON，
 * 由本脚本生成两侧的常量模块，并用 `--check` 在门禁里拦住漂移。
 *
 * 生成物（两处都**入库**，这样离线也能构建）：
 * - `packages/shared/src/contracts/artifact-versions.ts`（前端）
 * - `packages/shared-py/homeos_shared/artifact_versions.py`（两个后端，编译期内联）
 *
 * 用法：
 *   node ops/scripts/sync-artifact-versions.mjs           # 写盘
 *   node ops/scripts/sync-artifact-versions.mjs --check   # 只比对，不一致则非 0 退出
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const sourcePath = path.join(repoRoot, 'ops/contracts/artifact-versions.json')
const tsTarget = path.join(repoRoot, 'packages/shared/src/contracts/artifact-versions.ts')
const pyTarget = path.join(repoRoot, 'packages/shared-py/homeos_shared/artifact_versions.py')

const checkOnly = process.argv.includes('--check')

const source = JSON.parse(fs.readFileSync(sourcePath, 'utf8'))

/** 键名 → 两侧标识符。新增产物版本时同时改这份表和 JSON。 */
const FIELDS = [
  ['dashboard', 'DASHBOARD_SCHEMA_VERSION', 'dashboard'],
  ['scene', 'SCENE_SCHEMA_VERSION', 'scene'],
  ['exportManifest', 'EXPORT_MANIFEST_SCHEMA_VERSION', 'exportManifest'],
  ['panelDocument', 'PANEL_DOCUMENT_SCHEMA_VERSION', 'panelDocument'],
]

// 第三个元素（dts 常量名）在 --write 分支里用完；校验分支只需要 jsonKey。
for (const [jsonKey] of FIELDS) {
  if (typeof source[jsonKey] !== 'number') {
    console.error(`artifact-versions.json 缺少数字字段 \`${jsonKey}\`。`)
    process.exit(1)
  }
}

const tsBody = [
  '/**',
  ' * 产物版本号的生成物 —— 不要手改。',
  ' *',
  ' * 真源：ops/contracts/artifact-versions.json',
  ' * 生成：node ops/scripts/sync-artifact-versions.mjs（--check 用于门禁）',
  ' *',
  ' * 这些值会被写进用户数据（仪表盘文档 / 户型场景 / 导出清单），改动必须同时通过',
  ' * 后端 homeos_shared/artifact_versions.py 的同一份生成结果与版本闸门校验。',
  ' */',
  ...FIELDS.map(([jsonKey, tsName]) => `export const ${tsName} = ${source[jsonKey]}`),
  '',
  '/** 某产物当前版本；后端闸门用同一组值判断「受支持区间」。 */',
  'export const ARTIFACT_VERSIONS = {',
  ...FIELDS.map(([jsonKey, tsName, dtsKey]) => `  ${dtsKey}: ${tsName},`),
  '} as const',
  '',
].join('\n')

const pyBody = [
  '"""产物版本号的生成物 —— 不要手改。',
  '',
  '真源：``ops/contracts/artifact-versions.json``',
  '生成：``node ops/scripts/sync-artifact-versions.mjs``（``--check`` 用于门禁）',
  '',
  '这些值会被写进用户数据（仪表盘文档 / 户型场景 / 导出清单）；前端同一份生成结果见',
  '``packages/shared/src/contracts/artifact-versions.ts``。',
  '"""',
  '',
  'from __future__ import annotations',
  '',
  ...FIELDS.map(([jsonKey, pyName]) => `${pyName} = ${source[jsonKey]}`),
  '',
  'ARTIFACT_VERSIONS: dict[str, int] = {',
  ...FIELDS.map(([, pyName, dtsKey]) => `    "${dtsKey}": ${pyName},`),
  '}',
  '',
  '__all__ = [',
  // RUF022 要求 __all__ 按字母序；生成物也要满足仓库自己的 lint 口径。
  ...FIELDS.map(([, pyName]) => pyName)
    .concat('ARTIFACT_VERSIONS')
    .sort()
    .map((pyName) => `    "${pyName}",`),
  ']',
  '',
].join('\n')

const pending = [
  [tsTarget, tsBody, 'packages/shared/src/contracts/artifact-versions.ts'],
  [pyTarget, pyBody, 'packages/shared-py/homeos_shared/artifact_versions.py'],
]

if (checkOnly) {
  const drifted = []
  for (const [target, body, rel] of pending) {
    const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (actual !== body) drifted.push(rel)
  }
  if (drifted.length) {
    console.error('产物版本生成物与真源不一致：')
    for (const rel of drifted) console.error(`  ✗ ${rel}`)
    console.error('\n运行 `node ops/scripts/sync-artifact-versions.mjs` 重新生成。')
    process.exit(1)
  }
  console.log('产物版本生成物与 ops/contracts/artifact-versions.json 一致。')
} else {
  for (const [target, body, rel] of pending) {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (actual !== body) {
      fs.writeFileSync(target, body, 'utf8')
      console.log(`已更新 ${rel}`)
    } else {
      console.log(`无变化 ${rel}`)
    }
  }
}
