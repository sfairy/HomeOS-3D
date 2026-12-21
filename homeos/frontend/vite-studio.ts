/** 3D Studio 构建契约（并入 homeos 前端后复用）：three /static/vendor/** /api/** /api/v1/modules/interaction3d/** 外置；零依赖 IIFE 入口（HTML 里非 module <script> 或字面量 URL Worker）必须固定路径；chunkSizeWarningLimit 1600KB 只放行 studio 懒加载子图（~1500KB gzip 468KB，不在首屏）。 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { bundleClassicIife } from '../../ops/build/vite/build.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** 前端根目录（homeos/frontend）。 */
export const frontendRoot = __dirname
/** studio 源码根目录（homeos/frontend/src/studio）。 */
export const studioRoot = path.join(__dirname, 'src/studio')

// three 的 npm 版本与随包分发副本由 scripts/build-three-vendor.mjs 同步改写；THREE_VENDOR 常量、tsconfig paths、CI 断言三处同时被它一起改
export const THREE_VENDOR = '/static/vendor/three/0.188.0/three.module.min.js'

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

/** 外置 id 的输出侧规范化：`three` 改写成固定的 vendor URL；其余外置保持原样。 */
export function runtimeExternalId(id: string): string | null {
  if (!isRuntimeExternal(id)) return null
  return id === 'three' ? THREE_VENDOR : id
}

/** 零依赖经典 IIFE 入口。HTML 里不带 type="module" 的 <script> 或 Worker 字面量 URL 加载，因此必须固定路径、文件名可预测。 */
const classicEntries: Record<string, string> = {
  'logging/client-log': path.join(studioRoot, 'logging/client-log.ts'),
  'auth/scene/scene-depth': path.join(studioRoot, 'auth/scene/scene-depth.ts'),
  // 源文件从 authoring/export/ 迁来，路径写错时 Vite 静默不产出，Draco Worker 直接 404
  '3d-studio/export/draco-decoder-worker': path.join(studioRoot, 'authoring/export/draco-decoder-worker.ts'),
  // display/display-boot 与 startup 是普通 ESM 导入（DisplayView.vue 调 bootDisplayBoot），没有 <script src> 或 new Worker 按 URL 取它们，早先误登记后每次构建多产出两份
}

/** CLASSIC_IIFE_OUTPUTS 是 vite.config.ts 的硬校验：bundleClassicIife 对缺失入口静默跳过，draco 曾整份消失过一轮 */
export const CLASSIC_IIFE_OUTPUTS: readonly string[] = Object.keys(classicEntries).map((name) => `/static/${name}.js`)

/** three → 根绝对 URL 外置；/static/vendor/** 同样处理（构建 + dev 都要）。 */
export function vendorResolvePlugin(): Plugin {
  return {
    name: 'homeos-vendor-resolve',
    resolveId(id) {
      const externalId = runtimeExternalId(id)
      return externalId ? { id: externalId, external: true } : null
    },
  }
}

/** dev server 专用：/api/** 是后端下发的运行时资源，vite import-analysis 会把它当本地模块报错。构建侧已由 isRuntimeExternal 处理，但 dev 不读，这里补上。 */
export function runtimeUrlExternalPlugin(): Plugin {
  return {
    name: 'homeos-runtime-url-external',
    apply: 'serve',
    // 必须抢在 Vite 核心 resolve 之前：`/api/**` 不以 `//` 开头，核心会按本地路径处理并在 import-analysis 里预转换失败。
    enforce: 'pre',
    resolveId(id) {
      const externalId = runtimeExternalId(id)
      return externalId ? { id: externalId, external: true } : null
    },
    load(id) {
      // Vite 8 的 dev import-analysis 会把 resolveId 的 `external: true` 改回 false，并对静态导入做预热（transformRequest）；
      // `/api/**` 实际由 server.proxy 直连后端，浏览器请求不会命中这里。给预热返回与真实入口同名的占位导出，
      // 避免「Pre-transform error: Failed to load url /api/v1/modules/interaction3d/core/runtime.js」。
      if (id === '/api/v1/modules/interaction3d/core/runtime.js')
        return 'export function mountInteraction3d() { throw new Error("3D runtime is served by backend proxy in dev") }\n'
      return null
    },
  }
}

/** dev server 专用：/static/vendor/** 实体在 public/，vite import-analysis 会在 vendorResolvePlugin 之前先 checkPublicFile 拦掉（Cannot import non-asset file inside /public）。用 assetsInclude 绕开，配合 apply:"serve" 只在 dev 生效。 */
export function runtimeVendorAssetPlugin(): Plugin {
  return {
    name: 'homeos-runtime-vendor-assets',
    apply: 'serve',
    config() {
      return { assetsInclude: [/^\/static\/vendor\//] }
    },
  }
}

/** esbuild 打包零依赖 IIFE 到 <outDir>/static/<name>.js，供 finalize 插件在 closeBundle 里串行调用（Rolldown 可能并行跑多个 closeBundle）。 */
export async function writeClassicIifeBundles(targetOutDir: string): Promise<void> {
  for (const [name, entry] of Object.entries(classicEntries)) {
    // bundleClassicIife 由 ops/build/vite/build.ts 提供，与商店共用同一参数集；入口缺失时跳过
    await bundleClassicIife({ entry, outfile: path.join(targetOutDir, 'static', `${name}.js`) })
  }
}
