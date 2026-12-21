<!-- 显示与缩放区段。配置整页等比缩放开关、侧边栏停靠位置（左/右）、页面最大宽度、右侧信息栏宽度，并提供宽度预设与匹配当前屏幕。 -->
<template>
  <div class="settings-hub-section">
    <SettingsCard static :extra-class="scalingEnabled ? 'ldp-scaling-on' : ''">
      <CardIntro
        :icon="Maximize2"
        :icon-class="scalingEnabled ? 'ldp-ic-on' : 'ldp-ic-off'"
        :orb-class="scalingEnabled ? 'ldp-orb-on' : 'ldp-orb-off'"
        eyebrow="整页等比缩放"
        :description="'以设计基准完整显示并自适应当前窗口（含锁屏、弹窗）。画布始终等比缩放到刚好铺满窗口，不会出现滚动条；窗口很窄时字号会同比变小。平板默认关闭（户型图改用局部缩放）。'"
      >
        <template #actions>
          <button
            type="button"
            :class="['settings-btn-accent wk-shrink-0', scalingEnabled && 'settings-btn-ghost']"
            :title="scalingTooNarrow ? `当前窗口 ${viewportW}×${viewportH} 完整显示需 ×${requiredScale.toFixed(3)}，低于建议的 ×${MIN_SCALE}，文字会明显变小` : ''"
            @click="$emit('toggle-scaling')"
          >
            {{ scalingEnabled ? '关闭缩放' : '开启缩放' }}
          </button>
        </template>
      </CardIntro>
      <p
        v-if="phoneFluid"
        class="wk-mt-3 wk-text-xs ldp-c-warn wk-leading-relaxed"
        role="note"
      >
        当前为手机视口（{{ viewportW }}×{{ viewportH }}px）：整页等比缩放会把 {{ activeDesignWidth }}px 设计稿压到 ×{{ requiredScale.toFixed(3) }}，正文只剩几像素，因此此处自动按流式布局渲染。偏好已保留，换回平板 / 桌面后自动恢复。
      </p>
      <p
        v-else-if="scalingTooNarrow"
        class="wk-mt-3 wk-text-xs ldp-c-warn wk-leading-relaxed"
        role="note"
      >
        当前窗口 {{ viewportW }}×{{ viewportH }}px 完整显示设计基准需 ×{{ requiredScale.toFixed(3) }}，低于建议的可读比例 ×{{ MIN_SCALE }}；开启后会按 ×{{ requiredScale.toFixed(3) }} 渲染，内容仍能完整显示，但文字会明显变小。
      </p>
      <p v-else-if="clampHint" class="wk-mt-3 wk-text-xs ldp-c-warn wk-leading-relaxed" role="note">
        {{ clampHint }}
      </p>
      <div v-if="scalingEnabled" class="wk-mt-4 wk-flex wk-flex-wrap wk-items-center wk-gap-3">
        <div
          class="wk-flex wk-items-center wk-gap-1.5 wk-bg-black-40 wk-border ldp-scale-badge wk-rounded-lg wk-px-3 wk-py-1.5"
        >
          <span class="wk-text-xs ldp-c-muted wk-font-bold wk-uppercase wk-tracking-widest">{{
            '当前缩放比'
          }}</span>
          <span class="wk-text-sm wk-font-black ldp-c-indigo wk-font-mono">× {{ scale.toFixed(3) }}</span>
          <span v-if="scalingEnabled && scaleClamped" class="wk-text-11-px wk-font-bold ldp-c-warn"
            >字号偏小</span
          >
        </div>
        <div
          class="wk-flex wk-items-center wk-gap-1.5 wk-bg-black-40 wk-border wk-border-white-10 wk-rounded-lg wk-px-3 wk-py-1.5"
        >
          <span class="wk-text-xs ldp-c-muted wk-font-bold wk-uppercase wk-tracking-widest">{{
            '设计基准'
          }}</span>
          <span class="wk-text-sm wk-font-black ldp-c-text wk-font-mono"
            >{{ activeDesignWidth }}×{{ designHeight }}</span
          >
        </div>
        <div
          class="wk-flex wk-items-center wk-gap-1.5 wk-bg-black-40 wk-border wk-border-white-10 wk-rounded-lg wk-px-3 wk-py-1.5"
        >
          <span class="wk-text-xs ldp-c-muted wk-font-bold wk-uppercase wk-tracking-widest">{{
            '画布'
          }}</span>
          <span class="wk-text-sm wk-font-black ldp-c-text wk-font-mono"
            >{{ canvasW }}×{{ canvasH }}</span
          >
        </div>
        <div
          class="wk-flex wk-items-center wk-gap-1.5 wk-bg-black-40 wk-border wk-border-white-10 wk-rounded-lg wk-px-3 wk-py-1.5"
        >
          <span class="wk-text-xs ldp-c-muted wk-font-bold wk-uppercase wk-tracking-widest">{{
            '实际渲染'
          }}</span>
          <span class="wk-text-sm wk-font-black ldp-c-text wk-font-mono"
            >{{ viewportW }}×{{ viewportH }}</span
          >
        </div>
      </div>
      <div v-if="!scalingEnabled" class="wk-mt-4 wk-pt-4 wk-border-t wk-border-white-5 wk-flex wk-items-center wk-gap-2">
        <Info class="wk-w-14 wk-h-14 ldp-c-faint wk-shrink-0" />
        <p class="wk-text-xs ldp-c-muted wk-leading-relaxed">
          {{ '关闭时页面按「最大宽度」自然铺满。适合超宽显示器；平板可用户型图局部缩放，需要整屏等比时再开启。' }}
        </p>
      </div>
    </SettingsCard>

    <SettingsCard full static>
      <SectionHead
        :title="'布局尺寸与停靠'"
        :description="'控制侧边栏位置、页面最大宽度与右侧信息栏宽度'"
        bordered
      />

      <div class="wk-mt-5 wk-space-y-5">
        <div>
          <label class="settings-form-label wk-mb-2">{{ '侧边功能区停靠位置' }}</label>
          <div class="wk-flex wk-gap-2">
            <button type="button"
              :class="[
                'wk-flex-1 wk-py-3 wk-border wk-rounded-xl wk-font-bold wk-transition-all wk-text-sm',
                layoutConfig.panelPosition === 'right'
                  ? 'ldp-pos-btn--active'
                  : 'ldp-pos-btn--idle',
              ]"
              @click="layoutConfig.panelPosition = 'right'"
            >
              {{ '停靠在屏幕右侧 (默认)' }}
            </button>
            <button type="button"
              :class="[
                'wk-flex-1 wk-py-3 wk-border wk-rounded-xl wk-font-bold wk-transition-all wk-text-sm',
                layoutConfig.panelPosition === 'left' ? 'ldp-pos-btn--active' : 'ldp-pos-btn--idle',
              ]"
              @click="layoutConfig.panelPosition = 'left'"
            >
              {{ '停靠在屏幕左侧' }}
            </button>
          </div>
        </div>

        <div class="settings-slider-group wk-mt-5">
          <RangeField
            v-model="layoutConfig.pageMaxWidth"
            :label="'中控页面最大宽度'"
            :min="1024"
            :max="3840"
            :step="SETTINGS_RANGE_STEP.layoutWidth"
            unit="px"
            input-wide
          >
            <div class="wk-flex wk-flex-wrap wk-gap-2 wk-mt-3">
              <button
                v-for="preset in widthPresets"
                :key="preset.w"
                type="button"
                class="settings-btn-ghost wk-text-12-px wk-px-3 wk-py-1.5"
                @click="$emit('apply-width-preset', preset.w)"
              >
                {{ preset.label }}
              </button>
              <button
                type="button"
                class="settings-btn-accent wk-text-12-px wk-px-3 wk-py-1.5"
                @click="$emit('auto-match-resolution')"
              >
                {{
                  '匹配当前屏幕 ({w}×{h})'
                    .replace('{w}', String(screenHint))
                    .replace('{h}', String(screenHeightHint))
                }}
              </button>
            </div>
            <p class="wk-text-xs ldp-c-muted wk-mt-2">
              {{
                '平板推荐 1366×1024。可点「匹配当前屏幕」同步宽度与缩放基准高度，减少宽高比失配。'
              }}
            </p>
          </RangeField>

          <RangeField
            v-model="layoutConfig.rightPanelWidth"
            :label="'主页右侧信息栏宽度'"
            :min="200"
            :max="500"
            :step="SETTINGS_RANGE_STEP.panelPx"
            unit="px"
            input-wide
          >
            <p class="wk-text-xs ldp-c-muted wk-mt-2">
              {{ '即主页右边时间/天气部件、图表占用的宽度。放大可容纳更宽图表，但会挤压户型图。' }}
            </p>
          </RangeField>
        </div>
      </div>
    </SettingsCard>
  </div>
</template>

<script setup>
import { Maximize2, Info } from '@lucide/vue'
import SettingsCard from '@/modules/settings/components/shell/SettingsCard.vue'
import CardIntro from '@/modules/settings/components/shell/CardIntro.vue'
import SectionHead from '@/modules/settings/components/shared-layout/SectionHead.vue'
import RangeField from '@/modules/settings/components/shared-layout/RangeField.vue'
import { MIN_SCALE } from '@/core/ui/use-scaling'
import { computed } from 'vue'
import { SETTINGS_RANGE_STEP } from '@/modules/settings/model/settings'
import { useLayoutStore } from '@/modules/dashboard/model/layout/layout.store.ts'

const layoutStore = useLayoutStore()
const layoutConfig = layoutStore.layoutConfig

const props = defineProps({
  scalingEnabled: { type: Boolean, default: false },
  scale: { type: Number, default: 1 },
  scaleClamped: { type: Boolean, default: false },
  /** 手机视口：整页等比缩放会自动停用（字号会被压到不可读），偏好仍保留 */
  phoneFluid: { type: Boolean, default: false },
  activeDesignWidth: { type: Number, required: true },
  designHeight: { type: Number, required: true },
  /** 画布宽度（未乘缩放比）：桌面/大屏上会大于设计宽，用来吃满横向空间 */
  canvasWidth: { type: Number, default: 0 },
  /** 画布高度（未乘缩放比） */
  canvasHeight: { type: Number, default: 0 },
  viewportW: { type: Number, required: true },
  viewportH: { type: Number, required: true },
  widthPresets: { type: Array, default: () => [] },
  screenHint: { type: Number, required: true },
  screenHeightHint: { type: Number, required: true },
})

/** 当前窗口完整显示设计稿所需的原始缩放比（未封顶、未触底）。判定「是否触底」必须用这个比值，而不是固定宽度：1920×500 这类宽而矮的窗口宽度远超 768，纵向却严重触底；竖屏平板同理。 */
const requiredScale = computed(() =>
  Math.min(props.viewportW / props.activeDesignWidth, props.viewportH / props.designHeight),
)

/** 画布实际尺寸（未乘缩放比）。缩放关闭 / 手机视口退回流式时父组件不会给出画布值，此时画布就等于设计基准；缩放开启时画布会被拉长（竖屏）或拉宽（高度受限的宽屏），这里如实展示，用户才能看懂「为什么设计基准 1366×1024、屏幕是 1920×1080，但字变大了」。 */
const canvasW = computed(() => Math.round(props.canvasWidth || props.activeDesignWidth))
const canvasH = computed(() => Math.round(props.canvasHeight || props.designHeight))

/** 开启后缩放比会低于可读性警戒线（文字明显变小）。 */
const scalingTooNarrow = computed(() => {
  if (props.scalingEnabled) return false
  // 手机视口有独立的更准确提示（自动退回流式），不再叠加「字会很小」的警告
  if (props.phoneFluid) return false
  const required = requiredScale.value
  if (!Number.isFinite(required) || required <= 0) return false
  return required < MIN_SCALE
})

/** 可读性提示：区分「尚未开启但开启后字会很小」与「已开启且字很小」。「始终完整显示」策略下不存在触底/滚动，这里的提示只解释字号代价，不再暗示内容会被裁切或被推到视口外。 */
const clampHint = computed(() => {
  const required = requiredScale.value
  if (!Number.isFinite(required) || required <= 0) return ''
  if (!props.scalingEnabled) {
    if (required >= MIN_SCALE) return ''
    return `当前窗口 ${props.viewportW}×${props.viewportH} 对设计基准 ${props.activeDesignWidth}×${props.designHeight} 需要 ×${required.toFixed(3)} 才能完整显示，低于建议的可读比例 ×${MIN_SCALE}；开启后按 ×${required.toFixed(3)} 渲染，内容仍完整可见，但文字会明显变小。`
  }
  if (!props.scaleClamped) return ''
  return `当前缩放比 ×${required.toFixed(3)} 低于建议的可读比例 ×${MIN_SCALE}：画布仍完整显示在窗口内，但正文会被压到 8px 以下。`
})

defineEmits(['toggle-scaling', 'apply-width-preset', 'auto-match-resolution'])
</script>

