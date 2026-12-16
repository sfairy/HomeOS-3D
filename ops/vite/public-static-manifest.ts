import fs from 'node:fs'
import path from 'node:path'
import { walkFiles } from './build.ts'

export interface UpdatePublicStaticManifestOptions {
  /** 构建产物根（`dist/homeos/frontend.building.<pid>`）。 */
  outDir: string
  /** SPA 入口文件名（`index.html`）。 */
  spaEntry: string
  /** 种子清单（`public-static.seed.json`），不存在则退化为产物内的旧清单。 */
  seedPath: string
  /** 经典 IIFE 输出文件名（已从 vite-studio.ts 导出）。 */
  classicIifeOutputs: readonly string[]
  /** 外置运行时库目录（如 `static/vendor/three`）。 */
  anonymousVendorDirs: readonly string[]
}

/**
 * 生成 `/static` 匿名白名单（`dist/homeos/frontend/public-static.json`）。
 *
 * 后端用它判定「未登录也必须能加载」的静态资源：白名单**之外**的 `/static/**` 一律要求
 * 已登录会话（见 backend/src/bootstrap/studio_shell.py）。种子清单是 `public-static.seed.json`。
 *
 * 从 `homeos/frontend/vite.config.ts` 下沉到这里 —— 它与 Vite 配置无关（纯 Node fs + JSON），
 * 而主应用 vite.config.ts 已近千行。
 */
export function updatePublicStaticManifest(opts: UpdatePublicStaticManifestOptions): void {
  const { outDir, spaEntry, seedPath, classicIifeOutputs, anonymousVendorDirs } = opts
  const manifestPath = path.resolve(outDir, 'public-static.json')
  const seed = fs.existsSync(seedPath) ? seedPath : manifestPath
  if (!fs.existsSync(seed)) return
  let payload: {
    _comment?: unknown
    files: Array<string | { path: string; why?: string }>
    alwaysRevalidate?: Array<string | { path: string; why?: string }>
  }
  try {
    payload = JSON.parse(fs.readFileSync(seed, 'utf8'))
  } catch {
    return
  }
  const discovered = new Set<string>()
  // SPA 入口是未登录唯一会下发的 HTML：它引用的 /static/** 就是未登录也必须可加载的全集。
  const htmlPath = path.resolve(outDir, spaEntry)
  if (fs.existsSync(htmlPath)) {
    const html = fs.readFileSync(htmlPath, 'utf8')
    for (const match of html.matchAll(/(?:src|href)=["'](\/static\/[^"']+)["']/g)) {
      discovered.add(match[1])
    }
  }
  for (const stable of [
    '/static/logging/client-log.js',
    '/static/auth/scene/scene-depth.js',
    ...classicIifeOutputs,
    '/static/auth/scene/fonts.css',
    '/static/auth/scene/page.css',
    '/static/auth/scene/scene.css',
    '/static/auth/scene/panel.css',
    '/static/appearance.css',
  ]) {
    discovered.add(stable)
  }
  const kept: Array<{ path: string; why: string }> = []
  const seen = new Set<string>()
  const pruned: string[] = []
  for (const item of payload.files || []) {
    const p = typeof item === 'string' ? item : item.path
    if (!p?.startsWith('/static/')) continue
    if (seen.has(p)) continue
    if (!fs.existsSync(path.resolve(outDir, p.replace(/^\//, '')))) {
      pruned.push(p)
      continue
    }
    seen.add(p)
    kept.push({ path: p, why: typeof item === 'object' && item.why ? item.why : '' })
  }
  // index.html 与登记清单引用的静态资源是硬要求：产物缺失就是每个页面稳定 404。
  const missing: string[] = []
  for (const p of [...discovered].sort()) {
    if (!fs.existsSync(path.resolve(outDir, p.replace(/^\//, '')))) {
      missing.push(p)
      continue
    }
    if (seen.has(p)) continue
    seen.add(p)
    kept.push({ path: p, why: 'SPA 入口引用的匿名静态资源，必须匿名可加载。' })
  }
  if (missing.length > 0) {
    throw new Error(
      `以下匿名静态资源被 index.html 或登记清单引用，但构建产物里不存在（线上会稳定 404）：\n  ${missing.join('\n  ')}\n` +
        '常见原因：① 源文件缺失（vite 入口指向不存在的文件时不会报错、只是不产出）；' +
        '② 并发构建清空了旁路 dist（应已由 frontend.building.<pid> 隔离）。请补齐源文件或重跑构建。',
    )
  }
  const buildOutputRoot = path.resolve(outDir, 'static/assets')
  for (const file of walkFiles(buildOutputRoot)) {
    const urlPath = `/${file.slice(outDir.length + 1).replace(/\\/g, '/')}`
    if (seen.has(urlPath)) continue
    seen.add(urlPath)
    kept.push({ path: urlPath, why: '构建产物哈希 chunk，未登录的公开页也要加载。' })
  }
  for (const vendorDir of anonymousVendorDirs) {
    const root = path.resolve(outDir, vendorDir)
    for (const file of walkFiles(root)) {
      const urlPath = `/${file.slice(outDir.length + 1).replace(/\\/g, '/')}`
      if (seen.has(urlPath)) continue
      seen.add(urlPath)
      kept.push({ path: urlPath, why: '外置运行时库，构建产物的一部分，匿名页也要加载。' })
    }
  }
  payload.files = kept
  ;(payload as Record<string, unknown>)._prunedStaleSeed = pruned.sort()
  if (pruned.length > 0) {
    console.warn(`[homeos] 匿名白名单筛掉 ${pruned.length} 条不存在的种子条目：\n  ${pruned.join('\n  ')}`)
  }
  const revalidate = new Set<string>()
  for (const p of discovered) {
    if (p.endsWith('.js') || p.endsWith('.css')) revalidate.add(p)
  }
  payload.alwaysRevalidate = [...revalidate].sort().map((p) => ({
    path: p,
    why: '入口页构建产物，内容变化即换 URL/必须回源。',
  }))
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(manifestPath, JSON.stringify(payload, null, 2) + '\n', 'utf8')
}
