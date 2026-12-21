<!-- 通知播报规则区段。 -->
<template>
  <div class="alert-notify-tts wk-space-y-3">
    <SettingsCard static extra-class="arn-workspace">
      <FlowBand
        :steps="notifyFlowSteps"
        class="arn-flow-band"
        collapsible
        default-collapsed
        toggle-label="流程概览"
        :collapsed-summary="notifyFlowSummary"
      >
        <template #stats>
          <FlowStat
            :label="'规则数'"
            :value="voice.customTtsAlerts.length"
            tone="accent"
            val-tone="accent"
          />
          <FlowStat
            :label="'播报开关'"
            :value="voice.ttsAlerts?.enabled ? '已启用' : '已关闭'"
            :tone="voice.ttsAlerts?.enabled ? 'emerald' : 'rose'"
            :val-tone="voice.ttsAlerts?.enabled ? 'emerald' : 'rose'"
          />
        </template>
      </FlowBand>
      <header class="alert-notify__head">
        <span v-if="voice.customTtsAlerts.length" class="alert-notify__badge">{{
          `${voice.customTtsAlerts.length} 条`
        }}</span>
        <button
          type="button"
          class="settings-btn-ghost wk-text-xs"
          :disabled="!voice.ttsAlerts?.enabled"
          @click="addCustomAlert"
        >
          <Plus class="wk-w-14 wk-h-14" /> {{ '添加规则' }}
        </button>
      </header>
    </SettingsCard>

    <div v-if="voice.customTtsAlerts.length" class="wk-space-y-3">
      <div v-for="(rule, idx) in voice.customTtsAlerts" :key="rule.id" class="alert-custom-card">
        <div class="alert-custom-card__head">
          <label class="settings-check-row wk-mb-0 wk-flex-1">
            <input v-model="rule.enabled" type="checkbox" class="settings-checkbox" />
            <input
              v-model="rule.label"
              type="text"
              class="settings-field wk-text-xs wk-flex-1"
              :placeholder="'规则名称'"
            />
          </label>
          <button
            type="button"
            class="settings-list-btn settings-list-btn--danger"
            :aria-label="'删除播报规则'"
            @click="removeCustomAlert(idx)"
          >
            <Trash2 class="wk-w-16 wk-h-16" />
          </button>
        </div>
        <div class="settings-form-grid">
          <div>
            <label class="settings-form-label wk-mb-1">{{ '通知级别' }}</label>
            <HosSelect
              variant="settings"
              block
              trigger-class="wk-text-xs"
              v-model="rule.notificationLevel"
            >
              <option value="">{{ '任意' }}</option>
              <option value="danger">{{ '危险' }}</option>
              <option value="warn">{{ '警告' }}</option>
              <option value="info">{{ '信息' }}</option>
            </HosSelect>
          </div>
          <div>
            <label class="settings-form-label wk-mb-1">{{ '消息包含' }}</label>
            <input aria-label="'门铃'"
              v-model="rule.messageContains"
              type="text"
              class="settings-field wk-text-xs"
              :placeholder="'门铃'"
            />
          </div>
          <div class="wk-col-span-2">
            <label class="settings-form-label wk-mb-1">{{ '来源包含' }}</label>
            <input aria-label="'alert-rule / advisor-tip'"
              v-model="rule.sourceContains"
              type="text"
              class="settings-field wk-text-xs"
              :placeholder="'alert-rule / advisor-tip'"
            />
          </div>
        </div>
        <VoiceSpeechComposer
          :presets="customAlertSpeechModes"
          :active-preset="rule.speechMode || 'notify_read'"
          :custom-text="rule.speechText || ''"
          :preview-template="composeCustomAlertTemplate(rule.speechMode, rule.speechText)"
          :preview-vars="{ message: '有人按门铃', name: '门铃', level: 'info' }"
          :custom-label="'固定播报文字'"
          :custom-placeholder="'例如：{{message}}'"
          :show-custom-field="rule.speechMode === 'fixed'"
          compact
          @update:active-preset="rule.speechMode = $event"
          @update:custom-text="rule.speechText = $event"
        />
      </div>
    </div>
    <SettingsEmptyState
      v-else
      :icon="Bell"
      title="暂无通知播报规则"
      description="可按通知级别、消息或来源关键词匹配播报"
      tone="amber"
    >
      <template #actions>
        <button
          type="button"
          class="settings-premium-empty__btn settings-premium-empty__btn--accent"
          :disabled="!voice.ttsAlerts?.enabled"
          @click="addCustomAlert"
        >
          <Plus class="wk-w-14 wk-h-14" /> {{ '添加规则' }}
        </button>
      </template>
    </SettingsEmptyState>
  </div>
</template>

<script setup>
import SettingsEmptyState from '@/modules/settings/components/shared/SettingsEmptyState.vue'
import { computed, unref } from 'vue'
import HosSelect from '@/modules/entities/components/entity-select/HosSelect.vue'
import { Bell, Filter, MessageSquare, Plus, Trash2, Volume2 } from '@lucide/vue'
import SettingsCard from '@/modules/settings/components/shell/SettingsCard.vue'
import FlowBand from '@/modules/settings/components/shared-layout/FlowBand.vue'
import FlowStat from '@/modules/settings/components/shared-layout/FlowStat.vue'
import VoiceSpeechComposer from '@/modules/voice/components/panels/SpeechComposer.vue'
import { useAlertRulesSection } from '../../model/panels/context'

const notifyFlowSteps = [
  { label: '应用通知', meta: '到达事件', icon: Bell, tone: 'in' },
  { label: '级别/关键词', meta: '多维匹配', icon: Filter, tone: 'mid' },
  { label: '话术合成', meta: '模板变量', icon: MessageSquare, tone: 'exec' },
  { label: 'TTS 播报', meta: '默认音箱', icon: Volume2, tone: 'out' },
]

const { voice, customAlertSpeechModes, composeCustomAlertTemplate, addCustomAlert, removeCustomAlert } =
  useAlertRulesSection([
    'voice',
    'customAlertSpeechModes',
    'composeCustomAlertTemplate',
    'addCustomAlert',
    'removeCustomAlert',
  ])

const notifyFlowSummary = computed(() => {
  const data = unref(voice)
  const on = data?.ttsAlerts?.enabled ? '已启用' : '已关闭'
  return `${data?.customTtsAlerts?.length || 0} 规则 · ${on}`
})
</script>

