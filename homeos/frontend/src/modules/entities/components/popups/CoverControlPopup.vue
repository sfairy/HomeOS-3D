<template>
  <!-- CoverControlPopup 窗帘/盖板控制弹窗：控制窗帘、卷帘等 cover 实体 -->
  <PopupShell
    :entity="liveEntity"
    :x-pct="xPct"
    :y-pct="yPct"
    :anchor-x="anchorX"
    :anchor-y="anchorY"
    :width="288"
    :height="296"
    accent="var(--wk-accent, #ff9d2e)"
    @close="$emit('close')"
  >
    <PopupHead :title="entityName" :icon="ArrowUpFromLine" :eyebrow="stateLabel">
      <template v-if="isMoving" #status>
        <span class="text-xs font-bold uppercase tracking-wide text-white/40">{{
          stateLabel
        }}</span>
        <span
          class="popup-status-dot popup-status-dot--pulse cvr-dot-on cvr-dot-glow"
        />
      </template>
    </PopupHead>

    <div v-if="hasPositionControl" class="position-control">
      <div class="position-display">
        <div
          class="absolute inset-0 transition-all duration-700 cvr-pos-gradient"
          :style="{ opacity: positionLocal / 100 }"
        />
        <div class="relative z-10 flex flex-col items-center">
          <ArrowUpFromLine class="w-8 h-8 text-white/20 mb-1" />
          <div class="flex items-baseline gap-1">
            <span class="text-2xl font-bold text-white tabular-nums">{{ positionLabel }}</span>
            <span v-if="positionKnown" class="text-xs font-bold cvr-percent-sign">%</span>
          </div>
          <span class="text-xs cvr-pos-label font-bold leading-normal">{{ '开合度' }}</span>
        </div>
      </div>
      <div class="slider-row">
        <input aria-label="开合度"
          type="range"
          min="0"
          max="100"
          step="1"
          :value="positionRange"
          class="cover-slider"
          data-no-swipe-close
          :style="positionTrackStyle"
          :disabled="!positionKnown || isBusy"
          :aria-busy="isBusy"
          @input="onPositionInput"
          @change="onPositionChange"
          @mouseup="commitPosition"
          @touchend="commitPosition"
          @pointercancel="cancelPositionDrag"
          @blur="cancelPositionDrag"
        />
      </div>
    </div>

    <div class="cover-action-btns">
      <button type="button" class="cover-action-btn" :disabled="isBusy" :aria-busy="isBusy" @click="handleAction('open_cover')">
        <ArrowUpFromLine class="w-6 h-6 mb-1" />
        <span class="text-xs font-black leading-normal">{{ '⬆ 打开' }}</span>
      </button>
      <button type="button" class="cover-action-btn" :disabled="isBusy" :aria-busy="isBusy" @click="handleAction('stop_cover')">
        <Square class="w-5 h-5 mb-1 fill-current" />
        <span class="text-xs font-black leading-normal">{{ '⏸ 停止' }}</span>
      </button>
      <button type="button" class="cover-action-btn" :disabled="isBusy" :aria-busy="isBusy" @click="handleAction('close_cover')">
        <ArrowDownToLine class="w-6 h-6 mb-1" />
        <span class="text-xs font-black leading-normal">{{ '⬇ 关闭' }}</span>
      </button>
    </div>
  </PopupShell>
</template>

<script setup>
/** 基于 PopupShell 渲染 cover 域控制面板（窗帘、卷帘、车库门等）。 */
/** CoverControlPopup - 窗帘/盖板控制弹窗组件功能特性 */
import { ArrowUpFromLine, Square, ArrowDownToLine } from '@lucide/vue'
import PopupShell from '@/modules/entities/components/popups/PopupShell.vue'
import PopupHead from '@/modules/entities/components/popups/PopupHead.vue'
import { defineEntityPopupProps } from '@/modules/entities/composables/use-entity-popup'
import { useCoverControlPopup } from '@/modules/entities/composables/use-cover-control-popup'

const props = defineProps(defineEntityPopupProps())

defineEmits(['close'])

const {
  liveEntity,
  entityName,
  stateLabel,
  isMoving,
  isBusy,
  positionLocal,
  positionRange,
  positionTrackStyle,
  onPositionInput,
  onPositionChange,
  commitPosition,
  cancelPositionDrag,
  hasPositionControl,
  handleAction,
  positionKnown,
  positionLabel,
} = useCoverControlPopup(props)
</script>

<style scoped src="@/modules/entities/styles/popups-cover-control-popup.css"></style>
