<script setup lang="ts">
/** 积分流水面板。 */

import { computed, ref } from "vue";
import { useRoute } from "vue-router";
import PanelHead from "@store/modules/admin/shared/components/PanelHead.vue";
import DataTable from "@store/modules/admin/shared/components/DataTable.vue";
import { asListItems } from "@store/core/model/store-types";
import { useToastStore } from "@store/core/utils/toast";
import { useAdminDialogsStore } from "@store/modules/admin/shared/model/dialogs";
import { useAdminList } from "@store/modules/admin/shared/composables/use-admin-list";
import { dt } from "@store/modules/admin/shared/model/format";

interface LedgerKind {
  value: string;
  label: string;
}

interface LedgerEntry {
  createdAt?: string;
  accountEmail?: string;
  accountId?: string;
  kind?: string;
  delta?: unknown;
  frozenDelta?: unknown;
  balanceAfter?: unknown;
  note?: string;
  reference?: string;
}

const COLUMNS = [
  { key: "createdAt", label: "时间", nowrap: true },
  { key: "account", label: "账号" },
  { key: "kind", label: "类型", nowrap: true },
  { key: "delta", label: "变动", nowrap: true },
  { key: "frozenDelta", label: "冻结变动", nowrap: true },
  { key: "balanceAfter", label: "余额", nowrap: true },
  { key: "note", label: "备注" },
];

const route = useRoute();
const toast = useToastStore();
const dialogs = useAdminDialogsStore();

const table = ref<InstanceType<typeof DataTable> | null>(null);
const accountId = ref(String(route.query.account_id || ""));
const kind = ref("");
const kinds = ref<LedgerKind[]>([]);
const kindLabels = computed(() => Object.fromEntries(kinds.value.map((item) => [item.value, item.label])));

const { params, reload } = useAdminList({
  table,
  tabKey: "ledger",
  listLabel: "积分流水列表",
  formLabel: "",
  customTabs: false,
  initialStatusFromRoute: false,
  extraParams: () => {
    const next: Record<string, string> = {};
    if (accountId.value.trim()) next.account_id = accountId.value.trim();
    if (kind.value) next.kind = kind.value;
    return next;
  },
});

function onLoaded(data: { kinds?: unknown; [key: string]: unknown }) {
  if (!Array.isArray(data.kinds) || !data.kinds.length) return;
  kinds.value = data.kinds as LedgerKind[];
}

function adjust() {
  const id = accountId.value.trim();
  if (!id) {
    toast.push("请先在左侧填入账号 ID，或从「账号」页的『人工调账』进入。", "warning");
    return;
  }
  void dialogs.askAdjust({ accountId: id, label: id });
}

function kindLabel(entry: LedgerEntry): string {
  return kindLabels.value[entry.kind || ""] || entry.kind || "—";
}
</script>

<template>
  <section class="admin-panel active" data-domain="data">
    <PanelHead
      title="积分流水"
      desc="余额由流水汇总而来，这张表是对账的唯一依据；人工调账也必须留痕在这里"
      domain="数据"
    >
      <button type="button" class="hb-button hb-button--secondary hb-button--sm" @click="reload">刷新</button>
    </PanelHead>

    <div class="panel-toolbar">
      <input
        v-model="accountId"
        class="hb-input"
        aria-label="账号 ID"
        placeholder="账号 ID（从「账号」页的『查看积分流水』带上）"
      />
      <select v-model="kind" class="hb-select" aria-label="流水类型">
        <option value="">全部类型</option>
        <option v-for="item in kinds" :key="item.value" :value="item.value">{{ item.label }}</option>
      </select>
      <button type="button" class="hb-button hb-button--secondary hb-button--sm" @click="reload">查询</button>
      <button type="button" class="hb-button hb-button--warning hb-button--sm" @click="adjust">人工调账</button>
    </div>

    <DataTable
      ref="table"
      path="/referral-ledger"
      :columns="COLUMNS"
      :params="params"
      empty-text="暂无积分流水"
      @loaded="onLoaded"
    >
      <template #default="{ items }">
        <tr v-for="entry in asListItems<LedgerEntry>(items)" :key="`${entry.createdAt}-${entry.accountId}-${entry.kind}`">
          <td class="nowrap">{{ dt(entry.createdAt) }}</td>
          <td>
            <span v-if="entry.accountEmail || entry.accountId" :title="String(entry.accountEmail || entry.accountId)">
              {{ entry.accountEmail || entry.accountId }}
            </span>
            <template v-else>—</template>
          </td>
          <td class="nowrap">{{ kindLabel(entry) }}</td>
          <td class="nowrap" :class="{ 'is-negative': Number(entry.delta) < 0 }">{{ entry.delta }}</td>
          <td class="nowrap">{{ entry.frozenDelta }}</td>
          <td class="nowrap">{{ entry.balanceAfter }}</td>
          <td>
            <span v-if="entry.note || entry.reference" :title="String(entry.note || entry.reference)">
              {{ entry.note || entry.reference }}
            </span>
            <template v-else>—</template>
          </td>
        </tr>
      </template>
    </DataTable>
  </section>
</template>
