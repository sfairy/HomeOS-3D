/** 前台会话与账号数据。 */

import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api } from "@store/core/http/http";
import { onStoreUnauthorized } from "@store/core/http/http";
import type { StoreLicense, StoreOrder, StoreAccount, StoreProduct } from "@store/core/model/store-types";
import { logAndIgnore } from "@store/core/utils/best-effort";
import { clearDeckCache } from "@store/core/utils/deck-cache";
import { useStoreToast } from "@store/core/utils/toast";

interface AccountPayload {
  account?: StoreAccount;
  licenses?: StoreLicense[];
  entitlements?: Array<Record<string, unknown>>;
  orders?: StoreOrder[];
  ordersTotal?: number;
  deviceReleasePolicy?: {
    cooldownSeconds?: number;
    nextAllowedAt?: string | null;
    remainingSeconds?: number;
  };
  hasLicense?: boolean;
  hasTemporaryLicense?: boolean;
  hasPermanentLicense?: boolean;
  hasUsedTrial?: boolean;
}

export const useSessionStore = defineStore("session", () => {
  const toast = useStoreToast();
  const account = ref<StoreAccount | null>(null);
  const hasLicense = ref(false);
  const hasTemporaryLicense = ref(false);
  const hasPermanentLicense = ref(false);
  const hasUsedTrial = ref(false);

  const licenses = ref<StoreLicense[]>([]);
  const entitlements = ref<Array<Record<string, unknown>>>([]);
  const orders = ref<StoreOrder[]>([]);
  const ordersTotal = ref(0);
  const ordersLoaded = ref(0);

  const deviceReleasePolicy = ref<AccountPayload["deviceReleasePolicy"] | null>(null);

  const ownedFeatureCodes = computed(
    () =>
      new Set(
        entitlements.value
          .filter((item) => item.active)
          .map((item) => item.featureCode as string)
          .filter(Boolean),
      ),
  );

  const pendingOrders = computed(() => orders.value.filter((item) => item.status === "pending"));

  function applyAccount(payload: AccountPayload, { appendOrders = false } = {}) {
    account.value = payload.account || account.value;
    if (payload.hasLicense !== undefined) hasLicense.value = Boolean(payload.hasLicense);
    if (payload.hasTemporaryLicense !== undefined) hasTemporaryLicense.value = Boolean(payload.hasTemporaryLicense);
    if (payload.hasPermanentLicense !== undefined) hasPermanentLicense.value = Boolean(payload.hasPermanentLicense);
    if (payload.hasUsedTrial !== undefined) hasUsedTrial.value = Boolean(payload.hasUsedTrial);
    licenses.value = payload.licenses || [];
    entitlements.value = payload.entitlements || [];
    deviceReleasePolicy.value = payload.deviceReleasePolicy || null;
    const incoming = payload.orders || [];
    if (appendOrders) {
      const seen = new Set(orders.value.map((item) => item.orderNo));
      orders.value = [...orders.value, ...incoming.filter((item) => !seen.has(item.orderNo))];
    } else {
      orders.value = incoming;
    }
    ordersLoaded.value = orders.value.length;
    ordersTotal.value = Number(payload.ordersTotal ?? orders.value.length);
    // 重新拿到账号数据 = 会话是好的：允许下一次失效再提示一次
    expiredNotified = false;
    syncAuthHint();
  }

  /** 按当前 `account` 重算外壳登录态：hint cookie + `<html>` 上的类 + `data-auth`。三处必须一起写，少一处就会出现「导航说已登录、外壳说游客」这类自相矛盾的状态，进而白打一发注定 401 的探针。 */
  function syncAuthHint() {
    const current = account.value as (StoreAccount & { isAdmin?: boolean }) | null;
    setAuthHint(Boolean(current), hasPermanentLicense.value, hasTemporaryLicense.value);
    if (current) setServerAuthState(current.isAdmin ? "admin" : "user");
  }

  /** 并发加载（布局与页面同时 refresh）共用一个 /account 请求。 */
  let loading: Promise<AccountPayload> | null = null;
  /** 短时间内的重复 load()（布局探针 + 账号页挂载 + 切页复探）直接复用最近一次响应，避免连打 /account。 */
  let lastLoadedAt = 0;
  let lastPayload: AccountPayload | null = null;
  const LOAD_REUSE_MS = 2000;
  /** 登出 / 会话失效时自增：在途请求回来后若 epoch 变了，绝不能再写回旧账号数据。 */
  let sessionEpoch = 0;
  /** 「会话已失效」提示是否已经发过：多个接口同时 401 时只提示一次。 */
  let expiredNotified = false;

  // 401/403 说明服务端会话已失效。之前只有首屏探针与路由守卫处理，SPA 内切页后没人探测，账号中心一直拿内存旧数据渲染已登录，解绑/提现各弹一条错误 toast。
  onStoreUnauthorized(() => {
    // 游客态的 401 是正常的（未登录时受保护接口本来就拒绝），不当作会话失效
    if (!account.value) return;
    resetSession();
    if (expiredNotified) return;
    expiredNotified = true;
    toast.show("登录状态已失效，请重新登录。", "err");
  });

  async function loadOnce() {
    const epoch = sessionEpoch;
    const payload = await api<AccountPayload>("/account");
    if (epoch === sessionEpoch) {
      applyAccount(payload);
      lastPayload = payload;
      lastLoadedAt = Date.now();
    }
    return payload;
  }

  function load(force = false): Promise<AccountPayload> {
    if (loading) return loading;
    if (!force && lastPayload && Date.now() - lastLoadedAt < LOAD_REUSE_MS) {
      return Promise.resolve(lastPayload);
    }
    loading = loadOnce().finally(() => {
      loading = null;
    });
    return loading;
  }

  /** 清空本地会话态（登出/失效共用）。只清 account 不够：license、订单、功能码都会留下。 */
  function resetSession() {
    sessionEpoch += 1;
    lastPayload = null;
    lastLoadedAt = 0;
    clearDeckCache();
    account.value = null;
    hasLicense.value = false;
    hasTemporaryLicense.value = false;
    hasPermanentLicense.value = false;
    hasUsedTrial.value = false;
    licenses.value = [];
    entitlements.value = [];
    orders.value = [];
    ordersTotal.value = 0;
    ordersLoaded.value = 0;
    deviceReleasePolicy.value = null;
    syncAuthHint();
  }

  async function fetchMe() {
    const epoch = sessionEpoch;
    let payload: (AccountPayload & { account?: StoreAccount }) | null = null;
    try {
      payload = await api<AccountPayload>("/auth/me");
    } catch (error) {
      const status = (error as { status?: number }).status;
      // 401/403：会话已失效，必须清掉遗留数据，否则外壳一直把访客当已登录、每次白打 /auth/me。
      // 若期间已登出 / 发生过 resetSession，这次旧请求不能再改写任何状态。
      if ((status === 401 || status === 403) && epoch === sessionEpoch) {
        resetSession();
      }
      return null;
    }
    // 慢响应期间用户已登出 / 会话已换代：旧账号响应整体丢弃，不写状态、不刷 auth hint、不再打 /account。
    if (!payload || epoch !== sessionEpoch) return null;
    account.value = payload.account || null;
    hasLicense.value = Boolean(payload.hasLicense);
    hasTemporaryLicense.value = Boolean(payload.hasTemporaryLicense);
    hasPermanentLicense.value = Boolean(payload.hasPermanentLicense);
    hasUsedTrial.value = Boolean(payload.hasUsedTrial);
    syncAuthHint();
    // /auth/me 只确认身份与 flags：完整 /account（licenses / entitlements / orders）由账户中心、
    // 商品详情/结账等实际消费页按需调用 load()，并复用进行中的请求，避免首屏无条件多打一发。
    return epoch === sessionEpoch ? payload : null;
  }

  async function loadMoreOrders() {
    const data = await api<{ items?: StoreOrder[]; ordersTotal?: number }>(
      `/orders?offset=${ordersLoaded.value}&limit=20`,
    );
    const items = data.items || [];
    const seen = new Set(orders.value.map((item) => item.orderNo));
    orders.value = [...orders.value, ...items.filter((item) => !seen.has(item.orderNo))];
    ordersLoaded.value = orders.value.length;
    ordersTotal.value = Number(data.ordersTotal ?? ordersTotal.value);
  }

  /** 认证接口已通过但「会话没存住」时回滚本地态并抛错，绝不让调用方提示成功。 */
  async function requirePersistedSession(action: "登录" | "注册"): Promise<void> {
    if ((await sessionPersisted()) === false) {
      resetSession();
      throw new Error(sessionNotPersistedMessage(action));
    }
  }

  async function login(account: string, password: string) {
    const result = await api<AccountPayload>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ account: account.trim(), password }),
    });
    applyAccount(result);
    await requirePersistedSession("登录");
    return result;
  }

  async function register(payload: {
    username: string;
    email: string;
    code: string;
    password: string;
    confirmPassword: string;
    referralCode?: string | null;
  }) {
    const result = await api<AccountPayload & { referralNote?: string }>("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        ...payload,
        username: payload.username.trim(),
        email: payload.email.trim(),
      }),
    });
    applyAccount(result);
    await requirePersistedSession("注册");
    return result;
  }

  async function logout() {
    // 同一个口径：接口失败也要把本地会话清干净（可降级 + 留痕），否则用户退不出去。
    await api("/auth/logout", { method: "DELETE" }).catch(logAndIgnore("退出登录接口"));
    resetSession();
  }

  const eligiblePermanentLicenses = computed(() =>
    licenses.value.filter((item) => item.active && !item.validityDays && !item.accessExpiresAt),
  );

  function ownedPermanentLicense(product: StoreProduct | null | undefined) {
    if (!account.value || !product || product.validityDays) return null;
    const now = Date.now();
    return (
      licenses.value.find((item) => {
        if (!item.active || item.productId !== product.id) return false;
        if (item.validityDays) return false;
        if (item.accessExpiresAt && new Date(item.accessExpiresAt).getTime() <= now) return false;
        return true;
      }) || null
    );
  }

  return {
    account,
    hasLicense,
    hasTemporaryLicense,
    hasPermanentLicense,
    hasUsedTrial,
    licenses,
    entitlements,
    orders,
    ordersTotal,
    ordersLoaded,
    deviceReleasePolicy,
    ownedFeatureCodes,
    pendingOrders,
    eligiblePermanentLicenses,
    applyAccount,
    load,
    fetchMe,
    loadMoreOrders,
    login,
    register,
    logout,
    ownedPermanentLicense,
  };
});

/** 认证成功后确认「会话真的被浏览器收下了」。401 / 403 → Cookie 没落盘，调用方必须**按失败处理**，绝不能提示成功； */
export async function sessionPersisted(): Promise<boolean | null> {
  try {
    const payload = await api<AccountPayload>("/auth/me");
    return Boolean(payload?.account);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 401 || status === 403) return false;
    return null;
  }
}

/** 「接口通过但会话没存住」的提示语。必须把处置写出来：这不是账号密码错误，重试多少次都一样；根因在访问方式 / 浏览器策略。 */
export function sessionNotPersistedMessage(action: "登录" | "注册"): string {
  return (
    `${action}请求已通过，但浏览器没有保存登录会话（Cookie 被丢弃），仍按未登录处理。` +
    "请检查浏览器是否禁用了 Cookie（无痕模式 / 第三方 Cookie 限制也会这样）；" +
    "若站点由反向代理或内网穿透提供，还要确认入口透传了 X-Forwarded-Proto。" +
    "重试无效时把这条提示和当前访问地址一起报给运维。"
  );
}

/** `homeos_store_hint` cookie：给首屏之前的外壳读，刷新后仍记得登录态。 */
export function setAuthHint(authenticated: boolean, hasPermanentLicense = false, hasTemporaryLicense = false) {
  document.documentElement.classList.toggle("hb-auth-hint", authenticated);
  document.documentElement.classList.toggle("hb-license-hint", authenticated && hasPermanentLicense);
  document.documentElement.classList.toggle("hb-unlicensed-hint", authenticated && !hasPermanentLicense);
  document.cookie = authenticated
    ? `homeos_store_hint=${
        hasPermanentLicense ? "permanent" : hasTemporaryLicense ? "temporary" : "unlicensed"
      }; Max-Age=${60 * 60 * 24 * 30}; Path=/; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`
    : "homeos_store_hint=; Max-Age=0; Path=/; SameSite=Lax";
  setServerAuthState(authenticated ? "user" : "guest");
}

/** 服务端渲染外壳时给出的登录态（见 `homeos-store/backend/api/bootstrap/page_shell.py` 的 `data-auth`）。这比 `homeos_store_hint` cookie 更可靠：cookie 由前端自己维护，会话在服务端失效（过期 / 被踢下线 / 库被重置）时它仍然在，会让外壳打一发注定 401 的探针。 */
type ServerAuthState = "guest" | "user" | "admin" | "unknown";

export function serverAuthState(): ServerAuthState {
  const value = document.documentElement.dataset.auth;
  return value === "guest" || value === "user" || value === "admin" ? value : "unknown";
}

/** 客户端完成登录 / 退出后同步外壳属性，后续挂载的路由才不会拿到过期结论。 */
export function setServerAuthState(state: "guest" | "user" | "admin"): void {
  // 游客也要显式写 "guest"，不要 delete：删了属性变回不知道，下一个路由又会退回打探针。
  document.documentElement.dataset.auth = state;
}
