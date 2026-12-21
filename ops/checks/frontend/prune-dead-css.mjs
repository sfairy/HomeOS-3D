#!/usr/bin/env node
/** 删除「全仓没有任何引用」的 CSS 规则（项目内长期工具）。判据与 `geometry-audit.mjs` 的 `dead-class-selector` 规则逐条一致 —— 两处必须给出同一个答案，否则「能不能删」会变成「看哪个脚本先跑」。 */
import { readFileSync, writeFileSync } from 'node:fs'
import { relative } from 'node:path'
import postcss from 'postcss'
import { ROOT, isGeneratedSceneCopy, walk } from './audit-lib.mjs'

const APPLY = process.argv.includes('--write')
const JSON_OUT = process.argv.includes('--json')

/** 有意保留的「无引用」类，与 `geometry-audit.mjs` 的 KEEP_DEAD_CLASSES 保持一致。 */
const KEEP = new Set(['hos-visually-hidden', 'hos-tap-target'])

const CSS_ROOTS = ['homeos/frontend/src', 'homeos-store/frontend/src', 'packages/shared/src']
const STATIC_ROOTS = ['homeos/frontend/public/static/scripts', 'homeos-store/frontend/public/static']
const CORPUS_ROOTS = [
  'homeos/frontend/src',
  'homeos-store/frontend/src',
  'packages/shared',
  'homeos/frontend/index.html',
  'homeos-store/frontend/index.html',
]

const TRANSITION = /-(enter|leave)(-from|-to|-active)?$/
const CLASS = /\.([a-zA-Z][\w-]{2,})/g

function buildCorpus() {
  const chunks = []
  for (const root of CORPUS_ROOTS) {
    const absolute = `${ROOT}/${root.replace(/^\/+/, '')}`
    let single = null
    try {
      single = readFileSync(absolute, 'utf8')
    } catch {
      single = null
    }
    if (single !== null) {
      chunks.push(single)
      continue
    }
    for (const file of walk(absolute, ['.ts', '.vue', '.html', '.js', '.mjs'])) {
      if (file.includes('/vendor/') || file.includes('/node_modules/')) continue
      try {
        chunks.push(readFileSync(file, 'utf8'))
      } catch {
        // 读不到的语料不算引用
      }
    }
  }
  return chunks
}

const corpusChunks = buildCorpus()
const corpus = corpusChunks.join('\n')

/** 动态类名检测必须**逐文件**做：拼成一整串语料后，某个文件里一个落单的反引号就会把后面文件的模板字符串两两错配，`[^`]*` 会跨文件吞掉整段内容，于是漏掉本该保护的 `__query-grid` / `-cal-cell--future` 之类后缀。之所以要保护「插值后的字面后缀」：`QueryToolbar.vue` 用 `` `${viewPrefix}__query-card` `` 生成 `events-view__query-card` / `notifications-view__query-grid`，`UtilityMeterExpandPanel` 的 `ele-` / `gas-` / `w-` 前缀来自`utility-meter-presets.ts` 的数据表 —— 语料里既没有完整类名字面量，也没有`events-view-${…}` 这种「前缀-插值」形态，旧判据于是把它们判成死规则删掉：工具栏失去 flex/grid（筛选器竖排、内容区被挤成 0 高），水电气展开面板整块失去样式。 */
const dynamicPrefixes = new Set()
const dynamicSuffixes = new Set()
for (const chunk of corpusChunks) {
  for (const match of chunk.matchAll(/[`'"]([a-zA-Z][\w-]*?)-\$\{/g)) dynamicPrefixes.add(match[1])
  // 字符串拼接形式（如 `'hb-event-log-wall__state--' + colorToken`，同一字符串里可能还带基础类）：捕获末尾连字符前的类名前缀。
  for (const match of chunk.matchAll(/([a-zA-Z][\w-]*?)-+['"]\s*\+/g)) dynamicPrefixes.add(match[1])
  for (const template of chunk.matchAll(/`[^`]*`/g)) {
    for (const part of template[0].matchAll(/\$\{[^}]+\}([\w-]*)/g)) {
      if (part[1]) dynamicSuffixes.add(part[1])
    }
  }
}

/** 只跳过会与固定路径产物重复的源码；其余模块内样式仍作为独立样式源参与。 */
const STYLE_SOURCE_ROOTS = [
  'homeos/frontend/src/studio/layout-editor/styles',
  'homeos/frontend/src/studio/renderer/styles',
  'homeos/frontend/src/studio/authoring/styles',
  'homeos/frontend/src/studio/runtime/core/styles',
  'homeos/frontend/src/studio/interaction3d/styles',
]
const STYLE_COPY_SOURCE_FILES = new Set(['homeos/frontend/src/studio/runtime/presence/styles/presence-editor.css'])

const cssFiles = [
  ...CSS_ROOTS.flatMap((root) => walk(`${ROOT}/${root}`, ['.css'])),
  ...STATIC_ROOTS.flatMap((root) => walk(`${ROOT}/${root}`, ['.css'])),
].filter((file) => {
  const rel = relative(ROOT, file).replace(/\\/g, '/')
  return !STYLE_COPY_SOURCE_FILES.has(rel) && !STYLE_SOURCE_ROOTS.some((sourceRoot) => rel.startsWith(`${sourceRoot}/`))
})

const report = []
let totalRules = 0
let totalFiles = 0

for (const file of cssFiles) {
  const rel = relative(ROOT, file).replace(/\\/g, '/')
  if (isGeneratedSceneCopy(rel)) continue
  if (/font-awesome|font\.min\.css|ui-icons|\/vendor\//.test(rel)) continue

  const source = readFileSync(file, 'utf8')
  let root
  try {
    root = postcss.parse(source, { from: file })
  } catch (error) {
    console.error(`SKIP(parse) ${rel}: ${error.message}`)
    continue
  }

  const removed = []
  root.walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && rule.parent.name === 'keyframes') return
    const selector = rule.selector
    if (selector.startsWith('@')) return
    const compounds = selector.split(/[\s>,+~]+/).filter(Boolean)
    if (!compounds.length) return
    const purelyClass = compounds.every((compound) => /^\.[a-zA-Z][\w-]*(?::[a-zA-Z-]+(?:\([^)]*\))?)*$/.test(compound))
    if (!purelyClass) return
    const classes = [...selector.matchAll(CLASS)].map((match) => match[1])
    if (!classes.length) return
    const definesVariables = rule.nodes?.some(
      (node) => node.type === 'decl' && String(node.prop || '').startsWith('--'),
    )
    if (definesVariables) return
    const isDead = classes.every(
      (name) =>
        !corpus.includes(name) &&
        !TRANSITION.test(name) &&
        !KEEP.has(name) &&
        ![...dynamicPrefixes].some((prefix) => name.startsWith(`${prefix}-`)) &&
        ![...dynamicSuffixes].some((suffix) => name.endsWith(suffix)),
    )
    if (!isDead) return
    removed.push({ selector, line: rule.source?.start?.line })
    rule.remove()
  })

  if (!removed.length) continue
  totalRules += removed.length
  totalFiles += 1
  report.push({ file: rel, rules: removed })
  if (!JSON_OUT) {
    console.log(`${APPLY ? 'applied' : 'dry    '} ${String(removed.length).padStart(3)}  ${rel}`)
    for (const item of removed.slice(0, 4)) console.log(`          - ${item.selector.slice(0, 96)}`)
  }
  if (APPLY) writeFileSync(file, root.toString(), 'utf8')
}

if (JSON_OUT) {
  process.stdout.write(`${JSON.stringify({ apply: APPLY, totalRules, totalFiles, report }, null, 2)}\n`)
} else {
  console.log(`\n合计 ${totalRules} 条规则 / ${totalFiles} 个文件${APPLY ? '' : '（dry run，加 --write 才会删）'}`)
}
