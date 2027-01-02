<!-- 实体账户列表编辑器。 -->
<template>
  <AccountListRows
    :account-label="accountLabel"
    :entries="entries"
    :primary-index="primaryIndex"
    :hint="'每个账户绑定一个综合实体；字段映射对所有账户共用；★ 为主账户。'"
    :set-primary="setPrimary"
    :on-row-change="onRowChange"
    :add-row="addRow"
    :remove-row="removeRow"
  />
</template>

<script setup>
import { computed } from 'vue'
import AccountListRows from './AccountListRows.vue'
import { syncEntityAccounts } from '@/modules/energy/model/account/entity'
import { useBindingAccountListEditor } from '../../composables/bindings/use-binding-account-list-editor'

const props = defineProps({
  source: { type: Object, required: true },
  accountLabel: { type: String, default: '综合实体账户' },
})

const source = props.source

function ensureEntries() {
  if (!Array.isArray(source.accountEntities)) {
    source.accountEntities = [{ entityId: '', label: '' }]
  }
  return source.accountEntities
}

const entries = computed(() => source.accountEntities || [])

const { primaryIndex, onRowChange, setPrimary, addRow, removeRow } = useBindingAccountListEditor({
  source,
  entries,
  ensureEntries,
  sync: syncEntityAccounts,
  createEmptyRow: () => ({ entityId: '', label: '' }),
})
</script>
