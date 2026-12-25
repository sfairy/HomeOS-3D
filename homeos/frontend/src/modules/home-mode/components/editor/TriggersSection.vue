<!-- 家庭模式编辑器「自动触发器」分区。管理触发器列表（定时/门锁/状态变化/日历外出），支持启用禁用、紧凑态主从导航、聚焦定位与触发推荐洞察展示。 -->
<template>
  <div
    :class="[
      'hm-panel__section',
      'hm-triggers-hub',
      activeDraft.triggers?.length && 'hm-panel__section--fill',
    ]"
  >
    <div class="hm-section-head">
      <div>
        <h4 class="hm-section-head__title">
          <Clock class="wk-w-16 wk-h-16 ht-text-danger" />
          {{ '自动触发器' }}
        </h4>
        <p class="hm-section-head__desc">
          {{ '可选，留空则仅手动切换；多条触发器为「任一满足即激活」' }}
        </p>
      </div>
      <div class="hm-section-head__actions">
        <template v-if="isCompact">
          <button type="button" class="hm-chip-btn" @click="expandAll">{{ '列表视图' }}</button>
          <button type="button" class="hm-chip-btn" @click="collapseAll">{{ '收起详情' }}</button>
        </template>
        <button type="button" class="hm-chip-btn hm-chip-btn--sky" @click="$emit('add-trigger')">
          <Plus class="wk-w-12 wk-h-12" /> {{ '添加触发器' }}
        </button>
      </div>
    </div>

    <InsightCard
      :title="recommendations.title || '家庭模式推荐'"
      :summary="recommendations.summary"
      :actionable="recommendations.hasActionable"
      :groups="recommendations.groups"
      :banners="recommendations.banners"
      :visible="recommendations.hasActionable"
    />

    <div v-if="!activeDraft.triggers?.length" class="hm-premium-empty hm-premium-empty--sky">
      <Clock class="hm-premium-empty__icon" />
      <p class="hm-premium-empty__title">{{ '未配置自动触发' }}</p>
      <p class="hm-premium-empty__desc">
        {{ '留空时仅支持顶栏手动切换；可添加定时、门锁或状态变化触发' }}
      </p>
      <button type="button" class="hm-premium-empty__btn" @click="$emit('add-trigger')">
        <Plus class="wk-w-14 wk-h-14" /> {{ '添加第一个触发器' }}
      </button>
    </div>

    <template v-else>
      <div :class="['hm-section-body', isCompact && !expandedAll && 'hm-section-body--split']">
        <div :class="isCompact && !expandedAll && 'hm-master-detail'">
          <HomeModeItemNav
            v-if="isCompact && !expandedAll"
            :items="triggerNavItems"
            :active-index="activeTabIndex"
            head-label="条触发器"
            aria-label="触发器导航"
            @select="selectItem"
          />

          <div
            :class="
              isCompact && !expandedAll ? 'hm-item-detail hm-item-detail--pane' : 'hm-item-detail'
            "
          >
            <div
              v-if="isCompact && !expandedAll && !renderedTriggers.length"
              class="hm-item-detail-empty"
            >
              {{ '从左侧选择一条触发器进行编辑' }}
            </div>

            <div v-else class="hm-trigger-list">
              <div
                v-for="{ tr, tidx } in renderedTriggers"
                :key="tidx"
                :class="[
                  'hm-trigger-card',
                  tr.enabled === false && 'hm-trigger-card--disabled',
                  pulseIndex === tidx && 'hm-trigger-card--focus-pulse',
                ]"
                :ref="(el) => setCardRef(tidx, el)"
              >
                <div class="hm-trigger-card__head">
                  <label class="hm-trigger-card__enable" title="启用/禁用此触发器">
                    <input
                      type="checkbox"
                      :checked="tr.enabled !== false"
                      @change="toggleTriggerEnabled(tidx, $event)"
                      class="hm-trigger-card__enable-input"
                    />
                    <span class="hm-trigger-card__enable-switch" />
                  </label>
                  <span class="hm-trigger-card__index">{{ tidx + 1 }}</span>
                  <HosSelect
                    variant="home-mode"
                    fit
                    trigger-class="hm-trigger-card__type"
                    v-model="tr.type"
                    @update:model-value="applyTriggerDefaults(tr)"
                  >
                    <option v-for="opt in triggerTypeOptions" :key="opt.id" :value="opt.id">
                      {{ opt.label }}
                    </option>
                  </HosSelect>
                  <p class="hm-trigger-card__desc">
                    {{ triggerTypeOptions.find((o) => o.id === tr.type)?.desc }}
                  </p>
                  <button
                    type="button"
                    class="hm-action-del hm-action-del--visible"
                    :aria-label="'删除触发器'"
                    @click="activeDraft.triggers.splice(tidx, 1)"
                  >
                    <Trash2 class="wk-w-14 wk-h-14" />
                  </button>
                </div>

                <div
                  v-if="tr.type === 'calendar_away'"
                  class="hm-trigger-hint hm-trigger-hint--info"
                >
                  {{ '系统会读取外部日历的「外出/away」标记自动激活此模式，无需额外配置。' }}
                </div>

                <div
                  v-if="tr.type === 'lock_unlock' || tr.type === 'state'"
                  class="hm-trigger-card__body"
                >
                  <label class="hm-field__label">{{ '实体（留空=任意同类）' }}</label>
                  <EntityInput
                    v-model="tr.entityId"
                    :placeholder="
                      tr.type === 'lock_unlock' ? 'lock.front_door' : 'binary_sensor.xxx'
                    "
                    :domain-filter="tr.type === 'lock_unlock' ? 'lock' : ''"
                    wrapper-class="hm-entity-input"
                  />
                </div>

                <div
                  v-if="tr.type === 'time'"
                  class="hm-trigger-card__body hm-trigger-card__body--row"
                >
                  <label class="hm-field__label hm-field__label--inline">{{ '每天' }}</label>
                  <input aria-label="触发时间"
                    v-model="tr.at"
                    type="time"
                    class="hm-field__input hm-field__input--time"
                    @change="normalizeTriggerTime(tr)"
                  />
                </div>

                <div v-if="tr.type === 'sun'" class="hm-trigger-card__body hm-trigger-card__body--row">
                  <HosSelect variant="home-mode" fit trigger-class="hm-field__input" v-model="tr.event">
                    <option value="sunrise">{{ '日出' }}</option>
                    <option value="sunset">{{ '日落' }}</option>
                  </HosSelect>
                  <label class="hm-field__label hm-field__label--inline">{{ '偏移' }}</label>
                  <input aria-label="日出日落偏移分钟"
                    v-model.number="tr.offsetMinutes"
                    type="number"
                    min="-180"
                    max="180"
                    step="5"
                    class="hm-field__input hm-field__input--time"
                    @change="clampSunOffset(tr)"
                  />
                  <span class="hm-trigger-hint hm-trigger-hint--inline">
                    {{ '分钟（负=提前）' }}
                  </span>
                </div>

                <div v-if="tr.type === 'state'" class="hm-trigger-card__body">
                  <div class="hm-trigger-transition">
                    <div class="hm-trigger-transition__field">
                      <label class="hm-field__label">{{ '来自（from，可选）' }}</label>
                      <input aria-label="'off'"
                        v-model="tr.from"
                        type="text"
                        :placeholder="'off'"
                        class="hm-field__input"
                      />
                    </div>
                    <span class="hm-trigger-transition__arrow" aria-hidden="true">→</span>
                    <div class="hm-trigger-transition__field">
                      <label class="hm-field__label">{{ '变为（to）' }}</label>
                      <input aria-label="'on'"
                        v-model="tr.to"
                        type="text"
                        :placeholder="'on'"
                        class="hm-field__input"
                      />
                    </div>
                  </div>
                </div>

                <div
                  v-if="tr.type === 'state' || tr.type === 'lock_unlock'"
                  class="hm-trigger-card__body hm-trigger-card__body--row"
                >
                  <label class="hm-field__label hm-field__label--inline">{{ '持续' }}</label>
                  <input
                    aria-label="持续秒数"
                    v-model.number="tr.forSeconds"
                    type="number"
                    min="0"
                    step="1"
                    class="hm-field__input hm-field__input--time"
                  />
                  <span class="hm-trigger-hint hm-trigger-hint--inline">{{ '秒后触发（0=立即）' }}</span>
                </div>

                <div
                  v-if="tr.type && tr.type !== 'manual'"
                  class="hm-trigger-card__body hm-trigger-days"
                >
                  <label class="hm-field__label">{{ '生效日（不选=每天）' }}</label>
                  <div class="hm-trigger-days__row" role="group" aria-label="触发星期">
                    <label v-for="day in WEEKDAYS" :key="day.value" class="hm-trigger-days__item">
                      <input
                        type="checkbox"
                        :checked="isTriggerDay(tr, day.value)"
                        @change="toggleTriggerDay(tr, day.value, $event)"
                      />
                      <span>{{ day.label }}</span>
                    </label>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { ref, computed, nextTick } from 'vue'
import HosSelect from '@/modules/entities/components/entity-select/HosSelect.vue'
import { Clock, Plus, Trash2 } from '@lucide/vue'
import EntityInput from '@/modules/entities/components/entity-input/EntityInput.vue'
import InsightCard from '@/modules/entities/components/InsightCard.vue'
import HomeModeItemNav from '@/modules/home-mode/components/HomeModeItemNav.vue'
import { useHomeModeItemExpansion, useHomeModeItemFocus } from '../../model/editor/index'
import { useHomeModeRecommend } from '../../model/panel'
import { normalizeHomeModeTimeAt } from '@homeos/shared/home'
import { describeTriggerSubtitle, normalizeSunOffset } from '@/modules/home-mode/model/trigger-summary'

const activeDraft = defineModel('activeDraft', { type: Object, required: true })

const props = defineProps({
  triggerTypeOptions: { type: Array, default: () => [] },
  triggerFocusEpoch: { type: Number, default: 0 },
  triggerFocusIndex: { type: [Number, null], default: null },
  triggerLogs: { type: Array, default: () => [] },
  activeMode: { type: Object, default: null },
})

defineEmits(['add-trigger'])

// 触发推荐洞察：基于当前模式触发器与日志派生推荐卡片数据
const { recommendations } = useHomeModeRecommend(
  () => [
    {
      id: String(props.activeMode?.id || activeDraft.value?.id || 'draft'),
      name: String(props.activeMode?.name || activeDraft.value?.name || '当前模式'),
      triggers: activeDraft.value?.triggers,
    },
  ],
  () => props.triggerLogs,
)

const triggerCount = computed(() => activeDraft.value?.triggers?.length ?? 0)
// 展开态：紧凑态主从导航、展开/收起与激活索引
const { isCompact, expandedAll, activeTabIndex, selectItem, focusItem, expandAll, collapseAll } =
  useHomeModeItemExpansion(triggerCount)

const cardRefs = ref({})

// 收集触发器卡片 DOM 引用，用于聚焦时滚入可视区
function setCardRef(index, el) {
  if (el) cardRefs.value[index] = el
  else delete cardRefs.value[index]
}

// 聚焦脉冲：epoch/index 变化时聚焦对应触发器并滚入可视区
const { pulseIndex } = useHomeModeItemFocus(
  () => props.triggerFocusEpoch,
  () => props.triggerFocusIndex,
  async (index) => {
    focusItem(index)
    await nextTick()
    await nextTick()
    cardRefs.value[index]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  },
)

// 归一化定时触发器的时间字符串
function normalizeTriggerTime(tr) {
  const normalized = normalizeHomeModeTimeAt(tr?.at)
  if (normalized) tr.at = normalized
}

/** 切换触发器类型时补齐该类型的默认字段（否则日出/日落的「事件」是空的）。 */
function applyTriggerDefaults(tr) {
  if (tr.type !== 'sun') return
  tr.event = tr.event === 'sunset' ? 'sunset' : 'sunrise'
  tr.offsetMinutes = normalizeSunOffset(tr.offsetMinutes)
}

/** 日出/日落偏移夹到 ±180 分钟（归一逻辑在 utils，组件只写回）。 */
function clampSunOffset(tr) {
  tr.offsetMinutes = normalizeSunOffset(tr?.offsetMinutes)
}

// 紧凑态导航条目：每条触发器的标签与副标题
const triggerNavItems = computed(() =>
  (activeDraft.value?.triggers ?? []).map((tr, i) => {
    const meta = triggerTabSubtitle(tr)
    return {
      index: i,
      label: triggerTabLabel(tr),
      meta: meta || undefined,
      placeholder: false,
    }
  }),
)

// 实际渲染的触发器：展开态返回全部，紧凑态仅返回当前激活项
const renderedTriggers = computed(() => {
  const triggers = activeDraft.value?.triggers ?? []
  if (!isCompact.value || expandedAll.value) {
    return triggers.map((tr, tidx) => ({ tr, tidx }))
  }
  if (activeTabIndex.value != null && triggers[activeTabIndex.value]) {
    return [{ tr: triggers[activeTabIndex.value], tidx: activeTabIndex.value }]
  }
  return []
})

// 取触发器在导航中的主标签（类型文案）
function triggerTabLabel(tr) {
  return props.triggerTypeOptions.find((o) => o.id === tr.type)?.label || tr.type || '触发器'
}

// 取触发器在导航中的副标题（时间/日出日落/实体/状态迁移）：纯函数在 utils 里，组件只做转发 —— 每加一种触发器类型都不该抬高这里的圈复杂度。
function triggerTabSubtitle(tr) {
  return describeTriggerSubtitle(tr)
}

function toggleTriggerEnabled(idx, triggerIndex) {
  const target = triggerIndex.target
  if (activeDraft.value.triggers[idx]) {
    activeDraft.value.triggers[idx].enabled = target.checked
  }
}

const WEEKDAYS = [
  { value: 0, label: '日' },
  { value: 1, label: '一' },
  { value: 2, label: '二' },
  { value: 3, label: '三' },
  { value: 4, label: '四' },
  { value: 5, label: '五' },
  { value: 6, label: '六' },
]

function isTriggerDay(tr, day) {
  return Array.isArray(tr?.days) && tr.days.includes(day)
}

function toggleTriggerDay(tr, day, event) {
  const checked = Boolean(event?.target?.checked)
  const current = Array.isArray(tr.days) ? [...tr.days] : []
  const next = checked ? [...new Set([...current, day])] : current.filter((item) => item !== day)
  tr.days = next.length ? next.sort((a, b) => a - b) : undefined
}
</script>

<style scoped src="@/modules/home-mode/styles/editor-triggers-section.css"></style>
