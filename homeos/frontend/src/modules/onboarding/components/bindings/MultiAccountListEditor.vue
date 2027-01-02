<!-- 多实体账户列表编辑器。 -->
<template>
  <AccountListRows
    :account-label="accountLabel"
    :entries="entries"
    :primary-index="primaryIndex"
    :hint="'每个账户指定锚点实体（通常为 balance）；下方为当前选中账户的字段映射；★ 为主账户。'"
    entity-placeholder="sensor.gas_1234_balance"
    :set-primary="setPrimary"
    :on-row-change="onRowChange"
    :add-row="addRow"
    :remove-row="removeRow"
  />
</template>

<script setup>
import { computed } from 'vue'
import AccountListRows from './AccountListRows.vue'
import { syncMultiAccounts } from '@/modules/energy/model/account/entity'
import { useBindingAccountListEditor } from '../../composables/bindings/use-binding-account-list-editor'

const props = defineProps({
  source: { type: Object, required: true },
  accountLabel: { type: String, default: '多实体账户' },
})

const source = props.source

function ensureRowEntityMap(row) {
  if (!row.entityMap) row.entityMap = {}
}

function ensureEntries() {
  if (!Array.isArray(source.multiAccounts)) {
    source.multiAccounts = [{ entityId: '', label: '', entityMap: {} }]
  }
  return source.multiAccounts
}

const entries = computed(() => source.multiAccounts || [])

const { primaryIndex, onRowChange, setPrimary, addRow, removeRow } = useBindingAccountListEditor({
  source,
  entries,
  ensureEntries,
  sync: syncMultiAccounts,
  createEmptyRow: () => ({ entityId: '', label: '', entityMap: {} }),
  onBeforeSync: () => {
    for (const row of source.multiAccounts || []) ensureRowEntityMap(row)
  },
})
</script>
