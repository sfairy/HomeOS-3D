/**
 * 主应用（homeos/frontend）构建的发布编排：锁 / 旁路 staging / 产物裁剪 / 发布到线上目录。
 * 从 `homeos/frontend/vite.config.ts` 原样外移（P3-⑰）：vite.config 只保留构建配置，
 * 这里只依赖 ops 共享助手与显式入参，不反向依赖前端 src。
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'
import { ensureLockParent, pidAlive, withFileLock } from '../../shared/file-lock.mjs'
import { walkFiles } from '../../shared/fs.mjs'
import { SPA_ENTRY, assertSpaShellPresent, publishFrontendEntries, stripCssComments } from './build.ts'
import { updatePublicStaticManifest } from './public-static-manifest.ts'
import { writeResourceVersion } from './resource-version.ts'
import { writeMdiBundle } from './mdi-bundle.ts'

/** MDI 源 SVG 位于 `public/static/vendor/mdi/<版本>`（第三方库源目录），但产物只发布构建期生成的 `mdi-bundle.pack`，不逐文件复制。 */
const MDI_SOURCE_REL = 'static/vendor/mdi'

/** 外置运行时库目录：内容随构建产物一起发布，且被构建产物以根绝对 URL 引用。新增外置库（并在 vite-studio.ts 里产出绝对 URL）时把目录加进这里。 */
export const ANONYMOUS_VENDOR_DIRS = ['static/vendor/three'] as const

export interface AppFinalizeOptions {
  /** 前端目录（`homeos/frontend`），public / seed 清单等构建输入都从这里解析。 */
  frontendDir: string
  /** 线上产物目录（后端 / 8801 直接伺服）。构建先写到旁路 ``frontend.building.<pid>``，closeBundle 末尾再覆盖进线上目录，避免watch-build 清空窗口里 ``index.html`` / ``modules/runtime`` 失踪（stage.html 500、动态 import 404）。 */
  finalOutDir: string
  /** 旁路 staging 目录（``frontend.building.<pid>``）。 */
  outDir: string
  /** 经典 IIFE 输出文件名（已从 vite-studio.ts 导出）。 */
  classicIifeOutputs: readonly string[]
  /** IIFE 打包实现（vite-studio.ts 的 writeClassicIifeBundles）。 */
  writeClassicIifeBundles: (outDir: string) => Promise<void>
}

export function createAppFinalizePlugin(options: AppFinalizeOptions): Plugin {
  const { frontendDir, finalOutDir, outDir, classicIifeOutputs, writeClassicIifeBundles } = options

  /** 清掉崩溃残留的旁路目录 / 发布锁（超过 30 分钟）；不动其他仍在跑的 pid 旁路。 */
  function cleanStaleStagingDirs(): void {
    const parent = path.resolve(finalOutDir, '..')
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
      const full = path.resolve(parent, name)
      try {
        const age = now - fs.statSync(full).mtimeMs
        if (age < maxAgeMs) continue
        fs.rmSync(full, { recursive: true, force: true })
      } catch {
        /* 仍被占用则跳过 */
      }
    }
  }

  /** 整次主应用构建互斥（watch-build 与手工 ``vite build`` 不能重叠）。旁路目录虽已按 pid 隔离，Rolldown 多环境 / 工具链仍可能踩到同一 live 树；重叠时最常见症状就是 closeBundle 里只剩经典 IIFE、public CSS 全丢。 */
  const buildLockPath = `${finalOutDir}.build.lock`

  /** 跨进程发布锁：覆盖进线上 ``frontend/`` + ``pruneStale`` 必须互斥，否则会出现EEXIST / 「A 的 prune 删掉 B 刚拷进去的 CSS」。 */
  const publishLockPath = `${finalOutDir}.publish.lock`

  /** 把旁路 ``frontend.building.<pid>`` 发布进线上 ``frontend/``，且**不删掉线上根目录**。不能先 rename 掉线上根目录再换入：空窗期 ``/static`` mount 找不到目录，请求会落到 SPA 外壳（text/html），浏览器对 ``shared-*.js`` 报 Strict MIME。 */
  async function publishStagingToLive(): Promise<void> {
    if (!fs.existsSync(outDir)) return
    await withFileLock(publishLockPath, async () => {
      fs.mkdirSync(finalOutDir, { recursive: true })
      // 发布时排除两类目录
      const entries = fs.readdirSync(outDir).filter((name) => name !== 'modules' && name !== '.vite')
      // 先资源后外壳：避免新 index 已上线却仍缺新 hash chunk。
      const ordered = [
        ...entries.filter((name) => name !== 'index.html'),
        ...entries.filter((name) => name === 'index.html'),
      ]
      // sidecar（`.br` / `.gz`）是构建收尾才生成的，旁路里永远没有；拷贝 + 修剪时复用线上「内容未变」的那份，细节见 ops/build/vite/build.ts 的 publish 段。
      publishFrontendEntries({ staging: outDir, live: finalOutDir, ordered })
      const publishedTop = new Set(ordered)
      for (const dirent of fs.readdirSync(finalOutDir, { withFileTypes: true })) {
        if (dirent.name === 'modules' || publishedTop.has(dirent.name)) continue
        fs.rmSync(path.resolve(finalOutDir, dirent.name), { recursive: true, force: true })
      }
      // 资源版本必须在线产物上计算：旁路目录不含 `modules/runtime`（独立构建），在旁路里算出的映射会漏掉 3D 运行时入口，主应用单重建还会覆盖掉它们的版本。
      await writeResourceVersion({ outDir: finalOutDir, spaEntry: SPA_ENTRY })
      fs.rmSync(outDir, { recursive: true, force: true })
    })
  }

  /** 镜像 public 到旁路产物目录，并跳过只作为构建输入的 MDI 源目录。 */
  function mirrorPublicDirIntoStaging(): void {
    const publicDir = path.resolve(frontendDir, 'public')
    if (!fs.existsSync(publicDir)) return
    fs.cpSync(publicDir, outDir, {
      recursive: true,
      force: true,
      filter: (source) => {
        const rel = path.relative(publicDir, path.resolve(source)).split(path.sep).join('/')
        return rel !== MDI_SOURCE_REL && !rel.startsWith(`${MDI_SOURCE_REL}/`)
      },
    })
    fs.rmSync(path.resolve(outDir, 'static/vendor/mdi'), { recursive: true, force: true })
    writeMdiBundle(outDir, path.resolve(frontendDir, 'public/static/vendor/mdi/7.4.47'))
  }

  /**
   * 剥掉 CSS 注释（保留字符串里的内容与 `/*!` 许可声明），实现见
   * `ops/build/vite/build.ts`：纯文本变换、无配置耦合。
   */
  function stripStagingCssComments(): void {
    for (const file of walkFiles(path.resolve(outDir, 'static'))) {
      if (!file.endsWith('.css')) continue
      const original = fs.readFileSync(file, 'utf8')
      const stripped = stripCssComments(original)
      if (stripped !== original) fs.writeFileSync(file, stripped)
    }
  }

  /** 构建收尾（必须在同一 ``closeBundle`` 内严格串行） */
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

  /** 裁掉「入口运行时按需加载」的 CSS 阻塞链接。 */
  function pruneRuntimeOnlyCss(indexHtmlPath: string): void {
    if (!fs.existsSync(indexHtmlPath)) return
    const html = fs.readFileSync(indexHtmlPath, 'utf8')
    const entrySrc = /<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html)?.[1]
    if (!entrySrc) return
    const entryPath = path.resolve(outDir, entrySrc.replace(/^\//, ''))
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

  /** 把 `index.html` 的 `modulepreload` 裁到「入口 chunk 真正静态 import 的那些」。 */
  function pruneOverPreloadedChunks(indexHtmlPath: string): void {
    if (!fs.existsSync(indexHtmlPath)) return
    const html = fs.readFileSync(indexHtmlPath, 'utf8')
    const preloadRe = /<link[^>]+rel="modulepreload"[^>]*>/g
    if (!(html.match(preloadRe) || []).length) return
    const entrySrc = /<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html)?.[1]
    if (!entrySrc) return
    const entryPath = path.resolve(outDir, entrySrc.replace(/^\//, ''))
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

  async function tryFinalize(): Promise<void> {
    if (finalized) return
    const indexPath = path.resolve(outDir, SPA_ENTRY)
    if (!fs.existsSync(indexPath)) return
    finalized = true
    mirrorPublicDirIntoStaging()
    stripStagingCssComments()
    // vite 8.4.1 起 CSS 也算 chunk 的静态边，懒加载路由的样式表会被提成 render-blocking 的 `<link rel=stylesheet>`（同时又已在入口 __vite__mapDeps 里）。vite 8.4.1 起 modulepreload 是传递闭包、CSS 也算静态边：两处都要裁回 8.4.0 的口径。
    pruneOverPreloadedChunks(path.resolve(outDir, SPA_ENTRY))
    pruneRuntimeOnlyCss(path.resolve(outDir, SPA_ENTRY))
    await writeClassicIifeBundles(outDir)
    updatePublicStaticManifest({
      outDir,
      spaEntry: SPA_ENTRY,
      seedPath: path.resolve(frontendDir, 'public-static.seed.json'),
      classicIifeOutputs,
      anonymousVendorDirs: ANONYMOUS_VENDOR_DIRS,
    })
    // 资源版本在发布到线上目录后统一计算（见 `publishStagingToLive`）：需同时覆盖主应用与已存在的 `modules/runtime`，且 `public-static.json` 已在白名单之后定稿。
    await publishStagingToLive()
  }

  let buildLockFd: number | null = null
  let finalized = false
  let wroteBundle = false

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
        // 只在写盘真的发生过时才断言产物完整性：没走 writeBundle = 构建中途失败，此时再抛「SPA 入口缺失」会盖住真正的错误（见 wroteBundle 的说明）。
        if (!finalized && wroteBundle) {
          const assetsDir = path.resolve(outDir, 'static', 'assets')
          const hasAssets = fs.existsSync(assetsDir) && fs.readdirSync(assetsDir).length > 0
          // 有产物却没有外壳 = 产物不完整（真·空构建不在这里报错）；报错内容由共用助手统一给出 outDir 实际清单 —— 缺外壳时第一个要回答的就是「目录里到底有没有东西」。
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
