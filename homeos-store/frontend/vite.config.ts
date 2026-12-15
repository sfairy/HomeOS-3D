/// <reference types="node" />
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig, type Plugin } from "vite";
// 与主应用共用的构建助手（经典 IIFE 打包、静音日志、SPA 外壳断言）见 ops/vite/build.ts。
import {
  SPA_ENTRY,
  assertSpaShellPresent,
  bundleClassicIife,
  quietLogger,
  createChunkNameAllocator,
} from "../../ops/vite/build.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const storeRoot = __dirname;
const projectRoot = path.resolve(storeRoot, "..");
//: 工作区根：构建产物统一收敛到 <repoRoot>/dist/homeos-store/，与源码树彻底分离。
const repoRoot = path.resolve(projectRoot, "..");
const frontendOutDir = path.join(repoRoot, "dist", "homeos-store", "frontend");
//: 商店走 StaticFiles 把 `/store-static` 挂到 `frontend/static`。
//: Vite 的 base 会拼在产物文件名之前，所以构建产物必须直接落在挂载根这一层：
//: `base: "/store-static/"` + `assets/...` => `/store-static/assets/...`。
//: 否则 `import()` 的 chunk 能用（相对入口解析），但 `__vite__mapDeps` 生成的
//: modulepreload 提示会落在 `/static/assets/...`，撞上 SPA catch-all 拿到 HTML。
const buildOutDir = path.join(frontendOutDir, "static");

//: 构建走挂载前缀；dev 仍在根路径提供（8806 下 `/store-static` 被代理给后端）。
const BUILD_BASE = "/store-static/";
const DEV_BASE = "/";

function htmlInputs(): Record<string, string> {
  const full = path.join(storeRoot, SPA_ENTRY);
  return fs.existsSync(full) ? { index: full } : {};
}

const storeSrc = path.join(storeRoot, "src");

//: 单个构建内已占用的 chunk 名，buildStart 清空。
//: 唯一化逻辑与主应用共用（`ops/vite/build.ts`）；基名规则仍是商店自己的。
const chunkNames = createChunkNameAllocator();

/** 共享 chunk 输出名：优先取源文件相对 ``src`` 的路径。
 *
 * 商店存在同名不同源的模块（``features/admin/catalog/ProductsView.vue`` 与
 * ``features/storefront/views/ProductsView.vue``），以及 Vite 会自加后缀去重的 ``useApi``，
 * 只取 basename 时产物会退化成 ``ProductsView-<hash>.js`` 两份、
 * ``useApi-<hash>-<hash>.js`` 双哈希。带路径后成为 ``features/admin/catalog/ProductsView-<hash>.js``
 * 与 ``features/storefront/views/ProductsView-<hash>.js``，名与源一一对应。
 */
function chunkBaseName(chunk: { name?: string; facadeModuleId?: string | null; moduleIds?: string[] }): string {
  const candidates = [chunk.facadeModuleId || "", ...(chunk.moduleIds || [])];
  for (const raw of candidates) {
    if (!raw) continue;
    const id = raw.split("?")[0];
    const rel = path
      .relative(storeSrc, id)
      .replace(/\\/g, "/")
      .replace(/\.(ts|vue|js|mjs)$/i, "");
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel;
  }
  //: 兜底 chunk（无 facade、来源在 node_modules/virtual）Vite 会把「去重哈希」直接写进 name
  //: （例：``useApi-CUWMwLLw``），此时再拼 ``-[hash]`` 就成了双哈希。剥掉这层后缀，
  //: 由输出模板统一补唯一哈希。
  const raw = (chunk.name || "chunk").replace(/[\\/]/g, "-");
  return raw.replace(/-[A-Za-z0-9_-]{8}$/, "") || raw;
}

function uniqueChunkBaseName(chunk: { name?: string; facadeModuleId?: string | null; moduleIds?: string[] }): string {
  return chunkNames.unique(chunkBaseName(chunk));
}

function classicIifePlugin(): Plugin {
  return {
    name: "homeos-store-classic-iife",
    buildStart() {
      // 每轮构建重置 chunk 名占用，避免 watch 重建沿上一轮。
      chunkNames.reset();
    },
    async closeBundle() {
      //: 构建产物根就是挂载根，auth-bootstrap.js 直接落在这里（/store-static/auth-bootstrap.js）。
      await bundleClassicIife({
        entry: path.join(storeRoot, "src/auth-bootstrap.ts"),
        outfile: path.join(buildOutDir, "auth-bootstrap.js"),
      });
    },
  };
}

/** 把 Vite 产出的 SPA 外壳收敛到挂载根之外（``frontend/index.html``）。
 *
 * 与主应用 ``dist/homeos/frontend/index.html`` 布局一致：静态挂载根是 ``frontend/static``，
 * 外壳必须留在挂载根之外，否则会作为 ``/store-static/index.html`` 被一并伺服。
 */
function placeShellPlugin(): Plugin {
  // 与主应用同款护栏：Rolldown 在 generateBundle / renderChunks 阶段失败时**不会调用
  // writeBundle**，Vite 8 的 closeBundle 包装又丢掉了 error 参数 —— 若无条件断言外壳，
  // 「构建中途失败」会被这条断言顶掉，终端里只剩一句「商店构建没有产出外壳」。
  // 只有写盘真的跑过却没留下外壳，才是产物不完整。
  let wroteBundle = false;
  return {
    name: "homeos-store-place-shell",
    buildStart() {
      wroteBundle = false;
    },
    writeBundle() {
      wroteBundle = true;
    },
    closeBundle() {
      if (!wroteBundle) return;
      // 外壳缺失 = 产物不完整（空目录 / 被中途清空），交给共用助手报出 outDir 实际内容。
      assertSpaShellPresent(buildOutDir, "商店构建没有产出外壳：通常是 htmlInputs() 没找到 frontend/index.html。");
      const from = path.join(buildOutDir, SPA_ENTRY);
      fs.mkdirSync(frontendOutDir, { recursive: true });
      //: base 已经是挂载前缀，产物里的资源引用无需再改写，直接搬走即可。
      fs.copyFileSync(from, path.join(frontendOutDir, SPA_ENTRY));
      fs.unlinkSync(from);
      const nested = path.join(buildOutDir, "pages");
      if (fs.existsSync(nested)) fs.rmSync(nested, { recursive: true, force: true });
    },
  };
}

/** 场景 CSS 的四个入口（`index.html` 逐张引用，缺一张就是整页样式走样）。 */
const SCENE_STYLES = ["fonts.css", "page.css", "scene.css", "panel.css"];

//: 与 `homeos-store/backend/src/api/page_shell.py` 的 `ROUTE_STYLES_PLACEHOLDER` 逐字一致。
const ROUTE_STYLES_PLACEHOLDER = "<!--{{ROUTE_STYLES}}-->";
//: 与 `page_shell.HOME_ROUTE_STYLES` 逐字一致（两段：延迟加载 + 无 JS 兜底）。
const HOME_ROUTE_STYLES =
  '<link rel="stylesheet" href="/store-static/store-home.css" media="print" data-defer-style>' +
  '<noscript><link rel="stylesheet" href="/store-static/store-home.css"></noscript>';

/**
 * dev 下补「首页专属样式」注入（生产由后端 `page_shell` 渲染时做）。
 *
 * ## 为什么需要
 *
 * `store-home.css`（28 KB）只被首页使用，因此它不在 `index.html` 的静态
 * `data-defer-style` 清单里，而是留一个 `<!--{{ROUTE_STYLES}}-->` 占位符，
 * 由后端按请求路径决定要不要输出。**dev 走 Vite 直出原始模板，不经过那个渲染**，
 * 于是首页拿到的是一个空注释 —— 非首页都正常，唯独首页丢掉 hero/布局样式，
 * 屏幕上是「内容都在、排版没了」。
 *
 * ## 为什么必须 `apply: "serve"`
 *
 * 构建产物里的占位符要**留到运行时**由后端按路由替换。若在 build 阶段注入，
 * `dist/index.html` 会永久带上这张表，所有路由都白付 28 KB —— 正是这次改造要避免的。
 *
 * ## 顺序
 *
 * 就地替换占位符（而不是 append 到 head 末尾）：`index.html` 里的揭幕脚本会收集
 * `link[data-defer-style]`，注入的节点必须出现在它**之前**才会被纳入同一次切 media。
 */
function devRouteStylesPlugin(): Plugin {
  return {
    name: "homeos-store-dev-route-styles",
    apply: "serve",
    transformIndexHtml(html: string, ctx: any) {
      // **必须用 `originalUrl`**：SPA 回退下每个路由的 `ctx.path` 都是 `/index.html`，
      // 拿它判断会把这张表注入到所有路由（正是这次改造要避免的 28 KB 白付）。
      // `originalUrl` 是浏览器真正请求的路径（`/products`、`/item/x`…）。
      const rawUrl = ctx?.originalUrl ?? ctx?.path ?? "/";
      const pathname = String(rawUrl).split("?")[0].split("#")[0];
      // 非首页替换成空串（与后端同口径）：占位符是构建期标记，不该漏进 view-source。
      const styles = pathname === "/" || pathname === "/index.html" ? HOME_ROUTE_STYLES : "";
      return html.replace(ROUTE_STYLES_PLACEHOLDER, styles);
    },
  };
}

/**
 * dev 下补「首次初始化跳转」（生产由后端 `pages.py` 渲染时做 302，Vite 直出外壳时不会走那段）。
 *
 * 规则与后端一致：
 * - `/`、`/admin`：库里没有管理员时 302 到 `/setup`；
 * - `/setup`：已有管理员时 302 到 `/admin`。
 *
 * 只在浏览器 HTML 导航（`Accept` 含 `text/html`）上拦截，避免误伤模块 / 资源请求；
 * 后端不可达或状态读取失败时原样放行，不阻断 dev。
 */
function devSetupRedirectPlugin(): Plugin {
  const STORE_BACKEND = "http://127.0.0.1:8802";
  return {
    name: "homeos-store-dev-setup-redirect",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== "GET" && req.method !== "HEAD") return next();
        const pathname = String(req.url || "/")
          .split("?")[0]
          .split("#")[0];
        const isAdminPath = pathname === "/admin" || pathname.startsWith("/admin/");
        if (pathname !== "/" && pathname !== "/setup" && !isAdminPath) return next();
        const accept = String(req.headers.accept || "");
        if (accept && !accept.includes("text/html")) return next();
        void (async () => {
          let initialized: boolean | null = null;
          try {
            const response = await fetch(`${STORE_BACKEND}/store/v1/setup/status`, {
              signal: AbortSignal.timeout(1500),
            });
            if (response.ok) {
              const data = (await response.json().catch(() => ({}))) as { initialized?: unknown };
              if (typeof data.initialized === "boolean") initialized = data.initialized;
            }
          } catch {
            initialized = null;
          }
          if (initialized === null) {
            next();
            return;
          }
          if (!initialized && pathname !== "/setup") {
            res.statusCode = 302;
            res.setHeader("Location", "/setup");
            res.end();
            return;
          }
          if (initialized && pathname === "/setup") {
            res.statusCode = 302;
            res.setHeader("Location", "/admin");
            res.end();
            return;
          }
          next();
        })();
      });
    },
  };
}

/**
 * 入户场景 CSS / 字体是 `packages/shared/scene/static/` 的**生成物**：`public/scene/` 不入库，
 * 由 `bun run --cwd packages/shared sync:scene` 铺出来（`build` / `dev` 脚本已代为执行）。
 *
 * 为什么必须断言：sync 没跑过时 Vite 不会报错 —— 它只是「没有文件可拷」，构建照样成功，
 * 线上则 4 个样式表全 404（页面能打开、样式全丢，只能在 network 面板里看出来）。主应用有
 * 一层匿名白名单硬门禁兜住同样的缺口（`homeos/frontend/vite.config.ts` 的
 * `finalizeBuildPlugin`），商店没有，所以这里补一条。
 */
function assertSceneStaticPlugin(): Plugin {
  return {
    name: "homeos-store-assert-scene-static",
    closeBundle() {
      const missing = SCENE_STYLES.filter((file) => !fs.existsSync(path.join(buildOutDir, "scene", file)));
      if (missing.length === 0) return;
      throw new Error(
        `场景静态资源缺失：产物里没有 ${missing.map((f) => `scene/${f}`).join("、")}。\n` +
          "它们是 packages/shared/scene/static/ 的生成物（public/scene 不入库）：" +
          "先跑 bun run --cwd ../packages/shared sync:scene（build / dev 脚本已代为执行）。",
      );
    },
  };
}

/* ------------------------------------------------------------------ *
 * 开发代理：后端启动竞态降噪
 * ------------------------------------------------------------------ */

/** 开发代理 / WebSocket 断连时的可忽略错误码（后端重启、刷新、启动竞态均属正常）。 */
const BENIGN_PROXY_ERROR_CODES = new Set(["ECONNABORTED", "ECONNRESET", "ECONNREFUSED"]);

function isBenignProxyError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return !!code && BENIGN_PROXY_ERROR_CODES.has(code);
}

/** 良性代理失败节流日志：启动竞态时最多每 15s 打一条，避免刷屏。 */
let lastBenignProxyLogAt = 0;
function logBenignProxyOnce(err: unknown): void {
  const now = Date.now();
  if (now - lastBenignProxyLogAt < 15_000) return;
  lastBenignProxyLogAt = now;
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  console.warn(`[vite] 授权商店后端暂未就绪，请稍后刷新${code ? `（${code}）` : ""}`);
}

/** 后端未就绪时回 503 JSON，避免浏览器看到含糊的 502。 */
function respondBackendUnavailable(res: unknown): void {
  const r = res as {
    headersSent?: boolean;
    writableEnded?: boolean;
    writeHead?: (code: number, headers: Record<string, string>) => void;
    end?: (body: string) => void;
  } | null;
  if (!r || r.headersSent || r.writableEnded) return;
  if (typeof r.writeHead !== "function" || typeof r.end !== "function") return;
  try {
    r.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
    r.end(
      JSON.stringify({
        statusCode: 503,
        message: "授权商店后端暂未就绪，请先运行 bun run dev:backend，稍后刷新",
      }),
    );
  } catch {
    /* 响应可能已关闭 */
  }
}

/** 各代理入口共享：良性断连不刷屏，并给出可读的 503（Vite 自带的 502 仅在响应未结束时才写）。 */
const proxyErrorHandling = {
  configure: (proxy: any) => {
    proxy.on("error", (err: any, _req: unknown, res: unknown) => {
      if (isBenignProxyError(err)) {
        logBenignProxyOnce(err);
        respondBackendUnavailable(res);
        return;
      }
      console.warn("[vite proxy error]", err?.message || err);
      respondBackendUnavailable(res);
    });
    proxy.on("proxyReqWs", (_proxyReq: unknown, _req: unknown, socket: NodeJS.EventEmitter) => {
      socket.on("error", (err: NodeJS.ErrnoException) => {
        if (isBenignProxyError(err)) return;
        console.warn("[vite ws proxy socket error]", err?.message || err);
      });
    });
  },
};

//: Vite 自带的代理错误处理器始终经 `logger.error` 打印，故良性断连必须在这一层过滤掉。
const baseLogger = quietLogger();
const customLogger: typeof baseLogger = {
  ...baseLogger,
  error(msg, options) {
    const text = String(msg);
    const err = (options as { error?: unknown } | undefined)?.error;
    const benignProxy =
      (text.includes("http proxy error") ||
        text.includes("ws proxy error") ||
        text.includes("ws proxy socket error")) &&
      (isBenignProxyError(err) || /ECONNREFUSED|ECONNRESET|ECONNABORTED/.test(text));
    if (benignProxy) {
      logBenignProxyOnce(err ?? text);
      return;
    }
    baseLogger.error(msg, options);
  },
};

export default defineConfig(({ command }) => {
  const isBuild = command === "build";
  return {
    root: storeRoot,
    base: isBuild ? BUILD_BASE : DEV_BASE,
    // 依赖预打包缓存统一落在工作区根 node_modules/.vite/homeos-store，避免项目内再长出 node_modules。
    cacheDir: path.join(repoRoot, "node_modules", ".vite", "homeos-store"),
    //: 代理错误处理见 proxyErrorHandling：良性断连节流并在 logger 层过滤，避免启动竞态刷屏。
    customLogger,
    // 构建时 outDir 就是挂载根：public 的 `static/` 子层要剥掉，否则会多出一层 static。
    publicDir: isBuild ? path.join(storeRoot, "public", "static") : path.join(storeRoot, "public"),
    resolve: {
      alias: {
        "@store": path.join(storeRoot, "src"),
        //: 共享包（<repoRoot>/packages/shared）**刻意不加 alias**：本店只从它的子路径
        //: （`@homeos/shared/components/*.vue` / `.../scene/*` / `.../utils/*`）取件，而 Vite 的
        //: 字符串 alias 是前缀匹配 —— 加一条 `"@homeos/shared": <abs>/src/index.ts` 会把子路径
        //: 也吞掉，构建静默不落盘（只在 closeBundle 报「SPA 入口缺失」）。子路径走包自己的
        //: `exports`，经工作区软链直指源码，不需要先 build 共享包。
      },
    },
    server: {
      //: 共享包在 frontend/ 之外：dev 需要显式放行，否则 /@fs/ 取共享源码直接被拒。
      fs: {
        allow: [path.join(repoRoot, "packages", "shared"), projectRoot],
      },
      //: 不写 host 时 Vite 默认 `localhost`，macOS 上会解析成 ::1 只绑 IPv6：
      //: 于是 dev.mjs 打印的 http://127.0.0.1:8806 连不上、ops/ports.mjs 的 IPv4 就绪探测
      //: 也永远超时（误报「20 秒内未进入监听态」）。显式绑回环 IPv4；`bun run dev --lan`
      //: 由 dev.mjs 传 `--host 0.0.0.0` 覆盖，不受影响。
      host: "127.0.0.1",
      port: 8806,
      strictPort: true,
      proxy: {
        "/store/v1": { target: "http://127.0.0.1:8802", changeOrigin: false, ...proxyErrorHandling },
        "/store-admin/v1": { target: "http://127.0.0.1:8802", changeOrigin: false, ...proxyErrorHandling },
        "/store-appearance.css": { target: "http://127.0.0.1:8802", changeOrigin: true, ...proxyErrorHandling },
        "/v2": { target: "http://127.0.0.1:8802", changeOrigin: true, ...proxyErrorHandling },
        "/store-static": { target: "http://127.0.0.1:8802", changeOrigin: true, ...proxyErrorHandling },
        "/healthz": { target: "http://127.0.0.1:8802", changeOrigin: true, ...proxyErrorHandling },
        "/fonts": { target: "http://127.0.0.1:8802", changeOrigin: true, ...proxyErrorHandling },
      },
    },
    build: {
      outDir: buildOutDir,
      emptyOutDir: true,
      sourcemap: false,
      chunkSizeWarningLimit: 800,
      rollupOptions: {
        input: htmlInputs(),
        output: {
          entryFileNames: "assets/[name]-[hash].js",
          chunkFileNames: (chunk) => `assets/${uniqueChunkBaseName(chunk)}-[hash].js`,
          assetFileNames: "assets/[name]-[hash][extname]",
        },
      },
    },
    // 模板里的资源一律写运行时绝对路径（/store-static/...），不参与打包解析。
    plugins: [
      vue({ template: { transformAssetUrls: false } }),
      devSetupRedirectPlugin(),
      placeShellPlugin(),
      devRouteStylesPlugin(),
      classicIifePlugin(),
      assertSceneStaticPlugin(),
    ],
  };
});
