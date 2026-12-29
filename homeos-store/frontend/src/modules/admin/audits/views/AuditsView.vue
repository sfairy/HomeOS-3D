<script setup lang="ts">
/** 审计日志面板：列表 + 批量清理。 */

import { computed, ref } from "vue";
import PanelHead from "@store/modules/admin/shared/components/PanelHead.vue";
import AdminTabs from "@store/modules/admin/shared/components/AdminTabs.vue";
import DataTable from "@store/modules/admin/shared/components/DataTable.vue";
import { adminApi } from "@store/core/http/http";
import { asListItems, errorMessage } from "@store/core/model/store-types";
import { useToastStore } from "@store/core/utils/toast";
import { useConfirmStore } from "@store/core/utils/confirm";
import { useAdminRefreshStore } from "@store/modules/admin/shared/model/refresh";
import { dt } from "@store/modules/admin/shared/model/format";
import { useAdminTabs, type AdminTabItem } from "@store/modules/admin/shared/composables/use-admin-tabs";

interface AuditItem {
  id: string;
  createdAt?: string;
  actor?: string;
  action?: string;
  target?: string;
  detail?: string;
}

const COLUMNS = [
  { key: "createdAt", label: "时间", nowrap: true },
  { key: "actor", label: "操作人" },
  { key: "action", label: "动作" },
  { key: "target", label: "对象" },
  { key: "detail", label: "详情" },
  { key: "actions", label: "操作", nowrap: true },
];

const toast = useToastStore();
const confirm = useConfirmStore();
const refresh = useAdminRefreshStore();

const table = ref<InstanceType<typeof DataTable> | null>(null);
const purgeDays = ref<string | number>("90");
const purging = ref(false);

const tabs: AdminTabItem[] = [
  { key: "list", label: "审计列表" },
  { key: "purge", label: "批量清理" },
];

const { active, pick } = useAdminTabs(
  "audits",
  computed(() => tabs),
);

function reload() {
  // 保留当前页：删除 / 保存 / 手动刷新不应把管理员踢回第 1 页（`search()` 会 offset=0）。
  return table.value?.reload();
}

async function remove(item: AuditItem) {
  const label = `${item.action || ""} ${item.target || ""}`.trim() || item.id;
  const ok = await confirm.confirm({
    title: "删除审计记录",
    message: `将删除这条审计记录（${label}）。`,
    detail: "删除操作<b>不可恢复</b>，本次删除本身会写入一条新的审计记录。",
    confirmLabel: "删除",
    tone: "danger",
  });
  if (!ok) return;
  try {
    await adminApi(`/audit-logs/${item.id}`, { method: "DELETE" });
    toast.push("审计记录已删除");
    await reload();
  } catch (error) {
    toast.push(errorMessage(error, "操作失败"), "danger");
  }
}

async function purge() {
  const days = Number(purgeDays.value || 0);
  if (!Number.isInteger(days) || days < 1) {
    toast.push("清理天数必须是不小于 1 的整数。", "warning");
    return;
  }
  const ok = await confirm.confirm({
    title: "批量清理审计日志",
    message: `将删除 ${days} 天之前的所有审计记录。`,
    detail: "记录一旦清理<b>无法恢复</b>；本次清理会留下一条 <code>audit.purge</code> 记录作为凭据。",
    confirmLabel: "执行清理",
    tone: "danger",
  });
  if (!ok) return;
  purging.value = true;
  try {
    const result = await adminApi<{ deleted?: number }>(`/audit-logs?older_than_days=${encodeURIComponent(days)}`, {
      method: "DELETE",
    });
    toast.push(
      result.deleted ? `已清理 ${result.deleted} 条审计记录` : "没有需要清理的记录",
      result.deleted ? "success" : "warning",
    );
    refresh.bump("overview");
    await reload();
  } catch (error) {
    toast.push(errorMessage(error, "操作失败"), "danger");
  } finally {
    purging.value = false;
  }
}
</script>

<template>
  <section class="admin-panel active" data-domain="system">
    <PanelHead title="审计日志" desc="后台所有写操作的追溯记录，可单条删除或按时间批量清理" domain="系统">
      <button type="button" class="hb-button hb-button--secondary hb-button--sm" @click="reload">刷新</button>
    </PanelHead>

    <AdminTabs
      label="审计日志分区"
      panel-id-prefix="audits"
      :tabs="tabs"
      :active="active"
      @pick="pick"
    />

    <div
      v-show="active === 'list'"
      :id="'audits-tabpanel-list'"
      class="admin-tab-pane"
      role="tabpanel"
      :aria-labelledby="'audits-tab-list'"
    >
      <DataTable ref="table" path="/audit-logs" :columns="COLUMNS" empty-text="暂无审计记录">
        <template #default="{ items }">
          <tr v-for="item in asListItems<AuditItem>(items)" :key="item.id">
            <td class="nowrap">{{ dt(item.createdAt) }}</td>
            <td class="nowrap">
              <span v-if="item.actor" :title="item.actor">{{ item.actor }}</span>
              <template v-else>—</template>
            </td>
            <td class="nowrap">{{ item.action }}</td>
            <td class="mono">
              <span v-if="item.target" :title="item.target">{{ item.target }}</span>
              <template v-else>—</template>
            </td>
            <td>
              <span v-if="item.detail" :title="item.detail">{{ item.detail }}</span>
              <template v-else>—</template>
            </td>
            <td class="nowrap">
              <div class="row-actions">
                <button type="button" class="hb-button hb-button--danger hb-button--sm" @click="remove(item)">删除</button>
              </div>
            </td>
          </tr>
        </template>
      </DataTable>
    </div>

    <div
      v-show="active === 'purge'"
      :id="'audits-tabpanel-purge'"
      class="admin-tab-pane"
      role="tabpanel"
      :aria-labelledby="'audits-tab-purge'"
    >
      <div class="danger-zone">
        <h3>批量清理</h3>
        <p>
          按天数清理历史审计日志，用于控制表体积。<strong>清理动作本身也会被记录</strong>，
          但被清掉的记录无法恢复，请先确认天数再执行。
        </p>
        <div class="danger-zone__row">
          <label class="hb-field">
            <span>清理多少天之前的记录</span>
            <input v-model="purgeDays" class="hb-input purge-days" type="number" min="1" step="1" />
          </label>
          <button type="button" class="hb-button hb-button--danger hb-button--sm" :disabled="purging" @click="purge">
            {{ purging ? "清理中…" : "执行清理" }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
