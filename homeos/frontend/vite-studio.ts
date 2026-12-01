/**
 * 3D Studio 构建契约（并入 homeos 前端后复用）。
 *
 *   1. `three` 不打进 bundle，以根绝对 URL `/static/vendor/three/0.187.0/...` 外置加载；
 *   2. `/static/vendor/**` 与 `/api/**`、`/api/v1/modules/interaction3d/**` 一律外置，
 *      它们是后端下发的运行时资源，不是本地模块；
 *   3. 少量零依赖经典 IIFE 入口（HTML 里非 module 的 <script>、或字面量 URL 的 Worker）
 *      必须输出到固定路径、可预测文件名；
 *   4. `tsconfig` 里的编译期 shim 与运行期外置必须配套，否则 Rollup 会把
 *      `/api/v1/modules/interaction3d/...` 当成待解析的本地模块而失败；
 *   5. 构建体积告警阈值 1600KB（`vite.config.ts` 的 `chunkSizeWarningLimit`）只放行
 *      **一个**已知产物：3D studio 的懒加载子图（实测 1500KB / gzip 468KB）。它不在首屏
 *      （`index.html` 14 条 modulepreload 合计 608KB），打开 3D 场景 / 编辑器时才 `import()`。
 *      拆它试过两条路，都是负优化，别再试：
 *       · 加 `studio3d` 命名组（`studio/app/3d-studio|renderer` + `studio/runtime`）：
 *         1500KB → 2210KB，且被提升成入口的**静态**依赖，首屏预载 608KB → 2790KB（+2.18MB）；
 *       · `entriesAwareMergeThreshold` 28_000 → 20_000：JS chunk 111 → 132，该块仍 1500KB
 *         —— 它是自洽子图，不是被兜底组硬拼起来的碎模块。
 *      阈值取 1600 而非关掉：它再长胖、或出现第二个超大块仍会告警（只是构建期告警，
 *      不是门禁）。这段说明放在本文件
 *      而不是配置里：`vite.config.ts` 已经很大，不适合再往里堆说明。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { bundleClassicIife } from '../../ops/vite/build-helpers.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** 前端根目录（homeos/frontend）。 */
export const frontendRoot = __dirname
/** studio 源码根目录（homeos/frontend/src/studio）。 */
export const studioRoot = path.join(__dirname, 'src/studio')

// three 的 npm 依赖版本与随包分发的运行时副本必须一致：副本由
// `scripts/build-three-vendor.mjs` 从 node_modules/three 单向生成（`bun run sync:three`），
// 这里的常量、tsconfig 的 paths 与 CI 的产物断言三处都会被它一起改写。
export const THREE_VENDOR = '/static/vendor/three/0.187.0/three.module.min.js'

/** 运行期外置判定：构建与 Worker 子构建都必须使用同一份，行为才一致。 */
export function isRuntimeExternal(id: string): boolean {
  return (
    id === 'three' ||
    id === THREE_VENDOR ||
    id.startsWith('/api/') ||
    id.startsWith('/static/vendor/') ||
    id.includes('/api/v1/modules/interaction3d/')
  )
}

/**
 * 零依赖经典 IIFE 入口（不能打成 ESM）。
 * 这些脚本在 HTML 里以不带 type="module" 的 <script> 加载，或作为 Worker 以字面量
 * URL 加载，因此必须输出到固定路径、且文件名可预测。
 */
const classicEntries: Record<string, string> = {
  'logging/client-log': path.join(studioRoot, 'app/logging/client-log.ts'),
  'auth/scene/scene-depth': path.join(studioRoot, 'app/auth/scene/scene-depth.ts'),
  // studio-app 以字面量 URL 经 new Worker 加载。
  // 源文件在压平目录时从 `app/3d-studio/export/` 迁到 `authoring/export/`，
  // 这里必须跟着改：路径写错时 Vite 不会报错、只是**不产出**这个文件，
  // 运行期 `new Worker('/static/3d-studio/export/draco-decoder-worker.js')` 直接 404，
  // 全库 Draco 压缩的 lite 模型就都加载不了（日志里是成片的 404 重试）。
  '3d-studio/export/draco-decoder-worker': path.join(studioRoot, 'authoring/export/draco-decoder-worker.ts'),
  // 注意：`display/display-boot` 与 `display/display-startup` **不在**这里。
  // 它们是被 `@app/display/index` 正常 ESM 导入的普通模块（`DisplayView.vue` 调
  // `bootDisplayBoot()`），没有任何 `<script src>` 或 `new Worker` 按 URL 取它们。
  // 早先误登记成经典入口，导致每次构建多产出两份无人请求的 IIFE，且
  // `public-static.seed.json` 把它们当匿名资源放行 —— 已一并移除。
}

/**
 * 经典 IIFE 入口的产物 URL（`/static/<name>.js`）。
 *
 * `vite.config.ts` 用它做「产物必须存在」的硬校验：这些脚本不在 `index.html` 里，
 * 白名单发现不到，而 `bundleClassicIife` 对缺失入口是**静默跳过**的 ——
 * `draco-decoder-worker.js` 就这样整份消失过一轮（Studio 里 Draco 模型全 404）。
 */
export const CLASSIC_IIFE_OUTPUTS: readonly string[] = Object.keys(classicEntries).map((name) => `/static/${name}.js`)

/**
 * 把 `three` 解析为根绝对 URL 外置；`/static/vendor/**` 同样外置。
 * 构建与 dev 都需要：构建期由 Rollup 外置，dev 期由 vite 直接当 URL。
 */
export function vendorResolvePlugin(): Plugin {
  return {
    name: 'homeos-vendor-resolve',
    resolveId(id) {
      if (id === 'three') return { id: THREE_VENDOR, external: true }
      if (id.startsWith('/static/vendor/')) return { id, external: true }
      return null
    },
  }
}

/**
 * dev server 专用：`/api/**` 是后端下发的运行时资源（3D 交互模块的 runtime.js /
 * config-editor.js 等），不是本地文件。
 *
 * 构建侧由 `rolldownOptions.external` / `worker.rollupOptions.external` 的
 * `isRuntimeExternal` 处理，但这两个选项 dev 不读，于是 vite 的 import-analysis 会把
 * `/api/v1/modules/interaction3d/...` 当成待解析的本地模块而报错。这里在 dev 里把同样的
 * 前缀标成 external，URL 原样保留，再由 server.proxy 转发给后端。
 */
export function runtimeUrlExternalPlugin(): Plugin {
  return {
    name: 'homeos-runtime-url-external',
    apply: 'serve',
    resolveId(id) {
      if (id.startsWith('/api/')) return { id, external: true }
      return null
    },
  }
}

/**
 * dev server 专用：把 `/static/vendor/**` 登记为静态资产。
 *
 * 这些文件的实体在 `public/` 里（构建时原样拷进 dist），但源码是以根绝对 URL 把它当
 * 「运行时资源」import 的。`vite:import-analysis` 会在所有插件的 resolveId 之前先做一次
 * checkPublicFile 判定，命中就抛「Cannot import non-asset file … inside /public」，因此
 * `vendorResolvePlugin` 的外置分支没机会执行。走 `config` 钩子（而非顶层 assetsInclude）
 * 是为了配合 `apply: "serve"` 只在 dev 生效，构建期行为一字不变。
 */
export function runtimeVendorAssetPlugin(): Plugin {
  return {
    name: 'homeos-runtime-vendor-assets',
    apply: 'serve',
    config() {
      return { assetsInclude: [/^\/static\/vendor\//] }
    },
  }
}

/**
 * 用 esbuild 把零依赖经典入口打成 IIFE，落到 ``<outDir>/static/<name>.js``。
 * 供主应用 finalize 插件复用，便于在同一
 * ``closeBundle`` 里与白名单 / 发布步骤严格串行（Rolldown 可能并行跑多个插件的
 * closeBundle，拆成三个插件时会出现「IIFE 已写、public CSS 已被并发构建清掉」）。
 */
export async function writeClassicIifeBundles(targetOutDir: string): Promise<void> {
  for (const [name, entry] of Object.entries(classicEntries)) {
    // esbuild 的参数集（format/target/minify…）在共用助手里，与商店同一份；入口缺失时跳过。
    await bundleClassicIife({ entry, outfile: path.join(targetOutDir, 'static', `${name}.js`) })
  }
}
