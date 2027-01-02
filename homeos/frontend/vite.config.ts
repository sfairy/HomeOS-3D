/** Vite 8 + Rolldown 构建配置文件 */
import { defineConfig, createLogger, type UserConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'
import { fileURLToPath } from 'url'
import devServerPlugin from './vite-plugin-dev-server.ts'
import { createAppFinalizePlugin } from '../../ops/build/vite/app-finalize.ts'
import { isBenignProxyError, logBenignProxyOnce } from '../../ops/shared/vite-proxy.mjs'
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

/** 线上产物目录（后端 / 8801 直接伺服）。构建先写到旁路 ``frontend.building.<pid>``，closeBundle 末尾再覆盖进线上目录，避免watch-build 清空窗口里 ``index.html`` / ``modules/runtime`` 失踪（stage.html 500、动态 import 404）。 */
const finalOutDir = resolve(__dirname, '../../dist/homeos/frontend')
const outDir = `${finalOutDir}.building.${process.pid}`

const isProduction = process.env.NODE_ENV === 'production'

/** 开发代理目标：127.0.0.1 避免 Windows 下 localhost → IPv6 导致 ECONNREFUSED */
const backendDevTarget = 'http://127.0.0.1:8801'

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

export default defineConfig(async ({ mode }): Promise<UserConfig> => {
  const analyzeBundle = process.env.ANALYZE === '1' || mode === 'analyze'
  const plugins: UserConfig['plugins'] = [
    devServerPlugin(),
    // 3D Studio 外置契约：three → /static/vendor 绝对 URL；/api/** 运行时资源原样保留。
    vendorResolvePlugin(),
    runtimeUrlExternalPlugin(),
    runtimeVendorAssetPlugin(),
    // `includeAbsolute: false` 是必须的，不是洁癖。少了这条，模板标签不在 HTML 原生标签表里，编译器会把它当成待解析组件，生成`resolveComponent("hb-choice")` —— 控制台每次渲染都报「Failed to resolve component: hb-choice」，元素本身仍能渲染，但警告会把真正的页面错误淹掉。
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
  plugins.push(
    createAppFinalizePlugin({
      frontendDir: __dirname,
      finalOutDir,
      outDir,
      classicIifeOutputs: CLASSIC_IIFE_OUTPUTS,
      writeClassicIifeBundles,
    }),
  )

  return {
    // 显式固定 root。
    root: __dirname,
    // 预打包缓存落在工作区根，避免默认 node_modules/.vite 在 frontend 下再长出 node_modules。
    cacheDir: resolve(__dirname, '../../node_modules/.vite/homeos-dashboard'),
    /** 预打包清单：`echarts/*` 的子入口**只出现在运行期动态 import 里**（`app/widget-registry.ts` → `modules/energy/components/climate/HomeClimateChartWidget.vue` → `modules/energy/composables/climate-home-climate-chart/use-home-climate-chart.ts` → `import('@/core/chart')`），启动期的依赖扫描发现不了它们。 */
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
        // 必须「精确匹配」：字符串 find 在 Vite 里是**前缀匹配**（`find` 或 `find + '/'` 都算命中），写成 `'@homeos/shared': <abs>/src/index.ts` 会把 `@homeos/shared/components/*.vue`、`.../scene/*`、`.../utils/*` 这些子路径也吞掉，改写成 `<abs>/src/index.ts/components/...` 后静默解析失败（症状是 homeos-store/主应用的 HTML 产物整份不落盘、只在 closeBundle 报「SPA 入口缺失」）。
        { find: /^@homeos\/shared$/, replacement: resolve(sharedRoot, 'src/index.ts') },
        // 3D Studio 源码别名。
        { find: '@runtime', replacement: resolve(__dirname, 'src/studio/runtime') },
        // 只把 `controls.css` 这一条 `@import` 指到磁盘，**不要**通配整个 `/static/**`。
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
      // 必须与 ops/dev/dev.mjs 的 VITE_3D_PORT / README 的 HMR 地址一致：dev.mjs 不传 --port，完全以这里为准，而它的端口预检与启动横幅印的是 8805（授权商店为 8806）。
      port: 8805,
      strictPort: true,
      warmup: {
        // 只预热「启动期会被动态挂载」的懒加载微件，别写成 `./src/**/*.vue`（会把整套设置页 / 3D Studio 都拉进首屏转换，dev 冷启动反而更慢）。
        clientFiles: [
          './src/app/widget-registry.ts',
          './src/modules/notifications/components/widgets/ClockWidget.vue',
          './src/modules/weather/components/HubPanel.vue',
          './src/modules/entities/components/QuickActionsCard.vue',
          './src/modules/media/components/MiniWidget.vue',
          './src/modules/energy/components/climate/HomeClimateChartWidget.vue',
          './src/modules/security/components/widgets/PanelWidget.vue',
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
        // 3D 运行时实时通道（/api/v1/ws/runtime）须开启 ws，否则升级请求会被代理直接关闭（前端表现为 "WebSocket is closed before the connection is established"）。
        '/api/v1/ws': {
          target: backendDevTarget,
          ws: true,
          ...proxyErrorHandling,
        },
        // 故意不开 changeOrigin：同源写入守卫（homeos/backend/api/platform/security/request_origin.py）在未配置APP_BASE_URL 时以 Origin↔Host 比较判定同源。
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
          // 同样不能开 changeOrigin：socket.io 的握手来源判定（homeos/backend/api/realtime/gateway.py 的 ``_is_origin_allowed``）在 CORS 白名单之后按 Origin↔Host 兜底判同源。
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
      /** public 由 `mirrorPublicDirIntoStaging` 手动镜像：MDI 源目录只作为 `mdi-bundle.pack` 的构建输入，不能整份进产物。 */
      copyPublicDir: false,
      /** 哈希产物落在 ``static/assets/``（与商店同构）：注意 ``assetsDir`` 只对未显式给出 ``assetFileNames`` 的产物生效（Worker 已经在 ``worker.rollupOptions`` 里另写模板），这里仍保持一致，避免只看这一行误判。 */
      assetsDir: 'static/assets',
      manifest: true,
      sourcemap: false,
      /** Vite 8 defaults to lightningcss minify, which rejects Vue `:deep()` / `:slotted()` / `:global()` before plugin-vue can rewrite them (rolldown-vite#573). */
      cssMinify: 'esbuild',
      chunkSizeWarningLimit: 1600, // 唯一越线的是懒加载 3D 块；实测见 vite-studio.ts 第 5 条
      modulePreload: {
        /** 过滤不需要预加载的依赖：只留下「体积大、且只被懒路由引用」的重型库 chunk，让浏览器在入口 <script> 之前抢带宽预加载它们反而挤占关键路径。 */
        resolveDependencies: (_filename, deps) => deps.filter((dep) => !/\/(charts|hls|rolldown-runtime)-/.test(dep)),
      },
      rolldownOptions: {
        // 3D Studio 运行时资源外置：three / /static/vendor/** / /api/** 不进 bundle。
        external: isRuntimeExternal,
        checks: {
          pluginTimings: false,
        },
        output: {
          /** 外置 id 的**输出侧改写**：`external: isRuntimeExternal` 在外层先于`vendorResolvePlugin.resolveId` 命中 `three`，rolldown 因此按**原始 id** 写 `import * as THREE from "three"` —— 裸标识符，浏览器（没有 import map）直接抛 `Failed to resolve module specifier "three"`，整条 3D Studio 模块图加载失败，舞台 iframe 表现为「画布一片空白、引擎连引导都没开始」。 */
          paths: (id) => (id === 'three' ? THREE_VENDOR : id),
          entryFileNames: 'static/assets/[name]-[hash].js',
          chunkFileNames: (chunk) => `static/assets/${sanitizeChunkBaseName(chunk.name)}-[hash].js`,
          // 扁平一层（不建 js/ css/ 子目录），与商店 `assets/<name>-<hash>` 同构：同名的 js 与 css 靠扩展名区分，hash 由内容决定，不会互相覆盖。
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
              // 认证页**不单独建组**：命名组会把认证视图的共享依赖一起吞进来，变成入口的静态依赖（`index.html` 的 modulepreload 出现 128KB 的 `views-auth-*.js`，每页都下载）。路由走 `lazyView(() => import('@/views/auth/entry'))`，认证子图天然是独立动态chunk；建组反而会把它提升成静态依赖。
              {
                name: 'vendor-misc',
                test: /node_modules/,
                minSize: 20_000,
                priority: 5,
              },
              {
                /** RUM 采集入口必须自成**叶子** chunk。原正则指向已不存在的 `src/shared/utils/perf/`（结构治理后真实路径在 `src/core/perf/`，`perf-instrumentation.ts` 现名 `instrumentation.ts`、`.util` 后缀已去），按真实模块 ID 改写。 */
                name: 'perf-instrumentation',
                test: /src[\\/]core[\\/]perf[\\/](?:instrumentation\.ts|client-metrics\.ts|webgl-context-loss-guard\.ts)/,
                // 三个模块合计约 11KB：不显式置 0 会被 codeSplitting.minSize(20_000) 判成「不值得单独成 chunk」并退回兜底组，本组等于静默失效。
                minSize: 0,
                priority: 32,
              },
              {
                /** 纯 CSS 模块单独成组（vite 8.4.1 起必须）。 */
                name: 'styles',
                // 入口自己的 CSS 必须留在 `index-*.css`：`ops/ci/build_frontend_verify.sh` 直接断言这个文件名存在（入口样式表是该契约的一部分）。本组只收非入口** 的样式表，目的仅是把它们与业务模块解耦，避免被`entriesAware` 连带提升进首屏静态闭包。
                // 原有 `src/kernel/ui/` 排除分支已删：`src/kernel/` 目录在结构治理后不存在，分支匹配不到任何模块 ID，删除不改变命中范围。
                test: /^(?!.*(?:src[\\/]app[\\/])).*\.css($|\?)/,
                minSize: 0,
                // 不要把所有 CSS 合成一坨：`maxSize` 让它按体积切成多个 styles-*，懒路由的样式仍留在各自的 chunk 里按需取。
                maxSize: 40_000,
                priority: 60,
              },
              {
                /** 注册表/元数据模块自成 shared chunk（优先级高于 entriesAware 兜底组）。原正则指向已不存在的 `src/shared/`（真实路径在 `src/core/registry/`）；原先还想收的 `embed-icons` / `embed-nav-theme` / `model-label` 三个 util 已无独立模块（embed 图标并入 dashboard 的 layout 模块，model-label 已删除），对应分支一并移除。 */
                name: 'shared-registry',
                test: /src[\\/]core[\\/]registry[\\/]/,
                priority: 2,
              },
              {
                // entriesAware 兜底组：把「被多个入口共享」的模块合进 shared-* chunk。改这个值必须重跑 gate:build + 抽查 devices 路由的 chunk 图。
                name: 'shared',
                // Vite 8.4.3 起，入口 chunk 若只剩纯 import/export 会被内联并从产物中删掉（index-*.js / index-*.css 随之消失，HTML 还会把所有依赖改写成<script type="module">）。入口模块必须留在入口 chunk 里，不能被兜底组收走。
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
