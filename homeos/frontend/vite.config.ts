/**
 * Vite 8 + Rolldown 构建配置文件
 */
import { defineConfig, createLogger, type Plugin, type UserConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import fs from 'node:fs'
import { resolve } from 'path'
import { fileURLToPath } from 'url'
import devServerPlugin from './vite-plugin-dev-server.ts'
import { ensureLockParent, pidAlive, withFileLock } from './vite-file-lock.ts'
import {
  SPA_ENTRY,
  assertSpaShellPresent,
  publishFrontendEntries,
  stripCssComments,
  walkFiles,
} from '../../ops/vite/build.ts'
import { updatePublicStaticManifest } from '../../ops/vite/public-static-manifest.ts'
import { writeResourceVersion } from '../../ops/vite/resource-version.ts'
import {
  CLASSIC_IIFE_OUTPUTS,
  THREE_VENDOR,
  isRuntimeExternal,
  runtimeUrlExternalPlugin,
  runtimeVendorAssetPlugin,
  vendorResolvePlugin,
  writeClassicIifeBundles,
} from './vite-studio.ts'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

/**
 * 线上产物目录（后端 / 8801 直接伺服）。
 * 构建先写到旁路 ``frontend.building.<pid>``，closeBundle 末尾再覆盖进线上目录，避免
 * watch-build 清空窗口里 ``index.html`` / ``modules/runtime`` 失踪（stage.html 500、
 * 动态 import 404）。旁路目录带 pid：watch-build 与手工 ``vite build`` 并发时互不
 * ``emptyOutDir``，否则会出现「经典 IIFE 还在、public CSS 已被另一进程清掉」的假缺失。
 */
const finalOutDir = resolve(__dirname, '../../dist/homeos/frontend')
const outDir = `${finalOutDir}.building.${process.pid}`

/** 清掉崩溃残留的旁路目录 / 发布锁（超过 30 分钟）；不动其他仍在跑的 pid 旁路。 */
function cleanStaleStagingDirs(): void {
  const parent = resolve(finalOutDir, '..')
  const liveName = finalOutDir.slice(parent.length + 1).replace(/\\/g, '/')
  const stagingPrefix = `${liveName}.building`
  const maxAgeMs = 30 * 60 * 1000
  const now = Date.now()
  if (!fs.existsSync(parent)) return
  for (const name of fs.readdirSync(parent)) {
    const isStaging = name === stagingPrefix || name.startsWith(`${stagingPrefix}.`)
    const isLock = name === `${liveName}.publish.lock` || name === `${liveName}.build.lock`
    if (!isStaging && !isLock) continue
    if (name === `${stagingPrefix}.${process.pid}`) continue
    const full = resolve(parent, name)
    try {
      const age = now - fs.statSync(full).mtimeMs
      if (age < maxAgeMs) continue
      fs.rmSync(full, { recursive: true, force: true })
    } catch {
      /* 仍被占用则跳过 */
    }
  }
}

/**
 * 整次主应用构建互斥（watch-build 与手工 ``vite build`` 不能重叠）。
 * 旁路目录虽已按 pid 隔离，Rolldown 多环境 / 工具链仍可能踩到同一 live 树；
 * 重叠时最常见症状就是 closeBundle 里只剩经典 IIFE、public CSS 全丢。
 */
const buildLockPath = `${finalOutDir}.build.lock`

/**
 * 跨进程发布锁：覆盖进线上 ``frontend/`` + ``pruneStale`` 必须互斥，否则会出现
 * EEXIST / 「A 的 prune 删掉 B 刚拷进去的 CSS」。
 */
const publishLockPath = `${finalOutDir}.publish.lock`

/**
 * 把旁路 ``frontend.building.<pid>`` 发布进线上 ``frontend/``，且**不删掉线上根目录**。
 *
 * 不能先 rename 掉线上根目录再换入：空窗期 ``/static`` mount 找不到目录，请求会落到 SPA
 * 外壳（text/html），浏览器对 ``shared-*.js`` 报 Strict MIME。做法是先覆盖拷贝
 * （``index.html`` 最后），再修剪旧 hash 文件，全程根路径常在。
 */
async function publishStagingToLive(): Promise<void> {
  if (!fs.existsSync(outDir)) return
  await withFileLock(publishLockPath, async () => {
    fs.mkdirSync(finalOutDir, { recursive: true })
    // 发布时排除两类目录：
    //   - ``modules``：运行期模块由 vite.runtime.config.ts 独立写入，不归本构建管；
    //   - ``.vite``：``manifest: true`` 会让 Vite 产出 ``outDir/.vite/manifest.json``，
    //     线上无任何消费方（后端白名单读 ``public-static.json`` 与 runtime ``manifest.json``），
    //     属构建缓存，不应进 dist。
    const entries = fs.readdirSync(outDir).filter((name) => name !== 'modules' && name !== '.vite')
    // 先资源后外壳：避免新 index 已上线却仍缺新 hash chunk。
    const ordered = [
      ...entries.filter((name) => name !== 'index.html'),
      ...entries.filter((name) => name === 'index.html'),
    ]
    // sidecar（`.br` / `.gz`）是构建收尾才生成的，旁路里永远没有；拷贝 + 修剪时复用线上
    // 「内容未变」的那份，细节见 ops/vite/build.ts 的 publish 段。
    publishFrontendEntries({ staging: outDir, live: finalOutDir, ordered })
    const publishedTop = new Set(ordered)
    for (const dirent of fs.readdirSync(finalOutDir, { withFileTypes: true })) {
      if (dirent.name === 'modules' || publishedTop.has(dirent.name)) continue
      fs.rmSync(resolve(finalOutDir, dirent.name), { recursive: true, force: true })
    }
    // 资源版本必须在线产物上计算：旁路目录不含 `modules/runtime`（独立构建），
    // 在旁路里算出的映射会漏掉 3D 运行时入口，主应用单重建还会覆盖掉它们的版本。
    await writeResourceVersion({ outDir: finalOutDir, spaEntry: SPA_ENTRY })
    fs.rmSync(outDir, { recursive: true, force: true })
  })
}

/** Vite 已在 renderStart 拷过 public；收尾前再镜像一次，抵消并发/半残旁路。 */
function mirrorPublicDirIntoStaging(): void {
  const publicDir = resolve(__dirname, 'public')
  if (!fs.existsSync(publicDir)) return
  fs.cpSync(publicDir, outDir, { recursive: true, force: true })
}

/**
 * 剥掉 CSS 注释（保留字符串里的内容与 `/*!` 许可声明），实现见
 * `ops/vite/build.ts`：纯文本变换、无配置耦合，而本文件已经很大。
 */
function stripStagingCssComments(): void {
  for (const file of walkFiles(resolve(outDir, 'static'))) {
    if (!file.endsWith('.css')) continue
    const original = fs.readFileSync(file, 'utf8')
    const stripped = stripCssComments(original)
    if (stripped !== original) fs.writeFileSync(file, stripped)
  }
}

const isProduction = process.env.NODE_ENV === 'production'

// 外置运行时库目录：内容随构建产物一起发布，且被构建产物以根绝对 URL 引用。
// 新增外置库（并在 vite-studio.ts 里产出绝对 URL）时把目录加进这里。
const ANONYMOUS_VENDOR_DIRS = ['static/vendor/three'] as const
/** 开发代理目标：127.0.0.1 避免 Windows 下 localhost → IPv6 导致 ECONNREFUSED */
const backendDevTarget = 'http://127.0.0.1:8801'

/**
 * 开发代理/WebSocket 断连时的可忽略错误码（重连、刷新、后端重启均属正常）。
 *
 * ``EPIPE`` 与上面几个同源，只是触发点更靠后：对端先关（浏览器刷新页面、或 uvicorn
 * ``--reload`` 重启后端），而代理手里还有一帧没写完，写就抛 ``write EPIPE``（栈顶是
 * ``Socket.ondata`` → ``Writable.write``）。它不代表代码有问题——紧随其后就是
 * ``ECONNRESET`` 与重连成功，所以和 ECONNRESET 归一类，不打完整栈。
 */
const BENIGN_PROXY_ERROR_CODES = new Set(['ECONNABORTED', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE'])

function isBenignProxyError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code
  return !!code && BENIGN_PROXY_ERROR_CODES.has(code)
}

const BACKEND_UNAVAILABLE_HINT = '后端暂未就绪，请先运行 bun run dev:backend，稍后刷新'

/** 后端未就绪时返回 503 JSON，避免浏览器看到含糊的 500 Internal Server Error */
function respondBackendUnavailable(res: unknown): void {
  const r = res as {
    headersSent?: boolean
    writeHead?: (code: number, headers: Record<string, string>) => void
    end?: (body: string) => void
  } | null
  if (!r || r.headersSent || typeof r.writeHead !== 'function' || typeof r.end !== 'function') return
  try {
    r.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' })
    r.end(
      JSON.stringify({
        statusCode: 503,
        message: BACKEND_UNAVAILABLE_HINT,
      }),
    )
  } catch {
    /* 响应可能已关闭 */
  }
}

/** 良性代理失败节流日志，避免启动竞态时刷屏 */
let lastBenignProxyLogAt = 0
function logBenignProxyOnce(err: unknown): void {
  const code = (err as NodeJS.ErrnoException | undefined)?.code
  // EPIPE 说明对端是「先关掉」的一方（页面刷新 / 后端重启），后端本身可能活得好好的，
  // 打「请先运行 bun run dev:backend」只会把人往错方向带，干脆静默。
  if (code === 'EPIPE') return
  const now = Date.now()
  if (now - lastBenignProxyLogAt < 15_000) return
  lastBenignProxyLogAt = now
  console.warn(`[vite] ${BACKEND_UNAVAILABLE_HINT}${code ? `（${code}）` : ''}`)
}

/** HTTP/WS 代理共享：抑制良性断连日志，并对 HTTP 返回可读的 503 */
const proxyErrorHandling = {
  configure: (proxy: any) => {
    proxy.on('error', (err: any, _req: unknown, res: unknown) => {
      if (isBenignProxyError(err)) {
        logBenignProxyOnce(err)
        respondBackendUnavailable(res)
        return
      }
      console.warn('[vite proxy error]', err?.message || err)
      respondBackendUnavailable(res)
    })
    proxy.on('proxyReqWs', (_proxyReq: unknown, _req: unknown, socket: NodeJS.EventEmitter) => {
      socket.on('error', (err: NodeJS.ErrnoException) => {
        if (isBenignProxyError(err)) return
        console.warn('[vite ws proxy socket error]', err?.message || err)
      })
    })
  },
}

const sharedRoot = resolve(__dirname, '../../packages/shared')

/** Rolldown entriesAware 会拼出 app-merge~A~B~C 超长名，统一收成 shared */
function sanitizeChunkBaseName(name?: string): string {
  if (!name) return 'chunk'
  const base = name.replace(/\.[^.]+$/, '')
  if (base.includes('~') || base.startsWith('app-merge') || base.startsWith('shared~')) {
    return 'shared'
  }
  return base
}

const baseLogger = createLogger()
const customLogger = {
  ...baseLogger,
  warn(msg: string, options?: Parameters<typeof baseLogger.warn>[1]) {
    if (String(msg).includes('PLUGIN_TIMINGS')) return
    baseLogger.warn(msg, options)
  },
  info(msg: string, options?: Parameters<typeof baseLogger.info>[1]) {
    if (String(msg).includes('PLUGIN_TIMINGS')) return
    baseLogger.info(msg, options)
  },
  error(msg: string, options?: Parameters<typeof baseLogger.error>[1]) {
    const text = String(msg)
    const err = (options as { error?: unknown } | undefined)?.error
    // 配置变更触发重启时，进行中的 transform/HTML 请求会抛此错，随后会打印 server restarted
    if (text.includes('Request is outdated') || text.includes('The server is being restarted or closed')) {
      return
    }
    const benignHttpProxy =
      text.includes('http proxy error') &&
      (isBenignProxyError(err) || /ECONNREFUSED|ECONNRESET|ECONNABORTED/.test(text))
    const benignWsProxy =
      (text.includes('ws proxy error') || text.includes('ws proxy socket error')) && isBenignProxyError(err)
    if (benignHttpProxy || benignWsProxy) {
      if (benignHttpProxy) logBenignProxyOnce(err ?? text)
      return
    }
    baseLogger.error(msg, options)
  },
}

/**
 * 构建收尾（必须在同一 ``closeBundle`` 内严格串行）：
 *   1. 经典 IIFE → `/static/**.js`
 *   2. 按产物实存生成匿名白名单 `public-static.json`
 *   3. 旁路目录覆盖发布到线上 `dist/homeos/frontend`
 *
 * 拆成多个插件时，Rolldown/Vite 可能并行跑各自的 closeBundle；再叠加 watch-build
 * 与手工构建共用固定旁路名时的 emptyOutDir，就会出现「只缺 appearance / auth/scene
 * CSS」这种假阴性（IIFE 被本进程重写，public 拷贝被另一进程清掉）。
 */
function isClientBuildEnvironment(pluginCtx: { environment?: { name?: string } }): boolean {
  // Vite 8 多环境：worker 子构建也会跑 apply:'build' 的插件。收尾 / 锁只跟 client。
  const name = pluginCtx.environment?.name
  return !name || name === 'client'
}

function releaseBuildLock(fd: number | null): null {
  if (fd === null) return null
  try {
    fs.closeSync(fd)
  } catch {
    /* ignore */
  }
  try {
    fs.unlinkSync(buildLockPath)
  } catch {
    /* ignore */
  }
  return null
}

/** 同步拿锁：Rolldown 若未 await 异步 buildStart，异步锁会失效。 */
function acquireBuildLockSync(): number {
  const deadline = Date.now() + 180_000
  ensureLockParent(buildLockPath)
  while (true) {
    try {
      const fd = fs.openSync(buildLockPath, 'wx')
      try {
        fs.writeSync(fd, `${process.pid}\n`)
      } catch {
        /* 锁文件有 fd 即可 */
      }
      return fd
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      try {
        const holder = Number(fs.readFileSync(buildLockPath, 'utf8').trim())
        if (!pidAlive(holder)) fs.unlinkSync(buildLockPath)
      } catch {
        /* 读/删失败则继续等 */
      }
      if (Date.now() > deadline) {
        throw new Error(`等待构建锁超时：${buildLockPath}（删掉残留锁后重试）`)
      }
      try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
      } catch {
        // SharedArrayBuffer/Atomics 不可用时退化为空转片刻
        const end = Date.now() + 50
        while (Date.now() < end) {
          /* spin */
        }
      }
    }
  }
}

/**
 * 裁掉「入口运行时按需加载」的 CSS 阻塞链接。
 *
 * 背景：vite 8.4.1 的 `getCssFilesForChunk` 会沿 chunk.imports **递归**收集 CSS，
 * 而 8.4.1 起 CSS 也算静态边。结果是：懒加载路由的样式表（本仓库 12 个 / 255KB）
 * 被写成 render-blocking 的 `<link rel=stylesheet>`，同时它们又已经出现在入口的
 * `__vite__mapDeps` 里（运行时按需插入）。同一份资源被计了两次：
 * 首屏白等 255KB，而真正需要它的时候还得再查一次缓存。
 *
 * 判据：入口代码里只出现在 `__vite__mapDeps` 数组中的 CSS —— 那说明它由
 * `__vitePreload` 在运行时按需插入，不该在首屏阻塞。
 */
function pruneRuntimeOnlyCss(indexHtmlPath: string): void {
  if (!fs.existsSync(indexHtmlPath)) return
  const html = fs.readFileSync(indexHtmlPath, 'utf8')
  const entrySrc = /<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html)?.[1]
  if (!entrySrc) return
  const entryPath = resolve(outDir, entrySrc.replace(/^\//, ''))
  if (!fs.existsSync(entryPath)) return
  const entryCode = fs.readFileSync(entryPath, 'utf8')
  // `__vite__mapDeps` 的依赖表是入口里那段 `mapping` 数组；取出其中所有 .css。
  const runtimeCss = new Set<string>()
  for (const match of entryCode.matchAll(/"(static\/assets\/[^"]+\.css)"/g))
    runtimeCss.add(match[1].split('/').pop() as string)
  if (!runtimeCss.size) return
  let removed = 0
  const pruned = html.replace(/<link[^>]+rel="stylesheet"[^>]*>/g, (tag) => {
    const href = /href="([^"]+)"/.exec(tag)?.[1]
    if (!href || !/^\/static\/assets\/[^"]+\.css$/.test(href)) return tag
    const basename = href.slice(href.lastIndexOf('/') + 1)
    if (!runtimeCss.has(basename)) return tag
    removed += 1
    return ''
  })
  if (removed > 0) fs.writeFileSync(indexHtmlPath, pruned, 'utf8')
  console.log(`[prune-css] 去掉 ${removed} 条运行时按需加载的 CSS 阻塞链接（mapDeps 里共 ${runtimeCss.size} 个）`)
}

/**
 * 把 `index.html` 的 `modulepreload` 裁到「入口 chunk 真正静态 import 的那些」。
 *
 * vite 8.4.0 给 `resolveDependencies` 的是入口的**直接**静态依赖；8.4.1 起是**传递闭包**，
 * 于是入口的 12 条 import 被展开成 48 条 preload，懒加载路由的 chunk 被拉进首屏。
 * 这里按入口文件里真实写着的 `from"./x.js"` 过滤，口径与 8.4.0 一致。
 *
 * 传递依赖不抢跑也不会慢：浏览器解析入口后会立刻按 import 图并行发起。
 */
function pruneOverPreloadedChunks(indexHtmlPath: string): void {
  if (!fs.existsSync(indexHtmlPath)) return
  const html = fs.readFileSync(indexHtmlPath, 'utf8')
  const preloadRe = /<link[^>]+rel="modulepreload"[^>]*>/g
  if (!(html.match(preloadRe) || []).length) return
  const entrySrc = /<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html)?.[1]
  if (!entrySrc) return
  const entryPath = resolve(outDir, entrySrc.replace(/^\//, ''))
  if (!fs.existsSync(entryPath)) return
  const entryCode = fs.readFileSync(entryPath, 'utf8')
  const directImports = new Set<string>()
  for (const match of entryCode.matchAll(/from\s*["']\.\/([^"']+\.js)["']/g)) directImports.add(match[1])
  if (!directImports.size) return
  let removed = 0
  const pruned = html.replace(preloadRe, (tag) => {
    const href = /href="([^"]+)"/.exec(tag)?.[1]
    if (!href) return tag
    if (directImports.has(href.slice(href.lastIndexOf('/') + 1))) return tag
    removed += 1
    return ''
  })
  if (removed > 0) fs.writeFileSync(indexHtmlPath, pruned, 'utf8')
  console.log(`[prune-preload] 去掉 ${removed} 条非直接依赖的 modulepreload（入口直接依赖 ${directImports.size} 个）`)
}

function finalizeBuildPlugin(): Plugin {
  let buildLockFd: number | null = null
  let finalized = false
  let wroteBundle = false

  async function tryFinalize(): Promise<void> {
    if (finalized) return
    const indexPath = resolve(outDir, SPA_ENTRY)
    if (!fs.existsSync(indexPath)) return
    finalized = true
    mirrorPublicDirIntoStaging()
    stripStagingCssComments()
    // vite 8.4.1 起 CSS 也算 chunk 的静态边，懒加载路由的样式表会被提成 render-blocking
    // 的 `<link rel=stylesheet>`（同时又已在入口 __vite__mapDeps 里）。
    // vite 8.4.1 起 modulepreload 是传递闭包、CSS 也算静态边：两处都要裁回 8.4.0 的口径。
    pruneOverPreloadedChunks(resolve(outDir, SPA_ENTRY))
    pruneRuntimeOnlyCss(resolve(outDir, SPA_ENTRY))
    await writeClassicIifeBundles(outDir)
    updatePublicStaticManifest({
      outDir,
      spaEntry: SPA_ENTRY,
      seedPath: resolve(__dirname, 'public-static.seed.json'),
      classicIifeOutputs: CLASSIC_IIFE_OUTPUTS,
      anonymousVendorDirs: ANONYMOUS_VENDOR_DIRS,
    })
    // 资源版本在发布到线上目录后统一计算（见 `publishStagingToLive`）：
    // 需同时覆盖主应用与已存在的 `modules/runtime`，且 `public-static.json` 已在白名单之后定稿。
    await publishStagingToLive()
  }

  return {
    name: 'homeos-finalize-build',
    apply: 'build',
    buildStart() {
      if (!isClientBuildEnvironment(this)) return
      cleanStaleStagingDirs()
      finalized = false
      wroteBundle = false
      buildLockFd = acquireBuildLockSync()
    },
    buildEnd(error) {
      // 未产出时可能不会走 writeBundle；失败路径释放锁。
      if (error && isClientBuildEnvironment(this) && !finalized) {
        buildLockFd = releaseBuildLock(buildLockFd)
      }
    },
    // index.html 可能在 writeBundle 之后才由 html 插件落盘，故两处都试。
    async writeBundle() {
      if (!isClientBuildEnvironment(this)) return
      wroteBundle = true
      try {
        await tryFinalize()
      } finally {
        if (finalized) buildLockFd = releaseBuildLock(buildLockFd)
      }
    },
    async closeBundle() {
      if (!isClientBuildEnvironment(this)) return
      try {
        await tryFinalize()
        // 只在写盘真的发生过时才断言产物完整性：没走 writeBundle = 构建中途失败，
        // 此时再抛「SPA 入口缺失」会盖住真正的错误（见 wroteBundle 的说明）。
        if (!finalized && wroteBundle) {
          const assetsDir = resolve(outDir, 'static', 'assets')
          const hasAssets = fs.existsSync(assetsDir) && fs.readdirSync(assetsDir).length > 0
          // 有产物却没有外壳 = 产物不完整（真·空构建不在这里报错）；报错内容由共用助手
          // 统一给出 outDir 实际清单 —— 缺外壳时第一个要回答的就是「目录里到底有没有东西」。
          if (hasAssets) {
            assertSpaShellPresent(outDir, '产物不完整；请重跑 bun run build:app。')
          }
        }
      } finally {
        buildLockFd = releaseBuildLock(buildLockFd)
      }
    },
  }
}

export default defineConfig(async ({ mode }): Promise<UserConfig> => {
  const analyzeBundle = process.env.ANALYZE === '1' || mode === 'analyze'
  const plugins: UserConfig['plugins'] = [
    devServerPlugin(),
    // 3D Studio 外置契约：three → /static/vendor 绝对 URL；/api/** 运行时资源原样保留。
    vendorResolvePlugin(),
    runtimeUrlExternalPlugin(),
    runtimeVendorAssetPlugin(),
    // `includeAbsolute: false` 是必须的，不是洁癖。
    //
    // `@vitejs/plugin-vue` 默认把模板里的**根绝对 URL** 也当成资源引用
    // （dev 下 `includeAbsolute: !!config.base`，base 恒为 `/` → true；build 下无条件 true），
    // 于是 `<img src="/static/assets/icons/*.svg">` 被编译成
    // `import _imports_0 from "/static/assets/icons/*.svg?import"`。
    // build 里它最终还能落回 URL 字符串，但 dev 下这条 import 是一个**真实的模块请求**：
    // 它先被 `devServerPlugin` 的 `/static/**` 中间件按磁盘文件直读（`image/svg+xml`），
    // 浏览器随即报 `Failed to load module script: Expected a JavaScript-or-Wasm module
    // script but the server responded with a MIME type of "image/svg+xml"`。
    // 这些路径本来就该原样保留（public 下的稳定 URL），不参与模块图。
    // `compilerOptions.isCustomElement`：`<hb-choice>` 是**运行期注册的自定义元素**
    // （`shared/picker/choice-control.ts` 的 `defineChoiceControl()`），不是 Vue 组件。
    // 少了这条，模板标签不在 HTML 原生标签表里，编译器会把它当成待解析组件，生成
    // `resolveComponent("hb-choice")` —— 控制台每次渲染都报
    // 「Failed to resolve component: hb-choice」，元素本身仍能渲染，但警告会把真正的
    // 页面错误淹掉。只放行这一个标签：`hb-` 前缀若整体放行，将来真有名为 `hb-*` 的
    // Vue 组件会被静默降级成原生元素。
    vue({
      template: {
        transformAssetUrls: { includeAbsolute: false },
        compilerOptions: { isCustomElement: (tag: string) => tag === 'hb-choice' },
      },
    }),
    tailwindcss(),
  ]
  if (analyzeBundle) {
    const { visualizer } = await import('rollup-plugin-visualizer')
    plugins.push(visualizer({ filename: resolve(outDir, 'bundle-stats.html'), gzipSize: true, open: false }))
  }
  // 最后：IIFE → 匿名白名单 → 发布到线上 dist（同一 closeBundle 内串行）。
  plugins.push(finalizeBuildPlugin())

  return {
    // 显式固定 root。Vite 的 root 默认取 cwd（不是配置文件所在目录），而 `ops/dev.mjs`
    // 是以 cwd=<repo>/homeos 拉起本配置的，于是站点根会变成 `homeos/` → `/`（index.html 在
    // `frontend/` 下）与 `/src/**` 全部 404，横幅与 README 印的 8805 根地址打不开。
    // 构建路径（`bun run --cwd frontend build`）的 cwd 本就是本目录，故这里是等值固定。
    // 授权商店在 homeos-store/frontend/vite.config.ts 里同样显式指定了 root。
    root: __dirname,
    // 预打包缓存落在工作区根，避免默认 node_modules/.vite 在 frontend 下再长出 node_modules。
    cacheDir: resolve(__dirname, '../../node_modules/.vite/homeos-dashboard'),
    /**
     * 预打包清单：`echarts/*` 的子入口**只出现在运行期动态 import 里**
     * （`app/widget-registry.ts` → `features/energy/climate/HomeClimateChartWidget.vue` →
     * `features/energy/climate/home-climate-chart/use-home-climate-chart.ts` →
     * `import('@/kernel/chart')`），启动期的依赖扫描发现不了它们。
     *
     * 不显式列出的后果：首页仪表盘第一次真正要画图表时才「发现」这 4 个依赖，Vite 当场重新
     * 预打包并重启服务。这一两秒窗口里该动态 import 报
     * `Failed to fetch dynamically imported module`、在途的 `/api/v1/**` 全变
     * `TypeError: Failed to fetch`，而这两类错误恰好命中前端的自愈重载
     * （`public/static/boot-guard.js` 与 `shared/utils/core/lazy-component.ts`）→ 每次刷新后的
     * 页面都能正常渲染、接着又失败 → **整页刷新被反复触发（实测 1.3s 一次，持续数分钟）**。
     *
     * 列进来之后它们在服务启动时就打包好，`_metadata.json` 里也不再出现「运行期新增依赖」。
     */
    optimizeDeps: {
      include: ['echarts/core', 'echarts/charts', 'echarts/components', 'echarts/renderers'],
    },
    customLogger,
    plugins,
    resolve: {
      extensions: ['.mjs', '.ts', '.tsx', '.mts', '.js', '.jsx', '.json'],
      alias: [
        { find: 'vue', replacement: 'vue/dist/vue.esm-bundler.js' },
        { find: '@', replacement: resolve(__dirname, 'src') },
        // 必须「精确匹配」：字符串 find 在 Vite 里是**前缀匹配**（`find` 或 `find + '/'` 都算命中），
        // 写成 `'@homeos/shared': <abs>/src/index.ts` 会把 `@homeos/shared/components/*.vue`、
        // `.../scene/*`、`.../utils/*` 这些子路径也吞掉，改写成 `<abs>/src/index.ts/components/...`
        // 后静默解析失败（症状是 store/主应用的 HTML 产物整份不落盘、只在 closeBundle 报「SPA 入口缺失」）。
        // 子路径一律交给共享包自己的 `exports` 映射；两条路径都指向源码，不依赖共享包先 build。
        { find: /^@homeos\/shared$/, replacement: resolve(sharedRoot, 'src/index.ts') },
        // 3D Studio 源码别名。
        { find: '@runtime', replacement: resolve(__dirname, 'src/studio/runtime') },
        // 只把 `controls.css` 这一条 `@import` 指到磁盘，**不要**通配整个 `/static/**`。
        //
        // 起因：`controls.css` 实体在 `public/` 里（`bridge.css` 以 URL 逐字伺服时按
        // `/static/...` 引用它）。dev 下 `runtime.css` / `stage.css` 的
        // `@import "/static/modules/interaction3d/controls.css"` 走的是**模块解析器**，
        // 会被当成「相对 root 的 /static/...」→ `frontend/static/...` 不存在，`@tailwindcss/vite`
        // 在 transform 阶段 resolve @import 时直接抛
        // `Can't resolve '/static/modules/interaction3d/controls.css'`，令 import 这两个 CSS 的
        // dev 页面整片样式 500。
        //
        // 为什么不能写成 `/^\/static\/(?!vendor\/)/` 通配：Vue 模板里的
        // `<img src="/static/assets/icons/*.svg">` 会被编译成一条真实的模块 import，通配别名会把它
        // 解析到 `public/` 里的磁盘文件，于是 dep scan 把它改写成
        // `/public/static/assets/icons/*.svg?import`（Vite 对「从 public 目录 import」的告警 + 多一跳），
        // 而它本来只该原样保留 `/static/...` 这个 URL。`/static/vendor/**` 同理属于外置契约
        // （three 以根绝对 URL 加载，见 vite-studio.ts），任何通配都会把它拉进 bundle。
        //
        // 字符串 find 在 Vite 里是「`find` 或 `find + '/'`」前缀匹配，路径本身足够独特，不会误伤。
        {
          find: '/static/modules/interaction3d/controls.css',
          replacement: resolve(__dirname, 'public/static/modules/interaction3d/controls.css'),
        },
        { find: 'three', replacement: THREE_VENDOR },
      ],
      dedupe: ['@homeos/shared'],
    },
    server: {
      fs: {
        allow: [sharedRoot, resolve(__dirname, '..')],
      },
      host: true,
      // 必须与 ops/dev.mjs 的 VITE_3D_PORT / README 的 HMR 地址一致：dev.mjs 不传 --port，
      // 完全以这里为准，而它的端口预检与启动横幅印的是 8805（授权商店为 8806）。
      port: 8805,
      strictPort: true,
      warmup: {
        // 只预热「启动期会被动态挂载」的懒加载微件，别写成 `./src/**/*.vue`
        // （会把整套设置页 / 3D Studio 都拉进首屏转换，dev 冷启动反而更慢）。
        //
        // 路径必须与 `src/app/widget-registry.ts` 的 lazyComponent 一一对应：
        // 该文件历史上在 `components/widgets/` 下，重构后拆到 features/ 与 domain/，
        // 目录搬走后这里没跟着改，Vite 启动即报
        // `Pre-transform error: Failed to load url /src/components/widgets/widget-registry.ts`。
        clientFiles: [
          './src/app/widget-registry.ts',
          './src/features/notifications/widgets/ClockWidget.vue',
          './src/features/weather/HubPanel.vue',
          './src/domain/widget/QuickActionsCard.vue',
          './src/features/media/MiniWidget.vue',
          './src/features/energy/climate/HomeClimateChartWidget.vue',
          './src/features/security/widgets/PanelWidget.vue',
        ],
      },
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        Pragma: 'no-cache',
        Expires: '0',
      },
      hmr: {
        clientPort: 8805,
        timeout: 60_000,
      },
      watch: {
        usePolling: process.platform === 'win32',
        interval: 800,
      },
      proxy: {
        '/health': { target: backendDevTarget, changeOrigin: true, ...proxyErrorHandling },
        // 内嵌反代既走 HTTP（资源/登录）又走 WS（实时通道），须开启 ws；置于 /api 之前以优先匹配
        '/api/v1/embed-proxy': {
          target: backendDevTarget,
          changeOrigin: true,
          ws: true,
          ...proxyErrorHandling,
        },
        // 3D 运行时实时通道（/api/v1/ws/runtime）须开启 ws，否则升级请求会被代理直接关闭
        // （前端表现为 "WebSocket is closed before the connection is established"）。
        // 与 /api/v1/embed-proxy 同理：置于 /api 之前以优先匹配。
        // 但绝不能开 changeOrigin：websocket_origin_allowed() 同样按 Origin↔Host 判定同源，
        // 改写 Host 会让后端看到 127.0.0.1:8801 而浏览器 Origin 是 http://localhost:8805，
        // 握手在 accept 之前就被 4403「页面来源未获允许」拒绝，前端只能无限重连。
        '/api/v1/ws': {
          target: backendDevTarget,
          ws: true,
          ...proxyErrorHandling,
        },
        // 故意不开 changeOrigin：同源写入守卫（backend/src/platform/security/request_origin.py）在未配置
        // APP_BASE_URL 时以 Origin↔Host 比较判定同源。改写 Host 会让浏览器 Origin
        // （http://localhost:8805）与后端看到的 Host（http://127.0.0.1:8801）不一致，
        // 导致所有受守卫的写请求（如 interaction3d 渲染缓存 PUT）被 403。
        // 保留浏览器原 Host 后两侧一致，守卫按设计放行。
        '/api': { target: backendDevTarget, ...proxyErrorHandling },
        '/backgrounds': { target: backendDevTarget, changeOrigin: true, ...proxyErrorHandling },
        '/icons': { target: backendDevTarget, changeOrigin: true, ...proxyErrorHandling },
        '/engine.io': {
          target: backendDevTarget,
          changeOrigin: true,
          ws: true,
          ...proxyErrorHandling,
        },
        '/socket.io': {
          // 同样不能开 changeOrigin：socket.io 的握手来源判定（backend/src/realtime/gateway.py
          // 的 ``_is_origin_allowed``）在 CORS 白名单之后按 Origin↔Host 兜底判同源。
          // 浏览器 Origin 是 http://localhost:8805，改写 Host 后后端看到 127.0.0.1:8801，
          // 握手直接被 engineio 回 400「Not an accepted origin」；前端表现为
          // polling POST 连发 400 + WebSocket upgrade 全部失败（控制台只报
          // "WebSocket connection to 'ws://localhost:8805/socket.io/...' failed"）。
          target: backendDevTarget,
          ws: true,
          ...proxyErrorHandling,
        },
      },
    },
    worker: {
      format: 'es',
      rollupOptions: {
        // Worker 子构建是独立的 rollup 调用，不继承主构建的 external，必须再声明一次。
        external: isRuntimeExternal,
        output: {
          entryFileNames: 'static/assets/[name]-[hash].js',
          chunkFileNames: 'static/assets/[name]-[hash].js',
        },
      },
    },
    build: {
      outDir,
      // 只清空旁路 ``frontend.building``；线上 ``frontend/`` 在 closeBundle 原子替换前保持可伺服。
      emptyOutDir: true,
      /**
       * 哈希产物落在 ``static/assets/``（与商店同构）：
       *   - ``static/`` 是后端的挂载根（``/static``），``assets/`` 是它下面的产物层；
       *   - 旧布局把 chunk 放在根级 ``assets/``、另挂一个 ``/assets``，与商店不一致，
       *     后端还多一份挂载点与 dev 兜底要维护；
       *   - 不分子目录：js / css 同层，与商店 ``assets/<name>-<hash>`` 一致；
       *   - ``static/assets/icons`` / ``static/assets/manifest`` 是 public 里的随包素材，
       *     与本层共存在同一父目录但互不覆盖（chunk 名字带内容哈希）。
       * 注意 ``assetsDir`` 只对未显式给出 ``assetFileNames`` 的产物生效（Worker 已经
       * 在 ``worker.rollupOptions`` 里另写模板），这里仍保持一致，避免只看这一行误判。
       */
      assetsDir: 'static/assets',
      manifest: true,
      sourcemap: false,
      /**
       * Vite 8 defaults to lightningcss minify, which rejects Vue `:deep()` /
       * `:slotted()` / `:global()` before plugin-vue can rewrite them
       * (rolldown-vite#573). esbuild minify avoids that noise and also preserves
       * unprefixed backdrop-filter that lightningcss may drop.
       */
      cssMinify: 'esbuild',
      chunkSizeWarningLimit: 1600, // 唯一越线的是懒加载 3D 块；实测见 vite-studio.ts 第 5 条
      modulePreload: {
        /**
         * 过滤不需要预加载的依赖：只留下「体积大、且只被懒路由引用」的重型库 chunk，
         * 让浏览器在入口 <script> 之前抢带宽预加载它们反而挤占关键路径。
         *
         * 这里只列**当前真实存在**的 chunk 名。chunk 组去域化之后（见 codeSplitting 注释）
         * 已不存在 popups / widgets-* / settings-* / views-main / shell / security-view 等
         * 命名 chunk，继续把它们写在正则里就是永远匹配不到的悬空分支。
         *
         * `rolldown-runtime` 必须排除：它只有 716B，且是入口依赖图里最深的一层叶子
         * （index → vendor-core → rolldown-runtime），Vite 会把入口 <script> 排在所有
         * <link rel=modulepreload> 之前（见 vite:build-html 的 assetTags 拼装顺序），
         * 因此它的预加载必然与模块图的真实请求同时发出、抢不到任何提前量。
         * 该预加载被浏览器判为「未被使用」（SW 托管的页面还会被归因为 cross-world
         * service worker resource mismatch），在 DevTools 里刷两条噪音警告。
         * 移除后模块图仍会正常静态拉取它，懒加载 chunk 也会经 __vite__mapDeps 按需取。
         */
        resolveDependencies: (_filename, deps) => deps.filter((dep) => !/\/(charts|hls|rolldown-runtime)-/.test(dep)),
      },
      rolldownOptions: {
        // 3D Studio 运行时资源外置：three / /static/vendor/** / /api/** 不进 bundle。
        external: isRuntimeExternal,
        checks: {
          pluginTimings: false,
        },
        output: {
          /**
           * 外置 id 的**输出侧改写**：`external: isRuntimeExternal` 在外层先于
           * `vendorResolvePlugin.resolveId` 命中 `three`，rolldown 因此按**原始 id**
           * 写 `import * as THREE from "three"` —— 裸标识符，浏览器（没有 import map）
           * 直接抛 `Failed to resolve module specifier "three"`，整条 3D Studio 模块图
           * 加载失败，舞台 iframe 表现为「画布一片空白、引擎连引导都没开始」。
           *
           * 与 `vite.runtime.config.ts` 保持同一口径：把 `three` 改写成根绝对 URL，
           * 与 `/static/vendor/three/<版本>/*` 的随包副本对齐。
           */
          paths: (id) => (id === 'three' ? THREE_VENDOR : id),
          entryFileNames: 'static/assets/[name]-[hash].js',
          chunkFileNames: (chunk) => `static/assets/${sanitizeChunkBaseName(chunk.name)}-[hash].js`,
          // 扁平一层（不建 js/ css/ 子目录），与商店 `assets/<name>-<hash>` 同构：
          // 同名的 js 与 css 靠扩展名区分，hash 由内容决定，不会互相覆盖。
          assetFileNames: ({ name }) => `static/assets/${sanitizeChunkBaseName(name)}-[hash][extname]`,
          minify: isProduction,
          codeSplitting: {
            minSize: 20_000,
            groups: [
              {
                name: 'vendor-vue',
                test: /node_modules[\\/](vue|vue-router|pinia|@vue)/,
                priority: 40,
              },
              {
                name: 'vendor-core',
                test: /node_modules[\\/](axios|comlink)/,
                priority: 35,
              },
              // B21：socket.io 建连才动态加载，自成一档避免被 vendor-misc 合并回静态 vendor chunk。
              { name: 'socket-io', test: /node_modules[\\/]socket\.io-/, priority: 10 },
              { name: 'lucide', test: /node_modules[\\/]@lucide[\\/]vue/, priority: 30 },
              { name: 'charts', test: /node_modules[\\/]echarts/, priority: 28 },
              { name: 'hls', test: /node_modules[\\/]hls\.js/, priority: 28 },
              // 认证页**不单独建组**：命名组会把认证视图的共享依赖一起吞进来，变成入口的
              // 静态依赖（`index.html` 的 modulepreload 出现 128KB 的 `views-auth-*.js`，每页都下载）。
              // 路由走 `lazyView(() => import('@/views/auth/entry'))`，认证子图天然是独立动态
              // chunk；建组反而会把它提升成静态依赖。
              {
                name: 'vendor-misc',
                test: /node_modules/,
                minSize: 20_000,
                priority: 5,
              },
              {
                /**
                 * RUM 采集入口必须自成**叶子** chunk。
                 *
                 * 三个模块（本文件 + `client-metrics.util` + `webgl-context-loss-guard.util`）
                 * 都是**零 import 的叶子**，但 entriesAware 兜底组会把它们与「同样被多处引用」
                 * 的 3D studio 模块并进同一个 `shared-*` chunk。`main.ts` 在 idle 时 `import()`
                 * 本文件启动 RUM，于是每个页面（含墙屏仪表盘）都在首屏之后白下载那份
                 * 1.39MB / gzip 434KB 的 studio 代码 —— 实测线上 `shared-BHn98bmm.js`
                 * （1,391.39 kB）就是从这个 34KB 的 chunk 被静态 import 进去的。
                 *
                 * 独立成组后本 chunk 只剩 rolldown-runtime 一个依赖（3.93KB / gzip 1.66KB）；
                 * studio 子图留在自己的懒 chunk 里，只在打开 `/3d-studio` 时才取。
                 *
                 * 改动本组后请核对两件事：`index.html` 的 modulepreload 不出现本 chunk，
                 * 且 `__vite__mapDeps` 里这次 idle import 只剩本 chunk 一个依赖。
                 */
                name: 'perf-instrumentation',
                test: /src[\\/]shared[\\/]utils[\\/]perf[\\/](?:perf-instrumentation\.ts|client-metrics\.util\.ts|webgl-context-loss-guard\.util\.ts)/,
                // 三个模块合计不到 10KB：不显式置 0 会被 codeSplitting.minSize(20_000) 判成
                // 「不值得单独成 chunk」并退回兜底组，本组等于静默失效。
                minSize: 0,
                priority: 32,
              },
              {
                /**
                 * 纯 CSS 模块单独成组（vite 8.4.1 起必须）。
                 *
                 * 背景：`entriesAware` 的 `shared` 组会把「被多个入口共享」的模块合进
                 * `shared-*` chunk。8.4.0 判定依赖边时**不把 CSS 算进去**；8.4.1 把 CSS
                 * 也当成 chunk 的静态边（实测 `shared-C9vBSpR8.js` 里同时有
                 * `devices-theme-loader.ts` 与 `devices-theme.css`），于是
                 * `devices-theme.css`（51KB）连同其它 25 个懒加载路由的样式表一起
                 * 被递归进入口静态闭包、提成 render-blocking 的 `<link rel=stylesheet>`：
                 * 首屏 raw 900KB → 2141KB（`check:dist-budget` 拦下）。
                 *
                 * 让 CSS 单独成组后，它们不再与业务模块混在同一个 chunk 里，
                 * 从而不会被 `entriesAware` 的提升逻辑顺带拖进入口闭包；
                 * 运行时由各懒 chunk 按需 `__vite__mapDeps` 取，与 8.4.0 行为一致。
                 */
                name: 'styles',
                // 入口自己的 CSS 必须留在 `index-*.css`：`ops/ci/build_frontend_verify.sh`
                // 直接断言这个文件名存在（入口样式表是该契约的一部分）。本组只收
                // **非入口** 的样式表，目的仅是把它们与业务模块解耦，避免被
                // `entriesAware` 连带提升进首屏静态闭包。
                // 排除 `src/app/**` 与 `src/kernel/ui/**`：入口 `main.ts` 的样式表都在
                // 这两处（`app/main.css`、`hos-design-system.css`、`hos-panel.css`…），
                // 它们必须留在入口 chunk 里产出 `index-*.css`
                // （`ops/ci/build_frontend_verify.sh` 直接断言该文件名存在）。
                test: /^(?!.*(?:src[\\/]app[\\/]|src[\\/]kernel[\\/]ui[\\/])).*\.css($|\?)/,
                minSize: 0,
                // 不要把所有 CSS 合成一坨：`maxSize` 让它按体积切成多个 styles-*，
                // 懒路由的样式仍留在各自的 chunk 里按需取。
                maxSize: 40_000,
                priority: 60,
              },
              {
                name: 'shared-registry',
                test: /src[\\/]shared[\\/](?:utils[\\/](?:registry[\\/]|layout[\\/]embed-(?:icons|nav-theme)\.util\.ts)|agent[\\/]utils[\\/]model-label\.util\.ts)/,
                priority: 2,
              },
              {
                // entriesAware 兜底组：把「被多个入口共享」的模块合进 shared-* chunk。
                //
                // 阈值是**首屏 preload 与懒加载边界的悬崖开关**。Vite 8.4.3 下默认值 48_000
                // 会把 settings/security/earthquake 等懒加载模块合进 46 个 shared-* chunk，
                // 全部落进首屏预载闭包（preload 717KB → 1.98MB，CSS 303KB → 1.12MB）。
                // 降到 1_000 关闭跨入口集合并，首屏 raw 回到 ~560KB；chunk 数增加但只影响
                // 懒加载边界。改这个值必须重跑 gate:build + 抽查 devices 路由的 chunk 图。
                name: 'shared',
                // Vite 8.4.3 起，入口 chunk 若只剩纯 import/export 会被内联并从产物中删掉
                // （index-*.js / index-*.css 随之消失，HTML 还会把所有依赖改写成
                // <script type="module">）。入口模块必须留在入口 chunk 里，不能被兜底组收走。
                test: /^(?!.*(?:[\\/]src[\\/]main\.ts|[\\/]index\.html)(?:$|\?))(?!.*\.css(?:$|\?))/,
                minShareCount: 2,
                entriesAware: true,
                entriesAwareMergeThreshold: 1_000,
                priority: 1,
              },
            ],
          },
        },
      },
    },
  }
})
