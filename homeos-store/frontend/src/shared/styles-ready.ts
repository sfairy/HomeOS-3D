import { versionedAssetUrl } from "@homeos/shared/utils/asset-version";

/** 内联脚本置位的就绪属性（`html[data-styles-ready="1"]`）。 */
const READY_ATTR = "data-styles-ready";

/** 内联脚本揭幕成功后派发的事件名。 */
const READY_EVENT = "hos:styles-ready";

/** 首屏样式表硬上限的默认值；实际值由服务端注入到 html[data-styles-timeout-ms]，与内联脚本共用同一份。 */
const DEFAULT_STYLES_TIMEOUT_MS = 8000;

/** 读取服务端/模板注入的首屏样式超时上限。 */
function stylesTimeoutMs(): number {
  if (typeof document === "undefined") return DEFAULT_STYLES_TIMEOUT_MS;
  const parsed = Number.parseInt(document.documentElement.getAttribute("data-styles-timeout-ms") || "", 10);
  return parsed > 0 ? parsed : DEFAULT_STYLES_TIMEOUT_MS;
}

/** 后台样式表同样给一个上限：它只影响后台首屏，不能拖住整个 SPA。 */
const ADMIN_STYLES_TIMEOUT_MS = 3000;

/** 后台样式表的 `<link>` 选择器（App.vue 与本模块共用同一个标记）。 */
const ADMIN_SELECTOR = "link[data-admin-stylesheet]";

/** 首屏样式是否已经揭幕。 */
function isStylesReady(): boolean {
  return document.documentElement.getAttribute(READY_ATTR) === "1";
}

/**
 * 等首屏样式揭幕。
 *
 * 三种出口：已经就绪（同步 resolve）、事件到达、超时（与内联脚本共用 data-styles-timeout-ms）。**永不 reject**。
 * 已就绪时会多等一个渲染帧：内联脚本置位与样式生效在同一帧内，若立刻揭遮罩，
 * 有可能先看到一帧「遮罩没了但样式还没算」。
 */
export function waitForDeferredStyles(): Promise<void> {
  if (typeof document === "undefined") return Promise.resolve();
  const ready = new Promise<void>((resolve) => {
    if (isStylesReady()) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      document.removeEventListener(READY_EVENT, finish);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, stylesTimeoutMs());
    document.addEventListener(READY_EVENT, finish);
  });
  return ready.then(nextFrame);
}

/** 一个渲染帧；无 rAF 的环境（老 Safari / 测试）退化成 setTimeout 0。 */
export function nextFrame(): Promise<void> {
  if (typeof requestAnimationFrame !== "function") {
    return new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * 等入户面板的入场过渡收敛（EntryShell 的 .hos-panel.hos-rise，约 180ms）。
 *
 * 这是揭掉 #store-boot-shell 的第 4 个前置条件：遮罩一撤，用户看到的第一帧就该是
 * **最终态**。若在面板还处于 @starting-style 的 opacity:0 / translate(0,6px) 时撤壳，
 * 首屏会再演一次「面板整体淡入 + 上移」—— 与遮罩消失叠在一起，就是商店登录 / 注册
 * 那一下闪。判定直接读 computed opacity，不绑定具体过渡时长与实现细节。
 *
 * 没有面板（非入户页）或没有 document 时立即 resolve；超时也 resolve，**永不 reject**：
 * 首屏不能因为一段入场动画把遮罩锁死。
 */
export async function waitForEntrySettled(maxMs = 320): Promise<void> {
  if (typeof document === "undefined") return;
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const panel = document.querySelector<HTMLElement>(".hos-panel");
    if (!panel) return;
    if (Number.parseFloat(getComputedStyle(panel).opacity) >= 0.99) return;
    await nextFrame();
  }
}

/**
 * 确保后台样式表已加载并可写。
 *
 * @returns 已就绪 / 加载失败 / 3s 超时都 resolve
 */
export function ensureAdminStylesheet(): Promise<void> {
  if (typeof document === "undefined") return Promise.resolve();
  let link = document.head.querySelector<HTMLLinkElement>(ADMIN_SELECTOR);
  if (!link) {
    link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = versionedAssetUrl("/store-static/admin.css");
    link.dataset.adminStylesheet = "1";
    document.head.appendChild(link);
  }
  if (link.sheet) return Promise.resolve();
  const el = link;
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.removeEventListener("load", finish);
      el.removeEventListener("error", finish);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, ADMIN_STYLES_TIMEOUT_MS);
    el.addEventListener("load", finish);
    el.addEventListener("error", finish);
  });
}

/** 摘掉后台样式表（离开后台区域时调用；App.vue 的 route watcher 负责）。 */
export function releaseAdminStylesheet(): void {
  document.head.querySelector<HTMLLinkElement>(ADMIN_SELECTOR)?.remove();
}

/** 当前页面是否是后台路由（`main.ts` 首屏门控要用）。 */
export function needsAdminStyles(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}
