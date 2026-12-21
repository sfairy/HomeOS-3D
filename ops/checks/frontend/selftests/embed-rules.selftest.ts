/** embed 规则跨端契约：TS shared 与 Python embed_proxy_util 必须来自同一真源并给出一致行为。 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

import {
  isEmbedFallbackNavigationDest,
  isHomeosFrontendResourcePath,
  resolveEmbedProxyFallbackRedirect,
} from '../../../../packages/shared/src/domain/embed/index'
import {
  EMBED_PROXY_SKIP_REQUEST_HEADERS,
  EMBED_PROXY_STRIP_RESPONSE_HEADERS,
  EMBED_STATIC_ASSET_EXT,
  HOMEOS_FRONTEND_RESOURCE_PREFIXES,
  HOMEOS_FRONTEND_ROOT_FILES,
  STATIC_MIME,
  STATIC_RESOURCE_EXTENSIONS,
} from '../../../../packages/shared/src/domain/embed/rules'
import { resolvePython } from '../../../shared/python.mjs'
import { REPO_ROOT } from '../../../shared/repo.mjs'

const cases = [
  {
    method: 'GET',
    path: '/static/assets/index-abc12345.js',
    originalUrl: '/static/assets/index-abc12345.js',
    headers: { referer: 'http://homeos.local/api/v1/embed-proxy/demo/home' },
  },
  {
    method: 'GET',
    path: '/data/photo.png',
    originalUrl: '/data/photo.png?x=1',
    headers: { referer: 'http://homeos.local/api/v1/embed-proxy/demo/home' },
  },
  {
    method: 'GET',
    path: '/data/photo.png',
    originalUrl: '/data/photo.png',
    headers: { cookie: 'a=1; embed_ctx__cookie-embed=1' },
  },
  {
    method: 'GET',
    path: '/some/page',
    originalUrl: '/some/page',
    headers: { referer: 'http://homeos.local/api/v1/embed-proxy/demo/home' },
  },
  {
    method: 'GET',
    path: '/some/page',
    originalUrl: '/some/page',
    headers: { 'sec-fetch-dest': 'iframe', referer: 'http://homeos.local/api/v1/embed-proxy/demo/home' },
  },
  {
    method: 'GET',
    path: '/manifest.json?x=1',
    originalUrl: '/manifest.json?x=1',
    headers: { referer: 'http://homeos.local/api/v1/embed-proxy/demo/home' },
  },
  {
    method: 'GET',
    path: '/other/data.js',
    originalUrl: '/other/data.js',
    headers: { referer: 'http://homeos.local/api/v1/embed-proxy/demo/home' },
  },
]

const python = resolvePython()
assert.ok(python, '找不到 Python 解释器（先跑 bun run dev:prepare）')

const pyScript = `
import json, sys
from shared_py.contracts import embed as rules
from api.modules.system import embed_proxy_util as util

payload = json.loads(sys.stdin.read())
out = {
    "constants": {
        "HOMEOS_FRONTEND_RESOURCE_PREFIXES": list(rules.HOMEOS_FRONTEND_RESOURCE_PREFIXES),
        "HOMEOS_FRONTEND_ROOT_FILES": sorted(rules.HOMEOS_FRONTEND_ROOT_FILES),
        "STATIC_MIME": rules.STATIC_MIME,
        "EMBED_PROXY_STRIP_RESPONSE_HEADERS": sorted(rules.EMBED_PROXY_STRIP_RESPONSE_HEADERS),
        "EMBED_PROXY_SKIP_REQUEST_HEADERS": sorted(rules.EMBED_PROXY_SKIP_REQUEST_HEADERS),
        "EMBED_STATIC_ASSET_EXT": rules.EMBED_STATIC_ASSET_EXT,
    },
    "cases": [],
}
for case in payload:
    out["cases"].append({
        "resource": util.is_homeos_frontend_resource_path(case["path"]),
        "navigation": util.is_embed_fallback_navigation_dest(case["method"], case["path"], case["headers"]),
        "redirect": util.resolve_embed_proxy_fallback_redirect(
            case["method"], case["path"], case["originalUrl"], case["headers"]
        ),
    })
print(json.dumps(out, ensure_ascii=False, sort_keys=True))
`

const result = spawnSync(python, ['-c', pyScript], {
  cwd: REPO_ROOT,
  input: JSON.stringify(cases),
  encoding: 'utf8',
  env: {
    ...process.env,
    PYTHONPATH: `${REPO_ROOT}${path.delimiter}${path.join(REPO_ROOT, 'packages')}${path.delimiter}${path.join(REPO_ROOT, 'homeos/backend')}`,
  },
})
if (result.error || result.status !== 0) {
  throw new Error(`Python embed fixture 执行失败：${result.error?.message ?? result.stderr}`)
}
const py = JSON.parse(result.stdout) as {
  constants: {
    HOMEOS_FRONTEND_RESOURCE_PREFIXES: string[]
    HOMEOS_FRONTEND_ROOT_FILES: string[]
    STATIC_MIME: Record<string, string>
    EMBED_PROXY_STRIP_RESPONSE_HEADERS: string[]
    EMBED_PROXY_SKIP_REQUEST_HEADERS: string[]
    EMBED_STATIC_ASSET_EXT: string
  }
  cases: Array<{ resource: boolean; navigation: boolean; redirect: unknown }>
}

assert.deepEqual([...HOMEOS_FRONTEND_RESOURCE_PREFIXES], py.constants.HOMEOS_FRONTEND_RESOURCE_PREFIXES)
assert.deepEqual([...HOMEOS_FRONTEND_ROOT_FILES].sort(), py.constants.HOMEOS_FRONTEND_ROOT_FILES)
assert.deepEqual({ ...STATIC_MIME }, py.constants.STATIC_MIME)
assert.deepEqual([...STATIC_RESOURCE_EXTENSIONS].sort(), Object.keys(py.constants.STATIC_MIME).sort())
assert.deepEqual([...EMBED_PROXY_STRIP_RESPONSE_HEADERS].sort(), py.constants.EMBED_PROXY_STRIP_RESPONSE_HEADERS)
assert.deepEqual([...EMBED_PROXY_SKIP_REQUEST_HEADERS].sort(), py.constants.EMBED_PROXY_SKIP_REQUEST_HEADERS)
assert.equal(EMBED_STATIC_ASSET_EXT, py.constants.EMBED_STATIC_ASSET_EXT)

cases.forEach((fixture, index) => {
  const ts = {
    resource: isHomeosFrontendResourcePath(fixture.path),
    navigation: isEmbedFallbackNavigationDest({
      method: fixture.method,
      path: fixture.path,
      originalUrl: fixture.originalUrl,
      headers: fixture.headers,
    }),
    redirect: resolveEmbedProxyFallbackRedirect({
      method: fixture.method,
      path: fixture.path,
      originalUrl: fixture.originalUrl,
      headers: fixture.headers,
    }),
  }
  assert.deepEqual(ts, py.cases[index], `fixture #${index} 不一致：${fixture.path}`)
})

console.log(`embed 规则跨端契约通过：${cases.length} 个 fixture 与 ${Object.keys(STATIC_MIME).length} 项 MIME 一致。`)
