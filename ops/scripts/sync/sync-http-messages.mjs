#!/usr/bin/env node
/**
 * HTTP 错误文案/正则单一真源：`ops/contracts/http-messages.json`。
 *
 * 生成物：
 * - `packages/shared/src/infra/errors/http-messages.ts`
 * - `packages/shared_python/http/http_messages.py`（后端 `homeos/backend/api/platform/http/errors.py` 引用）
 *
 * 用法：
 * - `node ops/scripts/sync/sync-http-messages.mjs` 重新生成
 * - `node ops/scripts/sync/sync-http-messages.mjs --check` 门禁校验
 */
import fs from 'node:fs'
import path from 'node:path'

import { REPO_ROOT as repoRoot } from '../../shared/repo.mjs'

const sourcePath = path.join(repoRoot, 'ops/contracts/http-messages.json')
const tsTarget = path.join(repoRoot, 'packages/shared/src/infra/errors/http-messages.ts')
const pyTarget = path.join(repoRoot, 'packages/shared_python/http/http_messages.py')
const checkOnly = process.argv.includes('--check')

const source = JSON.parse(fs.readFileSync(sourcePath, 'utf8'))
if (!source?.texts || typeof source.texts !== 'object' || Array.isArray(source.texts)) {
  console.error('http-messages.json 缺少对象 `texts`。')
  process.exit(1)
}
if (!source?.statusMessages || typeof source.statusMessages !== 'object' || Array.isArray(source.statusMessages)) {
  console.error('http-messages.json 缺少对象 `statusMessages`。')
  process.exit(1)
}
if (!Array.isArray(source.patterns) || !source.patterns.length) {
  console.error('http-messages.json 缺少非空数组 `patterns`。')
  process.exit(1)
}

for (const key of [
  'badRequest',
  'forbidden',
  'notFound',
  'conflict',
  'timeout',
  'rateLimited',
  'internalServerError',
  'csrf',
  'tokenExpired',
]) {
  if (typeof source.texts[key] !== 'string') {
    console.error(`http-messages.json 的 texts 缺少字符串字段 \`${key}\`。`)
    process.exit(1)
  }
}
for (const [status, textKey] of Object.entries(source.statusMessages)) {
  if (!/^\d{3}$/.test(status) || typeof textKey !== 'string' || typeof source.texts[textKey] !== 'string') {
    console.error(`http-messages.json 的 statusMessages 条目非法：${status} -> ${textKey}`)
    process.exit(1)
  }
}
const patternNames = new Set()
for (const pattern of source.patterns) {
  if (
    typeof pattern?.name !== 'string' ||
    typeof pattern?.source !== 'string' ||
    typeof pattern?.flags !== 'string' ||
    !/^[imsu]*$/.test(pattern.flags) ||
    patternNames.has(pattern.name)
  ) {
    console.error(`http-messages.json 的 patterns 条目非法：${JSON.stringify(pattern)}`)
    process.exit(1)
  }
  patternNames.add(pattern.name)
  try {
    new RegExp(pattern.source, pattern.flags)
  } catch (error) {
    console.error(`http-messages.json 正则无法编译（${pattern.name}）：${error.message}`)
    process.exit(1)
  }
}

const q = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
const pyStr = (value) => JSON.stringify(String(value))
const tsRegexLiteral = (pattern) => `/${pattern.source.replace(/\//g, '\\/')}/${pattern.flags}`

const tsBody = [
  '/**',
  ' * @file http-messages.ts',
  ' * @module @homeos/shared/errors',
  ' * @brief HTTP 错误「英文文案/状态码 → 中文用户提示」的共享映射表。',
  ' *',
  ' * 生成物 —— 不要手改。真源：ops/contracts/http-messages.json',
  ' * 生成：node ops/scripts/sync/sync-http-messages.mjs（--check 用于门禁）',
  ' *',
  ' * 后端等价模块见 packages/shared_python/http/http_messages.py。',
  ' * 正则均不带 g 标志，可安全跨模块复用（无 lastIndex 状态）。',
  ' */',
  '',
  '/** 共享文案常量（关键词命中与状态码兜底共用） */',
  'export const HTTP_MESSAGE_TEXTS = {',
  ...Object.entries(source.texts).map(([key, value]) => `  ${key}: ${q(value)},`),
  '} as const',
  '',
  '/**',
  ' * HTTP 状态码 → 中文文案（仅两侧一致的条目）。',
  ' * 401 故意缺席：两端口径不同，由各端自行处理。',
  ' */',
  'export const HTTP_STATUS_MESSAGES: Readonly<Record<number, string>> = {',
  ...Object.entries(source.statusMessages).map(([status, textKey]) => `  ${status}: HTTP_MESSAGE_TEXTS.${textKey},`),
  '}',
  '',
  '/** 共享关键词匹配正则（两侧 source 完全一致的条目） */',
  'export const HTTP_MESSAGE_PATTERNS = {',
  ...source.patterns.map((pattern) => `  ${pattern.name}: ${tsRegexLiteral(pattern)},`),
  '} as const',
  '',
].join('\n')

const pyBody = [
  '"""HTTP 错误文案与正则生成物 —— 不要手改。',
  '',
  '真源：``ops/contracts/http-messages.json``',
  '生成：``node ops/scripts/sync/sync-http-messages.mjs``（``--check`` 用于门禁）',
  '',
  'TS 侧同一份生成物见 ``packages/shared/src/infra/errors/http-messages.ts``。',
  '"""',
  '',
  'from __future__ import annotations',
  '',
  'import re',
  '',
  'HTTP_MESSAGE_TEXTS: dict[str, str] = {',
  ...Object.entries(source.texts).map(([key, value]) => `    ${pyStr(key)}: ${pyStr(value)},`),
  '}',
  '',
  'HTTP_STATUS_MESSAGES: dict[int, str] = {',
  ...Object.entries(source.statusMessages).map(
    ([status, textKey]) => `    ${status}: HTTP_MESSAGE_TEXTS[${pyStr(textKey)}],`,
  ),
  '}',
  '',
  'HTTP_MESSAGE_PATTERNS: dict[str, re.Pattern[str]] = {',
  ...source.patterns.map((pattern) => {
    const reFlags = pattern.flags
      .split('')
      .map((flag) => (flag === 'i' ? 're.IGNORECASE' : flag === 'm' ? 're.MULTILINE' : flag === 's' ? 're.DOTALL' : ''))
      .filter(Boolean)
      .join(' | ')
    const flagsArg = reFlags ? `, ${reFlags}` : ''
    return `    ${pyStr(pattern.name)}: re.compile(${pyStr(pattern.source)}${flagsArg}),`
  }),
  '}',
  '',
  '__all__ = [',
  ...['HTTP_MESSAGE_PATTERNS', 'HTTP_MESSAGE_TEXTS', 'HTTP_STATUS_MESSAGES']
    .sort()
    .map((name) => `    ${pyStr(name)},`),
  ']',
  '',
].join('\n')

const pending = [
  [tsTarget, tsBody, 'packages/shared/src/infra/errors/http-messages.ts'],
  [pyTarget, pyBody, 'packages/shared_python/http/http_messages.py'],
]

if (checkOnly) {
  const drifted = []
  for (const [target, body, rel] of pending) {
    const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (actual !== body) drifted.push(rel)
  }
  if (drifted.length) {
    console.error('HTTP 错误文案生成物与真源不一致：')
    for (const rel of drifted) console.error(`  ✗ ${rel}`)
    console.error('\n运行 `node ops/scripts/sync/sync-http-messages.mjs` 重新生成。')
    process.exit(1)
  }
  console.log('HTTP 错误文案生成物与 ops/contracts/http-messages.json 一致。')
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
