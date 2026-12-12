#!/usr/bin/env node
/**
 * 删除「全仓没有任何引用」的 CSS 规则（项目内长期工具）。
 *
 * 判据与 `geometry-audit.mjs` 的 `dead-class-selector` 规则逐条一致 —— 两处必须给出
 * 同一个答案，否则「能不能删」会变成「看哪个脚本先跑」：
 *
 * 1. 选择器里出现的每个 class 都在**全仓语料**（ts/vue/html/js/mjs）里检索不到
 *    （直接子串检索：模板字符串与数据表里的类名都会被算作「有引用」）；
 * 2. 不是 Vue 过渡类（`*-enter-from` / `*-leave-to` / `*-enter-active` …）；
 * 3. 不以「动态族前缀」开头（语料里出现过 `` `<prefix>-${…}` `` 的形态）；
 * 4. 规则体里**定义 `--*` 变量**的一律保留（变量会被别处的 `var()` 消费）。
 *
 * 只处理「纯 class 选择器」：含元素名 / `*` / `#id` / 属性选择器 / `:not(...)` 的一律跳过
 * —— `*:not(.x)` 里那个 class 只是**排除项**，删掉整条规则等于改掉对所有元素的样式。
 *
 * 覆盖范围：两套前端的 `src/**` 与 `public/static/**`（后者按路由真实加载，见
 * `studio/page-assets.ts`，不是死文件）。生成的 scene 副本与字体图标表整份跳过：图标类名
 * 是运行时按名拼接的（`fa-${name}`），静态判活必然误杀。
 *
 * 用法：
 *   node ops/checks/frontend/prune-dead-css.mjs            # 只列清单（dry run）
 *   node ops/checks/frontend/prune-dead-css.mjs --write    # 实际删除
 *   node ops/checks/frontend/prune-dead-css.mjs --json     # 机器可读清单
 *
 * 删完必须跑：`check:css-syntax`、`build:frontend`，并在浏览器里过一遍设置面板 /
 * 浮动部件弹窗 / auth 场景（`/static/auth/scene/*`）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { relative } from 'node:path'
import postcss from 'postcss'
import { ROOT, isGeneratedSceneCopy, walk } from './audit-lib.mjs'

const APPLY = process.argv.includes('--write')
const JSON_OUT = process.argv.includes('--json')

/** 有意保留的「无引用」类，与 `geometry-audit.mjs` 的 KEEP_DEAD_CLASSES 保持一致。 */
const KEEP = new Set(['hos-visually-hidden', 'hos-tap-target'])

const CSS_ROOTS = ['homeos/frontend/src', 'homeos-store/frontend/src', 'packages/shared/src']
const STATIC_ROOTS = ['homeos/frontend/public/static', 'homeos-store/frontend/public/static']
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

/**
 * 动态类名检测必须**逐文件**做：拼成一整串语料后，某个文件里一个落单的反引号就会
 * 把后面文件的模板字符串两两错配，`[^`]*` 会跨文件吞掉整段内容，于是漏掉本该保护
 * 的 `__query-grid` / `-cal-cell--future` 之类后缀。
 *
 * 之所以要保护「插值后的字面后缀」：`QueryToolbar.vue` 用 `` `${viewPrefix}__query-card` ``
 * 生成 `events-view__query-card` / `notifications-view__query-grid`，
 * `UtilityMeterExpandPanel` 的 `ele-` / `gas-` / `w-` 前缀来自
 * `utility-meter-presets.ts` 的数据表 —— 语料里既没有完整类名字面量，也没有
 * `events-view-${…}` 这种「前缀-插值」形态，旧判据于是把它们判成死规则删掉：
 * 工具栏失去 flex/grid（筛选器竖排、内容区被挤成 0 高），水电气展开面板整块失去样式。
 */
const dynamicPrefixes = new Set()
const dynamicSuffixes = new Set()
for (const chunk of corpusChunks) {
  for (const match of chunk.matchAll(/[`'"]([a-zA-Z][\w-]*?)-\$\{/g)) dynamicPrefixes.add(match[1])
  for (const template of chunk.matchAll(/`[^`]*`/g)) {
    for (const part of template[0].matchAll(/\$\{[^}]+\}([\w-]*)/g)) {
      if (part[1]) dynamicSuffixes.add(part[1])
    }
  }
}

const cssFiles = [
  ...CSS_ROOTS.flatMap((root) => walk(`${ROOT}/${root}`, ['.css'])),
  ...STATIC_ROOTS.flatMap((root) => walk(`${ROOT}/${root}`, ['.css'])),
]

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
