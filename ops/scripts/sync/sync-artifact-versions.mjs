#!/usr/bin/env node
/** 产物版本号的单一真源：`ops/contracts/artifact-versions.json`。 */
import fs from 'node:fs'
import path from 'node:path'

import { REPO_ROOT as repoRoot } from '../../shared/repo.mjs'

const sourcePath = path.join(repoRoot, 'ops/contracts/artifact-versions.json')
const tsTarget = path.join(repoRoot, 'packages/shared/src/infra/contracts/artifact-versions.ts')
const pyTarget = path.join(repoRoot, 'packages/shared_python/contracts/artifact_versions.py')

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
  ' * 生成：node ops/scripts/sync/sync-artifact-versions.mjs（--check 用于门禁）',
  ' *',
  ' * 这些值会被写进用户数据（仪表盘文档 / 户型场景 / 导出清单），改动必须同时通过',
  ' * 后端 shared_python/contracts/artifact_versions.py 的同一份生成结果与版本闸门校验。',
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
  '生成：``node ops/scripts/sync/sync-artifact-versions.mjs``（``--check`` 用于门禁）',
  '',
  '这些值会被写进用户数据（仪表盘文档 / 户型场景 / 导出清单）；前端同一份生成结果见',
  '``packages/shared/src/infra/contracts/artifact-versions.ts``。',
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
  [tsTarget, tsBody, 'packages/shared/src/infra/contracts/artifact-versions.ts'],
  [pyTarget, pyBody, 'packages/shared_python/contracts/artifact_versions.py'],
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
    console.error('\n运行 `node ops/scripts/sync/sync-artifact-versions.mjs` 重新生成。')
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
