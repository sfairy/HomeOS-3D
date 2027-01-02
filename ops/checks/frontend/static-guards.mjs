#!/usr/bin/env node
/**
 * 前端静态守卫统一入口（合并原 contract-guards / check-studio-deps / component-tags /
 * lifecycle-listeners / scene-depth-drift）。
 *
 * 用法：
 * - `node ops/checks/frontend/static-guards.mjs` 运行全部守卫
 * - `node ops/checks/frontend/static-guards.mjs <name>` 只跑某一项（调试）
 */
import fs from 'node:fs'
import path from 'node:path'

import { parse } from '@vue/compiler-sfc'

import { ROOT as REPO_ROOT, walk } from './audit-lib.mjs'
import { NO_SKIP_DIRS, walkFiles } from '../../shared/fs.mjs'

const result = (ok, message, details = [], skipped = false) => ({ ok, message, details, skipped })
const passed = (message) => result(true, message)

/* ───────────────────────── runtime-manifest ───────────────────────── */

function checkRuntimeManifest() {
  const runtimeRoot = path.join(REPO_ROOT, 'homeos/frontend/src/studio/runtime')
  const runtimeConfigPath = path.join(REPO_ROOT, 'homeos/frontend/vite.runtime.config.ts')
  const manifestPath = path.join(REPO_ROOT, 'dist/homeos/frontend/modules/runtime/manifest.json')

  if (!fs.existsSync(manifestPath)) {
    return result(true, 'dist 里没有 runtime manifest（未构建），先跑 `bun run build`。', [], true)
  }

  const configText = fs.readFileSync(runtimeConfigPath, 'utf8')
  const entryBlock = configText.match(/const RUNTIME_PUBLIC_ENTRIES\s*=\s*\{([\s\S]*?)\}/)?.[1] ?? ''
  const publicEntries = [...entryBlock.matchAll(/['"]([^'"]+)['"]\s*:\s*['"]([^'"]+)['"]/g)].map((match) => ({
    key: match[1],
    source: match[2],
  }))
  const publicEntryKeys = publicEntries.map((entry) => entry.key)
  if (!publicEntryKeys.length) {
    return result(false, 'runtime-manifest 契约不一致：', [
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
    if (missingSources.length) details.push(`白名单声明的源码不存在：${missingSources.slice(0, 8).join('、')}`)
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
    return result(false, 'runtime-manifest 契约不一致：', details)
  }
  return passed(
    `runtime-manifest 一致（${sourceEntries.length} 个 public entry 逐条对应、均自带实现且存在外部 URL 消费者）。`,
  )
}

/* ───────────────────────── package-exports ───────────────────────── */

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
    return result(false, 'package-exports 失效：', [
      ...broken,
      '合并/改名 shared 下的文件时必须同批改 package.json 的 exports',
      '否则 homeos-store 会在运行期 import 失败，而构建期不一定报。',
    ])
  }
  const srcExports = Object.entries(pkg.exports ?? {}).filter(([, target]) => {
    if (typeof target === 'string') return target.startsWith('./src/')
    return JSON.stringify(target).includes('./src/')
  })
  return passed(`package-exports 全部可解析（${srcExports.length} 条指向 src 的入口）。`)
}

/* ───────────────────────── biome-guards ───────────────────────── */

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
  if (!guards.length) {
    return result(false, 'biome-guards：没有找到任何 noRestrictedImports 守卫。', ['分层约束整批消失了？'])
  }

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
    return result(false, 'biome-guards 有死守卫：', [
      ...dead,
      '守卫生效时 format:check 是全绿的 —— 匹配不到任何文件也不会报错。',
      '改名/移动目录后必须同批改写这里的 includes 与 patterns。',
    ])
  }
  return passed(`biome-guards 全部有效（${guards.length} 条分层守卫都能匹配到文件）。`)
}

/* ───────────────────────── unresolved-imports ───────────────────────── */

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

    // 收集说明符：import/from/import() 之外，还要算上 Vue 的`<style src="./x.css">` 与 `<style scoped src="./x.css">` —— 这两类写在标签属性里，`tsc` 与构建前的静态分析都看不见。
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
          if (!fs.existsSync(candidate)) broken.push(`${rel}  →  ${specifier}`)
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
    return result(
      false,
      'unresolved-imports：以下说明符解析不到文件（typecheck 看不见它们）：',
      [
        ...broken.slice(0, 30),
        broken.length > 30 ? `… 另有 ${broken.length - 30} 条` : '',
        '',
        '常见原因：目录扁平化后路径没跟着改（router 的 import()、.vue 的异步组件、按路径读源码的 ops 检查）。这些在 typecheck 里全是绿的，只在构建/运行期炸。',
      ].filter(Boolean),
    )
  }
  return passed(`unresolved-imports 全部可解析（${files.length} 个文件）。`)
}

/* ───────────────────────── vue-custom-elements ───────────────────────── */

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
    return result(false, `vue-custom-elements：${problems.length} 处自定义元素未在编译器放行（浏览器只会打一条警告）`, [
      ...problems,
      '',
      '修法：在对应 vite.config.ts 的 `vue({ template: { compilerOptions: ... } })` 里加',
      "  isCustomElement: (tag) => tag === '<标签名>'",
      '只放行具体标签，不要整体放行 `hb-` 前缀 —— 将来真有同名 Vue 组件会被静默降级成原生元素。',
    ])
  }
  return passed(`vue-custom-elements：${scanned} 个 .vue 模板里的 hb-* 标签都已在编译器放行。`)
}

/* ───────────────────────── studio-deps ───────────────────────── */

function checkStudioDeps() {
  const SRC = path.join(REPO_ROOT, 'homeos/frontend/src')
  const STUDIO_DIR = path.join(SRC, 'studio')
  // 既存深度导入（只减不增）。修掉一条就删一行；新增一条必须在此显式登记，评审时可见。
  const ALLOWLIST = new Set([])
  const DEEP_STUDIO_IMPORT = /from\s+['"]@\/studio\/([^'"]+)['"]/g

  const violations = []
  for (const file of walk(SRC, ['.ts', '.tsx', '.vue'])) {
    if (file.startsWith(STUDIO_DIR + path.sep)) continue
    const rel = path.relative(SRC, file).split(path.sep).join('/')
    const text = fs.readFileSync(file, 'utf8')
    for (const match of text.matchAll(DEEP_STUDIO_IMPORT)) {
      // `@/studio/index` 等价于 barrel 入口 `@/studio`，不算深度导入。
      if (match[1] === 'index') continue
      const key = `${rel}: @/studio/${match[1]}`
      if (!ALLOWLIST.has(key)) violations.push(key)
    }
  }

  if (violations.length) {
    return result(false, 'studio 依赖边界违规（根代码只允许 import "@/studio"）：', [
      ...violations,
      '',
      `共 ${violations.length} 处。规则登记在 ops/checks/frontend/static-guards.mjs。`,
    ])
  }
  return passed(`studio 依赖边界通过（已知深度导入 ${ALLOWLIST.size} 处，只减不增）。`)
}

/* ───────────────────────── component-tags ───────────────────────── */

const VUE_ROOTS = ['homeos/frontend/src', 'homeos-store/frontend/src']
/** Vue 内置组件（大小写不敏感地按 PascalCase 比对）。 */
const BUILTIN = new Set(['Teleport', 'Transition', 'TransitionGroup', 'KeepAlive', 'Suspense', 'Component'])
/** `main.ts` 里 `app.component(...)` 全局注册的组件。新增全局注册要同步这里。 */
const GLOBAL_REGISTERED = new Set(['VSkeleton', 'VEmptyState', 'VPanelSkeleton'])
/** vue-router 自动注册的组件。 */
const ROUTER = new Set(['RouterLink', 'RouterView'])

function toPascal(tag) {
  if (!tag.includes('-')) return tag
  return tag
    .split('-')
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join('')
}

function collectBindings(script) {
  const bound = new Set()
  for (const m of script.matchAll(/import\s+([A-Za-z_$][\w$]*)\s*(?:,\s*\{[^}]*\})?\s*from/g)) {
    bound.add(m[1])
  }
  for (const m of script.matchAll(/import\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part
        .split(/\s+as\s+/)
        .pop()
        ?.trim()
      if (name) bound.add(name)
    }
  }
  for (const m of script.matchAll(/(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) {
    bound.add(m[1])
  }
  // 解构声明：`const { A, B: C = d } = useX()` —— 模板里用到的图标常量常走这条路。
  for (const m of script.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    for (const part of m[1].split(',')) {
      const raw = part.split('=')[0].trim()
      if (!raw) continue
      const name = (raw.includes(':') ? raw.split(':').pop() : raw).trim()
      if (/^[A-Za-z_$][\w$]*$/.test(name)) bound.add(name)
    }
  }
  return bound
}

/** 递归收集模板 AST 里的组件标签。 */
function collectComponentTags(node, out = []) {
  if (!node) return out
  if (Array.isArray(node)) {
    for (const child of node) collectComponentTags(child, out)
    return out
  }
  if (node.type === 1) {
    if (node.tagType === 1) out.push(node.tag)
    collectComponentTags(node.children, out)
  } else if (node.type === 11 /* FOR */) {
    collectComponentTags(node.children, out)
  } else if (node.type === 12 /* IF */) {
    for (const branch of node.branches) collectComponentTags(branch.children, out)
  } else if (node.children) {
    collectComponentTags(node.children, out)
  }
  return out
}

function checkComponentTags() {
  const problems = []
  let scanned = 0
  for (const root of VUE_ROOTS) {
    for (const file of walkFiles(path.join(REPO_ROOT, root), { exts: ['.vue'] })) {
      const source = fs.readFileSync(file, 'utf8')
      const { descriptor, errors } = parse(source, { filename: file })
      if (errors.length) continue
      if (!descriptor.template) continue
      scanned += 1
      const script = `${descriptor.script?.content ?? ''}\n${descriptor.scriptSetup?.content ?? ''}`
      const bound = collectBindings(script)
      for (const tag of new Set(collectComponentTags(descriptor.template.ast))) {
        if (tag.includes('-')) continue // 自定义元素，另有守卫
        const name = toPascal(tag)
        const normalized = name[0] ? name[0].toUpperCase() + name.slice(1) : name
        if (BUILTIN.has(normalized) || GLOBAL_REGISTERED.has(normalized) || ROUTER.has(normalized)) continue
        if (bound.has(normalized)) continue
        problems.push(`${path.relative(REPO_ROOT, file).replace(/\\/g, '/')}: <${tag}> 未在本文件绑定`)
      }
    }
  }

  if (problems.length) {
    return result(
      false,
      `component-tags：${problems.length} 处以大写开头的模板标签找不到本地绑定（运行期只会静默 warning）`,
      [...problems, '', '修法：补 import / 全局注册，或确认它是内置组件（Vue / vue-router）后加入本脚本的放行表。'],
    )
  }
  return passed(`component-tags：${scanned} 个 .vue 模板的组件标签都能解析到绑定。`)
}

/* ───────────────────────── lifecycle-listeners ───────────────────────── */

function checkLifecycleListeners() {
  const STUDIO = 'homeos/frontend/src/studio'
  /** 已迁到 `EditorResources` 的文件（相对 studio 根）。 */
  const MIGRATED_SCOPES = new Map([
    [
      'authoring/app/runtime/keyboard-shortcuts.ts',
      '经 deps.resources 登记（window 键盘/网络/页面生命周期事件共 9 处）',
    ],
  ])
  /** 直接对 document / window / globalThis 注册的写法。 */
  const DIRECT_LONG_LIVED = /\b(?:document|window|globalThis)\s*\.\s*addEventListener\s*\(/g

  const failures = []
  for (const [relPath, reason] of MIGRATED_SCOPES) {
    const abs = path.join(REPO_ROOT, STUDIO, relPath)
    let text
    try {
      text = fs.readFileSync(abs, 'utf8')
    } catch {
      failures.push(`${relPath} 不存在（清单过期）`)
      continue
    }
    // 允许的例外：`legacy-scope` 适配层自己、以及注释里的说明文字。
    const code = text
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('*') && !line.trimStart().startsWith('//'))
      .join('\n')
    const hits = [...code.matchAll(DIRECT_LONG_LIVED)].length
    if (hits > 0) {
      failures.push(`${relPath} 仍有 ${hits} 处直接注册（${reason}；应改为 resources.on(...)）`)
    }
  }

  if (failures.length) {
    return result(false, '长生命周期监听守卫：已迁移模块不得退回直接注册。', failures)
  }
  return passed(`长生命周期监听守卫通过：已迁移 ${MIGRATED_SCOPES.size} 个模块均经 EditorResources 登记。`)
}

/* ───────────────────────── scene-depth-drift ───────────────────────── */

function extractSceneDepthSignals(rawText) {
  // 阈值在真源里是模板串插值、在兜底件里是字符串拼接：先归一到同一个记号再比对，否则「写法不同」会被误报成「判据漂移」。
  const text = rawText
    .replace(/\$\{TABLET_MIN_WIDTH\}/g, 'TABLET_MIN_WIDTH')
    .replace(/'\s*\+\s*TABLET_MIN_WIDTH\s*\+\s*'/g, 'TABLET_MIN_WIDTH')

  const queries = new Set()
  for (const match of text.matchAll(/['"`(]\(((?:pointer|hover|prefers-reduced-motion|min-width)[^)'"`]*)\)/g)) {
    queries.add(`(${match[1]})`)
  }
  // 阈值：两侧都写成 `TABLET_MIN_WIDTH = 768`。
  const width = text.match(/TABLET_MIN_WIDTH\s*=\s*(\d+)/)?.[1] ?? null
  // 档位名与次序。
  const tiers = [...text.matchAll(/\b(frozen|ambient|full)\s*[:=]\s*(\d)/g)].map((m) => `${m[1]}=${m[2]}`)
  const tierSet = new Set(tiers)
  return {
    queries: [...queries].sort(),
    width,
    tiers: [...tierSet].sort(),
    multiTouch: /maxTouchPoints\s*\|\|\s*0\)\s*>\s*1/.test(text) || /maxTouchPoints[^;]{0,40}>\s*1/.test(text),
    touchClass: text.includes('hos-touch'),
    motionAttr: text.includes('data-hos-motion') || text.includes('hosMotion'),
  }
}

function checkSceneDepthDrift() {
  const SOURCE = 'packages/shared/src/domain/scene/touch-profile.ts'
  const FALLBACK = 'homeos/frontend/public/static/auth/scene/scene-depth.js'
  const sourcePath = path.join(REPO_ROOT, SOURCE)
  const fallbackPath = path.join(REPO_ROOT, FALLBACK)
  const missing = [sourcePath, fallbackPath].filter((file) => !fs.existsSync(file))
  if (missing.length) {
    return result(
      false,
      'scene-depth 漂移守卫：缺少文件',
      missing.map((file) => path.relative(REPO_ROOT, file)),
    )
  }

  const source = extractSceneDepthSignals(fs.readFileSync(sourcePath, 'utf8'))
  const fallback = extractSceneDepthSignals(fs.readFileSync(fallbackPath, 'utf8'))

  const diffs = []
  const compare = (key, label) => {
    const a = JSON.stringify(source[key])
    const b = JSON.stringify(fallback[key])
    if (a !== b) diffs.push(`${label}\n    真源 ${SOURCE}: ${a}\n    兜底 ${FALLBACK}: ${b}`)
  }
  compare('queries', '媒体查询串')
  compare('width', '平板下限宽度 TABLET_MIN_WIDTH')
  compare('tiers', '档位名与次序')
  compare('multiTouch', '多触点判定（maxTouchPoints > 1）')
  compare('touchClass', '手持档标记 class（hos-touch）')
  compare('motionAttr', '动效档位属性（data-hos-motion）')

  if (diffs.length) {
    return result(false, 'scene-depth 判据漂移：两份文件的判据信号面不一致（兜底件不能 import，只能手抄）。', [
      ...diffs,
      '',
      `请同步：${FALLBACK}`,
      `    ← 真源 ${SOURCE}`,
    ])
  }
  return passed(`scene-depth 判据一致（媒体查询 ${source.queries.length} 条、阈值 ${source.width}px）。`)
}

/* ───────────────────────── any-budget（只减不增） ───────────────────────── */

function checkAnyBudget() {
  // 存量 any 基线（2027-01-02 前端重构 P0-①）：只减不增。消除一处就下调一行；新增 any 必须在此登记并说明理由。
  const BASELINES = [
    { root: 'homeos/frontend/src', count: 16119, label: ':any（含注释）' },
    { root: 'homeos/frontend/src', count: 810, label: 'as any（含注释）' },
    { root: 'homeos-store/frontend/src', count: 0, label: '商店 :any' },
    { root: 'homeos-store/frontend/src', count: 0, label: '商店 as any' },
  ]
  const PATTERNS = [/: any\b/g, /\bas any\b/g]

  const failures = []
  let index = 0
  for (const baseline of BASELINES) {
    const pattern = PATTERNS[index % PATTERNS.length]
    index += 1
    let total = 0
    for (const file of walk(path.join(REPO_ROOT, baseline.root), ['.ts', '.tsx', '.vue'])) {
      total += [...fs.readFileSync(file, 'utf8').matchAll(pattern)].length
    }
    if (total > baseline.count) {
      failures.push(
        `${baseline.root} 的 ${baseline.label} 从基线 ${baseline.count} 涨到 ${total}（+${total - baseline.count}）。存量 any 只减不增：消除后下调本清单，确需新增请在评审中说明。`,
      )
    }
  }

  if (failures.length) {
    return result(false, 'any-budget：any 计数超出基线（重构方案 P0-① any 收敛守卫）：', failures)
  }
  return passed(`any-budget 通过：${BASELINES.length} 条基线均未上涨（只减不增）。`)
}

/* ───────────────────────── 入口 ───────────────────────── */

const CHECKS = {
  'runtime-manifest': checkRuntimeManifest,
  'package-exports': checkPackageExports,
  'biome-guards': checkBiomeGuards,
  'unresolved-imports': checkUnresolvedImports,
  'vue-custom-elements': checkVueCustomElements,
  'studio-deps': checkStudioDeps,
  'component-tags': checkComponentTags,
  'lifecycle-listeners': checkLifecycleListeners,
  'scene-depth-drift': checkSceneDepthDrift,
  'any-budget': checkAnyBudget,
}

const names = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
const selected = names.length ? names : Object.keys(CHECKS)
for (const name of selected) {
  if (!CHECKS[name]) {
    console.error(`static-guards：未知检查 \`${name}\`。可用：${Object.keys(CHECKS).join(' / ')}`)
    process.exit(1)
  }
}

const failures = []
let passedCount = 0
let skippedCount = 0
for (const name of selected) {
  const outcome = CHECKS[name]()
  if (!outcome.ok) {
    failures.push({ name, ...outcome })
    console.error(`  ✗ ${name}：${outcome.message}`)
    for (const line of outcome.details) console.error(`      ${line}`)
  } else if (outcome.skipped) {
    skippedCount += 1
    console.log(`  ↷ ${name}：${outcome.message}`)
  } else {
    passedCount += 1
    console.log(`  ✓ ${name}：${outcome.message}`)
  }
}

if (failures.length) {
  console.error(`\n前端静态守卫失败：${failures.length} 项（${failures.map((item) => item.name).join('、')}）`)
  process.exit(1)
}
console.log(`\n前端静态守卫通过：${passedCount} 项通过${skippedCount ? `，${skippedCount} 项跳过` : ''}。`)
