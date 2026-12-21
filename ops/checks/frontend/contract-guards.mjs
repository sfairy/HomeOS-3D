#!/usr/bin/env node
/** 三条**契约检查**：防「路径写死、改名后静默失效」。`manifest.json` 顶层 `.js` 必须与这份白名单一一对应 —— 入口改名/新增而不改后端放行清单时，运行期 403/404，构建期不报。 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { ROOT as REPO_ROOT, walk } from './audit-lib.mjs'
import { NO_SKIP_DIRS, walkFiles } from '../../shared/fs.mjs'

const EXIT_OK = 0
const EXIT_FAIL = 1
const EXIT_SKIP = 3

function fail(title, details) {
  console.error(`${title}`)
  for (const line of details) console.error(`  - ${line}`)
  process.exit(EXIT_FAIL)
}

function ok(message) {
  console.log(message)
  process.exit(EXIT_OK)
}

/* runtime-manifest：runtime 源文件集合 ↔ manifest 条目集合 */

function checkRuntimeManifest() {
  const runtimeRoot = path.join(REPO_ROOT, 'homeos/frontend/src/studio/runtime')
  const runtimeConfigPath = path.join(REPO_ROOT, 'homeos/frontend/vite.runtime.config.ts')
  const manifestPath = path.join(REPO_ROOT, 'dist/homeos/frontend/modules/runtime/manifest.json')

  if (!fs.existsSync(manifestPath)) {
    console.log('SKIP：dist 里没有 runtime manifest（未构建）。先跑 `bun run build`。')
    process.exit(EXIT_SKIP)
  }

  const configText = fs.readFileSync(runtimeConfigPath, 'utf8')
  const entryBlock = configText.match(/const RUNTIME_PUBLIC_ENTRIES\s*=\s*\{([\s\S]*?)\}/)?.[1] ?? ''
  const publicEntries = [...entryBlock.matchAll(/['"]([^'"]+)['"]\s*:\s*['"]([^'"]+)['"]/g)].map((match) => ({
    key: match[1],
    source: match[2],
  }))
  const publicEntryKeys = publicEntries.map((entry) => entry.key)
  if (!publicEntryKeys.length) {
    fail('runtime-manifest 契约不一致：', [
      `无法从 ${path.relative(REPO_ROOT, runtimeConfigPath)} 解析 RUNTIME_PUBLIC_ENTRIES`,
    ])
  }

  const missingSources = publicEntries
    .map((entry) => entry.source)
    .filter((file) => !fs.existsSync(path.join(runtimeRoot, file)))
  const sourceEntries = publicEntryKeys.map((key) => `${key}.js`)

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const manifestEntries = new Set(
    (manifest.files ?? []).filter((file) => file.endsWith('.js') && !file.startsWith('chunks/')),
  )

  const missingInManifest = sourceEntries.filter((file) => !manifestEntries.has(file))
  const extraInManifest = [...manifestEntries].filter((file) => !sourceEntries.includes(file))

  // 每个 public entry 必须存在**外部消费者**（不在 studio/runtime 内部的文件里按公开 URL 引用）：
  // 只被 runtime 内部相对导入的模块不需要独立 URL，登记了只会诱导转发壳与清单漂移。
  const consumersRoots = [
    path.join(REPO_ROOT, 'homeos/frontend/src'),
    path.join(REPO_ROOT, 'homeos/frontend/index.html'),
  ]
  const consumerFiles = []
  for (const root of consumersRoots) {
    const stat = fs.existsSync(root) ? fs.statSync(root) : null
    if (!stat) continue
    if (stat.isFile()) consumerFiles.push(root)
    else {
      consumerFiles.push(
        ...walkFiles(root, { skipDirs: NO_SKIP_DIRS, exts: ['.ts', '.js', '.mjs', '.vue', '.html'] }).filter(
          (file) => !path.relative(root, file).replace(/\\/g, '/').startsWith('studio/runtime/'),
        ),
      )
    }
  }
  const consumerSources = consumerFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n')
  const unregisteredConsumers = publicEntryKeys.filter(
    (key) => !consumerSources.includes(`/api/v1/modules/interaction3d/${key}.js`),
  )

  const runtimeOut = path.dirname(manifestPath)
  // 纯转发壳：整个文件只有 import/export ... from 语句，实现被 Rolldown 抽进了其他 chunk。入口必须自带实现——否则公开 URL 只拿到一行转发；chunk 同理，避免逐层转发。
  const RE_EXPORT_ONLY =
    /^\s*(?:(?:import\s*(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?)\s*from\s*["'][^"']+["']|import\s*["'][^"']+["']|export\s*(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?)(?:\s*from\s*["'][^"']+["'])?)\s*;?\s*)+$/
  const forwardingShells = walkFiles(runtimeOut, {
    skipDirs: NO_SKIP_DIRS,
    includeHiddenDirs: true,
    exts: ['.js'],
  })
    .filter((file) => {
      const code = fs
        .readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .trim()
      return RE_EXPORT_ONLY.test(code)
    })
    .map((file) => path.relative(runtimeOut, file).replace(/\\/g, '/'))
    .sort()

  if (
    missingSources.length ||
    missingInManifest.length ||
    extraInManifest.length ||
    forwardingShells.length ||
    unregisteredConsumers.length
  ) {
    const details = []
    if (missingSources.length) {
      details.push(`白名单声明的源码不存在：${missingSources.slice(0, 8).join('、')}`)
    }
    if (missingInManifest.length) {
      details.push(`白名单有但 manifest 没有（后端会 403）：${missingInManifest.slice(0, 8).join('、')}`)
    }
    if (extraInManifest.length) {
      details.push(`manifest 有但白名单没有（陈旧条目）：${extraInManifest.slice(0, 8).join('、')}`)
    }
    if (unregisteredConsumers.length) {
      details.push(
        `白名单声明但没有外部 URL 消费者（只被 runtime 内部引用应删除登记）：${unregisteredConsumers.join('、')}`,
      )
    }
    if (forwardingShells.length) {
      details.push(`runtime 产物存在纯转发壳（实现被抽进其他 chunk）：${forwardingShells.slice(0, 8).join('、')}`)
      details.push('请确认该模块确实需要独立 URL；只被内部或主应用静态 import 的模块不要登记为 public entry。')
    }
    details.push('runtime 文件名就是公开 URL 的一段 —— 改名必须同批改后端放行清单。')
    fail('runtime-manifest 契约不一致：', details)
  }

  ok(`runtime-manifest 一致（${sourceEntries.length} 个 public entry 逐条对应、均自带实现且存在外部 URL 消费者）。`)
}

/* package-exports：shared 的 exports 必须指向真实文件 */

function checkPackageExports() {
  const pkgPath = path.join(REPO_ROOT, 'packages/shared/package.json')
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  const broken = []

  const visit = (target, exportKey) => {
    if (typeof target === 'string') {
      // 只校验指向源码的条目：dist 是构建产物，未构建时不存在属正常。
      if (!target.startsWith('./src/')) return
      const abs = path.join(REPO_ROOT, 'packages/shared', target)
      if (!fs.existsSync(abs)) broken.push(`${exportKey} -> ${target}`)
      return
    }
    if (target && typeof target === 'object') {
      for (const nested of Object.values(target)) visit(nested, exportKey)
    }
  }

  for (const [exportKey, target] of Object.entries(pkg.exports ?? {})) visit(target, exportKey)

  if (broken.length) {
    fail('package-exports 失效：', [
      ...broken,
      '合并/改名 shared 下的文件时必须同批改 package.json 的 exports',
      '否则 homeos-store 会在运行期 import 失败，而构建期不一定报。',
    ])
  }

  const srcExports = Object.entries(pkg.exports ?? {}).filter(([, target]) => {
    if (typeof target === 'string') return target.startsWith('./src/')
    return JSON.stringify(target).includes('./src/')
  })
  ok(`package-exports 全部可解析（${srcExports.length} 条指向 src 的入口）。`)
}

/* biome-guards：每条分层守卫必须仍匹配到文件 */

function checkBiomeGuards() {
  const biomePath = path.join(REPO_ROOT, 'biome.json')
  const config = JSON.parse(fs.readFileSync(biomePath, 'utf8'))
  const guards = []

  for (const override of config.overrides ?? []) {
    const restricted = override.linter?.rules?.style?.noRestrictedImports
    if (!restricted) continue
    const includes = override.includes ?? []
    const patterns = restricted.options?.patterns ?? []
    guards.push({ includes, patterns, message: patterns[0]?.message ?? '(无说明)' })
  }

  if (!guards.length) fail('biome-guards：没有找到任何 noRestrictedImports 守卫。', ['分层约束整批消失了？'])

  const dead = []
  for (const guard of guards) {
    const matched = guard.includes.filter((include) => expandInclude(include).length > 0)
    if (!matched.length) {
      dead.push(`守卫「${guard.message}」的 includes 全部匹配不到文件：${guard.includes.join('、')}`)
      continue
    }
    // patterns 里的路径式 pattern（`**/app/editor/**`）也必须在仓库里存在
    for (const pattern of guard.patterns) {
      for (const group of pattern.group ?? []) {
        if (!group.startsWith('**/')) continue
        const probe = group.replace(/\*\*.*$/, '').replace(/^\*\*\//, '')
        if (!probe) continue
        if (!matched.some((include) => include.includes(probe))) {
          dead.push(`守卫「${pattern.message}」的 pattern \`${group}\` 在仓库里找不到对应目录（改名后成了死字符串？）`)
        }
      }
    }
  }

  if (dead.length) {
    fail('biome-guards 有死守卫：', [
      ...dead,
      '守卫生效时 format:check 是全绿的 —— 匹配不到任何文件也不会报错。',
      '改名/移动目录后必须同批改写这里的 includes 与 patterns。',
    ])
  }

  ok(`biome-guards 全部有效（${guards.length} 条分层守卫都能匹配到文件）。`)
}

/** 把一个 biome include 展开成实际文件（`dir/**` 形式足够，本仓库的 include 都很直白）。 */
function expandInclude(include) {
  if (!include.includes('*')) {
    const abs = path.join(REPO_ROOT, include)
    return fs.existsSync(abs) ? [include] : []
  }
  const base = include.split('**')[0].replace(/\/$/, '')
  const absBase = path.join(REPO_ROOT, base)
  if (!fs.existsSync(absBase)) return []
  return walk(absBase, ['']).map((file) => path.relative(REPO_ROOT, file))
}

/* 入口 */

/* unresolved-imports：所有相对/别名说明符必须能解析到真实文件 */

/** 为什么需要它：`typecheck` 看不见字符串里的路径。 */
function checkUnresolvedImports() {
  const SRC_ROOTS = ['homeos/frontend/src', 'homeos-store/frontend/src', 'packages/shared/src']
  const ALIASES = [
    ['@/', 'homeos/frontend/src/'],
    ['@store/', 'homeos-store/frontend/src/'],
    ['@homeos/shared/', 'packages/shared/src/'],
  ]
  const SPEC_RE = /(?:from\s*|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g

  const exists = (base) =>
    [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      `${base}.vue`,
      `${base}.css`,
      `${base}.mjs`,
      `${base}.js`,
      path.join(base, 'index.ts'),
      path.join(base, 'index.js'),
    ].some((candidate) => fs.existsSync(path.join(REPO_ROOT, candidate)))

  const sharedPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'packages/shared/package.json'), 'utf8'))
  const resolveSharedExport = (specifier) => {
    const rest = specifier === '@homeos/shared' ? '' : specifier.slice('@homeos/shared/'.length)
    const exportKey = rest ? `./${rest}` : '.'
    const target = sharedPkg.exports?.[exportKey]
    if (!target) return null
    const resolved = typeof target === 'string' ? target : (target.import ?? target.default ?? target.types)
    return typeof resolved === 'string' ? resolved : null
  }

  const files = SRC_ROOTS.flatMap((root) =>
    walk(path.join(REPO_ROOT, root), ['.ts', '.tsx', '.vue', '.mjs', '.js']).filter((file) => !file.endsWith('.d.ts')),
  )

  const broken = []
  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, '/')
    // 去掉注释后再扫：注释里会写示例说明符（`'...'`、`'./<域>/<文件>'`），以及「别写成 `import './x'`」这类反例 —— 它们不是真引用。
    const raw = fs.readFileSync(file, 'utf8')
    const text = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/^\s*\*.*$/gm, '')

    // 收集说明符：import/from/import() 之外，还要算上 Vue 的`<style src="./x.css">` 与 `<style scoped src="./x.css">` —— 这两类写在标签属性里，`tsc` 与构建前的静态分析都看不见，2026-12-01 合并 CSS 时正是漏了它们、构建报 7 个 ENOENT。
    const specifiers = [...text.matchAll(SPEC_RE)].map((match) => match[1])
    for (const match of text.matchAll(/<style\b[^>]*\bsrc=["']([^"']+)["']/g)) {
      specifiers.push(match[1])
    }

    for (const specifier of specifiers) {
      // 占位符（含 `...` / 尖括号）不是真路径
      if (specifier === '...' || /[<>]/.test(specifier)) continue
      let base = null
      if (specifier === '@homeos/shared' || specifier.startsWith('@homeos/shared/')) {
        const exportTarget = resolveSharedExport(specifier)
        if (exportTarget) {
          const candidate = path.join(REPO_ROOT, 'packages/shared', exportTarget)
          if (!fs.existsSync(candidate)) {
            broken.push(`${rel}  →  ${specifier}`)
          }
          continue
        }
      }
      for (const [prefix, target] of ALIASES) {
        if (specifier.startsWith(prefix)) {
          base = path.join(REPO_ROOT, target, specifier.slice(prefix.length))
          break
        }
      }
      if (!base) {
        if (!specifier.startsWith('.')) continue
        base = path.resolve(path.dirname(file), specifier)
      }
      if (!exists(path.relative(REPO_ROOT, base).replace(/\\/g, '/'))) {
        broken.push(`${rel}  →  ${specifier}`)
      }
    }
  }

  if (broken.length) {
    fail(
      'unresolved-imports：以下说明符解析不到文件（typecheck 看不见它们）：',
      [
        ...broken.slice(0, 30),
        broken.length > 30 ? `… 另有 ${broken.length - 30} 条` : '',
        '',
        '常见原因：目录扁平化后路径没跟着改（router 的 import()、.vue 的异步组件、',
        '按路径读源码的 ops 检查）。这些在 typecheck 里全是绿的，只在构建/运行期炸。',
      ].filter(Boolean),
    )
  }

  ok(`unresolved-imports 全部可解析（${files.length} 个文件）。`)
}

/* vue-custom-elements：SFC 模板里的 `hb-*` 标签 ↔ vite isCustomElement 声明 */

/** `.vue` 模板里写 `<hb-choice>` 这类**运行期注册的自定义元素**时，必须在 `vite.config.ts` 的 `vue({ template: { compilerOptions: { isCustomElement } } })` 里放行。 */
function checkVueCustomElements() {
  const APPS = [
    { root: 'homeos/frontend/src', config: 'homeos/frontend/vite.config.ts' },
    { root: 'homeos-store/frontend/src', config: 'homeos-store/frontend/vite.config.ts' },
  ]
  // 只认 `hb-` 前缀：这是本仓库自定义元素的命名约定（choice-control）。
  const TAG_RE = /<(hb-[a-z0-9-]+)/g
  const DECLARED_RE = /tag\s*===\s*['"]([^'"]+)['"]/g

  const problems = []
  let scanned = 0
  for (const app of APPS) {
    const rootAbs = path.join(REPO_ROOT, app.root)
    if (!fs.existsSync(rootAbs)) continue
    const configAbs = path.join(REPO_ROOT, app.config)
    const configText = fs.existsSync(configAbs) ? fs.readFileSync(configAbs, 'utf8') : ''
    const declared = new Set([...configText.matchAll(DECLARED_RE)].map((match) => match[1]))

    const files = []
    const stack = [rootAbs]
    while (stack.length) {
      const dir = stack.pop()
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          stack.push(full)
          continue
        }
        if (entry.isFile() && entry.name.endsWith('.vue')) files.push(full)
      }
    }

    for (const file of files) {
      scanned += 1
      const text = fs.readFileSync(file, 'utf8')
      const used = new Set([...text.matchAll(TAG_RE)].map((match) => match[1]))
      for (const tag of used) {
        if (declared.has(tag)) continue
        problems.push(`${path.relative(REPO_ROOT, file).replace(/\\/g, '/')} 用了 <${tag}>，但 ${app.config} 没有声明`)
      }
    }
  }

  if (problems.length) {
    fail(`vue-custom-elements：${problems.length} 处自定义元素未在编译器放行（浏览器只会打一条警告）`, [
      ...problems,
      '',
      '修法：在对应 vite.config.ts 的 `vue({ template: { compilerOptions: ... } })` 里加',
      "  isCustomElement: (tag) => tag === '<标签名>'",
      '只放行具体标签，不要整体放行 `hb-` 前缀 —— 将来真有同名 Vue 组件会被静默降级成原生元素。',
    ])
  }
  ok(`vue-custom-elements：${scanned} 个 .vue 模板里的 hb-* 标签都已在编译器放行。`)
}

const CHECKS = {
  'runtime-manifest': checkRuntimeManifest,
  'package-exports': checkPackageExports,
  'biome-guards': checkBiomeGuards,
  'unresolved-imports': checkUnresolvedImports,
  'vue-custom-elements': checkVueCustomElements,
}

const name = process.argv[2]
if (!name || !CHECKS[name]) {
  console.error(`contract-guards：未知检查 \`${name ?? ''}\`。可用：${Object.keys(CHECKS).join(' / ')}`)
  process.exit(EXIT_FAIL)
}

CHECKS[name]()
