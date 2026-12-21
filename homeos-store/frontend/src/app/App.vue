<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from "vue";
import { useRoute } from "vue-router";
import AdminToastHost from "@store/core/ui/AdminToastHost.vue";
import ConfirmDialog from "@store/core/ui/ConfirmDialog.vue";
import { useStoreToast } from "@store/core/utils/toast";
import { ensureAdminStylesheet, releaseAdminStylesheet } from "@store/core/utils/styles-ready";

const route = useRoute();
const storeToast = useStoreToast();

const isAdmin = computed(() => route.path === "/admin" || route.path.startsWith("/admin/"));
const isStore = computed(() => !isAdmin.value && route.path !== "/setup");

/** 后台样式表的挂/摘。挂载点与等待逻辑都搬到了 `shared/utils/styles-ready.ts`：`main.ts` 在首屏是后台路由时**先 await 它再 mount**（否则后台登录屏会先画一帧裸 DOM），这里只负责按路由增删。 */
function setAdminStylesheet(enabled: boolean) {
  if (enabled) void ensureAdminStylesheet();
  else releaseAdminStylesheet();
}

/** 后台路由使用工作区深色底；storefront 维持 index.html 的夜空色 #050912。 */
function syncThemeColor(isAdminRoute: boolean) {
  const meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) return;
  meta.content = isAdminRoute ? "#0a0f14" : "#050912";
}

function applyBodyClasses() {
  document.body.classList.toggle("hb-store-body", isStore.value);
  document.body.classList.toggle("hb-admin-body", isAdmin.value);
  syncThemeColor(isAdmin.value);
  setAdminStylesheet(isAdmin.value);
}

watch(() => route.path, applyBodyClasses, { immediate: true });

onBeforeUnmount(() => setAdminStylesheet(false));
</script>

<template>
  <router-view />
  <AdminToastHost />
  <ConfirmDialog :variant="isAdmin ? 'admin' : 'store'" />
  <!-- 轻提示挂在这里（应用根），而不是 `StoreLayout` 里：全局错误兜底（`main.ts` 的 `errorHandler` / `unhandledrejection`）在登录页、`/setup` 这些**不经过 StoreLayout** 的页面上也要能说话，否则最该报错的路径恰好没有嘴。元素位置对这层提示没有影响：`.hb-toast` 是 `position: fixed`。 -->
  <div
    id="store-toast"
    class="hb-toast"
    :class="{ show: storeToast.visible, 'is-err': storeToast.tone === 'err' }"
    :role="storeToast.tone === 'err' ? 'alert' : 'status'"
    :aria-live="storeToast.tone === 'err' ? 'assertive' : 'polite'"
    @mouseenter="storeToast.pause"
    @mouseleave="storeToast.resume"
    @focusin="storeToast.pause"
    @focusout="storeToast.resume"
  >
    <span class="hb-toast__message">{{ storeToast.message }}</span>
    <button
      v-if="storeToast.visible"
      type="button"
      class="hb-toast__close"
      aria-label="关闭提示"
      @click="storeToast.hide"
    >
      <span aria-hidden="true">×</span>
    </button>
  </div>
</template>
