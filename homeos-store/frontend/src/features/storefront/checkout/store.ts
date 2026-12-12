/** 前台下单与支付流程。 */

import { defineStore } from "pinia";
import { ref } from "vue";
import QRCode from "qrcode";
import { api } from "@store/shared/api/http";
import { errorMessage, type StoreOrder } from "@store/shared/store-types";
import { formatCents } from "@store/shared/money";
import { retryAfterSeconds, withRetryHint } from "@store/shared/api/error";
import { createEpochGuard } from "@store/features/storefront/catalog/async-guard";
import { logAndIgnore } from "@store/shared/best-effort";
import { useSessionStore } from "@store/shared/session";
import { useStoreToast } from "@store/shared/toast";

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
  fulfillment_failed: "已支付，正在人工处理",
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
  let countdownTimer: number | null = null;
  let pendingTimer: number | null = null;
  /**
   * 连续查询失败次数：用于「失败很多次但仍一声不吭」的场景给一次非阻塞提示。
   * 只在拿到一次成功响应时归零。
   */
  let pollFailures = 0;
  /**
   * 轮询世代守卫：开始/关闭一次支付会话时换代。
   * 在途的订单查询响应会带上取号时的世代，世代不一致说明弹窗已关闭或已换单，
   * 该响应必须整体丢弃——否则会出现「用户已关闭支付弹窗，仍在途的轮询把订单写回
   * currentOrder，并在 fulfilled 时把整页跳转到账号中心」。
   * 判定本身在 `features/storefront/catalog/async-guard.ts`（纯函数，冒烟直接驱动它，不需要浏览器）。
   */
  const pollGuard = createEpochGuard();

  function stopPolling() {
    pollGuard.invalidate();
    if (pollTimer !== null) window.clearTimeout(pollTimer);
    if (countdownTimer !== null) window.clearInterval(countdownTimer);
    pollTimer = null;
    countdownTimer = null;
  }

  function stopPendingCountdown() {
    if (pendingTimer !== null) window.clearInterval(pendingTimer);
    pendingTimer = null;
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
    void session.load().catch(logAndIgnore(refreshReason));
    window.setTimeout(() => {
      window.location.assign("/user/dashboard/index");
    }, 800);
  }

  /**
   * 下单响应直接就是终态（免费单已开通 / 人工履约 / 已关闭）时的收尾。
   *
   * 两条都做：刷新账号数据（新激活码不在 store 里，必须重新拉）与给出与真实状态一致的提示。
   */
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
    // 发货失败必须显式报错（后端在 202 响应里带 ``error``），只改状态不提示等于让用户
    // 以为卡在"等待支付"。
    const failure =
      order.status === "expired" || order.status === "payment_failed" || order.status === "fulfillment_failed";
    // 后端在失败响应里带 ``error``（如「已支付但发货失败」）；有它就用它，比状态标签具体。
    const reason = typeof order.error === "string" ? order.error : "";
    toast.show(reason || label, failure ? "err" : undefined);
  }

  async function showPayment(order: StoreOrder) {
    // 已经不再等付款的订单不该弹二维码：0 元 / 100% 抵扣的订单服务端**已经**履约并发卡
    // （payload 里只有 ``payment.type = "free"``，没有 qrCode），失败单也已经关闭。
    if (order.status && order.status !== "pending") {
      settleNonPendingOrder(order);
      return;
    }
    if (!order.payment?.qrCode) {
      toast.show("该订单暂无可用付款二维码。", "err");
      return;
    }
    currentOrder.value = order;
    statusDone.value = false;
    paymentStatus.value = "等待支付";
    const copy = paymentChannelCopy(order);
    paymentKicker.value = copy.kicker;
    paymentTitle.value = copy.title;
    paymentHint.value = copy.hint;
    qrDataUrl.value = await QRCode.toDataURL(order.payment.qrCode, {
      width: 396,
      margin: 1,
      color: { dark: "#0b1220", light: "#ffffff" },
    });
    paymentOpen.value = true;

    stopPolling();
    pollFailures = 0;
    const epoch = pollGuard.begin();
    const updateCountdown = () => {
      const remaining = orderRemainingSeconds(currentOrder.value?.expiresAt || order.expiresAt);
      if (remaining > 0) return;
      if (countdownTimer !== null) window.clearInterval(countdownTimer);
      countdownTimer = null;
      paymentStatus.value = "正在自动关闭订单…";
      void pollOrder(order.orderNo || "", order.lookupToken, { epoch });
    };
    countdownTimer = window.setInterval(updateCountdown, 1000);

    const pollStartedAt = Date.now();
    const scheduleNextPoll = () => {
      if (pollTimer !== null) window.clearTimeout(pollTimer);
      if (!pollGuard.isCurrent(epoch)) return;
      const status = currentOrder.value?.status;
      if (status && status !== "pending") return;
      const elapsed = Date.now() - pollStartedAt;
      const delay = elapsed < 60_000 ? 3000 : 8000;
      pollTimer = window.setTimeout(async () => {
        pollTimer = null;
        if (!pollGuard.isCurrent(epoch)) return;
        if (!document.hidden) {
          await pollOrder(order.orderNo || "", order.lookupToken, {
            reconcile: false,
            epoch,
          });
        }
        scheduleNextPoll();
      }, delay);
    };
    scheduleNextPoll();
  }

  function closePayment() {
    paymentOpen.value = false;
    stopPolling();
    currentOrder.value = null;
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
        // 只有「支付弹窗还开着」才跳去账号中心。用户如果已经切走（关弹窗 / 去后台），
        // 这里再 `location.assign` 就会把人从正在看的页面强行拽走 —— 那是一次无关的导航。
        if (paymentOpen.value) {
          window.setTimeout(() => {
            if (paymentOpen.value) window.location.assign("/user/dashboard/index");
          }, 800);
        }
      }
      if (["expired", "payment_failed", "cancelled"].includes(order.status || "")) {
        stopPolling();
        paymentOpen.value = false;
        if (order.status === "expired") toast.show("订单已超时关闭，库存和优惠码已释放。", "err");
      }
      return true;
    } catch (error) {
      // 网络抖动 / 429 / 5xx 不再静默吞掉：否则用户明明已付款，弹窗却一直停在
      // 「等待支付」，看不出是查询失败。提示只给一次，轮询照旧继续。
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
        pendingOpen.value = false;
        pendingOrder.value = null;
        // 倒计时归零只说明「本地到点」，订单到底怎么收场必须看服务端状态：
        // 支付回调可能刚好在这一刻把它结清，一律喊「已自动关闭」会误导用户重新下单。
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
        void session.load().catch(logAndIgnore("订单关闭后刷新账号数据"));
      })();
    };
    update();
    pendingTimer = window.setInterval(update, 1000);
  }

  function closePendingOrder() {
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
    await session.load().catch(logAndIgnore("取消订单后刷新账号数据"));
  }

  async function archiveOrder(orderNo: string) {
    await api(`/orders/${encodeURIComponent(orderNo)}/archive`, { method: "POST" });
    toast.show("订单记录已清除。");
    await session.load().catch(logAndIgnore("归档订单后刷新账号数据"));
  }

  async function createOrder(productId: string, payload: Record<string, unknown>, expectedCents?: number) {
    // 预检请求（/account）也必须在 try 里：它失败时（网络抖动、会话刚过期、5xx）之前会
    // 从 try 之外直接抛出，既不弹提示也不进 409 的待支付复查分支；调用方 ItemView.submit
    // 只记日志，用户点「支付」后看不到任何反馈。现在预检失败同样走统一提示。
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
      // 展示价与服务器实收价必须核对：产品目录是 SPA 会话内缓存，管理员改价或优惠券
      // 失效后页面仍显示旧价，直接拉起支付就是「按 A 元给用户看、按 B 元收款」。
      if (
        typeof expectedCents === "number" &&
        typeof order.amountCents === "number" &&
        order.amountCents !== expectedCents
      ) {
        toast.show(
          `价格已更新为 ${formatCents(order.amountCents)}（页面原显示 ${formatCents(expectedCents)}），已保留待支付订单，请确认后重新下单。`,
          "warning",
        );
        return order;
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

  /** 支付轮询的对外停止入口（`StoreLayout` 卸载时调用）。 */
  const stopPaymentPolling = stopPolling;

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
