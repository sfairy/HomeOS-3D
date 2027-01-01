/** 功能码词表（后台多个面板共用：选择器 + 表格里的中文名）。 */

import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { adminApi } from "@store/core/http/http";
import { errorMessage } from "@store/core/model/store-types";

interface FeatureCatalogItem {
  code: string;
  label?: string;
  description?: string;
  group?: string;
  groupLabel?: string;
  [key: string]: unknown;
}

interface FeatureGroup {
  key: string;
  label: string;
  [key: string]: unknown;
}

export const useFeatureCatalogStore = defineStore("featureCatalog", () => {
  const items = ref<FeatureCatalogItem[]>([]);
  const groups = ref<FeatureGroup[]>([]);
  const loading = ref(false);
  const loaded = ref(false);
  let inflight: Promise<void> | null = null;

  const labelByCode = computed(() => {
    const map = new Map<string, string>();
    for (const item of items.value) map.set(item.code, item.label || item.code);
    return map;
  });

  function label(code: string): string {
    return labelByCode.value.get(code) || code;
  }

  function cell(codes: string[]): string {
    if (!codes.length) return "—";
    return codes.map(label).join("、");
  }

  async function load(): Promise<void> {
    if (loaded.value) return;
    if (inflight) return inflight;
    loading.value = true;
    inflight = adminApi<{ items?: FeatureCatalogItem[]; groups?: FeatureGroup[] }>("/feature-codes")
      .then((data) => {
        items.value = data.items || [];
        groups.value = data.groups || [];
        loaded.value = true;
      })
      .catch((error) => {
        throw new Error(errorMessage(error, "功能码词表读取失败"));
      })
      .finally(() => {
        loading.value = false;
        inflight = null;
      });
    return inflight;
  }

  return { items, groups, loading, loaded, label, cell, load };
});
