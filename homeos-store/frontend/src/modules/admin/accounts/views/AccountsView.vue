<script setup lang="ts">
/** 账号面板：列表 + 编辑。 */

import { computed, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { AdminTabItem } from "@store/modules/admin/shared/composables/use-admin-tabs";
import { useAdminTabs } from "@store/modules/admin/shared/composables/use-admin-tabs";
import PanelHead from "@store/modules/admin/shared/components/PanelHead.vue";
import AdminTabs from "@store/modules/admin/shared/components/AdminTabs.vue";
import DataTable from "@store/modules/admin/shared/components/DataTable.vue";
import RowMenu from "@store/modules/admin/shared/components/RowMenu.vue";
import { adminApi } from "@store/core/http/http";
import { asListItems, errorMessage } from "@store/core/model/store-types";
import { useToastStore } from "@store/core/utils/toast";
import { useConfirmStore } from "@store/core/utils/confirm";
import { useAdminDialogsStore } from "@store/modules/admin/shared/model/dialogs";
import { num } from "@store/modules/admin/shared/model/format";
import { isPasswordPolicyCompliant, PASSWORD_POLICY_MESSAGE } from "@homeos/shared/security/password-policy";

interface Account {
  id: string;
  username?: string | null;
  email?: string;
  isAdmin?: boolean;
  isActive?: boolean;
  emailVerifiedAt?: string | null;
  licenseCount?: number;
  balance?: unknown;
  referralCode?: string;
  [key: string]: unknown;
}

const COLUMNS = [
  { key: "username", label: "账号", nowrap: true },
  { key: "email", label: "邮箱", nowrap: true },
  { key: "role", label: "角色", nowrap: true },
  { key: "licenseCount", label: "授权数", nowrap: true },
  { key: "balance", label: "余额", nowrap: true },
  { key: "referralCode", label: "邀请码", nowrap: true },
  { key: "status", label: "状态", nowrap: true },
  { key: "actions", label: "操作", nowrap: true },
];

const router = useRouter();
const toast = useToastStore();
const confirm = useConfirmStore();
const dialogs = useAdminDialogsStore();

const table = ref<InstanceType<typeof DataTable> | null>(null);
const keyword = ref("");
const role = ref("");
const status = ref("");

const params = computed<Record<string, string>>(() => {
  const next: Record<string, string> = {};
  if (keyword.value.trim()) next.keyword = keyword.value.trim();
  if (role.value) next.role = role.value;
  if (status.value) next.status_filter = status.value;
  return next;
});

const editorOpen = ref(false);
const saving = ref(false);

const draft = reactive({
  id: "",
  username: "",
  email: "",
  newPassword: "",
  isAdmin: false,
  isActive: true,
  emailVerified: false,
});

const tabs = computed<AdminTabItem[]>(() => [
  { key: "list", label: "账号列表" },
  { key: "form", label: "编辑账号", hidden: !editorOpen.value },
]);

const { active, pick, reveal } = useAdminTabs("accounts", tabs);

function reload() {
  // 保留当前页：删除 / 保存 / 手动刷新不应把管理员踢回第 1 页（`search()` 会 offset=0）。
  return table.value?.reload();
}

function reset() {
  keyword.value = "";
  role.value = "";
  status.value = "";
  void reload();
}

function openEditor(account: Account) {
  draft.id = account.id;
  draft.username = account.username || "";
  draft.email = account.email || "";
  draft.newPassword = "";
  draft.isAdmin = Boolean(account.isAdmin);
  draft.isActive = Boolean(account.isActive);
  draft.emailVerified = Boolean(account.emailVerifiedAt);
  editorOpen.value = true;
  reveal("form");
}

function closeEditor() {
  editorOpen.value = false;
}

async function save() {
  const payload: Record<string, unknown> = {
    email: draft.email.trim(),
    isAdmin: draft.isAdmin,
    isActive: draft.isActive,
    emailVerified: draft.emailVerified,
  };
  const username = draft.username.trim();
  if (username) payload.username = username;
  const password = draft.newPassword;
  if (password) {
    if (!isPasswordPolicyCompliant(password)) {
      toast.push(PASSWORD_POLICY_MESSAGE, "danger");
      return;
    }
    payload.newPassword = password;
  }
  // 账号编辑可以一键提权（isAdmin）或停用（isActive）—— 后果是「得到/失去后台全权」。此前点保存即生效，没有任何确认。
  const impacts: string[] = [];
  if (draft.isAdmin) impacts.push("设为<b>管理员</b>（可获得后台全部权限）");
  if (!draft.isActive) impacts.push("<b>停用</b>该账号（立即无法登录）");
  if (password) impacts.push("<b>重置密码</b>（该账号所有登录会话立刻失效）");
  if (impacts.length) {
    const ok = await confirm.confirm({
      title: "确认修改账号？",
      message: `将保存账号 ${draft.username || draft.email} 的修改。`,
      detail: impacts.join("；") + "。",
      confirmLabel: "保存",
      tone: "danger",
    });
    if (!ok) return;
  }
  saving.value = true;
  try {
    await adminApi(`/accounts/${draft.id}`, { method: "PATCH", body: JSON.stringify(payload) });
    toast.push(password ? "账号已更新，该账号的登录会话已全部失效" : "账号已更新");
    closeEditor();
    await reload();
  } catch (error) {
    toast.push(errorMessage(error, "操作失败"), "danger");
  } finally {
    saving.value = false;
  }
}

function openLedger(account: Account) {
  void router.push({ path: "/admin/ledger", query: { account_id: account.id } });
}

function adjust(account: Account) {
  void dialogs.askAdjust({ accountId: account.id, label: account.email || account.id });
}

async function removeAccount(account: Account) {
  const email = account.email || account.id;
  const licenses = Number(account.licenseCount || 0);
  const ok = await confirm.confirm({
    title: "删除账号",
    message: `将永久删除账号 ${email}。`,
    detail: licenses
      ? `该账号有 <b>${licenses}</b> 条授权，删除会被拒绝。请改用「编辑 → 取消启用」来停用。`
      : "只有当该账号没有任何授权、订单、积分流水时才会删除成功；否则系统会退回并提示改用停用。",
    confirmLabel: "永久删除",
    tone: "danger",
  });
  if (!ok) return;
  try {
    await adminApi(`/accounts/${account.id}`, { method: "DELETE" });
    toast.push("账号已删除");
    await reload();
  } catch (error) {
    toast.push(errorMessage(error, "操作失败"), "danger");
  }
}
</script>

<template>
  <section class="admin-panel active" data-domain="licensing">
    <PanelHead
      title="账号"
      desc="可改账号名、邮箱、角色、重置密码；购买与授权仍以邮箱为主线。只有未产生过授权/订单/积分的干净账号才能删除"
      domain="授权"
    />

    <AdminTabs
      label="账号分区"
      panel-id-prefix="accounts"
      :tabs="tabs"
      :active="active"
      @pick="pick"
    />

    <div
      v-show="active === 'list'"
      :id="'accounts-tabpanel-list'"
      class="admin-tab-pane"
      role="tabpanel"
      :aria-labelledby="'accounts-tab-list'"
    >
      <div class="panel-toolbar">
        <input v-model="keyword" class="hb-input" aria-label="账号、邮箱或邀请码关键字" placeholder="账号 / 邮箱 / 邀请码" />
        <select v-model="role" class="hb-select" aria-label="按角色筛选">
          <option value="">全部角色</option>
          <option value="user">普通用户</option>
          <option value="admin">管理员</option>
        </select>
        <select v-model="status" class="hb-select" aria-label="按账号状态筛选">
          <option value="">全部状态</option>
          <option value="active">已启用</option>
          <option value="inactive">已停用</option>
          <option value="unverified">邮箱未验证</option>
        </select>
        <button type="button" class="hb-button hb-button--secondary hb-button--sm" @click="reload">查询</button>
        <button type="button" class="hb-button hb-button--ghost hb-button--sm" @click="reset">重置</button>
      </div>

      <DataTable ref="table" path="/accounts" :columns="COLUMNS" :params="params" empty-text="没有符合条件的账号">
        <template #default="{ items }">
          <tr v-for="account in asListItems<Account>(items)" :key="account.id">
            <td class="nowrap">
              <span v-if="account.username" :title="account.username">{{ account.username }}</span>
              <template v-else>—</template>
            </td>
            <td class="nowrap">
              <span v-if="account.email" :title="account.email">{{ account.email }}</span>
              <template v-else>—</template>
            </td>
            <td class="nowrap">{{ account.isAdmin ? "管理员" : "用户" }}</td>
            <td class="nowrap">{{ num(account.licenseCount) }}</td>
            <td class="nowrap">{{ account.balance }}</td>
            <td class="nowrap mono">{{ account.referralCode || "—" }}</td>
            <td class="nowrap">
              <span v-if="account.isActive" class="pill pill--success">正常</span>
              <span v-else class="pill pill--danger">已停用</span>
            </td>
            <td class="nowrap">
              <div class="row-actions">
                <button type="button" class="hb-button hb-button--secondary hb-button--sm" @click="openEditor(account)">
                  编辑
                </button>
                <RowMenu>
                  <button class="menu__item" type="button" @click="openLedger(account)">查看积分流水</button>
                  <button class="menu__item" type="button" @click="adjust(account)">人工调账</button>
                  <button class="menu__item is-danger" type="button" @click="removeAccount(account)">删除账号</button>
                </RowMenu>
              </div>
            </td>
          </tr>
        </template>
      </DataTable>
    </div>

    <div
      v-if="editorOpen"
      v-show="active === 'form'"
      :id="'accounts-tabpanel-form'"
      class="admin-tab-pane"
      role="tabpanel"
      :aria-labelledby="'accounts-tab-form'"
    >
      <div v-if="editorOpen" class="hb-card admin-editor">
        <div class="hb-card__body">
          <h3 class="admin-editor__title">编辑账号 <span class="mono">{{ draft.username || draft.email }}</span></h3>
          <p class="admin-editor__hint">
            改密码会<b>立即踢掉该账号的全部登录会话</b>；审计日志只记录「改过密码」，不记录明文。购买与授权归属以邮箱为准。
          </p>
          <form class="admin-grid admin-grid--wide" @submit.prevent="save">
            <label class="hb-field">
              <span>账号</span>
              <input
                v-model="draft.username"
                class="hb-input"
                minlength="3"
                maxlength="64"
                pattern="[^@\s]{3,64}"
                placeholder="登录用账号"
              />
            </label>
            <label class="hb-field">
              <span>邮箱</span>
              <input v-model="draft.email" class="hb-input" type="email" required />
            </label>
            <label class="hb-field">
              <span>新密码（留空则不改，至少 8 位且含字母与数字）</span>
              <input
                v-model="draft.newPassword"
                class="hb-input"
                type="password"
                minlength="8"
                autocomplete="new-password"
                placeholder="至少 8 位，含字母与数字"
              />
            </label>
            <div class="hb-check-group">
              <label class="hb-check"><input v-model="draft.isAdmin" type="checkbox" /> 管理员</label>
              <label class="hb-check"><input v-model="draft.isActive" type="checkbox" /> 启用</label>
              <label class="hb-check"><input v-model="draft.emailVerified" type="checkbox" /> 邮箱已验证</label>
            </div>
            <div class="admin-form-actions admin-grid__full">
              <button class="hb-button hb-button--primary hb-button--sm" type="submit" :disabled="saving">
                {{ saving ? "保存中…" : "保存" }}
              </button>
              <button class="hb-button hb-button--secondary hb-button--sm" type="button" @click="closeEditor">
                取消
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  </section>
</template>
