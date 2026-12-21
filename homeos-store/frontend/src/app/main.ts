import { createApp } from "vue";
import { createPinia } from "pinia";
import { nextTick } from "vue";
import App from "./App.vue";
import router from "@store/app/router/index";
import { errorMessage } from "@store/core/model/store-types";
import { useToastStore, useStoreToast } from "@store/core/utils/toast";
import {
  ensureAdminStylesheet,
  needsAdminStyles,
  nextFrame,
  waitForDeferredStyles,
  waitForEntrySettled,
} from "@store/core/utils/styles-ready";
import "@store/core/scene/scene-depth";

const app = createApp(App);
const pinia = createPinia();
app.use(pinia);
app.use(router);

const adminToast = useToastStore(pinia);
const storeToast = useStoreToast(pinia);

function reportGlobal(kind: string, error: unknown) {
  console.error(`[store] ${kind}`, error);
  const message = errorMessage(error, "页面出现异常，请重试或刷新。");
  // 两套提示是**两棵不同的 DOM**（后台栈式 `#admin-toast` / 前台单条 `#store-toast`，后者挂在 App.vue 根上、每个页面都在），按当前区域投放，别让错误提示落到看不见的那一套里。
  if (router.currentRoute.value.path.startsWith("/admin")) adminToast.push(message, "danger");
  else storeToast.show(message, "err");
}

app.config.errorHandler = (error) => {
  reportGlobal("渲染或生命周期异常", error);
};

// 启动时挂一次的全局兜底上报（应用级单例监听），进程结束前不需要摘除。
window.addEventListener("unhandledrejection", (event) => {
  reportGlobal("未处理的 Promise 拒绝", event.reason);
});

await router.isReady();

/** 揭遮罩的四个前置条件，缺一都会让用户看见「半成品 → 成品」的重排：入户面板（.hos-panel.hos-rise）的入场过渡已收敛（见 waitForEntrySettled）—— 否则遮罩消失与面板淡入 / 上移同帧叠加，仍是一次可见的闪。 */
await waitForDeferredStyles();
if (needsAdminStyles(location.pathname)) await ensureAdminStylesheet();

app.mount("#app");

// 首屏路由已落到 DOM 后再揭掉占位壳，避免空 #app 闪帧。
await nextTick();
await nextFrame();
// 面板入场也收敛后再撤壳：遮罩消失与淡入同帧叠加，看起来仍是一次闪。
await waitForEntrySettled();
document.getElementById("store-boot-shell")?.remove();
