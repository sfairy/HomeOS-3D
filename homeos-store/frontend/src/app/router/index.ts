/** 路由表：前台商店、后台工作台与首次初始化。 */

import { createRouter, createWebHistory, type RouteRecordRaw } from "vue-router";
import {
  STALE_CHUNK_HINT,
  STORE_RELOAD_GUARD_KEY,
  isDynamicImportFailure,
  lazyWithStaleChunkRecovery,
} from "@homeos/shared/router/stale-chunk";
import { serverAuthState } from "@store/core/utils/session";
import { hashScrollOffset } from "@store/core/utils/hash-scroll";
// 跨域只走域根 barrel：商店布局给路由表；首页 / 认证页与后台会话态按路由懒加载。
import { StoreLayout } from "@store/modules/storefront/index";
import { resolveAdminGate } from "./admin-guard";
import { probeSetupStatus, setupTokenFromHash } from "@store/core/utils/setup-status";
import { useStoreToast } from "@store/core/utils/toast";

/** 懒加载页面统一走「重试 + 有限次整页刷新」，预算键与主应用分开。 */
const lazyPage = <T>(loader: () => Promise<T>) => lazyWithStaleChunkRecovery(loader, STORE_RELOAD_GUARD_KEY);
/** 后台 store 只在真正进入后台路由时加载，避免把 admin 域拖进商店首屏。 */
const loadAdminModule = lazyWithStaleChunkRecovery(() => import("@store/modules/admin/index"), STORE_RELOAD_GUARD_KEY);

const HomeView = lazyPage(() => import("@store/modules/storefront/home/views/HomeView.vue"));
const AuthView = lazyPage(() => import("@store/modules/storefront/auth/views/AuthView.vue"));
const ProductsView = lazyPage(() => import("@store/modules/storefront/catalog/views/ProductsView.vue"));
const ItemView = lazyPage(() => import("@store/modules/storefront/catalog/views/ItemView.vue"));
const AccountView = lazyPage(() => import("@store/modules/storefront/account/views/AccountView.vue"));
const ReferralsView = lazyPage(() => import("@store/modules/storefront/account/views/ReferralsView.vue"));

const AdminLayout = lazyPage(() => import("@store/modules/admin/shared/components/AdminLayout.vue"));
const SetupView = lazyPage(() => import("@store/modules/setup/index"));

/** 需要在挂载前就确认登录态的页面：`meta.requiresAuth`。 */
const ACCOUNT_META = { storePage: "account", requiresAuth: true };

const routes: RouteRecordRaw[] = [
  {
    path: "/",
    component: StoreLayout,
    children: [
      { path: "", name: "home", component: HomeView, meta: { storePage: "home" } },
      {
        path: "products",
        name: "products",
        component: ProductsView,
        meta: { storePage: "products" },
      },
      {
        path: "item/:productId",
        name: "item",
        component: ItemView,
        props: true,
        meta: { storePage: "item" },
      },
      {
        path: "user/dashboard/index",
        name: "account",
        component: AccountView,
        meta: ACCOUNT_META,
      },
      {
        path: "user/referrals",
        name: "referrals",
        component: ReferralsView,
        meta: { storePage: "referrals", requiresAuth: true },
      },
    ],
  },
  {
    path: "/user/authentication/:mode(login|register|forget|verify)",
    name: "auth",
    component: AuthView,
    props: true,
  },
  {
    // 后台整片区域先确认管理员会话：requiresAuth 让游客直接换页；area:"admin" 让守卫放行前跑 admin.bootstrap()，把「有 cookie 但不是管理员」也挡在 bundle 之外。
    path: "/admin/:page?/:tab?",
    name: "admin",
    component: AdminLayout,
    props: true,
    meta: { area: "admin", requiresAuth: true },
  },
  {
    path: "/setup",
    name: "setup",
    component: SetupView,
  },
  { path: "/:pathMatch(.*)*", redirect: "/" },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
  // 锚点滚动：hashScrollOffset 取目标元素 scroll-margin-top 当 top 偏移，否则 sticky 顶栏盖住区块标题。vue-router 的 el 定位不读 CSS scroll-margin-top，必须手动取。
  scrollBehavior(to) {
    if (!to.hash) return { top: 0 };
    const target = document.querySelector(to.hash);
    if (!target) return { top: 0 };
    return { el: to.hash, top: hashScrollOffset(target), behavior: "smooth" };
  },
});

/** 需要登录的页面在挂载之前拦掉。requiresAuth 只在服务端判定无会话时拦；后台 store 仅进入后台路由时才懒加载，避免首屏下载 admin 子图。 */
router.beforeEach(async (to) => {
  // /setup 状态必须第一帧确定，否则骨架跳变。守卫里 probeSetupStatus 一次，视图 setup() 同步取快照。
  if (to.name === "setup") {
    await probeSetupStatus(setupTokenFromHash(to.hash));
  }
  const meta = to.meta ?? {};
  if (meta.requiresAuth === true && serverAuthState() === "guest") {
    return { path: "/user/authentication/login", replace: true };
  }
  if (meta.area !== "admin") return true;
  const { useAdminStore } = await loadAdminModule();
  const admin = useAdminStore();
  return resolveAdminGate(to, {
    serverAuthState,
    adminPhase: () => admin.phase,
    bootstrap: () => admin.bootstrap(),
    showLogin: () => admin.showLogin(),
  });
});

/** 懒加载失败最后一道提示。lazyPage 已重试并在预算内刷新；仍失败时告诉用户「刷新即可」，否则 vue-router 静默 reject。 */
router.onError((error) => {
  if (!isDynamicImportFailure(error)) return;
  // 刷新已由 `lazyWithStaleChunkRecovery` 尝试过（有预算的话页面已经在重载）。走到这里说明没刷新或刷新后仍失败，给一条可操作的提示。
  console.warn("[store] 页面资源加载失败（多半是发版后未刷新）：", error);
  try {
    useStoreToast().show(STALE_CHUNK_HINT, "err");
  } catch {
    /* toast 宿主尚未挂载（极端早期失败）：至少控制台有记录，不阻塞渲染 */
  }
});

export default router;
