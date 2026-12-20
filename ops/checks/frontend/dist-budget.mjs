#!/usr/bin/env node
/** 首屏字节预算门禁：把「不会让任何测试失败、但会让用户多下载」的回归挡住。 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

import { REPO_ROOT as ROOT } from '../../lib/repo.mjs'

/** 首屏原始字节上限（JS + CSS 之和，未压缩）。 */
const MAX_FIRST_SCREEN_RAW_BYTES = 900 * 1024
/** 首屏 brotli 后字节上限。 */
const MAX_FIRST_SCREEN_BR_BYTES = 260 * 1024
/** 单个 JS/CSS chunk 的硬上限（已知 studio chunk 除外，见下）。 */
const MAX_SINGLE_CHUNK_BYTES = 1000 * 1024
/** 允许超过单 chunk 上限的已知产物（文件名子串 → 允许的最大字节）。 */
const KNOWN_LARGE_CHUNKS = [
  // 3D 编辑器主包：拆分前就是这一档，属于既有事实，不是回退。
  { match: /studio-editing|studio-app/, maxBytes: 1600 * 1024 },
]

const args = new Set(process.argv.slice(2))
const isCheck = args.has('--check')
const isJson = args.has('--json')

function fileSize(path) {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

/** 从 index.html 抽出所有会阻塞 / 预加载首屏的资源引用。 */
function collectFirstScreenAssets(html, distRoot, urlPrefixMap = {}) {
  const urls = new Set()
  for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/g)) urls.add(match[1])
  for (const match of html.matchAll(/<link[^>]+href="([^"]+)"[^>]*rel="(?:stylesheet|modulepreload|preload)"/g))
    urls.add(match[1])
  for (const match of html.matchAll(/<link[^>]+rel="(?:stylesheet|modulepreload|preload)"[^>]*href="([^"]+)"/g))
    urls.add(match[1])
  const assets = []
  for (const url of urls) {
    const cleanUrl = url.split('?')[0]
    if (!/\.(?:js|css)$/.test(cleanUrl)) continue
    // 商店把产物挂在 `/store-static/`，磁盘上是 `<dist>/static/`：URL 前缀与目录不同名。
    let relativePath = cleanUrl.replace(/^\//, '')
    for (const [prefix, target] of Object.entries(urlPrefixMap))
      if (relativePath.startsWith(prefix)) relativePath = target + relativePath.slice(prefix.length)
    const path = join(distRoot, relativePath)
    if (!existsSync(path)) continue
    assets.push({ url, raw: fileSize(path), br: fileSize(`${path}.br`), gz: fileSize(`${path}.gz`) })
  }
  return assets
}

function main() {
  const targets = [
    { name: 'homeos', distRoot: join(ROOT, 'dist/homeos/frontend'), urlPrefixMap: { 'static/': 'static/' } },
    {
      name: 'homeos-store',
      distRoot: join(ROOT, 'dist/homeos-store/frontend'),
      urlPrefixMap: { 'store-static/': 'static/' },
    },
  ]
  const report = { generatedAt: new Date().toISOString(), targets: [], violations: [] }

  for (const target of targets) {
    const indexPath = join(target.distRoot, 'index.html')
    if (!existsSync(indexPath)) continue
    const assets = collectFirstScreenAssets(readFileSync(indexPath, 'utf8'), target.distRoot, target.urlPrefixMap)
    const totals = assets.reduce(
      (sum, asset) => ({ raw: sum.raw + asset.raw, br: sum.br + asset.br, gz: sum.gz + asset.gz }),
      { raw: 0, br: 0, gz: 0 },
    )
    report.targets.push({ name: target.name, assets: assets.length, ...totals })
    if (target.name !== 'homeos') continue
    if (totals.raw > MAX_FIRST_SCREEN_RAW_BYTES)
      report.violations.push(
        `首屏原始字节 ${Math.round(totals.raw / 1024)}KB 超过上限 ${Math.round(MAX_FIRST_SCREEN_RAW_BYTES / 1024)}KB`,
      )
    if (totals.br > MAX_FIRST_SCREEN_BR_BYTES)
      report.violations.push(
        `首屏 brotli 字节 ${Math.round(totals.br / 1024)}KB 超过上限 ${Math.round(MAX_FIRST_SCREEN_BR_BYTES / 1024)}KB`,
      )
    for (const asset of assets) {
      if (asset.raw <= MAX_SINGLE_CHUNK_BYTES) continue
      const allowed = KNOWN_LARGE_CHUNKS.find((entry) => entry.match.test(asset.url))
      if (allowed && asset.raw <= allowed.maxBytes) continue
      report.violations.push(
        `单个 chunk ${Math.round(asset.raw / 1024)}KB 超过上限 ${Math.round(MAX_SINGLE_CHUNK_BYTES / 1024)}KB：${asset.url}`,
      )
    }
  }

  if (isJson) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    for (const target of report.targets)
      console.log(
        `  ${target.name}：首屏 ${target.assets} 个资源，raw ${Math.round(target.raw / 1024)}KB / br ${Math.round(target.br / 1024)}KB / gz ${Math.round(target.gz / 1024)}KB`,
      )
    if (!report.targets.length) console.log('  未找到 dist 产物（先跑 bun run build:frontend）。')
  }

  if (!isCheck) return 0
  if (!report.targets.length) {
    console.error('字节预算检查未通过：没有 dist 产物可检查。')
    return 1
  }
  if (report.violations.length) {
    console.error('字节预算检查未通过：')
    for (const violation of report.violations) console.error(`  - ${violation}`)
    return 1
  }
  console.log('字节预算检查通过。')
  return 0
}

process.exit(main())
