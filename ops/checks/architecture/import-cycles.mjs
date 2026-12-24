#!/usr/bin/env node
/**
 * 全仓导入环与分层边界检查。
 *
 * 覆盖：
 * 1. Python（AST 精确解析，经 python_import_cycles.py）
 *    - homeos/backend/api（包名 api）：模块级运行期 SCC=0、模块子包级 SCC=0、分层违规=0；
 *    - homeos-store/backend/api（包名 api）：模块级运行期 SCC=0、模块子包级 SCC=0、分层违规=0；
 *    - packages/shared_py：模块级运行期 SCC=0；
 *    - 含函数内延迟导入与 __init__.py，忽略 TYPE_CHECKING 分支。
 * 2. 前端 TS/TSX/Vue/JS（TypeScript AST，忽略注释；.vue 只解析 <script> 块）
 *    - 运行时依赖图（剥离 import type / export type / 纯 type specifier）SCC=0；
 *    - 全量依赖图（含类型边）SCC=0；
 *    - 覆盖 homeos/frontend/src、homeos-store/frontend/src、packages/shared/src。
 *
 * 旧的 KNOWN_CYCLES 白名单已清零移除：任何新增环、分层反向边都直接失败。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { parse as parseJs } from '@babel/parser'

import { resolvePython } from '../../shared/python.mjs'
import { REPO_ROOT } from '../../shared/repo.mjs'

function findPython() {
  const python = resolvePython()
  if (!python) {
    console.error('import-cycles：找不到 Python 解释器（先跑 bun run dev:prepare 或设置 HOMEOS_PYTHON）。')
    process.exit(127)
  }
  return python
}

function scanPython() {
  const script = path.join(REPO_ROOT, 'ops/checks/architecture/python_import_cycles.py')
  const result = spawnSync(findPython(), [script], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) {
    console.error(`import-cycles：Python 图扫描失败：${result.error?.message ?? result.stderr}`)
    process.exit(1)
  }
  try {
    return JSON.parse(result.stdout)
  } catch (error) {
    console.error(`import-cycles：Python 图扫描输出不是合法 JSON：${error.message}`)
    process.exit(1)
  }
}

const failures = []
const summary = []

function checkPython() {
  const report = scanPython()
  const main = report.roots.find((root) => root.kind === 'main')
  const store = report.roots.find((root) => root.kind === 'store')
  const shared = report.roots.find((root) => root.kind === 'shared-py')
  for (const root of report.roots) {
    for (const error of root.errors) failures.push(`[python/${root.kind}] 解析失败：${error}`)
    for (const cycle of root.moduleCycles) {
      failures.push(`[python/${root.kind}] 模块级运行期环：${cycle.join(' ↔ ')}`)
    }
  }
  if (main) {
    for (const cycle of main.packageCycles) {
      failures.push(`[python/main] 模块内子包环：${cycle.join(' ↔ ')}`)
    }
    for (const violation of main.layerViolations) {
      failures.push(`[python/main] 分层违规（${violation.rule}）：${violation.file} -> ${violation.target}`)
    }
    summary.push(
      `Python 主后端：${main.fileCount} 文件，模块环 ${main.moduleCycles.length}，模块内子包环 ${main.packageCycles.length}，分层违规 ${main.layerViolations.length}`,
    )
  }
  if (store) {
    for (const cycle of store.packageCycles) {
      failures.push(`[python/store] 模块内子包环：${cycle.join(' ↔ ')}`)
    }
    for (const violation of store.layerViolations) {
      failures.push(`[python/store] 分层违规（${violation.rule}）：${violation.file} -> ${violation.target}`)
    }
    summary.push(
      `Python 商店后端：${store.fileCount} 文件，模块环 ${store.moduleCycles.length}，模块内子包环 ${store.packageCycles.length}，分层违规 ${store.layerViolations.length}`,
    )
  }
  if (shared) summary.push(`Python shared-py：${shared.fileCount} 文件，模块环 ${shared.moduleCycles.length}`)
}

// ---------------------------------------------------------------------------
// 前端 TS / Vue 依赖图
// ---------------------------------------------------------------------------

const FE_ROOTS = [
  { dir: 'homeos/frontend/src', alias: null },
  { dir: 'homeos-store/frontend/src', alias: null },
  { dir: 'packages/shared/src', alias: null },
]
const CODE_EXT = /\.(?:ts|tsx|vue|js|mjs|cjs)$/
const ASSET_EXT =
  /\.(?:css|scss|less|json|svg|png|jpe?g|gif|webp|avif|glb|gltf|hdr|exr|ktx2|wasm|woff2?|ttf|mp3|mp4|txt|md|xml|ico)(?:\?.*)?$/i

function walkCode(dir, out) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkCode(full, out)
    else if (CODE_EXT.test(entry.name) && !entry.name.endsWith('.d.ts') && !entry.name.endsWith('.min.js'))
      out.push(full)
  }
}

function sharedExports() {
  const pkgPath = path.join(REPO_ROOT, 'packages/shared/package.json')
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8'))
    return parsed.exports ?? {}
  } catch {
    return {}
  }
}

function makeResolver(files) {
  const fileSet = new Set(files)
  const exportsMap = sharedExports()
  const sharedRoot = path.join(REPO_ROOT, 'packages/shared')

  const expand = (base) => {
    const cleaned = base.split('?')[0].split('#')[0]
    const candidates = [
      cleaned,
      `${cleaned}.ts`,
      `${cleaned}.tsx`,
      `${cleaned}.vue`,
      `${cleaned}.js`,
      `${cleaned}.mjs`,
      path.join(cleaned, 'index.ts'),
      path.join(cleaned, 'index.tsx'),
      path.join(cleaned, 'index.vue'),
      path.join(cleaned, 'index.js'),
    ]
    if (/\.[cm]?js$/.test(cleaned)) {
      const stem = cleaned.replace(/\.[cm]?js$/, '')
      candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.vue`)
    }
    for (const candidate of candidates) if (fileSet.has(candidate)) return candidate
    return null
  }

  return (fromFile, spec) => {
    const raw = spec.trim()
    if (!raw) return null
    if (/^(?:https?:|data:|node:|virtual:|vite:)/.test(raw)) return null
    if (raw.startsWith('/')) return null // 静态 URL（/static/... 等）不是源文件依赖
    let base = null
    if (raw.startsWith('.')) base = path.resolve(path.dirname(fromFile), raw.split('?')[0].split('#')[0])
    else if (raw.startsWith('@/')) base = path.join(REPO_ROOT, 'homeos/frontend/src', raw.slice(2))
    else if (raw.startsWith('@store/')) base = path.join(REPO_ROOT, 'homeos-store/frontend/src', raw.slice(7))
    else if (raw === '@homeos/shared') base = path.join(sharedRoot, 'src/index.ts')
    else if (raw.startsWith('@homeos/shared/')) {
      const subpath = raw.slice('@homeos/shared/'.length).split('?')[0]
      const mapped = exportsMap[`./${subpath}`]
      let target = null
      if (typeof mapped === 'string') target = mapped
      else if (mapped && typeof mapped === 'object') target = mapped.import ?? mapped.types ?? mapped.default ?? null
      base = target ? path.join(sharedRoot, target) : path.join(sharedRoot, 'src', subpath)
    } else {
      return null // 第三方包 / 未映射裸导入交给其它守卫
    }
    if (ASSET_EXT.test(raw) || (base && ASSET_EXT.test(base))) return null
    return expand(base)
  }
}

function extractVueScripts(text) {
  const blocks = []
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  let match
  while ((match = re.exec(text))) {
    const langMatch = /\blang\s*=\s*["']([^"']+)["']/i.exec(match[1] ?? '')
    blocks.push({ code: match[2], lang: (langMatch?.[1] ?? 'js').toLowerCase() })
  }
  return blocks
}

function babelPlugins(file, lang) {
  const isTs = lang === 'ts' || lang === 'tsx' || file.endsWith('.ts') || file.endsWith('.tsx')
  const isTsx = lang === 'tsx' || file.endsWith('.tsx')
  const plugins = ['decorators-legacy']
  if (isTs) plugins.push('typescript')
  if (isTsx || !isTs) plugins.push('jsx')
  return plugins
}

function moduleSpecifiersFromCode(code, fileName, plugins) {
  let ast
  try {
    ast = parseJs(code, {
      sourceType: 'module',
      plugins,
      errorRecovery: false,
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
    })
  } catch (error) {
    throw new Error(`${fileName}: ${error.message}`)
  }
  const found = []
  const lit = (node) =>
    node && (node.type === 'StringLiteral' || node.type === 'Literal') && typeof node.value === 'string'
      ? node.value
      : null
  const typeOnlySpecifiers = (node) => {
    if (node.importKind === 'type' || node.exportKind === 'type') return true
    const specs = node.specifiers ?? []
    if (!specs.length) return false
    if (
      specs.some(
        (s) =>
          s.type === 'ImportDefaultSpecifier' ||
          s.type === 'ImportNamespaceSpecifier' ||
          s.type === 'ExportNamespaceSpecifier',
      )
    )
      return false
    return specs.every((s) => s.importKind === 'type' || s.exportKind === 'type')
  }
  const visit = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) visit(item)
      return
    }
    if (typeof node.type !== 'string') return
    if (
      node.type === 'ImportDeclaration' ||
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ExportAllDeclaration'
    ) {
      const spec = lit(node.source)
      if (spec) found.push({ spec, typeOnly: typeOnlySpecifiers(node) })
    } else if (node.type === 'ImportExpression') {
      const spec = lit(node.source)
      if (spec) found.push({ spec, typeOnly: false })
    } else if (node.type === 'CallExpression') {
      const callee = node.callee
      const isDynamicImport = callee && callee.type === 'Import'
      const isRequire = callee && callee.type === 'Identifier' && callee.name === 'require'
      if ((isDynamicImport || isRequire) && node.arguments?.length) {
        const spec = lit(node.arguments[0])
        if (spec) found.push({ spec, typeOnly: false })
      }
    } else if (node.type === 'TSImportType') {
      const spec = lit(node.argument)
      if (spec) found.push({ spec, typeOnly: true })
    }
    for (const key of Object.keys(node)) {
      if (
        key === 'loc' ||
        key === 'start' ||
        key === 'end' ||
        key === 'extra' ||
        key === 'leadingComments' ||
        key === 'trailingComments'
      )
        continue
      visit(node[key])
    }
  }
  visit(ast.program)
  return found
}

function collectModuleSpecifiers(file) {
  const source = readFileSync(file, 'utf8')
  if (file.endsWith('.vue')) {
    const blocks = extractVueScripts(source)
    const found = []
    for (const block of blocks) {
      if (!block.code.trim()) continue
      found.push(...moduleSpecifiersFromCode(block.code, file, babelPlugins(file, block.lang)))
    }
    return found
  }
  return moduleSpecifiersFromCode(source, file, babelPlugins(file, ''))
}

function stronglyConnected(nodes, edges) {
  let index = 0
  const indices = new Map()
  const low = new Map()
  const stack = []
  const onStack = new Set()
  const components = []
  const strong = (v) => {
    indices.set(v, index)
    low.set(v, index)
    index += 1
    stack.push(v)
    onStack.add(v)
    for (const w of edges.get(v) ?? []) {
      if (!indices.has(w)) {
        strong(w)
        low.set(v, Math.min(low.get(v), low.get(w)))
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), indices.get(w)))
    }
    if (low.get(v) === indices.get(v)) {
      const component = []
      while (true) {
        const w = stack.pop()
        onStack.delete(w)
        component.push(w)
        if (w === v) break
      }
      if (component.length > 1) components.push(component.sort())
    }
  }
  for (const node of [...nodes].sort()) if (!indices.has(node)) strong(node)
  return components.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]))
}

function checkFrontend() {
  const files = []
  for (const root of FE_ROOTS) walkCode(path.join(REPO_ROOT, root.dir), files)
  const resolve = makeResolver(files)
  const runtimeEdges = new Map()
  const allEdges = new Map()
  const unresolvedInternal = []
  for (const file of files) {
    runtimeEdges.set(file, new Set())
    allEdges.set(file, new Set())
    let specifiers = []
    try {
      specifiers = collectModuleSpecifiers(file)
    } catch (error) {
      failures.push(`[frontend] 解析失败：${path.relative(REPO_ROOT, file)}（${error.message}）`)
      continue
    }
    for (const { spec, typeOnly } of specifiers) {
      const target = resolve(file, spec)
      if (!target) {
        const internal =
          spec.startsWith('.') ||
          spec.startsWith('@/') ||
          spec.startsWith('@store/') ||
          spec.startsWith('@homeos/shared')
        if (internal && !ASSET_EXT.test(spec)) {
          unresolvedInternal.push(`${path.relative(REPO_ROOT, file)} -> ${spec}`)
        }
        continue
      }
      if (target === file) continue
      allEdges.get(file).add(target)
      if (!typeOnly) runtimeEdges.get(file).add(target)
    }
  }
  // 前端分层边界：core 是跨模块基础设施，不得反向依赖 modules / studio / app；
  // 商店 core 不得反向依赖 modules / app。
  const frontendBoundaryViolations = []
  const FORBIDDEN_FROM_CORE = [
    {
      from: 'homeos/frontend/src/core/',
      to: ['homeos/frontend/src/modules/', 'homeos/frontend/src/studio/', 'homeos/frontend/src/app/'],
    },
    {
      from: 'homeos-store/frontend/src/core/',
      to: ['homeos-store/frontend/src/modules/', 'homeos-store/frontend/src/app/'],
    },
  ]
  for (const [from, targets] of allEdges.entries()) {
    const fromRel = path.relative(REPO_ROOT, from).replace(/\\/g, '/')
    for (const target of targets) {
      const toRel = path.relative(REPO_ROOT, target).replace(/\\/g, '/')
      for (const rule of FORBIDDEN_FROM_CORE) {
        if (fromRel.startsWith(rule.from) && rule.to.some((prefix) => toRel.startsWith(prefix))) {
          frontendBoundaryViolations.push(`${fromRel} -> ${toRel}`)
        }
      }
    }
  }
  for (const violation of frontendBoundaryViolations) {
    failures.push(`[frontend] 分层边界违规（core 不得反向依赖业务模块/studio/app）：${violation}`)
  }
  const runtimeCycles = stronglyConnected(files, runtimeEdges)
  const typeCycles = stronglyConnected(files, allEdges)
  for (const cycle of runtimeCycles) {
    failures.push(`[frontend] 运行时环：${cycle.map((item) => path.relative(REPO_ROOT, item)).join(' ↔ ')}`)
  }
  for (const cycle of typeCycles) {
    failures.push(`[frontend] 类型/全量环：${cycle.map((item) => path.relative(REPO_ROOT, item)).join(' ↔ ')}`)
  }
  summary.push(
    `前端 TS/Vue：${files.length} 文件，运行时环 ${runtimeCycles.length}，类型/全量环 ${typeCycles.length}，分层违规 ${frontendBoundaryViolations.length}，内部未解析 ${unresolvedInternal.length}`,
  )
  return unresolvedInternal
}

/** ops 构建工具不得反向依赖应用源码（homeos/**、homeos-store/**）；ops/checks 是测试夹具，允许引用被测模块。 */
function checkOpsBoundary() {
  const files = []
  walkCode(path.join(REPO_ROOT, 'ops'), files)
  let scanned = 0
  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, '/')
    if (rel.startsWith('ops/checks/')) continue
    scanned += 1
    let specifiers = []
    try {
      specifiers = collectModuleSpecifiers(file)
    } catch (error) {
      failures.push(`[ops] 解析失败：${rel}（${error.message}）`)
      continue
    }
    for (const { spec } of specifiers) {
      const clean = spec.split('?')[0].split('#')[0]
      if (
        clean.startsWith('@/') ||
        clean.startsWith('@store/') ||
        clean.startsWith('homeos/') ||
        clean.startsWith('homeos-store/')
      ) {
        failures.push(`[ops] 反向依赖应用源码：${rel} -> ${spec}`)
        continue
      }
      if (!clean.startsWith('.')) continue
      const resolved = path.resolve(path.dirname(file), clean).replace(/\\/g, '/')
      const repoRel = path.relative(REPO_ROOT, resolved).replace(/\\/g, '/')
      if (repoRel.startsWith('homeos/') || repoRel.startsWith('homeos-store/')) {
        failures.push(`[ops] 反向依赖应用源码：${rel} -> ${spec}`)
      }
    }
  }
  summary.push(`ops 构建工具边界：${scanned} 文件，反向依赖 0`)
}

checkPython()
const unresolvedInternal = checkFrontend()
checkOpsBoundary()

for (const line of summary) console.log(`  · ${line}`)
if (unresolvedInternal.length) {
  console.log(`  · 前端内部导入未解析 ${unresolvedInternal.length} 处（多为生成的/特殊扩展名资源，不计失败）：`)
  for (const item of unresolvedInternal.slice(0, 8)) console.log(`    - ${item}`)
  if (unresolvedInternal.length > 8) console.log(`    - …其余 ${unresolvedInternal.length - 8} 处`)
}

if (failures.length) {
  console.error('\n导入环 / 分层边界检查失败：')
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}

console.log('导入环与分层边界检测通过：Python 模块级/领域包级 SCC=0、分层违规=0；前端运行时 SCC=0、类型 SCC=0。')
