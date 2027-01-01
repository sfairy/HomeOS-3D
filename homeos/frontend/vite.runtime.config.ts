/** 3D Studio 运行时模块构建。 */
import fs from 'node:fs'
import path from 'node:path'
import { transform as minifyCss } from 'lightningcss'
import { defineConfig, type Plugin } from 'vite'
import { createChunkNameAllocator, quietLogger } from '../../ops/build/vite/build.ts'
import { THREE_VENDOR, frontendRoot, isRuntimeExternal, runtimeExternalId, studioRoot } from './vite-studio.ts'
import { writeResourceVersion } from '../../ops/build/vite/resource-version.ts'

const runtimeSrc = path.join(studioRoot, 'runtime')
// 产物落在工作区根 dist/（源码树不留），由 ops/build/build.py / Dockerfile 统一打包。
const finalOutDir = path.resolve(frontendRoot, '../../dist/homeos/frontend/modules/runtime')
// 非 watch 先写旁路再原子替换，避免 emptyOutDir 窗口内 404。
const isWatchBuild = process.argv.includes('--watch')
const outDir = isWatchBuild ? finalOutDir : `${finalOutDir}.building`

/** Runtime 公开入口：只有被 runtime 构建**外部**消费者按 URL 引用的模块才需要独立 URL。 */
const RUNTIME_PUBLIC_ENTRIES = {
  'core/stage': 'core/stage/index.ts',
  'core/runtime': 'core/runtime.ts',
  'editor/configuration-floor': 'editor/configuration-floor.ts',
  'config-ui/config-editor': 'config/config-editor.ts',
  'security/security-editor': 'security/security-editor.ts',
} as const

function discoverRuntimeEntries(): Record<string, string> {
  const entries: Record<string, string> = {}
  for (const [key, source] of Object.entries(RUNTIME_PUBLIC_ENTRIES)) {
    const tsPath = path.join(runtimeSrc, source)
    if (fs.existsSync(tsPath)) entries[key] = tsPath
    else console.warn(`[runtime-entry] 声明的入口不存在：${key}`)
  }
  return entries
}

function walkCss(dir: string): string[] {
  const out: string[] = []
  if (!fs.existsSync(dir)) return out
  const stack = [dir]
  while (stack.length) {
    const current = stack.pop()!
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile() && entry.name.endsWith('.css')) out.push(full)
    }
  }
  return out
}

const CSS_IMPORT_PATTERN = /^[ \t]*@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?\s*;[ \t]*\r?\n?/gm

/** 直接由浏览器请求的运行时 CSS 根文件；其余 CSS 只作为它们的本地 @import 被内联。 */
const RUNTIME_PUBLIC_CSS = new Set(['core/runtime.css', 'core/stage.css', 'presence/presence-editor.css'])

/** 原地展开相对 @import；绝对路径（/static/** 等）提到文件头保留引用；其它公开根文件保留原 @import，避免重复内联。 */
function flattenRuntimeCss(
  file: string,
  seen = new Set<string>(),
  preserve = new Set<string>(),
): { imports: string[]; body: string } {
  if (seen.has(file)) return { imports: [], body: '' }
  seen.add(file)
  const imports: string[] = []
  const body = fs.readFileSync(file, 'utf8').replace(CSS_IMPORT_PATTERN, (statement: string, target: string) => {
    if (target.startsWith('/') || /^[a-z]+:/i.test(target)) {
      imports.push(statement.trim())
      return ''
    }
    const resolved = path.resolve(path.dirname(file), target)
    if (preserve.has(resolved)) {
      imports.push(statement.trim())
      return ''
    }
    const nested = flattenRuntimeCss(resolved, seen, preserve)
    imports.push(...nested.imports)
    return `${nested.body.trimEnd()}\n`
  })
  return { imports, body }
}

function bundleRuntimeCss(file: string, publicCssFiles: Set<string>): string {
  const { imports, body } = flattenRuntimeCss(file, new Set(), publicCssFiles)
  const uniqueImports = [...new Set(imports)]
  const bundled = uniqueImports.length ? `${uniqueImports.join('\n')}\n${body}` : body
  // 压缩必须在这里做——manifestPlugin 用 fs.writeFileSync 绕过了 Vite 的 minify，漏掉会让 stage.css 以源码形态下发；失败时保留原文 + warn，与 minify-dist-assets 同策略。
  try {
    const { code } = minifyCss({ filename: path.basename(file), code: Buffer.from(bundled), minify: true })
    // TransformResult.code 是 Uint8Array，直接 .toString('utf8') 会得到字节列表字符串
    return Buffer.from(code).toString('utf8')
  } catch (error) {
    console.warn(`[runtime-css] 保留原文 ${path.basename(file)}：${(error as Error).message}`)
    return bundled
  }
}

/** chunk 名带相对 studio 根的路径前缀，避免 runtime/editor/ 与 config-ui/ 同名产物冲突 */
function chunkBaseName(chunk: { name?: string; facadeModuleId?: string | null; moduleIds?: string[] }): string {
  const candidates = [chunk.facadeModuleId || '', ...(chunk.moduleIds || [])]
  for (const id of candidates) {
    if (!id || !id.startsWith(studioRoot)) continue
    const rel = path
      .relative(studioRoot, id)
      .replace(/\\/g, '/')
      .replace(/\.(ts|js|mjs)$/i, '')
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel
  }
  return (chunk.name || 'chunk').replace(/[\\/]/g, '-')
}

// 构建内唯一 chunk 名分配器，避免 shim 与实现各成 chunk 时出现同名。
const chunkNames = createChunkNameAllocator()

function uniqueChunkBaseName(chunk: { name?: string; facadeModuleId?: string | null; moduleIds?: string[] }): string {
  return chunkNames.unique(chunkBaseName(chunk))
}

/** 把旁路 `.building` 目录发布到线上路径。 */
function publishRuntimeDir(from: string, to: string): void {
  const swap = `${to}.prev`
  const rm = (p: string) => {
    try {
      fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    } catch {
      /* 删不掉 */
    }
  }
  rm(swap)
  if (fs.existsSync(to)) {
    try {
      fs.renameSync(to, swap)
    } catch {
      rm(to)
      if (fs.existsSync(to)) throw new Error(`无法发布 runtime：旧目录被占用 (${to})`)
    }
  }
  fs.renameSync(from, to)
  rm(swap)
}

/** 收集产物 + 生成 manifest.json（后端 get_resource 放行白名单）+ 压缩内嵌 CSS */
function manifestPlugin(): Plugin {
  return {
    name: 'homeos-runtime-manifest',
    async closeBundle() {
      const files: string[] = []
      const stack = [outDir]
      while (stack.length) {
        const dir = stack.pop()!
        if (!fs.existsSync(dir)) continue
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) {
            stack.push(full)
            continue
          }
          if (!entry.isFile() || entry.name === 'manifest.json') continue
          const ext = path.extname(entry.name)
          if (ext !== '.js' && ext !== '.css') continue
          files.push(path.relative(outDir, full).replace(/\\/g, '/'))
        }
      }
      // 只输出公开根 CSS：被它们本地 @import 的公共片段已内联进根文件，
      // 再单独写一份会在 runtime dist 里产生重复规则（stage.css 与 climate/nas/cover 等）。
      const runtimeCssFiles = walkCss(runtimeSrc)
      const publicCssFiles = new Set(
        runtimeCssFiles.filter((cssAbs) =>
          RUNTIME_PUBLIC_CSS.has(path.relative(runtimeSrc, cssAbs).replace(/\\/g, '/')),
        ),
      )
      for (const cssAbs of publicCssFiles) {
        const cssRel = path.relative(runtimeSrc, cssAbs).replace(/\\/g, '/')
        const to = path.join(outDir, cssRel)
        fs.mkdirSync(path.dirname(to), { recursive: true })
        fs.writeFileSync(to, bundleRuntimeCss(cssAbs, publicCssFiles), 'utf8')
        if (!files.includes(cssRel)) files.push(cssRel)
      }
      files.sort()
      // capability/mediaTypes 沿用线上旧清单（旁路构建时 outDir 是 .building）
      const previousManifest = path.join(finalOutDir, 'manifest.json')
      const manifestPath = path.join(outDir, 'manifest.json')
      let capability = ['editor', 'module.3d_interaction']
      let mediaTypes: Record<string, string> = {
        '.js': 'text/javascript',
        '.css': 'text/css',
      }
      for (const candidate of [previousManifest, manifestPath]) {
        if (!fs.existsSync(candidate)) continue
        try {
          const prev = JSON.parse(fs.readFileSync(candidate, 'utf8'))
          if (Array.isArray(prev.capability)) capability = prev.capability
          if (prev.mediaTypes && typeof prev.mediaTypes === 'object') mediaTypes = prev.mediaTypes
          break
        } catch {
          /* 默认值 */
        }
      }
      fs.writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            _comment: [
              'Generated by frontend/vite.runtime.config.ts — do not hand-edit files list.',
              'homeos/backend/api/modules/studio/routers/interaction3d.py get_resource reads this whitelist.',
            ],
            capability,
            mediaTypes,
            files,
          },
          null,
          2,
        ) + '\n',
        'utf8',
      )
      if (!isWatchBuild && outDir !== finalOutDir) {
        publishRuntimeDir(outDir, finalOutDir)
      }
      // 运行时模块同样是稳定 URL（`/api/v1/modules/interaction3d/core/stage.js` 等），构建/重建后立刻重算整棵前端产物的逐文件哈希，让 index.html、stage.css 的`@import` 查询串与后端 `versioned_runtime_url` 对齐到同一份内容哈希。
      const liveFrontendDir = path.resolve(finalOutDir, '../..')
      if (fs.existsSync(path.join(liveFrontendDir, 'index.html'))) {
        await writeResourceVersion({ outDir: liveFrontendDir, spaEntry: 'index.html' })
      }
    },
  }
}

const entries = discoverRuntimeEntries()

export default defineConfig({
  root: frontendRoot,
  // 运行时产物统一由 `/api/v1/modules/interaction3d/**` 下发。显式 base 让 Vite 的
  // CSS 预加载依赖（如懒加载 chunk 的 `device.css`）解析成
  // `/api/v1/modules/interaction3d/device.css`，而不是默认 base `/` 下的 `/device.css`。
  base: '/api/v1/modules/interaction3d/',
  // 独立子缓存：runtime build/watch 与主应用 dev server 同时跑时避免抢占。
  cacheDir: path.join(path.resolve(frontendRoot, '../..'), 'node_modules', '.vite', 'homeos-runtime'),
  customLogger: quietLogger(),
  publicDir: false,
  resolve: {
    alias: {
      three: THREE_VENDOR,
    },
  },
  build: {
    outDir,
    // watch 不清空；非 watch 清空 .building，线上 runtime 由 closeBundle 原子替换。
    emptyOutDir: !isWatchBuild,
    reportCompressedSize: false,
    sourcemap: false,
    minify: true,
    // 关掉 modulePreload：否则浏览器会把 /assets/*.js 打到主站根路径 404。
    modulePreload: false,
    // panel-renderer 530 KB 是按需下发的共享渲染器，已切 chunks 无需再拆。
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      input: entries,
      external: isRuntimeExternal,
      preserveEntrySignatures: 'strict',
      output: {
        format: 'es',
        entryFileNames: '[name].js',
        chunkFileNames: (chunk) => `chunks/${uniqueChunkBaseName(chunk)}-[hash].js`,
        assetFileNames: '[name][extname]',
        paths: (id) => (id === 'three' ? THREE_VENDOR : id),
      },
    },
  },
  plugins: [
    {
      name: 'homeos-runtime-external',
      buildStart() {
        // 每次构建重置，watch 重建不会沿用上轮名字占用。
        chunkNames.reset()
      },
      resolveId(id) {
        const externalId = runtimeExternalId(id)
        return externalId ? { id: externalId, external: true } : null
      },
    },
    manifestPlugin(),
  ],
})
