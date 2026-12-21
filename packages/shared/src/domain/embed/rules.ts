/**
 * embed 规则生成物 —— 不要手改。
 *
 * 真源：ops/contracts/embed-rules.json
 * 生成：node ops/scripts/sync/sync-embed-rules.mjs（--check 用于门禁）
 */

export const HOMEOS_FRONTEND_RESOURCE_PREFIXES = [
  '/static/assets/',
  '/assets/',
  '/backgrounds/',
  '/sounds/',
  '/logo/',
] as const

export const HOMEOS_FRONTEND_ROOT_FILES: ReadonlySet<string> = new Set(['/manifest.json', '/sw.js'])

export const STATIC_MIME: Readonly<Record<string, string>> = {
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.cjs': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
}

export const STATIC_RESOURCE_EXTENSIONS: ReadonlySet<string> = new Set(Object.keys(STATIC_MIME))

export const EMBED_PROXY_STRIP_RESPONSE_HEADERS: ReadonlySet<string> = new Set([
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  'referrer-policy',
  'transfer-encoding',
  'connection',
  'content-encoding',
  'content-length',
])

export const EMBED_PROXY_SKIP_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  'host',
  'connection',
  'content-length',
  'content-encoding',
  'transfer-encoding',
  'accept-encoding',
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-forwarded-server',
  'forwarded',
  'x-real-ip',
])

export const EMBED_STATIC_ASSET_EXT =
  'js|mjs|cjs|css|json|wasm|map|woff2?|ttf|otf|eot|png|jpe?g|svg|gif|webp|avif|ico|mp3|mp4|webm|ogg'
