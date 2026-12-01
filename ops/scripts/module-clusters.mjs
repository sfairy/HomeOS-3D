#!/usr/bin/env node
/**
 * 全仓模块聚类与命名审计（只产出报告，不设通过/失败门槛）。
 *
 * ## 为什么需要它
 *
 * 整理「哪些文件可以合并、哪些可以改名」时，靠人工翻目录会连续给出互相矛盾的答案：
 * 同一批「零引用」文件，换一种解析方式就从 17 个变成 12 个。根因是静态 import 解析看不见
 * 四类真实引用 —— `new Worker(new URL(...))`、vite alias、包 `exports` 入口、运行期 URL 契约。
 * 本工具把这四类都解析掉，并对**无法静态确认**的项显式标注 `NEEDS-DYNAMIC-CHECK`，
 * 避免把活代码判死。
 *
 * ## 为什么不进 CI 门禁
 *
 * `README.md` 的「行数不作任何判据」一节记录了 2026-11-28 的瘦身：把「代码长什么样」
 * 固化成数字门槛，只能靠不断重录基线维持。本工具因此**只输出事实与建议**，
 * 不注册到 `ops/gates.mjs`，不产生通过/失败结论。
 *
 * ## 输出
 *
 * - `docs/analysis/module-clusters/report.json`：机器可读，供后续脚本消费
 * - `docs/analysis/module-clusters/report.md`：人读摘要
 *
 * 用法：`bun run analyze:modules`
 */
import fs from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const OUT_DIR = path.join(REPO_ROOT, 'docs/analysis/module-clusters')

/** 源码扫描范围。`public/static/vendor` 是第三方产物，`源代码/` 是上游二进制快照（已被 gitignore）。 */
const SCAN_ROOTS = [
  'homeos/frontend/src',
  'homeos/frontend/scripts',
  'homeos/frontend/public',
  'homeos/backend/src',
  'homeos-store/frontend/src',
  'homeos-store/backend/src',
  'packages/shared/src',
  'packages/shared-py',
  'ops',
]

const CODE_EXT = new Set(['.ts', '.tsx', '.vue', '.js', '.mjs', '.cjs', '.py', '.css'])
const TS_EXT = new Set(['.ts', '.tsx', '.vue', '.js', '.mjs'])

/** 不参与「死代码」判定的目录：它们是**契约区**，靠 URL / 构建映射加载，静态扫描必然看不见。 */
const CONTRACT_AREAS = [
  'homeos/frontend/src/studio/runtime/',
  'homeos/frontend/src/studio/bridge/',
  'homeos/frontend/src/studio/shims/',
  'homeos/frontend/src/workers/',
]

/** 包入口：`package.json` 的 `exports` 指向它们，路径里不出现。 */
const PACKAGE_ENTRIES = ['packages/shared/src/index.ts']

const ALIASES = [
  ['@/', 'homeos/frontend/src/'],
  ['@store/', 'homeos-store/frontend/src/'],
  ['@shared/', 'packages/shared/src/'],
]

/** 应用入口：没有 import 方是正常的。 */
const APP_ENTRIES = new Set([
  'homeos/frontend/src/main.ts',
  'homeos-store/frontend/src/main.ts',
  'homeos-store/frontend/src/auth-bootstrap.ts',
  'homeos/frontend/src/studio/index.ts',
  'homeos/backend/src/run.py',
  'homeos-store/backend/src/run.py',
])

/**
 * `package.json` 的 `exports` 子路径入口：消费方写 `@homeos/shared/scene/touch-profile`，
 * 路径里不出现 `.ts`，静态 import 解析不到。逐个登记。
 */
function loadPackageExports() {
  const entries = new Set()
  const pkgPath = path.join(REPO_ROOT, 'packages/shared/package.json')
  if (!fs.existsSync(pkgPath)) return entries
  let pkg
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  } catch {
    return entries
  }
  const visit = (value) => {
    if (typeof value === 'string') {
      const rel = value.replace(/^\.\//, '')
      if (rel.startsWith('src/')) entries.add(`packages/shared/${rel}`)
      return
    }
    if (value && typeof value === 'object') for (const nested of Object.values(value)) visit(nested)
  }
  visit(pkg.exports)
  return entries
}

/** `vite-studio.ts` 的 `classicEntries` 源文件：构建期按名字产出，没有 import 方。 */
function loadClassicEntrySources() {
  const entries = new Set()
  const rel = 'homeos/frontend/vite-studio.ts'
  const abs = path.join(REPO_ROOT, rel)
  if (!fs.existsSync(abs)) return entries
  const text = fs.readFileSync(abs, 'utf8')
  const block = text.match(/const classicEntries[^{]*\{([\s\S]*?)\n\}/)
  if (!block) return entries
  for (const match of block[1].matchAll(/path\.join\(\s*studioRoot\s*,\s*'([^']+)'\s*\)/g)) {
    entries.add(`homeos/frontend/src/studio/${match[1]}`)
  }
  return entries
}

/**
 * CLI / 构建入口区：由 `package.json` 脚本、`ops/gates.mjs`、`run_selftests.py` 按**路径**
 * 直接执行，不经过 import。判死会误伤，整区排除。
 */
const ENTRY_AREAS = ['ops/', 'homeos/frontend/scripts/', 'homeos-store/frontend/scripts/', 'packages/shared/scripts/']

/* ------------------------------------------------------------------ *
 * 文件遍历
 * ------------------------------------------------------------------ */

function walk(rootRel) {
  const out = []
  const rootAbs = path.join(REPO_ROOT, rootRel)
  if (!fs.existsSync(rootAbs)) return out
  const stack = [rootAbs]
  while (stack.length) {
    const dir = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      const rel = path.relative(REPO_ROOT, full).replace(/\\/g, '/')
      if (rel.includes('node_modules/') || rel.includes('/dist/') || rel.includes('/__pycache__/')) continue
      if (rel.includes('/public/static/vendor/')) continue
      if (entry.isDirectory()) {
        stack.push(full)
        continue
      }
      if (!CODE_EXT.has(path.extname(entry.name))) continue
      out.push(rel)
    }
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 文本工具
 * ------------------------------------------------------------------ */

const blockComment = /\/\*[\s\S]*?\*\//g
const lineComment = /^\s*\/\/.*$/gm

/** 去掉注释：逐行扫描会把 `//` 误伤在字符串里，但对「找 import 路径」这个用途足够。 */
function stripComments(text) {
  return text.replace(blockComment, '').replace(lineComment, '')
}

/** Python 的 `#` 注释；只在 `#` 位于行首或空白后时切除，避免误伤 `#rrggbb` 之外的场景。 */
function stripPyComments(text) {
  return text.replace(/(^|\s)#.*$/gm, '$1')
}

const importPattern = /(?:from\s*|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g
/** Python：`from .a.b import x, y` —— 尾部名单里既可能是符号，也可能是子模块，两种都试。 */
const pyFromPattern = /^\s*from\s+(\.*)([\w.]*)\s+import\s+(.+)$/gm
const pyImportPattern = /^\s*import\s+([\w.]+)/gm
const workerUrlPattern = /new\s+Worker\s*\(\s*new\s+URL\s*\(\s*['"]([^'"]+)['"]/g
const bareUrlPattern = /new\s+URL\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url/g

/**
 * Python 点分模块名 → 文件。
 *
 * 三个可能的根：后端 `src.`、商店后端 `src.`、共享包 `homeos_shared`。
 * 相对导入（`.` / `..`）按源文件所在包的层级回溯 —— 与 Python 自己的解析一致。
 */
function resolvePythonModule(sourceRel, level, dotted) {
  const parts = dotted ? dotted.split('.') : []
  if (level > 0) {
    let dir = path.posix.dirname(sourceRel)
    for (let i = 1; i < level; i += 1) dir = path.posix.dirname(dir)
    const base = path.posix.join(dir, ...parts)
    return resolvePythonPath(base)
  }
  if (dotted.startsWith('src.')) {
    for (const root of ['homeos/backend', 'homeos-store/backend']) {
      const hit = resolvePythonPath(`${root}/${dotted.replace(/\./g, '/')}`)
      if (hit) return hit
    }
  }
  if (dotted.startsWith('homeos_shared')) {
    return resolvePythonPath(`packages/shared-py/${dotted.replace(/\./g, '/')}`)
  }
  return null
}

function resolvePythonPath(base) {
  const candidates = [`${base}.py`, `${base}/__init__.py`]
  for (const candidate of candidates) {
    const abs = path.join(REPO_ROOT, candidate)
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return candidate
  }
  return null
}

function resolveSpecifier(sourceRel, specifier) {
  let base = null
  for (const [prefix, target] of ALIASES) {
    if (specifier === prefix.slice(0, -1)) {
      base = path.join(REPO_ROOT, target)
      break
    }
    if (specifier.startsWith(prefix)) {
      base = path.join(REPO_ROOT, target, specifier.slice(prefix.length))
      break
    }
  }
  if (!base) {
    if (!specifier.startsWith('.')) return null
    base = path.resolve(path.dirname(path.join(REPO_ROOT, sourceRel)), specifier)
  }
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.vue`,
    `${base}.js`,
    `${base}.mjs`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.js'),
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return path.relative(REPO_ROOT, candidate).replace(/\\/g, '/')
    }
  }
  return null
}

/* ------------------------------------------------------------------ *
 * 构建图
 * ------------------------------------------------------------------ */

function buildGraph(files, textOf) {
  const graph = new Map()
  const inbound = new Map()
  // 运行期图：去掉「仅类型」import 之后的边。SCC 用它判「真环」。
  const runtimeGraph = new Map()
  const runtimeInbound = new Map()
  const unresolved = []
  const workerRefs = []
  for (const file of files) {
    graph.set(file, new Set())
    inbound.set(file, new Set())
    runtimeGraph.set(file, new Set())
    runtimeInbound.set(file, new Set())
  }
  for (const file of files) {
    const ext = path.extname(file)
    if (!TS_EXT.has(ext) && ext !== '.py') continue
    const raw = textOf(file)
    // `import.meta` 先替换掉：`import\b` 会命中它，导致语句边界判断串到下一个 import。
    const text = ext === '.py' ? stripPyComments(raw) : stripComments(raw).replace(/import\.meta/g, '__import_meta__')

    if (ext === '.py') {
      // Python 走点分模块名，不能用相对路径解析。
      for (const match of text.matchAll(pyFromPattern)) {
        const level = match[1].length
        const dotted = match[2]
        const names = match[3]
          .replace(/[()\\]/g, ' ')
          .split(',')
          .map((item) =>
            item
              .trim()
              .split(/\s+as\s+/)[0]
              .trim(),
          )
          .filter((item) => /^[A-Za-z_]\w*$/.test(item))
        // 先试包本身，再逐个试「包里同名的子模块 / 包」—— `from .api import appearance` 两种都常见。
        for (const candidate of [dotted, ...names.map((name) => (dotted ? `${dotted}.${name}` : name))]) {
          if (!candidate) continue
          const target = resolvePythonModule(file, level, candidate)
          if (target && target !== file && graph.has(target)) {
            graph.get(file).add(target)
            inbound.get(target).add(file)
          }
        }
      }
      for (const match of text.matchAll(pyImportPattern)) {
        const target = resolvePythonModule(file, 0, match[1])
        if (target && target !== file && graph.has(target)) {
          graph.get(file).add(target)
          inbound.get(target).add(file)
        }
      }
      continue
    }

    // TS 的 import：分「运行期」与「仅类型」两类。
    //
    // 为什么必须分开：`import type` / `import { type X }` 在编译后整条消失，
    // 不参与运行期的模块求值顺序 —— 由它形成的「环」不会导致初始化前读到 undefined。
    // 早先不区分时，`loadPresenceHome`（import type）↔ `usePresenceHome` 这类
    // 纯类型环与真正的运行期环混在同一张表里，读报告的人无法判断该不该改。
    for (const edge of collectTsImports(text)) {
      const target = resolveSpecifier(file, edge.specifier)
      if (!target || target === file || !graph.has(target)) continue
      graph.get(file).add(target)
      inbound.get(target).add(file)
      if (!edge.typeOnly) {
        runtimeGraph.get(file).add(target)
        runtimeInbound.get(target).add(file)
      }
    }
    // 相对路径的 import 若解析失败，记录下来 —— 这通常是改名漏改的信号。
    for (const match of text.matchAll(importPattern)) {
      if (!match[1].startsWith('.')) continue
      if (!resolveSpecifier(file, match[1])) unresolved.push({ file, specifier: match[1] })
    }

    // Worker / new URL：这些引用在 import 图之外，必须单独收集。
    for (const pattern of [workerUrlPattern, bareUrlPattern]) {
      for (const match of text.matchAll(pattern)) {
        workerRefs.push({ file, target: match[1] })
        const target = resolveSpecifier(file, match[1].endsWith('.js') ? match[1].slice(0, -3) : match[1])
        if (target) {
          graph.get(file)?.add(target)
          inbound.get(target)?.add(file)
          runtimeGraph.get(file)?.add(target)
          runtimeInbound.get(target)?.add(file)
        }
      }
    }
  }
  return { graph, inbound, runtimeGraph, runtimeInbound, unresolved, workerRefs }
}

/** 整条 import 语句（含被导入的说明符），用于判定「是否仅类型」。 */
/**
 * 从 TS/Vue 源码里抽 import / re-export 的边。
 *
 * ## 为什么不用一条通配正则
 *
 * 试过 `import|export` + 任意文本 + 引号的写法，它会从 `export function f() { ... }`
 * 一路扫到函数体里的字符串字面量（实测把 `'.'`、`'light.living'` 当成模块说明符，
 * 于是凭空多出 `access.ts → index.ts` 这种假环）。这里改成按 import 语法逐类匹配，
 * 每类都把「关键字到 `from` 之间」限制成不含引号与分号的片段，越界就不会发生。
 *
 * 三类来源：
 * 1. `import type … from '<spec>'` / `import { type A, type B } from '<spec>'` —— 仅类型
 * 2. `import … from '<spec>'` / `import('<spec>')` —— 运行期
 * 3. `export … from '<spec>'` —— 运行期（barrel 全靠它，漏掉会让被转出的模块被判零引用）
 */
function collectTsImports(text) {
  // 同一说明符可能被多类语法命中（`import type { X } from` 也会被 `import … from` 匹配），
  // 合并时「只要有一次是运行期引用就算运行期」—— 漏判运行期会低估真实依赖。
  const edges = new Map()
  const add = (specifier, typeOnly) => {
    if (!specifier) return
    const previous = edges.get(specifier)
    edges.set(specifier, previous === undefined ? typeOnly : previous && typeOnly)
  }

  // 1. import type … from
  for (const m of text.matchAll(/\bimport\s+type\s[^;'"]*?\sfrom\s*(['"])([^'"]+)\1/g)) {
    add(m[2], true)
  }
  // 2. export type … from
  for (const m of text.matchAll(/\bexport\s+type\s[^;'"]*?\sfrom\s*(['"])([^'"]+)\1/g)) {
    add(m[2], true)
  }
  // 3. import … from（排除 `import type`，它在第 1 类里已经算过；具名说明符全带 type 时视为仅类型）
  for (const m of text.matchAll(/\bimport\s+(?!type\s)([^;'"]*?)\sfrom\s*(['"])([^'"]+)\2/g)) {
    add(m[3], isAllTypeNamedImport(m[1]))
  }
  // 4. export … from（`export * from` / `export { a } from` / `export * as ns from`；排除 `export type`）
  for (const m of text.matchAll(
    /\bexport\s+(?!type\s)(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['"])([^'"]+)\1/g,
  )) {
    add(m[2], false)
  }
  // 5. 动态 import('…')
  for (const m of text.matchAll(/\bimport\s*\(\s*(['"])([^'"]+)\1/g)) {
    add(m[2], false)
  }
  // 6. 副作用导入 `import 'x'`（`app/auth/scene/scene-depth.ts` 就靠这一行）
  for (const m of text.matchAll(/\bimport\s+(['"])([^'"]+)\1/g)) {
    add(m[2], false)
  }
  return [...edges].map(([specifier, typeOnly]) => ({ specifier, typeOnly }))
}

/** `{ type A, type B }` → 仅类型；`{ A, type B }` → 运行期（整段会保留）。 */
function isAllTypeNamedImport(clause) {
  const braces = clause.match(/\{([\s\S]*)\}/)
  if (!braces) return false
  const names = braces[1]
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  if (!names.length) return false
  return names.every((name) => /^type\s/.test(name))
}

/**
 * 这条 import 是否**只导入类型**。
 *
 * 命中两种写法：整条 `import type ...`、以及全部具名说明符都带 `type` 前缀
 * （`import { type A, type B } from '...'`）。默认导入 / 命名空间导入 / 动态
 * `import()` 都算运行期引用。
 */

/* ------------------------------------------------------------------ *
 * Tarjan SCC
 * ------------------------------------------------------------------ */

function stronglyConnected(graph) {
  const index = new Map()
  const low = new Map()
  const onStack = new Set()
  const stack = []
  const result = []
  let counter = 0

  for (const start of graph.keys()) {
    if (index.has(start)) continue
    const work = [[start, 0]]
    while (work.length) {
      const frame = work[work.length - 1]
      const [node, childIndex] = frame
      if (childIndex === 0) {
        index.set(node, counter)
        low.set(node, counter)
        counter += 1
        stack.push(node)
        onStack.add(node)
      }
      const children = [...(graph.get(node) ?? [])]
      let descended = false
      for (let i = childIndex; i < children.length; i += 1) {
        const child = children[i]
        if (!index.has(child)) {
          frame[1] = i + 1
          work.push([child, 0])
          descended = true
          break
        }
        if (onStack.has(child)) low.set(node, Math.min(low.get(node), index.get(child)))
      }
      if (descended) continue
      if (low.get(node) === index.get(node)) {
        const component = []
        for (;;) {
          const popped = stack.pop()
          onStack.delete(popped)
          component.push(popped)
          if (popped === node) break
        }
        if (component.length > 1) result.push(component.sort())
      }
      work.pop()
      if (work.length) {
        const parent = work[work.length - 1][0]
        low.set(parent, Math.min(low.get(parent), low.get(node)))
      }
    }
  }
  return result.sort((a, b) => b.length - a.length)
}

/* ------------------------------------------------------------------ *
 * 命名审计
 * ------------------------------------------------------------------ */

const RESERVED_BASENAMES = new Set(['__init__.py', 'index.ts', 'index.js', 'types.ts', 'mod.rs'])

function auditNaming(files) {
  const basenameGroups = new Map()
  const redundantPrefixes = []
  const vagueSuffixes = []
  const utilDotted = []
  const configInSrc = []
  const asAlias = []
  const fileDirCollision = []
  const copyAmbiguous = []
  const cssNameGroups = new Map()

  const asAliasPattern = /\bas\s+[A-Za-z_$][\w$]*2\b/g
  const vaguePattern = /-(?:shared|helpers|helper|utils|util|common|misc|temp)\.(?:ts|tsx|vue|mjs|js)$/
  // `-copy` 有歧义：文案 / 复制对象 / GPU 拷贝三种语义都叫 copy。
  // 带限定词的（`-gpu-copy` / `-texture-copy` / `-clone` / `-text`）已经能读出语义，
  // 不算问题；只有裸 `-copy` 才是要改的。
  const copyPattern = /-copy\.(?:ts|tsx|vue)$/
  const disambiguatedCopy = /-(?:gpu|texture|text|clone)-copy\.(?:ts|tsx|vue)$/

  const byDir = new Map()
  for (const file of files) {
    const dir = path.dirname(file)
    if (!byDir.has(dir)) byDir.set(dir, new Set())
    byDir.get(dir).add(path.basename(file))
  }
  const dirNames = new Map()
  for (const file of files) {
    const dir = path.dirname(file)
    const parent = path.dirname(dir)
    if (!dirNames.has(parent)) dirNames.set(parent, new Set())
    dirNames.get(parent).add(path.basename(dir))
  }

  for (const file of files) {
    const base = path.basename(file)
    const stem = path.posix.basename(base, path.extname(base))
    const dir = path.dirname(file)

    if (!RESERVED_BASENAMES.has(base)) {
      if (!basenameGroups.has(base)) basenameGroups.set(base, [])
      basenameGroups.get(base).push(file)
    }
    if (base.endsWith('.css')) {
      if (!cssNameGroups.has(base)) cssNameGroups.set(base, [])
      cssNameGroups.get(base).push(file)
    }

    // 文件 X + 目录 X/ 并存：同一概念有两个家。
    if (dirNames.get(dir)?.has(stem)) fileDirCollision.push({ file, dir: `${dir}/${stem}/` })

    // 目录名冗余前缀：`security/security-editor.ts`。
    const parts = stem.split('-')
    const parentName = path.basename(dir)
    if (parts.length > 1 && parentName && parts[0] === parentName) {
      redundantPrefixes.push({ file, prefix: `${parentName}-` })
    }

    if (vaguePattern.test(base)) vagueSuffixes.push(file)
    if (copyPattern.test(base) && !disambiguatedCopy.test(base)) copyAmbiguous.push(file)
    if (/-2\.(?:ts|tsx|vue|mjs)$/.test(base)) vagueSuffixes.push(file)
    if (/\.util\.(?:ts|tsx)$/.test(base)) utilDotted.push(file)
    if (base.endsWith('.config.ts') && file.includes('/src/')) configInSrc.push(file)
  }

  // `as xxx2` 只能在文本里数，由调用方传进来。
  return {
    basenameGroups,
    redundantPrefixes,
    vagueSuffixes,
    copyAmbiguous,
    utilDotted,
    configInSrc,
    fileDirCollision,
    cssNameGroups,
    asAlias,
    asAliasPattern,
  }
}

/* ------------------------------------------------------------------ *
 * 截图构建期硬编码路径：改名会静默破坏这些位置
 * ------------------------------------------------------------------ */

function readIfExists(rel) {
  const abs = path.join(REPO_ROOT, rel)
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : ''
}

function auditBuildCoupling() {
  const coupling = []

  const studioConfig = readIfExists('homeos/frontend/vite-studio.ts')
  const classicBlock = studioConfig.match(/const classicEntries[^{]*\{([\s\S]*?)\n\}/)
  const classicEntries = []
  if (classicBlock) {
    for (const line of classicBlock[1].split('\n')) {
      const keyMatch = line.match(/^\s*'([^']+)':\s*path\.join\([^,]+,\s*'([^']+)'\)/)
      if (keyMatch) {
        const [, publicName, sourceRel] = keyMatch
        const exists = fs.existsSync(path.join(REPO_ROOT, 'homeos/frontend/src/studio', sourceRel))
        classicEntries.push({
          publicPath: `/static/${publicName}.js`,
          source: `homeos/frontend/src/studio/${sourceRel}`,
          sourceExists: exists,
        })
      }
    }
  }
  coupling.push({
    location: 'homeos/frontend/vite-studio.ts classicEntries',
    failure: '构建不报错，只是不产出；运行期 404',
    entries: classicEntries,
  })

  const viteConfig = readIfExists('homeos/frontend/vite.config.ts')
  const warmupBlock = viteConfig.match(/clientFiles:\s*\[([\s\S]*?)\]/)
  const warmupFiles = []
  if (warmupBlock) {
    for (const match of warmupBlock[1].matchAll(/'(\.[^']+\.vue)'/g)) {
      const rel = `homeos/frontend/${match[1].replace('./', '')}`
      warmupFiles.push({ path: rel, exists: fs.existsSync(path.join(REPO_ROOT, rel)) })
    }
  }
  coupling.push({
    location: 'homeos/frontend/vite.config.ts warmup.clientFiles',
    failure: 'dev 启动即 Pre-transform error',
    entries: warmupFiles,
  })

  const seed = readIfExists('homeos/frontend/public-static.seed.json')
  let seedPaths = []
  if (seed) {
    try {
      seedPaths = (JSON.parse(seed).files ?? []).map((entry) => entry.path)
    } catch {
      seedPaths = []
    }
  }
  coupling.push({
    location: 'homeos/frontend/public-static.seed.json',
    failure: '匿名页资源 403',
    entries: seedPaths.map((p) => ({ publicPath: p })),
  })

  // 静态检查里的路径键控白名单：改名后失配会报出假违规。
  const layoutAudit = readIfExists('ops/checks/frontend/layout-audit.mjs')
  const verifiedVHtml = [...layoutAudit.matchAll(/'((?:homeos|homeos-store)\/[^']+\.vue)'/g)].map((m) => m[1])
  coupling.push({
    location: 'ops/checks/frontend/layout-audit.mjs VERIFIED_V_HTML',
    failure: '改名后白名单失配，报出假的新 v-html 违规',
    entries: verifiedVHtml.map((p) => ({ path: p, exists: fs.existsSync(path.join(REPO_ROOT, p)) })),
  })

  const styleAudit = readIfExists('ops/checks/frontend/style-audit.mjs')
  const debtPaths = [...styleAudit.matchAll(/((?:homeos|homeos-store)\/[^\s'|）]+\.css)/g)].map((m) => m[1])
  coupling.push({
    location: 'ops/checks/frontend/style-audit.mjs acknowledgedColorDebt 文本',
    failure: '改名后「已承认」失效，计数重现为新增违规',
    entries: [...new Set(debtPaths)].map((p) => ({ path: p, exists: fs.existsSync(path.join(REPO_ROOT, p)) })),
  })

  const biome = readIfExists('biome.json')
  if (biome) {
    const includes = [...biome.matchAll(/"([^"]*(?:homeos|homeos-store|packages)\/[^"]*)"/g)].map((m) => m[1])
    const stale = includes.map((include) => {
      // `!` 前缀是排除项，指向的目标本来就可以不存在（例如被删掉的产物）。
      const negated = include.startsWith('!')
      const body = negated ? include.slice(1) : include
      const base = body.split('**')[0].split('*')[0]
      return {
        pattern: include,
        base,
        negated,
        exists: Boolean(base) && fs.existsSync(path.join(REPO_ROOT, base)),
      }
    })
    coupling.push({
      location: 'biome.json overrides.includes / files.includes',
      failure: '指向已不存在的路径（不会报错，只是规则静默不生效）',
      entries: stale.filter((entry) => !entry.negated && !entry.exists),
    })
  }

  return coupling
}

/* ------------------------------------------------------------------ *
 * 合并可行性：同调用方簇 / 目录深度 / lazy 边界 / 冻结清单
 * ------------------------------------------------------------------ */

/**
 * 文件名被契约钉死的清单。
 *
 * 这些文件**不能改名也不能合并**，理由各不相同，所以逐类写进工具而不是靠人记：
 * 合并候选一旦命中就跳过，避免把公开 URL 面或按名加载的入口当真欠债去改。
 */
function frozenReason(file) {
  const base = path.basename(file)
  const ext = path.extname(base)
  if (ext === '.vue') return 'SFC：一文件一组件'
  if (base.endsWith('.d.ts')) return '类型声明'
  if (base === '__init__.py') return 'Python 包骨架'
  if (base.endsWith('_selftest.py')) return 'selftest 按模块名发现'
  for (const prefix of FROZEN_AREAS) if (file.startsWith(prefix)) return 'URL / 构建映射'
  if (file.startsWith('homeos/frontend/scripts/models/items/')) return '模型 id（按 ${id}.mjs 装配）'
  return null
}

const FROZEN_AREAS = [
  'homeos/frontend/src/studio/runtime/',
  'homeos/frontend/src/studio/shims/',
  'homeos/frontend/src/workers/',
  'homeos/frontend/public/static/',
  'homeos-store/frontend/public/static/',
]

/**
 * 反向决策检测：这些目录**曾经被合并过，然后被刻意拆开**。
 *
 * 拆分时都在 barrel 文件头写明了理由（「此前被合并成 xxx.ts（1300+ 行），但各自
 * 职责不同，混在一个文件里无法按职责定位」）。审计工具如果不认这段注释，就会把它们
 * 重新标成「可合并」，照着做就是回退一个已记录的架构决策。
 */
const COUNTER_DECISION = /此前被合并|曾被合并|拆回独立文件|混在一个文件里/

function hasCounterDecision(dir, textOf) {
  for (const barrel of ['index.ts', 'index.js']) {
    const text = textOf(path.join(dir, barrel))
    if (text !== '' && COUNTER_DECISION.test(text)) return true
  }
  return false
}

/**
 * 目录内自引用检测：`from '.'` / `from './'`。
 *
 * 合并一个目录时，如果**留下的**文件之间用 `from '.'`（指向目录自身）互相引用，
 * 合并后这个「点」的语义就变了 —— 合 `dashboard-editor/home` 时，被排除的 3 个
 * 文件全靠 `from '.'` 取彼此与 barrel 的导出，合并后立刻拆出 6 个错误。
 * 所以按「整个目录」判断，而不是只看被合并的那几个。
 */
const SELF_REFERENCE = /from\s*['"](?:\.|\.\/)['"]/

/** 去掉注释再判自引用 —— 注释里会写「无 `from '.'` 自引用」这类说明，会被误判。 */
function stripCommentsForCheck(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/**
 * 同目录「同一调用方」簇：importer 集合完全相同的文件事实上已是一个单元。
 *
 * 只有**全部** importer 都在同一目录内时才算「可合并」——跨目录的相同 importer
 * 说明它们服务的是别的地方，合并会把两个概念的边界抹掉。
 *
 * 三个硬否决（都来自实际踩过的坑）：
 * 1. `counterDecision` —— barrel 注释写着「曾合并又拆开」
 * 2. `selfReference` —— 目录内任何人用 `from '.'`
 * 3. `dynamicEntries` —— 成员各自都是 `import()` 的目标（组件族按需 chunk），
 *    合并会把 N 个 chunk 塌成 1 个，按需加载失效
 */
function coConsumerClusters(files, inbound, textOf, dynamicTargets) {
  const byDir = new Map()
  for (const file of files) {
    if (frozenReason(file)) continue
    const dir = path.dirname(file)
    if (!byDir.has(dir)) byDir.set(dir, [])
    byDir.get(dir).push(file)
  }
  const clusters = []
  for (const [dir, members] of byDir) {
    if (members.length < 3) continue
    const grouped = new Map()
    for (const file of members) {
      const key = [...(inbound.get(file) ?? [])].sort().join('\n')
      if (!grouped.has(key)) grouped.set(key, [])
      grouped.get(key).push(file)
    }
    const counterDecision = hasCounterDecision(dir, textOf)
    const selfReference =
      members.some((file) => SELF_REFERENCE.test(stripCommentsForCheck(textOf(file)))) ||
      SELF_REFERENCE.test(stripCommentsForCheck(textOf(path.join(dir, 'index.ts'))))
    for (const [key, group] of grouped) {
      if (group.length < 3) continue
      const consumers = key ? key.split('\n') : []
      const sameDir = consumers.every((consumer) => path.dirname(consumer) === dir)
      const dynamicHits = group.filter((file) => dynamicTargets.has(file))
      const dynamicEntries = dynamicHits.length >= 2
      clusters.push({
        dir,
        size: group.length,
        consumers: consumers.length,
        sameDir,
        counterDecision,
        selfReference,
        dynamicEntries,
        mergeable:
          sameDir &&
          !counterDecision &&
          !selfReference &&
          !dynamicEntries &&
          group.every((file) => !frozenReason(file)),
        blockedBy: [
          counterDecision ? '曾合并又拆开（barrel 注释已写明）' : '',
          selfReference ? "目录内用 from '.' 自引用" : '',
          dynamicEntries ? `成员各自是 import() 目标（${dynamicHits.length} 个按需 chunk）` : '',
        ].filter(Boolean),
        files: group.sort(),
      })
    }
  }
  return clusters.sort((a, b) => b.size - a.size)
}

/** 目录深度与「只装一个文件」的目录。 */
function auditDirectoryShape(files) {
  const byDir = new Map()
  for (const file of files) {
    const dir = path.dirname(file)
    byDir.set(dir, (byDir.get(dir) ?? 0) + 1)
  }
  const rows = [...byDir].map(([dir, count]) => ({
    dir,
    count,
    depth: dir.split('/').length,
    frozen: frozenReason(path.join(dir, 'placeholder.ts')),
  }))
  return {
    directories: rows.length,
    maxDepth: Math.max(...rows.map((row) => row.depth)),
    depthHistogram: rows.reduce((acc, row) => {
      acc[row.depth] = (acc[row.depth] ?? 0) + 1
      return acc
    }, {}),
    singleFileDirs: rows.filter((row) => row.count === 1).map((row) => row.dir),
    deepDirs: rows.filter((row) => row.depth >= 7).map((row) => ({ dir: row.dir, depth: row.depth })),
  }
}

/**
 * lazy 边界：每个文件属于哪条加载边界。
 *
 * 合并规则里最硬的一条是「跨 lazy 边界不许合」——把懒加载模块并进首屏模块会让
 * 首屏 preload 成倍增长（本仓库实测过 717KB → 1.98MB）。
 *
 * 算法：
 * 1. 从 app 入口做静态可达闭包，得到 **eager 集合**（首屏会加载的）；
 * 2. 从每个 `import('…')` 的目标出发再做静态闭包，得到该动态入口的**懒加载子树**；
 * 3. 一个文件的边界 = 「第一个把它纳入闭包的动态入口」；在 eager 集合里则记 `eager`。
 *
 * 边界相同意味着两者本来就一起加载/一起不加载，合并不会改变加载时机。
 */
function lazyBoundaries(files, graph, textOf) {
  const eager = new Set()
  const queue = [...APP_ENTRIES].filter((entry) => graph.has(entry))
  while (queue.length) {
    const node = queue.pop()
    if (eager.has(node)) continue
    eager.add(node)
    for (const child of graph.get(node) ?? []) if (!eager.has(child)) queue.push(child)
  }

  const boundaryOf = new Map()
  for (const file of eager) boundaryOf.set(file, 'eager')

  const dynamicRoots = []
  for (const file of files) {
    if (!TS_EXT.has(path.extname(file))) continue
    for (const match of textOf(file).matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g)) {
      const target = resolveSpecifier(file, match[1])
      if (target && graph.has(target)) dynamicRoots.push(target)
    }
  }

  for (const target of new Set(dynamicRoots)) {
    const seen = new Set()
    const stack = [target]
    while (stack.length) {
      const node = stack.pop()
      if (seen.has(node)) continue
      seen.add(node)
      // 已在 eager 里 → 它属于首屏，不因某个动态入口而变成懒加载
      if (!boundaryOf.has(node)) boundaryOf.set(node, target)
      for (const child of graph.get(node) ?? []) if (!seen.has(child)) stack.push(child)
    }
  }

  return {
    boundaryOf,
    dynamicRootCount: new Set(dynamicRoots).size,
    // 动态入口集合本身：这些文件各自是一个按需 chunk，合并会塌掉懒加载
    dynamicTargets: new Set(dynamicRoots),
  }
}

function main() {
  const files = [...new Set(SCAN_ROOTS.flatMap((root) => walk(root)))].sort()
  const textOf = (rel) => {
    try {
      return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
    } catch {
      return ''
    }
  }

  const lineCount = new Map()
  for (const file of files) {
    const text = textOf(file)
    lineCount.set(file, text === '' ? 0 : text.split('\n').length)
  }

  const { graph, inbound, runtimeGraph, unresolved, workerRefs } = buildGraph(files, textOf)
  // 「含类型」环：连 `import type` 也算边。纯类型环不参与运行期求值，属于良性。
  const typeCycles = stronglyConnected(graph)
  // 「运行期」环：去掉仅类型 import 后仍成立的环 —— 这些才会真的读到未初始化的绑定。
  const cycles = stronglyConnected(runtimeGraph)
  const typeOnlyCycles = typeCycles.filter(
    (component) => !cycles.some((runtimeCycle) => runtimeCycle.join('\n') === component.join('\n')),
  )

  const naming = auditNaming(files)
  // 合并可行性三节 + 冻结清单
  const { boundaryOf, dynamicRootCount, dynamicTargets } = lazyBoundaries(files, runtimeGraph, textOf)
  const coConsumed = coConsumerClusters(files, inbound, textOf, dynamicTargets)
  const directoryShape = auditDirectoryShape(files)
  // 跨 lazy 边界的候选标记出来：它们**不许合**
  for (const cluster of coConsumed) {
    const boundaries = new Set(cluster.files.map((file) => boundaryOf.get(file) ?? 'unreached'))
    cluster.boundaries = [...boundaries]
    cluster.crossesLazyBoundary = boundaries.size > 1
    if (cluster.crossesLazyBoundary) cluster.mergeable = false
  }
  const frozen = files.map((file) => ({ file, reason: frozenReason(file) })).filter((entry) => entry.reason)
  const asAliasHits = []
  for (const file of files) {
    if (!TS_EXT.has(path.extname(file))) continue
    const matches = textOf(file).match(naming.asAliasPattern)
    if (matches) asAliasHits.push({ file, count: matches.length })
  }
  asAliasHits.sort((a, b) => b.count - a.count)

  const contractOf = (file) => CONTRACT_AREAS.some((area) => file.startsWith(area))

  const packageExportEntries = loadPackageExports()
  const classicEntries = loadClassicEntrySources()

  const deadCandidates = []
  for (const file of files) {
    if (!TS_EXT.has(path.extname(file)) && path.extname(file) !== '.py') continue
    if (path.basename(file).endsWith('.d.ts')) continue
    if (path.basename(file) === '__init__.py') continue
    if (inbound.get(file)?.size) continue
    if (APP_ENTRIES.has(file)) continue
    if (PACKAGE_ENTRIES.includes(file)) continue
    if (packageExportEntries.has(file)) continue
    if (classicEntries.has(file)) continue
    if (ENTRY_AREAS.some((area) => file.startsWith(area))) continue
    if (file.endsWith('_selftest.py')) continue
    if (contractOf(file)) continue
    if (file.startsWith('homeos/frontend/public/')) continue
    if (file.includes('.worker.') || file.includes('-worker.')) continue
    deadCandidates.push(file)
  }

  const perDirectory = new Map()
  for (const file of files) {
    const dir = path.dirname(file)
    if (!perDirectory.has(dir)) {
      perDirectory.set(dir, {
        dir,
        files: 0,
        lines: 0,
        contract: contractOf(file),
        dead: 0,
        inCycle: false,
      })
    }
    const entry = perDirectory.get(dir)
    entry.files += 1
    entry.lines += lineCount.get(file) ?? 0
    if (deadCandidates.includes(file)) entry.dead += 1
  }
  const cycleFiles = new Set(cycles.flat())
  for (const entry of perDirectory.values()) {
    entry.inCycle = [...cycleFiles].some((file) => path.dirname(file) === entry.dir)
    if (entry.contract) entry.action = 'NO-ACTION（URL/构建契约区）'
    else if (entry.dead > 0) entry.action = 'DELETE（含零引用文件，需动态复核）'
    else if (entry.inCycle) entry.action = 'REFACTOR（在循环依赖内）'
    else entry.action = 'REVIEW'
  }

  const report = {
    generatedAt: new Date().toISOString(),
    scanned: { files: files.length, directories: perDirectory.size },
    totals: {
      lines: [...lineCount.values()].reduce((a, b) => a + b, 0),
    },
    signals: {
      cycles: cycles.map((component) => ({
        kind: 'runtime',
        size: component.length,
        files: component,
      })),
      typeOnlyCycles: typeOnlyCycles.map((component) => ({
        kind: 'type-only',
        size: component.length,
        files: component,
      })),
      deadCandidates,
      coConsumed: coConsumed.slice(0, 120),
      directoryShape,
      lazyBoundaries: { dynamicRootCount, eagerCount: [...boundaryOf.values()].filter((v) => v === 'eager').length },
      frozen: {
        total: frozen.length,
        byReason: frozen.reduce((acc, entry) => {
          acc[entry.reason] = (acc[entry.reason] ?? 0) + 1
          return acc
        }, {}),
      },
      unresolvedImports: unresolved.slice(0, 200),
      workerRefs,
      asAlias: asAliasHits,
      naming: {
        duplicateBasenames: [...naming.basenameGroups.entries()]
          .filter(([, list]) => list.length > 1)
          .map(([basename, list]) => ({ basename, count: list.length, files: list }))
          .sort((a, b) => b.count - a.count),
        duplicateCssBasenames: [...naming.cssNameGroups.entries()]
          .filter(([, list]) => list.length > 1)
          .map(([basename, list]) => ({ basename, count: list.length, files: list })),
        redundantPrefixes: naming.redundantPrefixes,
        vagueSuffixes: naming.vagueSuffixes,
        copyAmbiguous: naming.copyAmbiguous,
        utilDotted: naming.utilDotted,
        configInSrc: naming.configInSrc,
        fileDirCollision: naming.fileDirCollision,
      },
    },
    buildCoupling: auditBuildCoupling(),
    directories: [...perDirectory.values()].sort((a, b) => b.lines - a.lines),
  }

  fs.mkdirSync(OUT_DIR, { recursive: true })
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  fs.writeFileSync(path.join(OUT_DIR, 'report.md'), renderMarkdown(report), 'utf8')

  console.log(`扫描 ${report.scanned.files} 文件 / ${report.scanned.directories} 目录`)
  console.log(`循环 SCC：${cycles.length} 个（涉及 ${cycleFiles.size} 文件）`)
  console.log(`零引用候选：${deadCandidates.length}（契约区已排除，仍需动态复核）`)
  console.log(`报告：${path.relative(REPO_ROOT, path.join(OUT_DIR, 'report.md'))}`)
}

/* ------------------------------------------------------------------ *
 * Markdown 渲染
 * ------------------------------------------------------------------ */

function renderMarkdown(report) {
  const lines = []
  const push = (...items) => lines.push(...items)

  push('# 全仓模块聚类与命名审计', '')
  push(`生成时间：${report.generatedAt}`, '')
  push('本报告只陈述事实与建议，**不设通过/失败门槛**（依据 `README.md` 的「行数不作任何判据」）。', '')
  push(
    `扫描范围：${report.scanned.files} 个文件 / ${report.scanned.directories} 个目录 / ${report.totals.lines} 行。`,
    '',
  )

  push('## 1. 循环依赖', '')
  push('### 1.1 运行期环（会真的读到未初始化绑定）', '')
  if (!report.signals.cycles.length) push('未发现运行期循环依赖。', '')
  for (const component of report.signals.cycles) {
    push(`#### ${component.size} 个文件成环`, '')
    for (const file of component.files) push(`- \`${file}\``)
    push('')
  }
  push('### 1.2 仅类型环（`import type` 形成，编译后消失，良性）', '')
  if (!report.signals.typeOnlyCycles.length) push('无。', '')
  for (const component of report.signals.typeOnlyCycles) {
    push(`- ${component.size} 个文件：${component.files.map((file) => `\`${file}\``).join('、')}`)
  }
  push('')

  push('## 2. 零引用候选（需动态复核）', '')
  push('已排除：URL/构建契约区、包入口、应用入口、`*.worker.*`、`public/` 静态脚本。', '')
  for (const file of report.signals.deadCandidates) push(`- \`${file}\``)
  push('')

  push('## 3. 改名耦合点', '')
  for (const coupling of report.buildCoupling) {
    push(`### ${coupling.location}`, '')
    push(`失败模式：${coupling.failure}`, '')
    for (const entry of coupling.entries) {
      const label = entry.publicPath ?? entry.path ?? entry.pattern ?? entry.source ?? ''
      const flags = []
      if (entry.sourceExists === false) flags.push('源文件不存在')
      if (entry.exists === false) flags.push('路径不存在')
      if (entry.base !== undefined && !entry.base) flags.push('基线为空')
      push(`- \`${label}\`${flags.length ? ` — **${flags.join(' / ')}**` : ''}`)
    }
    push('')
  }

  push('## 4. 命名碰撞', '')
  push('### 4.1 同名文件（跨目录）', '')
  for (const group of report.signals.naming.duplicateBasenames.slice(0, 40)) {
    push(`- \`${group.basename}\` ×${group.count}：${group.files.map((f) => `\`${f}\``).join('、')}`)
  }
  push('')
  push('### 4.2 同名 CSS', '')
  for (const group of report.signals.naming.duplicateCssBasenames) {
    push(`- \`${group.basename}\` ×${group.count}`)
  }
  push('')
  push('### 4.3 文件 X 与目录 X/ 并存', '')
  for (const entry of report.signals.naming.fileDirCollision) {
    push(`- \`${entry.file}\` ↔ \`${entry.dir}\``)
  }
  push('')
  push('### 4.4 目录名冗余前缀', '')
  for (const entry of report.signals.naming.redundantPrefixes) {
    push(`- \`${entry.file}\`（冗余前缀 \`${entry.prefix}\`）`)
  }
  push('')
  push('### 4.5 `-copy` 三义候选', '')
  for (const file of report.signals.naming.copyAmbiguous) push(`- \`${file}\``)
  push('')
  push('### 4.6 `-util.ts` 点号后缀', '')
  for (const file of report.signals.naming.utilDotted) push(`- \`${file}\``)
  push('')
  push('### 4.7 业务目录里的 `.config.ts`', '')
  for (const file of report.signals.naming.configInSrc) push(`- \`${file}\``)
  push('')
  push('### 4.8 含糊后缀', '')
  for (const file of report.signals.naming.vagueSuffixes) push(`- \`${file}\``)
  push('')
  push('### 4.9 `as xxx2` 别名（前 20）', '')
  for (const entry of report.signals.asAlias.slice(0, 20)) push(`- ${entry.count} 处：\`${entry.file}\``)
  push('')

  push('## 5. 逐目录结论', '')
  push('| 目录 | 文件 | 行数 | 结论 |', '| --- | ---: | ---: | --- |')
  for (const entry of report.directories) {
    push(`| \`${entry.dir}\` | ${entry.files} | ${entry.lines} | ${entry.action} |`)
  }
  push('')

  return `${lines.join('\n')}\n`
}

main()
