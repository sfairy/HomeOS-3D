<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useSiteStore } from "@store/core/utils/site";
import { useCatalogStore } from "@store/modules/storefront/catalog/stores/store";
import { serverAuthState, useSessionStore } from "@store/core/utils/session";
import { useStoreToast } from "@store/core/utils/toast";
import { errorMessage } from "@store/core/model/store-types";
import { logAndIgnore } from "@store/core/utils/best-effort";
import { shouldProbeSession } from "@homeos/shared/utils/session-probe";
import { useOrderStore } from "@store/modules/storefront/checkout/stores/store";
// 支付 / 待支付弹窗只在打开时异步加载（含二维码与轮询逻辑），不进入商店首屏 chunk。
const PaymentDialog = defineAsyncComponent(
  () => import("@store/modules/storefront/checkout/components/PaymentDialog.vue"),
);
const PendingOrderDialog = defineAsyncComponent(
  () => import("@store/modules/storefront/checkout/components/PendingOrderDialog.vue"),
);

const site = useSiteStore();
const catalog = useCatalogStore();
const session = useSessionStore();
const order = useOrderStore();
const toast = useStoreToast();
const route = useRoute();
const router = useRouter();
const mobileNavOpen = ref(false);
const navRef = ref<HTMLElement | null>(null);
const toggleRef = ref<HTMLButtonElement | null>(null);

function closeMobileNav(restoreFocus = false) {
  mobileNavOpen.value = false;
  if (restoreFocus) nextTick(() => toggleRef.value?.focus());
}

function toggleMobileNav() {
  mobileNavOpen.value = !mobileNavOpen.value;
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!mobileNavOpen.value) return;
  const target = event.target as Node | null;
  if (!target) return;
  if (navRef.value?.contains(target) || toggleRef.value?.contains(target)) return;
  closeMobileNav();
}

function onNavEscape() {
  if (!mobileNavOpen.value) return;
  closeMobileNav(true);
}

watch(mobileNavOpen, (open) => {
  if (!open) return;
  nextTick(() => {
    navRef.value?.querySelector<HTMLElement>("a[href]")?.focus();
  });
});

watch(
  () => route.fullPath,
  () => {
    closeMobileNav();
    probeSessionAfterNavigation();
  },
);

const storePage = computed(() => (route.meta.storePage as string) || "home");
const maintenance = computed(() => site.maintenanceMode);

const navActive = computed(() => {
  const page = storePage.value;
  if (page === "home") return "home";
  if (page === "products" || page === "item") return "purchase";
  if (page === "referrals") return "referrals";
  return "account";
});

const isAdmin = computed(() => Boolean((session.account as { isAdmin?: boolean } | null)?.isAdmin));
const supportEmail = computed(() => site.supportEmail);

const PAGE_TITLES: Record<string, string> = {
  home: "",
  products: "购买授权",
  item: "商品详情",
  account: "账号中心",
  referrals: "邀请有礼",
};

const requiresAuth = computed(() => ["account", "referrals"].includes(storePage.value));

/** 切页时的会话复探。 */
const AUTH_PROBE_INTERVAL_MS = 60_000;
let lastAuthProbeAt = 0;

function probeSessionAfterNavigation() {
  if (!requiresAuth.value) return;
  if (!session.account) return;
  const now = Date.now();
  if (now - lastAuthProbeAt < AUTH_PROBE_INTERVAL_MS) return;
  lastAuthProbeAt = now;
  void session.load().catch(logAndIgnore("切页会话复探 /account"));
}

/** 首屏探针是否已经有结论：结论之前的 `account === null` 不代表「会话失效」。 */
const authSettled = ref(false);

watch([() => session.account, requiresAuth], ([current, needAuth]) => {
  // 会话在页面里失效（401 广播 → resetSession）后要回到登录页，否则账号中心会停在一堆空卡片上，用户看不出自己已经掉线。
  if (!authSettled.value || !needAuth || current) return;
  router.replace("/user/authentication/login");
});

watch(storePage, (page) => {
  const section = PAGE_TITLES[page] || "";
  document.title = section ? `${section} · ${site.siteName}` : site.siteTitle;
});

watch(maintenance, (enabled) => {
  document.body.classList.toggle("hb-maintenance-active", enabled);
});

onMounted(async () => {
  document.addEventListener("pointerdown", onDocumentPointerDown);
  // 站点配置、商品目录与会话探针互不依赖，并行发起；只剩「站点配置 → 维持模式判断」一级依赖。
  const catalogLoad = catalog.ensureLoaded().then(
    () => null,
    (error: unknown) => error,
  );
  // 服务端渲染这一页时给出的 `data-auth` 是登录态的唯一来源：guest —— 确实没有会话，不打注定 401 的 `/auth/me`；user/admin —— 有会话，探一次把账号、授权与订单读下来。
  const probe = shouldProbeSession(serverAuthState());
  const sessionLoad = probe ? session.fetchMe().catch(logAndIgnore("会话探针 /auth/me")) : Promise.resolve();
  const [, catalogError] = await Promise.all([site.load(), catalogLoad, sessionLoad]);
  if (site.announcement) toast.show(site.announcement);
  if (site.maintenanceMode) {
    document.body.classList.remove("hb-store-loading");
    return;
  }
  if (catalogError) {
    // 首屏商品目录拉不下来 = 首页看着像「没上架」，属于用户可感知，必须说话。
    toast.show(errorMessage(catalogError, "商品目录加载失败，请刷新重试。"), "err");
  }
  authSettled.value = true;
  if (requiresAuth.value && !session.account) {
    router.replace("/user/authentication/login");
    return;
  }
  document.body.classList.remove("hb-store-loading");
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown);
  // 支付轮询必须随外壳一起停：它是自续期的 `setTimeout`，离开站点页（例如点「管理后台」）后仍会继续打接口，且在订单 fulfilled 时还会 `location.assign` 把用户从后台拽回账号页。
  order.stopPaymentPolling();
});
</script>

<template>
  <div class="hb-store-shell">
    <header class="hb-topbar" @keydown.esc="onNavEscape">
      <div class="hb-container hb-topbar__inner">
        <RouterLink class="hb-brand" to="/">
          <span class="hb-brand-mark">
            <img class="hb-store-brand-mark" :src="site.logoUrl" width="21" height="21" decoding="async" alt="" />
          </span>
          <span class="hb-brand__text"><strong>HomeOS</strong><small>授权服务中心</small></span>
        </RouterLink>
        <nav
          id="navbarNav"
          ref="navRef"
          class="hb-nav"
          :class="{ 'mobile-open': mobileNavOpen }"
          aria-label="主导航"
        >
          <RouterLink
            class="hb-nav__link"
            :class="{ active: navActive === 'home' }"
            :aria-current="storePage === 'home' ? 'page' : undefined"
            data-hb-nav="home"
            to="/"
          >首页</RouterLink>
          <RouterLink
            class="hb-nav__link"
            :class="{ active: navActive === 'purchase' }"
            :aria-current="storePage === 'products' ? 'page' : undefined"
            data-hb-nav="purchase"
            to="/products"
          >购买授权</RouterLink>
          <RouterLink v-slot="{ navigate }" to="/#home-capability" custom>
            <a class="hb-nav__link hb-nav__link--anchor" data-hb-nav="capability" href="/#home-capability" @click="navigate">能力</a>
          </RouterLink>
          <RouterLink v-slot="{ navigate }" to="/#home-journey" custom>
            <a class="hb-nav__link hb-nav__link--anchor" data-hb-nav="deploy" href="/#home-journey" @click="navigate">部署</a>
          </RouterLink>
          <RouterLink
            class="hb-nav__link hb-auth-only"
            :class="{ active: navActive === 'referrals' }"
            :aria-current="storePage === 'referrals' ? 'page' : undefined"
            data-hb-nav="referrals"
            to="/user/referrals"
          >邀请有礼</RouterLink>
          <RouterLink v-if="isAdmin" class="hb-nav__link" data-hb-nav="admin" to="/admin">管理后台</RouterLink>
        </nav>
        <div class="hb-topbar__actions">
          <a
            v-if="supportEmail"
            class="hb-topbar__support"
            :href="`mailto:${supportEmail}`"
            aria-label="联系客服"
            title="联系客服"
          >
            <i class="fa-duotone fa-regular fa-envelope" aria-hidden="true"></i>
          </a>
          <RouterLink
            class="hb-button hb-button--secondary hb-button--sm hb-auth-only"
            :class="{ active: navActive === 'account' }"
            :aria-current="storePage === 'account' ? 'page' : undefined"
            to="/user/dashboard/index"
          ><i class="fa-duotone fa-regular fa-user" aria-hidden="true"></i> 我的账号</RouterLink>
          <RouterLink class="hb-button hb-button--primary hb-button--sm hb-guest-only" to="/user/authentication/login"><i class="fa-duotone fa-regular fa-right-to-bracket" aria-hidden="true"></i> 登录</RouterLink>
          <button
            ref="toggleRef"
            class="hb-store-nav-toggle"
            type="button"
            aria-controls="navbarNav"
            :aria-label="mobileNavOpen ? '收起导航' : '展开导航'"
            :aria-expanded="mobileNavOpen ? 'true' : 'false'"
            @click="toggleMobileNav"
          ><i class="fa-duotone fa-regular fa-bars" aria-hidden="true"></i></button>
        </div>
      </div>
    </header>

    <main v-if="maintenance" class="hb-maintenance-page" aria-labelledby="store-maintenance-title">
      <section class="hb-maintenance-card">
        <div class="hb-maintenance-brand">
          <span class="hb-brand-mark"><img class="hb-store-brand-mark" :src="site.logoUrl" width="21" height="21" decoding="async" alt="" /></span>
          <span><strong>{{ site.siteName }}</strong><small>授权服务中心</small></span>
        </div>
        <div class="hb-maintenance-visual" aria-hidden="true">
          <span class="hb-maintenance-orbit"></span>
          <span class="hb-maintenance-orbit hb-maintenance-orbit--inner"></span>
          <span class="hb-maintenance-icon"><i class="fa-duotone fa-regular fa-screwdriver-wrench"></i></span>
        </div>
        <span class="hb-kicker hb-kicker--plain">Service Notice</span>
        <h1 id="store-maintenance-title">商城正在维护</h1>
        <p>{{ site.maintenanceMessage }}</p>
        <div class="hb-maintenance-status"><span class="hb-dot hb-dot--idle"></span>购买与账号服务已暂时关闭</div>
        <small>给您带来不便，敬请谅解</small>
      </section>
    </main>

    <RouterView v-else />

    <PaymentDialog v-if="!maintenance && order.paymentOpen" />
    <PendingOrderDialog v-if="!maintenance && order.pendingOpen" />

    <footer v-if="!maintenance" class="hb-site-footer">
      <div class="hb-container hb-site-footer__inner">
        <div class="hb-site-footer__brand">
          <span class="hb-brand-mark"><img class="hb-store-brand-mark" :src="site.logoUrl" width="21" height="21" loading="lazy" decoding="async" alt="" /></span>
          <div>
            <strong>{{ site.siteName }}</strong>
            <p>本机自托管的全屋智能中控。授权买断，支付确认后自动发码，数据留在自己的机器上。</p>
          </div>
        </div>

        <nav class="hb-site-footer__col" aria-label="产品">
          <strong>产品</strong>
          <RouterLink to="/">首页</RouterLink>
          <RouterLink to="/products">购买授权</RouterLink>
          <RouterLink v-slot="{ navigate }" to="/#home-tiers" custom>
            <a href="/#home-tiers" @click="navigate">授权对比</a>
          </RouterLink>
          <RouterLink v-slot="{ navigate }" to="/#home-modules" custom>
            <a href="/#home-modules" @click="navigate">增量模块</a>
          </RouterLink>
        </nav>

        <nav class="hb-site-footer__col" aria-label="支持">
          <strong>支持</strong>
          <RouterLink v-slot="{ navigate }" to="/#home-journey" custom>
            <a href="/#home-journey" @click="navigate">部署流程</a>
          </RouterLink>
          <RouterLink v-slot="{ navigate }" to="/#home-assurance" custom>
            <a href="/#home-assurance" @click="navigate">常见问题</a>
          </RouterLink>
          <a v-if="supportEmail" :href="`mailto:${supportEmail}`">客服邮箱</a>
        </nav>

        <nav class="hb-site-footer__col" aria-label="账户">
          <strong>账户</strong>
          <RouterLink class="hb-guest-only" to="/user/authentication/login">登录</RouterLink>
          <RouterLink class="hb-guest-only" to="/user/authentication/register">注册</RouterLink>
          <RouterLink class="hb-auth-only" to="/user/dashboard/index">账号中心</RouterLink>
          <RouterLink class="hb-auth-only" to="/user/referrals">邀请有礼</RouterLink>
        </nav>
      </div>

      <div class="hb-container hb-site-footer__bottom">
        <span>支付结果以服务端异步通知为准</span>
        <span v-if="site.version" class="hb-mono">v{{ site.version }}</span>
      </div>
    </footer>
  </div>
</template>
