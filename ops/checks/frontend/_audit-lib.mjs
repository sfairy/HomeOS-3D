#!/usr/bin/env node
/**
 * 前端审计公共库：文件遍历、Vue SFC 解析、CSS 块切分、报告落盘。
 *
 * 三个审计器（style / layout / perf）共用这里的扫描与输出逻辑，避免各写一份
 * walk / 正则 / 报告格式 —— 三份实现迟早会对同一个文件给出不同结论。
 *
 * 设计约束：
 * - **只读**：不修改任何源码，只在 `docs/analysis/frontend-audit-<date>/` 下落报告
 *   （`docs/` 已在 .gitignore，产物不入库）。
 * - **不猜语法**：`.vue` 的 `<style>` 块用 `@vue/compiler-sfc` 解析，拿到真实
 *   `content` 与起始行号；只有模板部分才用标签扫描器（模板 AST 未暴露给本脚本）。
 * - **可复跑**：同一份源码两次运行必须给出同样的条目顺序与计数，便于做前后对比。
 */

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const compilerSfc = require('@vue/compiler-sfc')

export const HERE = dirname(fileURLToPath(import.meta.url))
export const ROOT = resolve(HERE, '../../..')

/** 两套前端 + 共享样式的扫描根（相对仓库根）。 */
export const AUDIT_ROOTS = [
  { name: 'homeos', dir: 'homeos/frontend/src', exts: ['.css', '.vue', '.ts'] },
  { name: 'store', dir: 'homeos-store/frontend/src', exts: ['.css', '.vue', '.ts'] },
  { name: 'shared', dir: 'packages/shared/src', exts: ['.css', '.vue', '.ts'] },
]

/** `public/static` 下的固定路径样式（不进打包器，最容易被门禁漏掉）。 */
export const STATIC_ROOTS = ['homeos/frontend/public/static', 'homeos-store/frontend/public/static']

/** 3D 舞台/运行时是独立视觉系统：视觉类规则整体豁免，只在语法层检查。 */
export const VISUAL_EXEMPT_PATTERNS = [/\/studio\/runtime\//, /\/studio\/chrome\//, /\/studio\/authoring\//]

export function isVisualExempt(file) {
  return VISUAL_EXEMPT_PATTERNS.some((pattern) => pattern.test(file))
}

/**
 * 递归遍历目录，收集指定扩展名的文件。
 * @param {string} dir 绝对目录
 * @param {string[]} exts 扩展名（含点）
 * @returns {string[]} 绝对路径
 */
export function walk(dir, exts, out = []) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '__pycache__' || entry.startsWith('.')) continue
    const absolute = join(dir, entry)
    let info
    try {
      info = statSync(absolute)
    } catch {
      continue
    }
    if (info.isDirectory()) walk(absolute, exts, out)
    else if (exts.some((ext) => entry.endsWith(ext))) out.push(absolute)
  }
  return out
}

/**
 * 收集本次审计要扫的全部文件（源码 + 静态样式）。
 * @returns {{ file: string, rel: string, root: string, kind: 'src'|'static' }[]}
 */
export function collectAuditFiles() {
  const files = []
  for (const root of AUDIT_ROOTS) {
    for (const file of walk(join(ROOT, root.dir), root.exts)) {
      files.push({ file, rel: relative(ROOT, file), root: root.name, kind: 'src' })
    }
  }
  for (const dir of STATIC_ROOTS) {
    for (const file of walk(join(ROOT, dir), ['.css'])) {
      files.push({
        file,
        rel: relative(ROOT, file),
        root: dir.startsWith('homeos-store') ? 'store' : 'homeos',
        kind: 'static',
      })
    }
  }
  return files.sort((a, b) => a.rel.localeCompare(b.rel))
}

/** 进程内缓存：避免重复解析同一份大文件。 */
const styleCache = new Map()

/**
 * 解析 `.vue` 的 `<style>` 块。
 *
 * 走 `@vue/compiler-sfc` 而不是正则：`<style>` 里可能出现字符串形式的 `}`、
 * 嵌套 `@media`、`:deep()` 等，正则切块会把它们切错，进而让行号漂到别处。
 *
 * @param {string} file 绝对路径
 * @returns {{ content: string, lineBase: number, scoped: boolean, src: string|null }[]}
 */
export function parseVueStyles(file) {
  if (styleCache.has(file)) return styleCache.get(file)
  let result = []
  try {
    const source = readFileSync(file, 'utf8')
    const { descriptor, errors } = compilerSfc.parse(source, { filename: file })
    if (!errors.length) {
      result = descriptor.styles.map((style) => ({
        content: style.content,
        // `<style>` 标签所在行：内容从其后一行开始，作为行号基准足够精确
        lineBase: style.loc.start.line,
        scoped: Boolean(style.scoped),
        src: style.src ?? null,
      }))
    }
  } catch {
    result = []
  }
  styleCache.set(file, result)
  return result
}

/** 解析 `.vue` 的模板文本与起始行号（无模板时返回 null）。 */
export function parseVueTemplate(file) {
  try {
    const source = readFileSync(file, 'utf8')
    const { descriptor, errors } = compilerSfc.parse(source, { filename: file })
    if (errors.length || !descriptor.template) return null
    return { content: descriptor.template.content, lineBase: descriptor.template.loc.start.line }
  } catch {
    return null
  }
}

/** 解析 `.vue` 的 `<script>` 文本（`<script setup>` 优先，否则普通 `<script>`）。 */
export function parseVueScript(file) {
  try {
    const source = readFileSync(file, 'utf8')
    const { descriptor, errors } = compilerSfc.parse(source, { filename: file })
    if (errors.length) return ''
    return descriptor.scriptSetup?.content ?? descriptor.script?.content ?? ''
  } catch {
    return ''
  }
}

/**
 * 由 `scene` 同步生成的样式副本（`sync:scene` 的产物）。
 *
 * 真源在 `packages/shared/scene/static`，两个前端 `public/static` 下的 scene 目录
 * 是逐字节复制出来的。把它们算进「跨文件重复」只会得到 300+ 条永远不该修的条目，
 * 所以重复检测与令牌化建议都跳过这些路径。
 */
export const GENERATED_SCENE_PATTERN = /\/public\/static\/(?:auth\/)?scene\/|\/public\/static\/scene\//

export function isGeneratedSceneCopy(rel) {
  return GENERATED_SCENE_PATTERN.test(rel)
}

/**
 * 把一段 CSS 切成「选择器 + 声明体」的规则块。
 *
 * 展开一层嵌套：`@media` / `@container` 内的规则会保留 `atRules` 上下文，
 * 因为审计规则关心的是「哪条声明属于哪个选择器、在什么条件下生效」。
 *
 * @param {string} css 样式文本
 * @param {number} lineBase 该段在文件中的起始行
 * @returns {{ selector: string, body: string, atRules: string[], line: number }[]}
 */
export function splitCssRules(css, lineBase = 1) {
  const rules = []
  let i = 0
  const n = css.length
  /** @type {{ name: string }[]} */
  const atStack = []
  let selectorStart = 0

  const lineAt = (pos) => lineBase + countNewlines(css, pos)

  while (i < n) {
    // 先跳过块间的空白与注释，让 `css[i]` 落在下一个 token 的**第一个字符**上。
    //
    // 不做这一步的后果很具体：`@import` / `@config` 这类「语句型 at-rule」结束后
    // `i` 停在换行上，`findNextBrace` 会一路扫到下一条语句的 `;` 并返回 -1，
    // 整个函数随即 break —— 于是 `main.css`（开头有 `@import` + `@config`）
    // 被解析成 **0 条规则**，所有依赖它的审计规则静默漏报。
    if (selectorStart === i) {
      while (i < n) {
        if (/\s/.test(css[i])) {
          i += 1
          selectorStart = i
          continue
        }
        if (css[i] === '/' && css[i + 1] === '*') {
          i = skipComment(css, i)
          selectorStart = i
          continue
        }
        break
      }
      if (i >= n) break
    }
    const ch = css[i]
    if (ch === '"' || ch === "'") {
      i = skipString(css, i)
      continue
    }
    if (ch === '@') {
      let j = i
      let prelude = ''
      while (j < n && css[j] !== '{' && css[j] !== ';') {
        prelude += css[j]
        j += 1
      }
      if (css[j] === ';') {
        // 语句型 at-rule（@import / @charset / @layer a, b;）
        i = j + 1
        selectorStart = i
        continue
      }
      atStack.push({ name: prelude.trim() })
      i = j + 1
      selectorStart = i
      continue
    }
    if (ch === '}') {
      atStack.pop()
      i += 1
      selectorStart = i
      continue
    }
    const braceIndex = findNextBrace(css, i)
    if (braceIndex === -1) break
    const selector = css.slice(selectorStart, braceIndex).trim()
    const closeIndex = findMatchingBrace(css, braceIndex)
    if (closeIndex === -1) break
    // 选择器切片会把前导注释一起吃进来（循环里跳过注释但不推进 selectorStart），
    // 不剥掉的话规范化和去重都会把注释当成选择器的一部分。
    const cleanSelector = selector.replace(/\/\*[\s\S]*?\*\//g, ' ')
    if (cleanSelector.trim()) {
      rules.push({
        selector: cleanSelector.replace(/\s+/g, ' ').trim(),
        body: css.slice(braceIndex + 1, closeIndex),
        atRules: atStack.map((entry) => entry.name),
        line: lineAt(selectorStart),
      })
    }
    i = closeIndex + 1
    selectorStart = i
  }
  return rules
}

function countNewlines(text, upTo) {
  let count = 0
  for (let i = 0; i < upTo && i < text.length; i += 1) if (text[i] === '\n') count += 1
  return count
}

function skipComment(css, index) {
  const end = css.indexOf('*/', index + 2)
  return end === -1 ? css.length : end + 2
}

function skipString(css, index) {
  const quote = css[index]
  let i = index + 1
  while (i < css.length && css[i] !== quote) {
    if (css[i] === '\\') i += 1
    i += 1
  }
  return i + 1
}

function findNextBrace(css, from) {
  for (let i = from; i < css.length; i += 1) {
    const ch = css[i]
    if (ch === '/' && css[i + 1] === '*') {
      i = skipComment(css, i) - 1
      continue
    }
    if (ch === '"' || ch === "'") {
      i = skipString(css, i) - 1
      continue
    }
    if (ch === '{') return i
    if (ch === ';' || ch === '}') return -1
  }
  return -1
}

function findMatchingBrace(css, openIndex) {
  let depth = 0
  for (let i = openIndex; i < css.length; i += 1) {
    const ch = css[i]
    if (ch === '/' && css[i + 1] === '*') {
      i = skipComment(css, i) - 1
      continue
    }
    if (ch === '"' || ch === "'") {
      i = skipString(css, i) - 1
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * 扫描模板里所有开标签，返回标签名、属性串、所在行与是否自闭合。
 *
 * 模板没有暴露给这里的 AST，只能自己扫：关键是**不吃掉字符串里的 `<`**
 * （`placeholder="a < b"` 这类），否则后续所有标签都会错位。
 *
 * @param {string} text 模板文本
 * @param {number} lineBase 模板在文件中的起始行
 */
export function scanTags(text, lineBase = 1) {
  const tags = []
  let i = 0
  const n = text.length
  while (i < n) {
    if (text[i] !== '<') {
      i += 1
      continue
    }
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4)
      i = end === -1 ? n : end + 3
      continue
    }
    if (text[i + 1] === '/' || text[i + 1] === '!' || text[i + 1] === '?') {
      i += 1
      continue
    }
    const nameMatch = /^<([a-zA-Z][\w.:-]*)/.exec(text.slice(i, i + 64))
    if (!nameMatch) {
      i += 1
      continue
    }
    let j = i + nameMatch[0].length
    let attrs = ''
    while (j < n) {
      const ch = text[j]
      if (ch === '"' || ch === "'") {
        const quote = ch
        attrs += ch
        j += 1
        while (j < n && text[j] !== quote) {
          attrs += text[j]
          j += 1
        }
        if (j < n) {
          attrs += text[j]
          j += 1
        }
        continue
      }
      if (ch === '>') break
      attrs += ch
      j += 1
    }
    tags.push({
      name: nameMatch[1],
      attrs: attrs.trim(),
      selfClosing: attrs.trimEnd().endsWith('/'),
      line: lineBase + countNewlines(text, i),
      index: i,
    })
    i = j + 1
  }
  return tags
}

/** 取属性值：`name="v"` / `:name="v"` / `v-bind:name="v"` / 裸 `name`。 */
export function attrValue(attrs, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const quoted = new RegExp(`(?:^|\\s)(?::|v-bind:)?${escaped}\\s*=\\s*"([^"]*)"`).exec(attrs)
  if (quoted) return { present: true, value: quoted[1] }
  const single = new RegExp(`(?:^|\\s)(?::|v-bind:)?${escaped}\\s*=\\s*'([^']*)'`).exec(attrs)
  if (single) return { present: true, value: single[1] }
  const bare = new RegExp(`(?:^|\\s)(?::|v-bind:)?${escaped}(?=\\s|$)`).exec(attrs)
  if (bare) return { present: true, value: '' }
  return { present: false, value: '' }
}

export function hasAttr(attrs, name) {
  return attrValue(attrs, name).present
}

/**
 * `index` 位置处是否仍处于未闭合的 `<label>` 内部。
 * 表单控件被 label 包裹即隐含关联，可豁免「缺可访问名」判定。
 */
export function insideLabel(text, index) {
  const before = text.slice(0, index)
  const opens = (before.match(/<label\b/gi) ?? []).length
  const closes = (before.match(/<\/label\s*>/gi) ?? []).length
  return opens > closes
}

/** 把 `var(--x)` 调用全部取出来，并标记是否带 fallback。 */
export function collectVarUsages(css) {
  const usages = []
  const pattern = /var\(\s*(--[\w-]+)\s*(,)?/g
  for (const match of css.matchAll(pattern)) {
    usages.push({ name: match[1], hasFallback: Boolean(match[2]) })
  }
  return usages
}

/** 把 `--x: value` 的定义全部取出来。 */
export function collectVarDefinitions(css) {
  const names = new Set()
  for (const match of css.matchAll(/(--[\w-]+)\s*:/g)) names.add(match[1])
  return names
}

/**
 * 剥掉 CSS 注释。
 *
 * 注释里会写「`--x: var(--hos-y)` 已经被冻结成旧值」这类**散文**，
 * 直接对原文跑正则会把它们当成真实用法，凭空造出「未定义变量」的误报。
 */
export function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, ' ')
}

export const SEVERITY_ORDER = ['P0', 'P1', 'P2']

/**
 * @typedef {{ rule: string, severity: 'P0'|'P1'|'P2', file: string, line?: number, message: string }} Issue
 */

export function summarize(issues) {
  /** @type {Record<string, number>} */
  const bySeverity = { P0: 0, P1: 0, P2: 0 }
  /** @type {Record<string, number>} */
  const byRule = {}
  for (const issue of issues) {
    bySeverity[issue.severity] += 1
    byRule[issue.rule] = (byRule[issue.rule] ?? 0) + 1
  }
  return { total: issues.length, bySeverity, byRule }
}

export function today() {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function reportDir() {
  return join(ROOT, 'docs/analysis', `frontend-audit-${today()}`)
}

/**
 * 写报告到 `docs/analysis/frontend-audit-<date>/`。
 * @param {string} name
 * @param {Issue[]} issues
 * @param {Record<string, unknown>} meta
 */
export function writeReport(name, issues, meta = {}) {
  const dir = reportDir()
  mkdirSync(dir, { recursive: true })
  const summary = summarize(issues)
  writeFileSync(join(dir, `${name}.json`), `${JSON.stringify({ meta, summary, issues }, null, 2)}\n`, 'utf8')
  writeFileSync(join(dir, `${name}.md`), renderMarkdown(name, issues, summary, meta), 'utf8')
  return dir
}

function renderMarkdown(name, issues, summary, meta) {
  const lines = [`# ${name}`, '', `- 生成时间：${new Date().toISOString()}`]
  lines.push(
    `- 合计：${summary.total}（P0 ${summary.bySeverity.P0} / P1 ${summary.bySeverity.P1} / P2 ${summary.bySeverity.P2}）`,
  )
  for (const [key, value] of Object.entries(meta)) {
    if (value && typeof value === 'object') continue
    lines.push(`- ${key}：${value}`)
  }
  lines.push('')
  for (const severity of SEVERITY_ORDER) {
    const bucket = issues.filter((issue) => issue.severity === severity)
    if (!bucket.length) continue
    lines.push(`## ${severity}（${bucket.length}）`, '', '| 规则 | 文件 | 行 | 说明 |', '|---|---|---|---|')
    for (const issue of bucket) {
      lines.push(`| \`${issue.rule}\` | \`${issue.file}\` | ${issue.line ?? ''} | ${escapeCell(issue.message)} |`)
    }
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}

function escapeCell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

/**
 * 通用收尾：写报告、打印摘要、按 `--check` 决定退出码。
 * @param {string} name
 * @param {Issue[]} issues
 * @param {Record<string, unknown>} meta
 * @param {{ failOn?: string[] }} options
 */
export function finish(name, issues, meta = {}, options = {}) {
  const dir = writeReport(name, issues, meta)
  const summary = summarize(issues)
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ name, summary, dir }, null, 2)}\n`)
  } else {
    console.log(`\n=== ${name} ===`)
    console.log(
      `  合计 ${summary.total}：P0 ${summary.bySeverity.P0} / P1 ${summary.bySeverity.P1} / P2 ${summary.bySeverity.P2}`,
    )
    for (const [rule, count] of Object.entries(summary.byRule)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)) {
      console.log(`  ${String(count).padStart(5)}  ${rule}`)
    }
    console.log(`  报告：${relative(ROOT, dir)}`)
  }
  const failOn = new Set(options.failOn ?? [])
  if (process.argv.includes('--check') && failOn.size) {
    const fatal = issues.filter((issue) => failOn.has(issue.severity))
    if (fatal.length) {
      console.error(`\n${name}：${fatal.length} 条 ${[...failOn].join('/')} 问题，检查失败`)
      return 1
    }
  }
  return 0
}
