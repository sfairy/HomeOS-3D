#!/usr/bin/env node
/**
 * 固定路径静态样式表生成器。
 *
 * 真源分散在各业务模块与工作室的 `styles/` 目录（清单见 `ops/scripts/css/static-css.manifest.json`）：
 * - `targets[]`：巨型静态表（app.css / renderer.css / studio.css / stage.css / runtime.css）
 *   按业务域拆分的语义模块，本脚本按 `files` 顺序拼接回固定路径产物，并用 lightningcss 压缩
 *   （与 `ops/scripts/build/minify-dist-assets.mjs` 同依赖同配置，保留 `@layer` 语句语义、不做合并）；
 * - `copies[]`：固定路径手写样式（进入 public/static 或 runtime 公开入口），原样复制到目标位置、不压缩
 *   （hand-written，可能被外部按固定内容引用）；
 * - 其余模块样式由 Vite 主/运行时构建按需内联，不经本脚本。
 *
 * 目标产物都是生成物、不入库（见 .gitignore）：dev / build 前自动重建，`--check` 校验磁盘产物与源码一致。
 * 修改样式只改模块内的 `styles/` 源码，不再手改固定路径产物。
 *
 * 用法：
 *   node ops/scripts/css/build-static-css.mjs --write   生成/覆盖目标产物与固定路径副本
 *   node ops/scripts/css/build-static-css.mjs --check   校验目标产物、副本与源码一致
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { transform as lightMinify } from 'lightningcss'

import { REPO_ROOT as ROOT } from '../../shared/repo.mjs'

const MANIFEST = path.join(ROOT, 'ops/scripts/css/static-css.manifest.json')
const LAYER_STATEMENT = '@layer tokens, reset, theme, base, primitives, components, features, overrides, utilities;'
const args = new Set(process.argv.slice(2))
const mode = args.has('--check') ? 'check' : args.has('--write') ? 'write' : null
if (!mode) {
  console.error('用法：node ops/scripts/css/build-static-css.mjs --write | --check')
  process.exit(2)
}

/** @typedef {{ source: string, target: string, layer?: string, files?: string[] }} StaticCssTarget */

/**
 * lightningcss 压缩拼接结果。与 `ops/scripts/build/minify-dist-assets.mjs` 同依赖同配置：
 * 只做 minify、不 bundle/合并（保留 `@layer` 语句与 `@import` 语义），是确定性纯函数。
 * @param {StaticCssTarget} entry
 * @param {string} code
 */
function minifyTarget(entry, code) {
  const { code: minified } = lightMinify({
    filename: path.basename(entry.target),
    code: Buffer.from(code, 'utf8'),
    minify: true,
  })
  return Buffer.from(minified).toString('utf8')
}

/**
 * manifest `files[]` 条目：默认是 source 目录内的文件名；带 `/` 的条目是相对 source
 * 目录的路径（可上跳 `../`），用于把 source 目录之外的片段按固定顺序内联进拼接产物
 * （产物经固定 URL 下发，相对 @import 在浏览器里解析不到，必须构建期展开）。
 * @param {StaticCssTarget} entry
 * @param {string} name
 */
function resolveManifestFile(entry, name) {
  if (!name.includes('/')) return path.join(ROOT, entry.source, name)
  const resolved = path.normalize(path.join(ROOT, entry.source, name))
  if (!resolved.startsWith(ROOT + path.sep)) throw new Error(`manifest files[] 路径越界：${entry.source}/${name}`)
  return resolved
}

/**
 * 脱掉源文件自带的同名顶层 `@layer <layer> { ... }`。
 * 拼接产物会整体再包一层 `@layer <layer>`；若保留源文件里的同名层，它会变成嵌套同名子层，
 * 在 CSS 级联层里优先级低于直接写在外层同层的规则（如 studio.css 的通用 `button`），
 * 导致该文件的按钮选中态被通用按钮样式整片覆盖。只在本文件确实整体包了一层时才脱。
 * @param {string} css
 * @param {string} layer
 */
function unwrapOwnLayer(css, layer) {
  if (!layer) return css
  const layerName = layer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const body = css.replace(/^(?:\s*@layer[ \t]+[^;{]*;[ \t]*(?:\r?\n)?)+/, '')
  const opening = new RegExp(`^\\s*@layer\\s+${layerName}\\s*\\{`).exec(body)
  if (!opening) return css
  const openIndex = opening.index + opening[0].length - 1
  let depth = 0
  let quote = ''
  let inComment = false
  for (let i = openIndex; i < body.length; i++) {
    const char = body[i]
    const next = body[i + 1]
    if (inComment) {
      if (char === '*' && next === '/') {
        inComment = false
        i++
      }
      continue
    }
    if (quote) {
      if (char === '\\') {
        i++
        continue
      }
      if (char === quote) quote = ''
      continue
    }
    if (char === '/' && next === '*') {
      inComment = true
      i++
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '{') depth++
    else if (char === '}' && --depth === 0) {
      if (body.slice(i + 1).trim() !== '') return css
      return body.slice(openIndex + 1, i)
    }
  }
  return css
}

/** @param {StaticCssTarget} entry */
function buildTarget(entry, standalone = new Set()) {
  const sourceDir = path.join(ROOT, entry.source)
  if (!existsSync(sourceDir)) throw new Error(`缺少源码目录：${entry.source}`)
  const actual = readdirSync(sourceDir)
    .filter((name) => name.endsWith('.css'))
    .filter((name) => !standalone.has(`${entry.source}/${name}`))
    .sort()
  const localNames = new Set(actual)
  const files = entry.files?.length ? entry.files : actual
  if (!files.length) throw new Error(`源码目录为空：${entry.source}`)
  for (const name of files) {
    if (!name.includes('/') && !localNames.has(name)) throw new Error(`${entry.source} 缺少清单中的模块：${name}`)
    if (!existsSync(resolveManifestFile(entry, name))) throw new Error(`${entry.source} 缺少清单中的文件：${name}`)
  }
  const body = files
    .map((name) => unwrapOwnLayer(readFileSync(resolveManifestFile(entry, name), 'utf8'), entry.layer?.trim()))
    .join('\n')
  const layer = entry.layer?.trim()
  if (!layer) return body
  // 顶层 @import 必须留在最前（CSS 语法要求），其余规则整体进入指定层。
  const importRe = /^[ \t]*@import\s+[^;]+;[ \t]*\r?\n?/gm
  const imports = []
  const rest = body.replace(importRe, (statement) => {
    imports.push(statement.trim())
    return ''
  })
  const header = [
    `@layer ${layer} {`,
    `/* generated by ops/scripts/css/build-static-css.mjs from ${entry.source} — do not edit */`,
    rest.trimEnd(),
    '}',
  ].join('\n')
  return `${LAYER_STATEMENT}\n${[...new Set(imports)].join('\n')}${imports.length ? '\n' : ''}${header}\n`
}

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
/** @type {StaticCssTarget[]} */
const targets = manifest.targets
if (!Array.isArray(targets) || !targets.length) {
  console.error('ops/scripts/css/static-css.manifest.json 缺少 targets')
  process.exit(1)
}
/** @type {{ source: string, target: string }[]} */
const copies = Array.isArray(manifest.copies) ? manifest.copies : []

/** 同一源文件不得同时编入多个拼接目标：跨 target 重复会随两个 CSS 入口各下载一次，也会带来重复规则。 */
const targetBySourceFile = new Map()
for (const entry of targets) {
  for (const name of entry.files?.length ? entry.files : []) {
    const key = resolveManifestFile(entry, name)
    const previous = targetBySourceFile.get(key)
    if (previous && previous !== entry.target) {
      throw new Error(`源文件同时编入多个静态样式目标：${path.relative(ROOT, key)} → ${previous} / ${entry.target}`)
    }
    targetBySourceFile.set(key, entry.target)
  }
}

const standaloneSources = new Set(copies.map((entry) => entry.source))
const claimedSources = new Set([...standaloneSources])
for (const entry of targets)
  for (const name of entry.files?.length ? entry.files : [])
    if (!name.includes('/')) claimedSources.add(`${entry.source}/${name}`)

for (const entry of targets) {
  const sourceDir = path.join(ROOT, entry.source)
  const unclaimed = readdirSync(sourceDir).filter(
    (name) => name.endsWith('.css') && !claimedSources.has(`${entry.source}/${name}`),
  )
  if (unclaimed.length) throw new Error(`${entry.source} 存在未登记到 manifest 的模块：${unclaimed.join('、')}`)
}

let stale = 0
for (const entry of targets) {
  // 压缩是确定性纯函数：check 与 write 走同一条生成路径，语义仍是「磁盘产物 == 源码生成的产物」。
  const generated = minifyTarget(entry, buildTarget(entry, standaloneSources))
  const targetPath = path.join(ROOT, entry.target)
  const current = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : ''
  if (mode === 'check') {
    if (current !== generated) {
      stale += 1
      console.error(`[static-css] 产物过期：${entry.target}（重新运行 bun run build:static-css）`)
    }
    continue
  }
  if (current !== generated) {
    mkdirSync(path.dirname(targetPath), { recursive: true })
    writeFileSync(targetPath, generated, 'utf8')
    console.log(`[static-css] 已生成 ${entry.target}`)
  }
}

for (const entry of copies) {
  const sourcePath = path.join(ROOT, entry.source)
  if (!existsSync(sourcePath)) throw new Error(`缺少固定路径样式源码：${entry.source}`)
  const source = readFileSync(sourcePath, 'utf8')
  const targetPath = path.join(ROOT, entry.target)
  const current = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : ''
  if (mode === 'check') {
    if (current !== source) {
      stale += 1
      console.error(`[static-css] 副本过期：${entry.target}（重新运行 bun run build:static-css）`)
    }
    continue
  }
  if (current !== source) {
    mkdirSync(path.dirname(targetPath), { recursive: true })
    writeFileSync(targetPath, source, 'utf8')
    console.log(`[static-css] 已复制 ${entry.target}`)
  }
}

if (mode === 'check') {
  if (stale) {
    console.error(`[static-css] ${stale} 个固定路径样式产物与 manifest.json 登记的源码不一致。`)
    process.exit(1)
  }
  console.log(`[static-css] 固定路径样式新鲜度检查通过（${targets.length} 个拼接产物 + ${copies.length} 个副本）。`)
}
