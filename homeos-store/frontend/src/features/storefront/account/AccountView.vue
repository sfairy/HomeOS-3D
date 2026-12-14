<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useSessionStore } from "@store/shared/session";
import { useCatalogStore } from "@store/features/storefront/catalog/store";
import { useOrderStore, orderCountdownText } from "@store/features/storefront/checkout/store";
import { useSiteStore } from "@store/shared/site";
import { useConfirmStore } from "@store/shared/confirm";
import { useStoreToast } from "@store/shared/toast";
import { api } from "@store/shared/api/http";
import { retryAfterSeconds } from "@store/shared/api/error";
import { useCooldown } from "@store/features/storefront/auth/use-cooldown";
import {
  activationCode,
  entitlementStatus,
  entitlementTarget,
  formatReleaseWait,
  isExpired,
  licensePeriod,
  licenseTitle,
  orderStatusLabel,
  releaseRemaining,
  stateText,
  stateVariant,
} from "./license-presentation";
import { errorMessage, type StoreLicense, type StoreOrder } from "@store/shared/store-types";
import { formatCents as money } from "@store/shared/money";
import { copyText } from "@store/shared/clipboard";

const router = useRouter();
const session = useSessionStore();
const catalog = useCatalogStore();
const order = useOrderStore();
const site = useSiteStore();
const confirm = useConfirmStore();
const toast = useStoreToast();

const DATE_TIME_FORMAT = new Intl.DateTimeFormat("zh-CN");
const DATE_FORMAT = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "numeric", day: "numeric" });

function formatDateTime(value: unknown): string {
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? "—" : DATE_TIME_FORMAT.format(date);
}

function formatDate(value: unknown): string {
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? "—" : DATE_FORMAT.format(date);
}

const activeTab = ref<"licenses" | "addons" | "orders">("licenses");
const releaseLicense = ref<StoreLicense | null>(null);
const releasePassword = ref("");
const releaseError = ref("");
const releaseSubmitting = ref(false);
const releaseDialog = ref<HTMLDialogElement | null>(null);
const labelLicense = ref<StoreLicense | null>(null);
const labelValue = ref("");
const labelDialog = ref<HTMLDialogElement | null>(null);
const emailDialog = ref<HTMLDialogElement | null>(null);
const emailForm = reactive({ email: "", code: "", password: "" });
const emailError = ref("");
const emailSendingCode = ref(false);
const emailSubmitting = ref(false);
const emailCooldown = useCooldown();
const now = ref(Date.now());
const loadingMore = ref(false);
/** 倒计时视觉用的 1s 心跳；只在真的需要倒计时时才启动，避免整页常驻定时器。 */
let tick: number | undefined;

function startTicker() {
  if (tick !== undefined) return;
  tick = window.setInterval(() => {
    now.value = Date.now();
  }, 1000);
}

function stopTicker() {
  if (tick === undefined) return;
  window.clearInterval(tick);
  tick = undefined;
}

const email = computed(() => session.account?.email || "—");
const accountHeading = computed(() => {
  const username = (session.account?.username || "").trim();
  if (username && email.value !== "—") return `${username} · ${email.value}`;
  return username || email.value;
});
const licenses = computed(() => session.licenses);
const activeEntitlements = computed(() => session.entitlements.filter((item) => item.active));
const orders = computed(() => session.orders);
const pendingCount = computed(() => session.pendingOrders.length);
const deployScripts = computed<Array<{ label: string; command: string }>>(() => {
  const scripts = (site.configuration?.store as { deployScripts?: unknown } | undefined)?.deployScripts;
  return Array.isArray(scripts) ? (scripts as Array<{ label: string; command: string }>) : [];
});
const addonOffers = computed(() => (session.hasPermanentLicense ? catalog.availableAddonProducts : []));
const moreOrders = computed(() => session.ordersTotal - session.ordersLoaded);

function orderCountdown(item: StoreOrder) {
  void now.value;
  return orderCountdownText(item.expiresAt);
}

const releaseSeconds = computed(() => {
  void now.value;
  return releaseRemaining(releaseLicense.value, now.value);
});

const releaseWaitText = computed(() => {
  const remaining = releaseSeconds.value;
  return remaining > 0 ? `这份授权还需等待 ${formatReleaseWait(remaining)}。` : "这份授权当前可以解绑。";
});

async function refresh() {
  await session.load().catch((error) => toast.show(errorMessage(error), "err"));
  await catalog.ensureLoaded().catch((error) => {
    // 增量包列表拉不下来 → 账号中心那一栏会空着，用户会以为没有可买的东西。
    toast.show(errorMessage(error, "增量包列表加载失败，请刷新重试。"), "err");
  });
}

/**
 * 什么时候需要 1s 心跳：
 * - 还有待支付订单且未过期（订单卡片在倒计时）；
 * - 解绑冷却弹窗开着（要每秒刷新「还需等待」与按钮禁用态）。
 * 其余时刻不启动定时器；条件变回 false 时立刻停掉。
 */
const tickerNeeded = computed(() => {
  if (releaseLicense.value) return true;
  return session.orders.some(
    (item) =>
      item.status === "pending" && Boolean(item.expiresAt) && new Date(String(item.expiresAt)).getTime() > now.value,
  );
});

watch(tickerNeeded, (needed) => (needed ? startTicker() : stopTicker()), { immediate: true });

onMounted(async () => {
  await site.load();
  await refresh();
});

onBeforeUnmount(() => stopTicker());

function switchTab(tab: "licenses" | "addons" | "orders") {
  activeTab.value = tab;
}

async function logout() {
  await session.logout();
  router.push("/user/authentication/login");
}

function openChangeEmail() {
  emailForm.email = "";
  emailForm.code = "";
  emailForm.password = "";
  emailError.value = "";
  emailDialog.value?.showModal();
}

async function sendChangeEmailCode() {
  if (emailSendingCode.value) return;
  emailError.value = "";
  const nextEmail = emailForm.email.trim();
  if (!nextEmail) {
    emailError.value = "请先填写新邮箱。";
    return;
  }
  emailSendingCode.value = true;
  try {
    const result = await api<{
      resendAfter?: number;
      delivered?: boolean;
      deliveryPending?: boolean;
      deliveryError?: string;
      deliveryMode?: string;
    }>("/verifications", {
      method: "POST",
      body: JSON.stringify({ email: nextEmail, purpose: "change_email" }),
    });
    emailCooldown.start(Number(result.resendAfter) || 120);
    if (result.deliveryPending) toast.show("验证码正在发送，请稍后查收新邮箱。");
    else if (result.delivered === true) toast.show("验证码已发送，请检查新邮箱。");
    else if (result.deliveryError) toast.show(result.deliveryError, "err");
    else toast.show(`验证码未能通过邮件发出（当前投递方式：${result.deliveryMode || "未知"}），请联系客服。`, "err");
  } catch (error) {
    const wait = retryAfterSeconds(error);
    if (wait) emailCooldown.start(wait);
    emailError.value = errorMessage(error);
  } finally {
    emailSendingCode.value = false;
  }
}

async function submitChangeEmail() {
  if (emailSubmitting.value) return;
  emailError.value = "";
  const nextEmail = emailForm.email.trim();
  const code = emailForm.code.trim();
  if (!nextEmail || !code || !emailForm.password) {
    emailError.value = "请填写新邮箱、验证码与当前登录密码。";
    return;
  }
  emailSubmitting.value = true;
  try {
    await api("/account/email", {
      method: "POST",
      body: JSON.stringify({
        email: nextEmail,
        code,
        password: emailForm.password,
      }),
    });
    emailDialog.value?.close();
    toast.show("邮箱已更新。其他登录设备需重新登录。");
    await refresh();
  } catch (error) {
    emailError.value = errorMessage(error);
  } finally {
    emailSubmitting.value = false;
  }
}

async function resendEmail(item: StoreLicense) {
  try {
    const result = await api<{
      sent?: boolean | null;
      queued?: boolean;
      email?: string;
      deliveryError?: string;
    }>(`/account/licenses/${item.activationCodeId}/email`, { method: "POST" });
    if (result.queued) toast.show(`重发请求已提交，激活码邮件会发往 ${result.email || "你的邮箱"}。`);
    else if (result.sent) toast.show(`激活码已发往 ${result.email}。`);
    else toast.show(result.deliveryError || "邮件未能发出，请稍后再试或联系客服。", "err");
  } catch (error) {
    toast.show(errorMessage(error, "重发失败，请稍后再试。"), "err");
  }
}

function openLabel(item: StoreLicense) {
  labelLicense.value = item;
  labelValue.value = item.userLabel || "";
  labelDialog.value?.showModal();
}

async function saveLabel() {
  if (!labelLicense.value) return;
  try {
    await api(`/account/licenses/${labelLicense.value.activationCodeId}/label`, {
      method: "PATCH",
      body: JSON.stringify({ label: labelValue.value.trim() || null }),
    });
    labelDialog.value?.close();
    labelLicense.value = null;
    toast.show("授权备注已保存。");
    await refresh();
  } catch (error) {
    toast.show(errorMessage(error), "err");
  }
}

async function openRelease(item: StoreLicense, event: Event) {
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true;
  const original = button.textContent;
  button.textContent = "读取解绑设置…";
  try {
    await refresh();
    const fresh = licenses.value.find((l) => l.activationCodeId === item.activationCodeId);
    if (!fresh?.device) {
      toast.show("该授权当前没有绑定设备，已刷新账号信息。");
      return;
    }
    releaseLicense.value = fresh;
    releasePassword.value = "";
    releaseError.value = "";
    releaseDialog.value?.showModal();
  } catch (error) {
    toast.show(errorMessage(error), "err");
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function submitRelease() {
  const item = releaseLicense.value;
  if (!item || !item.device || releaseSubmitting.value) return;
  if (releaseSeconds.value > 0) return;
  releaseSubmitting.value = true;
  releaseError.value = "";
  try {
    await api(`/account/licenses/${item.activationCodeId}/release`, {
      method: "POST",
      body: JSON.stringify({
        password: releasePassword.value,
        expectedBindingId: item.device.bindingId,
        expectedActivatedAt: item.device.activatedAt,
        expectedBindingVersion: item.device.bindingVersion,
      }),
    });
    releaseDialog.value?.close();
    releaseLicense.value = null;
    toast.show("设备已解绑。请回到 HomeOS 激活页，用商店购买邮箱与激活码重新激活。");
    await refresh();
  } catch (error) {
    const apiError = error as { status?: number };
    releaseError.value = errorMessage(error);
    if (apiError.status === 409) {
      releaseDialog.value?.close();
      toast.show(errorMessage(error), "err");
      await refresh();
    } else if (apiError.status === 429) {
      await refresh();
    }
  } finally {
    releaseSubmitting.value = false;
  }
}

async function payOrder(item: StoreOrder) {
  const payload = await api<{ orders?: StoreOrder[] }>("/account");
  const fresh = (payload.orders || []).find((o) => o.orderNo === item.orderNo);
  if (!fresh) {
    // 订单可能已被后台删除 / 归档：不能静默什么都不做，用户会以为按钮坏了。
    toast.show("这笔订单已不存在，请刷新页面后重试。", "err");
    await refresh();
    return;
  }
  // showPayment 会先判状态：已支付 / 已完成 / 已关闭的订单不会再把付款码弹出来。
  await order.showPayment(fresh);
}

async function archiveOrder(item: StoreOrder) {
  const ok = await confirm.confirm({
    kicker: "Clear Record",
    title: "清除这条订单记录？",
    message: "这条订单记录会从账号中心移除，账号下其他订单和授权不受影响。",
    detail: "如果之后还需要查这笔订单的金额或状态，请联系客服。",
    confirmLabel: "清除记录",
    tone: "danger",
  });
  if (!ok) return;
  try {
    await order.archiveOrder(item.orderNo || "");
  } catch (error) {
    toast.show(errorMessage(error), "err");
  }
}

async function loadMore() {
  loadingMore.value = true;
  try {
    await session.loadMoreOrders();
  } catch (error) {
    toast.show(errorMessage(error), "err");
  } finally {
    loadingMore.value = false;
  }
}

async function copyCommand(command: string) {
  // 走共享包内核（HTTP 非安全上下文会降级 execCommand），不再裸调 navigator.clipboard。
  await copyText(command);
}

async function copyActivationCode(item: StoreLicense) {
  await copyText(activationCode(item));
}
</script>

<template>
  <main class="hb-store-main" data-store-page="account">
    <div class="hb-container">
      <section class="hb-account-heading">
        <div>
          <div class="hb-account-heading__eyebrow">
            <span class="hb-kicker">My Account</span>
            <span class="hb-account-heading__path">~/account/licenses</span>
          </div>
          <h1>我的<strong>授权中心</strong></h1>
          <p>{{ accountHeading }}</p>
        </div>
        <div class="hb-account-heading__actions">
          <RouterLink class="hb-button hb-button--secondary hb-button--sm" to="/user/referrals">
            <i class="fa-duotone fa-regular fa-gift"></i> 邀请有礼
          </RouterLink>
          <button type="button" class="hb-button hb-button--secondary hb-button--sm" @click="openChangeEmail">修改邮箱</button>
          <button type="button" class="hb-button hb-button--secondary hb-button--sm" @click="logout">退出登录</button>
        </div>
      </section>

      <div class="hb-account-shell">
        <aside class="hb-account-rail">
          <nav class="hb-account-tabs" role="tablist" aria-label="账号中心分栏">
            <button type="button" class="hb-account-tabs__item" :class="{ 'is-active': activeTab === 'licenses' }" role="tab" :aria-selected="activeTab === 'licenses'" @click="switchTab('licenses')">
              <i class="fa-duotone fa-regular fa-id-card"></i>我的授权<span>{{ licenses.length }}</span>
            </button>
            <button type="button" class="hb-account-tabs__item" :class="{ 'is-active': activeTab === 'addons' }" role="tab" :aria-selected="activeTab === 'addons'" @click="switchTab('addons')">
              <i class="fa-duotone fa-regular fa-puzzle-piece"></i>增量包<span>{{ activeEntitlements.length }}</span>
            </button>
            <button type="button" class="hb-account-tabs__item" :class="{ 'is-active': activeTab === 'orders' }" role="tab" :aria-selected="activeTab === 'orders'" @click="switchTab('orders')">
              <i class="fa-duotone fa-regular fa-receipt"></i>我的订单<span>{{ orders.length }}</span>
            </button>
          </nav>
          <section class="hb-account-stats" aria-label="账号概览">
            <article class="hb-stat" data-tone="accent"><span class="hb-stat__label">我的授权</span><strong class="hb-stat__value">{{ licenses.length }}</strong></article>
            <article class="hb-stat" data-tone="aura"><span class="hb-stat__label">已购增量包</span><strong class="hb-stat__value">{{ activeEntitlements.length }}</strong></article>
            <article class="hb-stat" data-tone="eco"><span class="hb-stat__label">订单记录</span><strong class="hb-stat__value">{{ orders.length }}</strong></article>
            <article class="hb-stat" data-tone="lumen"><span class="hb-stat__label">待支付订单</span><strong class="hb-stat__value">{{ pendingCount }}</strong></article>
          </section>
        </aside>

        <div class="hb-account-content">
          <div v-show="activeTab === 'licenses'" class="hb-account-panel">
            <div class="hb-account-list">
              <article v-for="(item, index) in licenses" :key="item.activationCodeId" class="hb-account-item hb-account-item--stacked">
                <header class="hb-account-head">
                  <div class="hb-account-ident">
                    <div class="hb-account-title">
                      <h3>{{ licenseTitle(item, index, licenses.length) }}</h3>
                      <span class="hb-chip" :data-tone="stateVariant(item)">{{ stateText(item) }}</span>
                    </div>
                    <p v-if="item.userLabel">{{ item.productName }}</p>
                  </div>
                  <div class="hb-account-actions">
                    <RouterLink
                      v-if="item.validityDays && catalog.primaryProducts.length"
                      class="hb-button hb-button--primary"
                      :to="`/products?upgrade=${encodeURIComponent(item.activationCodeId)}`"
                    >升级为永久授权</RouterLink>
                    <button type="button" v-if="item.activationCode" class="hb-button hb-button--secondary" @click="resendEmail(item)">重发激活码邮件</button>
                    <button type="button" class="hb-button hb-button--secondary" @click="openLabel(item)">修改备注</button>
                    <button type="button" v-if="item.device" class="hb-button hb-button--secondary" @click="openRelease(item, $event)">解除设备绑定</button>
                  </div>
                </header>
                <div class="hb-account-body">
                  <p class="hb-account-license-code">
                    <span>激活码</span><code>{{ activationCode(item) }}</code>
                    <button
                      v-if="item.activationCode"
                      type="button"
                      class="hb-account-code-copy"
                      aria-label="复制激活码"
                      @click="copyActivationCode(item)"
                    >复制</button>
                    <small v-if="isExpired(item)" class="hb-account-code-note">试用已到期，请购买升级订单。支付完成后，原激活码将自动恢复生效。</small>
                    <small v-else-if="!item.activationCode" class="hb-account-code-note">历史激活码无法恢复完整内容，请联系管理员处理。</small>
                  </p>
                  <ul class="hb-account-facts">
                    <li><small>来源</small><span>{{ item.issuanceSourceLabel || "后台发放" }}</span></li>
                    <li><small>期限</small><span :class="{ 'is-accent': !item.validityDays }">{{ licensePeriod(item) }}</span></li>
                    <li><small>发卡时间</small><span>{{ formatDateTime(item.issuedAt) }}</span></li>
                  </ul>
                  <section v-if="item.active && deployScripts.length" class="hb-deploy" aria-label="一键部署指令">
                    <header class="hb-deploy__head">
                      <span class="hb-deploy__icon" aria-hidden="true"><i class="fa-duotone fa-regular fa-rocket-launch"></i></span>
                      <div class="hb-deploy__title"><strong>一键部署 HomeOS</strong><small>复制到服务器终端执行：下载编排文件并直接启动服务。</small></div>
                    </header>
                    <div class="hb-deploy__commands">
                      <article v-for="script in deployScripts" :key="script.command" class="hb-deploy-cmd">
                        <div class="hb-deploy-cmd__bar"><span class="hb-deploy-cmd__dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="hb-deploy-cmd__label">{{ script.label }}</span></div>
                        <div class="hb-deploy-cmd__body"><code><span class="hb-deploy-cmd__prompt">$</span> {{ script.command }}</code><button type="button" class="hb-deploy-cmd__copy" @click="copyCommand(script.command)">复制</button></div>
                      </article>
                    </div>
                    <p class="hb-deploy__hint"><i class="fa-duotone fa-regular fa-circle-info" aria-hidden="true"></i> 部署完成后回到本页，用上方的激活码完成授权。</p>
                  </section>
                </div>
                <footer class="hb-account-foot">
                  <div class="hb-account-foot-main">
                    <p class="hb-account-device">
                      <template v-if="item.device">已绑定本机（硬件指纹）· <code>{{ item.device.instanceId }}</code></template>
                      <template v-else>当前未绑定设备</template>
                    </p>
                    <p v-if="item.manuallyIssued" class="hb-account-manual-note">该授权由后台手动发放，因此没有支付订单。</p>
                  </div>
                </footer>
              </article>
              <div v-if="!licenses.length" class="hb-account-empty">账号下暂无授权。</div>
            </div>
          </div>

          <div v-show="activeTab === 'addons'" class="hb-account-panel">
            <section v-if="activeEntitlements.length" class="hb-account-section">
              <div class="hb-section-heading hb-section-heading--compact">
                <span class="hb-kicker">Add-ons</span>
                <h2>已购增量包</h2>
              </div>
              <div class="hb-account-list">
                <article v-for="item in activeEntitlements" :key="String(item.id)" class="hb-account-item hb-account-item--stacked">
                  <header class="hb-account-head">
                    <div class="hb-account-ident">
                      <div class="hb-account-title">
                        <h3>{{ item.productName }}</h3>
                        <span class="hb-chip" data-tone="success">{{ entitlementStatus(item) }}</span>
                      </div>
                      <p>{{ item.productType === "module" ? "功能增量包" : "UI 方案包" }}</p>
                    </div>
                  </header>
                  <div class="hb-account-body">
                    <ul class="hb-account-facts">
                      <li><small>附加到</small><span>{{ entitlementTarget(item, licenses) }}</span></li>
                      <li><small>有效期</small><span :class="{ 'is-accent': !item.expiresAt }">{{ item.expiresAt ? `有效至 ${formatDate(item.expiresAt)}` : "永久" }}</span></li>
                    </ul>
                  </div>
                </article>
              </div>
            </section>
            <section v-if="addonOffers.length" class="hb-account-section">
              <div class="hb-section-heading hb-section-heading--compact">
                <span class="hb-kicker">Available Add-ons</span>
                <h2>可购买增量包</h2>
              </div>
              <div class="hb-addons-grid hb-addons-grid--compact">
                <article v-for="product in addonOffers" :key="product.id" class="hb-addon-card">
                  <span class="hb-chip" data-tone="accent">{{ catalog.addonTypeLabel(product) }}</span>
                  <h3>{{ product.name }}</h3>
                  <p>{{ product.displayDescription || product.note || "购买后追加到现有激活码。" }}</p>
                  <div class="hb-addon-card__footer">
                    <strong>{{ money(product.priceCents) }}</strong>
                    <RouterLink class="hb-button hb-button--primary hb-button--sm" :to="`/item/${encodeURIComponent(product.id)}`">查看并购买</RouterLink>
                  </div>
                </article>
              </div>
            </section>
            <div v-if="!activeEntitlements.length && !addonOffers.length" class="hb-account-empty">暂无可展示的增量包。</div>
          </div>

          <div v-show="activeTab === 'orders'" class="hb-account-panel">
            <div class="hb-account-list">
              <article v-for="item in orders" :key="item.orderNo" class="hb-account-item hb-account-item--row">
                <div class="hb-account-order-main">
                  <h3>{{ item.productName }}</h3>
                  <p>订单号：{{ item.orderNo }}</p>
                  <p>{{ orderStatusLabel(item) }} · {{ money(item.amountCents) }}</p>
                  <p v-if="item.status === 'pending'" class="hb-order-countdown">
                    剩余 {{ orderCountdown(item) }}，超时后自动关闭
                  </p>
                </div>
                <div class="hb-account-order-side">
                  <span>{{ formatDate(item.createdAt) }}</span>
                  <div v-if="item.status === 'pending' && item.payment?.qrCode" class="hb-account-actions">
                    <button type="button" class="hb-button hb-button--secondary" @click="payOrder(item)">继续支付</button>
                  </div>
                  <div v-else-if="['cancelled', 'expired', 'payment_failed', 'refunded'].includes(String(item.status))" class="hb-account-actions">
                    <button type="button" class="hb-button hb-button--secondary" @click="archiveOrder(item)">清除记录</button>
                  </div>
                </div>
              </article>
              <div v-if="!orders.length" class="hb-account-empty">账号下暂无订单。</div>
            </div>
            <div v-if="moreOrders > 0" class="hb-account-more">
              <button class="hb-button hb-button--secondary" type="button" :disabled="loadingMore" @click="loadMore">
                {{ loadingMore ? "加载中…" : `加载更多订单（还有 ${moreOrders} 单）` }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <dialog ref="releaseDialog" class="hb-dialog hb-release-dialog" @cancel.prevent="releaseDialog?.close()">
      <form @submit.prevent="submitRelease">
        <div class="hb-dialog__head">
          <button type="button" class="hb-dialog__close" aria-label="关闭" @click="releaseDialog?.close()"><i class="fa-duotone fa-regular fa-xmark"></i></button>
          <span class="hb-kicker hb-kicker--plain">Device Security</span>
          <h2>解除设备绑定</h2>
        </div>
        <div class="hb-dialog__body">
          <p><span>{{ releaseLicense?.userLabel || releaseLicense?.productName }} · 设备</span> <code>{{ releaseLicense?.device?.instanceId }}</code></p>
          <p class="hb-form-hint">{{ releaseWaitText }}</p>
          <p class="hb-form-hint">解绑后原设备授权会失效。若因升级/换机出现「硬件绑定不匹配」，解绑完成后再回 HomeOS 激活页重新激活。</p>
          <label v-if="releaseSeconds <= 0" class="hb-field">
            <span>商店登录密码</span>
            <span class="hb-password-field">
              <input v-model="releasePassword" type="password" autocomplete="current-password" required />
            </span>
            <small class="hb-form-hint">请输入商店账号密码，不是 HomeOS 本机管理员密码。</small>
          </label>
          <small v-if="releaseError" class="hb-release-error hb-form-error">{{ releaseError }}</small>
        </div>
        <div class="hb-dialog__foot hb-dialog__foot--split">
          <button type="button" class="hb-button hb-button--secondary" @click="releaseDialog?.close()">取消</button>
          <button type="submit" class="hb-button hb-button--primary" :disabled="releaseSeconds > 0 || releaseSubmitting">
            {{ releaseSubmitting ? "正在解绑…" : releaseSeconds > 0 ? "冷却中" : "确认解绑" }}
          </button>
        </div>
      </form>
    </dialog>

    <dialog ref="labelDialog" class="hb-dialog hb-release-dialog" @cancel.prevent="labelDialog?.close()">
      <form @submit.prevent="saveLabel">
        <div class="hb-dialog__head">
          <button type="button" class="hb-dialog__close" aria-label="关闭" @click="labelDialog?.close()"><i class="fa-duotone fa-regular fa-xmark"></i></button>
          <span class="hb-kicker hb-kicker--plain">License Label</span>
          <h2>修改授权备注</h2>
          <p>备注只用于区分当前账号下的多份授权，不会改变激活码或设备绑定。</p>
        </div>
        <div class="hb-dialog__body">
          <label class="hb-field"><span>授权备注</span><input v-model="labelValue" type="text" maxlength="50" placeholder="例如：家里主服务器" /></label>
        </div>
        <div class="hb-dialog__foot hb-dialog__foot--split">
          <button type="button" class="hb-button hb-button--secondary" @click="labelDialog?.close()">取消</button>
          <button type="submit" class="hb-button hb-button--primary">保存</button>
        </div>
      </form>
    </dialog>

    <dialog ref="emailDialog" class="hb-dialog hb-release-dialog" @cancel.prevent="emailDialog?.close()">
      <form @submit.prevent="submitChangeEmail">
        <div class="hb-dialog__head">
          <button type="button" class="hb-dialog__close" aria-label="关闭" @click="emailDialog?.close()"><i class="fa-duotone fa-regular fa-xmark"></i></button>
          <span class="hb-kicker hb-kicker--plain">Change Email</span>
          <h2>修改绑定邮箱</h2>
          <p>验证码会发到<strong>新邮箱</strong>。当前邮箱：{{ email }}</p>
        </div>
        <div class="hb-dialog__body">
          <label class="hb-field">
            <span>新邮箱</span>
            <input v-model="emailForm.email" type="email" autocomplete="email" required placeholder="name@example.com" />
          </label>
          <div class="hb-account-actions" style="margin: 0.5rem 0 1rem">
            <button
              type="button"
              class="hb-button hb-button--secondary hb-button--sm"
              :disabled="emailCooldown.seconds.value > 0 || emailSendingCode"
              @click="sendChangeEmailCode"
            >
              {{
                emailSendingCode
                  ? "发送中…"
                  : emailCooldown.seconds.value > 0
                    ? `${emailCooldown.seconds.value} 秒后重发`
                    : "发送验证码"
              }}
            </button>
          </div>
          <label class="hb-field">
            <span>邮箱验证码</span>
            <input v-model="emailForm.code" type="text" inputmode="numeric" maxlength="12" required placeholder="验证码" />
          </label>
          <label class="hb-field">
            <span>当前登录密码</span>
            <span class="hb-password-field">
              <input v-model="emailForm.password" type="password" autocomplete="current-password" required />
            </span>
          </label>
          <small v-if="emailError" class="hb-form-error">{{ emailError }}</small>
        </div>
        <div class="hb-dialog__foot hb-dialog__foot--split">
          <button type="button" class="hb-button hb-button--secondary" @click="emailDialog?.close()">取消</button>
          <button type="submit" class="hb-button hb-button--primary" :disabled="emailSubmitting">
            {{ emailSubmitting ? "提交中…" : "确认修改" }}
          </button>
        </div>
      </form>
    </dialog>
  </main>
</template>
