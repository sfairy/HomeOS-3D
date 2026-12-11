/**
 * 模板标签可达性守卫。
 *
 * 为什么需要它：Vue 对**未解析的 PascalCase 标签**只在运行期打一条 warning，
 * 既不进 `typecheck` 也不进 biome —— 改名漏改模板标签时，组件会静默渲染成空。
 * 本仓库刚把 180 个组件名去掉冗余前缀（见 `docs/engineering/vue-rename-map.md`），
 * 这类回归必须由门禁兜住。
 *
 * 判定：用 `@vue/compiler-sfc` 解析模板 AST，取 `tagType === 1`（COMPONENT）的元素，
 * 其标签必须能在本文件 `<script setup>` 找到绑定（import / const / function / class），
 * 或属于下表放行集合。带 `-` 的标签视为自定义元素（`hb-*`，另有
 * `contract-guards vue-custom-elements` 校验编译器放行）。
 *
 * 只扫 `src`，不含 `node_modules`／测试夹具。
 */
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { parse } from '@vue/compiler-sfc'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
const ROOTS = ['homeos/frontend/src', 'homeos-store/frontend/src']

/** Vue 内置组件（大小写不敏感地按 PascalCase 比对）。 */
const BUILTIN = new Set([
  'Teleport',
  'Transition',
  'TransitionGroup',
  'KeepAlive',
  'Suspense',
  'Component',
])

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
      const name = part.split(/\s+as\s+/).pop()?.trim()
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

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) await walk(abs, out)
    else if (abs.endsWith('.vue')) out.push(abs)
  }
  return out
}

const problems = []
let scanned = 0
for (const root of ROOTS) {
  for (const file of await walk(path.join(REPO_ROOT, root))) {
    const source = await readFile(file, 'utf8')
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
  console.error(
    `component-tags：${problems.length} 处以大写开头的模板标签找不到本地绑定（运行期只会静默 warning）`,
  )
  for (const item of problems) console.error(`  ✗ ${item}`)
  console.error(
    '\n修法：补 import / 全局注册，或确认它是内置组件（Vue / vue-router）后加入本脚本的放行表。',
  )
  process.exit(1)
}
console.log(`component-tags：${scanned} 个 .vue 模板的组件标签都能解析到绑定。`)
