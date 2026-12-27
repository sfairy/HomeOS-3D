<template>
  <PopupShell
    :entity="liveEntity"
    :x-pct="xPct"
    :y-pct="yPct"
    :anchor-x="anchorX"
    :anchor-y="anchorY"
    :width="320"
    :height="380"
    accent="var(--wk-accent, #ff9d2e)"
    @close="$emit('close')"
  >
    <PopupHead :title="entityName" :icon="Thermometer">
      <template #status>
        <span :class="stateColor">{{ getHvacStateLabel(liveEntity?.state) }}</span>
        <span
          v-if="liveEntity?.state !== 'off'"
          :class="[
            'popup-status-dot popup-status-dot--pulse',
            liveEntity?.state === 'cool'
              ? 'ccp-state-dot ccp-state-dot--cool'
              : 'ccp-state-dot ccp-state-dot--heat',
          ]"
        />
      </template>
    </PopupHead>

    <div v-if="currentTemp != null && hasTargetTemp" class="climate-current-bar mb-4">
      <Thermometer class="w-3.5 h-3.5 shrink-0" :class="currentTempTone" />
      <span class="climate-current-bar-label">{{ '室内' }}</span>
      <span class="climate-current-bar-val" :class="currentTempTone">{{ currentTemp }}{{ temperatureUnit }}</span>
    </div>

    <!-- 无目标温度场景：仅展示当前温度大数字 -->
    <div v-if="!hasTargetTemp" class="flex flex-col items-center mb-5">
      <span class="text-[44px] font-bold text-white tabular-nums tracking-tighter">{{
        currentTempDisplay
      }}</span>
      <span class="text-xs ccp-lbl font-bold leading-normal pb-px">{{ `当前温度 ${temperatureUnit}` }}</span>
    </div>
    <div v-else class="flex flex-col items-center gap-4 mb-5">
      <div class="flex items-center justify-between w-full px-1">
        <button
          type="button"
          class="temp-adjust-btn"
          :aria-label="'降低设定温度'"
          :disabled="isBusy"
          @click.stop="adjustTemp(-1)"
        >
          <Minus class="w-5 h-5" />
        </button>
        <div class="flex flex-col items-center">
          <span
            class="text-[44px] font-bold text-white tabular-nums tracking-tighter drop-shadow-[0_0_20px_rgba(255,255,255,0.2)]"
            >{{ targetTemp }}</span
          >
          <span class="text-xs font-bold ccp-lbl leading-normal pb-px">{{ `设定温度 ${temperatureUnit}` }}</span>
        </div>
        <button
          type="button"
          class="temp-adjust-btn"
          :aria-label="'提高设定温度'"
          :disabled="isBusy"
          @click.stop="adjustTemp(1)"
        >
          <Plus class="w-5 h-5" />
        </button>
      </div>
      <!-- 温度滑动条：data-no-swipe-close 阻止滑动关闭冲突 -->
      <div class="w-full px-3">
        <input aria-label="目标温度"
          type="range"
          :min="minTemp"
          :max="maxTemp"
          :step="tempStep"
          :value="tempRange"
          class="temp-slider"
          data-no-swipe-close
          :style="tempTrackStyle"
          :aria-busy="isBusy"
          @input="onTempInput"
          @change="onTempChange"
          @mouseup="commitTemp"
          @touchend="commitTemp"
          @pointercancel="cancelTempDrag"
          @blur="cancelTempDrag"
        />
      </div>
      <div class="flex items-center justify-end w-full px-1">
        <button
          type="button"
          :class="[
            'popup-off-btn shrink-0',
            liveEntity?.state === 'off' ? 'ccp-off-btn--active' : 'ccp-off-btn--idle',
          ]"
          :aria-pressed="liveEntity?.state === 'off'"
          :disabled="isBusy"
          @click.stop="setHvacMode('off')"
        >
          <Power class="w-3.5 h-3.5" />
          <span>{{ '关闭' }}</span>
        </button>
      </div>
    </div>
    <div v-if="activeHvacModes.length > 0" class="ccp-hvac-modes mb-4">
      <button type="button"
        v-for="mode in activeHvacModes"
        :key="mode"
        :class="['mode-card', liveEntity?.state === mode ? modeInfo(mode).activeClass : '']"
        :aria-pressed="liveEntity?.state === mode"
        :disabled="isBusy"
        @click.stop="setHvacMode(mode)"
      >
        <component
          :is="modeInfo(mode).icon"
          :class="[
            'w-5 h-5 mb-1 transition-all duration-300',
            liveEntity?.state === mode
              ? modeInfo(mode).iconColor + ' drop-shadow-[0_0_10px_rgba(255,255,255,0.3)]'
              : 'ccp-ic-default',
          ]"
        />
        <span class="text-xs font-bold tracking-wider">{{ modeInfo(mode).label }}</span>
      </button>
    </div>

    <div v-if="fanModes.length > 0" class="border-t border-white/[0.05] pt-5 mt-2">
      <div class="flex items-center justify-between mb-3 px-1">
        <span class="text-xs font-bold text-white/40 tracking-widest uppercase">{{
          '风速'
        }}</span>
        <span class="text-xs font-semibold ccp-info-text">{{
          getFanModeLabel(liveEntity?.attributes?.fan_mode)
        }}</span>
      </div>
      <div class="flex flex-wrap justify-center gap-2.5">
        <button type="button"
          v-for="mode in fanModes"
          :key="mode"
          :class="['fan-mode-btn', liveEntity?.attributes?.fan_mode === mode ? 'active' : '']"
          :aria-pressed="liveEntity?.attributes?.fan_mode === mode"
          :disabled="isBusy"
          @click.stop="setFanMode(mode)"
        >
          {{ getFanModeLabel(mode) }}
        </button>
      </div>
    </div>

    <div v-else-if="isFan" class="flex justify-center">
      <button type="button"
        :class="[
          'flex flex-col items-center justify-center p-5 rounded-full transition-all duration-300 w-[76px] h-[76px]',
          liveEntity?.state === 'on' ? 'ccp-fan-btn--on' : 'ccp-fan-btn--off',
        ]"
        :aria-pressed="liveEntity?.state === 'on'"
        :disabled="isBusy"
        @click.stop="toggleFan"
      >
        <Fan
          :class="[
            'w-8 h-8 mb-1 transition-transform',
            { 'animate-spin': liveEntity?.state === 'on' },
          ]"
          style="animation-duration: 2s"
        />
        <span class="text-xs font-bold uppercase tracking-widest">{{
          liveEntity?.state === 'on' ? '开启' : '关闭'
        }}</span>
      </button>
    </div>
    <!-- 双温区设定：target_temp_low / target_temp_high 同时存在时展示 -->
    <div v-if="hasDualSetpoint" class="border-t border-white/[0.05] pt-4 mb-4">
      <div class="flex items-center justify-between mb-3 px-1">
        <span class="text-xs font-bold text-white/40 tracking-widest uppercase">{{
          '双温区'
        }}</span>
      </div>
      <div class="flex items-center justify-between gap-3 px-1">
        <div class="flex flex-col items-center gap-1 flex-1">
          <span class="text-xs ccp-lbl uppercase">{{ '低温' }}</span>
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="temp-adjust-btn temp-adjust-btn--sm"
              :aria-label="'降低低温'"
              :disabled="isBusy"
              @click.stop="adjustDualTemp('low', -tempStep)"
            >
              <Minus class="w-4 h-4" />
            </button>
            <span class="text-lg font-bold text-white tabular-nums">{{ dualTempLow }}{{ temperatureUnit }}</span>
            <button
              type="button"
              class="temp-adjust-btn temp-adjust-btn--sm"
              :aria-label="'提高低温'"
              :disabled="isBusy"
              @click.stop="adjustDualTemp('low', tempStep)"
            >
              <Plus class="w-4 h-4" />
            </button>
          </div>
        </div>
        <div class="flex flex-col items-center gap-1 flex-1">
          <span class="text-xs ccp-lbl uppercase">{{ '高温' }}</span>
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="temp-adjust-btn temp-adjust-btn--sm"
              :aria-label="'降低高温'"
              :disabled="isBusy"
              @click.stop="adjustDualTemp('high', -tempStep)"
            >
              <Minus class="w-4 h-4" />
            </button>
            <span class="text-lg font-bold text-white tabular-nums">{{ dualTempHigh }}{{ temperatureUnit }}</span>
            <button
              type="button"
              class="temp-adjust-btn temp-adjust-btn--sm"
              :aria-label="'提高高温'"
              :disabled="isBusy"
              @click.stop="adjustDualTemp('high', tempStep)"
            >
              <Plus class="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
    <div v-if="swingModes.length > 0" class="border-t border-white/[0.05] pt-4 mb-2">
      <div class="flex items-center justify-between mb-3 px-1">
        <span class="text-xs font-bold text-white/40 tracking-widest uppercase">{{
          '摆风'
        }}</span>
        <span class="text-xs font-semibold ccp-info-text">{{
          liveEntity?.attributes?.swing_mode || '—'
        }}</span>
      </div>
      <div class="flex flex-wrap justify-center gap-2">
        <button type="button"
          v-for="mode in swingModes"
          :key="mode"
          :class="['fan-mode-btn', liveEntity?.attributes?.swing_mode === mode ? 'active' : '']"
          :aria-pressed="liveEntity?.attributes?.swing_mode === mode"
          :disabled="isBusy"
          @click.stop="setSwingMode(mode)"
        >
          {{ mode }}
        </button>
      </div>
    </div>

    <div v-if="presetModes.length > 0 && !isFan" class="border-t border-white/[0.05] pt-4 mt-2">
      <div class="flex items-center justify-between mb-3 px-1">
        <span class="text-xs font-bold text-white/40 tracking-widest uppercase">{{
          '预设'
        }}</span>
        <span class="text-xs font-semibold ccp-preset-text">{{
          getPresetLabel(liveEntity?.attributes?.preset_mode)
        }}</span>
      </div>
      <div class="flex flex-wrap justify-center gap-2">
        <button type="button"
          v-for="p in presetModes"
          :key="p"
          :class="[
            'preset-btn',
            liveEntity?.attributes?.preset_mode === p ? 'preset-btn--active' : '',
          ]"
          :aria-pressed="liveEntity?.attributes?.preset_mode === p"
          :disabled="isBusy"
          @click.stop="setPreset(p)"
        >
          {{ getPresetLabel(p) }}
        </button>
      </div>
    </div>

    <!-- 空调开着才提供「N 小时后关」；关机状态下设置倒计时没有意义 -->
    <DeviceCountdownChip
      v-if="liveEntity && liveEntity.state !== 'off'"
      :entity-id="liveEntity.entity_id"
      service="turn_off"
    />
  </PopupShell>
</template>

<script setup>
/** 恒温/空调控制弹窗。 */
import { Fan, Power, Minus, Plus, Thermometer } from '@lucide/vue'
import PopupShell from '@/modules/entities/components/popups/PopupShell.vue'
import PopupHead from '@/modules/entities/components/popups/PopupHead.vue'
import DeviceCountdownChip from '@/modules/entities/components/popups/DeviceCountdownChip.vue'
import { defineEntityPopupProps } from '@/modules/entities/composables/use-entity-popup'
import { useClimateControlPopup } from '@/modules/entities/composables/use-climate-control-popup'

const props = defineProps(defineEntityPopupProps())

defineEmits(['close'])

// 从 composable 解构全部业务状态与行为
const {
  liveEntity,
  entityName,
  isBusy,
  stateColor,
  activeHvacModes,
  fanModes,
  swingModes,
  presetModes,
  isFan,
  modeInfo,
  getFanModeLabel,
  getHvacStateLabel,
  hasTargetTemp,
  currentTemp,
  currentTempDisplay,
  currentTempTone,
  temperatureUnit,
  targetTemp,
  minTemp,
  maxTemp,
  tempStep,
  tempRange,
  tempTrackStyle,
  onTempInput,
  onTempChange,
  commitTemp,
  cancelTempDrag,
  adjustTemp,
  setHvacMode,
  setFanMode,
  toggleFan,
  hasDualSetpoint,
  dualTempLow,
  dualTempHigh,
  adjustDualTemp,
  setSwingMode,
  getPresetLabel,
  setPreset,
} = useClimateControlPopup(props)
</script>

<style scoped src="@/modules/entities/styles/popups-climate-control-popup.css"></style>