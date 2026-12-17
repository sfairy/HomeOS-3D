import fs from 'node:fs'
import path from 'node:path'
import { build as esbuildBuild } from 'esbuild'
import { createLogger } from 'vite'
import type { Logger } from 'vite'

/**
 * 两个前端构建（`homeos/frontend` 与 `homeos-store/frontend`）共用的构建助手（P5 抽取）。
 *
 * 为什么落在 `ops/` 而不是 `packages/shared`：后者是**产品**代码（浏览器侧，经 subpath
 * exports 由两个应用各自编译），而这里是构建期 Node 侧工具；混进产品包会让浏览器构建图
 * 平白多出 vite / esbuild 的依赖关系。`ops/` 本来就承载跨项目的构建工具
 * （`check-css-syntax.mjs`、`docker/obfuscate_javascript.mjs`），沿用同一处。
 *
 * 只收**实测确有的重复**（各自原本都有两份，其中 logger 是逐字节相同、只差一条注释）：
 *
 *   1. `quietLogger()`              —— 压掉「非 module 脚本 / 构建期不存在」等预期告警
 *   2. `bundleClassicIife()`        —— esbuild 打成经典 IIFE 的**唯一**一份参数集
 *   3. `SPA_ENTRY` / `assertSpaShellPresent()` —— 「产物根必须有 index.html」这条硬约束
 *
 * 刻意**没有**抽的东西（都看过，属「看着像、其实不同源」）：
 *
 *   - **产物旁路 + 原子发布**：只有主应用需要（watch-build 与手工构建并发时的 `emptyOutDir`
 *     清空窗口），商店直写 `dist/homeos-store/frontend/static`。把主应用那套搬过去不是去重，
 *     是给商店换一套发布语义。
 *   - **chunk 命名**：主应用要收敛 Rolldown `entriesAware` 拼出的 `A~B~C` 合并名，商店要按
 *     「源文件相对 `src` 的路径」避免同名视图退化成双哈希 —— 两套规则服务的失败模式不同。
 *   - **代理 / 别名 / 插件集**：两边的端口、挂载前缀、可外置资源（three、`/static/vendor/**`）
 *     完全不同，合并只会得到一个满是分支的函数。
 */

// 依赖归属：本文件 import 的 `esbuild` / `vite` 声明在**仓库根** `package.json`（`ops/` 属根
// workspace）—— 两个应用不必为了共用构建助手各自声明一遍，这与 P3e「类型检查依赖归属移到根」同理。
// 本文件由仓根的 `biome.json` 统一 lint/format（`files.includes` 覆盖 `ops/**`），没有
// 应用侧的独立配置；类型由根 `tsconfig.node.json` 的 `typecheck:node` 把关（它从三个
// vite 配置沿 import 追到这里）。

/** SPA 唯一入口名：两个应用的产物布局都以它为准（商店还要把它搬出静态挂载根）。 */
export const SPA_ENTRY = 'index.html'

/** 压掉「经典 IIFE / 运行时路径」等预期告警，避免刷屏。 */
export function quietLogger(): Logger {
  const logger = createLogger()
  const warn = logger.warn.bind(logger)
  const warnOnce = logger.warnOnce.bind(logger)

  const suppress = (msg: string) =>
    msg.includes('can\'t be bundled without type="module" attribute') ||
    msg.includes("doesn't exist at build time, it will remain unchanged")

  logger.warn = (msg, options) => {
    if (typeof msg === 'string' && suppress(msg)) return
    warn(msg, options)
  }
  logger.warnOnce = (msg, options) => {
    if (typeof msg === 'string' && suppress(msg)) return
    warnOnce(msg, options)
  }
  return logger
}

/**
 * 用 esbuild 把零依赖入口打成经典 IIFE（`format: "iife"`，HTML 里不带 `type="module"`）。
 *
 * 参数集集中在这里，是因为两个应用各写过一份**逐字段相同**的调用：`target: es2022` /
 * `platform: browser` / `minify` / `logLevel: silent` 只要在其中一处漂移（例如升 target 时
 * 只改了一处），两个镜像里的经典脚本就会在不同浏览器上表现不一致 —— 而这类差异只在设备上
 * 暴露。入口文件不存在时**跳过**（与两边原行为一致）：入口写错导致「不产出、也不报错」的
 * 老事故由 `vite.config.ts` 的 `updatePublicStaticManifest` 兜底 —— 登记清单引用却缺失，
 * 那里会硬失败。
 */
export async function bundleClassicIife(options: { entry: string; outfile: string }): Promise<void> {
  const { entry, outfile } = options
  if (!fs.existsSync(entry)) return
  fs.mkdirSync(path.dirname(outfile), { recursive: true })
  await esbuildBuild({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    logLevel: 'silent',
  })
}

/**
 * 产物根必须有 `SPA_ENTRY`，否则**硬失败**。
 *
 * 两个应用原本各写了一份等价判断与报错：外壳缺失是「整个站点 404」级别的事故，绝不能只在
 * 日志里说一句。报错里带上 outDir 的实际内容 —— 缺外壳时第一个要回答的问题就是「目录里到底
 * 有没有东西」（空目录 = 构建没跑；有 assets 没 index = 构建被中途清空），不列出来就得重跑
 * 一遍去找。`hint` 由调用方给出各自的下一步动作（重跑哪条命令）。
 */
export function assertSpaShellPresent(outDir: string, hint: string): void {
  const entry = path.join(outDir, SPA_ENTRY)
  if (fs.existsSync(entry)) return
  const listing = fs.existsSync(outDir) ? fs.readdirSync(outDir).join(', ') : '(outDir 不存在)'
  throw new Error(`SPA 入口缺失：${entry}（outDir 内容: ${listing}）。${hint}`)
}

export function stripCssComments(css: string): string {
  let out = ''
  let i = 0
  while (i < css.length) {
    const ch = css[i]
    if (ch === '"' || ch === "'") {
      const quote = ch
      out += ch
      i += 1
      while (i < css.length) {
        const current = css[i]
        out += current
        i += 1
        if (current === '\\' && i < css.length) {
          out += css[i]
          i += 1
          continue
        }
        if (current === quote) break
      }
      continue
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      if (end < 0) {
        // 未闭合的样式表按原样保留剩余内容，避免构建期吞掉文件尾部。
        out += css.slice(i)
        break
      }
      const comment = css.slice(i, end + 2)
      out += comment.startsWith('/*!') ? comment : ' '
      i = end + 2
      continue
    }
    out += ch
    i += 1
  }
  return out
}

/**
 * chunk 基名唯一化：同一轮构建内「同基名不同源」的 chunk 依次加 `-2`、`-3`…
 *
 * 只收口**唯一化**这一件事；基名怎么算（Rolldown `entriesAware` 合并名 vs 源文件相对
 * `src` 的路径）仍留在各自配置里 —— 两套规则服务的失败模式不同，合并会变成满是分支的函数。
 *
 * `reset()` 必须在每次构建开始时调用（watch 重建要丢掉上一轮的占用）。
 */
export function createChunkNameAllocator() {
  const usedNames = new Set<string>()
  return {
    reset() {
      usedNames.clear()
    },
    unique(baseName: string): string {
      if (!usedNames.has(baseName)) {
        usedNames.add(baseName)
        return baseName
      }
      let index = 2
      while (usedNames.has(`${baseName}-${index}`)) index += 1
      const name = `${baseName}-${index}`
      usedNames.add(name)
      return name
    },
  }
}

/**
 * 主应用前端的「旁路 → 线上」发布：覆盖拷贝、修剪陈旧产物、复用未变内容的预压缩 sidecar。
 *
 * 从 `homeos/frontend/vite.config.ts` 下沉到这里，原因有两个：
 *
 *   1. 那段逻辑与 Vite 配置无关，只依赖两个目录路径 —— 留在配置里会让本已很大的
 *      配置文件继续膨胀；
 *   2. sidecar 复用的正确性条件（逐字节相同 + mtime 口径一致）值得单独成文件写清楚，见
 *      `ops/vite/build.ts 的 sidecar 段`。
 *
 * 发布顺序不能变：先拷贝资源、最后 `index.html`（新外壳上线时新 hash chunk 必须已经在了），
 * 再按旁路清单修剪旧 hash 文件 / 旧 sidecar。全程线上根目录常在，不能先 rename 掉 —— 空窗期
 * `/static` 挂载找不到目录，请求会落到 SPA 外壳（text/html），浏览器对 `shared-*.js` 报
 * Strict MIME。
 */

export interface PublishFrontendOptions {
  /** 本轮构建的旁路目录（`frontend.building.<pid>`）。 */
  staging: string
  /** 线上目录（`dist/homeos/frontend`），保留不删。 */
  live: string
  /** 顶层条目名，调用方已把 `index.html` 排到最后。 */
  ordered: readonly string[]
}

/** 删掉 `liveRoot` 里本轮旁路没有的文件（旧 hash chunk、已删除的入口、过期 sidecar）。 */
function pruneStale(liveRoot: string, buildRoot: string): void {
  if (!fs.existsSync(liveRoot) || !fs.existsSync(buildRoot)) return
  const keep = new Set(walkFiles(buildRoot).map((file) => path.relative(buildRoot, file)))
  for (const file of walkFiles(liveRoot)) {
    if (!keep.has(path.relative(liveRoot, file))) fs.rmSync(file, { force: true })
  }
}

export function walkFiles(root: string): string[] {
  const out: string[] = []
  if (!fs.existsSync(root)) return out
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop() as string
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile()) out.push(full)
    }
  }
  return out
}

export function publishFrontendEntries(options: PublishFrontendOptions): void {
  const { staging, live, ordered } = options
  const liveStatic = path.join(live, 'static')
  const stagingStatic = path.join(staging, 'static')
  // sidecar 是构建收尾才生成的，旁路里永远没有；先复用线上「内容未变」的那份，
  // 否则下面的 pruneStale 会把它们当陈旧文件删掉，要等下一次 precompress 才补回来。
  const reused = adoptUnchangedSidecars(liveStatic, stagingStatic)
  for (const name of ordered) {
    fs.cpSync(path.join(staging, name), path.join(live, name), { recursive: true, force: true })
  }
  pruneStale(liveStatic, stagingStatic)
  // cpSync 重写了源文件 mtime；不对齐的话复用过来的 sidecar 会被判成「过期」而白重压。
  syncSidecarMtimes(liveStatic, reused)
}

/**
 * 复用「源文件内容未变」的预压缩 sidecar（`.br` / `.gz`）。
 *
 * 背景：`precompress-static.mjs` 在构建**收尾**才生成 sidecar，而 Vite 的发布步骤
 * （`homeos/frontend/vite.config.ts` 的 `publishStagingToLive`）会 `pruneStale` 掉旁路产物里
 * 没有的文件 —— sidecar 永远不在旁路里，于是每次发布都会把线上 `static/**` 的 sidecar 当成
 * 陈旧文件删掉，要等下一次 `precompress-static.mjs` 跑完才补回来。这段窗口里后端只能退回
 * 未压缩响应（`PrecompressedStaticFiles` 找不到 sidecar 就走 `StaticFiles`），`check:precompress`
 * 也会报缺失。
 *
 * 但**不能只按文件名保留**：`public/**` 是稳定 URL（`boot-guard.js`、`app.css`、`sw.js`），
 * 内容变了名字不变；留着旧 sidecar 会把旧字节配上新的 `Content-Encoding` 发出去，等于把 JS/CSS
 * 直接改坏。所以这里只复用**逐字节相同**的源文件，并且要求 sidecar 当时确实由这份内容产出
 * （sidecar mtime 与源文件对齐 —— 与 `precompress-static.mjs` 的幂等口径完全一致）。
 *
 * 复用后还要把 sidecar 的 mtime 对齐到发布后的新源文件，否则 precompress 仍会判定「过期」并
 * 重压一遍，复用就白做了。
 */

/** 与 `precompress-static.mjs` 的 `_SIDECARS` 顺序保持一致：br 优先，其次 gz。 */
const SIDECAR_SUFFIXES = ['.br', '.gz'] as const

/** 与 `precompress-static.mjs` 的 `MTIME_TOLERANCE_MS` 一致。 */
const MTIME_TOLERANCE_MS = 1

/**
 * 把 `liveRoot` 里仍有效的 sidecar 拷进本次旁路 `stagingRoot`（发布时随旁路一起上线）。
 *
 * 返回被复用的源文件相对路径（相对 `stagingRoot`），供 {@link syncSidecarMtimes} 在发布后对齐
 * mtime。空数组表示没有可复用的 sidecar（例如首次构建）。
 */
export function adoptUnchangedSidecars(liveRoot: string, stagingRoot: string): string[] {
  if (!fs.existsSync(liveRoot) || !fs.existsSync(stagingRoot)) return []
  const adopted: string[] = []
  const stack = [stagingRoot]
  while (stack.length > 0) {
    const dir = stack.pop() as string
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const staged = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(staged)
        continue
      }
      if (!entry.isFile()) continue
      const relative = path.relative(stagingRoot, staged)
      const live = path.join(liveRoot, relative)
      if (!fs.existsSync(live)) continue
      const available = SIDECAR_SUFFIXES.filter((suffix) => fs.existsSync(live + suffix))
      if (available.length === 0) continue
      const stagedStat = fs.statSync(staged)
      const liveStat = fs.statSync(live)
      // 体积不同必然内容不同：先做最便宜的一刀，避免为改动过的文件读两份内容。
      if (stagedStat.size !== liveStat.size) continue
      // sidecar 与源文件 mtime 不一致 = 上一轮压缩的残影（源改过但没重压），不能复用。
      const fresh = available.every(
        (suffix) => Math.abs(fs.statSync(live + suffix).mtimeMs - liveStat.mtimeMs) <= MTIME_TOLERANCE_MS,
      )
      if (!fresh) continue
      if (!fs.readFileSync(staged).equals(fs.readFileSync(live))) continue
      for (const suffix of available) {
        fs.copyFileSync(live + suffix, staged + suffix)
        // 旁路里的 sidecar 先对齐旁路源文件，发布后只需再对齐一次（见 syncSidecarMtimes）。
        fs.utimesSync(staged + suffix, stagedStat.atime, stagedStat.mtime)
      }
      adopted.push(relative)
    }
  }
  return adopted
}

/**
 * 发布完成后，把复用 sidecar 的 mtime 对齐到线上新源文件。
 *
 * `fs.cpSync` 不保留时间戳，源文件在发布时会被写上新 mtime；不对齐的话，precompress 会把
 * 刚复用的 sidecar 全部判成「过期」，等于没省下压缩成本，`--check` 也过不了。
 */
export function syncSidecarMtimes(root: string, relativePaths: readonly string[]): void {
  if (relativePaths.length === 0) return
  for (const relative of relativePaths) {
    const source = path.join(root, relative)
    if (!fs.existsSync(source)) continue
    const sourceStat = fs.statSync(source)
    for (const suffix of SIDECAR_SUFFIXES) {
      const sidecar = source + suffix
      if (!fs.existsSync(sidecar)) continue
      fs.utimesSync(sidecar, sourceStat.atime, sourceStat.mtime)
    }
  }
}
