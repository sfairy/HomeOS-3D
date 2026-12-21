#!/usr/bin/env node
/**
 * 前端全仓 UI/CSS 审计（逐文件，可复跑）。
 *
 * 与 style-audit.mjs 的区别：
 * - 覆盖全部 `.css`、Vue `<style>` 块、模板内联样式、入口 HTML 与首帧静态表；
 * - 单独统计 Studio 豁免区（studio/runtime、studio/chrome、studio/authoring），不因 isVisualExempt 跳过；
 * - 额外输出：未用变量、同文件重复选择器、同规则重复声明、同作用域令牌冲突、跨文件选择器归属冲突、
 *   跨文件重复规则、裸 z-index、裸 hex 色、!important、vw/vh、孤立 CSS 文件、场景生成物新鲜度；
 * - 生成 `docs/analysis/frontend-ui-css-audit-2026-12-21/` 的 JSON + Markdown。
 *
 * 用法：node ops/checks/frontend/ui-css-audit.mjs [--out <dir>]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, posix, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'

const require = createRequire(import.meta.url)
const compilerSfc = require('@vue/compiler-sfc')

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')

const CSS_ROOTS = [
  'homeos/frontend/src',
  'homeos/frontend/public/static/scripts',
  'homeos-store/frontend/src',
  'homeos-store/frontend/public/static',
  'packages/shared/src',
  'packages/shared/assets/scene/static',
]
const VUE_ROOTS = ['homeos/frontend/src', 'homeos-store/frontend/src']
const CORPUS_ROOTS = [
  'homeos/frontend/src',
  'homeos-store/frontend/src',
  'packages/shared/src',
  'packages/shared/scripts',
  'homeos/frontend/index.html',
  'homeos-store/frontend/index.html',
  'homeos/frontend/public/static/scripts',
  'homeos-store/frontend/public/static',
]
const SKIP_FILE = /\/vendor\/|\/node_modules\/|\.min\.css$|font\.min\.css$/
/** 固定路径样式源码会由构建生成 `public/static/**` 或 runtime 产物，只审产物，避免同规则重复计数。 */
const SKIP_STYLE_SOURCE = /^homeos\/frontend\/src\/styles\/(?:static|fixed)\//
const SCENE_COPY = ['homeos/frontend/public/static/auth/scene/', 'homeos-store/frontend/public/static/scene/']
const STUDIO_EXEMPT = /(?:\/studio\/(?:runtime|chrome|authoring)\/|\/styles\/runtime\/)/
const Z_INDEX_TOKEN_MIN = 60

const args = process.argv.slice(2)
const outIndex = args.indexOf('--out')
const OUT_DIR =
  outIndex >= 0 && args[outIndex + 1]
    ? resolve(process.cwd(), args[outIndex + 1])
    : resolve(ROOT, 'docs/analysis/frontend-ui-css-audit-2026-12-21')

function walk(dir, exts, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of require('node:fs').readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.graphflow' || entry.name === '.git') continue
      if (entry.name === 'vendor') continue
      walk(full, exts, out)
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full)
    }
  }
  return out
}

const rel = (file) => relative(ROOT, file).replace(/\\/g, '/')

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (chunk) => '\n'.repeat(chunk.split('\n').length - 1))
}

function lineAt(text, index) {
  return text.slice(0, Math.max(0, index)).split('\n').length
}

/** CSS 规则展开（含 @media / @supports / @container 上下文）。 */
function parseRules(css, baseLine = 1) {
  const rules = []
  let root
  try {
    root = postcss.parse(css)
  } catch {
    return rules
  }
  root.walkRules((rule) => {
    const parents = []
    let parent = rule.parent
    while (parent && parent.type !== 'root') {
      if (parent.type === 'atrule') parents.unshift(`@${parent.name} ${parent.params}`.trim())
      parent = parent.parent
    }
    if (parents.some((name) => name.startsWith('@keyframes'))) return
    const declarations = []
    rule.walkDecls((decl) => {
      declarations.push({ prop: decl.prop, value: decl.value.trim() })
    })
    rules.push({
      selector: rule.selector.replace(/\s+/g, ' ').trim(),
      atRules: parents,
      line: baseLine + (rule.source?.start?.line ?? 1) - 1,
      declarations,
    })
  })
  return rules
}

function scanVue(file) {
  const source = readFileSync(file, 'utf8')
  try {
    const { descriptor, errors } = compilerSfc.parse(source, { filename: file })
    if (errors.length) return { styles: [], template: '', script: '' }
    return {
      styles: descriptor.styles
        .filter((style) => !style.src)
        .map((style) => ({
          content: style.content || '',
          lineBase: style.loc.start.line,
          scoped: Boolean(style.scoped),
        })),
      template: descriptor.template?.content ?? '',
      script: descriptor.scriptSetup?.content ?? descriptor.script?.content ?? '',
    }
  } catch {
    return { styles: [], template: '', script: '' }
  }
}

/* ── 收集文件 ─────────────────────────────────────────────── */
const cssFiles = []
for (const root of CSS_ROOTS) {
  for (const file of walk(resolve(ROOT, root), ['.css'])) {
    const r = rel(file)
    if (SKIP_FILE.test(r) || SKIP_STYLE_SOURCE.test(r)) continue
    cssFiles.push(r)
  }
}
cssFiles.sort()

const vueFiles = []
for (const root of VUE_ROOTS) vueFiles.push(...walk(resolve(ROOT, root), ['.vue']).map(rel))
vueFiles.sort()

const corpusEntries = []
for (const root of CORPUS_ROOTS) {
  const abs = resolve(ROOT, root)
  if (!existsSync(abs)) continue
  if (require('node:fs').statSync(abs).isFile()) {
    corpusEntries.push({ rel: rel(abs), text: readFileSync(abs, 'utf8') })
    continue
  }
  for (const file of walk(abs, ['.ts', '.vue', '.html', '.js', '.mjs', '.css', '.json'])) {
    try {
      corpusEntries.push({ rel: rel(file), text: readFileSync(file, 'utf8') })
    } catch {
      // ignore
    }
  }
}
const corpusChunks = corpusEntries.map((entry) => entry.text)
const dynamicPrefixes = new Set()
const dynamicSuffixes = new Set()
for (const chunk of corpusChunks) {
  // 仅匹配真正的自定义属性插值（前面是空白 / 引号 / ( / :），避免把 `.foo--${state}` 类名当令牌前缀
  for (const m of chunk.matchAll(/(?:^|[\s'"`(:])--([a-zA-Z][\w-]*?)-?\$\{/gm)) dynamicPrefixes.add(`--${m[1]}-`)
  if (/(?:^|[\s'"`(:])--\$\{/m.test(chunk)) dynamicPrefixes.add('--')
  for (const tpl of chunk.matchAll(/`[^`]*`/g)) {
    for (const m of tpl[0].matchAll(/\$\{[^}]+\}([\w-]*)/g)) if (m[1]) dynamicSuffixes.add(m[1])
  }
}

/* ── 段（CSS 文件 + Vue style 块） ─────────────────────────── */
/** @type {{ rel:string, css:string, kind:'css'|'vue-style'|'scene-copy', lineBase:number, scoped?:boolean }[]} */
const segments = []
for (const r of cssFiles) {
  segments.push({
    rel: r,
    css: readFileSync(resolve(ROOT, r), 'utf8'),
    kind: SCENE_COPY.some((prefix) => r.startsWith(prefix)) ? 'scene-copy' : 'css',
    lineBase: 1,
  })
}
const vueInfo = new Map()
for (const r of vueFiles) {
  const info = scanVue(resolve(ROOT, r))
  vueInfo.set(r, info)
  for (const style of info.styles) {
    segments.push({ rel: r, css: style.content, kind: 'vue-style', lineBase: style.lineBase, scoped: style.scoped })
  }
}

/* ── 变量定义/使用 ─────────────────────────────────────────── */
const varDefs = new Map() // name -> [{rel,line,value,context}]
const varUses = new Set()
for (const segment of segments) {
  const plain = stripComments(segment.css)
  const generated = SCENE_COPY.some((prefix) => segment.rel.startsWith(prefix))
  try {
    const root = postcss.parse(segment.css)
    root.walkRules((rule) => {
      const parents = []
      let parent = rule.parent
      while (parent && parent.type !== 'root') {
        if (parent.type === 'atrule') parents.unshift(`@${parent.name} ${parent.params}`.trim())
        parent = parent.parent
      }
      if (parents.some((name) => name.startsWith('@keyframes'))) return
      const context = `${parents.join(' && ')}||${rule.selector.replace(/\s+/g, ' ').trim()}`
      for (const decl of rule.nodes ?? []) {
        if (decl.type !== 'decl' || !decl.prop.startsWith('--')) continue
        if (generated) continue
        const name = decl.prop
        const line = segment.lineBase + (decl.source?.start?.line ?? 1) - 1
        if (!varDefs.has(name)) varDefs.set(name, [])
        varDefs.get(name).push({
          rel: segment.rel,
          line,
          value: decl.value.replace(/\s+/g, ' ').trim(),
          context,
        })
      }
    })
  } catch {
    // parse errors are reported separately
  }
  for (const m of plain.matchAll(/var\(\s*(--[\w-]+)/g)) varUses.add(m[1])
}
// 使用面覆盖 TS / Vue 模板与脚本 / index.html / 静态表字符串里的 var() 与运行时读写
for (const entry of corpusEntries) {
  for (const m of entry.text.matchAll(/var\(\s*(--[\w-]+)/g)) varUses.add(m[1])
  for (const m of entry.text.matchAll(/setProperty\(\s*['"`](--[\w-]+)['"`]/g)) varUses.add(m[1])
  for (const m of entry.text.matchAll(/getPropertyValue\(\s*['"`](--[\w-]+)['"`]/g)) varUses.add(m[1])
  for (const m of entry.text.matchAll(/['"`](--[\w-]+)['"`]\s*:/g)) varUses.add(m[1])
}
for (const r of vueFiles) {
  const info = vueInfo.get(r)
  for (const source of [info.template, info.script]) {
    for (const m of source.matchAll(/['"`](--[\w-]+)['"`]\s*:/g)) varUses.add(m[1])
    for (const m of source.matchAll(/setProperty\(\s*['"`](--[\w-]+)['"`]/g)) varUses.add(m[1])
    for (const m of source.matchAll(/var\(\s*(--[\w-]+)/g)) varUses.add(m[1])
  }
}
for (const r of cssFiles.filter((x) => x.endsWith('.ts') || x.endsWith('.vue'))) {
  const source = readFileSync(resolve(ROOT, r), 'utf8')
  for (const m of source.matchAll(/setProperty\(\s*['"`](--[\w-]+)['"`]/g)) varUses.add(m[1])
}
// TS 源码里也可能 setProperty
for (const file of walk(resolve(ROOT, 'homeos/frontend/src'), ['.ts'])) {
  const source = readFileSync(file, 'utf8')
  for (const m of source.matchAll(/setProperty\(\s*['"`](--[\w-]+)['"`]/g)) varUses.add(m[1])
}
for (const file of walk(resolve(ROOT, 'homeos-store/frontend/src'), ['.ts'])) {
  const source = readFileSync(file, 'utf8')
  for (const m of source.matchAll(/setProperty\(\s*['"`](--[\w-]+)['"`]/g)) varUses.add(m[1])
}

/* ── 逐段规则分析 ──────────────────────────────────────────── */
const report = new Map()
const issue = (rule, severity, file, line, message, extra = {}) => {
  if (!report.has(file)) {
    report.set(file, {
      file,
      kind: file.endsWith('.css') ? 'css' : 'vue-style',
      lines: 0,
      rules: 0,
      studioExempt: STUDIO_EXEMPT.test(file),
      generated: SCENE_COPY.some((prefix) => file.startsWith(prefix)),
      issues: [],
      metrics: {},
    })
  }
  report.get(file).issues.push({ rule, severity, line, message, ...extra })
}

const selectorOwners = new Map() // selector -> Set<rel>
/** @type {Map<string, {file:string, context:string, props:Map<string,string>}[]>} */
const selectorDeclarations = new Map()
const ruleFingerprints = new Map() // selector|body -> [{rel,line}]
const rootScopeVars = new Map() // `${atRules}::${name}` -> Map<value, Set<rel>>
const duplicateDeclarations = []
const sameFileDuplicateSelectors = []
const studioFiles = new Set()

for (const segment of segments) {
  const { rel: file, css, lineBase, kind } = segment
  const plain = stripComments(css)
  const rules = parseRules(css, lineBase)
  const lines = css.split('\n').length
  if (!report.has(file)) {
    report.set(file, {
      file,
      kind: file.endsWith('.css') ? 'css' : 'vue-style',
      lines: 0,
      rules: 0,
      studioExempt: STUDIO_EXEMPT.test(file),
      generated: SCENE_COPY.some((prefix) => file.startsWith(prefix)),
      issues: [],
      metrics: {},
    })
  }
  const entry = report.get(file)
  if (kind === 'vue-style') {
    entry.lines += lines
  } else {
    entry.lines = lines
  }
  entry.rules += rules.length
  if (STUDIO_EXEMPT.test(file)) studioFiles.add(file)
  const isGenerated = SCENE_COPY.some((prefix) => file.startsWith(prefix))
  const metrics = entry.metrics
  metrics.important = (metrics.important ?? 0) + (plain.match(/!important/g) ?? []).length
  const outsideF = plain.replace(/var\([^)]*\)/g, '')
  metrics.hex = (metrics.hex ?? 0) + (outsideF.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).length
  metrics.rgba = (metrics.rgba ?? 0) + (outsideF.match(/rgba?\(/g) ?? []).length
  metrics.rawZIndex = (metrics.rawZIndex ?? 0) + (plain.match(/(?:^|[;\s])z-index\s*:\s*-?\d+/g) ?? []).length
  metrics.vwvh = (metrics.vwvh ?? 0) + (plain.match(/\d+(?:vw|vh)\b/g) ?? []).length
  metrics.duplicateSelector = metrics.duplicateSelector ?? 0
  metrics.duplicateDeclaration = metrics.duplicateDeclaration ?? 0
  metrics.parseError = metrics.parseError ?? false
  try {
    postcss.parse(css)
  } catch (error) {
    metrics.parseError = true
    issue('parse-error', 'P0', file, 1, String(error.message).slice(0, 160))
  }

  // 规则级检查
  const seenSelectors = new Map()
  for (const rule of rules) {
    const scopeKey = `${rule.atRules.join(' && ')}||${rule.selector}`
    if (!isGenerated && seenSelectors.has(scopeKey)) {
      metrics.duplicateSelector += 1
      sameFileDuplicateSelectors.push({
        file,
        line: rule.line,
        selector: rule.selector,
        firstLine: seenSelectors.get(scopeKey),
      })
    } else if (!isGenerated) {
      seenSelectors.set(scopeKey, rule.line)
    }

    if (!isGenerated && !segment.scoped) {
      if (!selectorOwners.has(rule.selector)) selectorOwners.set(rule.selector, new Set())
      selectorOwners.get(rule.selector).add(file)
      const context = rule.atRules.join(' && ') || '(root)'
      if (!selectorDeclarations.has(rule.selector)) selectorDeclarations.set(rule.selector, [])
      selectorDeclarations.get(rule.selector).push({
        file,
        context,
        props: new Map(rule.declarations.map((d) => [d.prop, d.value.replace(/\s+/g, ' ').trim()])),
      })
    }

    const declKeys = new Map()
    for (const decl of rule.declarations) {
      if (!isGenerated && declKeys.has(decl.prop)) {
        metrics.duplicateDeclaration += 1
        duplicateDeclarations.push({
          file,
          line: rule.line,
          selector: rule.selector,
          prop: decl.prop,
          value: decl.value,
        })
      }
      declKeys.set(decl.prop, decl.value)
      if (decl.prop === 'z-index' && /^-?\d+$/.test(decl.value) && Math.abs(Number(decl.value)) >= Z_INDEX_TOKEN_MIN) {
        metrics.rawZIndexHigh = (metrics.rawZIndexHigh ?? 0) + 1
      }
      if (/^(?:width|min-width|height|min-height)$/.test(decl.prop) && /^\d{3,4}px$/.test(decl.value)) {
        const n = Number(decl.value.replace('px', ''))
        if (n >= 360) {
          metrics.fixedDimension = metrics.fixedDimension ?? []
          metrics.fixedDimension.push(`${rule.selector} ${decl.prop}:${decl.value}`)
        }
      }
      if (
        /\b(?:width|min-width)\b/.test(decl.prop) &&
        /^\d{3,4}px$/.test(decl.value) &&
        Number(decl.value.replace('px', '')) >= 520
      ) {
        metrics.largeFixedWidth = metrics.largeFixedWidth ?? []
        metrics.largeFixedWidth.push(`${rule.selector} ${decl.prop}:${decl.value} (line ${rule.line})`)
      }
    }

    // 同作用域令牌冲突（只追踪 :root 上的声明；生成副本只查新鲜度，不参与冲突统计）
    if (!isGenerated && rule.selector.split(',').some((s) => s.trim() === ':root')) {
      // 只有同一 at-rule 作用域（同为顶层，或同为某条 @media 条件）下的 :root 覆盖才算冲突；响应式/指针能力覆盖是合法分支。
      const scopeKey = rule.atRules.join(' && ') || '(root)'
      for (const decl of rule.declarations) {
        if (!decl.prop.startsWith('--')) continue
        const mapKey = `${scopeKey}::${decl.prop}`
        if (!rootScopeVars.has(mapKey)) rootScopeVars.set(mapKey, new Map())
        const values = rootScopeVars.get(mapKey)
        const key = decl.value.replace(/\s+/g, ' ').trim()
        if (!values.has(key)) values.set(key, new Set())
        values.get(key).add(file)
      }
    }

    if (!isGenerated && ruleFingerprints) {
      const body = rule.declarations
        .map((d) => `${d.prop}:${d.value.replace(/\s+/g, ' ')}`)
        .sort()
        .join(';')
      if (body.length > 40) {
        const key = `${rule.selector}\u0000${body}`
        if (!ruleFingerprints.has(key)) ruleFingerprints.set(key, [])
        ruleFingerprints.get(key).push({ file, line: rule.line })
      }
    }
  }
}

// Vue 内联样式统计
for (const [file, info] of vueInfo) {
  const inlineMatches = [...info.template.matchAll(/\sstyle="([^"]*)"/g)]
  const colorInline = inlineMatches.filter((m) => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(m[1]))
  if (inlineMatches.length) {
    const r = rel(resolve(ROOT, file))
    if (!report.has(r)) {
      report.set(r, {
        file: r,
        kind: 'vue-style',
        lines: 0,
        rules: 0,
        studioExempt: STUDIO_EXEMPT.test(r),
        generated: false,
        issues: [],
        metrics: {},
      })
    }
    const entry = report.get(r)
    entry.metrics.inlineStyle = inlineMatches.length
    entry.metrics.inlineStyleColor = colorInline.length
    if (colorInline.length) {
      issue(
        'inline-style-color',
        'P2',
        r,
        lineAt(info.template, colorInline[0].index),
        `${colorInline.length} 处模板内联样式含硬编码色值`,
        {
          samples: colorInline.slice(0, 5).map((m) => m[1].slice(0, 70)),
        },
      )
    }
  }
  // v-html 字符串里的硬编码色
  const htmlColor = [
    ...info.script.matchAll(/`<[^`]*?(?:color|background)[^`]*?(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))[^`]*`/g),
  ]
  if (htmlColor.length) {
    const r = rel(resolve(ROOT, file))
    if (!report.has(r)) {
      report.set(r, {
        file: r,
        kind: 'vue-style',
        lines: 0,
        rules: 0,
        studioExempt: STUDIO_EXEMPT.test(r),
        generated: false,
        issues: [],
        metrics: {},
      })
    }
    report.get(r).metrics.vHtmlColor = htmlColor.length
    issue('v-html-inline-color', 'P2', r, 1, `${htmlColor.length} 段 v-html 模板字符串含硬编码色值`, {
      samples: htmlColor.slice(0, 3).map((m) => m[0].slice(0, 90)),
    })
  }
}

// 入口 HTML 内联样式
for (const html of ['homeos/frontend/index.html', 'homeos-store/frontend/index.html']) {
  const abs = resolve(ROOT, html)
  if (!existsSync(abs)) continue
  const source = readFileSync(abs, 'utf8')
  const styleBlocks = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n')
  const colors = styleBlocks.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) ?? []
  report.set(html, {
    file: html,
    kind: 'html',
    lines: source.split('\n').length,
    rules: 0,
    studioExempt: false,
    generated: false,
    issues: colors.length
      ? [
          {
            rule: 'entry-html-color',
            severity: 'P2',
            line: 1,
            message: `${colors.length} 处入口 HTML 内联样式硬编码色值`,
          },
        ]
      : [],
    metrics: { htmlColor: colors.length, htmlColorSamples: [...new Set(colors)].slice(0, 12) },
  })
}

/* ── 汇总规则 ─────────────────────────────────────────────── */
// 未用变量
const tokenConflicts = []
for (const [mapKey, values] of rootScopeVars) {
  if (values.size > 1) {
    const [scope, name] = mapKey.split('::')
    tokenConflicts.push({
      name,
      scope,
      values: Object.fromEntries([...values].map(([v, files]) => [v, [...files]])),
    })
  }
}
// 只有「同一选择器 + 同一 at-rule 上下文」在多个文件重复声明同名变量才算重复；
// 不同主题/色调/组件作用域下同名覆盖是设计令牌的合法用法，不纳入重复变量。
const duplicateVariables = []
for (const [name, defs] of varDefs) {
  const byContext = new Map()
  for (const def of defs) {
    const key = def.context ?? ''
    if (!byContext.has(key)) byContext.set(key, [])
    byContext.get(key).push(def)
  }
  for (const [context, list] of byContext) {
    const files = new Set(list.map((d) => d.rel))
    if (files.size > 1) duplicateVariables.push({ name, context, files: [...files], count: list.length })
  }
}
const unusedVariables = [...varDefs.keys()].filter((name) => {
  if (varUses.has(name)) return false
  if (/^--(?:fa-|tw-)/.test(name)) return false
  // 动态拼接（如 `--i3d-device-status-${state}`）按前缀豁免
  for (const prefix of dynamicPrefixes) if (name.startsWith(prefix)) return false
  for (const suffix of dynamicSuffixes) if (suffix && name.endsWith(suffix)) return false
  return true
})

// 只有「同一选择器 + 同一级联上下文」在多个文件里声明了同一属性，才算真正的多归属冲突；
// 响应式/主题/首帧等不同上下文的分层覆写属于合法分层，不强行合并。
const multiOwnerSelectors = []
for (const [selector, entries] of selectorDeclarations) {
  if (/^(:root|html|body|html, body|\*|\*, \*::before, \*::after|::selection)$/.test(selector)) continue
  if (/^dialog:modal$/.test(selector)) continue
  const byContextProp = new Map()
  for (const entry of entries) {
    // homeos 与 store 是两套独立构建/部署的应用，跨应用同名选择器不构成归属冲突。
    const domain = entry.file.startsWith('homeos-store/frontend/') ? 'store' : 'homeos'
    for (const [prop, value] of entry.props) {
      const key = `${domain}||${entry.context}||${prop}`
      if (!byContextProp.has(key)) byContextProp.set(key, [])
      byContextProp.get(key).push({ file: entry.file, value })
    }
  }
  const conflictingProps = []
  const owners = new Set()
  for (const [key, list] of byContextProp) {
    const files = new Set(list.map((item) => item.file))
    if (files.size <= 1) continue
    for (const file of files) owners.add(file)
    const prop = key.slice(key.lastIndexOf('||') + 2)
    const values = [...new Set(list.map((item) => item.value))]
    conflictingProps.push({ prop, files: [...files].sort(), values })
  }
  if (!owners.size) continue
  multiOwnerSelectors.push({
    selector,
    files: [...owners].sort(),
    count: owners.size,
    conflicts: conflictingProps.slice(0, 8),
  })
}
multiOwnerSelectors.sort((a, b) => b.count - a.count)

const crossFileDuplicates = []
for (const [key, bucket] of ruleFingerprints) {
  const files = new Set(bucket.map((x) => x.file))
  if (files.size < 2) continue
  const [selector] = key.split('\u0000')
  crossFileDuplicates.push({ selector, files: [...files].sort(), lines: bucket.slice(0, 4) })
}

// 孤立 CSS：按真实加载路径（import / @import / link href / 字符串 URL / PAGE_ASSETS / HTML）建引用图，
// 排除生成副本与薄转发（薄转发自身被 @import 引用时会进入引用集）。
const referencedCss = new Set()
const cssTargets = new Set(cssFiles)
function resolveCssRef(refText, fromRel) {
  let raw = refText.split(/[?#]/)[0].trim()
  if (!raw || !raw.endsWith('.css')) return
  const fromApp = fromRel.startsWith('homeos-store/frontend/') ? 'store' : 'homeos'
  const candidates = []
  if (raw.startsWith('/store-static/'))
    candidates.push(`homeos-store/frontend/public/static/${raw.slice('/store-static/'.length)}`)
  else if (raw.startsWith('/static/'))
    candidates.push(`homeos/frontend/public/static/scripts/${raw.slice('/static/'.length)}`)
  else if (raw.startsWith('/src/')) {
    candidates.push(`${fromApp}/frontend/src/${raw.slice('/src/'.length)}`)
    candidates.push(`homeos/frontend/src/${raw.slice('/src/'.length)}`)
    candidates.push(`homeos-store/frontend/src/${raw.slice('/src/'.length)}`)
  } else if (raw.startsWith('@/')) {
    candidates.push(`${fromApp}/frontend/src/${raw.slice(2)}`)
    candidates.push(`homeos/frontend/src/${raw.slice(2)}`)
    candidates.push(`homeos-store/frontend/src/${raw.slice(2)}`)
  } else if (raw.startsWith('.')) {
    const joined = posix.normalize(posix.join(posix.dirname(fromRel), raw))
    candidates.push(joined)
  } else {
    const joined = posix.normalize(posix.join(posix.dirname(fromRel), raw))
    candidates.push(joined)
    candidates.push(`homeos/frontend/src/${raw}`)
    candidates.push(`homeos-store/frontend/src/${raw}`)
    candidates.push(`homeos/frontend/public/static/scripts/${raw}`)
    candidates.push(`homeos-store/frontend/public/static/${raw}`)
  }
  for (const candidate of candidates) {
    if (cssTargets.has(candidate)) referencedCss.add(candidate)
  }
}
for (const entry of corpusEntries) {
  if (SCENE_COPY.some((prefix) => entry.rel.startsWith(prefix))) continue
  for (const m of entry.text.matchAll(/@import\s+(?:url\(\s*)?['"]([^'"]+\.css)['"]/g)) resolveCssRef(m[1], entry.rel)
  for (const m of entry.text.matchAll(/['"`]([^'"`\s]+\.css)(?:\?[^'"`\s]*)?['"`]/g)) resolveCssRef(m[1], entry.rel)
  for (const m of entry.text.matchAll(/href=["']([^"']+\.css)(?:\?[^"']*)?["']/g)) resolveCssRef(m[1], entry.rel)
}
// 后端按路由注入 / 运行时清单等非静态字面量入口
for (const known of [
  'homeos-store/frontend/public/static/admin.css',
  'homeos-store/frontend/public/static/store-home.css',
  'homeos-store/frontend/public/static/store-shell.css',
  'homeos-store/frontend/public/static/store.css',
  'homeos-store/frontend/public/static/theme.css',
  'homeos-store/frontend/src/styles/touch-a11y.css',
  // 运行时公开 CSS 入口（vite.runtime.config.ts 的 RUNTIME_PUBLIC_CSS，由后端 stage.html 按需加载）
  'homeos/frontend/src/studio/runtime/core/stage/stage.css',
  'homeos/frontend/src/studio/runtime/presence/presence-editor.css',
  // 离线嵌入页兜底样式（public-static.seed.json 注入）
  'homeos/frontend/public/static/embed-offline.css',
])
  referencedCss.add(known)

const orphanCss = []
for (const r of cssFiles) {
  if (SCENE_COPY.some((prefix) => r.startsWith(prefix))) continue
  // 场景真源（packages/shared/assets/scene/static）由 sync:scene 产出到两套应用，不是孤立文件
  if (r.startsWith('packages/shared/assets/scene/static/')) continue
  if (referencedCss.has(r)) continue
  orphanCss.push(r)
}

// 场景生成物新鲜度
const sceneSource = resolve(ROOT, 'packages/shared/assets/scene/static')
const staleScene = []
if (existsSync(sceneSource)) {
  for (const file of walk(sceneSource, ['.css', '.js', '.woff2'])) {
    const r = rel(file)
    const tail = r.replace('packages/shared/assets/scene/static/', '')
    for (const prefix of SCENE_COPY) {
      const target = resolve(ROOT, prefix, tail)
      if (!existsSync(target)) staleScene.push({ file: `${prefix}${tail}`, reason: 'missing' })
      else if (!readFileSync(target).equals(readFileSync(file)))
        staleScene.push({ file: `${prefix}${tail}`, reason: 'differs' })
    }
  }
}

// 把汇总问题回填到各文件报告
for (const item of crossFileDuplicates) {
  for (const file of item.files) {
    const entry = report.get(file)
    if (!entry) continue
    entry.issues.push({
      rule: 'duplicate-rule-across-files',
      severity: 'P2',
      line: item.lines.find((l) => l.file === file)?.line ?? 1,
      message: `选择器 ${item.selector} 的同一份声明体出现在 ${item.files.length} 个文件`,
    })
  }
}
for (const item of multiOwnerSelectors) {
  for (const file of item.files) {
    const entry = report.get(file)
    if (!entry) continue
    if (!entry.issues.some((i) => i.rule === 'selector-multi-owner' && i.message.includes(item.selector))) {
      entry.issues.push({
        rule: 'selector-multi-owner',
        severity: 'P2',
        line: 1,
        message: `选择器 ${item.selector} 同时出现在 ${item.count} 个文件`,
      })
    }
  }
}
for (const name of unusedVariables) {
  for (const def of varDefs.get(name)) {
    const entry = report.get(def.rel)
    if (!entry) continue
    entry.issues.push({
      rule: 'unused-css-variable',
      severity: 'P3',
      line: def.line,
      message: `自定义属性 ${name} 定义后全仓未引用`,
    })
  }
}
for (const item of sameFileDuplicateSelectors) {
  const entry = report.get(item.file)
  if (!entry) continue
  entry.issues.push({
    rule: 'duplicate-selector-same-file',
    severity: 'P3',
    line: item.line,
    message: `选择器 ${item.selector} 在文件内重复（首次出现在第 ${item.firstLine} 行）`,
  })
}
for (const item of duplicateDeclarations) {
  const entry = report.get(item.file)
  if (!entry) continue
  entry.issues.push({
    rule: 'duplicate-declaration',
    severity: 'P3',
    line: item.line,
    message: `${item.selector} 重复声明 ${item.prop}`,
  })
}
for (const item of orphanCss) {
  if (!report.has(item)) {
    report.set(item, {
      file: item,
      kind: 'css',
      lines: 0,
      rules: 0,
      studioExempt: STUDIO_EXEMPT.test(item),
      generated: false,
      issues: [],
      metrics: {},
    })
  }
  report.get(item).issues.push({
    rule: 'orphan-css-file',
    severity: 'P2',
    line: 1,
    message: '未在导入图/入口/静态路径引用中发现该 CSS 文件',
  })
}
for (const item of staleScene) {
  const entry = report.get(item.file)
  if (entry) {
    entry.issues.push({
      rule: 'static-artifact-stale',
      severity: 'P1',
      line: 1,
      message: `场景生成物与真源不一致（${item.reason}）`,
    })
  }
}

const files = [...report.values()].sort((a, b) => a.file.localeCompare(b.file))
const byRule = {}
const bySeverity = { P0: 0, P1: 0, P2: 0, P3: 0 }
for (const entry of files) {
  for (const issueItem of entry.issues) {
    byRule[issueItem.rule] = (byRule[issueItem.rule] ?? 0) + 1
    bySeverity[issueItem.severity] = (bySeverity[issueItem.severity] ?? 0) + 1
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  cssFiles: cssFiles.length,
  vueFiles: vueFiles.length,
  vueStyleSegments: segments.filter((s) => s.kind === 'vue-style').length,
  scannedEntries: files.length,
  studioExemptFiles: [...studioFiles].sort(),
  totalRules: files.reduce((sum, entry) => sum + (entry.rules || 0), 0),
  totalLines: files.filter((entry) => entry.kind === 'css').reduce((sum, entry) => sum + (entry.lines || 0), 0),
  issues: { total: files.reduce((sum, entry) => sum + entry.issues.length, 0), bySeverity, byRule },
  tokenConflicts: tokenConflicts.length,
  duplicateVariables: duplicateVariables.length,
  unusedVariables: unusedVariables.length,
  multiOwnerSelectors: multiOwnerSelectors.length,
  crossFileDuplicates: crossFileDuplicates.length,
  orphanCss: orphanCss.length,
  staleScene: staleScene.length,
  bareImportants: files.reduce((sum, entry) => sum + (entry.metrics?.important || 0), 0),
  bareHexColors: files.reduce((sum, entry) => sum + (entry.metrics?.hex || 0), 0),
  bareZIndex: files.reduce((sum, entry) => sum + (entry.metrics?.rawZIndex || 0), 0),
  vwvh: files.reduce((sum, entry) => sum + (entry.metrics?.vwvh || 0), 0),
  fixedLargeWidths: files.flatMap((entry) =>
    (entry.metrics?.largeFixedWidth || []).map((item) => ({ file: entry.file, detail: item })),
  ),
}

mkdirSync(OUT_DIR, { recursive: true })
writeFileSync(
  resolve(OUT_DIR, 'ui-css-audit.json'),
  `${JSON.stringify({ summary, tokenConflicts, duplicateVariables: duplicateVariables.slice(0, 200), unusedVariables, multiOwnerSelectors, crossFileDuplicates, orphanCss, staleScene, files }, null, 2)}\n`,
)

const md = []
md.push('# 前端全仓 UI/CSS 逐文件审计报告', '')
md.push(`- 生成时间：${summary.generatedAt}`)
md.push(
  `- CSS 文件：${summary.cssFiles}，Vue SFC：${summary.vueFiles}，Vue style 段：${summary.vueStyleSegments}，扫描条目：${summary.scannedEntries}`,
)
md.push(`- 规则总数：${summary.totalRules}，CSS 总行数：${summary.totalLines}`)
md.push(
  `- 问题总数：${summary.issues.total}（P0 ${bySeverity.P0} / P1 ${bySeverity.P1} / P2 ${bySeverity.P2} / P3 ${bySeverity.P3}）`,
)
md.push(
  `- 同作用域令牌冲突：${summary.tokenConflicts}，跨文件重复变量：${summary.duplicateVariables}，未用变量：${summary.unusedVariables}`,
)
md.push(
  `- 多归属选择器：${summary.multiOwnerSelectors}，跨文件重复规则：${summary.crossFileDuplicates}，孤立 CSS：${summary.orphanCss}`,
)
md.push(
  `- 裸 !important：${summary.bareImportants}，裸 hex：${summary.bareHexColors}，裸 z-index：${summary.bareZIndex}，vw/vh：${summary.vwvh}`,
)
md.push(`- Studio 豁免区文件：${summary.studioExemptFiles.length}，场景生成物不一致：${summary.staleScene}`)
md.push('', '## 按规则统计', '')
for (const [rule, count] of Object.entries(byRule).sort((a, b) => b[1] - a[1])) md.push(`- ${rule}: ${count}`)
md.push('', '## 高风险固定尺寸', '')
for (const item of summary.fixedLargeWidths.slice(0, 120)) md.push(`- \`${item.file}\` — ${item.detail}`)
md.push('', '## 多归属选择器（Top 80）', '')
for (const item of multiOwnerSelectors.slice(0, 80))
  md.push(`- \`${item.selector}\` → ${item.files.length} 个文件：${item.files.map((f) => `\`${f}\``).join(', ')}`)
md.push('', '## 令牌冲突（:root）', '')
for (const item of tokenConflicts.slice(0, 160)) {
  const vals = Object.entries(item.values)
    .map(([v, fs]) => `\`${v.slice(0, 60)}\` (${fs.length})`)
    .join(' vs ')
  md.push(`- \`${item.name}\`: ${vals}`)
}
md.push('', '## 未用 CSS 变量', '')
md.push(unusedVariables.map((name) => `\`${name}\``).join('、'))
md.push('', '## 逐文件结果', '')
md.push('| 文件 | 类型 | 行数 | 规则 | Studio豁免 | 问题数 | 主要问题 | 处理状态 |')
md.push('| --- | --- | ---: | ---: | --- | ---: | --- | --- |')
for (const entry of files) {
  const ruleSummary = Object.entries(
    entry.issues.reduce((acc, i) => {
      acc[i.rule] = (acc[i.rule] ?? 0) + 1
      return acc
    }, {}),
  )
    .map(([r, c]) => `${r}×${c}`)
    .join(', ')
  md.push(
    `| \`${entry.file}\` | ${entry.kind} | ${entry.lines} | ${entry.rules} | ${entry.studioExempt ? '是' : '否'} | ${entry.issues.length} | ${ruleSummary || '—'} | ${entry.issues.length ? '待整改' : 'clean'} |`,
  )
}
md.push('')
writeFileSync(resolve(OUT_DIR, 'ui-css-audit.md'), md.join('\n'))

console.log(
  `UI/CSS 审计完成：${summary.scannedEntries} 个条目，${summary.issues.total} 条问题（P0 ${bySeverity.P0} / P1 ${bySeverity.P1} / P2 ${bySeverity.P2} / P3 ${bySeverity.P3}）`,
)
console.log(`报告：${relative(ROOT, OUT_DIR)}`)
console.log(
  `令牌冲突 ${summary.tokenConflicts} · 重复变量 ${summary.duplicateVariables} · 未用变量 ${summary.unusedVariables} · 多归属选择器 ${summary.multiOwnerSelectors} · 跨文件重复 ${summary.crossFileDuplicates} · 孤立 ${summary.orphanCss}`,
)
process.exit(bySeverity.P0 > 0 || bySeverity.P1 > 0 ? 1 : 0)
