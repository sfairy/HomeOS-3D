/** 前台下单与支付流程。 */

import { defineStore } from "pinia";
import { ref } from "vue";
import { api } from "@store/core/http/http";
import { errorMessage, type StoreOrder } from "@store/core/model/store-types";
import { formatCents } from "@store/core/utils/money";
import { retryAfterSeconds, withRetryHint } from "@store/core/http/error";
import { createEpochGuard } from "@store/modules/storefront/catalog/model/async-guard";
import { logAndIgnore, reportBestEffort } from "@store/core/utils/best-effort";
import { useSessionStore } from "@store/core/utils/session";
import { useStoreToast } from "@store/core/utils/toast";
import { createVisibilityInterval, type VisibilityInterval } from "@store/core/utils/visibility-timer";

const CHANNEL_KICKERS: Record<string, string> = {
  alipay: "Alipay",
  wechat: "WeChat Pay",
};

const CHANNEL_TITLES: Record<string, string> = {
  alipay: "支付宝扫码支付",
  wechat: "微信扫码支付",
};

const STATUS_LABELS: Record<string, string> = {
  pending: "等待支付",
  paid: "支付已确认",
  fulfilled: "激活码已生成，请到账号中心查看",
  cancelled: "订单已取消",
  expired: "订单已过期",
  payment_failed: "支付下单失败",
  fulfillment_failed: "已支付，但发货失败，需人工处理",
  refunded: "订单已退款",
  partially_refunded: "订单已部分退款",
};

function orderRemainingSeconds(expiresAt?: string | null) {
  if (!expiresAt) return 0;
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1000));
}

export function orderCountdownText(expiresAt?: string | null) {
  const remaining = orderRemainingSeconds(expiresAt);
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function channelOf(order: StoreOrder) {
  return String(order.payment?.provider || order.payment?.type || "").toLowerCase();
}

function paymentChannelCopy(order: StoreOrder) {
  const channel = channelOf(order);
  const channelName = order.payment?.displayName || "";
  return {
    kicker: CHANNEL_KICKERS[channel] || "Payment",
    title: CHANNEL_TITLES[channel] || (channelName ? `${channelName}扫码支付` : "扫码支付"),
    hint: order.payment?.note || `打开${channelName || "支付宝"}「扫一扫」完成付款，付款后本页会自动确认。`,
  };
}

export const useOrderStore = defineStore("order", () => {
  const session = useSessionStore();
  const toast = useStoreToast();

  const paymentOpen = ref(false);
  const pendingOpen = ref(false);
  const currentOrder = ref<StoreOrder | null>(null);
  const pendingOrder = ref<StoreOrder | null>(null);
  const qrDataUrl = ref("");
  const paymentStatus = ref("等待支付");
  const statusDone = ref(false);
  /** 支付弹窗的渠道化文案（见 `paymentChannelCopy`）：由下单时的渠道决定，不落在订单对象上。 */
  const paymentKicker = ref("Payment");
  const paymentTitle = ref("扫码支付");
  const paymentHint = ref("");

  let pollTimer: number | null = null;
  let redirectTimer: number | null = null;
  let visibilityWake: (() => void) | null = null;
  let pendingTicker: VisibilityInterval | null = null;
  let countdownTickHandler: () => void = () => {};
  const countdownTicker = createVisibilityInterval(() => {
    countdownTickHandler();
  }, 1000);
  /** 连续查询失败次数：用于「失败很多次但仍一声不吭」的场景给一次非阻塞提示。只在拿到一次成功响应时归零。 */
  let pollFailures = 0;
  /** 轮询世代守卫：开始/关闭一次支付会话时换代。在途的订单查询响应会带上取号时的世代，世代不一致说明弹窗已关闭或已换单，该响应必须整体丢弃——否则会出现「用户已关闭支付弹窗，仍在途的轮询把订单写回currentOrder，并在 fulfilled 时把整页跳转到账号中心」。 */
  const pollGuard = createEpochGuard();
  /** 待支付订单复查的世代守卫：关闭待支付弹窗后，在途复查结果不得再弹提示或改状态。 */
  const pendingGuard = createEpochGuard();

  function clearRedirectTimer() {
    if (redirectTimer !== null) {
      window.clearTimeout(redirectTimer);
      redirectTimer = null;
    }
  }

  /** 统一管理支付成功后的跳转定时器：关闭弹窗 / 卸载 / 发起新支付时取消。 */
  function scheduleRedirect(delay = 800) {
    clearRedirectTimer();
    redirectTimer = window.setTimeout(() => {
      redirectTimer = null;
      window.location.assign("/user/dashboard/index");
    }, delay);
  }

  function stopPolling() {
    pollGuard.invalidate();
    if (pollTimer !== null) window.clearTimeout(pollTimer);
    pollTimer = null;
    if (visibilityWake) {
      document.removeEventListener("visibilitychange", visibilityWake);
      visibilityWake = null;
    }
    countdownTicker.stop();
  }

  function stopPendingCountdown() {
    pendingTicker?.stop();
    pendingTicker = null;
  }

  function nonPendingLabel(order: StoreOrder): string {
    if (order.status === "fulfilled") {
      return order.orderType === "addon" ? "增量包已开通" : "激活码已生成，请到账号中心查看";
    }
    if (order.status === "paid" && order.fulfillmentMode === "manual") {
      return "支付成功，等待管理员发卡";
    }
    return order.statusLabel || STATUS_LABELS[order.status || ""] || "订单已提交";
  }

  /** 已终结的订单：提示 + 刷新账号数据（新激活码不在 store 里，必须重新拉）+ 回账号中心。 */
  function finishSettlement(label: string, refreshReason: string, markDone: boolean) {
    if (markDone) statusDone.value = true;
    toast.show(label);
    void session.load(true).catch(logAndIgnore(refreshReason));
    scheduleRedirect();
  }

  /** 下单响应直接就是终态（免费单已开通 / 人工履约 / 已关闭）时的收尾。两条都做：刷新账号数据（新激活码不在 store 里，必须重新拉）与给出与真实状态一致的提示。 */
  function settleNonPendingOrder(order: StoreOrder) {
    const label = nonPendingLabel(order);
    currentOrder.value = order;
    paymentStatus.value = label;
    paymentOpen.value = false;
    stopPolling();
    if (order.status === "fulfilled") {
      finishSettlement(label, "免费订单开通后刷新账号数据", true);
      return;
    }
    if (order.status === "paid") {
      finishSettlement(label, "订单已支付后刷新账号数据", false);
      return;
    }
    // 发货失败必须显式报错（后端在 202 响应里带 ``error``），只改状态不提示等于让用户以为卡在"等待支付"。
    const failure =
      order.status === "expired" || order.status === "payment_failed" || order.status === "fulfillment_failed";
    // 后端在失败响应里带 ``error``（如「已支付但发货失败」）；有它就用它，比状态标签具体。
    const reason = typeof order.error === "string" ? order.error : "";
    toast.show(reason || label, failure ? "err" : undefined);
  }

  async function showPayment(order: StoreOrder) {
    // 发起新支付时取消上一单可能还排着的跳转定时器。
    clearRedirectTimer();
    // 已经不再等付款的订单不该弹二维码：0 元 / 100% 抵扣的订单服务端**已经**履约并发卡（payload 里只有 ``payment.type = "free"``，没有 qrCode），失败单也已经关闭。
    if (order.status && order.status !== "pending") {
      settleNonPendingOrder(order);
      return;
    }
    if (!order.payment?.qrCode) {
      stopPolling();
      paymentOpen.value = false;
      toast.show("该订单暂无可用付款二维码。", "err");
      return;
    }
    // 在第一个 await 之前就结束上一轮轮询并取号：二维码生成期间用户关闭弹窗或切换订单都会作废本次会话。
    stopPolling();
    const epoch = pollGuard.begin();
    currentOrder.value = order;
    statusDone.value = false;
    paymentStatus.value = "等待支付";
    const copy = paymentChannelCopy(order);
    paymentKicker.value = copy.kicker;
    paymentTitle.value = copy.title;
    paymentHint.value = copy.hint;
    let dataUrl: string;
    try {
      const { default: QRCode } = await import("qrcode");
      dataUrl = await QRCode.toDataURL(order.payment.qrCode, {
        width: 396,
        margin: 1,
        color: { dark: "#0b1220", light: "#ffffff" },
      });
    } catch (error) {
      if (!pollGuard.isCurrent(epoch)) return;
      stopPolling();
      paymentOpen.value = false;
      currentOrder.value = null;
      toast.show("付款二维码生成失败，请稍后重试。", "err");
      reportBestEffort("付款二维码生成失败", error);
      return;
    }
    // 异步生成期间弹窗可能已关闭 / 已切换订单：过期结果不得改 UI 或启动轮询。
    if (!pollGuard.isCurrent(epoch)) return;
    qrDataUrl.value = dataUrl;
    paymentOpen.value = true;

    pollFailures = 0;
    const updateCountdown = () => {
      const current = currentOrder.value;
      if (!current || (current.status && current.status !== "pending")) {
        countdownTicker.stop();
        return;
      }
      const remaining = orderRemainingSeconds(current.expiresAt || order.expiresAt);
      if (remaining > 0) return;
      countdownTicker.stop();
      paymentStatus.value = "正在自动关闭订单…";
      void pollOrder(order.orderNo || "", order.lookupToken, { epoch });
    };
    countdownTickHandler = updateCountdown;
    countdownTicker.start();

    const pollStartedAt = Date.now();
    const scheduleNextPoll = () => {
      if (pollTimer !== null) window.clearTimeout(pollTimer);
      if (!pollGuard.isCurrent(epoch)) return;
      const status = currentOrder.value?.status;
      const waitingManualCard = status === "paid" && currentOrder.value?.fulfillmentMode === "manual";
      // 只有 pending 与「人工履约已支付待发卡」需要继续轮询；其它终态/失败态停止。
      if (status && status !== "pending" && !waitingManualCard) return;
      const elapsed = Date.now() - pollStartedAt;
      const delay = waitingManualCard ? 6000 : elapsed < 60_000 ? 3000 : 8000;
      pollTimer = window.setTimeout(async () => {
        pollTimer = null;
        if (!pollGuard.isCurrent(epoch)) return;
        // 页面隐藏时不再空转续期定时器：挂一次性可见监听，切回标签页后再恢复轮询链。
        if (document.hidden) {
          const wake = () => {
            if (document.hidden) return;
            document.removeEventListener("visibilitychange", wake);
            visibilityWake = null;
            if (pollGuard.isCurrent(epoch)) scheduleNextPoll();
          };
          visibilityWake = wake;
          document.addEventListener("visibilitychange", wake);
          return;
        }
        await pollOrder(order.orderNo || "", order.lookupToken, {
          reconcile: false,
          epoch,
        });
        scheduleNextPoll();
      }, delay);
    };
    scheduleNextPoll();
  }

  function closePayment() {
    paymentOpen.value = false;
    clearRedirectTimer();
    stopPolling();
    currentOrder.value = null;
    qrDataUrl.value = "";
    // 文案随订单走：清空订单时一并复位，避免下一次下单前有上一单的渠道文案残留。
    paymentKicker.value = "Payment";
    paymentTitle.value = "扫码支付";
    paymentHint.value = "";
  }

  async function pollOrder(
    orderNo: string,
    token?: string | null,
    { reconcile = true, epoch }: { reconcile?: boolean; epoch?: number } = {},
  ) {
    const startEpoch = epoch ?? pollGuard.begin();
    try {
      const query = reconcile ? "?reconcile=1" : "";
      const order = (await api<StoreOrder>(`/orders/${encodeURIComponent(orderNo)}${query}`, {
        headers: token ? { "X-Order-Token": token } : {},
      })) as StoreOrder;
      // 响应到达时若支付会话已结束（用户关闭弹窗 / 换单），整体丢弃本次结果
      if (!pollGuard.isCurrent(startEpoch)) return false;
      pollFailures = 0;
      let label = STATUS_LABELS[order.status || ""] || order.statusLabel || order.status || "";
      if (order.status === "paid" && order.fulfillmentMode === "manual") {
        label = "支付成功，等待管理员发卡";
      }
      if (order.status === "fulfilled" && order.orderType === "addon") {
        label = "增量包已开通";
      }
      if (order.status === "fulfilled" && order.orderType !== "addon") {
        label = "激活码已生成，请到账号中心查看";
      }
      paymentStatus.value = label;
      currentOrder.value = { ...(currentOrder.value || {}), ...order };
      if (order.status === "fulfilled") {
        statusDone.value = true;
        stopPolling();
        toast.show(label);
        void session.load(true).catch(logAndIgnore("订单履约后刷新账号数据"));
        // 只有「支付弹窗还开着」才跳去账号中心。用户如果已经切走（关弹窗 / 去后台），这里再 `location.assign` 就会把人从正在看的页面强行拽走 —— 那是一次无关的导航。
        if (paymentOpen.value) {
          scheduleRedirect();
        }
      }
      if (order.status === "paid" && order.fulfillmentMode === "manual") {
        // 人工履约：二维码已无用，停止倒计时，但保留低频订单轮询等待管理员发卡；同时刷新账号页可感知最新状态。
        countdownTicker.stop();
        paymentStatus.value = "支付成功，等待管理员发卡";
        void session.load(true).catch(logAndIgnore("人工履约支付后刷新账号数据"));
      }
      if (
        ["expired", "payment_failed", "cancelled", "fulfillment_failed", "refunded", "partially_refunded"].includes(
          order.status || "",
        )
      ) {
        stopPolling();
        paymentOpen.value = false;
        if (order.status === "expired") toast.show("订单已超时关闭，库存和优惠码已释放。", "err");
        else if (order.status === "fulfillment_failed") {
          toast.show("支付已到账，但发货失败，请联系客服人工处理。", "err");
        } else if (order.status === "refunded" || order.status === "partially_refunded") {
          toast.show(label, "warning");
        }
        void session.load(true).catch(logAndIgnore("订单终态后刷新账号数据"));
      }
      return true;
    } catch (error) {
      // 网络抖动 / 429 / 5xx 不再静默吞掉：否则用户明明已付款，弹窗却一直停在「等待支付」，看不出是查询失败。提示只给一次，轮询照旧继续。
      if (!pollGuard.isCurrent(startEpoch)) return false;
      pollFailures += 1;
      if (pollFailures === 3) {
        toast.show(withRetryHint("暂时查不到支付状态，将自动重试。", retryAfterSeconds(error)), "err");
      }
      return false;
    }
  }

  function showPendingOrder(order: StoreOrder) {
    pendingOrder.value = order;
    pendingOpen.value = true;
    stopPendingCountdown();
    const pendingEpoch = pendingGuard.begin();
    const update = () => {
      const remaining = orderRemainingSeconds(order.expiresAt);
      if (remaining > 0) return;
      stopPendingCountdown();
      void (async () => {
        let latest: StoreOrder | null = null;
        try {
          latest = (await api(`/orders/${encodeURIComponent(order.orderNo || "")}`)) as StoreOrder;
        } catch (error) {
          logAndIgnore("PendingOrderDialog 关闭后的订单复查")(error);
        }
        // 弹窗已关闭 / 已换单：在途复查结果整体丢弃，不再弹提示或刷新会话。
        if (!pendingGuard.isCurrent(pendingEpoch)) return;
        pendingOpen.value = false;
        pendingOrder.value = null;
        // 倒计时归零只说明「本地到点」，订单到底怎么收场必须看服务端状态：支付回调可能刚好在这一刻把它结清，一律喊「已自动关闭」会误导用户重新下单。
        if (!latest) {
          // 状态未知（查询失败）：不谎报结论，下次进入页面时会重新查询。
          return;
        }
        const status = latest.status || "";
        if (status === "fulfilled") {
          toast.show("订单已完成，请到账号中心查看激活码。");
        } else if (status === "paid") {
          toast.show("订单已支付，正在处理，请到账号中心查看进度。");
        } else if (["expired", "cancelled", "payment_failed"].includes(status)) {
          toast.show("原订单已自动关闭，现在可以重新下单。");
        }
        void session.load(true).catch(logAndIgnore("订单关闭后刷新账号数据"));
      })();
    };
    pendingTicker = createVisibilityInterval(update, 1000);
    pendingTicker.start();
  }

  function closePendingOrder() {
    pendingGuard.invalidate();
    pendingOpen.value = false;
    pendingOrder.value = null;
    stopPendingCountdown();
  }

  async function cancelOrder(order: StoreOrder | null | undefined) {
    if (!order) return;
    await api(`/orders/${encodeURIComponent(order.orderNo || "")}/cancel`, {
      method: "POST",
      headers: order.lookupToken ? { "X-Order-Token": order.lookupToken } : {},
    });
    toast.show("订单已取消，库存和优惠码已释放。");
    closePayment();
    closePendingOrder();
    await session.load(true).catch(logAndIgnore("取消订单后刷新账号数据"));
  }

  async function archiveOrder(orderNo: string) {
    await api(`/orders/${encodeURIComponent(orderNo)}/archive`, { method: "POST" });
    toast.show("订单记录已清除。");
    await session.load(true).catch(logAndIgnore("归档订单后刷新账号数据"));
  }

  async function createOrder(productId: string, payload: Record<string, unknown>, expectedCents?: number) {
    // 预检请求（/account）也必须在 try 里：它失败时（网络抖动、会话刚过期、5xx）之前会从 try 之外直接抛出，既不弹提示也不进 409 的待支付复查分支；调用方 ItemView.submit 只记日志，用户点「支付」后看不到任何反馈。现在预检失败同样走统一提示。
    try {
      const accountPayload = await api<{ orders?: StoreOrder[] }>("/account");
      const pending = (accountPayload.orders || []).find((item) => item.status === "pending");
      if (pending) {
        showPendingOrder(pending);
        return null;
      }
      const order = await api<StoreOrder>("/orders", {
        method: "POST",
        body: JSON.stringify({ productId, ...payload }),
      });
      // 展示价与服务器实收价必须核对：产品目录是 SPA 会话内缓存，管理员改价或优惠券失效后页面仍显示旧价，直接拉起支付就是「按 A 元给用户看、按 B 元收款」。
      if (
        typeof expectedCents === "number" &&
        typeof order.amountCents === "number" &&
        order.amountCents !== expectedCents
      ) {
        // 不得静默留下已占库存/优惠码的待支付单：先撤销该 pending 单并刷新会话，让用户按新价格重新确认。
        try {
          await api(`/orders/${encodeURIComponent(order.orderNo || "")}/cancel`, {
            method: "POST",
            headers: order.lookupToken ? { "X-Order-Token": order.lookupToken } : {},
          });
          toast.show(
            `价格已更新为 ${formatCents(order.amountCents)}（页面原显示 ${formatCents(expectedCents)}），原待支付订单已取消，请确认新价格后重新下单。`,
            "warning",
          );
          await session.load(true).catch(logAndIgnore("价格变更取消订单后刷新账号数据"));
          return null;
        } catch (cancelError) {
          reportBestEffort("价格变更后取消待支付订单失败，改为展示该订单", cancelError);
          toast.show(
            `价格已更新为 ${formatCents(order.amountCents)}（页面原显示 ${formatCents(expectedCents)}），请确认该待支付订单后再付款。`,
            "warning",
          );
          await session.load(true).catch(logAndIgnore("价格变更后刷新账号数据"));
          showPendingOrder(order);
          return order;
        }
      }
      await showPayment(order);
      return order;
    } catch (error) {
      const apiError = error as { status?: number };
      if (apiError.status === 409) {
        const retry = await api<{ orders?: StoreOrder[] }>("/account").catch(logAndIgnore("下单冲突后复查待支付订单"));
        const conflict = retry?.orders?.find((item) => item.status === "pending");
        if (conflict) {
          showPendingOrder(conflict);
          return null;
        }
      }
      toast.show(errorMessage(error), "err");
      throw error;
    }
  }

  /** 支付流程的对外清理入口（`StoreLayout` 卸载时调用）：同时取消轮询、倒计时与跳转定时器。 */
  const stopPaymentPolling = () => {
    clearRedirectTimer();
    stopPolling();
    stopPendingCountdown();
    pendingGuard.invalidate();
  };

  return {
    paymentOpen,
    pendingOpen,
    currentOrder,
    pendingOrder,
    qrDataUrl,
    paymentStatus,
    statusDone,
    paymentKicker,
    paymentTitle,
    paymentHint,
    showPayment,
    closePayment,
    stopPaymentPolling,
    showPendingOrder,
    closePendingOrder,
    cancelOrder,
    archiveOrder,
    createOrder,
    pollOrder,
  };
});
