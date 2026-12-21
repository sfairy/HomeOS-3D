#!/usr/bin/env node
/**
 * 目录结构守卫（纳入 gate:static）。
 *
 * 约束：
 * 1. 目录深度上限：前端 src 最多 4 层，后端 Python 包最多 4 层，共享包最多 3 层，ops 最多 3 层；
 * 2. 禁用无信息量目录/文件（utils/common/helpers/misc，除显式共享工具目录外）与旧目录残留；
 * 3. 同一目录内不得同时存在同名文件与子目录；
 * 4. 运行时公开 URL / classic IIFE 入口声明必须指向真实源文件；
 * 5. 配置与源码路径一致性：关键构建/运维脚本中不得再出现已废弃的目录前缀。
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SKIP_DIRS = new Set([
  'node_modules',
  '__pycache__',
  'dist',
  '.git',
  '.venv',
  '.venv-store',
  '.ruff_cache',
  'data',
])
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.py', '.pyi', '.css', '.html', '.sh'])

const failures = []
const summary = []

const rel = (file) => path.relative(ROOT, file).replace(/\\/g, '/')

function walk(dir, { includeHidden = false } = {}) {
  if (!fs.existsSync(dir)) return []
  const found = []
  const stack = [dir]
  while (stack.length) {
    const current = stack.pop()
    const entries = fs.readdirSync(current, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.name.startsWith('.') && !includeHidden) continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        found.push({ type: 'dir', path: full })
        stack.push(full)
      } else if (entry.isFile()) {
        found.push({ type: 'file', path: full })
      }
    }
  }
  return found
}

/* 1. 目录深度上限 */
const DEPTH_LIMITS = [
  ['homeos/frontend/src', 4],
  ['homeos-store/frontend/src', 4],
  ['homeos/backend/api', 4],
  ['homeos-store/backend/api', 4],
  ['packages/shared/src', 3],
  ['packages/shared_py', 3],
  ['ops', 3],
]

for (const [rootRel, maxDepth] of DEPTH_LIMITS) {
  const rootAbs = path.join(ROOT, rootRel)
  if (!fs.existsSync(rootAbs)) {
    failures.push(`[depth] 目录不存在：${rootRel}`)
    continue
  }
  const violations = []
  for (const entry of walk(rootAbs)) {
    if (entry.type !== 'dir') continue
    const depth = path.relative(rootAbs, entry.path).split(path.sep).length
    if (depth > maxDepth) violations.push(`${rel(entry.path)}（${depth} 层）`)
  }
  if (violations.length) {
    failures.push(`[depth] ${rootRel} 超过 ${maxDepth} 层：\n      ${violations.slice(0, 12).join('\n      ')}`)
  }
}

/* 2. 旧目录残留 */
const LEGACY_DIRS = [
  'store',
  'homeos/backend/src',
  'homeos-store/backend/src',
  'homeos/backend/homeos_api',
  'homeos-store/backend/homeos_store_api',
  'packages/shared-py',
  'packages/shared-python',
  'packages/shared-python/src',
  'packages/shared_python',
  'packages/shared_python/homeos_shared',
  'packages/shared_python/src',
  'packages/shared_py/homeos_shared',
  'packages/shared_py/src',
  'homeos/frontend/src/features',
  'homeos/frontend/src/domain',
  'homeos/frontend/src/kernel',
  'homeos/frontend/src/styles',
  'homeos/frontend/src/workers',
  'homeos/frontend/src/studio/dashboard-editor',
  'homeos/frontend/src/studio/panel-renderer',
  'homeos/frontend/src/studio/runtime/config-ui',
  'homeos-store/frontend/src/features',
  'homeos-store/frontend/src/shared',
  'homeos-store/frontend/font',
  'ops/lib',
  'ops/docker',
  'ops/vite',
  'ops/checks/business',
]
for (const legacy of LEGACY_DIRS) {
  if (fs.existsSync(path.join(ROOT, legacy))) failures.push(`[legacy] 旧目录残留：${legacy}`)
}

/* 3. 禁用无信息量目录/文件名 */
const FORBIDDEN_NAMES = new Set(['utils', 'common', 'helpers', 'misc'])
const GENERIC_ALLOW = new Set([
  'packages/shared/src/utils',
  'homeos-store/frontend/src/core/utils',
  'homeos/frontend/src/core/utils',
])
const NAMING_SCOPES = [
  'homeos/frontend/src',
  'homeos-store/frontend/src',
  'homeos/backend/api',
  'homeos-store/backend/api',
  'packages/shared/src',
  'packages/shared_py',
]
for (const scope of NAMING_SCOPES) {
  const scopeAbs = path.join(ROOT, scope)
  for (const entry of walk(scopeAbs)) {
    const relative = rel(entry.path)
    const base = path.basename(entry.path)
    if (entry.type === 'dir') {
      if (base === 'src') failures.push(`[naming] 禁止名为 src 的子包/目录：${relative}`)
      if (FORBIDDEN_NAMES.has(base.toLowerCase()) && !GENERIC_ALLOW.has(relative)) {
        failures.push(`[naming] 禁用泛化目录名 ${base}：${relative}`)
      }
      continue
    }
    const ext = path.extname(base)
    const stem = base.slice(0, -ext.length)
    if (CODE_EXTS.has(ext) && FORBIDDEN_NAMES.has(stem.toLowerCase())) {
      failures.push(`[naming] 禁用泛化文件名 ${base}：${relative}`)
    }
  }
}

/* 4. 同级文件与目录同名冲突 / 父子目录同名（递归检查所有层级，不只看一级子目录） */
const GENERATED_SOURCE_CSS = new Set([
  'homeos/frontend/src/studio/runtime/core/stage.css',
  'homeos/frontend/src/studio/runtime/core/runtime.css',
  'homeos/frontend/src/studio/runtime/presence/presence-editor.css',
])
function walkDirectories(dirAbs) {
  const out = []
  const stack = [dirAbs]
  while (stack.length) {
    const current = stack.pop()
    out.push(current)
    const entries = fs.existsSync(current) ? fs.readdirSync(current, { withFileTypes: true }) : []
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
      const childAbs = path.join(current, entry.name)
      if (entry.name === path.basename(current)) {
        failures.push(`[naming] 父子目录同名：${rel(current)}/${entry.name}/`)
      }
      stack.push(childAbs)
    }
  }
  return out
}
for (const scope of NAMING_SCOPES) {
  const scopeAbs = path.join(ROOT, scope)
  if (!fs.existsSync(scopeAbs)) continue
  for (const dirAbs of walkDirectories(scopeAbs)) {
    const entries = fs.readdirSync(dirAbs, { withFileTypes: true })
    const dirs = new Set(
      entries.filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')).map((e) => e.name),
    )
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const fileAbs = path.join(dirAbs, entry.name)
      if (GENERATED_SOURCE_CSS.has(rel(fileAbs))) continue
      const ext = path.extname(entry.name)
      if (!CODE_EXTS.has(ext)) continue
      const stem = entry.name.slice(0, -ext.length)
      if (dirs.has(stem) && !(stem === 'index' || stem === '__init__')) {
        failures.push(`[collision] 文件与目录同名：${rel(fileAbs)} ↔ ${rel(path.join(dirAbs, stem))}/`)
      }
    }
  }
}

/* 5. 运行时公开 URL / classic 入口清单完整性 */
const runtimeConfigPath = path.join(ROOT, 'homeos/frontend/vite.runtime.config.ts')
const runtimeSrcRoot = path.join(ROOT, 'homeos/frontend/src/studio/runtime')
if (!fs.existsSync(runtimeConfigPath)) {
  failures.push('[url] 缺少 homeos/frontend/vite.runtime.config.ts')
} else {
  const source = fs.readFileSync(runtimeConfigPath, 'utf8')
  const block = source.match(/const RUNTIME_PUBLIC_ENTRIES\s*=\s*\{([\s\S]*?)\}/)?.[1] ?? ''
  const entries = [...block.matchAll(/['"]([^'"]+)['"]\s*:\s*['"]([^'"]+)['"]/g)].map((m) => ({
    key: m[1],
    file: m[2],
  }))
  if (!entries.length) failures.push('[url] 无法解析 RUNTIME_PUBLIC_ENTRIES')
  const seen = new Set()
  for (const entry of entries) {
    if (seen.has(entry.key)) failures.push(`[url] 重复公开 URL 键：${entry.key}`)
    seen.add(entry.key)
    if (!/^[a-z0-9][a-z0-9/_-]*$/i.test(entry.key)) failures.push(`[url] 非法公开 URL 键：${entry.key}`)
    if (!fs.existsSync(path.join(runtimeSrcRoot, entry.file))) {
      failures.push(`[url] 公开入口源码不存在：${entry.key} -> ${entry.file}`)
    }
  }
  summary.push(`运行时公开入口：${entries.length} 项映射有效`)
}

const studioConfigPath = path.join(ROOT, 'homeos/frontend/vite-studio.ts')
const studioSrcRoot = path.join(ROOT, 'homeos/frontend/src/studio')
if (fs.existsSync(studioConfigPath)) {
  const source = fs.readFileSync(studioConfigPath, 'utf8')
  const block = source.match(/const classicEntries\s*:\s*Record<string,\s*string>\s*=\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
  const entries = [...block.matchAll(/'([^']+)'\s*:\s*path\.join\(studioRoot,\s*'([^']+)'\)/g)].map((m) => ({
    name: m[1],
    file: m[2],
  }))
  if (!entries.length) failures.push('[url] 无法解析 classicEntries')
  for (const entry of entries) {
    if (!fs.existsSync(path.join(studioSrcRoot, entry.file))) {
      failures.push(`[url] classic IIFE 入口源码不存在：${entry.name} -> ${entry.file}`)
    }
  }
  summary.push(`classic IIFE 入口：${entries.length} 项映射有效`)
}

/* 6. 配置与源码路径一致性：禁止废弃名称出现在活跃配置/脚本中 */
const STALE_TOKENS = [
  'homeos/backend/src',
  'homeos-store/backend/src',
  'backend/src',
  'homeos/backend/homeos_api',
  'homeos-store/backend/homeos_store_api',
  'backend/homeos_api',
  'backend/homeos_store_api',
  'homeos_api',
  'homeos_store_api',
  'assets-default',
  'ops/ports.mjs',
  'shared_python',
  'shared-py/',
  'homeos/frontend/src/features',
  'homeos/frontend/src/domain/',
  'homeos/frontend/src/kernel',
  'homeos/frontend/src/styles',
  'homeos-store/frontend/src/features',
  'homeos-store/frontend/src/shared',
  'ops/checks/business',
  'ops/lib/',
  'ops/docker/',
  'packages/shared/scene/',
  'ops/license_keys',
  'ops/build.py',
  'ops/dev.mjs',
  'ops/scripts/build-static-css.mjs',
  'ops/scripts/sync-',
  'ops/scripts/frontend-integrity.mjs',
  'ops/scripts/resource-version.mjs',
  'ops/scripts/precompress-static.mjs',
  'ops/scripts/build-finalize.mjs',
  'ops/scripts/minify-dist-assets.mjs',
]
const CONFIG_SCAN_FILES = [
  'package.json',
  'biome.json',
  'pyrightconfig.json',
  'tsconfig.node.json',
  'docker-compose.yml',
  'docker-compose.app.yml',
  'Dockerfile',
  '.github/workflows/checks.yml',
  '.github/workflows/audit.yml',
  '.github/workflows/docker.yml',
  '.githooks/pre-commit',
  '.githooks/pre-push',
  '.gitignore',
]
const CONFIG_SCAN_DIRS = ['ops', 'homeos/frontend/scripts', 'homeos-store/frontend/scripts']
for (const file of CONFIG_SCAN_FILES) {
  const abs = path.join(ROOT, file)
  if (!fs.existsSync(abs)) continue
  const text = fs.readFileSync(abs, 'utf8')
  for (const token of STALE_TOKENS) {
    if (text.includes(token)) failures.push(`[config] ${file} 含废弃路径前缀：${token}`)
  }
}
for (const dir of CONFIG_SCAN_DIRS) {
  for (const entry of walk(path.join(ROOT, dir))) {
    if (entry.type !== 'file') continue
    const ext = path.extname(entry.path)
    if (!CODE_EXTS.has(ext) && ext !== '.json') continue
    if (rel(entry.path) === 'ops/checks/architecture/structure-guard.mjs') continue
    const text = fs.readFileSync(entry.path, 'utf8')
    for (const token of STALE_TOKENS) {
      if (text.includes(token)) failures.push(`[config] ${rel(entry.path)} 含废弃路径前缀：${token}`)
    }
  }
}

/* 7. 工程结构断言：包 __init__.py / 空目录 / 桶名文件（原 ledger-assertions 中仍有价值的部分） */

const hasFile = (relPath) => fs.existsSync(path.join(ROOT, relPath))

// modules/* 顶层目录必须有 __init__.py（避免唯一一个命名空间包）。
{
  const modulesDir = path.join(ROOT, 'homeos/backend/api/modules')
  const missing = []
  if (fs.existsSync(modulesDir)) {
    for (const entry of fs.readdirSync(modulesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === '__pycache__') continue
      if (!hasFile(`homeos/backend/api/modules/${entry.name}/__init__.py`)) missing.push(entry.name)
    }
  }
  if (missing.length) failures.push(`[python] modules/* 缺少 __init__.py：${missing.join('、')}`)
}

// 商店后端每个含 .py 的包目录都必须有 __init__.py。
{
  const missing = []
  const stack = ['homeos-store/backend/api']
  while (stack.length) {
    const rel = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })
    } catch {
      continue
    }
    const dirs = entries.filter((entry) => entry.isDirectory() && entry.name !== '__pycache__')
    const files = entries.filter((entry) => !entry.isDirectory())
    const hasPy = files.some((entry) => entry.name.endsWith('.py'))
    if (hasPy && !files.some((entry) => entry.name === '__init__.py')) missing.push(rel)
    for (const dir of dirs) stack.push(path.posix.join(rel, dir.name))
  }
  if (missing.length) failures.push(`[python] 商店后端包缺少 __init__.py：${missing.join('、')}`)
}

// 源码树与 ops 不得留下空目录（__pycache__ / node_modules 除外）。
{
  const emptyDirs = []
  const scanRoots = [
    'homeos/frontend/src',
    'homeos/backend/api',
    'homeos-store/backend/api',
    'homeos-store/frontend/src',
    'packages/shared/src',
    'packages/shared_py',
    'ops',
  ]
  for (const root of scanRoots) {
    const stack = [root]
    while (stack.length) {
      const rel = stack.pop()
      let entries
      try {
        entries = fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })
      } catch {
        continue
      }
      const dirs = entries.filter(
        (entry) => entry.isDirectory() && entry.name !== '__pycache__' && entry.name !== 'node_modules',
      )
      const files = entries.filter((entry) => !entry.isDirectory())
      if (rel !== root && dirs.length === 0 && files.length === 0) emptyDirs.push(rel)
      for (const dir of dirs) stack.push(path.posix.join(rel, dir.name))
    }
  }
  if (emptyDirs.length) failures.push(`[empty] 存在空目录：${emptyDirs.join('、')}`)
}

// 桶名文件（helpers/support/parts/...）不得新增。
{
  const BUCKET_RE =
    /(^|\/)(helpers|support|parts|shared|wiring|services|utils|tools)\.(ts|py|mjs|css)$|_(support|parts|helpers)\.py$|-(support|parts|wiring|helpers)\.(ts|py)$/
  const scanRoots = [
    'homeos/frontend/src',
    'homeos/backend/api',
    'homeos-store/backend/api',
    'homeos-store/frontend/src',
    'packages/shared/src',
    'homeos/frontend/scripts',
    'homeos-store/frontend/scripts',
    'ops',
  ]
  const bucketFiles = []
  for (const root of scanRoots) {
    for (const entry of walk(path.join(ROOT, root))) {
      if (entry.type !== 'file') continue
      const relative = rel(entry.path)
      if (BUCKET_RE.test(relative)) bucketFiles.push(relative)
    }
  }
  if (bucketFiles.length) failures.push(`[bucket] 禁用桶名文件：${bucketFiles.join('、')}`)
}

if (failures.length) {
  console.error(`结构守卫失败（${failures.length} 项）：`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`结构守卫通过：${summary.join('；')}；目录深度/命名/旧路径/同名冲突全部通过。`)
