<!-- 告警规则面板入口。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="alerts"
    icon-key="bell"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="alert-hub"
    body-class="alert-hub__body"
  >
    <template #actions>
      <button type="button"
        v-if="alertSection === 'inbox' && !editing"
        class="settings-btn-accent"
        @click="openCreate"
      >
        {{ '新建规则' }}
      </button>
      <button
        v-else-if="alertSection === 'inbox' && editing && editingDirty"
        type="button"
        class="settings-btn-ghost"
        @click="cancelEditingChanges"
      >
        {{ '取消修改' }}
      </button>
      <PendingSaveAction
        v-else-if="alertSection === 'voice'"
        :pending="voiceAlertsPending"
        :saving="voiceSaving"
        save-text="保存语音告警"
        @save="onSaveVoiceAlerts"
        @cancel="cancelVoiceAlerts"
      />
      <PendingSaveAction
        v-else-if="alertSection === 'dnd'"
        :pending="dndDirty ? 1 : 0"
        :saving="dndSaving"
        save-text="保存免打扰"
        @save="saveDnd"
        @cancel="cancelDndChanges"
      />
      <PendingSaveAction
        v-else-if="alertSection === 'earthquake'"
        :pending="earthquakePending"
        :saving="earthquakeSaving"
        :save-text="earthquakePending > 0 ? '保存地震预警' : '已保存'"
        saving-text="保存中…"
        :pending-label="earthquakePendingLabel"
        @save="saveEarthquake"
        @cancel="cancelEarthquakeChanges"
      />
    </template>

    <template #subnav>
      <HubSubnav v-model="alertSection" :sections="alertSubnavSections" />
    </template>

    <p
      v-if="voiceSaveTip"
      :class="['wk-text-xs wk-px-1', voiceSaveFailed ? 'wk-text-danger' : 'wk-text-success']"
    >
      {{ voiceSaveTip }}
    </p>

    <!-- 告警编辑态跨区段仍挂在 overlay：inbox 用 v-show 保编辑草稿；其余闲置区段 v-if 减负 -->
    <AlertRulesInboxSection v-show="alertSection === 'inbox'" />
    <AlertRulesVoiceSection v-if="alertSection === 'voice'" />
    <AlertRulesEarthquakeSection v-if="alertSection === 'earthquake'" />
    <AlertRulesDndSection v-if="alertSection === 'dnd'" />

    <template #overlay>
      <div v-if="editing" ref="editOverlayRef" class="settings-modal-overlay" @click.self="closeEditing">
        <!-- role/aria-modal 与 Esc、焦点陷阱、背景隔离成套存在：只加 Esc 的浮层在读屏里仍与背景连成一片，只加 role 的浮层键盘 Tab 会跑到后面的设置项上去。 -->
        <div
          ref="editPanelRef"
          class="settings-modal-panel alert-edit-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="alert-edit-title"
        >
          <header class="alert-edit-modal__head">
            <div>
              <p class="alert-edit-modal__eyebrow">{{ editing.id ? '编辑规则' : '新建规则' }}</p>
              <h3 id="alert-edit-title" class="alert-edit-modal__title">
                {{ editing.id ? '编辑应用内规则' : '新建应用内规则' }}
              </h3>
            </div>
            <span
              :class="[
                'alert-edit-modal__level',
                `alert-edit-modal__level--${editing.level || 'info'}`,
              ]"
              >{{ editing.level || 'info' }}</span
            >
          </header>

          <div class="alert-edit-modal__body">
            <section class="alert-edit-section alert-edit-section--presets">
              <h4 class="alert-edit-section__title">{{ '常用场景模板' }}</h4>
              <div class="alert-preset-row">
                <button
                  v-for="preset in alertRulePresets"
                  :key="preset.id"
                  type="button"
                  class="alert-preset-chip"
                  :title="preset.description"
                  @click="applyQuickTemplate(preset)"
                >
                  {{ preset.label }}
                </button>
                <span class="alert-preset-chip alert-preset-chip--custom">{{ '自定义规则' }}</span>
              </div>
              <p class="alert-edit-hint">
                {{ ALERT_PRESET_HINT }}
              </p>
              <p class="alert-edit-hint alert-preset-link-hint">
                {{ ALERT_DOORBELL_LINK_HINT }}
              </p>
            </section>

            <section class="alert-edit-section alert-edit-section--basic">
              <h4 class="alert-edit-section__title">{{ '基本信息' }}</h4>
              <div class="alert-edit-fields">
                <label class="alert-edit-field">
                  <span class="alert-edit-field__label">{{ '规则名称' }}</span>
                  <input v-model="editing.name" :placeholder="'规则名称'" class="settings-field" />
                </label>
                <label class="alert-edit-field">
                  <span class="alert-edit-field__label">{{ '目标实体' }}</span>
                  <EntityInput v-model="editing.entityId" :placeholder="'实体（留空=任意）'" />
                </label>
                <label class="alert-edit-field alert-edit-field--span">
                  <span class="alert-edit-field__label">{{ '消息模板（可选）' }}</span>
                  <input
                    v-model="editing.messageTemplate"
                    :placeholder="ALERT_TEMPLATE_PLACEHOLDER"
                    class="settings-field wk-font-mono wk-text-xs"
                  />
                </label>
              </div>
              <div class="alert-edit-var-row">
                <p class="alert-edit-hint">{{ ALERT_TEMPLATE_HINT }}</p>
                <button
                  v-for="item in alertTemplateVariables"
                  :key="item.key"
                  type="button"
                  class="alert-var-chip"
                  :title="item.hint"
                  @click="insertTemplateVar(item.key)"
                >
                  {{ item.key }}
                </button>
              </div>
            </section>

            <section class="alert-edit-section alert-edit-section--notify">
              <h4 class="alert-edit-section__title">{{ '通知选项' }}</h4>
              <div class="alert-edit-fields alert-edit-fields--notify">
                <label class="alert-edit-field">
                  <span class="alert-edit-field__label">{{ '告警级别' }}</span>
                  <HosSelect variant="settings" block v-model="editing.level">
                    <option value="info">{{ 'info · 信息' }}</option>
                    <option value="warn">{{ 'warn · 警告' }}</option>
                    <option value="danger">{{ 'danger · 危险' }}</option>
                  </HosSelect>
                </label>
                <label class="alert-edit-field">
                  <span class="alert-edit-field__label">{{ '冷却周期' }}</span>
                  <div class="alert-edit-inline">
                    <input
                      v-model.number="cooldownDisplay"
                      type="number"
                      min="0"
                      step="any"
                      :placeholder="'冷却时长'"
                      class="settings-field wk-flex-1"
                    />
                    <HosSelect
                      variant="settings"
                      block
                      class="wk-flex-1 wk-min-w-0"
                      :model-value="cooldownUnit"
                      @update:model-value="setCooldownUnit($event)"
                    >
                      <option value="minute">{{ '分钟' }}</option>
                      <option value="hour">{{ '小时' }}</option>
                    </HosSelect>
                  </div>
                </label>
                <label class="alert-edit-field alert-edit-field--span">
                  <span class="alert-edit-field__label">{{ '推送标题（可选）' }}</span>
                  <input
                    v-model="editing.title"
                    :placeholder="'留空时使用系统默认标题'"
                    class="settings-field"
                  />
                </label>
                <label class="alert-edit-field">
                  <span class="alert-edit-field__label">{{ '持续成立（秒）' }}</span>
                  <input
                    v-model.number="editing.forSeconds"
                    type="number"
                    min="0"
                    step="1"
                    :placeholder="'0 = 立即触发'"
                    class="settings-field"
                  />
                </label>
                <label class="alert-edit-field">
                  <span class="alert-edit-field__label">{{ '回落延迟（秒）' }}</span>
                  <input
                    v-model.number="editing.clearDelaySeconds"
                    type="number"
                    min="0"
                    step="1"
                    :placeholder="'0 = 立即解除'"
                    class="settings-field"
                  />
                </label>
                <label class="alert-edit-field">
                  <span class="alert-edit-field__label">{{ '未确认升级（分钟）' }}</span>
                  <input
                    v-model.number="editing.escalationMinutes"
                    type="number"
                    min="0"
                    step="1"
                    :placeholder="'0 = 不升级'"
                    class="settings-field"
                  />
                </label>
                <label class="alert-edit-field">
                  <span class="alert-edit-field__label">{{ '提示音（仅 danger）' }}</span>
                  <input
                    v-model="editing.sound"
                    :placeholder="'如 alarm_critical.caf，留空用默认'"
                    class="settings-field"
                  />
                </label>
                <label class="alert-edit-field">
                  <span class="alert-edit-field__label">{{ '附带摄像头快照（可选）' }}</span>
                  <EntityInput
                    v-model="editing.cameraEntityId"
                    :placeholder="'如 camera.front_door；填了按门铃通知下发'"
                  />
                </label>
              </div>
              <p class="alert-edit-hint">{{ ALERT_COOLDOWN_HINT }}</p>
              <p class="alert-edit-hint">{{ ALERT_TITLE_HINT }}</p>
              <label class="settings-check-row alert-edit-enable">
                <input v-model="editing.enabled" type="checkbox" class="settings-checkbox" />
                <span>启用此规则</span>
              </label>
              <div class="alert-edit-channels">
                <span class="alert-edit-field__label">推送渠道</span>
                <div class="alert-edit-channels__chips">
                  <button
                    v-for="ch in ALERT_CHANNEL_OPTIONS"
                    :key="ch.id"
                    type="button"
                    class="alert-edit-channel"
                    :class="{ 'alert-edit-channel--on': (editing.channels || []).includes(ch.id) }"
                    :aria-pressed="(editing.channels || []).includes(ch.id)"
                    @click="toggleAlertChannel(ch.id)"
                  >
                    {{ ch.label }}
                  </button>
                </div>
                <p class="alert-edit-hint">
                  默认写入通知中心；勾选后额外推送到 Email / WebPush / 企业微信（需在智能管家 · 消息通道配置）。
                </p>
              </div>
            </section>

            <section class="alert-edit-section alert-edit-section--trigger">
              <h4 class="alert-edit-section__title">{{ '触发条件' }}</h4>
            <div class="alert-edit-modes">
              <button
                type="button"
                :class="[
                  'alert-edit-mode',
                  editing.conditionMode === 'visual' && 'alert-edit-mode--active',
                ]"
                @click="setConditionMode('visual')"
              >
                {{ '单条件' }}
              </button>
              <button
                type="button"
                :class="[
                  'alert-edit-mode',
                  editing.conditionMode === 'compound' && 'alert-edit-mode--active',
                ]"
                @click="setConditionMode('compound')"
              >
                {{ '组合 AND/OR' }}
              </button>
              <button
                type="button"
                :class="[
                  'alert-edit-mode',
                  editing.conditionMode === 'raw' && 'alert-edit-mode--active',
                ]"
                @click="editing.conditionMode = 'raw'"
              >
                {{ '高级 DSL' }}
              </button>
            </div>

            <template v-if="editing.conditionMode === 'compound'">
              <div v-for="(clause, idx) in editing.clauses" :key="stableKey(clause)" class="alert-edit-clause">
                <div class="alert-edit-clause__head">
                  <span class="alert-edit-clause__index">{{ idx + 1 }}</span>
                  <span class="alert-edit-clause__label">{{
                    idx === 0 ? '首条条件' : '追加条件'
                  }}</span>
                  <button
                    v-if="editing.clauses.length > 1"
                    type="button"
                    class="alert-edit-clause__remove"
                    aria-label="移除条件"
                    @click="removeClause(idx)"
                  >
                    {{ '移除' }}
                  </button>
                </div>
                <div v-if="idx > 0" class="alert-edit-field">
                  <span class="alert-edit-field__label">{{ '与上一条件' }}</span>
                  <HosSelect
                    variant="settings"
                    block
                    v-model="clause.join"
                    @change="syncConditionFromVisual"
                  >
                    <option value="&&">{{ 'AND（且）' }}</option>
                    <option value="||">{{ 'OR（或）' }}</option>
                  </HosSelect>
                </div>
                <div class="alert-edit-visual">
                <HosSelect
                  variant="settings"
                  block
                  v-model="clause.condType"
                  @change="syncClause(clause)"
                >
                  <option value="state">{{ '状态等于' }}</option>
                  <option value="contains">{{ '状态包含' }}</option>
                  <option value="numeric">{{ '数值比较' }}</option>
                  <option value="attr">{{ '属性比较' }}</option>
                </HosSelect>
                <template v-if="clause.condType === 'state'">
                  <input aria-label="'期望状态'"
                    v-model="clause.condValue"
                    :placeholder="'期望状态'"
                    class="settings-field"
                    @input="syncClause(clause)"
                  />
                </template>
                <template v-else-if="clause.condType === 'contains'">
                  <input aria-label="'包含文字，如 motion'"
                    v-model="clause.condValue"
                    :placeholder="'包含文字，如 motion'"
                    class="settings-field"
                    @input="syncClause(clause)"
                  />
                </template>
                <template v-else-if="clause.condType === 'numeric'">
                  <div class="alert-edit-inline">
                    <HosSelect
                      variant="settings"
                      block
                      class="wk-flex-1 wk-min-w-0"
                      v-model="clause.condOp"
                      @change="syncClause(clause)"
                    >
                      <option value="==">=</option>
                      <option value="!=">≠</option>
                      <option value=">">&gt;</option>
                      <option value=">=">≥</option>
                      <option value="<">&lt;</option>
                      <option value="<=">≤</option>
                    </HosSelect>
                    <input aria-label="条件值"
                      v-model="clause.condValue"
                      type="number"
                      class="settings-field wk-flex-1"
                      @input="syncClause(clause)"
                    />
                  </div>
                </template>
                <template v-else>
                  <input aria-label="'属性名'"
                    v-model="clause.condAttr"
                    :placeholder="'属性名'"
                    class="settings-field"
                    @input="syncClause(clause)"
                  />
                  <div class="alert-edit-inline alert-edit-inline--span">
                    <HosSelect
                      variant="settings"
                      block
                      class="wk-flex-1 wk-min-w-0"
                      v-model="clause.condOp"
                      @change="syncClause(clause)"
                    >
                      <option value="==">=</option>
                      <option value="!=">≠</option>
                      <option value=">">&gt;</option>
                      <option value=">=">≥</option>
                      <option value="<">&lt;</option>
                      <option value="<=">≤</option>
                      <option value="contains">{{ '包含' }}</option>
                    </HosSelect>
                    <input aria-label="条件值"
                      v-model="clause.condValue"
                      class="settings-field wk-flex-1"
                      @input="syncClause(clause)"
                    />
                  </div>
                </template>
                </div>
              </div>
              <button
                type="button"
                class="settings-btn-ghost wk-text-xs"
                aria-label="添加条件"
                @click="addClause"
              >
                {{ '+ 添加条件' }}
              </button>
              <p class="alert-edit-dsl">
                {{ '生成条件：' }}<code>{{ editing.condition }}</code>
              </p>
            </template>
            <template v-else-if="editing.conditionMode !== 'raw'">
              <div class="alert-edit-visual">
                <HosSelect
                  variant="settings"
                  block
                  v-model="editing.condType"
                  @change="syncConditionFromVisual"
                >
                  <option value="state">{{ '状态等于' }}</option>
                  <option value="contains">{{ '状态包含' }}</option>
                  <option value="numeric">{{ '数值比较' }}</option>
                  <option value="attr">{{ '属性比较' }}</option>
                </HosSelect>
                <template v-if="editing.condType === 'state'">
                  <input aria-label="'期望状态，如 on / off'"
                    v-model="editing.condValue"
                    :placeholder="'期望状态，如 on / off'"
                    class="settings-field"
                    @input="syncConditionFromVisual"
                  />
                </template>
                <template v-else-if="editing.condType === 'contains'">
                  <input aria-label="'包含文字，如 motion'"
                    v-model="editing.condValue"
                    :placeholder="'包含文字，如 motion'"
                    class="settings-field"
                    @input="syncConditionFromVisual"
                  />
                </template>
                <template v-else-if="editing.condType === 'numeric'">
                  <div class="alert-edit-inline">
                    <HosSelect
                      variant="settings"
                      block
                      class="wk-flex-1 wk-min-w-0"
                      v-model="editing.condOp"
                      @change="syncConditionFromVisual"
                    >
                      <option value="==">=</option>
                      <option value="!=">≠</option>
                      <option value=">">&gt;</option>
                      <option value=">=">≥</option>
                      <option value="<">&lt;</option>
                      <option value="<=">≤</option>
                    </HosSelect>
                    <input aria-label="条件值"
                      v-model="editing.condValue"
                      type="number"
                      class="settings-field wk-flex-1"
                      @input="syncConditionFromVisual"
                    />
                  </div>
                </template>
                <template v-else>
                  <input aria-label="'属性名'"
                    v-model="editing.condAttr"
                    :placeholder="'属性名'"
                    class="settings-field"
                    @input="syncConditionFromVisual"
                  />
                  <div class="alert-edit-inline alert-edit-inline--span">
                    <HosSelect
                      variant="settings"
                      block
                      class="wk-flex-1 wk-min-w-0"
                      v-model="editing.condOp"
                      @change="syncConditionFromVisual"
                    >
                      <option value="==">=</option>
                      <option value="!=">≠</option>
                      <option value=">">&gt;</option>
                      <option value=">=">≥</option>
                      <option value="<">&lt;</option>
                      <option value="<=">≤</option>
                      <option value="contains">{{ '包含' }}</option>
                    </HosSelect>
                    <input aria-label="条件值"
                      v-model="editing.condValue"
                      class="settings-field wk-flex-1"
                      @input="syncConditionFromVisual"
                    />
                  </div>
                </template>
              </div>
              <p class="alert-edit-dsl">
                {{ '生成条件：' }}<code>{{ editing.condition }}</code>
              </p>
            </template>
            <input aria-label="'条件 DSL'"
              v-else
              v-model="editing.condition"
              :placeholder="'条件 DSL'"
              class="settings-field wk-font-mono wk-text-xs"
            />
          </section>
          </div>

          <div class="settings-modal-actions alert-edit-modal__actions">
            <button type="button" class="settings-modal-btn-cancel" @click="closeEditing">
              {{ '取消' }}
            </button>
            <button type="button" class="settings-btn-accent alert-edit-modal__save" @click="saveRule">
              {{ '保存' }}
            </button>
          </div>
        </div>
      </div>
    </template>
  </PageShell>
</template>

<script setup>
import '@/modules/security/styles/panels-alerts-alert-rules.css'
import '@/modules/settings/styles/shared-overrides-notifications-earthquake.css'
import HosSelect from '@/modules/entities/components/entity-select/HosSelect.vue'
import { stableKey } from '@/core/format/values'
import { toRef, ref, watch, computed, provide } from 'vue'
import PageShell from '@/core/ui/shell/PageShell.vue'
import HubSubnav from '@/core/ui/shared-layout/HubSubnav.vue'
import PendingSaveAction from '@/modules/settings/components/shared/PendingSaveAction.vue'
import EntityInput from '@/modules/entities/components/entity-input/EntityInput.vue'
import { useAlertRulesPanel } from '@/modules/security/composables/panels/use-alert-rules'
import { useRegisterSettingsTabPending } from '@/modules/layout/pending'
import { useSettingsSidebarReentryReset } from '@/core/ui/hub-viewport'
import AlertRulesInboxSection from './AlertRulesInboxSection.vue'
import AlertRulesVoiceSection from './AlertRulesVoiceSection.vue'
import AlertRulesDndSection from './AlertRulesDndSection.vue'
import AlertRulesEarthquakeSection from './AlertRulesEarthquakeSection.vue'
import { ALERT_RULES_KEY } from '../../model/panels/context'
import { useFocusTrap } from '@/core/ui/use-focus-trap'
import { useEscLayer } from '@/core/ui/use-esc-stack'
import { useBackgroundInert } from '@/core/ui/use-background-inert'
import { useBodyScrollLock } from '@/core/ui/use-body-scroll-lock'

const props = defineProps({ activeTab: { type: String, default: '' } })

// 推送渠道选项：Email / WebPush / 企业微信
const ALERT_CHANNEL_OPTIONS = [
  { id: 'email', label: 'Email' },
  { id: 'webpush', label: 'WebPush' },
  { id: 'wecom', label: '企业微信' },
]

// 场景模板提示：点击 chip 一键填充编辑表单
const ALERT_PRESET_HINT = '点击模板即填充名称 / 实体 / 条件 / 冷却 / 消息模板；套用后请按自家实体 ID 微调。'

// 消息模板占位提示与可用变量说明（变量插值语法由后端 {{key}} 解析）
const ALERT_TEMPLATE_PLACEHOLDER = '如：{{name}} 变为 {{state}}'
const ALERT_TEMPLATE_HINT = '支持 {{state}} {{val}} {{name}} {{unit}} 变量，点击插入：'

// 外部推送标题说明：Email 主题 / WebPush 通知标题 / 企业微信标题
const ALERT_TITLE_HINT = '用于 Email 主题与 WebPush / 企业微信通知标题；留空时分别使用系统默认标题。'

// 冷却周期说明：分钟级用于高频传感器，小时级用于低电量等慢变化场景
const ALERT_COOLDOWN_HINT = '冷却期内同规则不重复推送；填 0 表示不限制（如门铃等事件型规则）。'

// 门铃联动提示：说明模板触发后的实时画面联动能力（窄屏下需保持横向折行）
const ALERT_DOORBELL_LINK_HINT = '门铃模板触发后可联动摄像头查看实时画面；配置了门锁实体时，弹窗内支持一键开门。'

function toggleAlertChannel(id) {
  if (!editing.value) return
  const list = Array.isArray(editing.value.channels) ? [...editing.value.channels] : []
  const i = list.indexOf(id)
  if (i >= 0) list.splice(i, 1)
  else list.push(id)
  editing.value.channels = list
}

// 告警规则面板 composable：聚合编辑/保存/各类待保存计数
const panel = useAlertRulesPanel(toRef(props, 'activeTab'))
const {
  alertSection,
  alertSubnavSections,
  editing,
  editingDirty,
  voiceAlertsPending,
  voiceSaving,
  voiceSaveTip,
  voiceSaveFailed,
  dndSaving,
  dndDirty,
  hasPendingChanges,
  earthquakePending,
  earthquakePendingLabel,
  earthquakeSaving,
  saveEarthquake,
  cancelEarthquakeChanges,
  cancelDndChanges,
  cancelVoiceAlerts,
  alertRuleGroups,
  voice,
  openCreate,
  saveDnd,
  onSaveVoiceAlerts,
  saveRule,
  closeEditing,
  cancelEditingChanges,
  setConditionMode,
  syncConditionFromVisual,
  syncClause,
  addClause,
  removeClause,
  alertRulePresets,
  alertTemplateVariables,
  cooldownUnit,
  cooldownDisplay,
  setCooldownUnit,
  applyQuickTemplate,
  insertTemplateVar,
} = panel

useRegisterSettingsTabPending('alerts', () => hasPendingChanges.value, panel.revertAllAlertDrafts)

/** 规则编辑浮层的最外层节点与面板：焦点陷阱管面板，背景隔离要的是整层（含遮罩）。 */
const editOverlayRef = ref(null)
const editPanelRef = ref(null)
/** 浮层可见性：焦点陷阱 / Esc 层级 / 背景隔离 / 滚动锁共用同一判据。 */
const editActive = computed(() => !!editing.value)

useFocusTrap(editPanelRef, editActive)
// Esc 关掉规则编辑：它铺满设置页，取消入口只有底部那个按钮与点遮罩。
useEscLayer(editActive, () => closeEditing())
useBackgroundInert(editOverlayRef, editActive)
useBodyScrollLock(editActive, '告警规则编辑')

// 语音告警/免打扰/自定义播报的当前子 Tab
const alertVoiceTab = ref('security')
const alertDndTab = ref('schedule')
const alertCustomSubTab = ref('entity')

// 自定义语音规则总数（实体播报 + 通知播报）
const customVoiceRuleCount = computed(
  () => (voice.value.entityTtsAlerts?.length || 0) + (voice.value.customTtsAlerts?.length || 0),
)

// 语音告警 Tab 元信息（emoji + 强调色）
const ALERT_VOICE_TAB_META = {
  security: { emoji: '🛡️', accent: 'var(--hos-color-info-text)' },
  life: { emoji: '🌿', accent: 'var(--hos-color-success-text)' },
  notify: { emoji: '🔔', accent: 'var(--hos-color-accent)' },
  custom: { emoji: '✨', accent: 'var(--hos-color-accent-strong)' },
}

// 语音告警 Tab 列表：规则分组 + 自定义 Tab
const alertVoiceTabs = computed(() => [
  ...alertRuleGroups.value.map((g) => {
    const meta = ALERT_VOICE_TAB_META[g.id] || ALERT_VOICE_TAB_META.notify
    return {
      id: g.id,
      label: g.label,
      emoji: meta.emoji,
      count: g.items.length,
      accent: meta.accent,
    }
  }),
  {
    id: 'custom',
    label: '自定义',
    emoji: ALERT_VOICE_TAB_META.custom.emoji,
    count: customVoiceRuleCount.value || undefined,
    accent: ALERT_VOICE_TAB_META.custom.accent,
  },
])

const alertCustomSubTabs = computed(() => [
  {
    id: 'entity',
    label: '实体播报',
    emoji: '📍',
    count: voice.value.entityTtsAlerts?.length || undefined,
    accent: 'var(--hos-color-accent-strong)',
  },
  {
    id: 'notify',
    label: '通知播报',
    emoji: '🔔',
    count: voice.value.customTtsAlerts?.length || undefined,
    accent: 'var(--hos-color-accent)',
  },
])

// 免打扰子 Tab：静默时段 / 影响说明
const alertDndTabs = [
  { id: 'schedule', label: '静默时段', emoji: '🌙', accent: 'var(--hos-color-accent-strong)' },
  { id: 'impact', label: '影响说明', emoji: '💡', accent: 'var(--hos-color-accent)' },
]

/** 进入语音页签时可选子 Tab（避免 watch 把 custom 重置回 security） */
let voiceSectionIntent = null

// 跳转语音区段并指定子 Tab
function openVoiceSection({ voiceTab = 'security', customSubTab = 'entity' } = {}) {
  voiceSectionIntent = { voiceTab, customSubTab }
  alertSection.value = 'voice'
}

// 跳转到自定义语音 → 实体播报子 Tab
function openVoiceEntityTts() {
  openVoiceSection({ voiceTab: 'custom', customSubTab: 'entity' })
}

// 通过 provide 向子区段共享面板状态与子 Tab
provide(ALERT_RULES_KEY, {
  ...panel,
  alertVoiceTab,
  alertDndTab,
  alertVoiceTabs,
  alertDndTabs,
  alertCustomSubTab,
  alertCustomSubTabs,
  openVoiceSection,
  openVoiceEntityTts,
})

// 切换区段时重置子 Tab（语音/免打扰），保留 voiceSectionIntent 指定的子 Tab
watch(alertSection, (sec) => {
  if (sec === 'voice') {
    if (voiceSectionIntent) {
      alertVoiceTab.value = voiceSectionIntent.voiceTab
      alertCustomSubTab.value = voiceSectionIntent.customSubTab
      voiceSectionIntent = null
    } else {
      alertVoiceTab.value = 'security'
      alertCustomSubTab.value = 'entity'
    }
    return
  }
  if (sec === 'dnd') {
    alertDndTab.value = 'schedule'
  }
})

function resetAlertsHubTabs() {
  alertSection.value = 'inbox'
  alertVoiceTab.value = 'security'
  alertDndTab.value = 'schedule'
  alertCustomSubTab.value = 'entity'
}

useSettingsSidebarReentryReset(() => props.activeTab, 'alerts', resetAlertsHubTabs)
</script>

