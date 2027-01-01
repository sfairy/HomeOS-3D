/** 管理台「列表 + 编辑」面板的公共骨架。 */
import { computed, ref } from "vue";
import type { Ref } from "vue";
import { useRoute } from "vue-router";
import { type AdminTabItem, useAdminTabs } from "@store/modules/admin/shared/composables/use-admin-tabs";

/** 骨架对表格实例的最小要求：`search()`（重置页码）与 `reload()`（保留页码）。 */
interface AdminListTable {
  /** 让表格重置页码后按当前筛选条件重新取数（筛选变化时用）。 */
  search: () => Promise<void>;
  /** 保留当前页按当前筛选条件重新取数（删除 / 保存 / 手动刷新时用）。 */
  reload: () => Promise<void>;
}

interface AdminListOptions {
  /** 列表表格实例。由调用方声明而不是本函数创建：模板里的字符串 `ref="table"` 只与「本文件内用 `ref()` 声明的变量」建立类型联系，从这里解构出去类型检查会认为未使用。 */
  table: Ref<AdminListTable | null>;
  /** 适配 `useAdminTabs` 的持久化键，各面板唯一（如 `products`）。 */
  tabKey: string;
  /** 列表分区标题。 */
  listLabel: string;
  /** 编辑分区标题。 */
  formLabel: string;
  /** 是否读取 `route.query.status_filter` 作为初始状态（默认 true）。 */
  initialStatusFromRoute?: boolean;
  /** 关键字初始值（默认空；订单页会读 route.query.keyword）。 */
  initialKeyword?: string;
  /** 各面板特有的筛选参数（日期区间、reviewOnly、expiring_days 等）。 */
  extraParams?: () => Record<string, string>;
  /** 重置时清理面板特有筛选 refs（随后统一调一次 search）。 */
  onReset?: () => void;
  /** 自定义 tabs（如列表 + 手动签发 + 修正授权）；不传用默认列表/表单两段；传 false 表示无 tabs。 */
  customTabs?: (() => AdminTabItem[]) | false;
}

interface AdminList {
  keyword: Ref<string>;
  status: Ref<string>;
  /** 传给 `DataTable` 的查询参数（空值不下发）。 */
  params: Ref<Record<string, string>>;
  editorOpen: Ref<boolean>;
  saving: Ref<boolean>;
  /** 让表格按当前筛选条件重新取数。 */
  reload: () => unknown;
  /** 清空筛选并重新取数。 */
  reset: () => void;
  closeEditor: () => void;
  /** 草稿写好后调用：打开编辑抽屉并切到表单分区。 */
  beginEdit: () => void;
  tabs: Ref<AdminTabItem[]>;
  active: Ref<string>;
  pick: (key: string) => void;
  reveal: (key: string) => void;
}

export function useAdminList(options: AdminListOptions): AdminList {
  const { table } = options;
  const route = useRoute();
  const keyword = ref(options.initialKeyword ?? "");
  const status = ref(options.initialStatusFromRoute === false ? "" : String(route.query.status_filter || ""));
  const editorOpen = ref(false);
  const saving = ref(false);

  const params = computed<Record<string, string>>(() => {
    const next: Record<string, string> = {};
    if (keyword.value.trim()) next.keyword = keyword.value.trim();
    if (status.value) next.status_filter = status.value;
    if (options.extraParams) Object.assign(next, options.extraParams());
    return next;
  });

  const tabs = computed<AdminTabItem[]>(() => {
    if (typeof options.customTabs === "function") return options.customTabs();
    if (options.customTabs === false) return [];
    return [
      { key: "list", label: options.listLabel },
      { key: "form", label: options.formLabel, hidden: !editorOpen.value },
    ];
  });

  const tabsState =
    options.customTabs === false
      ? {
          active: ref("list"),
          pick: (_key: string) => {},
          reveal: (_key: string) => {},
        }
      : useAdminTabs(options.tabKey, tabs);

  /** 刷新当前页：保留 offset。 */
  const reload = () => table.value?.reload();

  function reset() {
    keyword.value = "";
    status.value = "";
    options.onReset?.();
    void table.value?.search();
  }

  function closeEditor() {
    editorOpen.value = false;
  }

  function beginEdit() {
    editorOpen.value = true;
    tabsState.reveal("form");
  }

  return {
    keyword,
    status,
    params,
    editorOpen,
    saving,
    reload,
    reset,
    closeEditor,
    beginEdit,
    tabs,
    active: tabsState.active,
    pick: tabsState.pick,
    reveal: tabsState.reveal,
  };
}
