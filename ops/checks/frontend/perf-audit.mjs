#!/usr/bin/env node
/**
 * 性能审计：找「不会让任何测试失败、但会让用户多下载 / 多绘制」的结构问题。
 *
 * 三类问题：
 * 1. **跨 chunk 的 CSS 重复** —— 同一份 CSS 被两个懒路由各自 `@import`，构建后
 *    在两个异步 chunk 里各存一份（`devices-theme.css` 就是实例：56 KB × 2）。
 * 2. **首页私有样式被全站加载** —— `index.html` 无条件挂上只有某个路由用的表
 *    （商店的 `store-home.css` 28 KB 每页都付）。
 * 3. **性能分档够不到 body 级浮层** —— `perf-low` 挂在 `.app-shell` 上，而屏保 /
 *    地震 / 媒体浮层直接 `Teleport to="body"`，低功耗设备上照付模糊与阴影。
 *
 * 外加两份清单（不判失败，只给数字）：`deep: true` 侦听、定时器/rAF 配对。
 *
 * 用法：
 *   node ops/checks/frontend/perf-audit.mjs            # 只报告
 *   node ops/checks/frontend/perf-audit.mjs --check    # P1 及以上即失败
 */
import { readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import {
  ROOT,
  collectAuditFiles,
  finish,
  parseVueTemplate,
  scanTags,
  splitCssRules,
  stripCssComments,
  walk,
} from './audit-lib.mjs'

/** @type {import('./audit-lib.mjs').Issue[]} */
const issues = []

const files = collectAuditFiles()

// ── 1) 同一份 CSS 被多个文件引用（跨 chunk 重复的根因） ──
/** @type {Map<string, Set<string>>} css 绝对路径 → 引用它的文件 */
const cssImporters = new Map()
for (const entry of files) {
  if (!/\.(vue|ts|css)$/.test(entry.rel)) continue
  if (!entry.rel.startsWith('homeos/frontend/src') && !entry.rel.startsWith('homeos-store/frontend/src')) continue
  const source = readFileSync(entry.file, 'utf8')
  for (const match of source.matchAll(/@import\s+(?:url\()?['"]([^'"]+\.css)['"]/g)) {
    const specifier = match[1]
    const resolved = resolveCssSpecifier(entry.file, specifier)
    if (!resolved) continue
    const bucket = cssImporters.get(resolved) ?? new Set()
    bucket.add(entry.rel)
    cssImporters.set(resolved, bucket)
  }
}
// 只报「被两个以上**路由组件**各自引用」的：那才是构建后分处两个异步 chunk、
// 各下载一次的复制。同一个功能目录里的若干弹窗互相引用同一份基础样式属正常
// （它们本来就落在同一个 chunk 里），报出来只会淹没真正的信号。
const ROUTE_COMPONENT = /(Page|View)\.vue$|\/entries\/[^/]+\.vue$/
for (const [cssFile, importers] of [...cssImporters].sort((a, b) => b[1].size - a[1].size)) {
  const routeImporters = [...importers].filter((rel) => ROUTE_COMPONENT.test(rel))
  if (routeImporters.length < 2) continue
  let size = 0
  try {
    size = statSync(cssFile).size
  } catch {
    size = 0
  }
  issues.push({
    rule: 'css-import-multi-importer',
    severity: 'P1',
    file: relative(ROOT, cssFile),
    message: `被 ${routeImporters.length} 个路由组件各自 @import（约 ${Math.round(size / 1024)} KB）：${routeImporters.sort().join('、')}。构建后会在每个路由的 chunk 里各存一份`,
  })
}

// ── 2) index.html 全站加载的「路由私有」样式 ──
// 判定要求两条同时成立：
//   a. 该表里 ≥75% 的类名共用同一个前缀（说明它是某个功能的命名空间）；
//   b. 使用这个前缀的 `.vue` 全部落在同一个 `features/<x>/` 目录下（说明只有那个路由要它）。
// 只有 a 会误伤 `theme.css` / `scene.css` / `store-shell.css` 这类全局表 —— 它们前缀也集中，
// 但被全站引用。
const classUsage = collectClassUsage(files)
for (const htmlPath of ['homeos-store/frontend/index.html', 'homeos/frontend/index.html']) {
  const absolute = join(ROOT, htmlPath)
  let html
  try {
    html = readFileSync(absolute, 'utf8')
  } catch {
    continue
  }
  const seenHref = new Set()
  for (const match of html.matchAll(/<link[^>]*href="([^"]+\.css)"[^>]*>/g)) {
    const href = match[1]
    // 同一张表会在 defer 清单与 noscript 里各出现一次，只判一次
    if (seenHref.has(href)) continue
    seenHref.add(href)
    const cssFile = resolvePublicHref(htmlPath, href)
    if (!cssFile) continue
    const analysis = analyzePrefixConcentration(cssFile)
    if (!analysis) continue
    if (analysis.share < 0.75 || analysis.classCount < 20) continue
    const owners = classUsage.filesForPrefix(analysis.prefix, htmlPath.startsWith('homeos-store') ? 'store' : 'homeos')
    if (!owners || owners.size === 0) continue
    const featureDirs = new Set([...owners].map(featureDirOf).filter(Boolean))
    if (featureDirs.size !== 1) continue
    issues.push({
      rule: 'index-html-route-private-css',
      severity: 'P1',
      file: htmlPath,
      message: `${href} 在 index.html 无条件加载，但 ${Math.round(analysis.share * 100)}% 的选择器属 \`${analysis.prefix}\` 命名空间，且只有 \`${[...featureDirs][0]}\` 使用（${Math.round(analysis.size / 1024)} KB 每页都付）`,
    })
  }
}

// ── 3) 性能分档够不到 body 级浮层 ──
const allCssText = files
  .filter((entry) => entry.rel.endsWith('.css'))
  .map((entry) => readFileSync(entry.file, 'utf8'))
  .join('\n')
const perfTierMirroredToHtml = /html\[data-perf/.test(allCssText)

for (const entry of files) {
  if (!entry.rel.endsWith('.vue')) continue
  const template = parseVueTemplate(entry.file)
  if (!template) continue
  if (!/Teleport\s+to="body"/.test(template.content)) continue
  const tags = scanTags(template.content, template.lineBase)
  const rootClass = tags
    .slice(1)
    .map((tag) => firstClass(tag.attrs))
    .find((value) => Boolean(value))
  if (perfTierMirroredToHtml) continue
  // Teleport 是模板第一个节点 = 整页级浮层（屏保 / 地震 / 引导），降级缺失影响最大；
  // 嵌在组件内部的 teleport（工具条一类）同样在分档之外，但影响小一档。
  const teleportIsRoot = tags[0]?.name === 'Teleport'
  issues.push({
    rule: 'body-teleport-outside-perf-tier',
    severity: teleportIsRoot ? 'P1' : 'P2',
    file: entry.rel,
    message: `Teleport 到 body${rootClass ? `（根类 .${rootClass}）` : ''}：性能分档只挂在 .app-shell 上，perf-low 的降级对它无效`,
  })
}

// ── 清单：deep: true 侦听 ──
// 必须先去注释再匹配：`// 原写法 deep: true 会…` 这种「说明为什么不用 deep」的注释
// 会被当成真的用了 deep，报出来就是纯噪音（`use-floating-hub.ts` 就是实例）。
const tsBlockComment = /\/\*[\s\S]*?\*\//g
const tsLineComment = /(^|\n)[ \t]*\/\/[^\n]*/g

/**
 * 已核验的 deep: true 侦听（必须说明为什么不会在每帧/每次轮询里遍历整棵树）。
 * 键是仓库相对路径，值是期望命中次数 + 证据，改了写法或新增第二处时会重新报出来。
 */
const DEEP_WATCH_VERIFIED = new Map([
  [
    'homeos/frontend/src/domain/layout/pending.ts',
    {
      count: 1,
      reason: '编辑变更 200ms 防抖（scheduleRecompute）后才整树 diff，作用域销毁时清定时器',
    },
  ],
  [
    'homeos/frontend/src/domain/layout/store/create-layout-dirty-tracking.ts',
    {
      count: 1,
      reason: '首次脏变更后立即 disarm() 卸载深侦听，仅在保存/加载复位重新挂载',
    },
  ],
])
const verifiedDeepWatch = []
for (const entry of files) {
  if (!/\.(vue|ts)$/.test(entry.rel)) continue
  const source = readFileSync(entry.file, 'utf8').replace(tsBlockComment, '').replace(tsLineComment, '$1')
  const count = (source.match(/deep\s*:\s*true/g) ?? []).length
  if (!count) continue
  const verified = DEEP_WATCH_VERIFIED.get(entry.rel)
  if (verified && verified.count === count) {
    verifiedDeepWatch.push(`\`${entry.rel}\`：${verified.reason}`)
    continue
  }
  issues.push({
    rule: 'deep-watch',
    severity: 'P2',
    file: entry.rel,
    message: `${count} 处 deep: true 侦听：确认是否每帧/每次轮询都会触发（切换为浅比较或 shallowRef 可省遍历）`,
  })
}

// ── 清单：ECharts 整份替换（`setOption(option, true)`）──
//
// `notMerge: true` 每次刷新都会丢弃并重建坐标轴 / 图例 / 系列，并重播 600ms 入场动画。
// 实体风暴下这类图表是「每 tick 重建一次整图」的典型来源（8–20ms/次）。
const sourceFiles = files.filter((entry) => /\.(vue|ts)$/.test(entry.rel))
for (const entry of sourceFiles) {
  const source = readFileSync(entry.file, 'utf8')
  const count = (source.match(/\.setOption\([^)]*,\s*true\s*\)/g) ?? []).length
  if (!count) continue
  issues.push({
    rule: 'chart-notmerge-setoption',
    severity: 'P2',
    file: entry.rel,
    message: `${count} 处 setOption(..., true)：每次刷新重建整图并重播入场动画，改用 { notMerge: false, replaceMerge: ['series'] }（见 MERGE_CHART_OPTION）`,
  })
}

// ── 清单：定时器与 rAF 配对 ──
let setIntervalCount = 0
let clearIntervalCount = 0
let rafCount = 0
let cancelRafCount = 0
for (const entry of sourceFiles) {
  const source = readFileSync(entry.file, 'utf8')
  setIntervalCount += (source.match(/setInterval\(/g) ?? []).length
  clearIntervalCount += (source.match(/clearInterval\(/g) ?? []).length
  rafCount += (source.match(/requestAnimationFrame\(/g) ?? []).length
  cancelRafCount += (source.match(/cancelAnimationFrame\(/g) ?? []).length
}

// ── 清单：静态资源体积快照（进 meta，供前后对比） ──
const assetSizes = {}
for (const dir of ['homeos/frontend/public/static/vendor', 'homeos-store/frontend/public/static']) {
  assetSizes[dir] = directorySize(join(ROOT, dir))
}

const code = finish(
  'perf-audit',
  issues,
  {
    scannedFiles: files.length,
    setInterval: setIntervalCount,
    clearInterval: clearIntervalCount,
    requestAnimationFrame: rafCount,
    cancelAnimationFrame: cancelRafCount,
    perfTierMirroredToHtml,
    deepWatchVerified: verifiedDeepWatch,
    ...assetSizes,
  },
  { failOn: ['P0', 'P1'] },
)
process.exit(code)

// ── 辅助 ──

/** 把 `@import './x.css'` 解析成绝对路径；`@/` 前缀按两套前端的 `src` 别名解析。 */
function resolveCssSpecifier(fromFile, specifier) {
  const base = dirname(fromFile)
  if (specifier.startsWith('@/')) {
    const rel = specifier.slice(2)
    const candidates = [
      join(ROOT, 'homeos/frontend/src', rel),
      join(ROOT, 'homeos-store/frontend/src', rel),
      join(ROOT, 'packages/shared/src', rel),
    ]
    return candidates.find((candidate) => exists(candidate)) ?? null
  }
  if (specifier.startsWith('.')) {
    const resolved = resolve(base, specifier)
    return exists(resolved) ? resolved : null
  }
  return null
}

/** 把 index.html 里的 `/store-static/x.css` / `/static/x.css` 解析回仓库里的源文件。 */
function resolvePublicHref(htmlPath, href) {
  const candidates = []
  if (href.startsWith('/store-static/')) {
    candidates.push(join(ROOT, 'homeos-store/frontend/public/static', href.slice('/store-static/'.length)))
  } else if (href.startsWith('/static/')) {
    candidates.push(join(ROOT, 'homeos/frontend/public/static', href.slice('/static/'.length)))
    candidates.push(join(ROOT, 'homeos-store/frontend/public/static', href.slice('/static/'.length)))
  } else if (href.startsWith('/src/')) {
    candidates.push(join(ROOT, 'homeos-store/frontend', href.slice(1)))
    candidates.push(join(ROOT, 'homeos/frontend', href.slice(1)))
  }
  return candidates.find((candidate) => exists(candidate)) ?? null
}

/**
 * 统计一个 CSS 文件的「命名空间集中度」：多数选择器是否共用一个前缀。
 *
 * 用途是识别「表里 90% 是 `.hm-*`，那它八成只服务首页」。这不是精确判定，
 * 所以阈值定得保守（≥75% 且 ≥20 个类名），宁可漏报也不误报。
 */
function analyzePrefixConcentration(cssFile) {
  let css
  try {
    css = readFileSync(cssFile, 'utf8')
  } catch {
    return null
  }
  const plain = stripCssComments(css)
  const classes = new Set()
  for (const rule of splitCssRules(plain)) {
    for (const match of rule.selector.matchAll(/\.([a-zA-Z][\w-]*)/g)) classes.add(match[1])
  }
  if (classes.size < 20) return null
  /** @type {Map<string, number>} */
  const byPrefix = new Map()
  for (const name of classes) {
    const prefix = name.includes('-') ? `${name.split('-')[0]}-` : name
    byPrefix.set(prefix, (byPrefix.get(prefix) ?? 0) + 1)
  }
  const [prefix, count] = [...byPrefix].sort((a, b) => b[1] - a[1])[0]
  let size = 0
  try {
    size = statSync(cssFile).size
  } catch {
    size = 0
  }
  return { prefix, share: count / classes.size, classCount: classes.size, size }
}

function firstClass(attrs) {
  const match = /(?:^|\s)class\s*=\s*"([^"]*)"/.exec(attrs)
  if (!match) return null
  const token = match[1].split(/\s+/).find((item) => item && !item.includes('{'))
  return token ?? null
}

/**
 * 收集「哪个 .vue 用了哪个类名前缀」，用于判断一张表是否只服务一个路由。
 *
 * 按 **前端** 分开统计：`hm-` 在两个前端里指向不同功能（主应用是 home-mode 编辑器，
 * 商店是首页营销区），混在一起算会让两边都永远判不出「路由私有」。
 * @returns {{ filesForPrefix: (prefix: string, root: string) => Set<string> | null }}
 */
function collectClassUsage(entries) {
  /** @type {Map<string, Map<string, Set<string>>>} root → 前缀 → 文件 */
  const byRoot = new Map()
  for (const entry of entries) {
    if (!entry.rel.endsWith('.vue')) continue
    const template = parseVueTemplate(entry.file)
    if (!template) continue
    const prefixMap = byRoot.get(entry.root) ?? new Map()
    for (const match of template.content.matchAll(/class="([^"]*)"/g)) {
      for (const token of match[1].split(/\s+/)) {
        if (!token || /[{}]/.test(token)) continue
        const prefix = token.includes('-') ? `${token.split('-')[0]}-` : token
        const bucket = prefixMap.get(prefix) ?? new Set()
        bucket.add(entry.rel)
        prefixMap.set(prefix, bucket)
      }
    }
    byRoot.set(entry.root, prefixMap)
  }
  return {
    filesForPrefix: (prefix, root) => byRoot.get(root)?.get(prefix) ?? null,
  }
}

/** 取 `features/<x>/` 这一级；不在 features 下返回 null。 */
function featureDirOf(rel) {
  const match = /\/features\/([^/]+)\//.exec(rel)
  return match ? `features/${match[1]}` : null
}

function exists(path) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
}

function directorySize(dir) {
  let total = 0
  for (const file of walk(dir, ['.css', '.js', '.woff2', '.svg', '.glb'])) {
    try {
      total += statSync(file).size
    } catch {
      /* 并发删除：忽略 */
    }
  }
  return `${Math.round(total / 1024)}KB`
}
