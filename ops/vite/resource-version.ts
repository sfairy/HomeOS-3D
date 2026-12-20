import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { withFileLock } from '../../homeos/frontend/vite-file-lock.ts'
import { walkFiles } from '../lib/fs.mjs'
import { SIDECAR_SUFFIXES } from '../lib/dist-sidecar.mjs'

export type ResourceVersionTarget = 'app' | 'store'

export interface WriteResourceVersionOptions {
  outDir: string
  spaEntry: string
  /** 产物布局：主应用 / 商店。默认 `app`，保持既有调用方语义不变。 */
  target?: ResourceVersionTarget
}

interface ResourceVersionLayout {
  target: ResourceVersionTarget
  /** `static/**` 在公开 URL 上的前缀（主应用 `/static/`，商店 `/store-static/`）。 */
  staticUrlPrefix: string
  /** 同一批静态文件额外挂载的 URL 前缀（商店 `/fonts/**` 指向 `static/fonts/**`）。 */
  extraStaticAliases: ReadonlyArray<{ relDir: string; urlPrefix: string }>
  /** 是否纳入 3D 交互运行时模块（`modules/runtime/**`）。 */
  runtimeModules: boolean
  /** 内容里需要补 `?v=` 的根路径前缀。 */
  rewritePrefixes: readonly string[]
  /** HTML 内联脚本里的根路径字符串也要重写（商店字体预载脚本）。 */
  rewriteInlineScripts: boolean
}

const LAYOUTS: Record<ResourceVersionTarget, ResourceVersionLayout> = {
  app: {
    target: 'app',
    staticUrlPrefix: '/static/',
    extraStaticAliases: [],
    runtimeModules: true,
    rewritePrefixes: ['/static/', '/api/v1/modules/interaction3d/'],
    rewriteInlineScripts: false,
  },
  store: {
    target: 'store',
    staticUrlPrefix: '/store-static/',
    extraStaticAliases: [{ relDir: 'static/fonts/', urlPrefix: '/fonts/' }],
    runtimeModules: false,
    rewritePrefixes: ['/store-static/', '/fonts/'],
    rewriteInlineScripts: true,
  },
}

function layoutFor(target: ResourceVersionTarget | undefined): ResourceVersionLayout {
  return LAYOUTS[target ?? 'app']
}

const RESOURCE_VERSION_FILE = 'resource-version.json'
const RESOURCE_VERSION_TOKEN = '__HOMEOS_RESOURCE_REVISION__'
const HASH_PATTERN = /^[0-9a-f]{16}$/
const MODEL_DIR_PREFIXES = ['static/3d-studio/models/', 'static/homeos/models/']
const VENDOR_PREFIX = 'static/vendor/'
/** Vite / Rolldown 输出到 `static/assets/` 的内容哈希 chunk（商店按源码路径建子目录）。 */
const HASHED_ASSET_RE = /^static\/assets\/(?:.+\/)?[^/]+-[A-Za-z0-9_-]{8}\.[^/]+$/
const HTML_EXTENSIONS = /\.html?$/i
const RUNTIME_MODULE_URL_PREFIX = '/api/v1/modules/interaction3d/'
const RUNTIME_MODULE_REL_PREFIX = 'modules/runtime/'

/** 一个「稳定 URL」资源：文件名/URL 不随内容变化，需要靠 `?v=<内容哈希>` 换 URL。 */
interface StableAsset {
  /** 相对 outDir 的路径，统一 `/`。 */
  relPath: string
  /** 对外公开 URL 路径（不含 query），也是 `resource-version.json` 的键。 */
  urlPath: string
  absPath: string
  kind: 'css' | 'js' | 'json' | 'html' | 'binary'
}

function sha256Hex16(content: string | Uint8Array): string {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16)
}

function toPosixRelative(outDir: string, file: string): string {
  return file.slice(outDir.length + 1).replace(/\\/g, '/')
}

function isSidecarOrMap(relPath: string): boolean {
  return SIDECAR_SUFFIXES.some((suffix) => relPath.endsWith(suffix)) || relPath.endsWith('.map')
}

function assetKind(relPath: string): StableAsset['kind'] {
  if (/\.css$/i.test(relPath)) return 'css'
  if (/\.(?:js|mjs|cjs)$/i.test(relPath)) return 'js'
  if (HTML_EXTENSIONS.test(relPath)) return 'html'
  if (/\.(?:json|webmanifest)$/i.test(relPath)) return 'json'
  return 'binary'
}

/** 收集所有需要内容哈希的稳定资源（跳过已哈希 chunk、vendor、模型与 sidecar）。 */
function collectStableAssets(outDir: string, layout: ResourceVersionLayout): StableAsset[] {
  const assets: StableAsset[] = []
  for (const file of walkFiles(outDir)) {
    const relPath = toPosixRelative(outDir, file)
    if (relPath.startsWith('.vite/')) continue
    if (isSidecarOrMap(relPath)) continue

    if (relPath.startsWith('static/')) {
      if (relPath.startsWith(VENDOR_PREFIX)) continue
      if (MODEL_DIR_PREFIXES.some((prefix) => relPath.startsWith(prefix))) continue
      if (HASHED_ASSET_RE.test(relPath)) continue
      const subPath = relPath.slice('static/'.length)
      const kind = assetKind(relPath)
      assets.push({
        relPath,
        urlPath: `${layout.staticUrlPrefix}${subPath}`,
        absPath: file,
        kind,
      })
      // 同一份静态文件挂载到第二个 URL 前缀时（商店 `/fonts/**`）只登记二进制素材：文本资源经不同 URL 解析相对引用会得到不同内容哈希，不能共享同一份文件。
      if (kind === 'binary') {
        for (const alias of layout.extraStaticAliases) {
          if (!relPath.startsWith(alias.relDir)) continue
          assets.push({
            relPath,
            urlPath: `${alias.urlPrefix}${relPath.slice(alias.relDir.length)}`,
            absPath: file,
            kind: 'binary',
          })
        }
      }
      continue
    }
    if (layout.runtimeModules && relPath.startsWith(RUNTIME_MODULE_REL_PREFIX)) {
      const subPath = relPath.slice(RUNTIME_MODULE_REL_PREFIX.length)
      if (subPath === 'manifest.json') continue
      if (subPath.startsWith('chunks/')) continue
      assets.push({
        relPath,
        urlPath: `${RUNTIME_MODULE_URL_PREFIX}${subPath}`,
        absPath: file,
        kind: assetKind(relPath),
      })
    }
  }
  assets.sort((left, right) => left.urlPath.localeCompare(right.urlPath))
  return assets
}

function splitUrl(raw: string): { pathPart: string; query: string; hash: string } {
  let hash = ''
  let rest = raw
  const hashIndex = rest.indexOf('#')
  if (hashIndex !== -1) {
    hash = rest.slice(hashIndex)
    rest = rest.slice(0, hashIndex)
  }
  let query = ''
  const queryIndex = rest.search(/[?;]/)
  if (queryIndex !== -1) {
    query = rest.slice(queryIndex)
    rest = rest.slice(0, queryIndex)
  }
  return { pathPart: rest, query, hash }
}

function isExternalUrl(raw: string): boolean {
  return (
    !raw ||
    raw.startsWith('#') ||
    raw.startsWith('data:') ||
    raw.startsWith('blob:') ||
    raw.startsWith('http:') ||
    raw.startsWith('https:') ||
    raw.startsWith('//') ||
    raw.startsWith('mailto:') ||
    raw.startsWith('javascript:')
  )
}

function resolveAssetUrl(fromUrlPath: string, rawPath: string): string | null {
  if (isExternalUrl(rawPath)) return null
  if (rawPath.startsWith('/')) return path.posix.normalize(rawPath)
  if (/^[a-z][a-z0-9+.-]*:/i.test(rawPath)) return null
  if (!rawPath.startsWith('.') && !fromUrlPath.startsWith('/')) return null
  return path.posix.normalize(path.posix.resolve(path.posix.dirname(fromUrlPath), rawPath))
}

function replaceQueryVersion(query: string, hash: string): string {
  const parts = query ? query.slice(1).split('&').filter(Boolean) : []
  const kept = parts.filter((part) => part.split('=')[0] !== 'v')
  kept.push(`v=${hash}`)
  return `?${kept.join('&')}`
}

function pinResolvedUrl(fromUrlPath: string, raw: string, hashes: Map<string, string>): string | null {
  if (isExternalUrl(raw)) return null
  const { pathPart, query, hash } = splitUrl(raw)
  const target = resolveAssetUrl(fromUrlPath, pathPart)
  if (!target) return null
  const targetHash = hashes.get(target)
  if (!targetHash) return null
  if (target === fromUrlPath) return null
  return `${pathPart}${replaceQueryVersion(query, targetHash)}${hash}`
}

function rewriteCssUrls(content: string, fromUrlPath: string, hashes: Map<string, string>): string {
  const replaceReference = (raw: string): string => {
    const pinned = pinResolvedUrl(fromUrlPath, raw, hashes)
    return pinned ?? raw
  }
  // @import "x.css"; / @import url("x.css");
  let next = content.replace(
    /(@import\s+)(?:url\(\s*)?(["'])([^"']+)\2(\s*\))?/gi,
    (match, prefix: string, quote: string, raw: string, closeParen: string | undefined) => {
      const pinned = replaceReference(raw)
      if (pinned === raw) return match
      return closeParen ? `${prefix}url(${quote}${pinned}${quote}${closeParen}` : `${prefix}${quote}${pinned}${quote}`
    },
  )
  // css url(...) references.
  next = next.replace(
    /url\(\s*(?:(["'])([^"']+)\1|([^)'"\s]+))\s*\)/gi,
    (match, quote: string | undefined, quoted: string | undefined, bare: string | undefined) => {
      const raw = quoted ?? bare ?? ''
      const pinned = replaceReference(raw)
      if (pinned === raw) return match
      return quote ? `url(${quote}${pinned}${quote})` : `url(${pinned})`
    },
  )
  return next
}

function escapedRootPattern(layout: ResourceVersionLayout): string {
  const prefixes = layout.rewritePrefixes.map((prefix) => prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return `(?:${prefixes.join('|')})`
}

function isSkippedHtmlStaticUrl(rawPath: string, layout: ResourceVersionLayout): boolean {
  if (rawPath.startsWith('/static/vendor/')) return true
  if (!rawPath.startsWith(layout.staticUrlPrefix)) return false
  const relPath = `static/${rawPath.slice(layout.staticUrlPrefix.length)}`
  if (relPath.startsWith(VENDOR_PREFIX)) return true
  if (MODEL_DIR_PREFIXES.some((prefix) => relPath.startsWith(prefix))) return true
  return HASHED_ASSET_RE.test(relPath)
}

function rewriteJsUrls(
  content: string,
  fromUrlPath: string,
  hashes: Map<string, string>,
  layout: ResourceVersionLayout,
  allowBacktick = true,
): string {
  const backtick = String.fromCharCode(96)
  const quoteClass = allowBacktick ? `["'${backtick}]` : `["']`
  const pattern = new RegExp(
    `(${quoteClass})(${escapedRootPattern(layout)}[A-Za-z0-9_@%+.,~/-]+?)(\\?[^"'${backtick}\\s]*)?\\1`,
    'g',
  )
  return content.replace(pattern, (match, quote: string, rawPath: string, query: string | undefined) => {
    const targetHash = hashes.get(rawPath)
    if (!targetHash || rawPath === fromUrlPath) return match
    return `${quote}${rawPath}${replaceQueryVersion(query ?? '', targetHash)}${quote}`
  })
}

function rewriteJsonUrls(
  content: string,
  fromUrlPath: string,
  hashes: Map<string, string>,
  layout: ResourceVersionLayout,
): string {
  const pattern = new RegExp(`(["'])(${escapedRootPattern(layout)}[A-Za-z0-9_@%+.,~/-]+?)(\\?[^"']*)?\\1`, 'g')
  return content.replace(pattern, (match, quote: string, rawPath: string, query: string | undefined) => {
    const targetHash = hashes.get(rawPath)
    if (!targetHash || rawPath === fromUrlPath) return match
    return `${quote}${rawPath}${replaceQueryVersion(query ?? '', targetHash)}${quote}`
  })
}

function rewriteHtmlUrls(content: string, hashes: Map<string, string>, layout: ResourceVersionLayout): string {
  const attrPattern = new RegExp(`(src|href)=(["'])(${escapedRootPattern(layout)}[^"'?]+)(\\?[^"']*)?\\2`, 'g')
  let next = content.replace(
    attrPattern,
    (match, attr: string, quote: string, rawPath: string, query: string | undefined) => {
      if (isSkippedHtmlStaticUrl(rawPath, layout)) return match
      const targetHash = hashes.get(rawPath)
      if (!targetHash) return match
      return `${attr}=${quote}${rawPath}${replaceQueryVersion(query ?? '', targetHash)}${quote}`
    },
  )
  if (layout.rewriteInlineScripts) {
    next = next.replace(
      /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi,
      (match, open: string, body: string, close: string) => {
        if (!body.trim()) return match
        // 内联脚本里只有常规引号字符串（双/单引号）；模板字面量里的反引号注释不参与重写。
        return `${open}${rewriteJsUrls(body, '', hashes, layout, false)}${close}`
      },
    )
  }
  return next
}

function rewriteAsset(
  asset: StableAsset,
  original: string,
  hashes: Map<string, string>,
  layout: ResourceVersionLayout,
): string {
  switch (asset.kind) {
    case 'css':
      return rewriteCssUrls(original, asset.urlPath, hashes)
    case 'js':
      return rewriteJsUrls(original, asset.urlPath, hashes, layout)
    case 'json':
      return rewriteJsonUrls(original, asset.urlPath, hashes, layout)
    case 'html':
      return rewriteHtmlUrls(original, hashes, layout)
    default:
      return original
  }
}

interface ComputedAssetVersions {
  revision: string
  files: Record<string, string>
  rewritten: Map<string, string>
}

function computeAssetVersions(
  outDir: string,
  assets: StableAsset[],
  layout: ResourceVersionLayout,
): ComputedAssetVersions {
  const originals = new Map<string, string>()
  const hashes = new Map<string, string>()
  for (const asset of assets) {
    if (asset.kind === 'binary') {
      hashes.set(asset.urlPath, sha256Hex16(fs.readFileSync(asset.absPath)))
      continue
    }
    const text = fs.readFileSync(asset.absPath, 'utf8')
    originals.set(asset.urlPath, text)
    hashes.set(asset.urlPath, sha256Hex16(text))
  }

  let converged = false
  let rewritten = new Map<string, string>()
  // 引用链每深一层至少要多一轮才能把目标哈希传播到上游；32 轮足够覆盖现实嵌套，同时保留上限让真正的循环引用（互相重写）能快速失败而不是死循环。
  const MAX_HASH_PASSES = 32
  for (let pass = 0; pass < MAX_HASH_PASSES; pass += 1) {
    rewritten = new Map<string, string>()
    const nextHashes = new Map(hashes)
    for (const asset of assets) {
      if (asset.kind === 'binary') continue
      const original = originals.get(asset.urlPath) ?? ''
      const output = rewriteAsset(asset, original, hashes, layout)
      rewritten.set(asset.urlPath, output)
      nextHashes.set(asset.urlPath, sha256Hex16(output))
    }
    let same = nextHashes.size === hashes.size
    if (same) {
      for (const [key, value] of nextHashes) {
        if (hashes.get(key) !== value) {
          same = false
          break
        }
      }
    }
    hashes.clear()
    for (const [key, value] of nextHashes) hashes.set(key, value)
    if (same) {
      converged = true
      break
    }
  }
  if (!converged) {
    throw new Error('资源版本哈希未收敛：稳定资源之间存在循环引用或自引用，无法生成一致的内容版本')
  }

  const files: Record<string, string> = {}
  for (const key of [...hashes.keys()].sort()) files[key] = hashes.get(key) as string
  return { revision: computeGlobalRevision(outDir, files), files, rewritten }
}

const GLOBAL_REVISION_SKIP_FILES = new Set([
  RESOURCE_VERSION_FILE,
  'index.html',
  'sw.js',
  'bundle-stats.html',
  'frontend-integrity.json',
  'frontend.sha256',
])

function computeGlobalRevision(outDir: string, files: Record<string, string>): string {
  const hash = crypto.createHash('sha256')
  hash.update('homeos-resource-version-v2\n')
  for (const [urlPath, digest] of Object.entries(files)) {
    hash.update(urlPath)
    hash.update('\0')
    hash.update(digest)
    hash.update('\n')
  }
  // 已哈希 chunk / vendor / 模型文件的**文件名**也要参与全局 revision：主应用 chunk 换了文件名时即使稳定文件不变，Service Worker 的壳缓存也必须换名；否则旧壳会继续引用已删除 chunk。
  const extraNames = walkFiles(outDir)
    .map((file) => toPosixRelative(outDir, file))
    .filter(
      (relPath) =>
        !relPath.startsWith('.vite/') && !isSidecarOrMap(relPath) && !GLOBAL_REVISION_SKIP_FILES.has(relPath),
    )
    .sort()
  for (const relPath of extraNames) {
    hash.update(relPath)
    hash.update('\n')
  }
  return hash.digest('hex').slice(0, 16)
}

function injectAssetHashMeta(html: string, files: Record<string, string>): string {
  const json = JSON.stringify(files).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  const tag = `<meta name="homeos-asset-hashes" content="${json}">`
  const stripped = html.replace(/\s*<meta\s+name=["']homeos-asset-hashes["'][^>]*>\s*/gi, '\n')
  if (stripped.includes('</head>')) return stripped.replace('</head>', `    ${tag}\n</head>`)
  return `${tag}\n${stripped}`
}

function stampShellResourceUrls(html: string, files: Record<string, string>, layout: ResourceVersionLayout): string {
  return rewriteHtmlUrls(html, new Map(Object.entries(files)), layout)
}

/**
 * 开发态专用：Vite 直接下发源码 `index.html`，而 `/store-static` 被代理到后端产物，
 * CSS 里的资源 URL 在构建期已经带了 `?v=<内容哈希>`。若外壳仍写裸 URL，`<link rel="preload">`
 * 会与 `@font-face` 解析出的带版本 URL 不同，浏览器报 "preloaded ... but not used" 并重复下载。
 * 读取产物清单把外壳里的稳定 URL 对齐到同一份版本；清单缺失或损坏时原样返回（开发态不因此失败）。
 */
export function stampStoreShellResourceUrls(html: string, outDir: string): string {
  const manifestPath = path.resolve(outDir, RESOURCE_VERSION_FILE)
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch {
    return html
  }
  const files = parsed && typeof parsed === 'object' ? (parsed as { files?: unknown }).files : null
  if (!files || typeof files !== 'object') return html
  const hashes = new Map<string, string>()
  for (const [urlPath, digest] of Object.entries(files as Record<string, unknown>)) {
    if (typeof digest === 'string' && HASH_PATTERN.test(digest)) hashes.set(urlPath, digest)
  }
  if (hashes.size === 0) return html
  return rewriteHtmlUrls(html, hashes, LAYOUTS.store)
}

function stampServiceWorker(source: string, revision: string): string {
  if (source.includes(RESOURCE_VERSION_TOKEN)) return source.split(RESOURCE_VERSION_TOKEN).join(revision)
  // 压缩器会把 `const BUILD_REVISION = 'xxx'` 改写成 `const BUILD_REVISION="xxx",...`，因此不能依赖空格 / 分号，只要拿到引号内 16 位旧 revision 就能幂等重写。
  const built = /(const\s+BUILD_REVISION\s*=\s*)(['"])[0-9a-f]{16}\2/
  if (built.test(source)) return source.replace(built, `$1$2${revision}$2`)
  throw new Error(`sw.js 缺少资源版本占位符 ${RESOURCE_VERSION_TOKEN}：SW 缓存名将退化为固定值，升级后会混用旧缓存`)
}

export interface CheckResourceVersionResult {
  ok: boolean
  errors: string[]
}

/** 校验现有 `resource-version.json` 与磁盘内容 / 外壳注入是否一致（供 check:dist-assets 用）。 */
export function checkResourceVersion(opts: WriteResourceVersionOptions): CheckResourceVersionResult {
  const { outDir, spaEntry } = opts
  const layout = layoutFor(opts.target)
  const manifestPath = path.resolve(outDir, RESOURCE_VERSION_FILE)
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, errors: [`缺少 ${RESOURCE_VERSION_FILE}`] }
  }
  const existing = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    revision?: string
    files?: Record<string, string>
  }
  if (!existing || typeof existing.revision !== 'string' || !HASH_PATTERN.test(existing.revision)) {
    return { ok: false, errors: [`${RESOURCE_VERSION_FILE} 的 revision 非法`] }
  }
  if (!existing.files || typeof existing.files !== 'object') {
    return { ok: false, errors: [`${RESOURCE_VERSION_FILE} 缺少 files 映射`] }
  }
  const assets = collectStableAssets(outDir, layout)
  const expected = computeAssetVersions(outDir, assets, layout)
  const errors: string[] = []
  if (existing.revision !== expected.revision) {
    errors.push(`revision 不一致：清单 ${existing.revision}，磁盘 ${expected.revision}`)
  }
  const existingKeys = Object.keys(existing.files).sort()
  const expectedKeys = Object.keys(expected.files).sort()
  if (existingKeys.join('\n') !== expectedKeys.join('\n')) {
    errors.push('files 集合与磁盘稳定资源不一致（增删了文件或映射过期）')
  }
  const mismatched = expectedKeys.filter((key) => existing.files?.[key] !== expected.files[key])
  if (mismatched.length > 0) {
    errors.push(`有 ${mismatched.length} 个资源版本不一致：${mismatched.slice(0, 8).join(', ')}`)
  }
  for (const asset of assets) {
    if (asset.kind === 'binary') continue
    const expectedOutput = expected.rewritten.get(asset.urlPath)
    if (expectedOutput === undefined) continue
    const actual = fs.readFileSync(asset.absPath, 'utf8')
    if (actual !== expectedOutput) {
      errors.push(`文件内容未按最新版本重写：${asset.relPath}`)
      if (errors.length >= 12) break
    }
  }
  const htmlPath = path.resolve(outDir, spaEntry)
  if (fs.existsSync(htmlPath)) {
    const html = fs.readFileSync(htmlPath, 'utf8')
    if (!html.includes('name="homeos-asset-hashes"')) errors.push(`${spaEntry} 缺少 homeos-asset-hashes meta`)
    const expectedHtml = stampShellResourceUrls(html, expected.files, layout)
    const expectedStamped = injectAssetHashMeta(expectedHtml, expected.files)
    const currentStripped = html.replace(/\s*<meta\s+name=["']homeos-asset-hashes["'][^>]*>\s*/gi, '\n')
    const expectedStripped = expectedStamped.replace(/\s*<meta\s+name=["']homeos-asset-hashes["'][^>]*>\s*/gi, '\n')
    if (currentStripped !== expectedStripped) errors.push(`${spaEntry} 中的稳定资源 URL 未对齐最新版本`)
    const metaMatch = /<meta\s+name=["']homeos-asset-hashes["']\s+content="([^"]*)"/i.exec(html)
    if (!metaMatch) errors.push(`${spaEntry} 的 homeos-asset-hashes meta 不可解析`)
    else {
      const decoded = metaMatch[1]
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&amp;/g, '&')
      try {
        const metaMap = JSON.parse(decoded) as Record<string, string>
        if (JSON.stringify(metaMap) !== JSON.stringify(expected.files)) {
          errors.push(`${spaEntry} 的 homeos-asset-hashes 与 ${RESOURCE_VERSION_FILE} 不一致`)
        }
      } catch {
        errors.push(`${spaEntry} 的 homeos-asset-hashes 不是合法 JSON`)
      }
    }
  }
  const swPath = path.resolve(outDir, 'sw.js')
  if (fs.existsSync(swPath)) {
    const sw = fs.readFileSync(swPath, 'utf8')
    const match = /const\s+BUILD_REVISION\s*=\s*['"]([^'"]+)['"]/.exec(sw)
    if (!match || match[1] !== expected.revision) {
      errors.push(`sw.js 的 BUILD_REVISION 未对齐最新 revision`)
    }
  }
  return { ok: errors.length === 0, errors }
}

/** 生成构建期资源版本清单（resource-version.json）。与旧版「全产物一个 revision」不同：每个稳定 URL 文件按**自身内容**算 16 位哈希，改一个 CSS/JSON 只让依赖它的引用换 URL，而不是全站 cache busting；同时全局 revision 仍覆盖稳定文件哈希与缺失 chunk 文件名，后端 fallback 与 SW 缓存名照常整体失效。 */
export async function writeResourceVersion(opts: WriteResourceVersionOptions): Promise<void> {
  const { outDir, spaEntry } = opts
  const layout = layoutFor(opts.target)
  // 主应用与 3D 运行时是两个独立 watcher，closeBundle 可能同时完成并重写同一棵线上产物；串行化整段「读文件算哈希 → 回写 CSS/HTML/清单」避免互相覆盖出半旧半新的清单。
  const lockPath = path.join(path.resolve(outDir, '..'), '.resource-version.lock')
  await withFileLock(lockPath, () => {
    const assets = collectStableAssets(outDir, layout)
    const { revision, files, rewritten } = computeAssetVersions(outDir, assets, layout)
    fs.mkdirSync(outDir, { recursive: true })
    for (const asset of assets) {
      if (asset.kind === 'binary') continue
      const output = rewritten.get(asset.urlPath)
      if (output === undefined) continue
      const original = fs.readFileSync(asset.absPath, 'utf8')
      if (output !== original) fs.writeFileSync(asset.absPath, output, 'utf8')
    }
    const sortedFiles: Record<string, string> = {}
    for (const key of Object.keys(files).sort()) sortedFiles[key] = files[key]
    const manifest = {
      revision,
      files: sortedFiles,
      note: '构建期逐文件内容哈希：稳定 URL 以 ?v=<文件哈希> 换地址，全局 revision 驱动 SW 缓存失效。',
    }
    fs.writeFileSync(path.resolve(outDir, RESOURCE_VERSION_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    const htmlPath = path.resolve(outDir, spaEntry)
    if (fs.existsSync(htmlPath)) {
      const html = fs.readFileSync(htmlPath, 'utf8')
      const withoutMeta = html.replace(/\s*<meta\s+name=["']homeos-asset-hashes["'][^>]*>\s*/gi, '\n')
      const stamped = stampShellResourceUrls(withoutMeta, sortedFiles, layout)
      const withMeta = injectAssetHashMeta(stamped, sortedFiles)
      if (withMeta !== html) fs.writeFileSync(htmlPath, withMeta, 'utf8')
    }
    const swPath = path.resolve(outDir, 'sw.js')
    if (fs.existsSync(swPath)) {
      const source = fs.readFileSync(swPath, 'utf8')
      const stamped = stampServiceWorker(source, revision)
      if (stamped !== source) fs.writeFileSync(swPath, stamped, 'utf8')
    }
  })
}

export const RESOURCE_VERSION_MANIFEST_NAME = RESOURCE_VERSION_FILE
