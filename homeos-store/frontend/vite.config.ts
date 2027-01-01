/// <reference types="node" />
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig, type Plugin } from "vite";
// 与主应用共用的构建助手（经典 IIFE 打包、静音日志、SPA 外壳断言）见 ops/build/vite/build.ts。
import {
  SPA_ENTRY,
  assertSpaShellPresent,
  bundleClassicIife,
  quietLogger,
  createChunkNameAllocator,
} from "../../ops/build/vite/build.ts";
import { stampStoreShellResourceUrls } from "../../ops/build/vite/resource-version.ts";
import { isBenignProxyError, logBenignProxyOnce } from "../../ops/shared/vite-proxy.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const storeRoot = __dirname;
const projectRoot = path.resolve(storeRoot, "..");
// : 工作区根：构建产物统一收敛到 <repoRoot>/dist/homeos-store/，与源码树彻底分离。
const repoRoot = path.resolve(projectRoot, "..");
const frontendOutDir = path.join(repoRoot, "dist", "homeos-store", "frontend");
// 商店 backend 把 /store-static 挂到 frontend/static；base 拼在产物文件名之前，所以产物必须直接落在挂载根（否则 modulepreload 会写 /static/assets/... 撞上 SPA catch-all）
const buildOutDir = path.join(frontendOutDir, "static");

// : 构建走挂载前缀；dev 仍在根路径提供（8806 下 `/store-static` 被代理给后端）。
const BUILD_BASE = "/store-static/";
const DEV_BASE = "/";

function htmlInputs(): Record<string, string> {
  const full = path.join(storeRoot, SPA_ENTRY);
  if (!fs.existsSync(full)) {
    throw new Error(`商店 SPA 外壳不存在：${full}（检查部署目录是否完整）`);
  }
  return { index: full };
}

const storeSrc = path.join(storeRoot, "src");

// : 单个构建内已占用的 chunk 名，buildStart 清空。: 唯一化逻辑与主应用共用（`ops/build/vite/build.ts`）；基名规则仍是商店自己的。
const chunkNames = createChunkNameAllocator();

/** 共享 chunk 输出名：优先取源文件相对 src 的路径。商店有同名不同源（features/admin/catalog/ProductsView.vue vs features/storefront/views/ProductsView.vue），以及 Vite 自加后缀去重的 useApi，只取 basename 会退化成同名或双哈希。 */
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
  // 兜底 chunk（无 facade、来源 node_modules/virtual）Vite 会把「去重哈希」写进 name（例 useApi-CUWMwLLw），此时再拼 -[hash] 就成双哈希。剥掉这层后缀，由输出模板统一补唯一哈希。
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
      // : 构建产物根就是挂载根，auth-bootstrap.js 直接落在这里（/store-static/auth-bootstrap.js）。
      const outfile = path.join(buildOutDir, "auth-bootstrap.js");
      await bundleClassicIife({
        entry: path.join(storeRoot, "src/app/bootstrap/auth-bootstrap.ts"),
        outfile,
      });
      if (!fs.existsSync(outfile)) {
        throw new Error(`商店经典 IIFE 未产出：${outfile}`);
      }
    },
  };
}

/** 把 SPA 外壳搬到挂载根之外（frontend/index.html），与主应用布局一致。护栏：Rolldown generateBundle/renderChunks 失败时**不会**调 writeBundle，Vite 8 closeBundle 又丢 error 参数，无条件断言会把「构建中途失败」顶成「外壳缺失」。 */
function placeShellPlugin(): Plugin {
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
      // : base 已经是挂载前缀，产物里的资源引用无需再改写，直接搬走即可。
      fs.copyFileSync(from, path.join(frontendOutDir, SPA_ENTRY));
      fs.unlinkSync(from);
      const nested = path.join(buildOutDir, "pages");
      if (fs.existsSync(nested)) fs.rmSync(nested, { recursive: true, force: true });
    },
  };
}

/** 兼容静态 URL 的样式产物：源文件收口在 src/styles/**，构建期写到 /store-static/*.css。 */
const COMPAT_STYLES: Array<{ source: string; output: string }> = [
  { source: "src/styles/design-tokens.css", output: "design-tokens.css" },
  { source: "src/styles/touch-a11y.css", output: "touch-a11y.css" },
  { source: "src/styles/theme/site.css", output: "theme.css" },
  { source: "src/styles/pages/admin.css", output: "admin.css" },
  { source: "src/styles/pages/store-shell.css", output: "store-shell.css" },
  { source: "src/styles/pages/store.css", output: "store.css" },
  { source: "src/styles/pages/store-home.css", output: "store-home.css" },
];

function inlineCssImports(filePath: string, seen = new Set<string>()): string {
  const resolved = path.resolve(filePath);
  if (seen.has(resolved)) return "";
  seen.add(resolved);
  const css = fs.readFileSync(resolved, "utf8");
  return css.replace(/^[ \t]*@import\s+["']([^"']+)["'];?[ \t]*$/gm, (line, spec: string) => {
    if (!spec.startsWith(".")) return line;
    const target = path.resolve(path.dirname(resolved), spec);
    if (!fs.existsSync(target))
      throw new Error(`样式 @import 目标不存在：${spec}（来自 ${path.relative(storeRoot, resolved)}）`);
    return inlineCssImports(target, seen);
  });
}

function compatStylesPlugin(): Plugin {
  return {
    name: "homeos-store-compat-styles",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = String(req.url || "/").split("?")[0];
        if (!pathname.startsWith("/store-static/")) return next();
        const name = pathname.slice("/store-static/".length);
        const entry = COMPAT_STYLES.find((item) => item.output === name);
        if (!entry) return next();
        res.setHeader("Content-Type", "text/css; charset=utf-8");
        res.end(inlineCssImports(path.join(storeRoot, entry.source)));
      });
    },
    closeBundle() {
      if (!fs.existsSync(buildOutDir)) return;
      for (const entry of COMPAT_STYLES) {
        const output = path.join(buildOutDir, entry.output);
        fs.writeFileSync(output, inlineCssImports(path.join(storeRoot, entry.source)), "utf8");
      }
    },
  };
}

/** 场景 CSS 的四个入口（`index.html` 逐张引用，缺一张就是整页样式走样）。 */
const SCENE_STYLES = ["fonts.css", "page.css", "scene.css", "panel.css"];

// : 与 `homeos-store/backend/api/bootstrap/page_shell.py` 的 `ROUTE_STYLES_PLACEHOLDER` 逐字一致。
const ROUTE_STYLES_PLACEHOLDER = "<!--{{ROUTE_STYLES}}-->";
// : 与 `page_shell.HOME_ROUTE_STYLES` 逐字一致（两段：延迟加载 + 无 JS 兜底）。
const HOME_ROUTE_STYLES =
  '<link rel="stylesheet" href="/store-static/store-home.css" media="print" data-defer-style data-critical-style>' +
  '<noscript><link rel="stylesheet" href="/store-static/store-home.css"></noscript>';
// : 后台专属样式按路由注入，与 `page_shell.ADMIN_ROUTE_STYLES` 逐字一致。
const ADMIN_ROUTE_STYLES =
  '<link rel="stylesheet" href="/store-static/admin.css" media="print" data-defer-style data-critical-style data-admin-stylesheet="1">' +
  '<noscript><link rel="stylesheet" href="/store-static/admin.css"></noscript>';

/** dev 下补首页专属样式注入（生产由后端 page_shell 按路由渲染）。必须用 originalUrl 判断（SPA 回退下 ctx.path 都是 /index.html），就地替换才能落在揭幕脚本之前。 */
function devRouteStylesPlugin(): Plugin {
  return {
    name: "homeos-store-dev-route-styles",
    apply: "serve",
    transformIndexHtml(html: string, ctx: any) {
      // originalUrl 是浏览器真正请求的路径；用 ctx.path 会把这张表注入所有路由
      const rawUrl = ctx?.originalUrl ?? ctx?.path ?? "/";
      const pathname = String(rawUrl).split("?")[0].split("#")[0];
      const normalized = pathname.replace(/\/+$/, "") || "/";
      // 非首页/后台替换成空串（与后端同口径）：占位符不该漏进 view-source
      const styles =
        pathname === "/" || pathname === "/index.html"
          ? HOME_ROUTE_STYLES
          : normalized === "/admin" || normalized.startsWith("/admin/")
            ? ADMIN_ROUTE_STYLES
            : "";
      const withStyles = html.replace(ROUTE_STYLES_PLACEHOLDER, styles);
      // dev 下 `/store-static` 代理到后端产物，CSS 内资源 URL 已带构建期 `?v=`；外壳里的预载 URL
      // 也要补同一份版本，否则预载与 @font-face 被当成两个资源，控制台报 preloaded but not used。
      return stampStoreShellResourceUrls(withStyles, frontendOutDir);
    },
  };
}

/** 路由级 chunk 清单：首屏入口不直接 import 的页面，由后端按路径注入 modulepreload。 */
const ROUTE_PRELOAD_ENTRIES: Record<string, string> = {
  home: path.join(storeSrc, "modules/storefront/home/views/HomeView.vue"),
  auth: path.join(storeSrc, "modules/storefront/auth/views/AuthView.vue"),
  products: path.join(storeSrc, "modules/storefront/catalog/views/ProductsView.vue"),
  item: path.join(storeSrc, "modules/storefront/catalog/views/ItemView.vue"),
  account: path.join(storeSrc, "modules/storefront/account/views/AccountView.vue"),
  referrals: path.join(storeSrc, "modules/storefront/account/views/ReferralsView.vue"),
};

/**
 * 构建期生成 route-preloads.json：把路由懒加载入口 chunk 及其静态依赖收集成按组清单，
 * 交给商店后端 `page_shell.py` 在对应 HTML 路由里注入 `<link rel="modulepreload">`。
 */
function routePreloadPlugin(): Plugin {
  return {
    name: "homeos-store-route-preloads",
    apply: "build",
    writeBundle(options, bundle) {
      const outDir = options.dir ? path.resolve(options.dir) : buildOutDir;
      const chunks = Object.entries(bundle).filter(([, item]) => item.type === "chunk");
      const normalize = (raw: string) => path.resolve(raw.split("?")[0]);

      const findEntryChunk = (entryPath: string) => {
        const found = chunks.find(([, item]) => {
          const facade = (item as { facadeModuleId?: string | null }).facadeModuleId;
          return Boolean(facade && normalize(facade) === path.resolve(entryPath));
        });
        return found?.[1] as (typeof chunks)[number][1] | undefined;
      };

      const collectUrls = (chunk: any, seen: Set<string>): string[] => {
        if (seen.has(chunk.fileName)) return [];
        seen.add(chunk.fileName);
        const urls = [`${BUILD_BASE}${chunk.fileName}`];
        for (const imported of chunk.imports || []) {
          const dependency = bundle[imported];
          if (dependency && dependency.type === "chunk") urls.push(...collectUrls(dependency, seen));
        }
        return urls;
      };

      const groups: Record<string, string[]> = {};
      for (const [group, entryPath] of Object.entries(ROUTE_PRELOAD_ENTRIES)) {
        const entryChunk = findEntryChunk(entryPath);
        if (!entryChunk) {
          throw new Error(
            `route-preloads：未找到 ${group} 入口 chunk（${path.relative(storeRoot, entryPath)}），路由分包可能失效`,
          );
        }
        groups[group] = collectUrls(entryChunk, new Set());
      }
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, "route-preloads.json"), JSON.stringify(groups, null, 2) + "\n", "utf8");
    },
  };
}

/** dev 下补首次初始化跳转（生产由后端 pages.py 做 302，Vite 直出外壳时不会走那段）。 */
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

/** 入户场景 CSS/字体是 packages/shared/assets/scene/static 生成物（public/scene 不入库，由 sync:scene 铺）。必须断言：sync 没跑过 Vite 不会报错——构建照样成功，线上 4 个样式表全 404。 */
function assertSceneStaticPlugin(): Plugin {
  return {
    name: "homeos-store-assert-scene-static",
    closeBundle() {
      const missing = SCENE_STYLES.filter((file) => !fs.existsSync(path.join(buildOutDir, "scene", file)));
      if (missing.length === 0) return;
      throw new Error(
        `场景静态资源缺失：产物里没有 ${missing.map((f) => `scene/${f}`).join("、")}。\n` +
          "它们是 packages/shared/assets/scene/static/ 的生成物（public/scene 不入库）：" +
          "先跑 bun run --cwd ../packages/shared sync:scene（build / dev 脚本已代为执行）。",
      );
    },
  };
}

// 开发代理：后端启动竞态降噪

const BACKEND_UNAVAILABLE_HINT = "授权商店后端暂未就绪，请先运行 bun run dev:backend，稍后刷新";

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
        message: BACKEND_UNAVAILABLE_HINT,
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
        logBenignProxyOnce(err, BACKEND_UNAVAILABLE_HINT);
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

// : Vite 自带的代理错误处理器始终经 `logger.error` 打印，故良性断连必须在这一层过滤掉。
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
      logBenignProxyOnce(err ?? text, BACKEND_UNAVAILABLE_HINT);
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
    // : 代理错误处理见 proxyErrorHandling：良性断连节流并在 logger 层过滤，避免启动竞态刷屏。
    customLogger,
    // 构建时 outDir 就是挂载根：public 的 `static/` 子层要剥掉，否则会多出一层 static。
    publicDir: isBuild ? path.join(storeRoot, "public", "static") : path.join(storeRoot, "public"),
    resolve: {
      alias: {
        "@store": path.join(storeRoot, "src"),
        // 共享包（<repoRoot>/packages/shared）**刻意不加 alias**：本店只从它的子路径: （`@homeos/shared/components/*.vue` / `.../scene/*` / `.../utils/*`）取件，而 Vite 的: 字符串 alias 是前缀匹配 —— 加一条 `"@homeos/shared": <abs>/src/index.ts` 会把子路径: 也吞掉，构建静默不落盘（只在 closeBundle 报「SPA 入口缺失」）。
      },
    },
    server: {
      // : 共享包在 frontend/ 之外：dev 需要显式放行，否则 /@fs/ 取共享源码直接被拒。
      fs: {
        allow: [path.join(repoRoot, "packages", "shared"), projectRoot],
      },
      // : 不写 host 时 Vite 默认 `localhost`，macOS 上会解析成 ::1 只绑 IPv6：: 于是 dev.mjs 打印的 http://127.0.0.1:8806 连不上、ops/dev/ports.mjs 的 IPv4 就绪探测: 也永远超时（误报「20 秒内未进入监听态」）。显式绑回环 IPv4；`bun run dev --lan` : 由 dev.mjs 传 `--host 0.0.0.0` 覆盖，不受影响。
      host: "127.0.0.1",
      port: 8806,
      strictPort: true,
      proxy: {
        "/store/v1": { target: "http://127.0.0.1:8802", changeOrigin: false, ...proxyErrorHandling },
        "/store-admin/v1": { target: "http://127.0.0.1:8802", changeOrigin: false, ...proxyErrorHandling },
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
      routePreloadPlugin(),
      classicIifePlugin(),
      assertSceneStaticPlugin(),
      compatStylesPlugin(),
    ],
  };
});
