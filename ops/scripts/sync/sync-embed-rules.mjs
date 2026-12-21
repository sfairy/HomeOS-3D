#!/usr/bin/env node
/**
 * embed 规则跨端单一真源：`ops/contracts/embed-rules.json`。
 *
 * 生成物：
 * - `packages/shared_python/contracts/embed.py`（后端直接 import，仅标准库、Cython 兼容）
 * - `packages/shared/src/domain/embed/rules.ts`（TS 侧共享常量）
 *
 * 用法：
 * - `node ops/scripts/sync/sync-embed-rules.mjs` 重新生成
 * - `node ops/scripts/sync/sync-embed-rules.mjs --check` 门禁校验
 */
import fs from 'node:fs'
import path from 'node:path'

import { REPO_ROOT as repoRoot } from '../../shared/repo.mjs'

const sourcePath = path.join(repoRoot, 'ops/contracts/embed-rules.json')
const pyTarget = path.join(repoRoot, 'packages/shared_python/contracts/embed.py')
const tsTarget = path.join(repoRoot, 'packages/shared/src/domain/embed/rules.ts')
const checkOnly = process.argv.includes('--check')

const source = JSON.parse(fs.readFileSync(sourcePath, 'utf8'))

const stringArrayKeys = [
  'HOMEOS_FRONTEND_RESOURCE_PREFIXES',
  'HOMEOS_FRONTEND_ROOT_FILES',
  'EMBED_PROXY_STRIP_RESPONSE_HEADERS',
  'EMBED_PROXY_SKIP_REQUEST_HEADERS',
]
for (const key of stringArrayKeys) {
  const value = source[key]
  if (!Array.isArray(value) || !value.length || value.some((item) => typeof item !== 'string')) {
    console.error(`embed-rules.json 的 \`${key}\` 必须是非空字符串数组。`)
    process.exit(1)
  }
}
if (
  !source.STATIC_MIME ||
  typeof source.STATIC_MIME !== 'object' ||
  Array.isArray(source.STATIC_MIME) ||
  !Object.keys(source.STATIC_MIME).length ||
  Object.values(source.STATIC_MIME).some((value) => typeof value !== 'string')
) {
  console.error('embed-rules.json 的 `STATIC_MIME` 必须是非空字符串映射。')
  process.exit(1)
}
if (typeof source.EMBED_STATIC_ASSET_EXT !== 'string' || !source.EMBED_STATIC_ASSET_EXT.trim()) {
  console.error('embed-rules.json 的 `EMBED_STATIC_ASSET_EXT` 必须是非空字符串。')
  process.exit(1)
}

const q = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
const pyStr = (value) => JSON.stringify(String(value))

const tsBody = [
  '/**',
  ' * embed 规则生成物 —— 不要手改。',
  ' *',
  ' * 真源：ops/contracts/embed-rules.json',
  ' * 生成：node ops/scripts/sync/sync-embed-rules.mjs（--check 用于门禁）',
  ' */',
  '',
  `export const HOMEOS_FRONTEND_RESOURCE_PREFIXES = [`,
  ...source.HOMEOS_FRONTEND_RESOURCE_PREFIXES.map((item) => `  ${q(item)},`),
  `] as const`,
  '',
  `export const HOMEOS_FRONTEND_ROOT_FILES: ReadonlySet<string> = new Set([${source.HOMEOS_FRONTEND_ROOT_FILES.map(q).join(', ')}])`,
  '',
  `export const STATIC_MIME: Readonly<Record<string, string>> = {`,
  ...Object.entries(source.STATIC_MIME).map(([key, value]) => `  ${q(key)}: ${q(value)},`),
  `}`,
  '',
  `export const STATIC_RESOURCE_EXTENSIONS: ReadonlySet<string> = new Set(Object.keys(STATIC_MIME))`,
  '',
  `export const EMBED_PROXY_STRIP_RESPONSE_HEADERS: ReadonlySet<string> = new Set([`,
  ...source.EMBED_PROXY_STRIP_RESPONSE_HEADERS.map((item) => `  ${q(item)},`),
  `])`,
  '',
  `export const EMBED_PROXY_SKIP_REQUEST_HEADERS: ReadonlySet<string> = new Set([`,
  ...source.EMBED_PROXY_SKIP_REQUEST_HEADERS.map((item) => `  ${q(item)},`),
  `])`,
  '',
  `export const EMBED_STATIC_ASSET_EXT =`,
  `  ${q(source.EMBED_STATIC_ASSET_EXT)}`,
  '',
].join('\n')

const pyBody = [
  '"""embed 规则生成物 —— 不要手改。',
  '',
  '真源：``ops/contracts/embed-rules.json``',
  '生成：``node ops/scripts/sync/sync-embed-rules.mjs``（``--check`` 用于门禁）',
  '',
  'TS 侧同一份生成物见 ``packages/shared/src/domain/embed/rules.ts``。',
  '"""',
  '',
  'from __future__ import annotations',
  '',
  'HOMEOS_FRONTEND_RESOURCE_PREFIXES: tuple[str, ...] = (',
  ...source.HOMEOS_FRONTEND_RESOURCE_PREFIXES.map((item) => `    ${pyStr(item)},`),
  ')',
  '',
  'HOMEOS_FRONTEND_ROOT_FILES: frozenset[str] = frozenset(',
  '    {',
  ...source.HOMEOS_FRONTEND_ROOT_FILES.map((item) => `        ${pyStr(item)},`),
  '    }',
  ')',
  '',
  'STATIC_MIME: dict[str, str] = {',
  ...Object.entries(source.STATIC_MIME).map(([key, value]) => `    ${pyStr(key)}: ${pyStr(value)},`),
  '}',
  '',
  'STATIC_RESOURCE_EXTENSIONS: frozenset[str] = frozenset(STATIC_MIME)',
  '',
  'EMBED_PROXY_STRIP_RESPONSE_HEADERS: frozenset[str] = frozenset(',
  '    {',
  ...source.EMBED_PROXY_STRIP_RESPONSE_HEADERS.map((item) => `        ${pyStr(item)},`),
  '    }',
  ')',
  '',
  'EMBED_PROXY_SKIP_REQUEST_HEADERS: frozenset[str] = frozenset(',
  '    {',
  ...source.EMBED_PROXY_SKIP_REQUEST_HEADERS.map((item) => `        ${pyStr(item)},`),
  '    }',
  ')',
  '',
  `EMBED_STATIC_ASSET_EXT = ${pyStr(source.EMBED_STATIC_ASSET_EXT)}`,
  '',
  '__all__ = [',
  ...[
    'EMBED_PROXY_SKIP_REQUEST_HEADERS',
    'EMBED_PROXY_STRIP_RESPONSE_HEADERS',
    'EMBED_STATIC_ASSET_EXT',
    'HOMEOS_FRONTEND_RESOURCE_PREFIXES',
    'HOMEOS_FRONTEND_ROOT_FILES',
    'STATIC_MIME',
    'STATIC_RESOURCE_EXTENSIONS',
  ]
    .sort()
    .map((name) => `    ${pyStr(name)},`),
  ']',
  '',
].join('\n')

const pending = [
  [tsTarget, tsBody, 'packages/shared/src/domain/embed/rules.ts'],
  [pyTarget, pyBody, 'packages/shared_python/contracts/embed.py'],
]

if (checkOnly) {
  const drifted = []
  for (const [target, body, rel] of pending) {
    const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (actual !== body) drifted.push(rel)
  }
  if (drifted.length) {
    console.error('embed 规则生成物与真源不一致：')
    for (const rel of drifted) console.error(`  ✗ ${rel}`)
    console.error('\n运行 `node ops/scripts/sync/sync-embed-rules.mjs` 重新生成。')
    process.exit(1)
  }
  console.log('embed 规则生成物与 ops/contracts/embed-rules.json 一致。')
} else {
  for (const [target, body, rel] of pending) {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (actual !== body) {
      fs.writeFileSync(target, body, 'utf8')
      console.log(`已更新 ${rel}`)
    }
  }
}
