<script setup lang="ts">
import { computed, ref } from "vue";
import { useRoute } from "vue-router";
import PanelHead from "@store/modules/admin/shared/components/PanelHead.vue";
import DataTable from "@store/modules/admin/shared/components/DataTable.vue";
import RowMenu from "@store/modules/admin/shared/components/RowMenu.vue";
import StatusPill from "@store/modules/admin/shared/components/StatusPill.vue";
import { adminApi } from "@store/core/http/http";
import { asListItems, errorMessage } from "@store/core/model/store-types";
import { useToastStore } from "@store/core/utils/toast";
import { useConfirmStore } from "@store/core/utils/confirm";
import { useAdminDialogsStore } from "@store/modules/admin/shared/model/dialogs";
import { useAdminRefreshStore } from "@store/modules/admin/shared/model/refresh";
import { dayEndUtc, dayStartUtc, dt, money } from "@store/modules/admin/shared/model/format";
import { LICENSE_ACTION, ORDER_TYPE } from "@store/modules/admin/shared/model/vocab";

interface OrderStatusMeta {
  choices: string[];
  labels: Record<string, string>;
  fulfillable: string[];
  refundable: string[];
}

interface AdminOrder {
  orderNo: string;
  email?: string;
  productName?: string;
  orderType?: string;
  licenseAction?: string;
  amountCents: number;
  /** 累计已退金额（后端 order_payload 的 refundAmountCents） */
  refundAmountCents?: number;
  /** 剩余可退金额（后端算好的可退余额，已被「已退」扣减） */
  refundableCents?: number;
  paymentProvider?: string;
  paymentProviderLabel?: string;
  status?: string;
  statusLabel?: string;
  createdAt?: string;
  paidAt?: string | null;
  needsReview?: boolean;
  licenseId?: string | null;
  targetLicenseModified?: boolean;
  channelPayable?: boolean;
  manualSettlement?: boolean;
  [key: string]: unknown;
}

const COLUMNS = [
  { key: "orderNo", label: "订单号" },
  { key: "email", label: "邮箱", nowrap: true },
  { key: "productName", label: "商品" },
  { key: "orderType", label: "类型" },
  { key: "amountCents", label: "金额", nowrap: true },
  { key: "refund", label: "已退 / 可退", nowrap: true },
  { key: "provider", label: "支付渠道", nowrap: true },
  { key: "status", label: "状态", nowrap: true },
  { key: "createdAt", label: "创建", nowrap: true },
  { key: "actions", label: "操作", nowrap: true },
];

const route = useRoute();
const toast = useToastStore();
const confirm = useConfirmStore();
const dialogs = useAdminDialogsStore();
const refresh = useAdminRefreshStore();

const table = ref<InstanceType<typeof DataTable> | null>(null);
const statusMeta = ref<OrderStatusMeta | null>(null);
/** 订单动作进行中：挡住连点（同一行的「取消 / 退款」连点会重复提交）。 */
const actionPending = ref(false);

interface RefundAttempt {
  id: string;
  amountCents: number;
  status?: string;
  offline?: boolean;
  tradeNo?: string | null;
  outRequestNo?: string | null;
  reason?: string;
  detail?: string;
  operator?: string;
  createdAt?: string;
}

interface RefundHistoryPayload {
  orderNo: string;
  amountCents: number;
  refundedCents: number;
  refundableCents: number;
  items: RefundAttempt[];
}

const REFUND_STATUS_LABEL: Record<string, string> = {
  succeeded: "成功",
  failed: "失败",
  running: "进行中",
  processing: "处理中",
};

const refundHistoryDialog = ref<HTMLDialogElement | null>(null);
const refundHistory = ref<RefundHistoryPayload | null>(null);
const refundHistoryLoading = ref(false);
const refundHistoryError = ref("");

const status = ref(String(route.query.status_filter || ""));
const keyword = ref(String(route.query.keyword || ""));
const dateFrom = ref("");
const dateTo = ref("");
const reviewOnly = ref(String(route.query.needs_review || "") === "true");

const params = computed<Record<string, string>>(() => {
  const next: Record<string, string> = {};
  if (status.value) next.status_filter = status.value;
  if (keyword.value.trim()) next.keyword = keyword.value.trim();
  const from = dayStartUtc(dateFrom.value);
  const to = dayEndUtc(dateTo.value);
  if (from) next.date_from = from;
  if (to) next.date_to = to;
  if (reviewOnly.value) next.needs_review = "true";
  return next;
});

const statusOptions = computed(() =>
  (statusMeta.value?.choices || []).map((code) => ({
    code,
    label: statusMeta.value?.labels?.[code] || code,
  })),
);

async function loadMeta() {
  try {
    statusMeta.value = await adminApi<OrderStatusMeta>("/order-status-meta");
  } catch (error) {
    toast.push(errorMessage(error, "操作失败"), "danger");
  }
}

function canMarkPaid(order: AdminOrder) {
  const meta = statusMeta.value;
  return Boolean(meta?.fulfillable.includes(order.status || "")) && !order.paidAt;
}
function canFulfill(order: AdminOrder) {
  return Boolean(statusMeta.value?.fulfillable.includes(order.status || ""));
}
function canRefund(order: AdminOrder) {
  return Boolean(statusMeta.value?.refundable.includes(order.status || ""));
}
function canCancel(order: AdminOrder) {
  return order.status === "pending";
}
function canReview(order: AdminOrder) {
  return Boolean(order.needsReview) && order.status !== "pending";
}
function isTerminal(order: AdminOrder) {
  return ["cancelled", "expired"].includes(order.status || "");
}
function untouchedLicense(order: AdminOrder) {
  return !order.licenseId && !order.targetLicenseModified;
}
function canDelete(order: AdminOrder) {
  return isTerminal(order) && untouchedLicense(order) && !order.channelPayable;
}
function deleteHeldByChannel(order: AdminOrder) {
  return isTerminal(order) && untouchedLicense(order) && Boolean(order.channelPayable);
}

function providerLabel(order: AdminOrder) {
  const raw = String(order.paymentProvider || "").trim();
  if (!raw) return "";
  return order.paymentProviderLabel || raw;
}
function providerKnown(order: AdminOrder) {
  return ["alipay", "wechat"].includes(String(order.paymentProvider || "").toLowerCase());
}

function reset() {
  status.value = "";
  keyword.value = "";
  dateFrom.value = "";
  dateTo.value = "";
  reviewOnly.value = false;
  void table.value?.search();
}

async function reload() {
  // 保留当前页：线下入账 / 退款等操作完成后不应把管理员踢回第 1 页。
  await table.value?.reload();
}

async function settleOffline(order: AdminOrder) {
  const ok = await confirm.confirm({
    title: "线下收款入账",
    message: `确认订单 ${order.orderNo} 的款项已经收到（银行转账 / 现金等）？`,
    detail:
      "这笔金额将<b>计入营收</b>，并记录操作人。" +
      "若钱还没到账、只是先把订单放行，请改用<b>标记支付</b> —— 那样照常发码但不计营收。",
    tone: "warning",
    confirmLabel: "确认已收到钱",
  });
  if (!ok) return;
  try {
    await adminApi(`/orders/${order.orderNo}/settle-offline`, { method: "POST", body: JSON.stringify({}) });
    toast.push("已按线下收款入账");
    refresh.bump("overview");
    await reload();
  } catch (error) {
    toast.push(errorMessage(error, "操作失败"), "danger");
  }
}

async function markReview(order: AdminOrder) {
  const ok = await confirm.confirm({
    title: "标记复核完成",
    message: `确认订单 ${order.orderNo} 的待复核事项已处理？`,
    detail: "清除后台概览页的待办提醒，并记录处理时间与操作人。<b>不影响</b>订单与授权本身。",
    tone: "success",
    confirmLabel: "标记已处理",
  });
  if (!ok) return;
  try {
    await adminApi(`/orders/${order.orderNo}/review`, {
      method: "POST",
      body: JSON.stringify({ note: "后台标记为已处理" }),
    });
    toast.push("已标记为处理完成");
    refresh.bump("overview");
    await reload();
  } catch (error) {
    toast.push(errorMessage(error, "操作失败"), "danger");
  }
}

async function removeOrder(order: AdminOrder) {
  const ok = await confirm.confirm({
    title: "删除订单",
    message: `将彻底删除订单 ${order.orderNo}。仅限已取消/已过期且没有产生授权的订单。`,
    confirmLabel: "删除",
    tone: "danger",
  });
  if (!ok) return;
  try {
    await adminApi(`/orders/${order.orderNo}`, { method: "DELETE" });
    toast.push("订单已删除");
    refresh.bump("overview");
    await reload();
  } catch (error) {
    toast.push(errorMessage(error, "操作失败"), "danger");
  }
}

async function cancelOrder(order: AdminOrder) {
  const ok = await confirm.confirm({
    title: "取消订单",
    message: `确认取消订单 ${order.orderNo}？取消后会释放占用的库存。`,
    detail: "取消后该订单才会变成可<b>删除</b>的终态。",
    confirmLabel: "取消订单",
    tone: "danger",
  });
  if (!ok) return;
  try {
    await adminApi(`/orders/${order.orderNo}/cancel`, {
      method: "POST",
      body: JSON.stringify({ note: "后台操作" }),
    });
    toast.push("订单已取消");
    refresh.bump("overview");
    await reload();
  } catch (error) {
    toast.push(errorMessage(error, "操作失败"), "danger");
  }
}

async function markPaid(order: AdminOrder) {
  const ok = await confirm.confirm({
    title: "标记支付",
    message: `确认订单 ${order.orderNo} 已支付并放行？`,
    detail:
      "订单照常发码 / 进入待履约，但<b>不计入营收</b>（营收只统计渠道确认收款" +
      "与人工线下入账）。若这笔钱确实已经收到（转账 / 现金），" +
      "请改用 ⋯ 菜单里的<b>线下收款入账</b>。",
    tone: "warning",
    confirmLabel: "标记支付（不计营收）",
  });
  if (!ok) return;
  await runAction(order, "mark-paid", "标记支付（不计营收）");
}

async function fulfill(order: AdminOrder) {
  // 履约 = 立即发码。误点一下就会给客户签出授权（并可能不可撤销地占用库存），与「退款 / 取消 / 删除」同级别，必须确认。
  const ok = await confirm.confirm({
    title: "确认履约发码？",
    message:
      `订单 ${order.orderNo} 将立即签发激活码并发送到买家邮箱。` +
      "此操作会占用库存、生成不可撤回的授权；如只是核对信息，请点取消。",
    tone: "warning",
    confirmLabel: "确认发码",
  });
  if (!ok) return;
  await runAction(order, "fulfill", "履约");
}

async function refund(order: AdminOrder) {
  const provider = String(order.paymentProvider || "").toLowerCase();
  const offline = !["alipay", "wechat"].includes(provider);
  const totalCents = Number(order.amountCents || 0);
  const refundedCents = Number(order.refundAmountCents || 0);
  const refundable = Number(order.refundableCents ?? Math.max(0, totalCents - refundedCents));
  // 金额必须由操作者确认：后端在 amountCents 缺省时按「可退余额」全额退款，固定发 {note} 等于把部分退款能力藏起来，每次点退款都是全额。
  const decision = await dialogs.askRefund({
    orderNo: order.orderNo,
    totalCents,
    refundedCents,
    refundableCents: refundable,
    offline,
  });
  if (!decision) return;
  await runAction(order, "refund", offline ? "按线下退款记账" : "退款", {
    // 免费订单（0 元）不传金额：schema 要求 amountCents > 0，后端自己按 0 元处理
    ...(decision.amountCents > 0 ? { amountCents: decision.amountCents } : {}),
    offline,
    note: decision.note || (offline ? "后台线下退款" : "后台操作"),
  });
}

function refundStatusLabel(status?: string) {
  const code = String(status || "");
  return REFUND_STATUS_LABEL[code] || code || "—";
}

async function showRefundHistory(order: AdminOrder) {
  refundHistory.value = null;
  refundHistoryError.value = "";
  refundHistoryLoading.value = true;
  refundHistoryDialog.value?.showModal();
  try {
    refundHistory.value = await adminApi<RefundHistoryPayload>(`/orders/${order.orderNo}/refunds`);
  } catch (error) {
    refundHistoryError.value = errorMessage(error, "加载退款记录失败");
  } finally {
    refundHistoryLoading.value = false;
  }
}

function closeRefundHistory() {
  refundHistoryDialog.value?.close();
}

async function postOrderAction(
  order: AdminOrder,
  action: string,
  extra: Record<string, unknown>,
  overrideRevenue = false,
) {
  const suffix = overrideRevenue ? "?overrideRevenue=true" : "";
  await adminApi(`/orders/${order.orderNo}/${action}${suffix}`, {
    method: "POST",
    body: JSON.stringify({ note: "后台操作", ...extra }),
  });
}

async function runAction(order: AdminOrder, action: string, label: string, extra: Record<string, unknown> = {}) {
  if (actionPending.value) return;
  actionPending.value = true;
  try {
    await postOrderAction(order, action, extra);
    toast.push(`订单已${label}`);
    refresh.bump("overview");
    await reload();
  } catch (error) {
    const message = errorMessage(error, "操作失败");
    // 后端对「已入账订单的口径翻转」要求显式确认：再问一次，避免误点把一笔真实收款从营收里抹掉（或凭空加上）。
    if (message.includes("overrideRevenue")) {
      const ok = await confirm.confirm({
        title: "改写营收口径？",
        message: `订单 ${order.orderNo} 已入账，此操作会改写财务报表口径。`,
        detail: "仅在确认此前的人工入账记错时才继续；本次改写会写进审计日志。",
        tone: "warning",
        confirmLabel: "仍然改写",
      });
      if (!ok) return;
      try {
        await postOrderAction(order, action, extra, true);
        toast.push(`订单已${label}`);
        refresh.bump("overview");
        await reload();
      } catch (retryError) {
        toast.push(errorMessage(retryError, "操作失败"), "danger");
      }
      return;
    }
    toast.push(message, "danger");
  } finally {
    actionPending.value = false;
  }
}

loadMeta();
</script>

<template>
  <section class="admin-panel active" data-domain="operations">
    <PanelHead
      title="订单"
      desc="待支付可取消；已支付请走退款；已取消/已过期且未发码的订单可删除"
      domain="运营"
    />

    <div class="panel-toolbar">
      <select v-model="status" class="hb-select" aria-label="按订单状态筛选">
        <option value="">全部状态</option>
        <option v-for="option in statusOptions" :key="option.code" :value="option.code">
          {{ option.label }}
        </option>
      </select>
      <input v-model="keyword" class="hb-input" aria-label="订单号或邮箱关键字" placeholder="订单号 / 邮箱" />
      <label class="hb-field panel-toolbar__field">
        <span class="panel-toolbar__label">下单时间</span>
        <input v-model="dateFrom" class="hb-input" type="date" aria-label="下单时间起" />
      </label>
      <span class="panel-toolbar__sep">–</span>
      <label class="hb-field panel-toolbar__field">
        <span class="panel-toolbar__label">至</span>
        <input v-model="dateTo" class="hb-input" type="date" aria-label="下单时间止" />
      </label>
      <label class="hb-check"><input v-model="reviewOnly" type="checkbox" /> 仅待人工复核</label>
      <button type="button" class="hb-button hb-button--secondary hb-button--sm" @click="reload">查询</button>
      <button type="button" class="hb-button hb-button--ghost hb-button--sm" @click="reset">重置</button>
    </div>

    <DataTable
      ref="table"
      path="/orders"
      :columns="COLUMNS"
      :params="params"
      empty-text="没有符合条件的订单"
    >
      <template #default="{ items }">
        <tr v-for="order in asListItems<AdminOrder>(items)" :key="order.orderNo">
          <td class="mono">
            <span :title="order.orderNo">{{ order.orderNo }}</span>
          </td>
          <td class="nowrap">
            <span v-if="order.email" :title="order.email">{{ order.email }}</span>
            <template v-else>—</template>
          </td>
          <td>
            <span v-if="order.productName" :title="order.productName">{{ order.productName }}</span>
            <template v-else>—</template>
          </td>
          <td class="nowrap">
            {{ ORDER_TYPE[order.orderType || ""] || order.orderType }} · {{ LICENSE_ACTION[order.licenseAction || ""] || order.licenseAction }}
          </td>
          <td class="nowrap">{{ money(order.amountCents) }}</td>
          <td class="nowrap">
            <span v-if="(order.refundAmountCents || 0) > 0">已退 {{ money(order.refundAmountCents || 0) }}</span>
            <span v-else>—</span>
            <span> · 可退 {{ money(order.refundableCents ?? 0) }}</span>
          </td>
          <td class="nowrap">
            <span
              v-if="order.paymentProvider"
              class="hb-chip"
              :data-tone="providerKnown(order) ? undefined : 'warning'"
              :title="providerKnown(order) ? String(order.paymentProvider) : `不是当前受支持的渠道：${order.paymentProvider}`"
            >
              {{ providerLabel(order) }}
            </span>
            <span v-else class="hb-chip" title="这笔订单没有渠道信息">—</span>
          </td>
          <td class="nowrap">
            <StatusPill :status="order.status" :label="order.statusLabel" />
            <span
              v-if="order.manualSettlement"
              class="hb-chip"
              data-tone="warning"
              title="人工补记：钱未经渠道确认，不计入营收"
            >人工补记</span>
          </td>
          <td class="nowrap">{{ dt(order.createdAt) }}</td>
          <td class="nowrap">
            <div class="row-actions">
              <button type="button"
                v-if="canMarkPaid(order)"
                class="hb-button hb-button--primary hb-button--sm"
                @click="markPaid(order)"
              >
                标记支付
              </button>
              <button type="button"
                v-else-if="canFulfill(order)"
                class="hb-button hb-button--secondary hb-button--sm"
                @click="fulfill(order)"
              >
                履约
              </button>
              <RowMenu>
                <button v-if="canFulfill(order) && canMarkPaid(order)" class="menu__item" type="button" @click="fulfill(order)">履约</button>
                <button v-if="canMarkPaid(order)" class="menu__item" type="button" @click="settleOffline(order)">线下收款入账</button>
                <button v-if="canRefund(order)" class="menu__item is-danger" type="button" @click="refund(order)">退款</button>
                <button class="menu__item" type="button" @click="showRefundHistory(order)">退款记录</button>
                <button v-if="canCancel(order)" class="menu__item" type="button" @click="cancelOrder(order)">取消订单</button>
                <button v-if="canReview(order)" class="menu__item" type="button" @click="markReview(order)">标记已处理</button>
                <button v-if="canDelete(order)" class="menu__item is-danger" type="button" @click="removeOrder(order)">删除订单</button>
                <p v-else-if="deleteHeldByChannel(order)" class="menu__note">渠道交易未关闭，暂不可删除</p>
              </RowMenu>
            </div>
          </td>
        </tr>
      </template>
    </DataTable>

    <dialog
      ref="refundHistoryDialog"
      class="confirm-dialog"
      aria-labelledby="refund-history-title"
      @close="refundHistory = null"
      @cancel.prevent="closeRefundHistory"
    >
      <div class="confirm-dialog__body">
        <h2 id="refund-history-title">退款记录</h2>
        <p v-if="refundHistory">
          订单 <span class="mono">{{ refundHistory.orderNo }}</span>
          · 金额 {{ money(refundHistory.amountCents) }}
          · 已退 {{ money(refundHistory.refundedCents) }}
          · 可退 {{ money(refundHistory.refundableCents) }}
        </p>
        <p v-if="refundHistoryLoading">加载中…</p>
        <p v-else-if="refundHistoryError" class="confirm-dialog__warn" role="alert">{{ refundHistoryError }}</p>
        <template v-else-if="refundHistory">
          <p v-if="!refundHistory.items.length">尚无退款尝试。</p>
          <div v-else class="confirm-dialog__impact">
            <p v-for="item in refundHistory.items" :key="item.id">
              {{ dt(item.createdAt) }}
              · {{ money(item.amountCents) }}
              · {{ refundStatusLabel(item.status) }}
              <template v-if="item.offline"> · 线下</template>
              <template v-if="item.reason || item.detail || item.operator">
                · {{ item.reason || item.detail || item.operator }}
              </template>
            </p>
          </div>
        </template>
      </div>
      <div class="confirm-dialog__actions">
        <button type="button" class="hb-button hb-button--secondary" @click="closeRefundHistory">关闭</button>
      </div>
    </dialog>
  </section>
</template>
