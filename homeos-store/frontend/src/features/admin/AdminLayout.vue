<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
  type Component,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import SceneStage from "@store/shared/SceneStage.vue";
import DeckTiles from "@store/shared/DeckTiles.vue";
import EntryShell from "@homeos/shared/components/EntryShell.vue";
import PasswordField from "@homeos/shared/components/PasswordField.vue";
import AdjustDialog from "@store/features/admin/AdjustDialog.vue";
import PurgeDialog from "@store/features/admin/PurgeDialog.vue";
import RefundDialog from "@store/features/admin/RefundDialog.vue";
import PanelHead from "@store/features/admin/PanelHead.vue";
import { useAdminStore } from "@store/features/admin/admin";
import { api, onAdminUnauthorized } from "@store/shared/api/http";
import { errorMessage } from "@store/shared/store-types";
import { localZoneLabel } from "@store/features/admin/format";
import { useToastStore } from "@store/shared/toast";
import { isPasswordPolicyCompliant, PASSWORD_POLICY_MESSAGE } from "@homeos/shared/security/password-policy";
import { versionedAssetUrl } from "@homeos/shared/utils/asset-version";

/**
 * 关掉属性自动继承。
 *
 * 路由表用 `props: true` 挂载本组件（`/admin/:page?/:tab?`），`<RouterView>` 还会再附
 * 一个 devtools 用的 `onVnodeUnmounted`，这些都会落进 `attrs`。但本组件模板是**多根**
 * （引导壳 / 登录屏 / 工作台 / 三个弹窗平级），没有唯一的根节点可以挂，Vue 只能打一条
 * `Extraneous non-props attributes (page, tab) ... could not be automatically inherited`。
 *
 * 关掉继承没有副作用：`page` / `tab` 本来就从 `route.params` 读（见 `activePage`），
 * 父级（`App.vue` 的裸 `<router-view />`）也不透传任何 class / style。
 */
defineOptions({ inheritAttrs: false });

const brandMarkSrc = versionedAssetUrl("/store-static/homeos-mark-light.svg");

interface NavItem {
  page: string;
  label: string;
  paths: string[];
}
interface NavGroup {
  key: string;
  domain: string;
  label: string;
  items: NavItem[];
}

const GROUPS: NavGroup[] = [
  {
    key: "operations",
    domain: "operations",
    label: "业务运营",
    items: [
      {
        page: "overview",
        label: "概览",
        paths: ["M3 3h7.4v7.4H3z", "M13.6 3h7.4v7.4h-7.4z", "M3 13.6h7.4v7.4H3z", "M13.6 13.6h7.4v7.4h-7.4z"],
      },
      { page: "orders", label: "订单", paths: ["M5 3h14v18H5z", "M9 8.5h6M9 12.5h6M9 16.5h3.5"] },
      {
        page: "withdrawals",
        label: "提现审核",
        paths: ["M3 8.2A2.7 2.7 0 0 1 5.7 5.5H18a2 2 0 0 1 2 2v1", "M3 8.2h18v10.8H3z"],
      },
    ],
  },
  {
    key: "catalog",
    domain: "catalog",
    label: "商品营销",
    items: [
      {
        page: "products",
        label: "商品",
        paths: ["M12 3.2 20.3 7.5v9L12 20.8 3.7 16.5v-9z", "M3.7 7.5 12 11.8l8.3-4.3M12 11.8v9"],
      },
      {
        page: "coupons",
        label: "优惠码",
        paths: [
          "M3.6 12.7V4.7a1.1 1.1 0 0 1 1.1-1.1h8l7.7 7.7a1.6 1.6 0 0 1 0 2.2l-6.7 6.7a1.6 1.6 0 0 1-2.2 0z",
          "M8.1 8.1h.01",
        ],
      },
    ],
  },
  {
    key: "licensing",
    domain: "licensing",
    label: "授权用户",
    items: [
      {
        page: "licenses",
        label: "激活码",
        paths: ["M8.2 12a4.3 4.3 0 1 0 0-.01", "M12.5 12H20M17.4 12v3.3M20 12v2.5"],
      },
      { page: "bindings", label: "设备绑定", paths: ["M3 4.6h18v12H3z", "M9 20h6M12 16.6V20"] },
      {
        page: "accounts",
        label: "账号",
        paths: [
          "M9.4 8.4a3.5 3.5 0 1 0 0-.01",
          "M3.5 19.6c0-3.3 2.6-5.5 5.9-5.5s5.9 2.2 5.9 5.5",
          "M16.6 5.3a3.5 3.5 0 0 1 0 6.2M17.6 14.3c2 .8 3.4 2.5 3.4 4.7",
        ],
      },
    ],
  },
  {
    key: "records",
    domain: "data",
    label: "数据资产",
    items: [
      {
        page: "entitlements",
        label: "功能权益",
        paths: ["M12 3.4 19.4 6v6.2c0 4.3-3 7.4-7.4 8.4-4.4-1-7.4-4.1-7.4-8.4V6z", "m9.4 12 1.9 1.9 3.6-3.7"],
      },
      {
        page: "ledger",
        label: "积分流水",
        paths: ["M5 6.4h14M5 11.4h8M5 16.4h5", "M17.4 13.6a2.4 2.4 0 1 0 0 .01", "M17.4 14v2.4l1.6 1"],
      },
      {
        page: "customers",
        label: "客户档案",
        paths: [
          "M3 5h18v14H3z",
          "M9 11a2.2 2.2 0 1 0 0-.01",
          "M5.6 16.4c0-1.9 1.5-3.1 3.4-3.1s3.4 1.2 3.4 3.1",
          "M15.4 10h3M15.4 13.4h3",
        ],
      },
      { page: "diagnostics", label: "诊断数据", paths: ["M3.4 12.4h3.9l2.1-4.7 3 9.2 2-6.1 1.7 3.1h4.5"] },
    ],
  },
  {
    key: "system",
    domain: "system",
    label: "系统设置",
    items: [
      {
        page: "settings",
        label: "站点配置",
        paths: [
          "M4 7h9M18.4 7H20M4 12h3.6M13 12h7M4 17h8M17.6 17H20",
          "M15.7 4.9a2.1 2.1 0 1 0 0 .01",
          "M10.4 9.9a2.1 2.1 0 1 0 0 .01",
          "M15 14.9a2.1 2.1 0 1 0 0 .01",
        ],
      },
      {
        page: "audits",
        label: "审计日志",
        paths: ["M5 5h14v16H5z", "M9 5V3.9A1.4 1.4 0 0 1 10.4 2.5h3.2A1.4 1.4 0 0 1 15 3.9V5", "M9 11.2h6M9 15.2h4"],
      },
    ],
  },
];

const route = useRoute();
const router = useRouter();
const admin = useAdminStore();
const toast = useToastStore();

/** 面板按 `:page` 懒加载；未知 page 渲染空白。 */
const PANELS: Record<string, Component> = {
  overview: defineAsyncComponent(() => import("./OverviewView.vue")),
  products: defineAsyncComponent(() => import("./catalog/ProductsView.vue")),
  orders: defineAsyncComponent(() => import("./settlement/OrdersView.vue")),
  licenses: defineAsyncComponent(() => import("./accounts/LicensesView.vue")),
  bindings: defineAsyncComponent(() => import("./accounts/BindingsView.vue")),
  coupons: defineAsyncComponent(() => import("./catalog/CouponsView.vue")),
  withdrawals: defineAsyncComponent(() => import("./settlement/WithdrawalsView.vue")),
  accounts: defineAsyncComponent(() => import("./accounts/AccountsView.vue")),
  settings: defineAsyncComponent(() => import("./settings/SettingsView.vue")),
  audits: defineAsyncComponent(() => import("./audits/AuditsView.vue")),
  entitlements: defineAsyncComponent(() => import("./catalog/EntitlementsView.vue")),
  ledger: defineAsyncComponent(() => import("./settlement/LedgerView.vue")),
  customers: defineAsyncComponent(() => import("./accounts/CustomersView.vue")),
  diagnostics: defineAsyncComponent(() => import("./DiagnosticsView.vue")),
};

const loginEmail = ref("");
const loginPassword = ref("");
const openGroups = reactive<Record<string, boolean>>(Object.fromEntries(GROUPS.map((group) => [group.key, true])));

const pwForm = reactive({ oldPassword: "", newPassword: "", confirmPassword: "" });
const pwError = ref("");
const pwSubmitting = ref(false);
const pwDialog = ref<HTMLDialogElement | null>(null);
const mobileNavOpen = ref(false);
const navToggleRef = ref<HTMLButtonElement | null>(null);

function closeMobileNav(restoreFocus = false) {
  if (!mobileNavOpen.value) return;
  mobileNavOpen.value = false;
  if (restoreFocus) void nextTick(() => navToggleRef.value?.focus());
}

watch(
  () => route.fullPath,
  () => {
    mobileNavOpen.value = false;
  },
);

const activePage = computed(() => String(route.params.page || "overview"));
const activePanel = computed(() => PANELS[activePage.value] || null);

/**
 * 当前面板的中文名，用作页面 h1。
 *
 * 为什么需要：14 个后台面板的标题都由 `PanelHead` 渲染成 `<h2>`，而整个后台没有
 * 任何 `<h1>`（grep 为空）。读屏和文档大纲因此都从 h2 起跳，跳过了页面标题。
 * 这里补一个「每路由一个」的 sr-only h1，`PanelHead` 保持 h2 不动 —— 层级 1→2→3
 * 一次成立，也不用改 14 个面板的模板。
 * 没有 route.meta.title 可用，所以直接复用左侧导航里已有的 label，避免两处文案漂移。
 */
const activePageLabel = computed(() => {
  const page = activePage.value;
  for (const group of GROUPS) {
    const hit = group.items.find((item) => item.page === page);
    if (hit) return hit.label;
  }
  return "后台管理";
});

const unknownPage = computed(() => Boolean(route.params.page) && !activePanel.value);

function toggleGroup(key: string) {
  openGroups[key] = !openGroups[key];
}

async function submitLogin() {
  try {
    await admin.login(loginEmail.value, loginPassword.value);
    loginPassword.value = "";
    toast.push("已登录后台");
    if (!route.params.page) await router.replace("/admin/overview");
  } catch (error) {
    admin.loginError = errorMessage(error);
    toast.push(errorMessage(error), "danger");
  }
}

async function logout() {
  await admin.logout();
  await router.replace("/admin");
}

/**
 * 清空改密表单与错误。
 *
 * 打开与关闭都要清：此前只在**成功后**清，于是「取消 / Esc」关掉一个失败的尝试后
 * 再打开，输入框里还留着上次的密码、红色错误也还在 —— 看上去像刚打开就报错。
 */
function resetPasswordForm() {
  pwForm.oldPassword = "";
  pwForm.newPassword = "";
  pwForm.confirmPassword = "";
  pwError.value = "";
}

function openPasswordDialog() {
  resetPasswordForm();
  pwDialog.value?.showModal();
}

async function submitPassword() {
  if (pwSubmitting.value) return;
  pwError.value = "";
  if (!pwForm.oldPassword) {
    pwError.value = "请输入当前密码。";
    return;
  }
  if (!isPasswordPolicyCompliant(pwForm.newPassword)) {
    pwError.value = PASSWORD_POLICY_MESSAGE;
    return;
  }
  if (pwForm.newPassword !== pwForm.confirmPassword) {
    pwError.value = "两次输入的新密码不一致。";
    return;
  }
  if (pwForm.newPassword === pwForm.oldPassword) {
    pwError.value = "新密码与当前密码相同。";
    return;
  }
  pwSubmitting.value = true;
  try {
    await api("/auth/change-password", {
      method: "POST",
      body: JSON.stringify({
        oldPassword: pwForm.oldPassword,
        newPassword: pwForm.newPassword,
        confirmPassword: pwForm.confirmPassword,
      }),
    });
    toast.push("密码修改成功。其它设备上的会话已被踢出。");
    pwDialog.value?.close();
    resetPasswordForm();
  } catch (error) {
    pwError.value = errorMessage(error, "修改失败，请稍后重试。");
  } finally {
    pwSubmitting.value = false;
  }
}

watch(
  () => admin.phase,
  (phase) => {
    if (phase === "ready" && activePage.value) {
      const group = GROUPS.find((item) => item.items.some((entry) => entry.page === activePage.value));
      if (group) openGroups[group.key] = true;
    }
  },
);

onMounted(async () => {
  await admin.bootstrap();
  if (admin.phase === "ready" && !route.params.page) {
    await router.replace("/admin/overview");
  }
});

let offUnauthorized: (() => void) | null = null;
onMounted(() => {
  offUnauthorized = onAdminUnauthorized(() => admin.showLogin());
});
onBeforeUnmount(() => {
  offUnauthorized?.();
});
</script>

<template>
  <!-- 引导期：admin.css 由 App.vue 动态注入，可能还没到 —— 这里**不能**依赖它。
       改造前是 `.admin-boot`（转圈由 admin.css 上色），慢机型上会先闪一瞬裸 DOM。
       现在直接用共享入户壳画同款坞体，样式全部来自 scene/panel.css（首帧前已就位）。 -->
  <EntryShell
    v-if="admin.phase === 'boot'"
    class="hb-page-shell"
    tone="accent"
    eyebrow="Admin Console"
    secure="只读校验"
    title="正在确认管理员会话…"
    description="确认之后才进入后台工作台。这一步不写任何数据。"
  >
    <template #scene><SceneStage page="admin" /></template>
    <DeckTiles page="admin" />
  </EntryShell>

  <EntryShell
    v-else-if="admin.phase === 'login'"
    id="admin-login"
    class="hb-page-shell"
    tone="accent"
    eyebrow="Admin Console"
    secure="管理员专用"
    title="进后台，处理今天的事"
    description="商品上架、订单履约、激活码签发与设备解绑都在后台完成，请用具有管理员权限的账号登录。"
  >
    <template #scene><SceneStage page="admin" /></template>
    <DeckTiles page="admin" />
    <form class="hos-form" autocomplete="off" @submit.prevent="submitLogin">
      <div class="hos-field">
        <div class="hos-label-row"><label for="admin-login-email">管理员邮箱</label></div>
        <div class="hos-control">
          <input
            id="admin-login-email"
            v-model="loginEmail"
            type="email"
            name="email"
            placeholder="admin@example.com"
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            data-lpignore="true"
            data-1p-ignore
            data-bwignore
            required
          />
        </div>
      </div>
      <div class="hos-field">
        <div class="hos-label-row"><label for="admin-login-password">密码</label></div>
        <PasswordField
          id="admin-login-password"
          name="password"
          v-model="loginPassword"
          placeholder="请输入密码"
          required
          :describedby="admin.loginError ? 'admin-login-error' : ''"
        />
      </div>
      <p v-if="admin.loginError" id="admin-login-error" class="hos-msg is-err" role="alert">{{ admin.loginError }}</p>
      <div class="hos-actions">
        <button class="hos-btn-primary" type="submit">登录后台</button>
      </div>
    </form>
    <p class="hos-switch"><RouterLink to="/">返回商店前台</RouterLink></p>
    <template #copy>
      <div class="hos-panel__meta">
        <span>订单与退款</span>
        <i class="hos-panel__meta-sep" aria-hidden="true"></i>
        <span>激活码与绑定</span>
        <i class="hos-panel__meta-sep" aria-hidden="true"></i>
        <span>站点配置与审计</span>
      </div>
      <p>运营后台的每一步操作都会留下审计记录。</p>
    </template>
  </EntryShell>

  <div v-else class="admin-shell" @keydown.esc="closeMobileNav(true)">
    <aside class="admin-side" :class="{ 'mobile-nav-open': mobileNavOpen }">
      <div class="brand">
        <span class="brand__mark"><img :src="brandMarkSrc" alt="" /></span>
        <div class="brand__text"><strong>HomeOS</strong><small>授权商店后台</small></div>
      </div>
      <nav id="admin-nav" class="admin-nav" aria-label="后台主导航">
        <div
          v-for="group in GROUPS"
          :key="group.key"
          class="nav-group"
          :class="{ open: openGroups[group.key] }"
          :data-domain="group.domain"
        >
          <button
            :id="`admin-nav-group-${group.key}`"
            class="nav-group__toggle"
            type="button"
            :aria-expanded="openGroups[group.key]"
            :aria-controls="`admin-nav-items-${group.key}`"
            @click="toggleGroup(group.key)"
          >
            <span class="nav-group__text">{{ group.label }}</span>
            <span class="nav-badge nav-group__badge"></span>
            <svg class="nav-group__chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8.4 10.2 3.6 3.6 3.6-3.6" /></svg>
          </button>
          <div :id="`admin-nav-items-${group.key}`" class="nav-group__items">
            <div class="nav-group__items-inner">
              <RouterLink
                v-for="item in group.items"
                :key="item.page"
                class="nav-link"
                :class="{ active: activePage === item.page }"
                :aria-current="activePage === item.page ? 'page' : undefined"
                :to="`/admin/${item.page}`"
              >
                <svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                  <path v-for="(d, index) in item.paths" :key="index" :d="d" />
                </svg>
                <span class="nav-label">{{ item.label }}</span>
                <span class="nav-badge">{{ admin.navBadges[item.page] || "" }}</span>
              </RouterLink>
            </div>
          </div>
        </div>
      </nav>
      <div class="admin-side__foot">
        <div class="who">
          <span class="who__avatar" aria-hidden="true">{{ admin.initial }}</span>
          <span class="who__email">{{ admin.email }}</span>
        </div>
      </div>
    </aside>

    <main class="admin-main">
      <!-- 每个路由一个 sr-only h1，建立 1→2(→3) 的标题层级；见 activePageLabel 的注释 -->
      <h1 class="admin-sr-only">{{ activePageLabel }}</h1>
      <header class="admin-topbar">
        <div class="admin-topbar__left">
          <button
            ref="navToggleRef"
            class="admin-mobile-nav-toggle hb-button hb-button--ghost hb-button--sm"
            type="button"
            :aria-expanded="mobileNavOpen"
            aria-controls="admin-nav"
            @click="mobileNavOpen = !mobileNavOpen"
          >
            {{ mobileNavOpen ? "收起菜单" : "后台菜单" }}
          </button>
          <span class="who__avatar" aria-hidden="true">{{ admin.initial }}</span>
          <span class="admin-topbar__email">{{ admin.email }}</span>
          <span class="admin-topbar__tz">时间按 {{ localZoneLabel() }} 显示</span>
        </div>
        <div class="admin-topbar__right">
          <button type="button" class="hb-button hb-button--ghost hb-button--sm" @click="openPasswordDialog">修改密码</button>
          <RouterLink
            class="hb-button hb-button--ghost hb-button--sm"
            to="/"
            target="_blank"
            rel="noreferrer"
            aria-label="查看商店（新窗口打开）"
          >查看商店</RouterLink>
          <button type="button" class="hb-button hb-button--ghost hb-button--sm" @click="logout">退出登录</button>
        </div>
      </header>

      <!--
        `:id` 由这里下发而不是写在各视图里：14 个视图的根都是单个 `<section class="admin-panel">`，
        Vue 会把非 prop 属性落到根元素上，于是 `admin.css` 里那 72 条 `#panel-*` 选择器
        （面板编号 `/03`、站点配置三列、每张表的列宽）才真正命中。此前这些选择器**全部悬空**。
      -->
      <component :is="activePanel" v-if="activePanel" :key="activePage" :id="'panel-' + activePage" />

      <!-- 未知 `:page`：不再渲染空白主区域（见 `unknownPage` 的注释）。 -->
      <section v-else-if="unknownPage" class="admin-panel active" data-domain="system" data-unknown-page>
        <PanelHead
          title="没有这个面板"
          desc="地址里的页面不在后台导航里，可能是链接过期或面板已改名。"
          domain="system"
        />
        <div class="hb-card">
          <RouterLink class="hb-button hb-button--primary hb-button--sm" to="/admin/overview">
            回到概览
          </RouterLink>
        </div>
      </section>
    </main>

    <dialog
      ref="pwDialog"
      class="confirm-dialog"
      aria-labelledby="pw-dialog-title"
      aria-describedby="pw-dialog-desc"
      @cancel.prevent="pwDialog?.close()"
      @close="resetPasswordForm"
    >
      <form @submit.prevent="submitPassword">
      <div class="confirm-dialog__body">
        <div class="confirm-dialog__icon" aria-hidden="true">🔒</div>
        <h2 id="pw-dialog-title">修改密码</h2>
        <p id="pw-dialog-desc">改密后会踢掉其它设备上的登录会话，只保留当前这个。</p>
        <label class="hb-field">
          <span>当前密码</span>
          <input v-model="pwForm.oldPassword" class="hb-input" type="password" autocomplete="current-password" placeholder="请输入当前密码" />
        </label>
        <label class="hb-field">
          <span>新密码（至少 8 位，含字母与数字）</span>
          <input v-model="pwForm.newPassword" class="hb-input" type="password" autocomplete="new-password" placeholder="至少 8 位，含字母与数字" />
        </label>
        <label class="hb-field">
          <span>确认新密码</span>
          <input v-model="pwForm.confirmPassword" class="hb-input" type="password" autocomplete="new-password" placeholder="再次输入新密码" />
        </label>
        <div v-if="pwError" class="admin-alert" role="alert">{{ pwError }}</div>
      </div>
      <div class="confirm-dialog__actions">
        <button class="hb-button hb-button--secondary hb-button--sm" type="button" @click="pwDialog?.close()">取消</button>
        <button class="hb-button hb-button--primary hb-button--sm" type="submit" :disabled="pwSubmitting">
          {{ pwSubmitting ? "修改中…" : "确认修改" }}
        </button>
      </div>
      </form>
    </dialog>
  </div>

  <!-- 确认弹窗与栈式提示由 App.vue 统一挂载（它已经按路由切到 admin 变体），
       这里只补后台独有的两个带输入弹窗，避免同一实例被挂两遍。 -->
  <AdjustDialog />
  <PurgeDialog />
  <RefundDialog />
</template>

<style scoped>
/* 只在无障碍树里存在的 h1：视觉隐藏但保留给读屏与文档大纲 */
.admin-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
