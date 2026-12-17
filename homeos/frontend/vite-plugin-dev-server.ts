import fs from 'node:fs'
import type { ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, ViteDevServer } from 'vite'
import { resolveEmbedProxyFallbackRedirect } from '../../packages/shared/src/embed/index.ts'

const HERE = fileURLToPath(new URL('.', import.meta.url))

/* 一、静态文件直读（原 vite-plugin-root-assets.ts） */

/** 可替换素材的候选根目录，按优先级排列（与后端 ``asset_paths`` 同序） */
const ROOT_ASSET_DIRS = [
  path.resolve(HERE, '../../assets'),
  path.resolve(HERE, '../assets'),
  path.resolve(HERE, '../assets-default'),
]

/** Vite publicDir：dev 下 `/static/**` 的首选来源（与生产 dist 无关）。 */
const PUBLIC_DIR = path.resolve(HERE, 'public')

/** 前端产物根 `dist/homeos/frontend/`，与 vite.config.ts 的 outDir 同源。 */
const DIST_ROOT = path.resolve(HERE, '../../dist/homeos/frontend')

/** 「只由构建产物提供、dev 下 Vite 不会伺服」的路径前缀。 */
const DEV_BUILD_OUTPUT_PREFIXES = ['/static/'] as const

/** 缺失即判 404（而非放行给 SPA 回退）的扩展名。只收「被当成脚本 / 样式 / 数据加载」的类型：它们拿到 HTML 一定失败，且失败信息具有误导性。 */
const MISSING_BUILD_OUTPUT_SUFFIXES = new Set(['.js', '.mjs', '.css', '.json', '.map', '.wasm', '.webmanifest'])

const MIME: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  // 以下类型只可能来自构建产物（见 resolveDevBuildOutputFallback）：缺了会被当成未知文件，在浏览器里表现为 404，或落进 Vite 的 SPA 回退拿到 text/html。
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
}

const ROOT_ASSET_PREFIX_DIRS = {
  '/logo/': 'logo',
  '/sounds/': 'sounds',
  '/fonts-static/': 'fonts',
} as const

/** 与生产一致的可替换资源前缀：/logo/*、/sounds/*、/fonts-static/*（内置字体） */
function resolveRootAssetsFile(urlPath: string): string | null {
  for (const [prefix, dir] of Object.entries(ROOT_ASSET_PREFIX_DIRS)) {
    if (!urlPath.startsWith(prefix)) continue
    const rel = decodeURIComponent(urlPath.slice(prefix.length))
    if (!rel || rel.includes('..') || rel.includes('\0') || path.isAbsolute(rel)) return null
    for (const base of ROOT_ASSET_DIRS) {
      const file = path.join(base, dir, rel)
      if (fs.existsSync(file)) return file
    }
    // 各层都没有：退回首选的实例目录路径，让 serveDiskFile 按扩展名回 404，而不是放行给 SPA 回退拿 index.html。
    return path.join(ROOT_ASSET_DIRS[0]!, dir, rel)
  }
  return null
}

/** `public/static/**` 里**确实存在**的同一路径：dev 下直接读盘下发，不再交给 Vite。为什么不能 `next()` 让 Vite 自己伺服：Vite 8 在启动时把 public 目录**拍平成一份路径集合**（`publicFiles`，见 `src/node/publicDir.ts`），之后只靠文件监听把新增/删除同步进去。 */
function resolvePublicStaticFile(urlPath: string): string | null {
  const prefix = DEV_BUILD_OUTPUT_PREFIXES.find((item) => urlPath.startsWith(item))
  if (!prefix) return null
  const rel = decodeURIComponent(urlPath.slice(prefix.length))
  if (!rel || rel.includes('..') || rel.includes('\0') || path.isAbsolute(rel)) return null
  const file = path.join(PUBLIC_DIR, prefix.slice(1), rel)
  return fs.existsSync(file) && fs.statSync(file).isFile() ? file : null
}

/** 构建产物请求的解析结果：命中文件、确认缺失（应回 404）、或与构建产物无关。 */
type BuildOutputResolution = { status: 'serve'; file: string } | { status: 'missing' } | null

/** 只由构建产物提供的 `/static/**`、`/assets/**` 在 dev 下的兜底。3D 舞台页由后端下发 dist 里的 index.html，因此它引用的哈希 chunk 与 IIFE 脚本都必须能在dev 端口上取到；缺一则：上报器装不上、手持/平板档样式失效、舞台页整页脚本加载失败。 */
function resolveDevBuildOutputFallback(urlPath: string): BuildOutputResolution {
  const prefix = DEV_BUILD_OUTPUT_PREFIXES.find((item) => urlPath.startsWith(item))
  if (!prefix) return null
  const rel = decodeURIComponent(urlPath.slice(prefix.length))
  if (!rel || rel.includes('..') || rel.includes('\0') || path.isAbsolute(rel)) return null
  const bucket = prefix.slice(1)
  const file = path.join(DIST_ROOT, bucket, rel)
  if (fs.existsSync(file) && fs.statSync(file).isFile()) return { status: 'serve', file }
  return MISSING_BUILD_OUTPUT_SUFFIXES.has(path.extname(rel).toLowerCase()) ? { status: 'missing' } : null
}

/** 单段 `Range: bytes=…` 解析；非单段 / 越界一律返回 null（按整文件下发）。 */
function parseByteRange(header: string | undefined, size: number): { start: number; end: number } | null {
  if (!header || size <= 0) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return null
  const [, rawStart = '', rawEnd = ''] = match
  let start: number
  let end: number
  if (rawStart === '') {
    // `bytes=-N`：末尾 N 字节。
    if (rawEnd === '') return null
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    start = Math.max(size - suffix, 0)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1)
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  }
  if (start > end || start >= size) return null
  return { start, end }
}

/** 直读磁盘响应；未命中按扩展名给 404，避免脚本请求落进 SPA 回退拿到 HTML。 */
function serveDiskFile(
  req: {
    method?: string | undefined
    headers?: Record<string, string | string[] | undefined> | undefined
  },
  res: ServerResponse,
  file: string,
): void {
  const ext = path.extname(file).toLowerCase()
  const stat = fs.existsSync(file) ? fs.statSync(file) : null
  const found = stat?.isFile() === true
  res.setHeader('Content-Type', MIME[ext] || (found ? 'application/octet-stream' : 'text/plain; charset=utf-8'))
  if (!found || !stat) {
    res.statusCode = 404
    res.end('Not Found')
    return
  }
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Accept-Ranges', 'bytes')
  const rawRange = req.headers?.range
  const range = parseByteRange(Array.isArray(rawRange) ? rawRange[0] : rawRange, stat.size)
  if (range) {
    // 与大文件（GLB / 贴图）原有行为对齐：支持断点续传与媒体拖动。
    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${stat.size}`)
    res.setHeader('Content-Length', String(range.end - range.start + 1))
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    fs.createReadStream(file, range).pipe(res)
    return
  }
  res.setHeader('Content-Length', String(stat.size))
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  fs.createReadStream(file).pipe(res)
}

/** 开发态补齐三类「生产由后端伺服、dev 由 Vite 伺服」的静态文件 */
function installRootAssets(server: ViteDevServer): void {
  server.middlewares.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next()
    const urlPath = (req.url || '').split('?')[0] || ''
    const rootAsset = resolveRootAssetsFile(urlPath)
    if (rootAsset) return serveDiskFile(req, res, rootAsset)
    const publicFile = resolvePublicStaticFile(urlPath)
    if (publicFile) return serveDiskFile(req, res, publicFile)
    const distFallback = resolveDevBuildOutputFallback(urlPath)
    if (distFallback?.status === 'serve') return serveDiskFile(req, res, distFallback.file)
    if (distFallback?.status === 'missing') {
      res.statusCode = 404
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end('Not Found')
      return
    }
    return next()
  })
}

/* 二、内嵌反代页兜底（原 vite-plugin-embed-fallback.ts） */

/** 开发环境：内嵌反代页「逃逸子资源」兜底（与后端 spaFallbackMiddleware 等价）。生产模式下前端 SPA 由后端伺服，逃逸的内嵌资源由后端 spaFallbackMiddleware 接住；dev 模式下前端由 Vite 伺服，逃逸请求会落到 Vite SPA 回退并返回 index.html（text/html），导致内嵌站模块 chunk 触发严格 MIME 校验失败而白屏。 */
function installEmbedProxyFallback(server: ViteDevServer): void {
  server.middlewares.use((req, res, next) => {
    const url = req.url || ''
    if (
      url.startsWith('/api/') ||
      url.startsWith('/@') ||
      url.startsWith('/src/') ||
      url.startsWith('/node_modules/')
    ) {
      return next()
    }

    const pathOnly = url.split('?')[0] || '/'
    const fallback = resolveEmbedProxyFallbackRedirect({
      method: req.method,
      path: pathOnly,
      originalUrl: url,
      headers: req.headers as Record<string, string | string[] | undefined>,
    })
    if (!fallback) return next()

    res.statusCode = 307
    res.setHeader('Location', fallback.targetUrl)
    res.end()
  })
}

/* 三、禁用条件缓存（原 vite-plugin-dev-no-cache.ts） */

/** 开发环境禁用 304 条件缓存Chrome 在 Vite HMR 频繁更新后，可能对 304 响应出现 ERR_CACHE_READ_FAILURE。剥离 If-None-Match / If-Modified-Since，强制每次返回 200 正文。 */
function installDevNoCache(server: ViteDevServer): void {
  server.middlewares.use((req, res, next) => {
    if (req.headers) {
      delete req.headers['if-none-match']
      delete req.headers['if-modified-since']
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
    res.setHeader('Pragma', 'no-cache')
    res.setHeader('Expires', '0')
    next()
  })
}

/** 合并后的 dev 插件入口。embed fallback —— 先拦下逃逸的内嵌子资源（307），避免被后面的 `/static/**` 兜底抢走； */
export default function devServerPlugin(): Plugin {
  return {
    name: 'homeos-dev-server',
    apply: 'serve',
    configureServer(server) {
      installEmbedProxyFallback(server)
      installRootAssets(server)
      installDevNoCache(server)
    },
  }
}
