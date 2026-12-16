import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { walkFiles } from './build.ts'

export interface WriteResourceVersionOptions {
  outDir: string
  spaEntry: string
}

const RESOURCE_VERSION_FILE = 'resource-version.json'
const RESOURCE_VERSION_TEXT_EXTENSIONS = /\.(?:js|css|html|json)$/
const RESOURCE_VERSION_SKIP = new Set([RESOURCE_VERSION_FILE, 'bundle-stats.html'])
const RESOURCE_VERSION_TOKEN = '__HOMEOS_RESOURCE_REVISION__'

/**
 * 生成构建期资源版本清单（resource-version.json，16 位十六进制内容哈希）。
 * 后端据此给稳定 URL 补 ?v=<revision>，sw.js 缓存名随之变化。
 *
 * 从 `homeos/frontend/vite.config.ts` 下沉到 ops/vite/ —— 它与 Vite 配置无关。
 */
export function writeResourceVersion(opts: WriteResourceVersionOptions): void {
  const { outDir, spaEntry } = opts
  const revision = computeResourceRevision(outDir)
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(
    path.resolve(outDir, RESOURCE_VERSION_FILE),
    `${JSON.stringify({ revision, note: '构建期内容哈希：后端据此给稳定 URL 补 ?v=，SW 缓存名随之变化。' }, null, 2)}\n`,
    'utf8',
  )
  const htmlPath = path.resolve(outDir, spaEntry)
  if (fs.existsSync(htmlPath)) {
    const html = fs.readFileSync(htmlPath, 'utf8')
    const stamped = stampShellResourceUrls(html, revision)
    if (stamped !== html) fs.writeFileSync(htmlPath, stamped, 'utf8')
  }
  const swPath = path.resolve(outDir, 'sw.js')
  if (fs.existsSync(swPath)) {
    const source = fs.readFileSync(swPath, 'utf8')
    if (!source.includes(RESOURCE_VERSION_TOKEN)) {
      throw new Error(`sw.js 缺少资源版本占位符 ${RESOURCE_VERSION_TOKEN}：SW 缓存名将退化为固定值，升级后会混用旧缓存`)
    }
    fs.writeFileSync(swPath, source.split(RESOURCE_VERSION_TOKEN).join(revision), 'utf8')
  }
}

function computeResourceRevision(outDir: string): string {
  const hash = crypto.createHash('sha256')
  const relatives = walkFiles(outDir)
    .map((file) => file.slice(outDir.length + 1).replace(/\\/g, '/'))
    .filter((rel) => !RESOURCE_VERSION_SKIP.has(rel) && !rel.startsWith('.vite/'))
    .sort()
  for (const rel of relatives) {
    hash.update(rel)
    hash.update('\0')
    if (RESOURCE_VERSION_TEXT_EXTENSIONS.test(rel)) {
      hash.update(fs.readFileSync(path.resolve(outDir, rel)))
    } else {
      hash.update(String(fs.statSync(path.resolve(outDir, rel)).size))
    }
    hash.update('\n')
  }
  return hash.digest('hex').slice(0, 16)
}

/**
 * 给外壳 HTML 里的稳定 URL 补 ?v=。只改非哈希引用：
 * /static/assets/**（Vite chunk 自带内容哈希）与 /static/vendor/**（带库版本）保持原样，
 * 字体也保持原样（CSS 相对引用与外壳 preload 必须逐字一致，否则不会被复用）。
 */
function stampShellResourceUrls(html: string, revision: string): string {
  return html.replace(
    /(src|href)=(["'])(\/static\/[^"'?]+)(\?[^"']*)?(["'])/g,
    (match: string, attr: string, open: string, p: string, _query: string, close: string) => {
      if (p.startsWith('/static/assets/') || p.startsWith('/static/vendor/')) return match
      if (/\.(?:woff2?|ttf|otf)$/i.test(p)) return match
      return `${attr}=${open}${p}?v=${revision}${close}`
    },
  )
}
