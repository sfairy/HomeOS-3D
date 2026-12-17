<!-- 账户列表的**行区共用壳**：一行 = 主账户星标 + 实体选择 + 备注 + 删除，底部「添加账户」。 -->
<template>
  <div class="account-list-editor">
    <label class="settings-form-label mb-1.5">{{ accountLabel }}</label>

    <div class="account-list-editor__rows">
      <div
        v-for="(row, idx) in entries"
        :key="stableKey(row)"
        class="account-list-editor__row account-list-editor__row--entity"
      >
        <button
          type="button"
          :class="[
            'account-list-editor__primary',
            primaryIndex === idx && 'account-list-editor__primary--active',
          ]"
          :title="primaryIndex === idx ? '当前为主账户' : '设为主账户'"
          @click="setPrimary(idx)"
        >
          {{ primaryIndex === idx ? '★' : '☆' }}
        </button>
        <EntityInput
          v-model="row.entityId"
          domain-filter="sensor"
          wrapper-class="account-list-editor__entity"
          :placeholder="entityPlaceholder"
          @update:model-value="onRowChange"
        />
        <input aria-label="'备注（可选）'"
          v-model="row.label"
          type="text"
          class="settings-field account-list-editor__label"
          :placeholder="'备注（可选）'"
          @input="onRowChange"
        />
        <button
          type="button"
          class="account-list-editor__remove"
          :disabled="entries.length <= 1"
          @click="removeRow(idx)"
        >
          ✕
        </button>
      </div>
    </div>

    <div class="account-list-editor__foot">
      <button type="button" class="settings-btn-ghost text-xs" @click="addRow">
        {{ '+ 添加账户' }}
      </button>
      <p class="bind-energy-hint account-list-editor__hint">
        {{ hint }}
      </p>
    </div>
  </div>
</template>

<script setup>
import EntityInput from '@/domain/entity/entity-input/EntityInput.vue'
import { stableKey } from '@/kernel/format/values'

defineProps({
  /** 标题文案（各来源对「账户」的叫法不同）。 */
  accountLabel: { type: String, required: true },
  /** 每行条目（来自 useBindingAccountListEditor 的 entries）。 */
  entries: { type: Array, required: true },
  /** 当前主账户下标。 */
  primaryIndex: { type: Number, required: true },
  /** 底部提示文案。 */
  hint: { type: String, required: true },
  /** 实体输入框 placeholder（空串 = 用 EntityInput 自己的默认文案）。 */
  entityPlaceholder: { type: String, default: '' },
  /** 设主账户。 */
  setPrimary: { type: Function, required: true },
  /** 行内任何字段变化。 */
  onRowChange: { type: Function, required: true },
  addRow: { type: Function, required: true },
  removeRow: { type: Function, required: true },
})
</script>
<style src="./styles.css"></style>
